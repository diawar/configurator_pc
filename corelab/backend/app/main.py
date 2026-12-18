from .password_policy import NewPassword
from contextlib import asynccontextmanager
import asyncio
import time
from pathlib import Path
from fastapi import Depends, FastAPI, HTTPException, Request, Response
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles
from pydantic import TypeAdapter, BaseModel, Field
from sqlalchemy import select, delete
from sqlalchemy.orm import Session
from slowapi import Limiter, _rate_limit_exceeded_handler
from slowapi.errors import RateLimitExceeded
from slowapi.util import get_remote_address

from .app_brand import APP_NAME
from .config import get_settings
from . import admin_mfa
from .db import get_db
from .models import AdminSession, Organization, User
from .security import (hash_password, issue_session, new_csrf_token, read_session,
                       read_organization_context, verify_password, session_hash, password_fingerprint)
from .platform_admin import OrganizationUser, platform_router
from . import tenant  # noqa: F401 - install organization scope on ORM sessions

settings = get_settings()
limiter = Limiter(key_func=get_remote_address)


@asynccontextmanager
async def lifespan(app: FastAPI):
    # Alembic creates schema before the server starts. Provision only the configured
    # local bootstrap account; never emit credentials to logs.
    from .db import SessionLocal
    from .data_encryption import rotate_legacy_data
    with SessionLocal() as db:
        rotate_legacy_data(db)
        db.commit()
        organization = db.get(Organization, 1)
        if organization is None:
            organization = Organization(name='ТОО "OVER-SHOP.KZ"')
            db.add(organization)
            db.flush()
        user = db.scalar(select(User).where(User.username == settings.admin_username))
        if user is None:
            try:
                bootstrap_password = TypeAdapter(NewPassword).validate_python(settings.admin_password)
            except ValueError:
                raise RuntimeError('ADMIN_PASSWORD requires at least 8 characters and a special character') from None
            db.add(User(username=settings.admin_username, password_hash=hash_password(bootstrap_password),
                        role="chief_admin", organization_id=organization.id,
                        must_change_password=settings.app_env != "local"))
            db.commit()
        db.info["organization_id"] = organization.id
        from .property_service import ensure_defaults
        ensure_defaults(db)
        db.commit()
    from .validity_worker import run_worker
    from .memory_profiles import sync_missing
    from .p1_sync import run_p1_worker
    from .product_links import run_product_links_worker
    from .order_telegram import deliver_pending_order
    from .bitrix_orders import deliver_pending_bitrix, check_bitrix_cancellation
    stop = asyncio.Event()
    worker = asyncio.create_task(run_worker(stop))
    profiles = asyncio.create_task(run_worker(stop, run=sync_missing))
    p1 = asyncio.create_task(run_p1_worker(stop))
    product_links = asyncio.create_task(run_product_links_worker(stop))
    order_telegram = asyncio.create_task(run_worker(stop, run=deliver_pending_order, interval=2))
    from .telegram_posts import send_scheduled
    scheduled_posts = asyncio.create_task(run_worker(stop, run=send_scheduled, interval=15))
    from .post_reviews import review_tick
    reviews = asyncio.create_task(run_worker(stop, run=review_tick, interval=5))
    bitrix_checks = asyncio.create_task(run_worker(stop, run=check_bitrix_cancellation, interval=1))
    bitrix_orders = asyncio.create_task(run_worker(stop, run=deliver_pending_bitrix, interval=5))
    try:
        yield
    finally:
        stop.set()
        await asyncio.gather(worker, profiles, p1, product_links, order_telegram, bitrix_orders, bitrix_checks, scheduled_posts, reviews)


app = FastAPI(title=APP_NAME, version="0.1.0", lifespan=lifespan)
mini_app_dir = next((path for path in (
    Path(__file__).resolve().parents[2] / "mini-app",
    Path(__file__).resolve().parent.parent / "mini-app",
) if (path / "index.html").is_file()), None)
if mini_app_dir is not None:
    app.mount("/catalog-preview", StaticFiles(directory=mini_app_dir, html=True), name="catalog-preview")
app.state.limiter = limiter
app.add_exception_handler(RateLimitExceeded, _rate_limit_exceeded_handler)
app.add_middleware(CORSMiddleware, allow_origins=[v.strip() for v in settings.cors_origins.split(",") if v.strip()],
                   allow_credentials=True, allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"], allow_headers=["Content-Type", "X-CSRF-Token", "Authorization", "X-CoreLab-Organization-Context"])


class LoginInput(BaseModel):
    username: str = Field(min_length=1, max_length=80)
    password: str = Field(min_length=1, max_length=256)
    mfa_code: str | None = Field(default=None, max_length=64)
    mfa_enrollment: str | None = Field(default=None, max_length=1000)


class PasswordChangeInput(BaseModel):
    current_password: str = Field(min_length=1, max_length=256)
    new_password: NewPassword


def current_user(request: Request, db: Session = Depends(get_db)) -> User:
    token = request.cookies.get("corelab_session")
    user_id = read_session(token) if token else None
    user = db.get(User, user_id) if user_id else None
    saved = db.get(AdminSession, session_hash(token)) if user is not None else None
    if (user is None or not user.is_active or saved is None or saved.user_id != user.id
            or saved.expires_at <= time.time()
            or not secrets_compare(saved.password_fingerprint, password_fingerprint(user.password_hash))):
        raise HTTPException(status_code=401, detail="Authentication required")
    if requires_admin_mfa(user) and not saved.mfa_verified:
        raise HTTPException(401, "Two-factor sign-in required")
    db.info["actor_user"] = user
    organization_id = user.organization_id
    context = request.headers.get("X-CoreLab-Organization-Context")
    if context:
        if user.role != "platform_admin":
            raise HTTPException(403, "Доступ к другой организации запрещён")
        organization_id = read_organization_context(context, user.id)
        if organization_id is None or db.get(Organization, organization_id) is None:
            raise HTTPException(403, "Контекст организации истёк или недействителен. Войдите заново.")
    db.info["organization_id"] = organization_id
    if user.role == "platform_admin":
        return OrganizationUser(actor=user, organization_id=organization_id)
    return user


ADMIN_ROLES = ("chief_admin", "platform_admin")
STAFF_ROLES = (*ADMIN_ROLES, "manager")


def requires_admin_mfa(user: User) -> bool:
    return user.role in ADMIN_ROLES and (
        settings.require_admin_mfa
        or (settings.app_env != "windows_private" and bool(user.mfa_secret_ciphertext))
    )


def require_workspace(request: Request, user: User, db: Session) -> User:
    if user.must_change_password:
        raise HTTPException(status_code=403, detail="Password change required")
    organization = db.get(Organization, user.organization_id)
    if organization is None or (not organization.is_active and user.role != "platform_admin"):
        raise HTTPException(403, "Доступ к организации приостановлен")
    setup_paths = ("/api/v1/admin/auth/", "/api/v1/admin/settings/", "/api/v1/admin/onboarding", "/api/v1/admin/mini-app/settings", "/api/v1/admin/platform/")
    if organization.onboarding_required and not request.url.path.startswith(setup_paths):
        raise HTTPException(403, "Завершите первоначальную настройку организации")
    return user


def staff_user(request: Request, user: User = Depends(current_user), db: Session = Depends(get_db)) -> User:
    if user.role not in STAFF_ROLES:
        raise HTTPException(status_code=403, detail="Staff role required")
    return require_workspace(request, user, db)


def admin_user(request: Request, user: User = Depends(current_user), db: Session = Depends(get_db)) -> User:
    if user.role not in ADMIN_ROLES:
        raise HTTPException(status_code=403, detail="Admin role required")
    return require_workspace(request, user, db)


def chief_admin_user(user: User = Depends(admin_user)) -> User:
    return user


def catalog_editor(user: User = Depends(admin_user)) -> User:
    if user.role != "platform_admin":
        raise HTTPException(403, "Редактирование каталога доступно главному администратору")
    return user


def verify_csrf(request: Request):
    cookie = request.cookies.get("corelab_csrf")
    header = request.headers.get("X-CSRF-Token")
    if not cookie or not header or not secrets_compare(cookie, header):
        raise HTTPException(status_code=403, detail="CSRF token invalid")


def secrets_compare(left, right):
    import hmac
    return hmac.compare_digest(left, right)


@app.get("/api/health")
def health(db: Session = Depends(get_db)):
    db.execute(select(1))
    return {"status": "ok"}


def session_view(user, organization):
    return {"username": user.username, "role": user.role,
            "organization": {"id": organization.id, "name": organization.name,
                             "short_name": organization.short_name, "primary_color": organization.primary_color,
                             "is_active": organization.is_active,
                             "logo_url": f"/api/v1/organizations/{organization.id}/branding/logo" if organization.logo_content_type else None},
            "onboarding_required": organization.onboarding_required,
            "must_change_password": user.must_change_password}


def session_cookies(response, user, db, *, mfa_verified=False):
    csrf = new_csrf_token()
    token = issue_session(user.id)
    db.execute(delete(AdminSession).where(AdminSession.expires_at <= int(time.time())))
    db.add(AdminSession(token_hash=session_hash(token), user_id=user.id,
                        password_fingerprint=password_fingerprint(user.password_hash), mfa_verified=mfa_verified,
                        expires_at=int(time.time()) + 8 * 60 * 60))
    db.commit()
    response.set_cookie("corelab_session", token, httponly=True, secure=settings.app_env != "local",
                        samesite="lax", path="/", max_age=8 * 60 * 60)
    response.set_cookie("corelab_csrf", csrf, httponly=False, secure=settings.app_env != "local",
                        samesite="lax", path="/", max_age=8 * 60 * 60)
    return csrf


@app.post("/api/v1/admin/auth/login")
@limiter.limit("5/minute")
def login(request: Request, response: Response, body: LoginInput, db: Session = Depends(get_db)):
    response.headers["Cache-Control"] = "no-store"
    user = db.scalar(select(User).where(User.username == body.username))
    if user is None or not user.is_active or not verify_password(user.password_hash, body.password):
        raise HTTPException(status_code=401, detail="Invalid username or password")
    organization = db.get(Organization, user.organization_id)
    if not organization.is_active and user.role != "platform_admin":
        raise HTTPException(403, "Доступ к организации приостановлен")
    mfa_verified = False
    recovery_codes = []
    if requires_admin_mfa(user):
        password_at_check = user.password_hash
        user = db.scalar(select(User).where(User.id == user.id).with_for_update().execution_options(populate_existing=True))
        if not user or not user.is_active or not secrets_compare(password_at_check, user.password_hash):
            raise HTTPException(401, "Invalid username or password")
        if user.mfa_secret_ciphertext:
            if not body.mfa_code:
                response.status_code = 202
                return {"mfa": "verify"}
            if not admin_mfa.verify(user, body.mfa_code):
                raise HTTPException(401, "Invalid or expired two-factor code")
        else:
            if not body.mfa_enrollment:
                response.status_code = 202
                return {"mfa": "setup", **admin_mfa.start(user)}
            recovery_codes = admin_mfa.finish(user, body.mfa_enrollment, body.mfa_code)
            if recovery_codes is None:
                raise HTTPException(401, "Invalid or expired two-factor code")
        mfa_verified = True
    return {**session_view(user, organization), "csrf_token": session_cookies(response, user, db, mfa_verified=mfa_verified),
            **({"recovery_codes": recovery_codes} if recovery_codes else {})}


@app.get("/api/v1/admin/auth/me")
def me(user: User = Depends(current_user), db: Session = Depends(get_db)):
    organization = db.get(Organization, user.organization_id)
    return session_view(user, organization)


@app.post("/api/v1/admin/auth/change-password")
def change_password(request: Request, response: Response, body: PasswordChangeInput, user: User = Depends(current_user), db: Session = Depends(get_db)):
    verify_csrf(request)
    if user.role not in STAFF_ROLES:
        raise HTTPException(status_code=403, detail="Staff role required")
    if not verify_password(user.password_hash, body.current_password):
        raise HTTPException(status_code=401, detail="Current password is incorrect")
    actor = db.info.get("actor_user", user)
    db.info["organization_id"] = actor.organization_id
    actor.password_hash = hash_password(body.new_password)
    actor.must_change_password = False
    db.execute(delete(AdminSession).where(AdminSession.user_id == actor.id))
    session_cookies(response, actor, db, mfa_verified=requires_admin_mfa(actor))
    return {"status": "ok"}


@app.post("/api/v1/admin/auth/logout")
def logout(request: Request, response: Response, user: User = Depends(current_user), db: Session = Depends(get_db)):
    verify_csrf(request)
    db.execute(delete(AdminSession).where(AdminSession.token_hash == session_hash(request.cookies['corelab_session']),
                                         AdminSession.user_id == user.id))
    db.commit()
    response.delete_cookie("corelab_session", path="/")
    response.delete_cookie("corelab_csrf", path="/")
    return {"status": "ok"}


from .journal_views import journal_router
app.include_router(platform_router(admin_user, verify_csrf))
from .onboarding import onboarding_router
app.include_router(onboarding_router(admin_user, chief_admin_user, verify_csrf))
app.include_router(journal_router(admin_user))
from .source_views import source_router
app.include_router(source_router(admin_user, verify_csrf))
from .organization_operations import operations_router
app.include_router(operations_router(admin_user, chief_admin_user, verify_csrf))
from .catalog_views import catalog_router
app.include_router(catalog_router(catalog_editor, verify_csrf, read_dependency=staff_user))
from .property_spreadsheet import spreadsheet_router
app.include_router(spreadsheet_router(admin_user, verify_csrf, edit_dependency=catalog_editor))
from .performance_views import performance_router
app.include_router(performance_router(admin_user))
from .property_views import property_router
app.include_router(property_router(admin_user, verify_csrf, edit_dependency=catalog_editor))
from .property_values import values_router
app.include_router(values_router(admin_user, verify_csrf, edit_dependency=catalog_editor))
from .settings_views import public_branding_router, settings_router
app.include_router(settings_router(admin_user, chief_admin_user, verify_csrf, catalog_edit_dependency=catalog_editor))
app.include_router(public_branding_router())
from .bitrix_settings import bitrix_settings_router
app.include_router(bitrix_settings_router(chief_admin_user, verify_csrf))

from .mini_views import mini_router, mini_admin_router
app.include_router(mini_router())
app.include_router(mini_admin_router(admin_user, chief_admin_user, verify_csrf))
from .dialogue_views import internal_dialogue_router
app.include_router(internal_dialogue_router())
from .customer_build_jobs import router as customer_build_router
app.include_router(customer_build_router)

from .order_views import order_router
app.include_router(order_router(staff_user, verify_csrf))
from .telegram_posts import telegram_posts_router
app.include_router(telegram_posts_router(admin_user, verify_csrf))
from .sales_analytics import analytics_router
app.include_router(analytics_router(admin_user))
from .selection_analytics import selection_router
app.include_router(selection_router(admin_user))
from .manager_telegram import manager_telegram_router
app.include_router(manager_telegram_router(staff_user, verify_csrf))

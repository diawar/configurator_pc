import os

os.environ.setdefault("DATABASE_URL", "postgresql+psycopg://corelab:local@localhost/corelab_test")
os.environ.setdefault("SESSION_SECRET", "test-session-secret-with-at-least-thirty-two-characters")
os.environ.setdefault("APP_ENV", "local")

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app import db, main
from app.db import Base, get_db
from app.models import Attribute, CatalogSource, Organization, Product, User
from app.security import hash_password, verify_password


@pytest.fixture
def client(monkeypatch):
    # PostgreSQL test URL is mandatory; never let tests silently use SQLite.
    main.limiter._storage.reset()
    source_url = os.environ.get("DATABASE_URL", "postgresql+psycopg://corelab:local@localhost:5432/corelab")
    url = os.environ.get("TEST_DATABASE_URL", source_url.rsplit("/", 1)[0] + "/corelab_test")
    engine = create_engine(url, pool_pre_ping=True)
    Base.metadata.create_all(engine)
    TestSession = sessionmaker(bind=engine, autoflush=False)
    monkeypatch.setattr(db, "SessionLocal", TestSession)
    monkeypatch.setattr(main.settings, "admin_username", "test-admin")
    monkeypatch.setattr(main.settings, "admin_password", "test-password")
    def override_db():
        session = TestSession()
        try: yield session
        finally: session.close()
    main.app.dependency_overrides[get_db] = override_db
    with TestClient(main.app) as test_client:
        yield test_client
    main.app.dependency_overrides.clear()
    Base.metadata.drop_all(engine)
    engine.dispose()


def test_admin_mfa_enrollment_rejects_reused_codes(client, monkeypatch):
    from app import admin_mfa
    import time

    route = "/api/v1/admin/auth/login"
    credentials = {"username": "test-admin", "password": "test-password"}
    login = client.post(route, json=credentials)
    assert login.status_code == 200
    monkeypatch.setattr(main.settings, "admin_mfa_required", True)
    assert client.get("/api/v1/admin/auth/me").status_code == 401

    enrollment = client.post(route, json=credentials)
    assert enrollment.status_code == 202
    assert "set-cookie" not in enrollment.headers
    challenge = enrollment.json()
    assert challenge["mfa"] == "setup"
    code = admin_mfa._code(challenge["secret"], int(time.time()) // 30)
    enrolled = client.post(route, json={**credentials, "mfa_code": code, "mfa_enrollment": challenge["enrollment"]})
    assert enrolled.status_code == 200
    recovery = enrolled.json()["recovery_codes"]
    assert len(recovery) == 8
    assert client.get("/api/v1/admin/auth/me").status_code == 200
    assert client.post(route, json={**credentials, "mfa_code": code}).status_code == 401
    assert client.post(route, json={**credentials, "mfa_code": recovery[0]}).status_code == 200
    main.limiter._storage.reset()
    assert client.post(route, json={**credentials, "mfa_code": recovery[0]}).status_code == 401

    with db.SessionLocal() as session:
        user = session.query(User).filter_by(username="test-admin").one()
        assert challenge["secret"] not in user.mfa_secret_ciphertext
        assert len(user.mfa_recovery_hashes) == 7


def test_windows_private_password_only_keeps_secure_sessions(client, monkeypatch):
    monkeypatch.setattr(main.settings, "app_env", "windows_private")
    monkeypatch.setattr(main.settings, "admin_mfa_required", False)
    client.base_url = "https://corelab.office.internal"
    with db.SessionLocal() as session:
        user = session.query(User).filter_by(username="test-admin").one()
        user.mfa_secret_ciphertext = "previously-enrolled"
        session.commit()

    route = "/api/v1/admin/auth/login"
    credentials = {"username": "test-admin", "password": "test-password"}
    assert client.post(route, json={**credentials, "password": "wrong-password"}).status_code == 401
    signed_in = client.post(route, json=credentials)
    assert signed_in.status_code == 200
    assert "mfa" not in signed_in.json()
    assert "secure" in signed_in.headers["set-cookie"].lower()
    assert client.get("/api/v1/admin/auth/me").status_code == 200

    monkeypatch.setattr(main.settings, "app_env", "production")
    assert client.get("/api/v1/admin/auth/me").status_code == 401
    assert client.post(route, json=credentials).json()["mfa"] == "verify"


@pytest.mark.parametrize("origin", ["", "http://corelab.office.internal", "https://corelab.example.com",
                                    "https://192.168.5.20/settings", "https://172.32.0.1"])
def test_windows_private_profile_rejects_non_internal_origins(origin):
    from app.config import Settings
    with pytest.raises(ValueError, match="Windows private mode"):
        Settings(app_env="windows_private", corelab_admin_origin=origin)


def test_windows_private_profile_accepts_internal_https():
    from app.config import Settings
    for origin in ("https://corelab.office.internal", "https://192.168.5.20:8443"):
        assert not Settings(app_env="windows_private", corelab_admin_origin=origin).require_admin_mfa


def test_password_is_argon2_hash_and_verifies():
    encoded = hash_password("long-test-password")
    assert encoded.startswith("$argon2id$")
    assert verify_password(encoded, "long-test-password")
    assert not verify_password(encoded, "wrong")


def test_login_success_and_session_cookie(client):
    response = client.post("/api/v1/admin/auth/login", json={"username": "test-admin", "password": "test-password"})
    assert response.status_code == 200
    assert response.json()["role"] == "chief_admin"
    assert response.json()["organization"]["primary_color"] == "#ff416c"
    with db.SessionLocal() as session:
        organization = session.get(Organization, response.json()["organization"]["id"])
        organization.primary_color = "#fb7602"
        session.commit()
    assert client.get("/api/v1/admin/auth/me").json()["organization"]["primary_color"] == "#fb7602"
    assert response.cookies.get("corelab_session")
    assert "httponly" in response.headers["set-cookie"].lower()


def test_organization_isolation_and_chief_admin_user_management(client):
    with db.SessionLocal() as session:
        other = Organization(name="Другая организация")
        session.add(other); session.flush()
        own_catalog = CatalogSource(organization_id=1, code="corelab", name="Каталог 1", endpoint="local://one")
        other_catalog = CatalogSource(organization_id=other.id, code="corelab", name="Каталог 2", endpoint="local://two")
        session.add_all([own_catalog, other_catalog]); session.flush()
        own_product = Product(organization_id=1, source_id=own_catalog.id, sku="own", name="Наш товар", raw_data={})
        other_product = Product(organization_id=other.id, source_id=other_catalog.id, sku="other", name="Чужой товар", raw_data={})
        session.add_all([own_product, other_product]); session.flush()
        session.add_all([
            CatalogSource(organization_id=1, code="shop", name="Наш источник", endpoint="https://one.test"),
            CatalogSource(organization_id=other.id, code="shop", name="Чужой источник", endpoint="https://two.test"),
            Attribute(organization_id=1, code="socket", label="Наше свойство", value_type="string"),
            Attribute(organization_id=other.id, code="socket", label="Чужое свойство", value_type="string"),
            User(organization_id=other.id, username="other-admin", password_hash=hash_password("other-password-123"), role="chief_admin"),
        ])
        session.commit()
        other_id = other.id
        own_product_id = own_product.id

    chief_login = client.post("/api/v1/admin/auth/login", json={"username": "test-admin", "password": "test-password"})
    assert chief_login.json()["organization"]["name"] == 'ТОО "OVER-SHOP.KZ"'
    assert [item["name"] for item in client.get("/api/v1/admin/sources").json()["items"]] == ["Наш источник"]
    assert [item["name"] for item in client.get("/api/v1/admin/catalog").json()["items"]] == ["Наш товар"]
    assert [item["label"] for item in client.get("/api/v1/admin/properties/dictionary").json()["items"]] == ["Наше свойство"]
    headers = {"X-CSRF-Token": client.cookies.get("corelab_csrf")}
    created = client.post("/api/v1/admin/settings/users", json={
        "username": "new-admin", "password": "temporary-password-123"}, headers=headers)
    assert created.status_code == 200 and created.json()["role"] == "manager"
    edited = client.patch(f"/api/v1/admin/settings/users/{created.json()['id']}", json={
        "username": "renamed-admin", "password": "replacement-password-123"}, headers=headers)
    assert edited.status_code == 200 and edited.json()["must_change_password"] is True
    assert client.get("/api/v1/admin/settings/users").json()["items"][-1]["username"] == "renamed-admin"
    new_login = client.post("/api/v1/admin/auth/login", json={
        "username": "renamed-admin", "password": "replacement-password-123"})
    assert new_login.json()["role"] == "manager" and new_login.json()["must_change_password"] is True
    assert new_login.json()["organization"]["id"] == 1

    other_login = client.post("/api/v1/admin/auth/login", json={"username": "other-admin", "password": "other-password-123"})
    assert other_login.json()["organization"]["id"] == other_id
    assert [item["name"] for item in client.get("/api/v1/admin/sources").json()["items"]] == ["Чужой источник"]
    assert [item["name"] for item in client.get("/api/v1/admin/catalog").json()["items"]] == ["Чужой товар"]
    assert [item["label"] for item in client.get("/api/v1/admin/properties/dictionary").json()["items"]] == ["Чужое свойство"]
    assert client.get(f"/api/v1/admin/catalog/{own_product_id}").status_code == 404
    assert [item["username"] for item in client.get("/api/v1/admin/settings/users").json()["items"]] == ["other-admin"]
    headers = {"X-CSRF-Token": client.cookies.get("corelab_csrf")}
    assert client.delete(f"/api/v1/admin/settings/users/{created.json()['id']}", headers=headers).status_code == 404
    client.post("/api/v1/admin/auth/login", json={"username": "test-admin", "password": "test-password"})
    headers = {"X-CSRF-Token": client.cookies.get("corelab_csrf")}
    assert client.delete(f"/api/v1/admin/settings/users/{created.json()['id']}", headers=headers).status_code == 200
    assert client.post("/api/v1/admin/auth/login", json={
        "username": "renamed-admin", "password": "replacement-password-123"}).status_code == 401


def test_login_failure_is_401(client):
    assert client.post("/api/v1/admin/auth/login", json={"username": "test-admin", "password": "wrong"}).status_code == 401


def test_unauthenticated_and_role_forbidden(client):
    assert client.get("/api/v1/admin/catalog").status_code == 401
    with db.SessionLocal() as session:
        session.add(User(username="viewer", password_hash=hash_password("viewer-password"), role="viewer")); session.commit()
    client.post("/api/v1/admin/auth/login", json={"username": "viewer", "password": "viewer-password"})
    assert client.get("/api/v1/admin/catalog").status_code == 403


def test_manager_can_read_catalog_and_handle_orders_but_cannot_administer(client):
    from test_orders import payload, signed

    admin_url = "/api/v1/admin"
    with db.SessionLocal() as session:
        session.get(Organization, 1).mini_app_enabled = True
        other = Organization(name="Другая организация")
        session.add(other)
        session.flush()
        products = []
        for organization_id in (1, other.id):
            source = CatalogSource(organization_id=organization_id, code="corelab", name="Каталог", endpoint="local://catalog")
            session.add(source)
            session.flush()
            product = Product(organization_id=organization_id, source_id=source.id, sku=str(organization_id), name="Тестовый товар", raw_data={})
            session.add(product)
            products.append(product)
        session.commit()
        own_product_id, foreign_product_id = [product.id for product in products]
        other_id = other.id

    chief_login = client.post(admin_url + "/auth/login", json={"username": "test-admin", "password": "test-password"})
    chief_headers = {"X-CSRF-Token": chief_login.json()["csrf_token"]}
    created = client.post(admin_url + "/settings/users", headers=chief_headers,
                          json={"username": "sales-manager", "password": "temporary-manager-password", "role": "manager"})
    assert created.status_code == 200 and created.json()["role"] == "manager"
    profile_url = f"{admin_url}/settings/users/{created.json()['id']}"
    order = client.post("/api/v1/internal/orders", **signed(payload()))
    assert order.status_code == 200
    order_url = f"{admin_url}/orders/{order.json()['id']}"

    manager = TestClient(main.app)
    login = manager.post(admin_url + "/auth/login", json={"username": "sales-manager", "password": "temporary-manager-password"})
    assert login.json()["role"] == "manager" and login.json()["must_change_password"]
    assert manager.get(admin_url + "/catalog").status_code == 403
    changed = manager.post(admin_url + "/auth/change-password", headers={"X-CSRF-Token": login.json()["csrf_token"]},
                           json={"current_password": "temporary-manager-password", "new_password": "new-manager-password"})
    assert changed.status_code == 200
    headers = {"X-CSRF-Token": manager.cookies.get("corelab_csrf")}

    catalog = manager.get(admin_url + "/catalog")
    assert catalog.status_code == 200
    assert [product["id"] for product in catalog.json()["items"]] == [own_product_id]
    assert manager.get(admin_url + "/catalog/categories").status_code == 200
    assert manager.get(f"{admin_url}/catalog/{own_product_id}").status_code == 200
    assert manager.get(f"{admin_url}/catalog/{foreign_product_id}").status_code == 404
    assert manager.get(admin_url + "/catalog", headers={"X-CoreLab-Organization-Context": str(other_id)}).status_code == 403

    assert manager.get(admin_url + "/orders").status_code == 200
    assert manager.get(order_url).json()["customer"] is None
    assert manager.patch(order_url, json={"status": "in_progress"}, headers=headers).json()["assigned_to_me"]
    assert manager.get(order_url).json()["customer"]["contact"] == "orders-test@example.invalid"
    assert client.get(order_url).json()["customer"] is None
    assert manager.get(order_url + "/pdf").headers["content-type"] == "application/pdf"
    assert manager.patch(order_url, json={"status": "completed"}, headers=headers).status_code == 200

    for method, route, body in (
        ("PATCH", f"/catalog/{own_product_id}/selection", {"selection_enabled": False}),
        ("PATCH", f"/catalog/{own_product_id}/attributes/socket", {}),
        ("DELETE", f"/catalog/{own_product_id}/attributes/socket", {}),
        ("POST", f"/catalog/{own_product_id}/recheck", {}),
        ("PATCH", "/catalog/categories/1", {}),
        ("POST", "/catalog/bulk-attributes/apply", {}),
        ("POST", "/catalog/property-file/import", {}),
        ("POST", f"/properties/products/{own_product_id}/validate", {}),
        ("GET", "/settings/organization", None),
        ("POST", "/settings/users", {"username": "forbidden", "password": "temporary-password-123"}),
        ("PUT", "/settings/organization/short-name", {"short_name": "Forbidden"}),
        ("GET", "/logs", None),
        ("GET", "/platform/users", None),
    ):
        rejected = manager.request(method, admin_url + route, headers=headers, json=body)
        assert rejected.status_code == 403, (route, rejected.text)

    for role in ("admin", "chief_admin"):
        rejected = client.patch(profile_url, headers=chief_headers, json={"username": "sales-manager", "role": role})
        assert rejected.status_code == 422
    rejected = client.post(admin_url + "/settings/users", headers=chief_headers,
                           json={"username": "legacy-user", "password": "temporary-password-123", "role": "admin"})
    assert rejected.status_code == 422
    assert client.patch(f"{admin_url}/catalog/{own_product_id}/selection", headers=chief_headers,
                        json={"selection_enabled": False}).status_code == 403
    assert client.get(admin_url + "/settings/organization").status_code == 200
    next_order = payload()
    next_order["idempotency_key"] = "c" * 64
    response = client.post("/api/v1/internal/orders", **signed(next_order))
    company_order_url = f"{admin_url}/orders/{response.json()['id']}"
    assert client.patch(company_order_url, headers=chief_headers, json={"status": "in_progress"}).json()["assigned_to_me"]
    assert client.get(company_order_url).json()["customer"]["contact"] == "orders-test@example.invalid"
    assert client.delete(profile_url, headers=chief_headers).status_code == 409


def test_company_administrator_catalog_and_properties_are_read_only(client):
    from test_catalog_views import seed

    admin_url = "/api/v1/admin"
    with db.SessionLocal() as session:
        other = Organization(name="Организация администратора CoreLab")
        session.add(other)
        session.flush()
        session.add(User(organization_id=other.id, username="catalog-platform-admin",
                         password_hash=hash_password("platform-test-password"), role="platform_admin"))
        _, category, product = seed(session)
        session.commit()
        category_id, product_id = category.id, product.id

    login = client.post(admin_url + "/auth/login", json={"username": "test-admin", "password": "test-password"})
    headers = {"X-CSRF-Token": login.json()["csrf_token"]}
    product_url = f"/catalog/{product_id}"
    category_url = f"/properties/categories/{category_id}"
    assert client.get(admin_url + product_url).status_code == 200
    assert client.get(admin_url + category_url).status_code == 200
    assert client.get(admin_url + "/properties/dictionary").status_code == 200
    assert client.post(admin_url + category_url + "/preview", headers=headers, json={}).status_code == 200
    for method, route in (
        ("PATCH", product_url + "/selection"),
        ("PATCH", product_url + "/attributes/socket"),
        ("DELETE", product_url + "/attributes/socket"),
        ("POST", product_url + "/recheck"),
        ("PATCH", f"/catalog/categories/{category_id}"),
        ("POST", "/catalog/bulk-attributes/preview"),
        ("POST", "/catalog/bulk-attributes/apply"),
        ("POST", "/catalog/property-file/import?apply=true"),
        ("POST", category_url + "/defaults"),
        ("POST", category_url + "/rules"),
        ("POST", category_url + "/check"),
        ("PATCH", "/properties/rules/1"),
        ("DELETE", "/properties/rules/1"),
        ("POST", f"/properties/products/{product_id}/validate"),
        ("POST", "/properties/dictionary/1/merge"),
        ("DELETE", "/properties/dictionary/1"),
        ("POST", "/properties/dictionary/1/values"),
        ("PATCH", "/properties/dictionary/1/values"),
        ("DELETE", "/properties/dictionary/1/values"),
        ("PUT", "/settings/product-links"),
    ):
        response = client.request(method, admin_url + route, headers=headers, json={})
        assert response.status_code == 403, (route, response.text)

    assert client.put(admin_url + "/settings/organization/short-name", headers=headers,
                      json={"short_name": "Рабочее название"}).status_code == 200

    platform = TestClient(main.app)
    login = platform.post(admin_url + "/auth/login", json={"username": "catalog-platform-admin", "password": "platform-test-password"})
    platform_headers = {"X-CSRF-Token": login.json()["csrf_token"]}
    assert platform.get(admin_url + product_url).status_code == 404
    entered = platform.post(admin_url + "/platform/organization-context", headers=platform_headers, json={"organization_id": 1})
    platform_headers["X-CoreLab-Organization-Context"] = entered.json()["organization_context"]
    assert platform.patch(admin_url + product_url + "/selection", headers=platform_headers,
                          json={"selection_enabled": False}).status_code == 200
    assert platform.post(admin_url + category_url + "/check", headers=platform_headers).status_code == 200


def test_logout_requires_csrf_and_clears_session(client):
    login = client.post("/api/v1/admin/auth/login", json={"username": "test-admin", "password": "test-password"})
    csrf = login.json()["csrf_token"]
    assert client.post("/api/v1/admin/auth/logout").status_code == 403
    logout = client.post("/api/v1/admin/auth/logout", headers={"X-CSRF-Token": csrf})
    assert logout.status_code == 200
    assert client.get("/api/v1/admin/auth/me").status_code == 401


def test_nonlocal_bootstrap_password_must_be_changed(client):
    with db.SessionLocal() as session:
        session.add(User(username="first-login", password_hash=hash_password("temporary-password"), role="manager", must_change_password=True)); session.commit()
    login = client.post("/api/v1/admin/auth/login", json={"username": "first-login", "password": "temporary-password"})
    csrf = login.json()["csrf_token"]
    assert login.json()["must_change_password"] is True
    assert client.get("/api/v1/admin/catalog").status_code == 403
    changed = client.post("/api/v1/admin/auth/change-password", headers={"X-CSRF-Token": csrf},
                          json={"current_password": "temporary-password", "new_password": "a-new-long-password"})
    assert changed.status_code == 200
    assert client.get("/api/v1/admin/catalog").status_code == 200

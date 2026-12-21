"""Client price lists and controls for the complete P1 catalogue refresh."""
from datetime import timedelta
from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, ConfigDict, Field
from fastapi.responses import FileResponse
from pathlib import Path
from sqlalchemy import Integer, bindparam, func, or_, select, text
from sqlalchemy.orm import Session
from .db import get_db
from .models import AuditLog, CatalogSource, ImportLog, P1SyncSetting, Product, ProductSourceLink, SupplierOffer
from .catalog_import import SOURCE_CODE, SOURCE_ENDPOINT
from .p1_sync import over_organization_id, utcnow
from .p1_prices import p1_city_loan_prices


class RefreshSchedule(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    enabled: bool
    interval_minutes: int = Field(ge=1, le=1440)


def latest_import(db, source_id):
    return db.scalar(select(ImportLog).where(
        ImportLog.source_id == source_id, ImportLog.status == "completed"
    ).order_by(ImportLog.id.desc()).limit(1))


def refresh_status(row, latest):
    return {
        "configured": bool(row and row.encrypted_token),
        "enabled": row.enabled if row else False,
        "interval_minutes": row.interval_minutes if row else 30,
        "next_run_at": row.next_run_at if row else None,
        "status": ("queued" if row.requested_at else row.status) if row else "idle",
        "last_error": row.last_error if row else None,
        "snapshot_at": latest.source_downloaded_at if latest else None,
    }


def source_router(admin_dependency, csrf_dependency):
    router = APIRouter(prefix="/api/v1/admin/sources", dependencies=[Depends(admin_dependency)])

    @router.get("/price-list-template.xls")
    def price_list_template():
        return FileResponse(Path(__file__).parent / "templates" / "price-list-template.xls",
                            media_type="application/vnd.ms-excel", filename="price-list-template.xls")

    @router.get("")
    def sources(db: Session = Depends(get_db)):
        result = []
        over_id = over_organization_id(db)
        for source in db.scalars(select(CatalogSource).where(CatalogSource.code != "corelab").order_by(CatalogSource.id)):
            count = db.scalar(select(func.count()).select_from(SupplierOffer).where(SupplierOffer.source_id == source.id, SupplierOffer.is_current.is_(True)))
            latest = latest_import(db, source.id)
            item = {"id": source.id, "name": source.name, "code": source.code, "total": count, "is_active": source.is_active,
                    "downloaded_at": latest.source_downloaded_at if latest else None}
            if source.code == SOURCE_CODE and source.is_active and source.endpoint == SOURCE_ENDPOINT and source.organization_id == over_id:
                item["can_refresh"] = True
            result.append(item)
        return {"items": result}

    def p1_source(db, source_id):
        source = db.get(CatalogSource, source_id)
        if (source is None or source.code != SOURCE_CODE or not source.is_active or source.endpoint != SOURCE_ENDPOINT
                or source.organization_id != db.info.get("organization_id") or source.organization_id != over_organization_id(db)):
            raise HTTPException(404, "Источник P1 недоступен для этой организации.")
        return source

    def configured_p1(db, source):
        row = db.get(P1SyncSetting, source.organization_id, with_for_update=True)
        if not row or not row.encrypted_token:
            raise HTTPException(409, "На сервере не настроен ключ P1.")
        return row

    @router.get("/{source_id}/refresh")
    def get_refresh(source_id: int, db: Session = Depends(get_db)):
        source = p1_source(db, source_id)
        return refresh_status(db.get(P1SyncSetting, source.organization_id), latest_import(db, source_id))

    @router.put("/{source_id}/refresh", dependencies=[Depends(csrf_dependency)])
    def update_refresh(source_id: int, body: RefreshSchedule, db: Session = Depends(get_db),
                       user=Depends(admin_dependency)):
        source = p1_source(db, source_id)
        row = configured_p1(db, source)
        if (row.enabled, row.interval_minutes) != (body.enabled, body.interval_minutes):
            row.enabled = body.enabled
            row.interval_minutes = body.interval_minutes
            row.next_run_at = utcnow() + timedelta(minutes=body.interval_minutes) if body.enabled else None
            db.add(AuditLog(organization_id=source.organization_id, user_id=user.id, action="settings.p1_schedule",
                            object_type="source", object_id=str(source.id), details=body.model_dump()))
        response = refresh_status(row, latest_import(db, source_id))
        db.commit()
        return response

    @router.post("/{source_id}/refresh", status_code=202, dependencies=[Depends(csrf_dependency)])
    def request_refresh(source_id: int, db: Session = Depends(get_db), user=Depends(admin_dependency)):
        source = p1_source(db, source_id)
        row = configured_p1(db, source)
        if row.status == "running" or row.requested_at is not None:
            raise HTTPException(409, "Обновление P1 уже запущено.")
        row.requested_at = utcnow()
        row.last_error = None
        db.add(AuditLog(organization_id=source.organization_id, user_id=user.id, action="settings.p1_refresh_requested",
                        object_type="source", object_id=str(source.id)))
        response = refresh_status(row, latest_import(db, source_id))
        db.commit()
        return response

    @router.get("/{source_id}/price-history/{sku}")
    def price_history(source_id: int, sku: str, limit: int = Query(50, ge=1, le=100),
                      before_import: int | None = Query(None, ge=1), db: Session = Depends(get_db)):
        source = p1_source(db, source_id)
        rows = db.execute(text("""
            SELECT history.import_id, coalesce(run.source_downloaded_at, run.finished_at) AS recorded_at,
                   history.prices
            FROM supplier_offers AS offer
            JOIN p1_price_history AS history ON history.offer_id = offer.id
            JOIN import_logs AS run ON run.id = history.import_id
            WHERE offer.source_id = :source_id AND offer.organization_id = :organization_id
              AND offer.sku = :sku AND run.status = 'completed'
              AND (:before_import IS NULL OR history.import_id < :before_import)
            ORDER BY history.import_id DESC
            LIMIT :limit
        """).bindparams(bindparam("before_import", type_=Integer)), {
            "source_id": source_id, "organization_id": source.organization_id,
            "sku": sku, "before_import": before_import, "limit": limit + 1,
        }).mappings().all()
        return {"items": [{"import_id": row["import_id"], "recorded_at": row["recorded_at"], "prices": {
                    "city_loan_prices": p1_city_loan_prices(row["prices"]),
                    "priceBonus": row["prices"].get("priceBonus"),
                    "priceSpecial": row["prices"].get("priceSpecial"),
                }} for row in rows[:limit]],
                "next_before_import": rows[limit - 1]["import_id"] if len(rows) > limit else None}

    @router.get("/{source_id}/products")
    def products(source_id: int, q: str = Query("", max_length=200), category: str = "",
                 archived: str = Query("all", pattern="^(all|active|archived)$"),
                 presence: str = Query("current", pattern="^(all|current|missing)$"),
                 sort: str = Query("name", pattern="^(name|price_asc|price_desc)$"),
                 page: int = Query(1, ge=1), page_size: int = Query(25, ge=1, le=100),
                 db: Session = Depends(get_db)):
        source = db.get(CatalogSource, source_id)
        if source is None or source.code == "corelab":
            raise HTTPException(404, "Source not found")
        raw = SupplierOffer.raw_data
        name, article, maker = (raw[key].astext for key in ("name", "article", "manufacturer"))
        cat = raw["category"].astext
        conditions = [SupplierOffer.source_id == source_id]
        if presence == "current":
            conditions.append(SupplierOffer.is_current.is_(True))
        elif presence == "missing":
            conditions.append(SupplierOffer.is_current.is_(False))
        if q.strip():
            conditions.append(or_(*(column.icontains(q.strip(), autoescape=True) for column in
                                    (name, article, maker, SupplierOffer.sku))))
        if category:
            conditions.append(cat == category)
        if archived != "all":
            conditions.append(SupplierOffer.is_archived.is_(True) if archived == "archived" else SupplierOffer.is_archived.is_not(True))
        total = db.scalar(select(func.count()).select_from(SupplierOffer).where(*conditions))
        if source.code == SOURCE_CODE:
            sort = "name"
        effective_price = func.nullif(SupplierOffer.price, 0)
        order = {"name": name.asc(), "price_asc": effective_price.asc().nulls_last(),
                 "price_desc": effective_price.desc().nulls_last()}[sort]
        rows = db.execute(select(SupplierOffer, ProductSourceLink.product_id, Product.name)
                          .outerjoin(ProductSourceLink, ProductSourceLink.offer_id == SupplierOffer.id)
                          .outerjoin(Product, Product.id == ProductSourceLink.product_id)
                          .where(*conditions).order_by(order, SupplierOffer.id)
                          .offset((page - 1) * page_size).limit(page_size)).all()
        categories = list(db.scalars(select(cat).where(SupplierOffer.source_id == source_id,
                            cat.is_not(None), cat != "").distinct().order_by(cat)))
        return {"total": total, "categories": categories, "items": [
            {"id": offer.id, "sku": offer.sku, "name": offer.raw_data.get("name"),
             "article": offer.raw_data.get("article"), "manufacturer": offer.raw_data.get("manufacturer"),
             "category": offer.raw_data.get("category"),
             **({"city_loan_prices": p1_city_loan_prices(offer.raw_data)} if source.code == SOURCE_CODE
                else {"price": offer.price}),
             "price_bonus": offer.raw_data.get("priceBonus"), "price_special": offer.raw_data.get("priceSpecial"),
             "archived": offer.is_archived, "warehouses": offer.raw_data.get("dealersData") or [],
             "is_current": offer.is_current,
             "link_status": "linked" if product_id else "unlinked",
             "core_product_id": product_id, "core_product_name": product_name}
            for offer, product_id, product_name in rows]}

    return router

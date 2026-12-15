"""Administrative settings for the OVER Bitrix order API."""
from http.client import HTTPException as HTTPClientError, HTTPSConnection
import json
import re
from urllib.parse import urlencode

from cryptography.fernet import InvalidToken
from fastapi import APIRouter, Depends, HTTPException, Request, Response
from sqlalchemy.orm import Session
from starlette.concurrency import run_in_threadpool

from .data_encryption import decrypt, encrypt
from .db import get_db
from .models import AuditLog, Organization

HOST = "over-shop.kz"
PURPOSE = "bitrix-sale-webhook-v1"
WEBHOOK = re.compile(r"https://over-shop\.kz(/rest/[1-9][0-9]{0,18}/[A-Za-z0-9_-]{8,256})/?")
METHODS = ("sale.order.tryModify", "sale.order.modify", "sale.order.list", "sale.order.get")
MAX_RESPONSE = 16_384


def webhook_path(value):
    match = WEBHOOK.fullmatch(value.strip()) if isinstance(value, str) else None
    if match is None:
        raise HTTPException(422, "Укажите базовый HTTPS-адрес входящего вебхука over-shop.kz.")
    return match[1]


def check_methods(path):
    results = []
    for method in METHODS:
        item = {"method": method, "http_status": None, "exists": None, "available": None}
        connection = HTTPSConnection(HOST, timeout=4)
        try:
            connection.request("POST", path + "/method.get.json", urlencode({"name": method}),
                               {"Content-Type": "application/x-www-form-urlencoded", "Accept": "application/json"})
            response = connection.getresponse()
            item["http_status"] = response.status
            if response.status == 200:
                body = response.read(MAX_RESPONSE + 1)
                if len(body) <= MAX_RESPONSE:
                    payload = json.loads(body)
                    result = payload.get("result") if isinstance(payload, dict) else None
                    if isinstance(result, dict):
                        for key, name in (("isExisting", "exists"), ("isAvailable", "available")):
                            if type(result.get(key)) is bool:
                                item[name] = result[key]
        except (OSError, HTTPClientError, ValueError, RecursionError):
            pass
        finally:
            connection.close()
        results.append(item)
    return {"ok": all(item["exists"] and item["available"] for item in results), "methods": results}


def no_cache(response: Response):
    response.headers["Cache-Control"] = "no-store"


def bitrix_settings_router(admin, csrf):
    router = APIRouter(prefix="/api/v1/admin/settings/bitrix", dependencies=[Depends(no_cache)])

    @router.get("")
    def status(user=Depends(admin), db: Session = Depends(get_db)):
        from .bitrix_orders import LOCATIONS, order_city

        org = db.get(Organization, user.organization_id)
        return {"configured": bool(org.bitrix_webhook_ciphertext),
                "order_regions": {city: order_city({"city": city})
                                  for city in (*LOCATIONS, "Другой город")}}

    @router.put("", dependencies=[Depends(csrf)])
    async def save(request: Request, user=Depends(admin), db: Session = Depends(get_db)):
        raw = await request.body()
        if len(raw) > 1024:
            raise HTTPException(413, "Слишком большой запрос.")
        try:
            data = json.loads(raw)
        except (ValueError, RecursionError):
            data = None
        if not isinstance(data, dict) or set(data) != {"webhook_url"}:
            raise HTTPException(422, "Укажите адрес вебхука.")
        path = webhook_path(data["webhook_url"])
        org = db.get(Organization, user.organization_id, with_for_update=True)
        org.bitrix_webhook_ciphertext = encrypt(path.encode(), PURPOSE)
        db.add(AuditLog(organization_id=org.id, user_id=user.id, action="bitrix.webhook_saved",
                        object_type="organization", object_id=str(org.id), details={}))
        db.commit()
        return {"configured": True}

    @router.post("/check", dependencies=[Depends(csrf)])
    async def check(user=Depends(admin), db: Session = Depends(get_db)):
        org = db.get(Organization, user.organization_id)
        ciphertext = org.bitrix_webhook_ciphertext
        db.close()
        if not ciphertext:
            raise HTTPException(409, "Сначала сохраните адрес вебхука.")
        try:
            path = webhook_path(f"https://{HOST}" + decrypt(ciphertext, PURPOSE).decode())
        except (InvalidToken, UnicodeError, HTTPException):
            raise HTTPException(409, "Не удалось прочитать вебхук. Сохраните адрес ещё раз.") from None
        return await run_in_threadpool(check_methods, path)

    return router

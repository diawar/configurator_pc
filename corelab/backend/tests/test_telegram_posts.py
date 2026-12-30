from collections import Counter
from base64 import b64encode
from io import BytesIO
from types import SimpleNamespace
from unittest.mock import Mock

from fastapi import FastAPI, HTTPException, Request
from fastapi.testclient import TestClient
from PIL import Image

from app import telegram_posts
from app.db import get_db
from app.models import Organization
from app.organization_operations import Operations
from app.telegram_posts import catalogue_price


def offer(dealers, *, price=None, price_bonus=None, city_prices=None):
    return SimpleNamespace(
        price=price, price_bonus=price_bonus,
        raw_data={"dealersData": dealers, "overCityPrices": city_prices or []},
    )


def operations(routes):
    return Operations.model_validate({
        "branches": [
            {"code": "A", "name": "Филиал Алматы", "city": "Алматы", "source_label": "ALP"},
            {"code": "P", "name": "Филиал Павлодар", "city": "Павлодар", "source_label": "PAV"},
        ],
        "routes": routes,
    })


def test_selects_city_bonus_and_multiplies_saved_quantity():
    stock = [
        ("cpu", offer(["ALP (1)"], price=46000, price_bonus=41000, city_prices=[{"city": "Павлодар", "bonusPrice": 42000, "price": 45000}])),
        ("fans", offer(["PAV (3)"], price=3000, price_bonus=2500.25, city_prices=[{"city": "Павлодар", "price": 3001.5}])),
    ]
    result = catalogue_price(Counter(cpu=1, fans=2), stock, operations([
        {"from_branch": "A", "to_branch": "P", "workdays": 3},
    ]), "Павлодар", p1=True)
    assert result == {"available": True, "club_price": "47000.50", "loan_price": "51010.00"}


def test_club_promotion_is_per_unit_and_does_not_change_loan():
    settings = operations([]).model_dump()
    settings["promotion"] = dict(name="Зима", enabled=True, start="2020-01-01", end="2099-01-01", percent=7)
    result = catalogue_price(Counter(ram=2), [("ram", offer(["PAV (3)"], price=117000, price_bonus=114760, city_prices=[{"city": "Павлодар", "price": 117998}]))],
                             Operations.model_validate(settings), "Павлодар", p1=True)
    assert result == {"available": True, "club_price": "213454", "loan_price": "236000.00"}


def test_post_pricing_uses_astana_cutoff_to_the_minute():
    from datetime import datetime
    settings = operations([]).model_dump()
    settings["promotion"] = dict(name="Зима", enabled=True, start="2026-12-10", start_time="10:00",
                                 end="2026-12-30", end_time="19:00", percent=7)
    config = Operations.model_validate(settings)
    stock = [("ram", offer(["PAV (3)"], price=118000, price_bonus=114760))]

    def prices(at):
        return catalogue_price(Counter(ram=2), stock, config, "Павлодар", p1=True, now=datetime.fromisoformat(at))

    before, after = prices("2026-12-30T13:59:59Z"), prices("2026-12-30T14:00:00Z")
    assert before["loan_price"] == after["loan_price"] == "236000.00"
    assert float(before["club_price"]) == 213454
    assert float(after["club_price"]) == 229520


def test_ignores_stock_that_has_no_route_or_not_enough_units():
    stock = [
        ("cpu", offer(["ALP (5)"], price_bonus=40000)),
        ("fans", offer(["PAV (1)", "ALP (5)"], price_bonus=2500)),
    ]
    assert catalogue_price(Counter(cpu=1, fans=2), stock, operations([]), "Павлодар", p1=True) == {
        "available": False, "club_price": None, "loan_price": None,
    }


def test_missing_city_price_falls_back_to_general_price():
    stock = [
        ("cpu", offer(["PAV (2)"], price=42300, price_bonus=40000,
                      city_prices=[{"city": "Павлодар", "price": 45000}])),
        ("gpu", offer(["PAV (2)"], price=399561, price_bonus=484985,
                      city_prices=[{"city": "Алматы", "price": 510000}])),
    ]
    assert catalogue_price(Counter(cpu=1, gpu=1), stock, operations([]), "Павлодар", p1=True) == {
        "available": True, "club_price": "524985.00", "loan_price": "444565.00",
    }


def test_does_not_report_partial_club_price():
    stock = [
        ("cpu", offer(["PAV (2)"], price_bonus=40000)),
        ("fans", offer(["PAV (2)"])),
    ]
    assert catalogue_price(Counter(cpu=1, fans=2), stock, operations([]), "Павлодар", p1=True) == {
        "available": True, "club_price": None, "loan_price": None,
    }


def test_publish_requires_csrf_and_current_loan_price(monkeypatch):
    org = SimpleNamespace(id=1, operations=operations([]).model_dump(mode="json"))
    db = SimpleNamespace(get=lambda model, _: org if model is Organization else None,
                         scalar=lambda _: "build_ready",
                         execute=lambda _: [("p1:1", offer(["PAV (2)", "ALP (1)"], price=41300, price_bonus=39000,
                                                          city_prices=[{"city": "Павлодар", "price": 41999},
                                                                       {"city": "Алматы", "price": 40999, "bonusPrice": 38000}]))])
    row = SimpleNamespace(id=8, status="build_ready", snapshot={
        "city": "Павлодар", "parts": [{"name": "Процессор", "skuOver": "1", "quantity": 1}],
    })
    monkeypatch.setattr(telegram_posts, "load_admin_order", lambda *_: row)
    monkeypatch.setattr(telegram_posts, "publishing_token", lambda _: "token")
    send = Mock(return_value={"message_id": 23, "url": "https://t.me/over_shop_kz/23"})
    monkeypatch.setattr(telegram_posts, "deliver_post", send)

    def admin():
        return SimpleNamespace(id=7, organization_id=1)

    def csrf(request: Request):
        if request.headers.get("X-CSRF-Token") != "test":
            raise HTTPException(403)

    app = FastAPI()
    app.include_router(telegram_posts.telegram_posts_router(admin, csrf))
    app.dependency_overrides[get_db] = lambda: db
    client = TestClient(app)
    assert telegram_posts.post_reviews.Plan().city == "Алматы"
    assert telegram_posts.post_reviews.Plan(city="Павлодар").city == "Павлодар"
    default = telegram_posts.current_calculation(db, 1, 8, None)
    assert (default["city"], default["loan_price"], default["club_price"]) == ("Алматы", "41000.00", "38000.00")
    assert telegram_posts.current_calculation(db, 1, 8, "Павлодар")["loan_price"] == "42000.00"
    photo = BytesIO()
    Image.new("RGB", (1080, 1080)).save(photo, "JPEG")
    body = {"order_id": 8, "city": "Павлодар", "loan_price": "41000",
            "caption": "Готовый ПК", "photo": b64encode(photo.getvalue()).decode()}
    url = "/api/v1/admin/telegram-posts/publish"
    assert client.post(url, json=body).status_code == 403
    assert client.post(url, json=body, headers={"X-CSRF-Token": "test"}).status_code == 409
    send.assert_not_called()
    assert client.post(url, json={**body, "loan_price": "42000"}, headers={"X-CSRF-Token": "test"}).json() == {
        "message_id": 23, "url": "https://t.me/over_shop_kz/23",
    }
    send.assert_called_once()

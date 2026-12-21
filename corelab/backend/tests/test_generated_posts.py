import json
from types import SimpleNamespace
from unittest.mock import Mock

import pytest
from fastapi import HTTPException

from app import mini_views, post_reviews as reviews, telegram_posts as posts
from test_telegram_posts import offer, operations


def test_generated_post_is_private_and_repriced(monkeypatch):
    org = SimpleNamespace(operations=operations([]).model_dump(mode="json"))
    db = Mock()
    db.get.return_value = org
    db.scalars.return_value = []
    monkeypatch.setattr(reviews, "recent_rigs", lambda *_: set())
    parts = [{"skuOver": str(i), "name": name, "category": category, "quantity": qty}
             for i, (name, category, qty) in enumerate([
                 ("Intel Core i5-14400", "Процессоры", 1), ("RTX 5060", "Видеокарты", 1),
                 ("DDR5 8GB", "Оперативная память", 2), ("Корпус Test", "Корпуса", 1)])]
    stock = [("p1:" + p["skuOver"], offer(["ALP (2)"], price=100000, price_bonus=80000,
              city_prices=[{"city": "Алматы", "price": 90000}])) for p in parts]
    db.execute.return_value = stock
    monkeypatch.setattr(mini_views, "builder_product_feed", lambda *_: {"items": parts})
    def run(args, **kwargs):
        request = json.loads(kwargs["input"])
        if "checkParts" in request:
            return SimpleNamespace(stdout="[true]")
        assert request["city"] == "Алматы" and request["purpose"] == "Для игр"
        return SimpleNamespace(stdout=json.dumps({"parts": parts, "purpose": request["purpose"]}))
    monkeypatch.setattr(reviews.subprocess, "run", run)
    monkeypatch.setattr(reviews, "first_photo", lambda options, _: (options[0], b"case"))
    monkeypatch.setattr(reviews, "render_cover", lambda *a, **kw: b"cover")
    links = {"items": {"3": "https://over-shop.kz/catalog/komplektuyushchie_pk/korpusa/123/"}}
    calc, image, _ = reviews.generate_post(db, reviews.Plan(), 0, links)
    assert calc["loan_price"] == "450000.00"
    row = reviews.create_review(db, SimpleNamespace(owner_id=2), calc, 9999999999, image)
    db.add.assert_called_once_with(row)
    assert row.order_id is None and row.state == "review"
    assert "DDR5 8GB × 2" in row.draft["caption"] and "Алматы" in row.draft["caption"]
    posts.verify_draft(db, 1, row.draft)
    stock[0][1].price_bonus = 99000
    with pytest.raises(HTTPException):
        posts.verify_draft(db, 1, row.draft)
    stock[0][1].price_bonus = 80000
    stock[2][1].raw_data["dealersData"] = ["ALP (1)"]
    with pytest.raises(HTTPException):
        posts.verify_draft(db, 1, row.draft)
    assert reviews.generate_post(db, reviews.Plan(), 0, links)[0] is None

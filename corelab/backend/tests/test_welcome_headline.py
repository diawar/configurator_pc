import pytest
from sqlalchemy import select

from app import main
from app.models import Organization, User
from app.settings_views import DEFAULT_WELCOME_HEADLINE
from test_catalog_views import catalog_client
from test_property_views import csrf


def test_winter_boundaries():
    from datetime import datetime
    from app.organization_operations import Promotion, festive_theme
    from app.telegram_posts import check_theme
    from fastapi import HTTPException

    promo = Promotion(enabled=True, name="Зима", percent=7, start="2026-12-10", end="2026-12-30")
    start = datetime.fromisoformat("2026-12-09T19:00:00Z")
    assert festive_theme(promo, start) is None
    promo.theme = "new_year"
    assert festive_theme(promo, datetime.fromisoformat("2026-12-09T18:59:59Z")) is None
    theme = festive_theme(promo, start)
    assert theme == festive_theme(promo, datetime.fromisoformat("2026-12-30T18:59:59Z"))
    stop = datetime.fromisoformat("2026-12-30T19:00:00Z")
    assert theme["until"] == stop.timestamp()
    assert festive_theme(promo, stop) is None
    check_theme(theme["until"], {"new_year": theme}, stop.timestamp()-1)
    with pytest.raises(HTTPException):
        check_theme(theme["until"], {"new_year": theme}, stop.timestamp())
    promo.enabled = False
    assert festive_theme(promo, start) is None


def test_timed_winter_boundaries_and_labels():
    from datetime import datetime
    from app.organization_operations import Promotion, active_promotion, festive_theme, promotion_deadline_text
    from app.telegram_posts import check_theme
    from fastapi import HTTPException

    promo = Promotion(enabled=True, theme="new_year", name="Зима", percent=7,
                      start="2026-12-10", start_time="10:00", end="2026-12-30", end_time="19:00")
    start = datetime.fromisoformat("2026-12-10T05:00:00Z")
    stop = datetime.fromisoformat("2026-12-30T14:00:00Z")
    assert active_promotion(promo, datetime.fromisoformat("2026-12-10T04:59:59Z")) is None
    assert active_promotion(promo, start) is promo
    theme = festive_theme(promo, datetime.fromisoformat("2026-12-30T13:59:59Z"))
    assert theme["until"] == stop.timestamp()
    assert promotion_deadline_text(theme) == "30.12.2026 19:00 по времени Астаны"
    assert active_promotion(promo, stop) is None
    assert festive_theme(promo, stop) is None
    with pytest.raises(HTTPException):
        check_theme(theme["until"], {"new_year": theme}, stop.timestamp())
    midnight = Promotion(**{**promo.model_dump(), "end_time": "00:00"})
    assert midnight.ends_at == datetime.fromisoformat("2026-12-29T19:00:00Z")


@pytest.mark.parametrize("start_time, end_time", [("10:00", "10:00"), ("10:00", "09:59"),
                                                ("21:00", "24:00"), ("00:60", "01:00"),
                                                ("1:00", "19:00"), ("10:00", "19:00:01")])
def test_reject_invalid_promotion_times(start_time, end_time):
    from app.organization_operations import Promotion
    with pytest.raises(ValueError):
        Promotion(enabled=True, name="Зима", percent=7, start="2026-12-30",
                  end="2026-12-30", start_time=start_time, end_time=end_time)


def test_public_winter(catalog_client):
    client, db = catalog_client
    for enabled in (True, False):
        db.get(Organization, 1).operations = {"promotion": dict(enabled=enabled, theme="new_year",
            name="Зима", percent=7, start="2020-01-01", end="2099-12-30")}
        db.commit()
        data = client.get("/api/v1/organizations/1/branding").json()
        assert ("new_year" in data) == enabled
        if enabled:
            assert data["new_year"]["percent"] == 7


def test_headline_persists_and_is_scoped_to_organization(catalog_client):
    client, db = catalog_client
    user = db.scalar(select(User))
    user.role = "chief_admin"
    db.add(Organization(id=2, name="Second"))
    db.commit()
    main.app.dependency_overrides[main.admin_user] = lambda: user
    path = "/api/v1/admin/settings/organization"
    assert client.get(path).json()["welcome_headline"] == DEFAULT_WELCOME_HEADLINE
    lines = ["  Наш опыт.  ", "Ваши идеи.", "<b>Ваш компьютер.</b>"]
    expected = [line.strip() for line in lines]
    assert client.put(path + "/welcome", json={"welcome_headline": lines}, headers=csrf(client)).status_code == 200
    db.expire_all()
    assert db.get(Organization, 1).welcome_headline == expected
    assert client.get(path).json()["welcome_headline"] == expected
    assert client.get("/api/v1/organizations/1/branding").json()["welcome_headline"] == expected
    assert client.get("/api/v1/organizations/2/branding").json()["welcome_headline"] == DEFAULT_WELCOME_HEADLINE


@pytest.mark.parametrize("lines", [["one"], ["one", " ", "three"], ["x" * 81, "two", "three"], ["one\ntwo", "two", "three"]])
def test_invalid_headline_rejected(catalog_client, lines):
    client, db = catalog_client
    user = db.scalar(select(User))
    user.role = "chief_admin"
    main.app.dependency_overrides[main.admin_user] = lambda: user
    assert client.put("/api/v1/admin/settings/organization/welcome", json={"welcome_headline": lines}, headers=csrf(client)).status_code == 422


def test_headline_requires_admin_role_and_csrf(catalog_client):
    client, db = catalog_client
    user = db.scalar(select(User))
    main.app.dependency_overrides.pop(main.admin_user)
    main.app.dependency_overrides[main.current_user] = lambda: user
    path = "/api/v1/admin/settings/organization/welcome"
    body = {"welcome_headline": DEFAULT_WELCOME_HEADLINE}
    user.role = "manager"
    assert client.put(path, json=body, headers=csrf(client)).status_code == 403
    user.role = "chief_admin"
    assert client.put(path, json=body).status_code == 403

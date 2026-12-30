from datetime import date
from types import SimpleNamespace
import pytest
from pydantic import ValidationError
from sqlalchemy import select
from app import main
from app.models import Organization, User
from app.organization_operations import Operations, Estimate, estimate, add_workdays
from test_catalog_views import catalog_client
from test_property_views import csrf

def settings(**kwargs):
    return Operations(branches=[dict(code=code, name=code, city=code, address='Address') for code in ('A', 'B')],
                      routes=[dict(from_branch='A', to_branch='B', workdays=1)], **kwargs)

def test_calendar_holidays_working_override_and_zero_days():
    config = settings(calendar_exceptions=[dict(date='2026-11-02', working=False)])
    result = estimate(config, Estimate(from_branch='A', to_branch='B', start_date='2026-10-30'))
    assert result['arrival_date'] == date(2026, 11, 3)
    assert result['ready_date'] == date(2026, 11, 5)
    assert add_workdays(date(2026, 10, 31), 0, config.branches[0]) == date(2026, 11, 3)
    config.branches[0].calendar_exceptions[0].date = date(2026, 10, 31)
    config.branches[0].calendar_exceptions[0].working = True
    assert add_workdays(date(2026, 10, 30), 1, config.branches[0]) == date(2026, 10, 31)
    with pytest.raises(ValueError, match='не разрешено'):
        estimate(config, Estimate(from_branch='B', to_branch='A', start_date='2026-10-30'))

@pytest.mark.parametrize('bad', [
    {'weekly_days_off': list(range(7))}, {'weekly_days_off':[True]}, {'weekly_days_off':[6,6]},
    {'assembly_workdays': -1}, {'assembly_workdays': 1.5},
    {'calendar_exceptions':[{'date':'2026-11-01','working':False},{'date':'2026-11-01','working':True}]},
    {'routes':[{'from_branch':'missing','to_branch':'missing','workdays':1}]},
])
def test_invalid_settings_rejected(bad):
    with pytest.raises(ValidationError): Operations(**bad)

@pytest.mark.parametrize("patch", [{"active": False}, {"kind": "warehouse"}, {"city": ""}])
def test_intercity_branch_must_be_an_active_pickup_branch_with_a_city(patch):
    body = settings().model_dump()
    body["intercity_branch_code"] = "A"
    assert Operations.model_validate(body).intercity_branch_code == "A"
    body["branches"][0].update(patch)
    with pytest.raises(ValidationError, match="междугороднего"):
        Operations.model_validate(body)

def test_intercity_delivery_requires_public_terms_and_an_assembly_branch():
    assert settings().intercity_delivery is None
    with pytest.raises(ValidationError):
        settings(intercity_branch_code="A", intercity_delivery={"terms": "  "})
    with pytest.raises(ValidationError, match="публичную ссылку HTTPS"):
        settings(intercity_branch_code="A", intercity_delivery={"terms": "Курьер", "contact_url": "http://example.com"})
    with pytest.raises(ValidationError, match="основной филиал"):
        settings(intercity_delivery={"terms": "Курьер"})
    policy = {"terms": "Стоимость по тарифу перевозчика", "terms_url": "https://example.com/delivery"}
    assert settings(intercity_branch_code="A", intercity_delivery=policy).model_dump(mode="json")["intercity_delivery"]["terms_url"] == policy["terms_url"]
    one_city = [{"code": "A", "name": "Филиал", "city": "Караганда"}]
    assert Operations(branches=one_city, intercity_delivery=policy).intercity_branch_code is None

def test_save_reload_conflict_tenant_and_csrf(catalog_client):
    client, db = catalog_client
    user = db.scalar(select(User))
    main.app.dependency_overrides[main.chief_admin_user] = lambda: user
    db.add(Organization(id=2, name='Other')); db.commit()
    url = '/api/v1/admin/settings/organization/operations'
    body = settings(calendar_exceptions=[dict(date='2026-11-02', working=False, note='Праздник')]).model_dump(mode='json')
    assert client.put(url, json=body).status_code == 403
    headers = csrf(client)
    saved = client.put(url, json=body, headers=headers)
    assert saved.status_code == 200, saved.text
    assert client.get(url).json()['branches'][0]['calendar_exceptions'] == body['branches'][0]['calendar_exceptions']
    assert client.put(url, json=body, headers=headers).status_code == 409
    result = client.post(url+'/estimate', headers=headers, json=dict(from_branch='A', to_branch='B',start_date='2026-10-30'))
    assert result.json()['ready_date'] == '2026-11-05'
    main.app.dependency_overrides[main.admin_user] = lambda: SimpleNamespace(id=user.id, organization_id=2)
    assert 'calendar_exceptions' not in client.get(url).json()
    assert db.get(Organization, 2).operations is None
    template = client.get('/api/v1/admin/sources/price-list-template.xls')
    assert template.status_code == 200
    assert template.content[:8] == bytes.fromhex('D0CF11E0A1B11AE1')

def test_timed_promotion_roundtrip_does_not_change_logistics(catalog_client):
    client, db = catalog_client
    user = db.scalar(select(User))
    main.app.dependency_overrides[main.chief_admin_user] = lambda: user
    url = '/api/v1/admin/settings/organization/operations'
    headers = csrf(client)
    promo = dict(enabled=True, theme="new_year", name="Новогодняя акция", percent=7,
                 start="2026-12-10", start_time="10:00", end="2026-12-30", end_time="19:00")
    body = settings(promotion=promo).model_dump(mode='json')
    assert client.put(url, json=body, headers=headers).status_code == 200
    saved = client.get(url).json()
    assert saved == {**body, "version": body["version"] + 1}
    invalid = {**saved, "promotion": {**promo, "end": promo["start"], "end_time": "09:59"}}
    assert client.put(url, json=invalid, headers=headers).status_code == 422
    assert client.get(url).json() == saved


def test_manager_cannot_save_operations(catalog_client):
    client, db = catalog_client
    user = db.scalar(select(User))
    user.role = "manager"
    main.app.dependency_overrides.pop(main.admin_user)
    main.app.dependency_overrides[main.current_user] = lambda: user
    response = client.put('/api/v1/admin/settings/organization/operations', json={}, headers=csrf(client))
    assert response.status_code == 403


def test_independent_sender_receiver_and_assembly_calendars():
    config = settings()
    config.branches[0].weekly_days_off = [6]  # Sender works Saturdays.
    config.branches[1].weekly_days_off = [0, 5, 6]  # Receiver also closes Mondays.
    result = estimate(config, Estimate(from_branch='A', to_branch='B', start_date='2026-10-30'))
    assert result['start_date'] == date(2026, 10, 30)
    assert result['arrival_date'] == date(2026, 11, 3)
    assert result['ready_date'] == date(2026, 11, 5)
    # Local stock still waits for the assembly branch's next working day.
    local = estimate(config, Estimate(from_branch='B', to_branch='B', start_date='2026-10-31'))
    assert local['arrival_date'] == date(2026, 11, 3)
    assert local['ready_date'] == date(2026, 11, 5)


def test_old_calendar_is_copied_to_independent_branches_and_not_exposed():
    config = settings(calendar_exceptions=[dict(date='2026-11-02', working=False)])
    assert 'calendar_exceptions' not in config.model_dump()
    config.branches[0].calendar_exceptions[0].working = True
    assert config.branches[1].calendar_exceptions[0].working is False
    invalid = config.model_dump(mode='json')
    invalid['branches'][1]['weekly_days_off'] = list(range(7))
    with pytest.raises(ValidationError):
        Operations.model_validate(invalid)


def test_migration_preserves_routes_and_existing_branch_calendars():
    import importlib.util
    from pathlib import Path
    spec = importlib.util.spec_from_file_location('branch_migration', Path(__file__).parents[1] / 'alembic/versions/0022_branch_calendars.py')
    migration = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(migration)
    original = {'version': 4, 'weekly_days_off': [6], 'calendar_exceptions': [{'date':'2026-11-02','working':False}],
                'branches': [{'code':'A'}, {'code':'B', 'weekly_days_off':[]}], 'routes':[{'from_branch':'A','to_branch':'B','workdays':1}]}
    result = migration.migrate_operations(original)
    assert result['version'] == 5
    assert result['routes'] == original['routes']
    assert result['branches'][0]['weekly_days_off'] == [6]
    assert result['branches'][1]['weekly_days_off'] == []
    assert 'calendar_exceptions' not in result
    result['branches'][0]['calendar_exceptions'][0]['working'] = True
    assert result['branches'][1]['calendar_exceptions'][0]['working'] is False

def test_route_arrival_floor_is_persisted_and_only_applies_to_transfers():
    base = settings(assembly_workdays=1).model_dump(mode="json")
    base["routes"][0]["arrival_not_before"] = "2027-01-08"
    config = Operations.model_validate(base)
    assert config.model_dump(mode="json")["routes"][0]["arrival_not_before"] == "2027-01-08"
    transfer = estimate(config, Estimate(from_branch="A", to_branch="B", start_date="2026-12-28"))
    assert transfer["arrival_date"] == date(2027, 1, 8)
    assert transfer["ready_date"] == date(2027, 1, 11)
    local = estimate(config, Estimate(from_branch="B", to_branch="B", start_date="2026-12-28"))
    assert local["arrival_date"] == date(2026, 12, 28)
    assert estimate(config, Estimate(from_branch="A", to_branch="B", start_date="2027-01-11"))["arrival_date"] == date(2027, 1, 12)

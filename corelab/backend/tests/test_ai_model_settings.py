from types import SimpleNamespace
from fastapi import FastAPI, HTTPException, Request
from fastapi.testclient import TestClient
from app.db import get_db
from app.settings_views import settings_router


def setup():
    row = SimpleNamespace(model_id='gpt-5.5', encrypted_api_key='unchanged-ciphertext')
    class DB:
        info = {'organization_id': 7}
        entries = []
        commits = 0
        missing = False
        def get(self, model, key):
            assert key == (7, 'openai')
            return None if self.missing else row
        def add(self, entry):
            self.entries.append(entry)
        def commit(self):
            self.commits += 1
    db = DB()
    def admin():
        return SimpleNamespace(id=3, organization_id=1)
    def chief(request: Request):
        if request.headers.get('test-role') != 'chief':
            raise HTTPException(403)
        return admin()
    def csrf(request: Request):
        if request.headers.get('test-csrf') != 'valid':
            raise HTTPException(403)
    app = FastAPI()
    app.include_router(settings_router(admin, chief, csrf))
    app.dependency_overrides[get_db] = lambda: db
    return TestClient(app), db, row


def test_change_model_preserves_key_and_uses_scoped_organization():
    client, db, row = setup()
    response = client.patch('/api/v1/admin/settings/ai/openai/model',
        json={'model_id': 'gpt-6-luna'}, headers={'test-role':'chief', 'test-csrf':'valid'})
    assert response.status_code == 200
    assert response.json()['model_id'] == 'gpt-6-luna'
    assert row.encrypted_api_key == 'unchanged-ciphertext'
    assert db.commits == 1
    assert db.entries[-1].organization_id == 7
    assert db.entries[-1].details['key_changed'] is False


def test_model_change_requires_chief_csrf_valid_id_and_existing_key():
    client, db, row = setup()
    url = '/api/v1/admin/settings/ai/openai/model'
    for headers in [{}, {'test-role':'chief'}, {'test-csrf':'valid'}]:
        assert client.patch(url, json={'model_id':'gpt-6-luna'}, headers=headers).status_code == 403
    headers = {'test-role':'chief', 'test-csrf':'valid'}
    assert client.patch(url, json={'model_id':'invalid/model'}, headers=headers).status_code == 422
    assert client.patch(url, json={'model_id':'gpt-6-luna','api_key':'unexpected'}, headers=headers).status_code == 422
    db.missing = True
    assert client.patch(url, json={'model_id':'gpt-6-luna'}, headers=headers).status_code == 409
    assert db.commits == 0
    assert row.model_id == 'gpt-5.5'

import pytest
from fastapi import HTTPException
from app.dialogue_views import _decode_openai


def test_failed_response_with_explicit_billing_error_is_not_a_generic_502(caplog):
    with pytest.raises(HTTPException) as exc:
        _decode_openai({"status": "failed", "error": {"code": "credit_balance_exhausted", "message": "private"}})
    assert exc.value.status_code == 402
    assert "credit_balance_exhausted" in caplog.text and "private" not in caplog.text

@pytest.mark.parametrize('status,reason,tokens,expected', [
    ('incomplete', 'max_output_tokens', 2400, 'reason=max_output_tokens output_tokens=2400'),
    ('private status', 'private reason', 'private usage', 'reason=unknown output_tokens=None'),
])
def test_incomplete_diagnostics_are_allowlisted(caplog, status, reason, tokens, expected):
    with pytest.raises(HTTPException) as error:
        _decode_openai({'status':status, 'incomplete_details':{'reason':reason},
                        'usage':{'output_tokens':tokens}, 'output':'private output'})
    assert error.value.status_code == 502
    assert error.value.detail == {'code': 'ai_output_limit' if status == 'incomplete' and reason == 'max_output_tokens' else 'ai_response_incomplete'}
    assert expected in caplog.text
    assert 'private' not in caplog.text

@pytest.mark.parametrize('status,reason', [('failed','max_output_tokens'), ('incomplete','content_filter')])
def test_only_confirmed_token_exhaustion_allows_compact_recovery(status, reason):
    with pytest.raises(HTTPException) as error:
        _decode_openai({'status':status, 'incomplete_details':{'reason':reason}})
    assert error.value.detail == {'code':'ai_response_incomplete'}

@pytest.mark.parametrize('mode,effort,tokens', [
    ('dialogue', 'low', 2400),
    ('planner_fast', 'low', 4096),
    ('planner_review', 'medium', 8192),
    ('planner', 'medium', 8192),
    ('audit_fast', 'low', 8192),
    ('audit_recovery', 'medium', 16384),
    ('selection_recovery', 'low', 16384),
])
def test_selection_and_independent_audit_have_room_for_reasoning_and_complete_json(monkeypatch, mode, effort, tokens):
    from types import SimpleNamespace
    from app import dialogue_views as views
    monkeypatch.setattr(views, 'decrypt_key', lambda _: 'test-key')
    schema={'type':'object','additionalProperties':False,'properties':{'action':{'type':'string'}},'required':['action']}
    def request(key,payload):
        assert payload['max_output_tokens']==tokens
        assert payload['reasoning']['effort']==effort
        assert payload['store'] is False
        assert payload['text']['format']['strict'] is True
        return {'status':'completed','output':[{'type':'message','content':[{'type':'output_text','text':'{"action":"ok"}'}]}]}
    monkeypatch.setattr(views,'openai_request',request)
    row=SimpleNamespace(provider='openai',model_id='gpt-6-luna',encrypted_api_key='unused')
    assert views._dialogue(row,'Return JSON',[{'role':'user','content':'test'}],schema,mode)=={'action':'ok'}

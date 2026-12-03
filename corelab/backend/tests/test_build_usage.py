from types import SimpleNamespace

import pytest
from fastapi import HTTPException
from app.build_usage import usage_details
from app import dialogue_views as dialogue


def test_incomplete_audit_measured_before_decode(monkeypatch):
    observed = []
    response = {"status":"incomplete", "incomplete_details":{"reason":"max_output_tokens"},
                "usage":{"input_tokens":10000,"input_tokens_details":{"cached_tokens":8000},
                         "output_tokens":8192,"output_tokens_details":{"reasoning_tokens":7000}}}
    monkeypatch.setattr(dialogue, "decrypt_key", lambda _: "unused")
    monkeypatch.setattr(dialogue, "openai_request", lambda *args: response)
    row = SimpleNamespace(provider="openai",model_id="gpt-6-luna",encrypted_api_key="unused")
    with pytest.raises(HTTPException):
        dialogue._dialogue(row, "", [], {}, "audit_recovery", observed.append)
    usage = usage_details(row.provider, row.model_id, observed[0])
    assert (usage["input"],usage["cached"],usage["output"]) == (10000,8000,8192)
    assert float(usage["usd"]) == pytest.approx(.004376)
    assert float(usage["kzt"]) == pytest.approx(.004376*443.96)


def test_missing_counters_are_not_free_and_unpriced_models_keep_tokens():
    assert "kzt" not in usage_details("openai","gpt-6-luna",{})
    result = usage_details("kimi","other",{"usage":{"prompt_tokens":21,"completion_tokens":12}})
    assert result == {"input":21,"cached":None,"output":12}

import pytest
from jsonschema import validate, ValidationError
from app.dialogue_views import _remove_duplicate_aliases, _bound_audit_descriptions


SCHEMA = {"type": "object", "additionalProperties": False, "properties": {"action": {"type": "object", "additionalProperties": False, "properties": {"workloadProfile": {"type": "object"}}, "required": ["workloadProfile"]}}, "required": ["action"]}


def test_only_identical_redundant_alias_is_removed():
    value = {"action": {"workloadProfile": {"version": 1}, "workloadProfile_": {"version": 1}}}
    _remove_duplicate_aliases(value, SCHEMA)
    validate(value, SCHEMA)
    assert list(value["action"]) == ["workloadProfile"]


@pytest.mark.parametrize("extra", [{"workloadProfile_": {"version": 2}}, {"unrecognized": 1}])
def test_conflicting_and_unknown_fields_still_fail(extra):
    value = {"action": {"workloadProfile": {"version": 1}, **extra}}
    _remove_duplicate_aliases(value, SCHEMA)
    with pytest.raises(ValidationError):
        validate(value, SCHEMA)


AUDIT_SCHEMA = {"type": "object", "properties": {"findings": {"type": "array", "items": {
    "type": "object", "additionalProperties": False, "properties": {
        "severity": {"type": "string", "enum": ["blocking", "limitation"]},
        "code": {"type": "string", "enum": ["unsupported_claim"]},
        "detail": {"type": "string", "maxLength": 900},
        "evidence": {"type": "array", "minItems": 1}},
    "required": ["severity", "code", "detail", "evidence"]}}}, "required": ["findings"], "additionalProperties": False}


def test_verbose_audit_keeps_its_blocking_decision_and_all_evidence():
    evidence = [{"scope": "decision", "skuOver": None, "field": "summary"}]
    value = {"findings": [{"severity": "blocking", "code": "unsupported_claim", "detail": "Проверка. " * 200, "evidence": evidence}]}
    _bound_audit_descriptions(value, AUDIT_SCHEMA)
    validate(value, AUDIT_SCHEMA)
    finding = value["findings"][0]
    assert len(finding["detail"]) <= 900 and finding["detail"].endswith("…")
    assert finding["severity"] == "blocking" and finding["code"] == "unsupported_claim"
    assert finding["evidence"] is evidence


@pytest.mark.parametrize("change", [{"severity": "accepted"}, {"detail": ["wrong type"]}, {"evidence": []}, {"accepted": True}])
def test_audit_text_bounding_does_not_relax_structural_validation(change):
    finding = {"severity": "blocking", "code": "unsupported_claim", "detail": "Проверка. " * 200, "evidence": [{}], **change}
    value = {"findings": [finding]}
    _bound_audit_descriptions(value, AUDIT_SCHEMA)
    with pytest.raises(ValidationError):
        validate(value, AUDIT_SCHEMA)


def test_customer_profile_text_is_never_truncated_by_audit_normalizer():
    value = {"profile": {"tasks": "Критическое требование. " * 100}}
    before = value["profile"]["tasks"]
    _bound_audit_descriptions(value, SCHEMA)
    assert value["profile"]["tasks"] == before

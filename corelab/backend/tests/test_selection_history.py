from types import SimpleNamespace
from unittest.mock import Mock, patch
from app.calculation_tracking import AUTOMATIC_CALCULATION, record_calculation
from app.selection_analytics import report
from app.order_views import MANAGER_ORDER


def build(sku, qty=1):
    return dict(total=100*qty, parts=[dict(skuOver=sku, name=sku, category="Память", quantity=qty,
                                            price=100*qty, secret="omit")], phone="omit")


def scenario():
    row = SimpleNamespace(snapshot={}, consent_version=AUTOMATIC_CALCULATION, status="build_running")
    db = Mock()
    db.scalar.return_value = row

    def track(event, value=None, attempt=1, **fields):
        with patch("app.calculation_tracking.calculation_key", return_value="a"*64):
            record_calculation(db, 1, dict(calculationAttempt=attempt, **fields), event,
                               output={"status": 200, "payload": {"build": value}}, now=123)

    track("result", build("A"))
    track("step", step="editing", stepVersion=1)
    return row, track


def test_drafts_undo_and_confirmation():
    row, track = scenario()
    assert row.selection_history["opened"]
    for b in (build("B"), build("B"), build("B", 2), build("A"), build("C")):
        track("draft", b, source=build("A"), variant=0)
    assert row.snapshot["parts"][0]["skuOver"] == "A"
    track("revise", build("C"))
    track("revise", build("C"))
    h = row.selection_history
    assert len(h["events"]) == 5
    assert h["events"][1]["changes"][0]["kind"] == "quantity"
    assert h["events"][2]["restored"]
    assert h["events"][-1]["previous"] == 100
    assert "omit" not in str(h)
    assert row.snapshot["parts"][0]["skuOver"] == "C"
    assert h["original"]["parts"][0]["sku"] == "A"
    row.snapshot = {"parts": []}  # checkout replaces the public snapshot
    rows = [(1, "new", None, MANAGER_ORDER, "Астана", "Игры", 500000, h),
            (2, "cancelled", None, MANAGER_ORDER, "Алматы", "Офис", 200000, h)]
    data = report(rows, city="Астана", purpose="Игры", minimum=500000)
    assert data["counts"]["submitted"] == data["counts"]["confirmed"] == 1
    assert data["categories"] == [("Память", 1)]
    assert data["pairs"][0]["toSku"] == "C"
    assert report(rows, maximum=300000)["counts"]["cancelled"] == 1


def test_second_variant_draft_does_not_count_as_confirmed():
    row, track = scenario()
    track("draft", build("C"), source=build("B"), variant=1)
    data = report([(1, "build_ready", "build_ready", AUTOMATIC_CALCULATION,
                    "Алматы", "Игры", 400000, row.selection_history)])
    assert not data["pairs"] and not data["counts"]["confirmed"]
    track("revise", build("C"))
    change = row.selection_history["events"][-1]
    assert change["variant"] == 2 and change["changes"][0]["before"]["sku"] == "B"
    track("result", build("D"), attempt=2)
    track("revise", build("F"), attempt=1)
    assert len(row.selection_history["events"]) == 2
    assert row.selection_history["original"]["parts"][0]["sku"] == "D"


def test_case_preview_is_distinct_from_manual_confirmation():
    row, track = scenario()
    row.selection_history.pop("opened")
    for _ in range(2):
        track("case", build("B"), source=build("A"), variant=0)
    track("case", build("A"), source=build("B"), variant=0)
    assert len(row.selection_history["events"]) == 2
    data = report([(1, "build_ready", "build_ready", AUTOMATIC_CALCULATION,
                    "Алматы", "Игры", 400000, row.selection_history)])
    assert data["counts"]["cases"] == 1
    assert not data["counts"]["opened"] and not data["counts"]["confirmed"]


def test_add_remove_and_repricing():
    row, track = scenario()
    source = build("A")
    track("draft", {**source, "total": 110}, source=source)
    assert not row.selection_history["events"]
    extra = dict(total=220, parts=source["parts"]+[dict(skuOver="Fan", category="Fans", quantity=2)])
    track("draft", extra, source=source)
    track("draft", source, source=source)
    assert [e["changes"][0]["kind"] for e in row.selection_history["events"]] == ["add","remove"]

"""Server-validated editor events. Called while holding the calculation row lock."""
from math import isfinite


def quote(build):
    if not isinstance(build, dict) or not isinstance(build.get("parts"), list):
        return None
    total = build.get("total")
    if type(total) not in (int, float) or not isfinite(total) or total <= 0:
        return None
    parts = []
    for p in build["parts"][:40]:
        if not isinstance(p, dict) or not p.get("skuOver"):
            return None
        qty = p.get("quantity", 1)
        if type(qty) is not int or qty < 1:
            return None
        price = p.get("price")
        parts.append(dict(sku=str(p["skuOver"])[:120], quantity=qty,
                          name=str(p.get("name") or p["skuOver"])[:300],
                          category=str(p.get("category") or "Прочее")[:120],
                          price=price if type(price) in (float, int) and isfinite(price) else None))
    return dict(total=total, parts=parts) if parts else None


def signature(q):
    return sorted((p["sku"], p["quantity"]) for p in q["parts"])


def differences(before, after):
    # Match unchanged SKUs first, even for multiple drives of the same type.
    unmatched = after["parts"].copy()
    removed, changes = [], []
    for old in before["parts"]:
        match = next((p for p in unmatched if p["sku"] == old["sku"]), None)
        if not match:
            removed.append(old)
            continue
        unmatched.remove(match)
        if match["quantity"] != old["quantity"]:
            changes.append(dict(kind="quantity", before=old, after=match))
    for old in removed:
        new = next((p for p in unmatched if p["category"] == old["category"]), None)
        if new:
            unmatched.remove(new)
        changes.append(dict(kind="replace" if new else "remove", before=old, after=new))
    changes.extend(dict(kind="add", before=None, after=p) for p in unmatched)
    return changes


def remember(row, attempt, event, build, request, now):
    new = quote(build)
    if not new:
        return
    history = getattr(row, "selection_history", None) or {}
    events = list(history.get("events", []))
    if event == "result":
        if history.get("attempt") == attempt:
            return
        row.selection_history = dict(attempt=attempt, original=new, events=events,
                                     truncated=history.get("truncated", False))
        return
    if history.get("attempt") != attempt:
        return
    draft = event in ("draft", "case")
    source = quote(request.get("source")) if draft else history.get("confirmed", history["original"])
    if not source:
        return
    variant = request.get("variant") if draft else history.get("variant")
    if type(variant) is not int or not 0 <= variant < 100:
        variant = 0
    # A reopened editor can resume the same draft, or start from a different offer.
    key = [variant, sorted([p["sku"], p["quantity"]] for p in source["parts"])]
    drafts = dict(history.get("drafts", {}))
    slot = event + str(variant)
    previous = drafts.get(slot)
    if event == "case":
        if previous and signature(previous["last"]) == signature(new):
            return
        before = source
    elif draft:
        before = previous["last"] if previous and previous["key"] == key else source
    else:
        before = source
        for name, item in drafts.items():
            if name.startswith("draft") and signature(item["last"]) == signature(new):
                before, variant = item["source"], item["key"][0]
                break
    changes = differences(before, new)
    if not changes:
        return
    if draft:
        drafts[slot] = dict(key=key, last=new, source=source)
    else:
        drafts.clear()
    events.append(dict(at=now, attempt=attempt, variant=variant + 1, stage=event,
                       previous=before["total"], total=new["total"], changes=changes,
                       restored=signature(source) == signature(new)))
    row.selection_history = {**history, "events": events[-150:], "drafts": drafts,
                             "variant": variant, "truncated": len(events) > 150 or history["truncated"],
                             **({} if draft else {"confirmed": new})}

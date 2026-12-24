def dialogue_record(request, output):
    turns = []
    for turn in (request.get('conversation') or [])[:60]:
        if not isinstance(turn, dict) or turn.get('role') not in ('user', 'assistant'):
            continue
        if isinstance(turn.get('text'), str):
            turns.append({'role': turn['role'], 'text': turn['text'][:850]})
    audit = ((output or {}).get('payload') or {}).get('wishAudit')
    if not turns and not audit:
        return {}
    return {'preferences': {'turns': turns, 'audit': audit}}


def visible_snapshot(snapshot, *, allow_dialogue=False):
    snapshot = {key: value for key, value in snapshot.items() if key != '_telegram_chat'}
    tracking = snapshot.get('tracking')
    if not tracking or 'preferences' not in tracking:
        return snapshot
    safe = dict(tracking)
    preferences = safe.pop('preferences')
    if allow_dialogue:
        audit = preferences.get('audit') or {}
        parts = sorted([[p['skuOver'], p['quantity']] for p in snapshot.get('parts', [])])
        reviewed = [case.get('composition') for group in audit.get('groups', []) for case in group.get('cases', [])]
        if audit.get('composition'):
            reviewed.append(audit['composition'])
        safe['preferences'] = {**preferences, 'changed': bool(reviewed) and not any(
            sorted(items) == parts for items in reviewed if items)}
    return {**snapshot, 'tracking': safe}

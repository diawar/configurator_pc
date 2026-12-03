"""Reuse an immutable starting catalog across builders. Exact checks use the live feed."""

from collections import OrderedDict
from threading import Lock
from time import monotonic

from fastapi.responses import JSONResponse, Response

_TTL = 300
_capacity = 12
_cache = OrderedDict()
_lock = Lock()


def builder_snapshot(organization_id, revision, operations, load):
    with _lock:
        now = monotonic()
        entry = _cache.get(organization_id)
        if entry is not None:
            expires, saved_revision, saved_operations, content = entry
            if now < expires and revision == saved_revision and operations == saved_operations:
                _cache.move_to_end(organization_id)
                return Response(content=content, media_type="application/json")
        content = JSONResponse(load()).body
        _cache[organization_id] = (monotonic() + _TTL, revision, operations, content)
        _cache.move_to_end(organization_id)
        if len(_cache) > _capacity:
            _cache.popitem(last=False)
        return Response(content=content, media_type="application/json")

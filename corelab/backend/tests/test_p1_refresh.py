import json

import httpx
import pytest

from app.p1_refresh import P1RefreshError, fetch_snapshot


def test_downloads_complete_sorted_p1_snapshot():
    def respond(request):
        assert request.method == "POST"
        assert request.headers["Authorization"] == "Bearer test-token"
        payload = json.loads(request.content)
        assert payload["sort"] == {"active": "skuOver", "direction": "asc"}
        assert payload["pageSize"] == 100
        number = payload["pageNumber"]
        return httpx.Response(200, json={
            "currentPage": number, "totalPages": 2, "totalElements": 101,
            "hasNext": number == 0,
            "pageItems": [{"skuOver": f"SKU-{index:03}", "name": "Product"}
                          for index in range(number * 100, min(101, (number + 1) * 100))],
        })

    with httpx.Client(transport=httpx.MockTransport(respond)) as client:
        snapshot = fetch_snapshot(client, "test-token")
    assert snapshot["totalElements"] == len(snapshot["items"]) == 101
    assert snapshot["items"][-1]["skuOver"] == "SKU-100"


def test_rejects_incomplete_page_before_returning_any_snapshot():
    page = {"currentPage": 0, "totalPages": 1, "totalElements": 2, "hasNext": False,
            "pageItems": [{"skuOver": "SKU-001", "name": "One product"}]}
    with httpx.Client(transport=httpx.MockTransport(lambda request: httpx.Response(200, json=page))) as client:
        with pytest.raises(P1RefreshError, match="incomplete"):
            fetch_snapshot(client, "test-token")

import json
from unittest.mock import Mock, patch

import pytest
from fastapi import HTTPException

from app.bitrix_settings import METHODS, check_methods, webhook_path


@pytest.mark.parametrize("url", [
    "http://over-shop.kz/rest/6369/example-token/",
    "https://over-shop.kz.example.org/rest/6369/example-token/",
    "https://over-shop.kz/rest/6369/example-token/method.get",
    "https://over-shop.kz/rest/6369/example-token/?query=1",
])
def test_rejects_urls_outside_expected_webhook_format(url):
    with pytest.raises(HTTPException) as error:
        webhook_path(url)
    assert error.value.status_code == 422
    assert "example-token" not in error.value.detail


def test_only_checks_declared_methods_on_bitrix_host():
    path = webhook_path(" https://over-shop.kz/rest/6369/example-token/ ")
    replies = [
        Mock(status=200, read=Mock(return_value=json.dumps(
            {"result": {"isExisting": True, "isAvailable": True}}
        ).encode())),
        Mock(status=403),
        Mock(status=302),
        Mock(status=403),
    ]
    with patch("app.bitrix_settings.HTTPSConnection") as connect:
        connect.return_value.getresponse.side_effect = replies
        result = check_methods(path)
    assert all(call.args == ("over-shop.kz",) for call in connect.call_args_list)
    requests = connect.return_value.request.call_args_list
    assert [call.args[:3] for call in requests] == [
        ("POST", path + "/method.get.json", f"name={method}") for method in METHODS
    ]
    assert not result["ok"]
    assert [method["http_status"] for method in result["methods"]] == [200, 403, 302, 403]
    assert result["methods"][0]["available"] is True
    assert "example-token" not in json.dumps(result)

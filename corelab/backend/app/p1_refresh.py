"""Read and validate a complete snapshot from the P1 master catalogue."""
from datetime import datetime, timezone
import json
from time import sleep

import httpx

from .catalog_import import SOURCE_ENDPOINT, validate_snapshot

PAGE_SIZE = 100
MAX_PAGES = 5000
MAX_PAGE_BYTES = 8 * 1024 * 1024


class P1RefreshError(ValueError):
    pass


def fetch_page(client, token, number):
    payload = {
        "pageSize": PAGE_SIZE,
        "pageNumber": number,
        "filterModels": [],
        "sort": {"active": "skuOver", "direction": "asc"},
    }
    for attempt in range(3):
        try:
            with client.stream("POST", SOURCE_ENDPOINT, json=payload, headers={
                "Authorization": f"Bearer {token}",
                "Accept": "application/json",
            }) as response:
                status = response.status_code
                if status == 200:
                    body = bytearray()
                    for chunk in response.iter_bytes():
                        body.extend(chunk)
                        if len(body) > MAX_PAGE_BYTES:
                            raise P1RefreshError("P1 returned an oversized page")
                    return json.loads(body)
        except (UnicodeError, json.JSONDecodeError, RecursionError):
            raise P1RefreshError("P1 returned invalid JSON") from None
        except httpx.TransportError:
            status = None
        if status is not None and status not in (408, 429) and status < 500:
            raise P1RefreshError(f"P1 rejected the catalogue request: HTTP {status}")
        if attempt < 2:
            sleep(2 ** attempt)
    raise P1RefreshError(f"P1 page {number + 1} could not be read after retries")


def validated_token(token):
    token = token.strip()
    if not token or len(token) > 4096 or not token.isascii() or any(
        ord(char) < 33 or ord(char) > 126 for char in token
    ):
        raise P1RefreshError("Configure a valid P1 read token")
    return token


def fetch_snapshot(client, token):
    token = validated_token(token)
    started_at = datetime.now(timezone.utc)
    first = fetch_page(client, token, 0)
    if not isinstance(first, dict):
        raise P1RefreshError("P1 returned an invalid catalogue page")
    pages, total = first.get("totalPages"), first.get("totalElements")
    if (type(pages) is not int or type(total) is not int or total <= 0
            or not 1 <= pages <= MAX_PAGES or pages != (total + PAGE_SIZE - 1) // PAGE_SIZE):
        raise P1RefreshError("P1 returned invalid or empty catalogue totals")
    items = []
    for number in range(pages):
        page = first if number == 0 else fetch_page(client, token, number)
        if (not isinstance(page, dict) or page.get("currentPage") != number
                or page.get("totalPages") != pages or page.get("totalElements") != total
                or page.get("hasNext") is not (number + 1 < pages)
                or not isinstance(page.get("pageItems"), list)
                or len(page["pageItems"]) != min(PAGE_SIZE, total - number * PAGE_SIZE)):
            raise P1RefreshError(f"P1 catalogue changed or is incomplete at page {number + 1}")
        items.extend(page["pageItems"])
    snapshot = {
        "source": SOURCE_ENDPOINT,
        "downloadedAtUtc": started_at.isoformat(),
        "totalElements": total,
        "pagesFetched": pages,
        "items": items,
    }
    validate_snapshot(snapshot)
    return snapshot

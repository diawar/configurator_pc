"""Bound request buffering while preserving the bytes used for authentication."""

from fastapi import HTTPException, Request


async def read_bounded_body(request: Request, limit: int, detail: str = "Request too large") -> bytes:
    content_length = request.headers.get("content-length")
    if content_length is not None:
        try:
            declared_size = int(content_length)
            if declared_size < 0:
                raise ValueError()
        except ValueError:
            raise HTTPException(400, "Invalid Content-Length") from None
        if declared_size > limit:
            raise HTTPException(413, detail)

    body = bytearray()
    async for chunk in request.stream():
        if len(body) + len(chunk) > limit:
            raise HTTPException(413, detail)
        body.extend(chunk)
    return bytes(body)

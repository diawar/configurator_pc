from io import BytesIO
from PIL import Image, ImageDraw
from app import post_case as cases


def test_fallback(monkeypatch):
    base = "https://over-shop.kz/catalog/komplektuyushchie_pk/korpusa/"
    links = {"items": {str(i): base + str(i) + "/" for i in range(1, 5)}}
    options = [{"parts": [{"name": "Корпус Test", "sku": str(i)}]} for i in (0, 1, 1, 2, 3, 4)]
    calls = []
    def fetch(url, *_):
        calls.append(url)
        if url.endswith("/1/"):
            raise TimeoutError
        if url.endswith("/2/"):
            return b'<meta property="og:image" content="https://other.example/photo.png">'
        if url.endswith("/3/"):
            return b'<link href="/wrong" rel="canonical"><meta property="og:image" content="/upload/iblock/wrong.png">'
        if url.endswith("/4/"):
            return b'<meta property="og:image" content="/upload/iblock/img.png">'
        image = Image.new("RGB", (300, 300), "white")
        ImageDraw.Draw(image).ellipse((30, 30, 270, 270), outline="black", width=10)
        raw = BytesIO()
        image.save(raw, "PNG")
        return raw.getvalue()
    monkeypatch.setattr(cases, "fetch", fetch)
    calc, image = cases.first_photo(options, links)
    assert calc == options[-1] and len(calls) == 5
    assert image.size == (241, 241)
    assert image.getpixel((0, 0))[3] == 0 and image.getpixel((120, 120))[3] == 255
    assert cases.first_photo(options[:-1], links) == (None, None)

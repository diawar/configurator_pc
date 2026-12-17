"""Product photos for Telegram approval drafts, restricted to the OVER catalogue."""
import re
from contextlib import closing
from html.parser import HTMLParser
from http.client import HTTPException, HTTPSConnection
from io import BytesIO
from time import monotonic
from urllib.parse import urljoin

from PIL import Image, ImageChops, ImageDraw, ImageOps

from .product_links import lookup

HOST = "over-shop.kz"
CARD = re.compile(r"https://over-shop\.kz/catalog/komplektuyushchie_pk/korpusa/(?:[\w-]+/)*[0-9]+/", re.ASCII)
PHOTO = re.compile(r"https://over-shop\.kz/upload/(?:resize_cache/)?iblock/[\w/-]+\.(?:jpe?g|png|webp)", re.ASCII)


def case_url(calc, links):
    cases = [p for p in calc["parts"] if p.get("category") == "Корпуса"
             or re.match(r"^корпус\s", p["name"].strip(), re.I)]
    if len(cases) == 1:
        url = lookup(links, cases[0]["sku"])
        if url and CARD.fullmatch(url):
            return url


def fetch(url, limit, deadline):
    remaining = deadline - monotonic()
    if remaining <= 0:
        raise TimeoutError
    with closing(HTTPSConnection(HOST, timeout=min(5, remaining))) as conn:
        conn.request("GET", url.split(HOST, 1)[1], headers={"User-Agent": "OVER-Configurator/1.0"})
        response = conn.getresponse()
        if response.status != 200:
            raise ValueError("Product resource unavailable")
        body = bytearray()
        while len(body) <= limit and monotonic() < deadline:
            chunk = response.read1(65536)
            if not chunk:
                return bytes(body)
            body.extend(chunk)
        raise ValueError("Product resource exceeded limit")


class ProductHead(HTMLParser):
    canonical = main = fallback = ""

    def handle_starttag(self, tag, attrs):
        fields = dict(attrs)
        if tag == "meta" and fields.get("property") == "og:image":
            self.main = fields.get("content") or ""
        if tag == "link" and fields.get("rel") == "image_src":
            self.fallback = fields.get("href") or ""
        if tag == "link" and fields.get("rel") == "canonical":
            self.canonical = fields.get("href") or ""


def cutout(raw):
    with Image.open(BytesIO(raw), formats=["WEBP", "JPEG", "PNG"]) as src:
        if min(src.size) < 180 or src.width * src.height > 12000000 or getattr(src, "is_animated", False):
            raise ValueError("Invalid product image size")
        src.thumbnail((960, 960), Image.Resampling.LANCZOS)
        image = ImageOps.exif_transpose(src).convert("RGBA")
    r, g, b, alpha = image.split()
    low = ImageChops.darker(ImageChops.darker(r, g), b)
    high = ImageChops.lighter(ImageChops.lighter(r, g), b)
    white = ImageChops.darker(low.point(lambda x: 255 if x >= 241 else 0),
                              ImageChops.subtract(high, low).point(lambda x: 255 if x < 14 else 0))
    # A padded border connects every exterior region but leaves white panels inside the case intact.
    mask = ImageOps.expand(ImageChops.lighter(white, alpha.point(lambda x: 255 if x < 16 else 0)), 1, 255)
    ImageDraw.floodfill(mask, (0, 0), 128)
    exterior = mask.crop((1, 1, image.width + 1, image.height + 1)).point(lambda x: 0 if x == 128 else 255)
    image.putalpha(ImageChops.darker(alpha, exterior))
    box = image.getchannel("A").getbbox()
    if not box or min(box[2] - box[0], box[3] - box[1]) < 110:
        raise ValueError("Empty product image")
    return image.crop(box)


def first_photo(options, links):
    seen = set()
    deadline = monotonic() + 35
    for calc in options:
        card = case_url(calc, links)
        if not card or card in seen or monotonic() >= deadline:
            continue
        seen.add(card)
        try:
            head = ProductHead()
            head.feed(fetch(card, 2_000_000, deadline).decode("utf-8", "replace").split("</head>", 1)[0])
            if head.canonical and urljoin(card, head.canonical) != card:
                continue
            url = urljoin(card, head.main or head.fallback)
            if PHOTO.fullmatch(url):
                return calc, cutout(fetch(url, 6_000_000, deadline))
        except (OSError, HTTPException, ValueError, Image.DecompressionBombError, SyntaxError):
            continue
    return None, None

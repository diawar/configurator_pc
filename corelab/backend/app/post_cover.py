"""Render the same Telegram cover in the worker as in the admin preview."""
import base64
from io import BytesIO
import json
from pathlib import Path
import subprocess

from .post_art import TITLES, money, specs


def render_cover(calc, case_image, *, layout, festive):
    hardware = specs(calc)
    rows = [
        {"label": label, "value": value}
        for label, value in (
            ("Процессор", hardware["cpu"]),
            ("Видеокарта", hardware["gpu"]),
            ("ОЗУ", f'{hardware["ram"]} ГБ' if hardware["ram"] else ""),
            ("SSD NVMe" if hardware["nvme"] else "SSD", hardware["disk"]),
            ("Блок питания", hardware["watts"]),
        )
        if value
    ]
    image = BytesIO()
    case_image.save(image, format="PNG")
    photo = "data:image/png;base64," + base64.b64encode(image.getvalue()).decode("ascii")
    club_price = calc.get("club_price")
    options = {
        "layout": layout,
        "title": TITLES.get(calc["purpose"], "Готовый ПК"),
        "brand": "OVER",
        "theme": "warm",
        "city": calc["city"],
        "price": money(calc["loan_price"]),
        "clubPrice": money(club_price) if club_price is not None else None,
        "clubDiscount": calc["new_year"]["percent"] if festive else None,
        "festive": festive,
        "hardware": [hardware["cpu"], hardware["gpu"]],
        "details": {"rows": rows, "vram": hardware["vram"]},
        "photo": photo,
        "cutout": False,
        "format": "jpeg",
    }
    script = Path("/opt/post-cover/render.mjs")
    result = subprocess.run(
        ["node", "--experimental-strip-types", str(script)], input=json.dumps(options).encode("utf-8"),
        capture_output=True, timeout=15, check=True,
    )
    if not result.stdout.startswith(b"\xff\xd8") or len(result.stdout) > 700_000:
        raise ValueError("Invalid Telegram cover")
    return result.stdout

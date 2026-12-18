"""Render public material exclusively from the component list and verified city price."""
import re
from decimal import Decimal
from functools import lru_cache
from io import BytesIO
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

ASSETS = Path(__file__).parent / "assets"
ORANGE = "#ff801c"
GREY = "#ccd1dd"
TITLES = {"gaming": "Игровой ПК", "office": "Офисный ПК", "creative": "ПК для творчества"}


@lru_cache(maxsize=48)
def font(size):
    return ImageFont.truetype(str(ASSETS / "DejaVuSans-Bold.ttf"), size)


def write(d, xy, value, size, width, color="white"):
    while size > 20 and font(size).getlength(value) > width:
        size -= 1
    while value and font(size).getlength(value) > width:
        value = value[:-2] + "…"
    d.text(xy, value, font=font(size), fill=color, anchor="lt")


def jpeg(image):
    out = BytesIO()
    image.save(out, "JPEG", quality=94, optimize=True)
    return out.getvalue()


def money(amount):
    return f"{Decimal(amount):,.2f}".rstrip("0").rstrip(".").replace(",", " ").replace(".", ",") + " ₸"


def specs(calc):
    parts = calc["parts"]

    def find(pattern):
        return [p for p in parts if re.search(pattern, (p.get("category") or "") + " " + p["name"], re.I)]

    def label(items, regex):
        if not items:
            return ""
        value = items[0]["name"]
        match = re.search(regex, value, re.I)
        return match.group() if match else re.sub(r"^(Процессор|Видеокарта) ", "", value)

    cpu = label(find(r"процессор(?:ы)?\s+(?:AMD|Intel)|^процессоры "), r"Ryzen \d \d{4,5}\w*|Core (?:Ultra )?i?\d[ -]\d+\w*")
    cards = find(r"видеокарт[аы]\s")
    gpu = label(cards, r"(?:RTX|GTX|RX)\s*\d{3,4}(?:\s*(?:Ti|GRE|XTX|XT))?(?:\s*SUPER)?|Arc [AB]\d+")
    vram = label(cards, r"\b\d{1,2}\s*(?:GB|ГБ)\b")
    memory = find(r"оперативная память")
    ram = 0
    for p in memory:
        size = re.search(r"(\d+)\s*(?:GB|ГБ)\b", p["name"], re.I)
        if not size:
            ram = 0
            break
        kit = re.search(r"(\d+)\s*[xх×*]\s*$", p["name"][:size.start()], re.I)
        ram += int(size[1]) * (int(kit[1]) if kit else 1) * p["quantity"]
    disks = find(r"\bSSD\b")
    disk = label(disks, r"\b\d+\s*(?:GB|ГБ|TB|ТБ)\b")
    watts = label(find("блок[и]? питания"), r"\d{3,4}\s*(?:W|Вт)\b")
    def units(value):
        return re.sub(r"\s*(GB|ГБ|TB|ТБ|W|Вт)$",
                      lambda m: " " + {"GB": "ГБ", "TB": "ТБ", "W": "Вт", "ВТ": "Вт"}.get(
                          m[1].upper(), m[1].upper()), value, flags=re.I)
    return dict(cpu=cpu, gpu=gpu, vram=units(vram) if re.fullmatch(r"\d+\s*(?:GB|ГБ)", vram, re.I) else "",
                ram=ram, nvme=any("nvme" in p["name"].lower() for p in disks),
                disk=units(disk) if len(disks) == 1 and len(disk) <= 10 and disks[0]["quantity"] == 1 else "",
                watts=units(watts) if len(watts) <= 9 else "")



def cover(calc, case_image, *, festive=False):
    data = specs(calc)
    background, photo_panel, ink = "#101419", "#dce3e7", "#f7f8fa"
    muted = "#b9c3cf"
    accent = "#91d6bb" if festive else ORANGE
    image = Image.new("RGB", (1080, 1080), background)
    d = ImageDraw.Draw(image)
    write(d, (50, 42), "OVER", 49, 180, ORANGE)
    write(d, (240, 53), calc["city"], 29, 350, muted)
    write(d, (50, 115), TITLES.get(calc["purpose"], "Готовый ПК"), 62, 980, ink)
    d.line((50, 196, 1030, 196), accent, 3)

    d.rounded_rectangle((50, 232, 502, 988), 30, photo_panel)
    scale = min(410 / case_image.width, 675 / case_image.height)
    case = case_image.resize(tuple(max(1, round(side * scale)) for side in case_image.size),
                             Image.Resampling.LANCZOS)
    image.paste(case, (276 - case.width // 2, 610 - case.height // 2), case)

    rows = [("Процессор", data["cpu"]), ("Видеокарта", data["gpu"]),
            ("Оперативная память", f'{data["ram"]} ГБ' if data["ram"] else ""),
            ("SSD NVMe" if data["nvme"] else "SSD", data["disk"]),
            ("Блок питания", data["watts"])]
    rows = [(label, value) for label, value in rows if value]
    for i, (label, value) in enumerate(rows):
        y = 242 + 85 * i
        write(d, (544, y), label, 22, 468, muted)
        write(d, (544, y + 29), value, 36, 468, ink)
        d.line((544, y + 73, 1026, y + 73), "#35414c", 2)

    club_price = calc.get("club_price")
    promotion = calc.get("new_year") if festive else None
    if club_price is not None:
        d.rounded_rectangle((532, 680, 1030, 866), 24, accent)
        write(d, (558, 701), "Клубная цена при полной оплате", 28, 446, background)
        write(d, (555, 742), money(club_price), 67, 446, background)
        if promotion:
            write(d, (558, 827), f'Новогодняя скидка −{promotion["percent"]}%', 25, 446, background)
        write(d, (556, 896), "Цена в рассрочку", 26, 454, muted)
        write(d, (552, 936), money(calc["loan_price"]), 49, 454, ink)
    else:
        d.rounded_rectangle((532, 760, 1030, 984), 24, accent)
        write(d, (558, 807), "Цена в рассрочку", 33, 446, background)
        write(d, (555, 875), money(calc["loan_price"]), 69, 446, background)
    note = "Фото корпуса для примера. Внешний вид собранного ПК может отличаться."
    d.text((540, 1049), note, font=font(20), fill=muted, anchor="mm")
    return jpeg(image)


def advantages(calc):
    if calc.get("purpose") != "gaming":
        return None
    s = specs(calc)
    facts = []
    if s["gpu"]:
        facts.append((s["gpu"] + " · " + s["vram"] if s["vram"] else s["gpu"],
                      "Детальные текстуры занимают больше видеопамяти. Пока они помещаются в ней, игре реже приходится загружать их из ОЗУ."
                      if s["vram"] else "У видеокарты своя память для текстур и моделей. Для графики не нужно выделять часть оперативной памяти ПК."))
    if s["ram"] >= 32:
        facts.append((f'{s["ram"]} ГБ оперативной памяти', "Больше места для игры, голосового чата и вкладок браузера. Реже придётся закрывать программы перед запуском игры."))
    if s["nvme"]:
        facts.append(("SSD NVMe", "По сравнению с жёстким диском быстрее загружаются уровни и игровые ресурсы. Меньше ожидания при переходах между локациями."))
    if not facts:
        return None
    image = Image.new("RGB", (1080, 1080), "#0d1017")
    d = ImageDraw.Draw(image)
    write(d, (58, 55), "OVER", 45, 230, ORANGE)
    write(d, (850, 62), "02 / 02", 32, 175, GREY)
    write(d, (55, 147), "Что даёт эта сборка", 79, 968)
    for i, (title, body) in enumerate(facts):
        y = 270 + (780 // len(facts)) * i
        d.rounded_rectangle((47, y, 1033, y + 239), 29, "#1c202b")
        write(d, (82, y + 31), f"0{i + 1}", 40, 70, ORANGE)
        write(d, (175, y + 31), title, 41, 815)
        lines = [""]
        for word in body.split():
            if font(30).getlength(lines[-1] + " " + word) > 904:
                lines.append("")
            lines[-1] = (lines[-1] + " " + word).strip()
        for j, line in enumerate(lines):
            write(d, (82, y + 92 + 34 * j), line, 30, 910, GREY)
    return jpeg(image)

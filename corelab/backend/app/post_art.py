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
    ink = "#202126"
    image = Image.new("RGB", (1080, 1080), "#f4f0e9")
    d = ImageDraw.Draw(image)
    write(d, (40, 34), "OVER", 51, 205, "#ed6300")
    write(d, (325, 44), calc["city"], 32, 248, ink)
    title = TITLES.get(calc["purpose"], "Готовый ПК")
    write(d, (1040 - int(font(36).getlength(title)), 41), title, 36, 460, ink)
    d.line((40, 117, 1040, 117), "#cbc6bc", 2)
    d.ellipse((-170, 140, 554, 864), "#145548" if festive else ORANGE)
    if festive:
        for x, y, r in [(53, 249, 12), (166, 186, 16), (299, 209, 8), (418, 259, 17), (456, 345, 10)]:
            for a, b in [(r, 0), (r//2, r), (-r//2, r)]:
                d.line((x-a, y-b, x+a, y+b), "#fff3cf", 3)
        d.arc((0, 918, 500, 1030), 0, 180, "#38695e", 3)
        for i, x in enumerate(range(50, 500, 50)):
            y = 975 + round(56 * (1 - ((x-250)/250)**2)**0.5)
            d.ellipse((x-7, y-7, x+7, y+7), [ORANGE, "#d54630", "#169276"][i%3])
    d.rounded_rectangle((503, 151, 1051, 1046), 38, ink)
    scale = min(506 / case_image.width, 824 / case_image.height)
    case = case_image.resize(tuple(round(side * scale) for side in case_image.size), Image.Resampling.LANCZOS)
    image.paste(case, (270 - case.width // 2, 592 - case.height // 2), case)
    gpu = data["gpu"]
    label = "Видеокарта" if gpu else "Процессор"
    if data["vram"]:
        label += " · " + data["vram"]
    write(d, (551, 208), label, 30, 452, ORANGE)
    write(d, (548, 266), gpu or data["cpu"], 78, 460)
    rows = [("Процессор", data["cpu"] if gpu else ""),
            ("ОЗУ", str(data["ram"]) + " ГБ" if data["ram"] else ""),
            ("SSD NVMe" if data["nvme"] else "SSD", data["disk"]), ("Блок питания", data["watts"])]
    rows = [(k, v) for k, v in rows if v]
    for i, (name, value) in enumerate(rows):
        y = 383 + 403 * i // len(rows)
        d.line((551, y, 1003, y), "#424349", 2)
        write(d, (551, y + 17), name, 23, 450, GREY)
        write(d, (551, y + 49), value, 35, 450)
    d.rounded_rectangle((527, 803, 1027, 1021), 24, ORANGE)
    write(d, (554, 846), "Цена в рассрочку", 33, 450, ink)
    write(d, (551, 909), money(calc["loan_price"]), 74, 452, ink)
    note = "Фото корпуса для примера. Внешний вид собранного ПК может отличаться."
    d.text((540, 1062), note, font=font(21), fill="#383939", anchor="mm")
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

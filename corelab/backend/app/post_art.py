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
def font(size, bold=False):
    filename = "Manrope-800.ttf" if bold else "Manrope-500.ttf"
    return ImageFont.truetype(str(ASSETS / filename), size)


def write(d, xy, value, size, width, color="white", *, bold=False):
    while size > 20 and font(size, bold).getlength(value) > width:
        size -= 1
    while value and font(size, bold).getlength(value) > width:
        value = value[:-2] + "…"
    d.text(xy, value, font=font(size, bold), fill=color, anchor="lt")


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



def advantages(calc):
    if calc.get("purpose") != "gaming":
        return None
    s = specs(calc)
    facts = []
    if s["gpu"].upper().startswith("RX 9070") and s["vram"]:
        facts.append((f'{s["gpu"]} · {s["vram"]}',
                      "Для монитора 1440p. В тяжёлых играх с поддержкой FSR можно повысить FPS при том же разрешении экрана."))
    elif s["gpu"] and s["vram"] and int(s["vram"].split()[0]) >= 12:
        facts.append((f'{s["gpu"]} · {s["vram"]}',
                      "Запас видеопамяти пригодится для текстур высокого качества и пакетов текстур в играх."))
    if s["ram"] >= 32:
        facts.append((f'{s["ram"]} ГБ оперативной памяти', "Больше места для игры, голосового чата и вкладок браузера. Реже придётся закрывать программы перед запуском игры."))
    if s["nvme"]:
        facts.append(("SSD NVMe", "Быстро читает игровые файлы при запуске, загрузке сохранений и переходах между локациями."))
    if not facts:
        return None
    image = Image.new("RGB", (1080, 1080), "#0d1017")
    d = ImageDraw.Draw(image)
    write(d, (58, 55), "OVER", 45, 230, ORANGE, bold=True)
    write(d, (850, 62), "02 / 02", 32, 175, GREY)
    write(d, (55, 145), "Что даёт эта сборка", 64, 968, bold=True)
    y = 256
    for title, body in facts:
        lines = [""]
        for word in body.split():
            if lines[-1] and font(35).getlength(lines[-1] + " " + word) > 890:
                lines.append("")
            lines[-1] = (lines[-1] + " " + word).strip()
        height = 110 + 43 * len(lines)
        d.rounded_rectangle((47, y, 1033, y + height), 28, "#1c202b")
        d.rounded_rectangle((81, y + 39, 87, y + 70), 3, ORANGE)
        write(d, (107, y + 28), title, 43, 882, bold=True)
        for j, line in enumerate(lines):
            write(d, (82, y + 92 + 43 * j), line, 35, 902, GREY)
        y += height + 22
    return jpeg(image)

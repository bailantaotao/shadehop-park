"""Per-park link-preview cards (1200x630 PNG) for LINE, Messenger, Facebook, X.

Each card shows the park's name, this month's shadiest window and the half-hour shade strip, so a
link shared to a family chat answers "幾點去不曬" before anyone taps it. Drawn at build time with
Pillow; when Pillow or a Traditional Chinese font is missing the build keeps the site-wide og.png.
"""

from __future__ import annotations

import hashlib
import os
import shutil
from pathlib import Path

VERSION = "1"  # bump when the drawing changes, so cached cards are redrawn
W, H = 1200, 630
PAD = 72

# The site's light-theme tokens (static/style.css) and og.png's background.
BG = (245, 241, 234)
TEXT = (29, 35, 33)
MUTED = (93, 103, 99)
ACCENT = (31, 111, 92)
CHIP = (232, 236, 228)
BAND = (204, 228, 213)
CLS = {"hi": (14, 110, 80), "mid": (192, 138, 0), "lo": (212, 70, 47), "weak": (91, 143, 196), "night": (200, 205, 202)}

# (path, face index). Heiti TC ships with macOS; Noto Sans CJK (index 3 = TC) on Linux.
BOLD_FONTS = [(os.environ.get("SHADEHOP_OG_FONT_BOLD", ""), 0), ("/System/Library/Fonts/STHeiti Medium.ttc", 0),
              ("/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc", 3)]
REGULAR_FONTS = [(os.environ.get("SHADEHOP_OG_FONT", ""), 0), ("/System/Library/Fonts/STHeiti Light.ttc", 0),
                 ("/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc", 3)]


def slot_class(v, i: int) -> str:
    """Same verdict as the map (app.js ShadeHopVerdict): 不太曬 before 08:00 and from 17:00."""
    if v is None:
        return "night"
    if i < 4 or i >= 22:
        return "weak"
    return "hi" if v >= 0.6 else "mid" if v >= 0.3 else "lo"


def card_facts(p: dict, month: int, best_daytime) -> dict:
    """What the card says, decided apart from drawing so it can be tested without Pillow."""
    row = (p["shade_timetable"]["slots"] or {}).get(str(month)) or [None] * 24
    w = best_daytime(row) if any(v is not None for v in row) else None
    rain = p["rain_cover"]["value"]
    if w:
        headline = f"{month} 月最陰涼 {w['start']}–{w['end']}"
    elif rain is True:
        headline = "下雨也能玩，有遮蔽"
    elif any(v is not None for v in row):
        headline = f"{month} 月白天少有遮陰，建議早晚去"
    else:
        headline = "遮陰資料不足"
    chips = []
    if rain is True and w:
        chips.append("下雨也能玩")
    elif rain == "partial":
        chips.append("部分可躲雨")
    if p.get("level") == "B":
        chips.append("有樹蔭")
    t = p["amenities"].get("toilet") or {}
    if t.get("value") and t.get("distance_m") is not None:
        chips.append("廁所就在旁邊" if t["distance_m"] < 50 else f"廁所 {t['distance_m']}m")
    if p["parking"]:
        m = p["parking"][0]["distance_m"]
        chips.append("停車就在旁邊" if m < 50 else f"停車 {m}m")
    region = p["region"]
    place = region["city"] + (region["district"] if region["district"] != region["city"] else "")
    return {"name": p["name"], "place": place, "headline": headline, "chips": chips[:3], "row": row,
            "window": w, "month": month}


class Painter:
    def __init__(self, logo: Path | None = None):
        from PIL import Image, ImageDraw, ImageFont  # optional dependency: imported only when cards are drawn
        self.Image, self.ImageDraw, self.ImageFont = Image, ImageDraw, ImageFont
        self.bold = self._find(BOLD_FONTS)
        self.regular = self._find(REGULAR_FONTS)
        if not self.bold or not self.regular:
            raise FileNotFoundError("no Traditional Chinese font found (set SHADEHOP_OG_FONT_BOLD / SHADEHOP_OG_FONT)")
        self._cache = {}
        self.logo = Image.open(logo).convert("RGBA").resize((52, 52), Image.LANCZOS) if logo and logo.exists() else None

    def _find(self, cands):
        for path, idx in cands:
            if path and Path(path).exists():
                return path, idx
        return None

    def font(self, bold: bool, size: int):
        key = (bold, size)
        if key not in self._cache:
            path, idx = self.bold if bold else self.regular
            self._cache[key] = self.ImageFont.truetype(path, size, index=idx)
        return self._cache[key]

    def fit(self, d, text: str, bold: bool, sizes, width: int):
        """The largest size that fits on one line; at the smallest size, cut with an ellipsis."""
        for s in sizes:
            f = self.font(bold, s)
            if d.textlength(text, font=f) <= width:
                return text, f
        while text and d.textlength(text + "…", font=f) > width:
            text = text[:-1]
        return text + "…", f

    def draw(self, c: dict, site_host: str):
        Image, ImageDraw = self.Image, self.ImageDraw
        img = Image.new("RGB", (W, H), BG)
        d = ImageDraw.Draw(img)
        inner = W - 2 * PAD

        name, f = self.fit(d, c["name"], True, range(68, 43, -4), inner)
        d.text((PAD, 52), name, font=f, fill=TEXT, stroke_width=1, stroke_fill=TEXT)
        d.text((PAD, 140), c["place"], font=self.font(False, 30), fill=MUTED)

        head, f = self.fit(d, c["headline"], True, (46, 42, 38, 34), inner)
        d.text((PAD, 194), head, font=f, fill=ACCENT, stroke_width=1, stroke_fill=ACCENT)

        # Chips: the reasons a parent would go, as pills.
        x, cf = PAD, self.font(False, 26)
        for chip in c["chips"]:
            tw = d.textlength(chip, font=cf)
            if x + tw + 36 > W - PAD:
                break
            d.rounded_rectangle((x, 262, x + tw + 36, 306), radius=22, fill=CHIP)
            d.text((x + 18, 268), chip, font=cf, fill=TEXT)
            x += tw + 36 + 12

        # Half-hour shade strip, 06:00-18:00: bar height = share of the playground in shade.
        cap = f"{c['month']} 月每半小時的遮陰（模型推估）"
        d.text((PAD, 330), cap, font=self.font(False, 24), fill=MUTED)
        # Legend, right-aligned on the caption line: the same words as the map's legend.
        lf = self.font(False, 22)
        items = [("hi", "適合"), ("mid", "部分遮陰"), ("lo", "太曬"), ("weak", "不太曬")]
        lw = sum(22 + d.textlength(t, font=lf) + 20 for _, t in items) - 20
        lx = W - PAD - lw
        for k, t in items:
            d.ellipse((lx, 337, lx + 14, 351), fill=CLS[k])
            d.text((lx + 22, 331), t, font=lf, fill=MUTED)
            lx += 22 + d.textlength(t, font=lf) + 20
        top, base = 372, 492
        gap = 6
        bw = (inner - gap * 23) / 24
        if c["window"]:
            s, e = slot_index(c["window"]["start"]), slot_index(c["window"]["end"])
            d.rounded_rectangle((PAD + s * (bw + gap) - 4, top - 8, PAD + e * (bw + gap) - gap + 4, base + 4), radius=8, fill=BAND)
        for i, v in enumerate(c["row"]):
            x0 = PAD + i * (bw + gap)
            k = slot_class(v, i)
            hgt = 8 if v is None else max(8, round(v * (base - top)))
            d.rounded_rectangle((x0, base - hgt, x0 + bw, base), radius=4, fill=CLS[k])
        af = self.font(False, 22)
        for hr in (6, 9, 12, 15, 18):
            ax = PAD + (hr - 6) * 2 * (bw + gap) - (gap / 2 if hr > 6 else 0)
            lab = f"{hr}:00"
            tw = d.textlength(lab, font=af)
            ax = min(max(ax - tw / 2, PAD), W - PAD - tw)
            d.text((ax, base + 10), lab, font=af, fill=MUTED)

        # Footer: whose card it is, and the honesty / attribution line ODbL asks for.
        fy = 556
        lx = PAD
        if self.logo:
            img.paste(self.logo, (PAD, fy - 4), self.logo)
            lx += 64
        d.text((lx, fy), "涼溜溜", font=self.font(True, 34), fill=ACCENT, stroke_width=1, stroke_fill=ACCENT)
        lx += d.textlength("涼溜溜", font=self.font(True, 34)) + 16
        d.text((lx, fy + 6), site_host, font=self.font(False, 24), fill=MUTED)
        note = "遮陰為推估，以現場為準 · © OpenStreetMap 貢獻者"
        nf = self.font(False, 20)
        d.text((W - PAD - d.textlength(note, font=nf), fy + 10), note, font=nf, fill=MUTED)
        return img


def slot_index(hhmm: str) -> int:
    h, m = hhmm.split(":")
    return (int(h) - 6) * 2 + (1 if m == "30" else 0)


def build_cards(parks: list[dict], month: int, best_daytime, out_dir: Path, cache_dir: Path, site_host: str,
                logo: Path | None = None) -> dict[str, str]:
    """Write out_dir/<id>.png for every park; returns {id: short content hash} for cache-busting URLs
    (LINE and Facebook keep a preview image per URL for a long time). Empty when cards cannot be drawn."""
    try:
        painter = Painter(logo)
    except (ImportError, FileNotFoundError) as e:
        print(f"og cards skipped: {e}")
        return {}
    out_dir.mkdir(parents=True, exist_ok=True)
    cache_dir.mkdir(parents=True, exist_ok=True)
    digests, drawn = {}, 0
    for p in parks:
        c = card_facts(p, month, best_daytime)
        key = hashlib.sha256(repr((VERSION, site_host, sorted(c.items()))).encode()).hexdigest()[:16]
        cached = cache_dir / f"{key}.png"
        if not cached.exists():
            img = painter.draw(c, site_host)
            tmp = cached.with_suffix(".tmp")
            img.quantize(colors=64, method=2).save(tmp, "PNG", optimize=True)
            tmp.replace(cached)
            drawn += 1
        shutil.copyfile(cached, out_dir / f"{p['id']}.png")
        digests[p["id"]] = key[:10]
    print(f"og cards: {len(digests)} written ({drawn} newly drawn)")
    return digests

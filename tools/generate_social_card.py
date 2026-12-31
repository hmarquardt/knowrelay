"""Deterministic 1200x630 raster PNG social preview card generator for KnowRelay (WPS-05)."""

from __future__ import annotations

from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parents[1]
OUT_PATH = ROOT / "app" / "public" / "og-knowrelay.png"

WIDTH, HEIGHT = 1200, 630

# Documentary palette — deep forest-teal, ink, warm parchment, copper
BG_TEAL = (21, 64, 61)
BG_INK = (15, 42, 40)
PARCHMENT = (246, 242, 233)
PARCHMENT_MUTED = (205, 219, 216)
COPPER = (214, 133, 72)
RULE_TEAL = (52, 108, 104)


def _load_font(size: int, bold: bool = False) -> ImageFont.FreeTypeFont | ImageFont.ImageFont:
    candidates = (
        [
            "/System/Library/Fonts/Supplemental/Georgia Bold.ttf",
            "/System/Library/Fonts/Supplemental/Times New Roman Bold.ttf",
            "/System/Library/Fonts/Helvetica.ttc",
        ]
        if bold
        else [
            "/System/Library/Fonts/Supplemental/Georgia.ttf",
            "/System/Library/Fonts/Helvetica.ttc",
        ]
    )
    for path in candidates:
        if Path(path).is_file():
            try:
                return ImageFont.truetype(path, size=size)
            except OSError:
                continue
    return ImageFont.load_default()


def generate() -> Path:
    img = Image.new("RGB", (WIDTH, HEIGHT), BG_TEAL)
    draw = ImageDraw.Draw(img)

    # Subtle bottom-right charcoal panel for visual depth
    draw.rectangle([(0, HEIGHT - 84), (WIDTH, HEIGHT)], fill=BG_INK)
    # Left editorial copper spine
    draw.rectangle([(0, 0), (14, HEIGHT)], fill=COPPER)
    # Subtle grid/horizon lines evoking archival craft studio
    for x in (820, 960, 1100):
        draw.line([(x, 48), (x, HEIGHT - 120)], fill=RULE_TEAL, width=1)
    for y in (120, 260, 400):
        draw.line([(760, y), (1140, y)], fill=RULE_TEAL, width=1)

    # Restrained geometric relay / handoff emblem (right side)
    cx, cy = 960, 260
    draw.ellipse([(cx - 110, cy - 110), (cx + 110, cy + 110)], outline=COPPER, width=6)
    draw.arc(
        [(cx - 155, cy - 155), (cx + 155, cy + 155)], start=210, end=330, fill=PARCHMENT, width=4
    )
    draw.arc(
        [(cx - 155, cy - 155), (cx + 155, cy + 155)], start=30, end=150, fill=PARCHMENT, width=4
    )
    # Relay nodes (three acts: generations, languages, experience levels)
    for nx, ny, color in [
        (cx - 110, cy, PARCHMENT),
        (cx, cy - 110, COPPER),
        (cx + 110, cy, PARCHMENT),
    ]:
        draw.ellipse([(nx - 14, ny - 14), (nx + 14, ny + 14)], fill=color)
    draw.line([(cx - 60, cy + 12), (cx, cy - 42), (cx + 60, cy + 12)], fill=PARCHMENT, width=6)

    # Typography
    eyebrow_font = _load_font(22, bold=False)
    title_font = _load_font(92, bold=True)
    tagline_font = _load_font(38, bold=False)
    body_font = _load_font(24, bold=False)
    footer_font = _load_font(22, bold=False)

    draw.text(
        (76, 86), "ELASTIC BANANA  ·  KNOWLEDGE PRESERVATION STUDIO", font=eyebrow_font, fill=COPPER
    )
    draw.text((72, 152), "KnowRelay", font=title_font, fill=PARCHMENT)
    draw.text((76, 272), "Human knowledge. Passed forward.", font=tagline_font, fill=PARCHMENT)
    draw.line([(76, 336), (620, 336)], fill=COPPER, width=3)
    draw.text(
        (76, 366),
        "Evidence-backed procedural apprenticeships across\n"
        "generations, languages, and experience levels.",
        font=body_font,
        fill=PARCHMENT_MUTED,
        spacing=10,
    )

    # Footer strip
    draw.text(
        (76, HEIGHT - 56),
        "Act I Pottery (Ghana)  ·  Act II Grafting (Brazil)  ·  Act III Origami",
        font=footer_font,
        fill=PARCHMENT_MUTED,
    )
    domain_text = "knowrelay.elasticbanana.com"
    bbox = draw.textbbox((0, 0), domain_text, font=footer_font)
    domain_w = bbox[2] - bbox[0]
    draw.text((WIDTH - 64 - domain_w, HEIGHT - 56), domain_text, font=footer_font, fill=COPPER)

    OUT_PATH.parent.mkdir(parents=True, exist_ok=True)
    img.save(OUT_PATH, format="PNG", optimize=True)
    return OUT_PATH


if __name__ == "__main__":
    out = generate()
    with Image.open(out) as check:
        print(
            f"Generated {out.relative_to(ROOT)} "
            f"({check.format} {check.size[0]}x{check.size[1]}, {out.stat().st_size} bytes)"
        )

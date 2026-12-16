#!/usr/bin/env python3
"""PrinterForge icon by A.R.J. Clean flat 2D printer: gold paper in and
out, glossy black body with gold rim and a vivid red power light, inside
a glossy black frame. Transparent outside the frame, no white or
off-white anywhere. The frame occupies about 75% of the canvas so
circle, squircle, and rounded launcher masks never crop it."""
from PIL import Image, ImageDraw, ImageChops
import os

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
S = 4096
img = Image.new("RGBA", (S, S), (0, 0, 0, 0))
d = ImageDraw.Draw(img)
u = S / 512.0

def rr(box, r, **kw): d.rounded_rectangle([v * u for v in box], radius=r * u, **kw)
def rect(box, **kw): d.rectangle([v * u for v in box], **kw)
def line(box, **kw): d.line([v * u for v in box], **kw)

# Frame: glossy black rounded square with a gold rim, inset to ~75% (64..448).
rr([64, 64, 448, 448], 88, fill=(10, 10, 12, 255))
rr([64, 64, 448, 448], 88, outline=(212, 160, 32, 255), width=int(9 * u))
# Gloss sheen clipped inside the frame; alpha_composite, never paste
# (paste with a mask would replace the frame alpha and erase the fill).
sheen = Image.new("RGBA", (S, S), (0, 0, 0, 0))
ImageDraw.Draw(sheen).polygon(
    [(96 * u, 448 * u), (300 * u, 64 * u), (410 * u, 64 * u), (210 * u, 448 * u)],
    fill=(255, 205, 80, 14))
mask = Image.new("L", (S, S), 0)
ImageDraw.Draw(mask).rounded_rectangle([72 * u, 72 * u, 440 * u, 440 * u], radius=82 * u, fill=255)
sheen.putalpha(ImageChops.multiply(sheen.getchannel("A"), mask))
img.alpha_composite(sheen)
d = ImageDraw.Draw(img)

GOLD = (230, 178, 45, 255)
GOLD_LIGHT = (246, 210, 122, 255)
GOLD_DARK = (150, 105, 20, 255)
RED = (216, 28, 40, 255)
BODY = (30, 30, 38, 255)
BLACK = (10, 10, 12, 255)

# Input paper sheet rising from the top slot (gold, red ruled lines).
rr([182, 112, 330, 226], 10, fill=GOLD_LIGHT, outline=GOLD_DARK, width=int(6 * u))
for i, y in enumerate([142, 168, 194]):
    line([206, y, 306 - (28 if i == 2 else 0), y], fill=RED if i == 0 else GOLD_DARK,
         width=int(9 * u))
# Printer body.
rr([122, 200, 390, 334], 30, fill=BODY, outline=GOLD, width=int(9 * u))
# Top paper slot.
rr([162, 200, 350, 228], 12, fill=BLACK, outline=GOLD_DARK, width=int(5 * u))
# Control strip: red power light, gold buttons, red accent bar.
d.ellipse([148 * u, 252 * u, 180 * u, 284 * u], fill=RED, outline=BLACK, width=int(5 * u))
for x in [206, 244]:
    d.ellipse([x * u, 256 * u, (x + 26) * u, 282 * u], fill=GOLD, outline=BLACK, width=int(5 * u))
rr([300, 254, 364, 282], 12, fill=RED)
# Output slot.
rr([162, 306, 350, 334], 12, fill=BLACK, outline=GOLD_DARK, width=int(5 * u))
# Output paper sheet with printed lines and a red footer stripe.
rr([182, 322, 330, 416], 10, fill=GOLD_LIGHT, outline=GOLD_DARK, width=int(6 * u))
for i, y in enumerate([348, 370]):
    line([206, y, 306 - (34 if i == 1 else 0), y], fill=GOLD_DARK, width=int(9 * u))
rect([182, 392, 330, 416], fill=RED)

master = img.resize((1024, 1024), Image.LANCZOS)
master.save(os.path.join(ROOT, "icon-1024.png"))
for size, name in [(512, "icon-512.png"), (192, "icon-192.png"),
                   (180, "apple-touch-icon.png"), (512, "icon-maskable-512.png")]:
    master.resize((size, size), Image.LANCZOS).save(os.path.join(ROOT, name))
master.resize((64, 64), Image.LANCZOS).save(
    os.path.join(ROOT, "favicon.ico"), sizes=[(16, 16), (32, 32), (48, 48), (64, 64)])

sheet = Image.new("RGB", (1400, 900), (70, 70, 78))
sd = ImageDraw.Draw(sheet)
def masked(size, shape):
    im = master.resize((size, size), Image.LANCZOS)
    m = Image.new("L", (size, size), 0)
    md = ImageDraw.Draw(m)
    if shape == "circle": md.ellipse([0, 0, size, size], fill=255)
    elif shape == "squircle": md.rounded_rectangle([0, 0, size, size], radius=int(size * 0.36), fill=255)
    else: md.rounded_rectangle([0, 0, size, size], radius=int(size * 0.22), fill=255)
    out = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    out.paste(im, (0, 0), m)
    return out
x = 40
for shape in ["circle", "squircle", "rounded"]:
    sheet.paste(masked(300, shape), (x, 40), masked(300, shape))
    sd.text((x + 90, 355), shape, fill=(240, 220, 160))
    x += 340
x = 40
for size in [192, 128, 96, 64, 48, 32]:
    im = master.resize((size, size), Image.LANCZOS)
    sheet.paste(im, (x, 460), im)
    sd.text((x, 470 + size), f"{size}px", fill=(240, 220, 160))
    x += size + 60
sheet.save(os.path.join(ROOT, "icon-contact-sheet.png"))
print("icons written")

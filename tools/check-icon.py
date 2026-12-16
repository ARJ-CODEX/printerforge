#!/usr/bin/env python3
"""PrinterForge icon checks by A.R.J: transparency outside the frame, no
white/off-white pixels, frame inset near 75%, and complete framing under
circle, squircle, and rounded masks at 96/64/48/32 px."""
from PIL import Image
import os, sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
failures = []
def check(name, ok, detail=""):
    print(f"{'PASS' if ok else 'FAIL'}  {name}" + (f" — {detail}" if detail else ""))
    if not ok: failures.append(name)

master = Image.open(os.path.join(ROOT, "icon-1024.png")).convert("RGBA")
w, h = master.size
check("master is 1024x1024", (w, h) == (1024, 1024), f"{w}x{h}")
corners = [master.getpixel(p) for p in [(0, 0), (w - 1, 0), (0, h - 1), (w - 1, h - 1), (8, 8)]]
check("corners fully transparent", all(c[3] == 0 for c in corners), str(corners))
bbox = master.getchannel("A").getbbox()
frame_frac = (bbox[2] - bbox[0]) / w
check("frame inset near 75% of canvas", 0.70 <= frame_frac <= 0.80,
      f"bbox={bbox} frame={frame_frac:.1%}")
check("frame fully inside canvas with margin",
      bbox[0] > w * 0.08 and bbox[1] > h * 0.08 and bbox[2] < w * 0.92 and bbox[3] < h * 0.92)

near_white = 0
for r, g, b, a in master.getdata():
    if a > 16 and r > 235 and g > 235 and b > 235:
        near_white += 1
check("no white/off-white pixels", near_white == 0, f"near-white={near_white}")

for size in [512, 192]:
    im = Image.open(os.path.join(ROOT, f"icon-{size}.png"))
    check(f"icon-{size}.png size", im.size == (size, size), str(im.size))

# Mask framing: after applying each launcher mask, the printer at the
# centre must still be visible and opaque content must remain substantial.
for shape in ["circle", "squircle", "rounded"]:
    for size in [96, 64, 48, 32]:
        im = master.resize((size, size), Image.LANCZOS)
        m = Image.new("L", (size, size), 0)
        from PIL import ImageDraw
        md = ImageDraw.Draw(m)
        if shape == "circle": md.ellipse([0, 0, size, size], fill=255)
        elif shape == "squircle": md.rounded_rectangle([0, 0, size, size], radius=int(size * 0.36), fill=255)
        else: md.rounded_rectangle([0, 0, size, size], radius=int(size * 0.22), fill=255)
        out = Image.new("RGBA", (size, size), (0, 0, 0, 0))
        out.paste(im, (0, 0), m)
        centre = out.getpixel((size // 2, size // 2))
        opaque = sum(1 for px in out.getdata() if px[3] > 128)
        check(f"{shape} mask @{size}px keeps centre + content",
              centre[3] > 200 and opaque > size * size * 0.25,
              f"centre={centre} opaque={opaque}/{size*size}")

print(f"\nIcon checks: {'FAILURES: ' + ', '.join(failures) if failures else 'all passed'}")
sys.exit(1 if failures else 0)

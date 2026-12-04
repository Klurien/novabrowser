#!/usr/bin/env python3
"""Render NovaBrowser app icons from assets/icon.svg."""

from pathlib import Path
import subprocess
import sys

try:
    from PIL import Image
except ImportError:
    sys.exit("Pillow is required: python3 -m pip install pillow")

ROOT = Path(__file__).resolve().parent.parent
SVG = ROOT / "assets" / "icon.svg"
OUT = ROOT / "assets" / "icons"
SIZES = [16, 24, 32, 48, 64, 128, 256, 512, 1024]

OUT.mkdir(parents=True, exist_ok=True)

for size in SIZES:
    target = OUT / f"{size}.png"
    subprocess.run(
        ["rsvg-convert", "-w", str(size), "-h", str(size), "-o", str(target), str(SVG)],
        check=True,
    )

# Electron Builder + Linux desktop entries want a 512 or 1024 PNG at the root.
Image.open(OUT / "1024.png").save(ROOT / "assets" / "icon.png")

# Multi-resolution Windows icon.
base = Image.open(OUT / "1024.png").convert("RGBA")
base.save(ROOT / "assets" / "icon.ico", sizes=[(s, s) for s in SIZES if s <= 256])

print(f"Rendered {len(SIZES)} PNG sizes + icon.png + icon.ico")

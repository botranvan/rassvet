#!/usr/bin/env python3
"""Shrink the docs/vcf screenshots to 256-colour PNGs, like the OpenStack ones (needs Pillow).

    python3 ui/mock/vcf/quantize.py docs/vcf/images
"""
import sys
from pathlib import Path
from PIL import Image

for p in sorted(Path(sys.argv[1] if len(sys.argv) > 1 else "docs/vcf/images").rglob("*.png")):
    im = Image.open(p)
    if im.mode == "P":
        continue
    im.convert("RGB").quantize(colors=256, method=Image.Quantize.MEDIANCUT, dither=Image.Dither.NONE).save(p, optimize=True)
    print("quantized", p)

#!/usr/bin/env python3
"""Makes every app icon from build/icon-source.png (the Vellum artwork).

    python3 build/make-icons.py

The artwork is a rounded tile on a black square. Desktop icons keep the tile
and make the corners around it transparent; phone icons are a full-bleed
square cut from inside the tile, because iOS and Android round the corners
themselves.
"""
import os
from PIL import Image, ImageDraw, ImageFilter

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
src = Image.open(os.path.join(ROOT, 'build', 'icon-source.png')).convert('RGB')

# The tile inside the artwork (measured from the image).
TILE = (148, 147, 1098, 1083)  # left, top, right, bottom
RADIUS = 246
TILE_EDGE = (8, 2, 20)  # colour just inside the tile's edge


def rounded_mask(size, box, radius, scale=4):
    """An anti-aliased rounded-rectangle mask."""
    w, h = size
    big = Image.new('L', (w * scale, h * scale), 0)
    ImageDraw.Draw(big).rounded_rectangle([v * scale for v in box], radius * scale, fill=255)
    return big.resize(size, Image.LANCZOS)


def desktop_icon(size=1024, fill=824 / 1024):
    """The tile with transparent corners. `fill` is the share of the canvas the
    tile covers: 824 of 1024 is Apple's standard margin; the desktop icons use
    nearly the whole square instead, so Vellum looks large on every system."""
    cx, cy = (TILE[0] + TILE[2]) / 2, (TILE[1] + TILE[3]) / 2
    half = (TILE[2] - TILE[0]) / 2 / fill
    crop = (round(cx - half), round(cy - half), round(cx + half), round(cy + half))
    rgba = src.convert('RGBA')
    rgba.putalpha(rounded_mask(src.size, (TILE[0] - 1, TILE[1] - 1, TILE[2] + 1, TILE[3] + 1), RADIUS))
    return rgba.crop(crop).resize((size, size), Image.LANCZOS)


def full_bleed(size=1024, inset=14):
    """A square from inside the tile, its outline and black corners painted over."""
    l, t, r, b = TILE[0] + inset, TILE[1] + inset, TILE[2] - inset, TILE[3] - inset
    side = min(r - l, b - t)
    cx, cy = (l + r) / 2, (t + b) / 2
    crop = (round(cx - side / 2), round(cy - side / 2), round(cx + side / 2), round(cy + side / 2))
    base = Image.new('RGB', src.size, TILE_EDGE)
    base.paste(src, (0, 0), rounded_mask(src.size, (l, t, r, b), RADIUS - inset))
    return base.crop(crop).resize((size, size), Image.LANCZOS)


def splash(size=2732, tile=700, bg=(0, 0, 8)):
    canvas = Image.new('RGB', (size, size), bg)
    icon = desktop_icon(tile)
    canvas.paste(icon, ((size - tile) // 2, (size - tile) // 2), icon)
    return canvas


def tray_template(size):
    """macOS menu bar icon: a black page outline with lines, on transparent."""
    s = 8
    img = Image.new('RGBA', (size * s, size * s), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    u = size * s / 22
    w = max(1, round(1.6 * u))
    d.rounded_rectangle([5 * u, 2.5 * u, 17 * u, 19.5 * u], radius=2.4 * u, outline=(0, 0, 0, 255), width=w)
    for y, x2 in ((8.5, 14), (11.5, 13), (14.5, 11)):
        d.line([8 * u, y * u, x2 * u, y * u], fill=(0, 0, 0, 255), width=w)
    return img.resize((size, size), Image.LANCZOS)


def out(*parts):
    p = os.path.join(ROOT, *parts)
    os.makedirs(os.path.dirname(p), exist_ok=True)
    return p


full = desktop_icon(1024, fill=0.96)  # macOS, Windows and Linux
full.save(out('build', 'icon.png'))
ico_sizes = [(16, 16), (20, 20), (24, 24), (32, 32), (40, 40), (48, 48), (64, 64), (128, 128), (256, 256)]
# Bitmap frames: some Windows surfaces (the taskbar among them) can fail on PNG-compressed small icons.
full.save(out('build', 'icon.ico'), format='ICO', sizes=ico_sizes, bitmap_format='bmp')
full.save(out('src', 'assets', 'icon.ico'), format='ICO', sizes=ico_sizes, bitmap_format='bmp')
full.resize((256, 256), Image.LANCZOS).save(out('src', 'assets', 'icon.png'))
for s in (16, 32, 48, 64, 128, 256, 512):  # Linux menus and taskbars look icons up by these sizes
    full.resize((s, s), Image.LANCZOS).save(out('build', 'icons', f'{s}x{s}.png'))
desktop_icon(1024, fill=1.0).resize((32, 32), Image.LANCZOS).save(out('src', 'assets', 'tray.png'))
tray_template(22).save(out('src', 'assets', 'trayTemplate.png'))
tray_template(44).save(out('src', 'assets', 'trayTemplate@2x.png'))

# Phone apps (fed to @capacitor/assets: cd mobile && npx @capacitor/assets generate)
bleed = full_bleed(1024)
bleed.save(out('mobile', 'assets', 'icon-only.png'))
bleed.save(out('mobile', 'assets', 'icon-foreground.png'))
Image.new('RGB', (1024, 1024), TILE_EDGE).save(out('mobile', 'assets', 'icon-background.png'))
splash().save(out('mobile', 'assets', 'splash.png'))
splash().save(out('mobile', 'assets', 'splash-dark.png'))
print('icons written')

"""Shared artwork for the PWA icons and the Android launcher icons / splash.
Draws the silver cage with the copper hedgehog star on a dark gradient."""

import math

from PIL import Image, ImageDraw, ImageFilter

DARK_TOP = (29, 37, 38)
DARK_BOTTOM = (10, 14, 15)
COPPER_HI = (255, 208, 172)
COPPER = (224, 140, 93)
COPPER_DARK = (150, 78, 45)
STEEL_LIGHT = (222, 228, 226, 255)
STEEL_MID = (150, 161, 158, 255)


def lerp(a, b, t):
    return tuple(int(a[i] + (b[i] - a[i]) * t) for i in range(3))


def _gradient_tile(size, shape, pad_ratio):
    bg = Image.new('RGBA', (size, size), (0, 0, 0, 0))
    bd = ImageDraw.Draw(bg)
    steps = max(96, size // 2)
    for i in range(steps):
        t = i / (steps - 1)
        col = lerp(DARK_TOP, DARK_BOTTOM, t)
        y0 = int(size * i / steps)
        y1 = int(size * (i + 1) / steps) + 1
        bd.rectangle([0, y0, size, y1], fill=col + (255,))
    mask = Image.new('L', (size, size), 0)
    md = ImageDraw.Draw(mask)
    if shape == 'circle':
        md.ellipse([0, 0, size - 1, size - 1], fill=255)
    else:
        pad = int(size * pad_ratio)
        r = int((size - 2 * pad) * 0.24)
        md.rounded_rectangle([pad, pad, size - pad, size - pad], radius=r, fill=255)
    img = Image.new('RGBA', (size, size), (0, 0, 0, 0))
    img.paste(bg, (0, 0), mask)
    return img, mask


def draw_art(img, cx, cy, unit, mask=None):
    """Draw cage rings, bars and the copper star, centred on (cx, cy)."""
    S = img.size[0]

    # soft copper glow behind the ball
    glow = Image.new('RGBA', img.size, (0, 0, 0, 0))
    gd = ImageDraw.Draw(glow)
    gr = int(unit * 0.46)
    gd.ellipse([cx - gr, cy - gr, cx + gr, cy + gr], fill=(218, 129, 82, 95))
    glow = glow.filter(ImageFilter.GaussianBlur(S * 0.075))
    if mask is not None:
        glow.putalpha(Image.composite(glow.getchannel('A'), Image.new('L', img.size, 0), mask))
    img.alpha_composite(glow)

    d = ImageDraw.Draw(img)
    bar_w = max(4, int(unit * 0.058))
    cage_w = unit * 0.86
    cage_h = unit * 0.98
    ring_h = unit * 0.11
    back_y = cy - cage_h / 2
    front_y = cy + cage_h / 2

    # cage rings (back and front) with a highlight arc
    for y in (back_y, front_y):
        d.ellipse([cx - cage_w / 2, y - ring_h, cx + cage_w / 2, y + ring_h], outline=STEEL_MID, width=int(bar_w * 1.25))
        d.arc([cx - cage_w / 2, y - ring_h, cx + cage_w / 2, y + ring_h], 185, 355, fill=STEEL_LIGHT, width=max(2, int(bar_w * 0.45)))

    # vertical bars
    for fx in (-0.33, 0.0, 0.33):
        x = cx + fx * cage_w
        d.line([x, back_y, x, front_y], fill=STEEL_MID, width=bar_w)
        d.line([x - bar_w * 0.18, back_y + bar_w, x - bar_w * 0.18, front_y - bar_w], fill=STEEL_LIGHT, width=max(2, int(bar_w * 0.32)))

    # copper star rays
    ball_r = unit * 0.155
    ray_in = ball_r * 1.28
    ray_out = unit * 0.36
    ray_w = max(4, int(unit * 0.062))
    for i in range(8):
        a = i * math.pi / 4 + math.pi / 8
        r1 = ray_out if i % 2 == 0 else ray_out * 0.82
        x0, y0 = cx + math.cos(a) * ray_in, cy + math.sin(a) * ray_in
        x1, y1 = cx + math.cos(a) * r1, cy + math.sin(a) * r1
        d.line([(x0, y0), (x1, y1)], fill=COPPER_DARK, width=ray_w + max(3, S // 150))
        d.line([(x0, y0), (x1, y1)], fill=COPPER, width=ray_w)
        d.line([(x0 - 1, y0 - 1), (x1 - 1, y1 - 1)], fill=COPPER_HI, width=max(2, ray_w // 3))

    # copper ball with radial shading
    ball_img = Image.new('RGBA', img.size, (0, 0, 0, 0))
    bdraw = ImageDraw.Draw(ball_img)
    for i in range(40):
        t = i / 39
        rr = ball_r * (1 - t * 0.92)
        ox = -ball_r * 0.28 * t
        oy = -ball_r * 0.32 * t
        col = lerp((168, 90, 52), COPPER_HI, t ** 0.85)
        bdraw.ellipse([cx + ox - rr, cy + oy - rr, cx + ox + rr, cy + oy + rr], fill=col + (255,))
    bm = Image.new('L', img.size, 0)
    ImageDraw.Draw(bm).ellipse([cx - ball_r, cy - ball_r, cx + ball_r, cy + ball_r], fill=255)
    img.paste(ball_img, (0, 0), bm)
    d = ImageDraw.Draw(img)
    d.ellipse([cx - ball_r, cy - ball_r, cx + ball_r, cy + ball_r], outline=(116, 58, 32, 150), width=max(2, S // 260))
    hr = ball_r * 0.26
    d.ellipse([cx - ball_r * 0.42 - hr, cy - ball_r * 0.45 - hr, cx - ball_r * 0.42 + hr, cy - ball_r * 0.45 + hr], fill=(255, 238, 220, 160))


def make_tile(size, maskable=False):
    """Rounded-square icon (PWA icon, legacy launcher icon, splash tile)."""
    S = size * 4
    pad_ratio = 0.14 if maskable else 0.045
    pad = int(S * pad_ratio)
    img, mask = _gradient_tile(S, 'rounded', pad_ratio)
    r = int((S - 2 * pad) * 0.24)
    border_inset = int(pad + S * 0.012)
    ImageDraw.Draw(img).rounded_rectangle(
        [border_inset, border_inset, S - border_inset, S - border_inset],
        radius=int(r * 0.9), outline=(255, 255, 255, 34), width=max(2, S // 220),
    )
    unit = S - 2 * (pad + S * 0.11)
    draw_art(img, S / 2, S / 2, unit, mask=mask)
    return img.resize((size, size), Image.LANCZOS)


def make_round(size):
    """Circular launcher icon (legacy round icon)."""
    S = size * 4
    img, mask = _gradient_tile(S, 'circle', 0.0)
    draw_art(img, S / 2, S / 2, S * 0.68, mask=mask)
    return img.resize((size, size), Image.LANCZOS)


def make_foreground(size):
    """Transparent adaptive-icon foreground (108dp canvas, art inside safe zone)."""
    S = size * 4
    img = Image.new('RGBA', (S, S), (0, 0, 0, 0))
    draw_art(img, S / 2, S / 2, S * 0.60)
    return img.resize((size, size), Image.LANCZOS)

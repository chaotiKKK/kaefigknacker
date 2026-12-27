"""Generate Android launcher icons (legacy, round, adaptive foreground) and
branded splash screens for Käfigknacker. Reuses the PWA icon artwork."""

import os

from PIL import Image, ImageDraw, ImageFilter, ImageFont

from icon_art import lerp, make_foreground, make_round, make_tile

RES = 'android/app/src/main/res'
DENSITIES = {'mdpi': 1, 'hdpi': 1.5, 'xhdpi': 2, 'xxhdpi': 3, 'xxxhdpi': 4}


def load_font(size, bold=True):
    candidates = [
        'C:/Windows/Fonts/segoeuib.ttf' if bold else 'C:/Windows/Fonts/segoeui.ttf',
        'C:/Windows/Fonts/arialbd.ttf' if bold else 'C:/Windows/Fonts/arial.ttf',
        '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf' if bold else '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf',
    ]
    for path in candidates:
        if os.path.exists(path):
            return ImageFont.truetype(path, size)
    return ImageFont.load_default()


def draw_tracked(draw, cx, y, text, font, fill, tracking):
    widths = [draw.textlength(ch, font=font) for ch in text]
    total = sum(widths) + tracking * (len(text) - 1)
    x = cx - total / 2
    for ch, w in zip(text, widths):
        draw.text((x, y), ch, font=font, fill=fill)
        x += w + tracking


def make_splash(w, h, wordmark=True):
    S = 2  # supersampling
    W, H = w * S, h * S
    img = Image.new('RGBA', (W, H), (0, 0, 0, 255))
    d = ImageDraw.Draw(img)
    steps = max(96, H // 8)
    for i in range(steps):
        t = i / (steps - 1)
        col = lerp((13, 18, 19), (8, 11, 12), t)
        d.rectangle([0, int(H * i / steps), W, int(H * (i + 1) / steps) + 1], fill=col + (255,))

    # soft copper glow behind the icon and a faint teal glow lower right
    glow = Image.new('RGBA', (W, H), (0, 0, 0, 0))
    gd = ImageDraw.Draw(glow)
    m = min(W, H)
    gx, gy = W / 2, H * 0.43
    r1 = m * 0.55
    gd.ellipse([gx - r1, gy - r1, gx + r1, gy + r1], fill=(230, 142, 94, 64))
    r2 = m * 0.42
    gd.ellipse([W * 0.86 - r2, H * 0.9 - r2, W * 0.86 + r2, H * 0.9 + r2], fill=(111, 233, 214, 26))
    glow = glow.filter(ImageFilter.GaussianBlur(m * 0.22))
    img.alpha_composite(glow)

    icon_size = int(m * 0.27)
    tile = make_tile(icon_size * 2).resize((icon_size, icon_size), Image.LANCZOS)

    if wordmark:
        title_font = load_font(int(m * 0.085), bold=True)
        sub_font = load_font(max(10, int(m * 0.027)), bold=False)
        title = 'Käfigknacker'
        sub = 'IGEL IM KÄFIG LÖSER'
        gap = int(icon_size * 0.22)
        title_h = int(m * 0.105)
        sub_h = int(m * 0.05)
        total_h = icon_size + gap + title_h + sub_h
        top = (H - total_h) / 2 - int(m * 0.015)
        img.alpha_composite(tile, ((W - icon_size) // 2, int(top)))
        d = ImageDraw.Draw(img)
        draw_tracked(d, W / 2, top + icon_size + gap, title, title_font, (245, 248, 247, 255), int(m * 0.003))
        draw_tracked(d, W / 2, top + icon_size + gap + title_h, sub, sub_font, (230, 149, 102, 235), int(m * 0.008))
    else:
        img.alpha_composite(tile, ((W - icon_size) // 2, (H - icon_size) // 2))

    return img.resize((w, h), Image.LANCZOS).convert('RGB')


def main():
    # Legacy launcher icons, round variants and adaptive foregrounds
    for name, scale in DENSITIES.items():
        folder = os.path.join(RES, f'mipmap-{name}')
        os.makedirs(folder, exist_ok=True)
        legacy = int(48 * scale)
        make_tile(legacy).save(os.path.join(folder, 'ic_launcher.png'))
        make_round(legacy).save(os.path.join(folder, 'ic_launcher_round.png'))
        make_foreground(int(108 * scale)).save(os.path.join(folder, 'ic_launcher_foreground.png'))

    # Splash screens: default + portrait/landscape densities
    os.makedirs(os.path.join(RES, 'drawable'), exist_ok=True)
    make_splash(480, 320).save(os.path.join(RES, 'drawable', 'splash.png'))
    splash_sizes = {
        'port': {'mdpi': (320, 480), 'hdpi': (480, 800), 'xhdpi': (720, 1280), 'xxhdpi': (960, 1600), 'xxxhdpi': (1280, 1920)},
        'land': {'mdpi': (480, 320), 'hdpi': (800, 480), 'xhdpi': (1280, 720), 'xxhdpi': (1600, 960), 'xxxhdpi': (1920, 1280)},
    }
    for orient, sizes in splash_sizes.items():
        for name, (w, h) in sizes.items():
            folder = os.path.join(RES, f'drawable-{orient}-{name}')
            os.makedirs(folder, exist_ok=True)
            make_splash(w, h).save(os.path.join(folder, 'splash.png'))
    print('android assets generated')


if __name__ == '__main__':
    main()

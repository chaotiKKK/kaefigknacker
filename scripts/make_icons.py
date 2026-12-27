"""Generate the PWA icons in public/icons from the shared artwork."""

import os

from icon_art import make_tile

OUT = 'public/icons'
os.makedirs(OUT, exist_ok=True)

for s in (192, 512):
    make_tile(s).save(os.path.join(OUT, f'icon-{s}.png'))
make_tile(512, maskable=True).save(os.path.join(OUT, 'icon-maskable-512.png'))
make_tile(180).save(os.path.join(OUT, 'apple-touch-icon.png'))
print('icons done')

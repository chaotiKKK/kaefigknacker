"""Generate the Windows app icon (electron/build/icon.ico) from the shared artwork."""

import os

from icon_art import make_tile

OUT = 'electron/build/icon.ico'
SIZES = [16, 24, 32, 48, 64, 128, 256]

os.makedirs(os.path.dirname(OUT), exist_ok=True)
make_tile(256).save(OUT, format='ICO', sizes=[(s, s) for s in SIZES])
print('windows icon done')

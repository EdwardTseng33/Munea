# -*- coding: utf-8 -*-
"""嘴和眼的貼片裁到剛好（2026-12-29）：以前每張都是整張畫布 1536×2752，真正有圖的不到 1%。
圖的內容一個像素都不改，只丟掉透明的邊。companion-face.js 的 SKINS 記著每塊放回哪裡。
用法：python crop_parts.py <素材資料夾>　（讀 mouth-half/mouth-open/eyes-closed.webp，寫 cut-*.webp）"""
import sys, os
from PIL import Image
D = sys.argv[1]; PAD = 6
load = lambda n: Image.open(os.path.join(D, n + '.webp')).convert('RGBA')
for group in (('mouth-half', 'mouth-open'), ('eyes-closed',)):
    ims = {n: load(n) for n in group}
    bs = [i.getchannel('A').getbbox() for i in ims.values()]
    b = (min(x[0] for x in bs) - PAD, min(x[1] for x in bs) - PAD, max(x[2] for x in bs) + PAD, max(x[3] for x in bs) + PAD)
    for n, i in ims.items():
        c = i.crop(b); p = os.path.join(D, 'cut-' + n + '.webp'); c.save(p, 'WEBP', lossless=True, method=6, quality=100, exact=True)
        back = Image.new('RGBA', i.size); back.paste(Image.open(p).convert('RGBA'), b[:2])
        a = i.getchannel('A'); same = back.getchannel('A').tobytes() == a.tobytes() and Image.composite(back, Image.new('RGBA', i.size), a).tobytes() == Image.composite(i, Image.new('RGBA', i.size), a).tobytes()
        print(n, '放回位置 [%d, %d, %d, %d]' % (b[0], b[1], b[2] - b[0], b[3] - b[1]), '內容相同' if same else '★不同', os.path.getsize(p))

import sys, glob, os, io, base64
import numpy as np
from PIL import Image
d = sys.argv[1]
groups = {}
for f in sorted(glob.glob(d + '/*.png')):
    n = os.path.basename(f)[:-4]; im = Image.open(f).convert('RGB'); a = np.asarray(im).astype(int); W = a.shape[1]; s = W // 402 or 1
    col = a[:, 6*s:10*s].mean(1)   # 最左邊一條：沒有字，看底色從上到下怎麼變
    seg = []; st = 0
    for i in range(1, min(len(col), 160*s)):
        if np.abs(col[i] - col[i-1]).max() > 2: seg.append(f"{st//s}-{i//s}:#{''.join('%02X' % round(x) for x in col[st])}"); st = i
    seg.append(f"{st//s}-:#{''.join('%02X' % round(x) for x in col[min(st+2, len(col)-1)])}")
    print(n, ' '.join(seg[:14]))
    groups.setdefault('-'.join(n.split('-')[:3]), []).append((n, im.resize((300, round(im.height * 300 / im.width)))))
def out(name, im):
    b = io.BytesIO(); im.save(b, 'JPEG', quality=72); t = base64.b64encode(b.getvalue()).decode()
    print(f'=====IMG {name}====='); [print(t[k:k+4000]) for k in range(0, len(t), 4000)]; print('=====END=====')
for g, L in groups.items():
    sheet = Image.new('RGB', (306 * len(L), L[0][1].height), (200, 0, 120))
    for i, (_, im) in enumerate(L): sheet.paste(im, (i * 306, 0))
    out(g, sheet)

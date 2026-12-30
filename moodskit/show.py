# 只給驗證用：把模擬器連續截圖裡「心情那一排」切出來，算每張跟靜止時差多少，挑有動的幾張拼成一張圖印出來。
import sys, glob, os, io, base64, json, re
import numpy as np
from PIL import Image, ImageDraw
d = sys.argv[1]
log = open(d + '/log.txt', encoding='utf-8').read()
print(open(d + '/device.txt').read()); print(log)
st = json.loads(re.search(r'## state: js=(\{.*?\}) err', log).group(1))
r, dpr = st['rect'], st['dpr']
def box(im):
    s = im.width / st['iw']
    x0, y0, w, h = r
    return (max(0, int((x0 - 6) * s)), max(0, int((y0 - 56) * s)), min(im.width, int((x0 + w + 6) * s)), int((y0 + h + 24) * s))
def load(prefix):
    L = []
    for f in sorted(glob.glob(f'{d}/f/{prefix}-*.png')):
        t = float(os.path.basename(f)[len(prefix) + 1:-4]); im = Image.open(f).convert('RGB')
        L.append((t, im.crop(box(im))))
    return L
def faces_diff(a, b):
    a = np.asarray(a).astype(int); b = np.asarray(b).astype(int); W = a.shape[1]
    return [round(float(np.abs(a[:, k*W//6:(k+1)*W//6] - b[:, k*W//6:(k+1)*W//6]).mean()), 2) for k in range(6)]
NAMES = ['開心', '愉快', '平靜', '低落', '焦慮', '生氣']
def report(prefix, title):
    L = load(prefix)
    if not L: print('no frames', prefix); return
    arr = np.stack([np.asarray(im).astype(int) for _, im in L]); ref = Image.fromarray(np.median(arr, 0).astype('uint8'))
    t0 = L[0][0]; moving = []
    print(f'=== {title}: {len(L)} frames over {L[-1][0]-t0:.1f}s')
    for t, im in L:
        dd = faces_diff(im, ref); m = max(dd)
        flag = 'MOVE' if m > 1.5 else '    '
        print(f'{t:.2f} +{t-t0:5.1f}s {flag} ' + ' '.join(f'{NAMES[k]}{dd[k]:5.2f}' for k in range(6)))
        if m > 1.5: moving.append((t, im, dd))
    print(f'moving frames: {len(moving)}/{len(L)}')
    pick = [(L[0][0], L[0][1], None)] + sorted(moving, key=lambda x: -max(x[2]))[:15]
    pick.sort(key=lambda x: x[0])
    W = 520; rows = []
    for t, im, dd in pick:
        im2 = im.resize((W, round(im.height * W / im.width)))
        c = Image.new('RGB', (W, im2.height + 26), (255, 255, 255)); c.paste(im2, (0, 26))
        lab = f'+{t-t0:.1f}s ' + ('still (reference)' if dd is None else 'moving: ' + ','.join(str(k) for k in range(6) if dd[k] > 1.5))
        ImageDraw.Draw(c).text((6, 6), lab, fill=(200, 0, 0)); rows.append(c)
    sheet = Image.new('RGB', (W, sum(x.height for x in rows)), (0, 0, 0)); y = 0
    for x in rows: sheet.paste(x, (0, y)); y += x.height
    b = io.BytesIO(); sheet.save(b, 'JPEG', quality=70); t = base64.b64encode(b.getvalue()).decode()
    print(f'=====IMG {prefix}====='); [print(t[k:k+4000]) for k in range(0, len(t), 4000)]; print('=====END=====')
report('n', 'normal 42s')
report('p', 'after press')
report('r', 'reduce motion on 20s')
full = sorted(glob.glob(f'{d}/f/n-*.png'))[0]
im = Image.open(full).convert('RGB'); im = im.resize((360, round(im.height * 360 / im.width)))
b = io.BytesIO(); im.save(b, 'JPEG', quality=70); t = base64.b64encode(b.getvalue()).decode()
print('=====IMG fullscreen====='); [print(t[k:k+4000]) for k in range(0, len(t), 4000)]; print('=====END=====')

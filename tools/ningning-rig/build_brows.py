# -*- coding: utf-8 -*-
"""聽的時候眉毛微微抬起來（2026-12-29）：不畫新的，把定稿圖上原本那對眉毛拆成三層，手機自己移。
  brow-skin.webp   原本眉毛的位置補回皮膚色
  brow-pair.webp   原本的眉毛（會動的只有這一層）
  brow-hair.webp   壓在左眉上面的那一絡髮絲（不動，眉毛從它底下過）
三層疊在原位時跟定稿圖要看不出差別；最後會印出差多少。
用法：python build_brows.py <素材資料夾（要有 body.webp）> [檢查圖輸出.png]"""
import sys, os
import numpy as np
import cv2
from PIL import Image

D = sys.argv[1]
base = np.asarray(Image.open(os.path.join(D, 'body.webp')).convert('RGB')).astype(np.float32)
X0, Y0, X1, Y1 = 572, 912, 996, 996          # 三層共用的框（原圖像素）；companion-face.js 的 BROW 要跟著改
z = base[Y0:Y1, X0:X1].copy()
H, W = z.shape[:2]
lum = z.mean(axis=2)
SKIN_L, DARK_L = 192.0, 52.0
cover = np.clip((SKIN_L - lum) / (SKIN_L - DARK_L), 0, 1)     # 這一點有多少是深色

# 髮絲左右緣：眉毛上方與下方量得到，中間交叉的地方用曲線接起來
ls, rs, ys = [], [], []
def run(y, cx):
    row = cover[y] > 0.5
    if not row[cx]: return None
    a = b = cx
    while a > 0 and row[a - 1]: a -= 1
    while b < W - 1 and row[b + 1]: b += 1
    return a, b
guess = {922: 616, 930: 613, 938: 611, 944: 609, 980: 599, 984: 597, 988: 595, 992: 592}
yy = sorted(guess)
for y in list(range(920, 945)) + list(range(981, 995)):
    cx = int(np.interp(y, yy, [guess[k] for k in yy])) - X0
    r = run(y - Y0, cx)
    if r and r[1] - r[0] < 16: ys.append(y - Y0); ls.append(r[0]); rs.append(r[1])
pl, pr = np.polyfit(ys, ls, 3), np.polyfit(ys, rs, 3)
print('髮絲量到', len(ys), '列；寬', round(float(np.mean(np.array(rs) - np.array(ls))), 1))
S = 8
big = np.zeros((H * S, W * S), np.uint8)
t = np.arange(0, H, 0.25)
poly = np.concatenate([np.stack([np.polyval(pl, t), t], 1), np.stack([np.polyval(pr, t) + 1, t], 1)[::-1]])
cv2.fillPoly(big, [np.round(poly * S).astype(np.int32)], 255)
strand = cv2.resize(big, (W, H), interpolation=cv2.INTER_AREA).astype(np.float32) / 255

# 眉毛：左右各一塊，用大致範圍框住（不含髮絲、不含頭髮）
zone = np.zeros((H, W), np.uint8)
for x0, y0, x1, y1 in ((584, 942, 736, 984), (832, 942, 984, 984)):
    zone[y0 - Y0:y1 - Y0, x0 - X0:x1 - X0] = 1
hair = np.zeros((H, W), bool)                                 # 左右兩側的大片頭髮
n, lab = cv2.connectedComponents((cover > 0.5).astype(np.uint8) * (strand < 0.05).astype(np.uint8))
for k in range(1, n):
    m = lab == k
    if m[:, 0].any() or m[:, -1].any() or m[0].any(): hair |= m
hair0 = hair.copy(); hair = cv2.dilate(hair.astype(np.uint8), np.ones((3, 3), np.uint8)) > 0
brow = cover * zone * (~hair)
# 只留真的眉毛那兩塊和它們的邊：額頭上的橘色陰影、皮膚雜點不收
solid0 = ((brow > 0.45) & (strand < 0.02)).astype(np.uint8)
n, lab, st, _ = cv2.connectedComponentsWithStats(solid0)
keep = np.isin(lab, [k for k in range(1, n) if st[k, cv2.CC_STAT_AREA] >= 25]).astype(np.uint8)
brow *= cv2.dilate(keep, np.ones((5, 5), np.uint8))
# 被髮絲蓋住的那一小段眉毛：用兩側的上下緣連起來補滿
sx = np.where((strand > 0.02).any(axis=0))[0]
cols = [x for x in range(X0 and 584 - X0, 660 - X0)]
top, bot, okx = [], [], []
for x in cols:
    c = np.where((brow[:, x] > 0.5) & (strand[:, x] < 0.02))[0]
    s = strand[942 - Y0:984 - Y0, x].max()
    if len(c) and s < 0.02: okx.append(x); top.append(c[0]); bot.append(c[-1] + 1)
tail = [x for x in okx if x < sx.min() + 40]
brow_ns = brow * (strand < 0.02)
pt, pb = np.polyfit(okx, top, 3), np.polyfit(okx, bot, 3)
fill = np.zeros((H * S, W * S), np.uint8)
xs = np.arange(min(okx), max(okx) + 1)
xs = xs[(xs >= 596 - X0) & (xs <= 622 - X0)]
if len(xs):
    p = np.concatenate([np.stack([xs, np.polyval(pt, xs)], 1), np.stack([xs, np.polyval(pb, xs)], 1)[::-1]])
    cv2.fillPoly(fill, [np.round(p * S).astype(np.int32)], 255)
fill = cv2.resize(fill, (W, H), interpolation=cv2.INTER_AREA).astype(np.float32) / 255
brow = np.maximum(brow_ns, fill * (strand >= 0.02))

def spread(alpha, thr=0.95):                                    # 邊緣半透明的點用旁邊實心處的顏色，才不會帶皮膚邊
    solid = ((alpha > thr) & (strand < 0.02 if alpha is brow else np.ones_like(strand, bool))).astype(np.uint8)
    return cv2.inpaint(z.astype(np.uint8), (1 - solid).astype(np.uint8), 5, cv2.INPAINT_TELEA) if solid.any() else z.astype(np.uint8)
hole = (cv2.dilate(((brow > 0.02) | ((strand > 0.02))).astype(np.uint8), np.ones((15, 15), np.uint8)) > 0) & ~hair0
# 補皮膚：只跟旁邊真的皮膚借顏色（頭髮、髮絲、橘色陰影都不借），才不會有灰灰的一塊
near_skin = ((np.abs(z - np.array([246, 183, 150])).sum(axis=2) < 40) & ~hole).astype(np.float32)
g = lambda a: cv2.GaussianBlur(a, (0, 0), 14)
fillc = np.dstack([g(z[..., c] * near_skin) for c in range(3)]) / np.maximum(g(near_skin), 1e-4)[..., None]
skin = np.where(hole[..., None], fillc, z).clip(0, 255).astype(np.uint8)
need = np.minimum(1, cv2.GaussianBlur(cv2.dilate((brow > 0.01).astype(np.uint8), np.ones((13, 13), np.uint8)).astype(np.float32), (0, 0), 1.6) * 1.15)   # 連眉毛外圈那一道淡淡的亮邊一起蓋掉
need *= 1 - np.clip((cover - 0.15) / 0.5, 0, 1) * hair                      # 碰到大片頭髮的地方照頭髮的邊讓開
def out(rgb, a, name):
    a8 = np.round(np.clip(a, 0, 1) * 255).astype(np.uint8); rgb = rgb.copy(); rgb[a8 == 0] = 0
    im = Image.fromarray(np.dstack([rgb, a8]), 'RGBA'); im.save(os.path.join(D, name), 'WEBP', lossless=True, method=6, quality=100); return im
hc = np.full((H, W, 3), np.array([53, 37, 40]), np.uint8)
hs = (strand > 0.95)
hc = cv2.inpaint(z.astype(np.uint8), (~(hs & (brow < 0.02))).astype(np.uint8), 5, cv2.INPAINT_TELEA) if hs.any() else hc
near = cv2.dilate((brow > 0.01).astype(np.uint8), np.ones((41, 5), np.uint8)).astype(np.float32)
a_skin = out(skin, need, 'brow-skin.webp')
a_brow = out(spread(brow), brow, 'brow-pair.webp')
a_hair = out(hc, strand * (near > 0), 'brow-hair.webp')

def comp(dy):
    im = Image.fromarray(base.astype(np.uint8)).convert('RGBA')
    for l, d in ((a_skin, 0), (a_brow, dy), (a_hair, 0)):
        lay = Image.new('RGBA', im.size); lay.paste(l, (X0, Y0 + d)); im.alpha_composite(lay)
    return im.convert('RGB')
d = np.abs(np.asarray(comp(0)).astype(int) - base.astype(int)).sum(axis=2)
print('原位疊回去：差超過 30 的點', int((d > 30).sum()), '｜最大差', int(d.max()), '｜檔案', {f: os.path.getsize(os.path.join(D, f)) for f in ('brow-skin.webp', 'brow-pair.webp', 'brow-hair.webp')})
if len(sys.argv) > 2:
    box = (540, 880, 1030, 1100); ims = [Image.fromarray(base.astype(np.uint8)).crop(box)] + [comp(-k).crop(box) for k in (0, 10, 16)]
    s = Image.new('RGB', (980 * 2, 440 * 2))
    for i, im in enumerate(ims): s.paste(im.resize((980, 440), Image.LANCZOS), ((i % 2) * 980, (i // 2) * 440))
    s.save(sys.argv[2])

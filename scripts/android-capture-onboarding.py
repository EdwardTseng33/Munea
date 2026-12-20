#!/usr/bin/env python3
"""第一次打開 App 的開場三頁：等每一頁的圖真的出現才拍，一直空白就判定不過。

2026-12-20：安卓正式打包流程只在「按下去的那一瞬間」拍一張，拍到第二頁的字、圖還是空的，
分不出是拍太早還是圖壞了。這支改成看畫面本身：中間那一塊有東西、而且連續兩格一樣，才算好。

用法：python3 scripts/android-capture-onboarding.py --out-prefix release-onboarding
"""
import argparse
import struct
import subprocess
import sys
import time
from pathlib import Path

TAP_TOOL = Path(__file__).with_name('android-ui-tap-by-text.py')
MIN_COLOURS = 6      # 空白頁這一塊只有一兩種顏色；有圖的頁面幾十種以上
PAGES = 3


def art_region(raw):
    """把原始畫面中間那一塊（圖的位置）抽樣成一串顏色。看不懂的畫面回空的。"""
    if len(raw) < 16:
        return ()
    width, height = struct.unpack('<II', raw[:8])
    header = len(raw) - width * height * 4
    if width <= 0 or height <= 0 or header not in (12, 16):
        return ()
    step = max(4, width // 120)
    picked = []
    for y in range(int(height * 0.32), int(height * 0.78), step):
        row = header + y * width * 4
        for x in range(int(width * 0.08), int(width * 0.92), step):
            at = row + x * 4
            picked.append(raw[at:at + 3])
    return tuple(picked)


def has_art(region):
    return len({bytes(c >> 4 for c in colour) for colour in region}) >= MIN_COLOURS


def wait_for_page(previous, timeout, grab, clock=time.monotonic, pause=time.sleep):
    """等到「有圖、跟上一頁不一樣、連續兩格相同」。逾時回 None。"""
    deadline = clock() + timeout
    last = None
    while clock() < deadline:
        region = grab()
        if region and has_art(region) and region != previous:
            if region == last:
                return region
            last = region
        else:
            last = None
        pause(0.4)
    return None


def grab_screen():
    return art_region(subprocess.run(['adb', 'exec-out', 'screencap'], capture_output=True, check=False).stdout)


def save_png(path):
    with open(path, 'wb') as out:
        subprocess.run(['adb', 'exec-out', 'screencap', '-p'], stdout=out, check=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--out-prefix', required=True)
    parser.add_argument('--timeout', type=float, default=60.0, help='每一頁最多等幾秒（模擬器用軟體畫圖，比真機慢）')
    args = parser.parse_args()
    previous = None
    for page in range(1, PAGES + 1):
        if page > 1:
            subprocess.run([sys.executable, str(TAP_TOOL), '--text', '下一步,Next,次へ',
                            '--dump-path', f'{args.out_prefix}-{page}.xml', '--timeout', '60'], check=True)
        region = wait_for_page(previous, args.timeout, grab_screen)
        save_png(f'{args.out_prefix}-{page}.png')
        if region is None:
            print(f'FAIL 開場第 {page} 頁等了 {args.timeout:.0f} 秒，圖還是沒出來')
            return 1
        print(f'PASS 開場第 {page} 頁的圖看得到')
        previous = region
    return 0


if __name__ == '__main__':
    sys.exit(main())

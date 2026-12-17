#!/usr/bin/env python3
"""把 web/ 複製成「安裝包裡實際會有的那一份」，給網頁弱點掃描用。

Android 打包時用 android/app/build.gradle 的 ignoreAssetsPattern 把後台頁、機構頁、測試頁、
舊真人臉素材剔掉；這支直接讀那一行照做，build.gradle 改了這裡自動跟著變。
規則寫法（Android 打包工具的）：用冒號分隔；`<dir>名字` 只比資料夾、`<file>名字` 只比檔案；
開頭的 `!` 只是「不要印警告」；名字裡的 `*` 是萬用字元；比的是檔名本身、不分大小寫。

用法：python3 scripts/zap/build-app-web-copy.py <輸出資料夾>
"""
import fnmatch
import os
import re
import shutil
import sys

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..')
GRADLE = os.path.join(ROOT, 'android', 'app', 'build.gradle')
WEB = os.path.join(ROOT, 'web')


def load_rules():
    text = open(GRADLE, encoding='utf-8').read()
    m = re.search(r"ignoreAssetsPattern\s*=\s*'([^']*)'", text)
    if not m:
        raise SystemExit('FAIL build.gradle 裡找不到 ignoreAssetsPattern')
    rules = []
    for tok in m.group(1).split(':'):
        tok = tok.lstrip('!')
        kind = 'any'
        if tok.startswith('<dir>'):
            kind, tok = 'dir', tok[5:]
        elif tok.startswith('<file>'):
            kind, tok = 'file', tok[6:]
        if tok:
            rules.append((kind, tok.lower()))
    return rules


def ignored(name, is_dir, rules):
    low = name.lower()
    for kind, pat in rules:
        if kind == 'dir' and not is_dir:
            continue
        if kind == 'file' and is_dir:
            continue
        if fnmatch.fnmatchcase(low, pat):
            return True
    return False


def main():
    out = sys.argv[1]
    rules = load_rules()
    kept, dropped = 0, []
    for base, dirs, files in os.walk(WEB):
        rel = os.path.relpath(base, WEB)
        for d in list(dirs):
            if ignored(d, True, rules):
                dirs.remove(d)
                dropped.append(os.path.join(rel, d) + '/')
        for f in files:
            if ignored(f, False, rules):
                dropped.append(os.path.join(rel, f))
                continue
            dst = os.path.join(out, rel, f)
            os.makedirs(os.path.dirname(dst), exist_ok=True)
            shutil.copyfile(os.path.join(base, f), dst)
            kept += 1
    print('安裝包網頁層：留 %d 個檔；依打包規則剔掉 %d 項：' % (kept, len(dropped)))
    for d in sorted(dropped):
        print('  - ' + d.replace(os.sep, '/').lstrip('./'))


if __name__ == '__main__':
    main()

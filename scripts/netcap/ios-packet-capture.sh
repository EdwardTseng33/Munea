#!/usr/bin/env bash
# iPhone 封包實錄（2026-12-22，資安檢測 4.1.2.4.1 傳輸加密、4.1.4.2.4 封包流向）。
# 在雲端 Mac 的 iPhone 模擬器上錄：蘋果的錄製工具會標出每個封包是哪個程式發的，
# 再只留沐寧自己（App 本體＋它的網頁連線程式）那一份，交給 pcap-host-summary.py 整理。
#
# 用法：先跑過 scripts/ios-launch-check.sh（App 已編好），再
#   bash scripts/netcap/ios-packet-capture.sh <guest|login> <輸出資料夾>
#   guest＝未登入、正式設定；login＝本機合成的假登入、管家腦與語音指向測試機（跟安卓那套一樣）
# 跟正式包的差別只有：多掛一支自動點畫面的 ios-walk.js（login 再加測試設定）。摘要要照寫。
set -euo pipefail

SEGMENT="$1"; OUT="$2"
BUNDLE="net.munea.app"
SRC="${MUNEA_LAUNCH_BUILD_ROOT:-${RUNNER_TEMP:-/private/tmp}/munea-launch-check}/dd/Build/Products/Release-iphonesimulator/App.app"
WORK="${RUNNER_TEMP:-/private/tmp}/netcap-$SEGMENT"
BASELINE="${NETCAP_BASELINE_SECONDS:-40}"
rm -rf "$WORK"; mkdir -p "$WORK" "$OUT/shots"
APP="$WORK/App.app"; cp -R "$SRC" "$APP"

# 每一步從網頁載入起算第幾秒開始（ios-walk.js 用同一張表）。先記預定時間，錄完再換成實際按下去的時間
if [ "$SEGMENT" = guest ]; then
  PLAN='[["intro",3],["waiting",14],["decline",34],["agree",50],["call",62],["tabs",100],["idle_end",125]]'
else
  PLAN='[["waiting",3],["decline",23],["agree",39],["call",55],["tabs",100],["idle_end",125]]'
  node scripts/enable-ios-development-profile.mjs "$APP/public/src/auth-config.js"
fi
LAST=140

cp scripts/netcap/ios-walk.js "$APP/public/src/netcap-walk.js"
PLAN="$PLAN" python3 - "$APP/public/index.html" <<'PY'
import html, os, sys
p = sys.argv[1]
s = open(p, encoding='utf-8').read()
tag = '<script src="src/netcap-walk.js" data-plan="%s"></script>' % html.escape(os.environ['PLAN'], quote=True)
assert s.count('</head>') == 1
open(p, 'w', encoding='utf-8').write(s.replace('</head>', tag + '</head>'))
PY
codesign --force --sign - --preserve-metadata=entitlements "$APP" 2>&1 | tail -1

sc() { perl -e 'alarm shift; exec @ARGV' "$1" xcrun simctl "${@:2}"; }
read -r UDID DEVICE <<< "$(xcrun simctl list devices available -j | python3 -c '
import json, sys
best = None
for runtime, devices in json.load(sys.stdin)["devices"].items():
    if ".iOS-" not in runtime: continue
    v = tuple(int(x) for x in runtime.split(".iOS-")[-1].split("-") if x.isdigit())
    for d in devices:
        if d["name"].startswith("iPhone") and "Duo" not in d["name"]:
            score = (v, d["name"].endswith("Pro Max"), d["name"])
            if best is None or score > best[0]: best = (score, d["udid"], d["name"], ".".join(map(str, v)))
print(best[1], best[2] + "（iOS " + best[3] + "）")')"
xcrun simctl boot "$UDID" 2>/dev/null || true
sc 420 bootstatus "$UDID" -b > "$OUT/boot.txt" 2>&1
sc 60 uninstall "$UDID" "$BUNDLE" 2>/dev/null || true   # 上一段留下的登入與同意不能帶進來

mark() { printf '%s\t%s\t%s\n' "$1" "$2" "$3" >> "$OUT/marks.tsv"; }
now() { python3 -c 'import time; print("%.3f" % time.time())'; }
: > "$OUT/marks.tsv"

IFACE="$(route -n get default | awk '/interface:/ {print $2}')"
sudo tcpdump -i "pktap,$IFACE" -s 0 -w "$WORK/full.pcapng" > "$WORK/tcpdump.log" 2>&1 &
sleep 3
mark "$(now)" baseline "App 還沒安裝，放著 $BASELINE 秒錄這台 Mac 自己的連線"
sc 30 io "$UDID" screenshot "$WORK/warmup.png" >/dev/null 2>&1 || true   # 第一次截圖特別慢，先暖一次
sleep "$BASELINE"
mark "$(now)" install "安裝 App"
sc 180 install "$UDID" "$APP"
sc 60 privacy "$UDID" grant microphone "$BUNDLE" || true
T0="$(now)"
mark "$T0" launch "打開 App"
sc 120 launch "$UDID" "$BUNDLE" | tail -1
T0="$T0" PLAN="$PLAN" python3 >> "$OUT/marks.tsv" <<'PY'
import json, os
label = {'intro': '開場介紹卡按完', 'waiting': '資料使用同意畫面出現，什麼都不按', 'decline': '按「不同意」，停著不動',
         'agree': '回上一步，按「同意，開始使用」', 'call': '聊聊 → 按通話 → 沒登入會停在登入畫面；登入過就按「我知道了，開始聊」',
         'tabs': '其餘分頁各點一次', 'idle_end': '停手，錄收尾'}
for code, at in json.loads(os.environ['PLAN']):
    print('%.3f\t%s\t%s' % (float(os.environ['T0']) + at, code, label[code]))
PY
START=$SECONDS
while [ $((SECONDS - START)) -lt "$LAST" ]; do
  sc 8 io "$UDID" screenshot "$OUT/shots/$(printf '%03d' $((SECONDS - START)))s.png" >/dev/null 2>&1 || true
  sleep 6
done
# 哪些程式是這台模擬器裡的（證明下面留的「網頁連線程式」是沐寧用的那一個）
ps -axo pid,comm | grep -E "$UDID|CoreSimulator" | grep -iE "App.app/App|WebKit|SafariView" | tee "$OUT/simulator-processes.txt" || true
mark "$(now)" end "錄製結束"
# 自動點畫面的文字紀錄（ios-walk.js 寫在 App 不用的 IndexedDB 裡）：截圖會漏，這份不會
sc 30 terminate "$UDID" "$BUNDLE" || true
python3 - "$(sc 60 get_app_container "$UDID" "$BUNDLE" data)" "$OUT/walk-log.txt" "$OUT/marks.tsv" <<'PY' || true
import glob, json, os, re, shutil, sqlite3, sys, tempfile
best = []
for db in glob.glob(sys.argv[1] + '/Library/**/IndexedDB.sqlite3', recursive=True):
    tmp = tempfile.mkdtemp()
    for f in glob.glob(db + '*'): shutil.copy(f, tmp)
    for (value,) in sqlite3.connect(os.path.join(tmp, 'IndexedDB.sqlite3')).execute('select value from Records'):
        for text in (bytes(value).decode('latin-1'), bytes(value).decode('utf-16-le', 'ignore'), bytes(value)[1:].decode('utf-16-le', 'ignore')):
            m = re.search(r'WALKLOG<(.*?)>WALKEND', text, re.S)
            if m and len(json.loads(m.group(1))) > len(best): best = json.loads(m.group(1))
open(sys.argv[2], 'w', encoding='utf-8').write('\n'.join(best) + '\n')
print('自動點畫面的紀錄：', *(best or ['沒有讀到']), sep='\n  ')
# 預定時間從「叫模擬器開 App」起算，實際按下去會晚十秒上下；分段一律換成實際時間，沒按到的步驟就拿掉
first = {}
for line in best:
    at, text = line.split(' ', 1)
    first.setdefault(text, at)
real = {'intro': '✓介紹卡', 'waiting': '✓同意畫面在，什麼都不按', 'decline': '✓不同意', 'agree': '✓同意',
        'call': '✓聊聊分頁', 'tabs': '✓離開聊聊', 'idle_end': '✓停手'}
if best:
    rows = [r.rstrip('\n').split('\t') for r in open(sys.argv[3], encoding='utf-8')]
    rows = [[first.get(real[r[1]], ''), *r[1:]] if r[1] in real else r for r in rows]
    rows = sorted((r for r in rows if r[0]), key=lambda r: float(r[0]))
    open(sys.argv[3], 'w', encoding='utf-8').write(''.join('\t'.join(r) + '\n' for r in rows))
PY
sudo pkill -INT tcpdump; sleep 4
sudo chown "$USER" "$WORK/full.pcapng"; cat "$WORK/tcpdump.log"

# 每個程式各有幾個封包（留著當證據），再只留沐寧的
tcpdump -r "$WORK/full.pcapng" -nn -k NP 2>/dev/null | grep -oE 'proc [^:,)]+:[0-9]+' | sort | uniq -c | sort -rn > "$OUT/packets-by-process.txt" || true
head -20 "$OUT/packets-by-process.txt"
# 程式名會被系統截短，所以從實際錄到的名字挑，不寫死
FILTER="$(sed -E 's/^.*proc (.+):[0-9]+$/\1/' "$OUT/packets-by-process.txt" | grep -E '^(App$|com\.apple\.WebK)' | sort -u | sed -E 's/.*/proc = & or eproc = &/' | paste -s -d '|' - | sed 's/|/ or /g')"
echo "只留這些程式：$FILTER" | tee "$OUT/app-filter.txt"
[ -n "$FILTER" ] || { echo "FAIL 沒有錄到沐寧的任何封包"; exit 1; }
tcpdump -r "$WORK/full.pcapng" -Q "$FILTER" -w "$OUT/app.pcapng" 2>&1 | tail -1
cp "$WORK/full.pcapng" "$OUT/full.pcapng"
{
  echo "platform=ios"
  echo "release=$DEVICE"
  echo "xcode=$(xcodebuild -version | tr '\n' ' ')"
  echo "uid_capture=process"
  echo "version=$(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$SRC/Info.plist")（$(/usr/libexec/PlistBuddy -c 'Print :CFBundleVersion' "$SRC/Info.plist")）"
} > "$OUT/device.txt"
sc 60 uninstall "$UDID" "$BUNDLE" || true
ls -l "$OUT"

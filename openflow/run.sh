#!/usr/bin/env bash
# 用法：在要測的那一版程式碼資料夾裡執行；$1＝這個資料夾（openflow）的位置、$2＝輸出
set -euo pipefail
H="$1"; OUT="$2"; mkdir -p "$OUT"; BUNDLE=net.munea.app
sc() { perl -e 'alarm shift; exec @ARGV' "$1" xcrun simctl "${@:2}"; }
read -r UDID DEVICE <<< "$(xcrun simctl list devices available -j | python3 -c '
import json, sys
best = None
for runtime, devices in json.load(sys.stdin)["devices"].items():
    if ".iOS-" not in runtime: continue
    v = tuple(int(x) for x in runtime.split(".iOS-")[-1].split("-") if x.isdigit())
    for d in devices:
        if d["name"].startswith("iPhone") and "Duo" not in d["name"]:
            score = (v, d["name"].endswith("Pro"), d["name"])
            if best is None or score > best[0]: best = (score, d["udid"], d["name"], ".".join(map(str, v)))
print(best[1], best[2] + " iOS " + best[3])')"
echo "device: $DEVICE"
( xcrun simctl boot "$UDID" || true; sc 420 bootstatus "$UDID" -b ) > "$OUT/boot.txt" 2>&1 & B=$!
node scripts/enable-ios-development-profile.mjs ios/App/App/public/src/auth-config.js
cp "$H/probe.js" ios/App/App/public/src/openflow-probe.js
python3 - ios/App/App/public/index.html <<'P'
import sys,re
p=sys.argv[1]; s=open(p,encoding='utf-8').read(); k='<script src="src/secure-store.js'
assert s.count(k)==1
open(p,'w',encoding='utf-8').write(s.replace(k,'<script src="src/openflow-probe.js"></script>'+k))
P
xcodebuild -project ios/App/App.xcodeproj -scheme App -configuration Release -sdk iphonesimulator -destination "id=$UDID" -derivedDataPath "$RUNNER_TEMP/dd" CODE_SIGN_IDENTITY=- CODE_SIGNING_REQUIRED=NO CODE_SIGNING_ALLOWED=YES CODE_SIGN_STYLE=Manual build > "$OUT/build.log" 2>&1 || { grep -E "error:" "$OUT/build.log" | tail; tail -5 "$OUT/build.log"; exit 1; }
APP="$RUNNER_TEMP/dd/Build/Products/Release-iphonesimulator/App.app"
wait $B || true
echo "version $(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$APP/Info.plist") ($(/usr/libexec/PlistBuddy -c 'Print :CFBundleVersion' "$APP/Info.plist"))"
sc 60 io "$UDID" screenshot "$OUT/warm.png" >/dev/null 2>&1 || true
rec() { # 名稱 秒數
  rm -f "$OUT/$1.log"
  xcrun simctl io "$UDID" recordVideo --codec=h264 --force "$OUT/$1.mp4" 2> "$OUT/$1.log" & local R=$!
  for _ in $(seq 60); do grep -q "Recording started" "$OUT/$1.log" && break; sleep 0.5; done
  sleep 1; echo "$1 launch $(python3 -c 'import time;print("%.3f"%time.time())')" | tee -a "$OUT/marks.txt"
  sc 60 launch "$UDID" $BUNDLE | tail -1
  sleep "$2"; kill -INT $R; wait $R || true
  sc 30 terminate "$UDID" $BUNDLE || true; sleep 2
}
readlog() { python3 - "$(sc 60 get_app_container "$UDID" $BUNDLE data)" "$1" <<'P'
import glob,json,os,re,shutil,sqlite3,sys,tempfile
out=set()
for db in glob.glob(sys.argv[1]+'/Library/**/IndexedDB.sqlite3',recursive=True):
    t=tempfile.mkdtemp()
    for f in glob.glob(db+'*'): shutil.copy(f,t)
    for (v,) in sqlite3.connect(os.path.join(t,'IndexedDB.sqlite3')).execute('select value from Records'):
        for x in (bytes(v).decode('latin-1'),bytes(v).decode('utf-16-le','ignore'),bytes(v)[1:].decode('utf-16-le','ignore')):
            m=re.search(r'PROBE<(.*?)>END',x,re.S)
            if m: out.add(m.group(1))
print('===',sys.argv[2])
for x in sorted(out):
    print('--- page load'); print('\n'.join(json.loads(x)))
P
}
sc 60 ui "$UDID" appearance light || true
sc 60 uninstall "$UDID" $BUNDLE || true
sc 180 install "$UDID" "$APP"
rec update 26; readlog "light: first open after update, then agree"
rec cold1 9; rec cold2 9
sc 60 uninstall "$UDID" $BUNDLE; sc 60 ui "$UDID" appearance dark || true; sc 180 install "$UDID" "$APP"
rec dark-update 22; rec dark-cold 9; readlog "dark: first open + cold"

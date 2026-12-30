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
buildapp() { # 資料夾 名稱 同意延遲毫秒
  pushd "$1" >/dev/null
  node scripts/enable-ios-development-profile.mjs ios/App/App/public/src/auth-config.js
  sed -e "s/__DELAY__/$3/" -e "s/__V__/$2/" "$H/probe.js" > ios/App/App/public/src/openflow-probe.js
python3 - ios/App/App/public/index.html <<'P'
import sys,re
p=sys.argv[1]; s=open(p,encoding='utf-8').read(); k='<script src="src/secure-store.js'
assert s.count(k)==1
open(p,'w',encoding='utf-8').write(s.replace(k,'<script src="src/openflow-probe.js"></script>'+k))
P
  xcodebuild -project ios/App/App.xcodeproj -scheme App -configuration Release -sdk iphonesimulator -destination "id=$UDID" -derivedDataPath "$RUNNER_TEMP/dd-$2" CODE_SIGN_IDENTITY=- CODE_SIGNING_REQUIRED=NO CODE_SIGNING_ALLOWED=YES CODE_SIGN_STYLE=Manual build > "$OUT/build-$2.log" 2>&1 || { grep -E "error:" "$OUT/build-$2.log" | tail; tail -5 "$OUT/build-$2.log"; exit 1; }
  popd >/dev/null
  A="$RUNNER_TEMP/dd-$2/Build/Products/Release-iphonesimulator/App.app"
  echo "$2 version $(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$A/Info.plist") ($(/usr/libexec/PlistBuddy -c 'Print :CFBundleVersion' "$A/Info.plist"))"
}
buildapp "$3" old 15000; OLD="$A"
buildapp "$4" new 1500; NEW="$A"
wait $B || true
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
old() { sc 60 launch "$UDID" $BUNDLE | tail -1; sleep "$1"; sc 60 io "$UDID" screenshot "$OUT/$2.png" >/dev/null 2>&1 || true; sc 30 terminate "$UDID" $BUNDLE || true; sleep 2; }
sc 60 ui "$UDID" appearance light || true
# A：舊版開過、沒按同意，就更新到新版（12/23 出問題的那種手機）
sc 60 uninstall "$UDID" $BUNDLE || true
sc 180 install "$UDID" "$OLD"; old 9 a-old
sc 180 install "$UDID" "$NEW"; rec a-update 26; rec a-cold 9; readlog "A: old not agreed -> update"
# B：舊版已經按過同意，更新到新版（大多數人的手機）
sc 60 uninstall "$UDID" $BUNDLE; sc 180 install "$UDID" "$OLD"; old 60 b-old
sc 180 install "$UDID" "$NEW"; rec b-update 16; rec b-cold 9; readlog "B: old agreed -> update"

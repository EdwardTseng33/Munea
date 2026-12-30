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
  sed -e "s/__DELAY__/$3/" -e "s/__V__/$2/" "$H/ghost-probe.js" > ios/App/App/public/src/openflow-probe.js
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
buildapp "$3" old 0; OLD="$A"
buildapp "$4" base 0; BASE="$A"
buildapp "$5" fix 0; FIX="$A"
wait $B || true
sc 60 io "$UDID" screenshot "$OUT/warm.png" >/dev/null 2>&1 || true
rec() { # 名稱 秒數
  rm -f "$OUT/$1.log"
  xcrun simctl io "$UDID" recordVideo --codec=h264 --force "$OUT/$1.mp4" 2> "$OUT/$1.log" & local R=$!
  for _ in $(seq 60); do grep -q "Recording started" "$OUT/$1.log" && break; sleep 0.5; done
  sleep 1; echo "$1 launch $(python3 -c 'import time;print("%.3f"%time.time())')" | tee -a "$OUT/marks.txt"
  sc 60 launch "$UDID" $BUNDLE -AppleLanguages "(zh-Hant)" -AppleLocale zh_TW | tail -1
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
fresh() { sc 60 uninstall "$UDID" $BUNDLE || true; }
fresh; sc 180 install "$UDID" "$OLD"; rec 1-old-clean 40; rec 2-old-cold 26; readlog "1.0.76 clean, cold"
sc 180 install "$UDID" "$BASE"; rec 3-base-update 26; rec 4-base-cold 26; readlog "1.0.76 -> 1.0.80 update, cold"
sc 180 install "$UDID" "$FIX"; rec 5-fix-update 26; rec 6-fix-cold 26; readlog "1.0.80 -> 1.0.81 draft update, cold"
fresh; sc 180 install "$UDID" "$BASE"; rec 7-base-clean 40; readlog "1.0.80 clean"
fresh; sc 180 install "$UDID" "$FIX"; rec 8-fix-clean 40; readlog "1.0.81 draft clean"

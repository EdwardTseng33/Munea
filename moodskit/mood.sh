#!/usr/bin/env bash
# 只給驗證用：1.0.80 首頁心情小臉的小劇場，在 iPhone 模擬器上到底有沒有演。不進正式 App。
set -euo pipefail
H="$1"; OUT="$2"; mkdir -p "$OUT/f"; BUNDLE=net.munea.app; ROOT="$GITHUB_WORKSPACE"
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
echo "device: $DEVICE" | tee "$OUT/device.txt"
( xcrun simctl boot "$UDID" || true; sc 420 bootstatus "$UDID" -b ) > "$OUT/boot.txt" 2>&1 & B=$!
pushd "$ROOT/base" >/dev/null
node scripts/enable-ios-development-profile.mjs ios/App/App/public/src/auth-config.js >/dev/null
python3 "$H/hook.py"
xcodebuild -project ios/App/App.xcodeproj -scheme App -configuration Release -sdk iphonesimulator -destination "id=$UDID" -derivedDataPath "$RUNNER_TEMP/dd" CODE_SIGN_IDENTITY=- CODE_SIGNING_REQUIRED=NO CODE_SIGNING_ALLOWED=YES CODE_SIGN_STYLE=Manual build > "$OUT/build.log" 2>&1 || { grep -E "error:" "$OUT/build.log" | sort -u | tail -20; exit 1; }
popd >/dev/null
APP="$RUNNER_TEMP/dd/Build/Products/Release-iphonesimulator/App.app"
echo "app version $(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$APP/Info.plist") ($(/usr/libexec/PlistBuddy -c 'Print :CFBundleVersion' "$APP/Info.plist"))" | tee -a "$OUT/device.txt"
wait $B || true
js() { # 名稱 js → 印第一行結果
  local D; D="$(sc 60 get_app_container "$UDID" $BUNDLE data)/Documents"; mkdir -p "$D"; rm -f "$D/out.txt"
  printf '%s' "$2" > "$D/cmd.tmp"; mv "$D/cmd.tmp" "$D/cmd.js"
  for _ in $(seq 60); do [ -f "$D/out.txt" ] && break; sleep 0.5; done
  echo "## $1: $(head -1 "$D/out.txt" 2>/dev/null || echo '(no answer)')" | tee -a "$OUT/log.txt"
}
STATE='(function(){var row=document.getElementById("moodFaces"),r=row&&row.getBoundingClientRect();return JSON.stringify({reduceMotion:matchMedia("(prefers-reduced-motion: reduce)").matches,homeActive:!!(document.getElementById("home")||{classList:{contains:function(){}}}).classList.contains("active"),faces:document.querySelectorAll("#moodFaces .moodface").length,selected:document.querySelectorAll("#moodFaces .moodface.on").length,rect:r?[r.left,r.top,r.width,r.height].map(Math.round):null,iw:innerWidth,ih:innerHeight,dpr:devicePixelRatio,hidden:document.hidden,modal:[].slice.call(document.querySelectorAll(".modal-scrim.show,.sheet.show,[role=dialog]:not([hidden])")).map(function(e){return e.id||e.className}).slice(0,4)})})()'
PROBE='(function(){if(window.__ml)return "already";var L=window.__ml=[],last="";setInterval(function(){var n=document.getAnimations().filter(function(a){var t=a.effect&&a.effect.target;return t&&t.closest&&t.closest("#moodFaces")&&a.playState==="running"}).length;var s=n>0?"PLAY":"idle";if(s!==last){L.push((Date.now()/1000).toFixed(2)+" "+s+" n="+n);last=s}},50);return "probe on at "+(Date.now()/1000).toFixed(2)})()'
READ='(window.__ml||["no probe"]).join(" | ")'
PRESS='(function(){var f=document.querySelectorAll("#moodFaces .moodface")[0];f.dispatchEvent(new PointerEvent("pointerdown",{bubbles:true,pointerType:"touch"}));return "pressed 開心 at "+(Date.now()/1000).toFixed(2)})()'
shots() { # 前綴 秒數
  local end=$(( $(date +%s) + $2 ))
  while [ "$(date +%s)" -lt "$end" ]; do
    local t; t=$(python3 -c 'import time;print("%.2f"%time.time())')
    sc 20 io "$UDID" screenshot "$OUT/f/$1-$t.png" >/dev/null 2>&1 || true
  done
}
launch() { sc 60 terminate "$UDID" $BUNDLE >/dev/null 2>&1 || true; sleep 1; sc 90 launch "$UDID" $BUNDLE | tail -1; echo "launch $1 at $(python3 -c 'import time;print("%.2f"%time.time())')" | tee -a "$OUT/log.txt"; }
sc 60 ui "$UDID" appearance light || true
sc 60 spawn "$UDID" defaults write com.apple.Accessibility ReduceMotionEnabled -bool false || true
sc 60 uninstall "$UDID" $BUNDLE >/dev/null 2>&1 || true; sc 180 install "$UDID" "$APP"
launch prep; sleep 9
js prep 'localStorage.setItem("munea.onboardingIntroSeen.v1","true");localStorage.setItem("munea.onboardingCompleted.v1","true");var a=document.getElementById("dataConsentAgree");var c=document.getElementById("dataConsentSheet");c&&c.classList.contains("show")&&a.click();"ok"'
launch normal; sleep 3
js agree 'var c=document.getElementById("dataConsentSheet");c&&c.classList.contains("show")&&document.getElementById("dataConsentAgree").click();"ok"'
js tab '(function(){var b=document.querySelector(".tab-btn[data-view=\"home\"]");b&&b.click();return "home"})()'
js probe "$PROBE"
js state "$STATE"
shots n 42
js state-after "$STATE"
js log "$READ"
js press "$PRESS"
shots p 3
js log-after-press "$READ"
# 減少動態效果打開
sc 60 spawn "$UDID" defaults write com.apple.Accessibility ReduceMotionEnabled -bool true || true
launch reduce; sleep 6
js state-reduce "$STATE"
RM=$(grep "state-reduce" "$OUT/log.txt" | grep -c '"reduceMotion":true' || true)
if [ "$RM" = "0" ]; then
  echo "reduce motion not seen by web view; rebooting simulator" | tee -a "$OUT/log.txt"
  sc 120 shutdown "$UDID" || true; xcrun simctl boot "$UDID" || true; sc 420 bootstatus "$UDID" -b >/dev/null 2>&1 || true
  launch reduce2; sleep 8
  js state-reduce2 "$STATE"
fi
js probe-reduce "$PROBE"
shots r 20
js log-reduce "$READ"
sc 60 spawn "$UDID" defaults write com.apple.Accessibility ReduceMotionEnabled -bool false || true

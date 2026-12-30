#!/usr/bin/env bash
set -euo pipefail
H="$1"; OUT="$2"; mkdir -p "$OUT"; BUNDLE=net.munea.app; ROOT="$GITHUB_WORKSPACE"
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
buildapp() { # 資料夾
  pushd "$ROOT/$1" >/dev/null
  node scripts/enable-ios-development-profile.mjs ios/App/App/public/src/auth-config.js >/dev/null
  python3 "$H/hook.py"
  xcodebuild -project ios/App/App.xcodeproj -scheme App -configuration Release -sdk iphonesimulator -destination "id=$UDID" -derivedDataPath "$RUNNER_TEMP/dd-$1" CODE_SIGN_IDENTITY=- CODE_SIGNING_REQUIRED=NO CODE_SIGNING_ALLOWED=YES CODE_SIGN_STYLE=Manual build > "$OUT/build-$1.log" 2>&1 || { grep -E "error:" "$OUT/build-$1.log" | sort -u | tail -20; exit 1; }
  popd >/dev/null; echo "built $1"
}
app() { echo "$RUNNER_TEMP/dd-$1/Build/Products/Release-iphonesimulator/App.app"; }
for v in $BUILDS; do buildapp "$v"; done
wait $B || true
js() { # 名稱 js：做一步、截一張、印頂端圖層
  local D; D="$(sc 60 get_app_container "$UDID" $BUNDLE data)/Documents"; mkdir -p "$D"; [ -f "$D/out.txt" ] && mv "$D/out.txt" "$D/old.txt"
  printf '%s' "$2" > "$D/cmd.tmp"; mv "$D/cmd.tmp" "$D/cmd.js"
  for _ in $(seq 60); do [ -f "$D/out.txt" ] && break; sleep 0.5; done
  sleep 1; sc 60 io "$UDID" screenshot "$OUT/$1.png" >/dev/null 2>&1 || echo "no shot $1"
  echo "## $1"; cat "$D/out.txt" 2>/dev/null || echo "  (no answer)"; echo
}
TAB='(function(v){document.querySelectorAll(".modal-scrim.show").forEach(function(){});var b=document.querySelector(".tab-btn[data-view="+JSON.stringify(v)+"]");b&&b.click();return v+" "+document.documentElement.scrollHeight+"/"+innerHeight+" safe="+getComputedStyle(document.querySelector(".screen.active")||document.body).paddingTop})'
SCROLL='(function(){var s=document.querySelector(".screen.active");s.scrollTop=150;return "scrollTop "+s.scrollTop+" of "+s.scrollHeight})()'
start() { # 版本 外觀 EDGE
  sc 60 terminate "$UDID" $BUNDLE >/dev/null 2>&1 || true
  sc 60 ui "$UDID" appearance "$2" || true
  sc 60 uninstall "$UDID" $BUNDLE >/dev/null 2>&1 || true; sc 180 install "$UDID" "$(app "$1")"
  SIMCTL_CHILD_EDGE="$3" sc 90 launch "$UDID" $BUNDLE -AppleLanguages "(zh-Hant)" -AppleLocale zh_TW | tail -1; sleep 9
  js "$1-$2-$3-00prep" 'localStorage.setItem("munea.onboardingIntroSeen.v1","true");localStorage.setItem("munea.onboardingCompleted.v1","true");var a=document.getElementById("dataConsentAgree");document.getElementById("dataConsentSheet").classList.contains("show")&&a.click();"ok"'
  sc 60 terminate "$UDID" $BUNDLE || true; sleep 2
  SIMCTL_CHILD_EDGE="$3" sc 90 launch "$UDID" $BUNDLE -AppleLanguages "(zh-Hant)" -AppleLocale zh_TW | tail -1; sleep 8
  js "$1-$2-$3-00agree" 'var c=document.getElementById("dataConsentSheet");c&&c.classList.contains("show")&&document.getElementById("dataConsentAgree").click();"ok"'
}
short() { start "$1" "$2" "$3"; js "$1-$2-$3-01home" "$TAB(\"home\")"; js "$1-$2-$3-02scroll" "$SCROLL"; }
full() {
  short "$1" "$2" "$3"; local n="$1-$2-$3"
  for t in status family settings; do js "$n-03$t" "$TAB(\"$t\")"; js "$n-04$t-scroll" "$SCROLL"; done
  js "$n-05chat" "$TAB(\"chat\")"
  js "$n-06home" "$TAB(\"home\")"
  js "$n-07focus" 'var i=document.createElement("input");i.id="zz";i.style.cssText="position:fixed;bottom:200px;left:20px;z-index:9999";document.body.appendChild(i);i.focus();"focus"'
  js "$n-08blur" 'document.getElementById("zz").blur();document.getElementById("zz").remove();"blur "+scrollY+" "+visualViewport.offsetTop'
  js "$n-09bounce" 'document.documentElement.style.minHeight="140vh";window.scrollTo(0,60);"y "+scrollY'
  js "$n-10back" 'document.documentElement.style.minHeight="";window.scrollTo(0,0);"y "+scrollY'
  sc 60 launch "$UDID" com.apple.Preferences >/dev/null 2>&1 || true; sleep 4
  sc 60 launch "$UDID" $BUNDLE >/dev/null 2>&1 || true; sleep 3
  js "$n-11return" '"returned"'
}
SHOW='(function(id){document.querySelectorAll(".modal-mask.show,.reader-page.show").forEach(function(e){e.classList.remove("show")});if(id)document.getElementById(id).classList.add("show");return id})'
tour() { # 每一頁的頂端
  local n="$1-$2-$3"
  sc 60 terminate "$UDID" $BUNDLE >/dev/null 2>&1 || true
  sc 60 ui "$UDID" appearance "$2" || true
  sc 60 uninstall "$UDID" $BUNDLE >/dev/null 2>&1 || true; sc 180 install "$UDID" "$(app "$1")"
  SIMCTL_CHILD_EDGE="$3" sc 90 launch "$UDID" $BUNDLE -AppleLanguages "(zh-Hant)" -AppleLocale zh_TW | tail -1; sleep 9
  js "$n-01first" '"first "+document.documentElement.lang'
  js "$n-02intro" 'document.getElementById("onboarding").hidden=false;"intro"'
  js "$n-03consent" "document.getElementById(\"onboarding\").hidden=true;$SHOW(\"dataConsentSheet\")"
  js "$n-04agree" 'document.getElementById("dataConsentAgree").click();"agree"'
  js "$n-05login" "$SHOW(\"authSheet\")"
  js "$n-06home" "$SHOW();$TAB(\"home\")"; js "$n-07home-scroll" "$SCROLL"
  for t in status family settings; do js "$n-08$t" "$TAB(\"$t\")"; js "$n-09$t-scroll" "$SCROLL"; done
  js "$n-10plan" "$SHOW(\"planModal\")"; js "$n-11report" "$SHOW(\"reportModal\")"; js "$n-12reader" "$SHOW(\"readerPage\")"; js "$n-13companion" "$SHOW(\"companionSheet\")"
  js "$n-14chat" "$SHOW();$TAB(\"chat\")"; js "$n-15call" 'document.getElementById("chat").dataset.phase="call";"call"'
  js "$n-16home" "document.getElementById(\"chat\").dataset.phase=\"idle\";$TAB(\"home\")"
  sc 60 launch "$UDID" com.apple.Preferences >/dev/null 2>&1 || true; sleep 4
  sc 60 launch "$UDID" $BUNDLE >/dev/null 2>&1 || true; sleep 3
  js "$n-17return" '"returned"'
}
eval "$PLAN"

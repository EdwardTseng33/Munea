#!/usr/bin/env bash
# 「開得起來」檢查（2026-12-20）。
#
# 1.0.75（Build 568）打包成功、上傳成功，卻在審查員的 iOS 27 手機上一打開就閃退——
# 當時的模擬器測試用的是舊工具＋iOS 26，抓不到「用新 SDK 打包才會發生」的問題。
# 這支用跟正式包同一版 Xcode、同一份已同步的網頁內容，做 Release 版裝進最新的 iPhone 模擬器：
#   打開 → 撐過一段時間 → 切到背景再回來 → 還是同一個行程、沒有當機紀錄，才算過。
# 模擬器的系統版本比 SDK 舊就直接判失敗：那樣測不出這種問題，不能假裝有測。
#
# 用法：先跑過 `npx cap sync ios`，再 bash scripts/ios-launch-check.sh
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"
BUNDLE="net.munea.app"
OUT="${OUT:-$ROOT/ios-launch-out}"
BUILD_ROOT="${MUNEA_LAUNCH_BUILD_ROOT:-${RUNNER_TEMP:-/private/tmp}/munea-launch-check}"
ALIVE_SECONDS="${ALIVE_SECONDS:-30}"
mkdir -p "$OUT" "$BUILD_ROOT"
REPORTS="$HOME/Library/Logs/DiagnosticReports"
STAMP="$BUILD_ROOT/started"
touch "$STAMP"

# 系統寫當機紀錄要幾秒：最多等 20 秒，寫好了就往下
fail() {
  echo "FAIL $*"
  for _ in $(seq 20); do [ -z "$(crash_files)" ] || break; sleep 1; done
  collect_crash
  exit 1
}
# 每個模擬器指令都有時間上限，卡住就切掉，不會拖死整個流程
sc() { perl -e 'alarm shift; exec @ARGV' "$1" xcrun simctl "${@:2}"; }
crash_files() { find "$REPORTS" -type f \( -name 'App-*.ips' -o -name 'App_*.crash' \) -newer "$STAMP" 2>/dev/null || true; }
collect_crash() {
  local file
  while IFS= read -r file; do
    [ -n "$file" ] || continue
    cp "$file" "$OUT/" || true
    echo "== crash report: $(basename "$file") =="
    python3 - "$file" <<'PY' || true
import json, sys
text = open(sys.argv[1], encoding='utf-8', errors='replace').read()
body = json.loads(text.split('\n', 1)[1])
print('exception  ', body.get('exception'))
print('termination', body.get('termination'))
print('asi        ', json.dumps(body.get('asi'), ensure_ascii=False))
for thread in body.get('threads', []):
    if not thread.get('triggered'):
        continue
    for frame in thread.get('frames', [])[:18]:
        image = body['usedImages'][frame['imageIndex']].get('name') if 'imageIndex' in frame else '?'
        print('  ', image, frame.get('symbol', hex(frame.get('imageOffset', 0))))
PY
  done < <(crash_files)
}

test -f ios/App/App/public/index.html || { echo "FAIL run 'npx cap sync ios' first (ios/App/App/public is missing)."; exit 1; }

SDK="$(xcrun --sdk iphonesimulator --show-sdk-version)"
echo "Xcode: $(xcodebuild -version | tr '\n' ' ') / simulator SDK $SDK"

# 先比系統大版本，同一大版本裡優先挑 Pro Max（App Review 常用的那種）；摺疊機有兩個螢幕，截圖指令不支援
echo "== pick an iPhone simulator on the newest iOS =="
PICK="$(xcrun simctl list devices available -j | python3 -c '
import json, sys
best = None
for runtime, devices in json.load(sys.stdin)["devices"].items():
    if ".iOS-" not in runtime:
        continue
    version = tuple(int(x) for x in runtime.split(".iOS-")[-1].split("-") if x.isdigit())
    for device in devices:
        name = device.get("name", "")
        if not name.startswith("iPhone"):
            continue
        score = (version[0], name.endswith("Pro Max"), "Duo" not in name, version, name)
        if best is None or score > best[0]:
            best = (score, device["udid"], ".".join(map(str, version)), name)
print("|".join(best[1:]) if best else "")
')"
[ -n "$PICK" ] || { xcrun simctl list devices available; echo "FAIL no iPhone simulator on this machine."; exit 1; }
IFS='|' read -r UDID RUNTIME DEVICE <<< "$PICK"
echo "picked: $DEVICE / iOS $RUNTIME"
if [ "${RUNTIME%%.*}" -lt "${SDK%%.*}" ]; then
  echo "FAIL simulator iOS $RUNTIME is older than the SDK $SDK: this check would miss launch rules that only apply to the new SDK."
  exit 1
fi

# 開機要一兩分鐘，跟編譯一起跑
( xcrun simctl boot "$UDID" || true; sc 420 bootstatus "$UDID" -b ) > "$OUT/boot.txt" 2>&1 &
BOOT_PID=$!

echo "== build Release for the simulator =="
if ! xcodebuild \
  -project ios/App/App.xcodeproj \
  -scheme App \
  -configuration Release \
  -sdk iphonesimulator \
  -destination "id=$UDID" \
  -derivedDataPath "$BUILD_ROOT/dd" \
  -clonedSourcePackagesDirPath "${MUNEA_SOURCE_PACKAGES:-$BUILD_ROOT/spm}" \
  CODE_SIGN_IDENTITY=- CODE_SIGNING_REQUIRED=NO CODE_SIGNING_ALLOWED=YES CODE_SIGN_STYLE=Manual \
  build > "$OUT/build.log" 2>&1; then
  grep -E "error:|BUILD FAILED" "$OUT/build.log" | tail -30 || true
  tail -20 "$OUT/build.log"
  echo "FAIL simulator build failed."
  exit 1
fi
APP="$BUILD_ROOT/dd/Build/Products/Release-iphonesimulator/App.app"
test -d "$APP"
echo "built: $(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$APP/Info.plist") ($(/usr/libexec/PlistBuddy -c 'Print :CFBundleVersion' "$APP/Info.plist"))"
wait "$BOOT_PID" || { cat "$OUT/boot.txt"; echo "FAIL simulator did not finish booting."; exit 1; }

app_pid() { sc 60 spawn "$UDID" launchctl list 2>/dev/null | awk -v b="UIKitApplication:$BUNDLE" 'index($3, b) { print $1; exit }'; }
launch() { sc 120 launch "$UDID" "$BUNDLE" 2>&1 | tail -1; }
# 在 N 秒內每秒看一次：行程不見或換了一個、或冒出當機紀錄，就是閃退
stays_alive() { # <秒數> <預期的行程號> <哪一步>
  local end=$((SECONDS + $1)) now
  while [ "$SECONDS" -lt "$end" ]; do
    now="$(app_pid || true)"
    [ "$now" = "$2" ] || fail "$3: the App is gone (expected process $2, now '${now:-none}')."
    [ -z "$(crash_files)" ] || fail "$3: a crash report appeared."
    sleep 1
  done
  echo "PASS $3: process $2 still alive."
}

echo "== install and open =="
sc 180 install "$UDID" "$APP"
OPENED="$(launch || true)"
echo "$OPENED"
PID="${OPENED##*: }"
[[ "$PID" =~ ^[0-9]+$ ]] || fail "open: the App did not start."
stays_alive "$ALIVE_SECONDS" "$PID" "open"
sc 60 io "$UDID" screenshot "$OUT/1-open.png" 2>&1 | tail -1 || echo "screenshot failed"

echo "== to the background and back =="
sc 120 launch "$UDID" com.apple.Preferences >/dev/null
stays_alive 5 "$PID" "background"
launch >/dev/null
stays_alive 10 "$PID" "back to foreground"
sc 60 io "$UDID" screenshot "$OUT/2-back.png" 2>&1 | tail -1 || echo "screenshot failed"

echo "== opened by a link while running =="
sc 60 openurl "$UDID" "munea://launch-check" || echo "openurl not delivered"
stays_alive 5 "$PID" "open link"
sc 60 io "$UDID" screenshot "$OUT/3-link.png" 2>&1 | tail -1 || echo "screenshot failed"

# 網頁真的跑起來過的旁證：加密儲存的檔案是網頁寫出來的（只列數量，不讀內容）
DATA="$(sc 60 get_app_container "$UDID" "$BUNDLE" data 2>/dev/null || true)"
echo "vault files written by the page: $(find "$DATA/Library/Application Support/MuneaVault" -name '*.bin' 2>/dev/null | wc -l | tr -d ' ')"
xcrun simctl shutdown "$UDID" >/dev/null 2>&1 || true
echo "PASS the App opens and survives background on $DEVICE / iOS $RUNTIME (SDK $SDK)."

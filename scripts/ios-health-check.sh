#!/usr/bin/env bash
# Apple 健康「真的讀得到嗎」實驗（2026-12-24）。
#
# 在雲端 Mac 的 iPhone 模擬器裡：假手錶把固定數字寫進「健康」→ 沐寧走開場、同意、設定、連接、
# 系統授權畫面 → 狀態頁要出現一樣的數字；再同步一次，切回沐寧要跟著變。
# 由來：上架後正式主機沒有收過任何一筆成功的健康上傳，iPhone 這條一直只有規則測試。
#
# 用法：先跑過 `npx cap sync ios`，機器上要有 xcodegen，再 bash scripts/ios-health-check.sh
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"
OUT="${OUT:-$ROOT/ios-health-out}"
WORK="${RUNNER_TEMP:-/private/tmp}/munea-health-check"
mkdir -p "$OUT" "$WORK"
test -f ios/App/App/public/index.html || { echo "FAIL run 'npx cap sync ios' first."; exit 1; }
command -v xcodegen >/dev/null || { echo "FAIL xcodegen is missing."; exit 1; }

PICK="$(xcrun simctl list devices available -j | python3 -c '
import json, sys
best = None
for runtime, devices in json.load(sys.stdin)["devices"].items():
    if ".iOS-" not in runtime:
        continue
    version = tuple(int(x) for x in runtime.split(".iOS-")[-1].split("-") if x.isdigit())
    for device in devices:
        name = device.get("name", "")
        if not name.startswith("iPhone") or "Duo" in name:
            continue
        score = (version, name.endswith("Pro"), name)
        if best is None or score > best[0]:
            best = (score, device["udid"], ".".join(map(str, version)), name)
print("|".join(best[1:]) if best else "")
')"
[ -n "$PICK" ] || { echo "FAIL no iPhone simulator on this machine."; exit 1; }
IFS='|' read -r UDID RUNTIME DEVICE <<< "$PICK"
echo "picked: $DEVICE / iOS $RUNTIME / $(xcodebuild -version | tr '\n' ' ')"
( xcrun simctl boot "$UDID" || true; xcrun simctl bootstatus "$UDID" -b ) > "$OUT/boot.txt" 2>&1 &
BOOT_PID=$!

SIGN=(CODE_SIGN_IDENTITY=- CODE_SIGNING_REQUIRED=NO CODE_SIGNING_ALLOWED=YES CODE_SIGN_STYLE=Manual)
build() { # <紀錄檔> <xcodebuild 參數…>
  local log="$1"; shift
  xcodebuild "$@" -destination "id=$UDID" > "$OUT/$log" 2>&1 && return 0
  grep -E "error:|FAILED" "$OUT/$log" | tail -30 || tail -30 "$OUT/$log"
  echo "FAIL $log"
  return 1
}

echo "== build Munea and the checker =="
( cd tools/ios-health-check && xcodegen generate --quiet )
CHECKER=tools/ios-health-check/HealthCheck.xcodeproj
build munea-build.log -project ios/App/App.xcodeproj -scheme App -configuration Release -sdk iphonesimulator \
  -derivedDataPath "$WORK/munea" "${SIGN[@]}" build
build checker-build.log -project "$CHECKER" -scheme HealthCheck -sdk iphonesimulator \
  -derivedDataPath "$WORK/checker" build-for-testing
wait "$BOOT_PID" || { cat "$OUT/boot.txt"; echo "FAIL simulator did not finish booting."; exit 1; }

walk() { # <第幾次>：裝沐寧、走一遍
  # 不先開「健康」App：它會跳通知詢問，蓋住授權畫面。健康服務還沒醒時，假手錶自己會重要授權。
  local n="$1" status=0
  xcrun simctl install "$UDID" "$WORK/munea/Build/Products/Release-iphonesimulator/App.app"
  xcodebuild -project "$CHECKER" -scheme HealthCheck -sdk iphonesimulator \
    -derivedDataPath "$WORK/checker" -destination "id=$UDID" -resultBundlePath "$OUT/result-$n.xcresult" \
    test-without-building > "$OUT/test-$n.log" 2>&1 || status=$?
  xcrun xcresulttool export attachments --path "$OUT/result-$n.xcresult" --output-path "$OUT/shots-$n" >/dev/null 2>&1 || echo "screenshots were not exported"
  if [ "$status" != 0 ]; then # 沒過才留系統紀錄：分得出是模擬器卡住還是沐寧自己出錯
    perl -e 'alarm shift; exec @ARGV' 120 xcrun simctl spawn "$UDID" log show --last 6m --style compact \
      --predicate '(process == "App" OR process CONTAINS "WebContent" OR process == "healthd" OR process == "ReportCrash") AND (messageType == error OR messageType == fault OR process == "App")' \
      2>/dev/null | tail -n 4000 > "$OUT/device-$n.log" || true
  fi
  grep -E "HEALTH-CHECK|error:|Test Case .*(passed|failed)|TEST (SUCCEEDED|EXECUTE SUCCEEDED|EXECUTE FAILED|FAILED)" "$OUT/test-$n.log" | cut -c1-600 | tail -120 || true
  return "$status"
}

echo "== run 1 =="
if ! walk 1; then
  # 編譯要十幾分鐘，走一遍只要幾分鐘：沒過就清空模擬器再走一次，分得出是模擬器卡住還是真的壞了
  echo "WARN run 1 failed (see test-1.log and shots-1), trying once more on a clean simulator."
  xcrun simctl shutdown "$UDID" || true
  xcrun simctl erase "$UDID"
  xcrun simctl boot "$UDID" || true
  xcrun simctl bootstatus "$UDID" -b > "$OUT/boot-2.txt" 2>&1
  sleep 60 # 剛清空的模擬器開完機還在整理，太早走每一步都慢到逾時
  echo "== run 2 =="
  walk 2 || { echo "FAIL Apple Health check failed twice (see test-*.log and shots-*)."; exit 1; }
fi
echo "PASS Munea reads the same numbers that were written into Apple Health."

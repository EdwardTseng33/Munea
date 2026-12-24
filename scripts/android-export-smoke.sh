#!/usr/bin/env bash
# CI 專用（2026-12-22 送測前走流程抓到「下載一份」在安卓沒有檔案）：在模擬器上實際按一次存檔與分享。
# 不會打包進 APK。debug 包才跑得動（要 WebView 遠端偵錯）。
#
#   1. 叫出系統的「存到哪裡」畫面、按儲存，把手機裡那個檔讀回來，內容要一字不差。
#   2. 再叫一次、按返回：App 要收到「沒存」，不可以當成存好了。
#   3. 分享文字：要跳出系統分享面板。
#   4. App 自己的資料夾裡不可以留下匯出內容（資安檢測 4.1.2.3.5）。
# 任何一項不對就讓這一步變紅。
set -uo pipefail

PKG="net.munea.app"
PORT="${PORT:-9334}"
OUT="${OUT:-android-export}"
NAME="munea-export-smoke-$$.json"
MARK="MUNEAEXPORTMARKER20261222"
BODY="{\"mark\":\"$MARK\",\"name\":\"沐寧匯出測試\"}"
mkdir -p "$OUT"
SUMMARY="$OUT/summary.txt"
: > "$SUMMARY"
FAILED=0
say() { echo "$*" | tee -a "$SUMMARY"; }
check() { if [ "$1" = "0" ]; then say "通過：$2"; else say "沒過：$2"; FAILED=1; fi; }
js() { node scripts/android-webview-eval.mjs --port "$PORT" --timeout 30 --expr "$1" 2>>"$OUT/js-errors.txt"; }
shot() { adb exec-out screencap -p > "$OUT/$1.png"; }

adb shell am force-stop "$PKG" >/dev/null 2>&1
adb shell monkey -p "$PKG" -c android.intent.category.LAUNCHER 1 >/dev/null 2>&1
READY=1
for _ in $(seq 1 45); do
  PID="$(adb shell pidof "$PKG" 2>/dev/null | tr -d '\r' | awk '{print $1}')"
  if [ -n "$PID" ] && adb shell cat /proc/net/unix 2>/dev/null | grep -q "webview_devtools_remote_$PID"; then
    adb forward "tcp:$PORT" "localabstract:webview_devtools_remote_$PID" >/dev/null
    if js "!!(window.Capacitor && Capacitor.Plugins && Capacitor.Plugins.MuneaSaveFile) && document.readyState === 'complete'" | grep -q true; then READY=0; break; fi
  fi
  sleep 2
done
check "$READY" "App 開得起來，存檔外掛在"
[ "$READY" = "0" ] || exit 1

ask_to_save() {
  js "(window.__saveResult = 'pending', Capacitor.Plugins.MuneaSaveFile.save({ filename: '$NAME', mimeType: 'application/json', text: '$BODY' }).then(r => { window.__saveResult = JSON.stringify(r); }, e => { window.__saveResult = 'error ' + (e && e.code); }), 'asked')" >/dev/null
  sleep 4
}
save_result() {
  local value="" i
  for i in $(seq 1 15); do
    value="$(js "window.__saveResult")"
    case "$value" in *pending*|"") sleep 1 ;; *) break ;; esac
  done
  echo "$value"
}

ask_to_save
shot 1-choose-location
python3 scripts/android-ui-tap-by-text.py --text SAVE,Save,儲存 --dump-path "$OUT/1-choose-location.xml" --timeout 30 | tee -a "$SUMMARY"
sleep 3
RESULT="$(save_result)"
say "按儲存後 App 收到：$RESULT"
echo "$RESULT" | grep -q 'saved.*true'; check $? "按儲存後 App 收到「存好了」"
adb exec-out cat "/sdcard/Download/$NAME" > "$OUT/saved.json" 2>/dev/null
[ "$(cat "$OUT/saved.json")" = "$BODY" ]; check $? "手機「下載」資料夾裡真的有檔，內容一字不差"

ask_to_save
adb shell input keyevent KEYCODE_BACK; sleep 2
if adb shell dumpsys activity activities | grep -m1 -E 'topResumedActivity|mResumedActivity' | grep -q documentsui; then adb shell input keyevent KEYCODE_BACK; sleep 2; fi
RESULT="$(save_result)"
say "按返回後 App 收到：$RESULT"
echo "$RESULT" | grep -q 'saved.*false'; check $? "按返回時 App 知道沒存"

js "(Capacitor.Plugins.MuneaSaveFile.shareText({ text: '沐寧分享測試' }), 'asked')" >/dev/null
sleep 4
shot 2-share-sheet
adb shell dumpsys activity activities | grep -m1 -E 'topResumedActivity|mResumedActivity' | tee -a "$SUMMARY" | grep -qiE 'chooser|resolver'; check $? "分享文字會跳出系統分享面板"
adb shell input keyevent KEYCODE_BACK

LEFT="$(adb shell "run-as $PKG grep -rl $MARK . 2>/dev/null" | tr -d '\r')"
[ -z "$LEFT" ]; check $? "App 自己的資料夾沒有留下匯出內容 $LEFT"

adb shell rm -f "/sdcard/Download/$NAME"
adb forward --remove "tcp:$PORT" >/dev/null 2>&1
[ -n "${GITHUB_STEP_SUMMARY:-}" ] && { echo "### 安卓匯出與分享"; sed 's/^/- /' "$SUMMARY"; } >> "$GITHUB_STEP_SUMMARY"
exit $FAILED

# 安卓推播測試共用的動作（2026-12-23）。android-push-smoke.sh（從手機這端餵）與 android-push-real.sh（真的從 Google 送）都 source 這支。
# 結果一列一列寫進 $OUT/rows.md，跨好幾個步驟也接得起來。

PKG="net.munea.app"
PORT=9222
ROWS="$OUT/rows.md"
mkdir -p "$OUT"

record() { echo "| $1 | $2 | $3 |" >> "$ROWS"; echo "[record] $1 → $2"; }
pass() { record "$1" "✅ $2" "$3"; }
fail() { record "$1" "❌ $2" "$3"; }
shot() { adb exec-out screencap -p > "$OUT/$1.png" 2>/dev/null; }
tap_text() { python3 scripts/android-ui-tap-by-text.py --text "$1" --dump-path "$OUT/$2.xml" --timeout "${3:-20}"; }
app_pid() { adb shell pidof "$PKG" 2>/dev/null | tr -d '\r' | awk '{print $1}'; }
open_app() { adb shell am start -n "$PKG/.MainActivity" >/dev/null 2>&1; }
in_front() { adb shell dumpsys window | grep mCurrentFocus | grep -q "$PKG"; }

# 模擬器的 Google Play 服務自己重啟時，Android 會把正在用它字型的 App 一起收掉（連開在前面的也收），跟沐寧無關。
# 只認紀錄裡這一種寫法；閃退、別的原因被收掉、單純沒打開，都不算。
SYSTEM_KILL="ActivityManager.*Killing [0-9]+:${PKG//./\\.}/.*depends on provider com\.google\.android\.gms/.* in dying proc com\.google\.android\.gms"
step_with_retry() {   # $1 做這一步的函式、$2 事件編號。被上面那種事打斷才用新編號整步重做，最多一次。最後用的編號放在 STEP_ID
  local log_from row_from killed
  log_from="$(( $(wc -l < "$OUT/logcat.txt") + 1 ))"; row_from="$(( $(wc -l < "$ROWS") + 1 ))"
  STEP_ID="$2"; "$1" "$STEP_ID"
  tail -n "+$row_from" "$ROWS" | grep -q "❌" || return 0
  killed="$(tail -n "+$log_from" "$OUT/logcat.txt" | grep -E "$SYSTEM_KILL" | head -1)"
  [ -n "$killed" ] || return 0
  { echo "== $2 第一次 =="; tail -n "+$row_from" "$ROWS"; echo "$killed"; } >> "$OUT/retry-notes.txt"
  head -n "$(( row_from - 1 ))" "$ROWS" > "$ROWS.keep"; mv "$ROWS.keep" "$ROWS"
  STEP_ID="$2-again"
  record "重做一次（$2 → $STEP_ID）" "➖ 第一次做到一半，手機的 Google Play 服務重啟，把 App 一起收掉" "retry-notes.txt"
  "$1" "$STEP_ID"
}

connect() {   # App 每次重開 pid 都不同，偵錯線的名字跟著變
  local i pid
  for i in $(seq 1 40); do
    pid="$(app_pid)"
    if [ -n "$pid" ] && adb shell cat /proc/net/unix 2>/dev/null | grep -q "webview_devtools_remote_$pid"; then
      adb forward "tcp:$PORT" "localabstract:webview_devtools_remote_$pid" >/dev/null
      node scripts/android-webview-eval.mjs --port "$PORT" --timeout 10 --expr "!!window.MuneaNotify" 2>/dev/null | grep -q true && return 0
    fi
    sleep 2
  done
  return 1
}
js() {
  node scripts/android-webview-eval.mjs --port "$PORT" --timeout 30 --expr "$1" 2>>"$OUT/js-errors.txt" && return 0
  [ -n "$(app_pid)" ] || open_app   # 模擬器的 Google Play 服務在背景更新時，Android 會順手把 App 收掉
  connect && node scripts/android-webview-eval.mjs --port "$PORT" --timeout 30 --expr "$1" 2>>"$OUT/js-errors.txt"
}
close_app() {   # 等同滑掉／被系統回收；不是「強制停止」
  adb shell input keyevent KEYCODE_HOME; sleep 2
  local pid; pid="$(app_pid)"
  [ -z "$pid" ] || adb shell kill -9 "$pid"
  sleep 2
  [ -z "$(app_pid)" ]
}
wait_for() {   # 等這一則真的在通知列上，而且走對頻道
  local i
  for i in $(seq 1 20); do
    adb shell dumpsys notification --noredact 2>/dev/null > "$OUT/$1-dumpsys.txt"
    grep "NotificationRecord(" "$OUT/$1-dumpsys.txt" | grep "pkg=$PKG" | grep "tag=$1 " | grep -q "channel=munea-safety" && return 0
    sleep 1
  done
  return 1
}
open_from_shade() {   # $1 事件編號：拉下通知列、截圖、點那一則
  adb shell cmd statusbar expand-notifications >/dev/null 2>&1; sleep 3
  shot "$1-notification"
  tap_text "沐寧提醒" "$1-shade" 20 && sleep 6
}
active_view() { js "((document.querySelector('.tab-btn.active') || { dataset: {} }).dataset.view || null)"; }

start_logcat() {   # adb root 會重啟連線，要在開始錄紀錄、接偵錯線之前做
  adb root >/dev/null 2>&1; sleep 3; adb wait-for-device
  adb logcat -c >/dev/null 2>&1 || true
  nohup adb logcat -v time > "$OUT/logcat.txt" 2>&1 &
  LOGCAT_PID=$!
}
no_crash() {
  if grep -A3 "FATAL EXCEPTION" "$OUT/logcat.txt" | grep -q "$PKG"; then fail "全程沒有閃退" "有閃退" "logcat.txt"; else pass "全程沒有閃退" "沒有" "logcat.txt"; fi
}
summary() {   # $1 標題、$2 這一輪怎麼測的
  {
    echo "## $1"; echo; echo "$2"; echo
    echo "| 步驟 | 結果 | 證據 |"; echo "|---|---|---|"; cat "$ROWS"; echo
    if grep -q "❌" "$ROWS"; then echo "**至少一步沒照預期，不要當成通過。**"; else echo "**每一步都照預期。**"; fi
  } | tee "$OUT/summary.md" >> "${GITHUB_STEP_SUMMARY:-/dev/null}"
  ! grep -q "❌" "$ROWS"
}

turn_on_notifications() {   # 裝 App → 同意 → 說明卡 → 系統視窗「允許」→ App 自己登記
echo "== 裝 App、看完開場介紹、按同意 =="
adb install -r "$APK" >/dev/null && open_app
sleep 8
python3 scripts/android-ui-tap-by-text.py --dismiss-anr-only --dump-path "$OUT/00-pre.xml" || true
connect || fail "App 起來" "接不上" "logcat.txt"
for i in $(seq 1 8); do
  tap_text "開始使用,Get started" "00-intro" 4 && break
  tap_text "下一步,Next" "00-intro" 15 || true
  sleep 1
done
sleep 1
tap_text "同意，開始使用,Agree and start" "00-consent" 30 || true
sleep 2
if js "!!localStorage.getItem('munea.consent.data.v1')" | grep -q true; then pass "開場介紹、資料使用同意" "走完" "-"; else fail "開場介紹、資料使用同意" "沒有同意紀錄" "00-consent.xml"; fi

echo "== 1. 說明卡 → 系統視窗 =="
# Google 的套件一登記就會在 App 私有資料夾留下這兩種檔；開通知之前一個都不能有
EARLY="$(adb shell "ls /data/data/$PKG/files /data/data/$PKG/shared_prefs 2>/dev/null" | grep -E "PersistedInstallation|com.google.android.gms.appid" | tr -d '\r' | tr '\n' ' ')"
if adb shell dumpsys notification 2>/dev/null | grep -q "munea-safety" || [ -n "$EARLY" ]; then fail "開通知之前" "已經先登記了（不該這麼早）$EARLY" "-"; else pass "開通知之前" "還沒登記這支手機" "-"; fi
js "await MuneaNotify.askInContext('safetyContact'); return !!document.querySelector('#pushAskModal.show')" > "$OUT/01-card.json"
sleep 2
shot "01-ask-card"
js "document.getElementById('pushAskAccept').click(); return true" >/dev/null
sleep 3
shot "02-system-permission"
if grep -q true "$OUT/01-card.json" && tap_text "Allow,允許" "02-allow" 30; then pass "說明卡 → 系統視窗按「允許」" "成功" "01-ask-card.png、02-system-permission.png"; else fail "說明卡 → 系統視窗按「允許」" "沒走成" "01-ask-card.png、02-system-permission.png"; fi

echo "== 2. App 自己登記 =="
CHANNEL=""
for i in $(seq 1 15); do
  CHANNEL="$(adb shell dumpsys notification 2>/dev/null | tr -d '\r' | grep "NotificationChannel{mId='munea-safety'" | head -1)"
  [ -z "$CHANNEL" ] || break
  # 模擬器的 Google 服務剛好在這時更新，Android 會順手把 App 收掉（2026-12-23 第一輪就遇到）。
  # 真人會再打開 App；打開後 App 要自己把剛才答應的登記補完。
  if [ -z "$(app_pid)" ]; then echo "App 在系統視窗那時被收掉，重新打開" >> "$OUT/02-channel-notes.txt"; open_app; fi
  sleep 2
done
echo "$CHANNEL" > "$OUT/02-channel.txt"
if echo "$CHANNEL" | grep -q "mImportance=4"; then pass "App 登記手機、建好頻道" "會從螢幕上方跳出來的等級" "02-channel.txt"; else fail "App 登記手機、建好頻道" "沒看到，或等級不對" "02-channel.txt"; fi
# 代碼本身不印出來，只看有沒有拿到
for i in $(seq 1 6); do   # 剛開機的模擬器，Google 服務可能還在更新，要不到就等一下再要
  REGISTER="$(js "const r = await MuneaAndroidNotify.registerRemoteNotifications(); return { registered: r.registered, reason: r.reason || null, hasToken: !!r.token }")"
  echo "$REGISTER" >> "$OUT/02-register.json"
  if echo "$REGISTER" | grep -qE '"hasToken":true|not_configured'; then break; fi
  sleep 10
done
if echo "$REGISTER" | grep -q '"hasToken":true'; then
  pass "向 Google 要這支手機的代碼" "拿到了（不印出來）" "02-register.json"
elif echo "$REGISTER" | grep -q "not_configured"; then
  record "向 Google 要這支手機的代碼" "➖ 這顆安裝檔沒有 google-services.json：App 沒閃退、照實回報沒設定。**Google 伺服器那一段這輪沒驗到**" "02-register.json"
else
  fail "向 Google 要這支手機的代碼" "\`$REGISTER\`" "02-register.json"
fi
}

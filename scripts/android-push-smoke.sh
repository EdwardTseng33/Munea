#!/usr/bin/env bash
# 緊急聯絡人的通知到不到得了安卓手機（2026-12-23）。只在 android-emulator-runner 的 script 區塊跑。
#
#   1. App 的說明卡（askInContext('safetyContact')，跟被設為緊急聯絡人時跳的同一張）→「好，開通知」→ 系統視窗點「允許」
#   2. App 自己去登記這支手機、建好「緊急聯絡人通知」這個頻道
#   3. 結束 App → 送一則 → 通知跳出來、截圖 → 點開
#   4. App 開著時再送一則：照樣跳；點下去要到對的頁面
#   5. App 關著時點通知，也要到對的頁面
#
# 送的內容由主機的 engine/fcm_service.py 組出來，再照 Google 交件的格式從手機這端餵進去（adb root 才准）。
# 這證明「Google 交到手機之後」整段是通的；「我們的主機 → Google → 手機」那一段要有 google-services.json 才驗得到。
# 故意不用 set -e：哪一步壞了照實記在表上，後面能拍的照樣拍。
set -uo pipefail

APK="${1:-./apk-download/app-debug.apk}"
PKG="net.munea.app"
OUT="push-shots"
PORT=9222
OK=1
ROWS=()
mkdir -p "$OUT"

# adb root 會重啟連線，要在開始錄紀錄、接偵錯線之前做
adb root >/dev/null 2>&1; sleep 3; adb wait-for-device
adb logcat -c >/dev/null 2>&1 || true
adb logcat -v time > "$OUT/logcat.txt" 2>&1 &
LOGCAT_PID=$!
trap 'kill "$LOGCAT_PID" >/dev/null 2>&1 || true' EXIT

record() { ROWS+=("| $1 | $2 | $3 |"); echo "[record] $1 → $2"; }
pass() { record "$1" "✅ $2" "$3"; }
fail() { record "$1" "❌ $2" "$3"; OK=0; }
shot() { adb exec-out screencap -p > "$OUT/$1.png" 2>/dev/null; }
tap_text() { python3 scripts/android-ui-tap-by-text.py --text "$1" --dump-path "$OUT/$2.xml" --timeout "${3:-20}"; }
app_pid() { adb shell pidof "$PKG" 2>/dev/null | tr -d '\r' | awk '{print $1}'; }
open_app() { adb shell am start -n "$PKG/.MainActivity" >/dev/null 2>&1; }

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
feed() {   # $1 事件編號、$2 點開要去哪、$3 哪一種：guardian＝緊急聯絡人警訊、contact_set＝你被設為緊急聯絡人
  local command
  command="$(python3 - "$1" "$2" "$3" <<'PY'
import shlex, sys
sys.path.insert(0, "engine")
import fcm_service, notification_service
copy = notification_service.health_alert_copy(sys.argv[3], "王阿姨", "zh-TW")
message = fcm_service.build_message({
    "event_id": sys.argv[1], "event_type": "health_alert", "token": "ci", "deep_link": sys.argv[2],
    "title": copy["title"], "body": copy["body"], "sensitivity": "health_sensitive",
    "public_title": copy["publicTitle"], "public_body": copy["publicBody"],
})["message"]
shown, android = message["notification"], message["android"]["notification"]
extras = {
    "google.message_id": "ci:" + sys.argv[1], "from": "0", "google.delivered_priority": "high",
    "gcm.n.e": "1", "gcm.n.title": shown["title"], "gcm.n.body": shown["body"],
    "gcm.n.android_channel_id": android["channel_id"], "gcm.n.tag": android["tag"], "gcm.n.sound2": android["sound"],
    **message["data"],
}
command = ["am", "broadcast", "-a", "com.google.android.c2dm.intent.RECEIVE", "-f", "0x10000000",
           "-n", "net.munea.app/com.google.firebase.iid.FirebaseInstanceIdReceiver"]
for key, value in extras.items():
    command += ["--es", key, value]
print(shlex.join(command))
PY
)" || { fail "組出要送的通知（$1）" "主機程式跑不起來，看這一步的紀錄" "-"; return 1; }
  # 真的由 Google 送來時，系統會先給 App 一小段「可以在背景做事」的時間；從手機這端餵沒有，要自己補上，
  # 不然 Google 的套件會走備援路線，下一則就被它當成重複的吃掉（2026-12-23 第二輪）。
  adb shell cmd deviceidle tempwhitelist -d 30000 "$PKG" >> "$OUT/broadcast.txt" 2>&1
  adb shell "$command" | tee -a "$OUT/broadcast.txt"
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
if adb shell dumpsys notification 2>/dev/null | grep -q "munea-safety"; then fail "開通知之前" "已經先建了頻道（不該這麼早登記）" "-"; else pass "開通知之前" "還沒登記這支手機" "-"; fi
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
REGISTER="$(js "const r = await MuneaAndroidNotify.registerRemoteNotifications(); return { registered: r.registered, reason: r.reason || null, hasToken: !!r.token }")"
echo "$REGISTER" > "$OUT/02-register.json"
if echo "$REGISTER" | grep -q '"hasToken":true'; then
  pass "向 Google 要這支手機的代碼" "拿到了（不印出來）" "02-register.json"
elif echo "$REGISTER" | grep -q "not_configured"; then
  record "向 Google 要這支手機的代碼" "➖ 這顆安裝檔沒有 google-services.json：App 沒閃退、照實回報沒設定。**Google 伺服器那一段這輪沒驗到**" "02-register.json"
else
  fail "向 Google 要這支手機的代碼" "\`$REGISTER\`" "02-register.json"
fi

echo "== 3. App 關著 =="
if close_app; then pass "關掉 App" "手機裡查不到 App 在跑" "-"; else fail "關掉 App" "還在跑" "-"; fi
feed "ci-closed" "munea://notifications" guardian
if wait_for "ci-closed"; then
  open_from_shade "ci-closed"; TAPPED=$?
  if grep "NotificationRecord(" -A60 "$OUT/ci-closed-dumpsys.txt" | grep -q "王阿姨"; then fail "App 關著收到通知" "鎖定畫面看得到名字" "ci-closed-dumpsys.txt"; else pass "App 關著收到通知" "跳出來了，沒有露出是哪位家人" "ci-closed-notification.png"; fi
  shot "ci-closed-opened"
  if [ "$TAPPED" -eq 0 ] && adb shell dumpsys window | grep mCurrentFocus | grep -q "$PKG"; then pass "點通知" "App 打開了" "ci-closed-opened.png"; else fail "點通知" "App 沒打開" "ci-closed-opened.png"; fi
else
  shot "ci-closed-NOTFOUND"; fail "App 關著收到通知" "20 秒內沒看到" "ci-closed-dumpsys.txt"
fi

echo "== 4. App 開著 =="
connect || true
sleep 3
feed "ci-open" "munea://medications/ci" contact_set
wait_for "ci-open"; SHOWN=$?
sleep 1; shot "ci-open-banner"
if [ "$SHOWN" -eq 0 ] && open_from_shade "ci-open"; then
  VIEW="$(active_view)"; echo "$VIEW" > "$OUT/ci-open-view.json"   # 用藥那一頁規定不給截圖，拍出來是黑的，用程式問
  if echo "$VIEW" | grep -q status; then pass "App 開著收到通知、點開" "照樣跳，點下去到對的頁面" "ci-open-banner.png、ci-open-view.json"; else fail "App 開著收到通知、點開" "停在 $VIEW" "ci-open-view.json"; fi
else
  fail "App 開著收到通知、點開" "沒跳或點不到" "ci-open-banner.png"
fi

echo "== 5. App 關著，點通知要到對的頁面 =="
close_app
feed "ci-cold" "munea://medications/ci" contact_set
if wait_for "ci-cold" && open_from_shade "ci-cold" && connect; then
  sleep 3; VIEW="$(active_view)"; echo "$VIEW" > "$OUT/ci-cold-view.json"
  if echo "$VIEW" | grep -q status; then pass "App 關著點通知" "打開後到對的頁面" "ci-cold-view.json"; else fail "App 關著點通知" "停在 $VIEW" "ci-cold-view.json"; fi
else
  shot "ci-cold-opened"; fail "App 關著點通知" "沒跳或點不到" "ci-cold-opened.png"
fi

# 第 3 步點過的那一則，App 被收掉又打開之後不能再算一次（第二輪抓到：算了兩次）
OPENED="$(grep -c '"eventId":"ci-closed"' "$OUT/logcat.txt")"
if [ "$OPENED" -eq 1 ]; then pass "點過的通知只算一次" "App 被收掉再打開也沒有重來" "logcat.txt"; else fail "點過的通知只算一次" "算了 $OPENED 次" "logcat.txt"; fi

if grep -q "FATAL EXCEPTION" "$OUT/logcat.txt" && grep -A3 "FATAL EXCEPTION" "$OUT/logcat.txt" | grep -q "$PKG"; then fail "全程沒有閃退" "有閃退" "logcat.txt"; else pass "全程沒有閃退" "沒有" "logcat.txt"; fi

# 證據會公開放在 GitHub 上：手機代碼不留在紀錄裡（只有測試用的安裝檔會寫這種紀錄，正式版不會）
kill "$LOGCAT_PID" >/dev/null 2>&1; sleep 1
sed -i -E 's/("token":")[^"]+/\1（遮掉）/g' "$OUT/logcat.txt"

{
  echo "## 緊急聯絡人通知：安卓模擬器"
  echo
  echo "API 34、有 Google Play 服務的映像。通知內容由主機程式組出來，照 Google 交件的格式從手機這端餵進去。"
  echo
  echo "| 步驟 | 結果 | 證據 |"
  echo "|---|---|---|"
  printf '%s\n' "${ROWS[@]}"
  echo
  if [ "$OK" -eq 1 ]; then echo "**每一步都照預期。**"; else echo "**至少一步沒照預期，不要當成通過。**"; fi
} | tee "$OUT/summary.md" >> "${GITHUB_STEP_SUMMARY:-/dev/null}"
[ "$OK" -eq 1 ]

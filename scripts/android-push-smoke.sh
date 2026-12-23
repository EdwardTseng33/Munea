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
# 這證明「Google 交到手機之後」整段是通的，每次自動跑都驗。真的從 Google 送的那一種要有人從電腦按，見 android-push-real.sh。
# 故意不用 set -e：哪一步壞了照實記在表上，後面能拍的照樣拍。
set -uo pipefail

APK="${1:-./apk-download/app-debug.apk}"
OUT="push-shots"
source "$(dirname "$0")/android-push-lib.sh"
start_logcat
trap 'kill "$LOGCAT_PID" >/dev/null 2>&1 || true' EXIT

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

turn_on_notifications

step_closed() {
  if close_app; then pass "關掉 App" "手機裡查不到 App 在跑" "-"; else fail "關掉 App" "還在跑" "-"; fi
  feed "$1" "munea://notifications" guardian
  if wait_for "$1"; then
    open_from_shade "$1"; TAPPED=$?
    if grep "NotificationRecord(" -A60 "$OUT/$1-dumpsys.txt" | grep -q "王阿姨"; then fail "App 關著收到通知" "鎖定畫面看得到名字" "$1-dumpsys.txt"; else pass "App 關著收到通知" "跳出來了，沒有露出是哪位家人" "$1-notification.png"; fi
    in_front; FRONT=$?; shot "$1-opened"
    if [ "$TAPPED" -eq 0 ] && [ "$FRONT" -eq 0 ]; then pass "點通知" "App 打開了" "$1-opened.png"; else fail "點通知" "App 沒打開" "$1-opened.png"; fi
  else
    shot "$1-NOTFOUND"; fail "App 關著收到通知" "20 秒內沒看到" "$1-dumpsys.txt"
  fi
}

step_open() {
  in_front || open_app
  connect || true
  sleep 3
  feed "$1" "munea://medications/ci" contact_set
  wait_for "$1"; SHOWN=$?
  sleep 1; in_front; FRONT=$?; shot "$1-banner"
  # App 自己收到才會先記這一筆。只看「有跳」不夠：App 被收掉時系統也會代跳，那就不是「App 開著」（2026-12-23 第 537 輪）
  if [ "$FRONT" -ne 0 ] || ! grep -q "\"eventId\":\"$1\"" "$OUT/logcat.txt"; then
    fail "App 開著收到通知、點開" "那時 App 不在前面，或不是 App 自己收到的，不算" "$1-banner.png"
  elif [ "$SHOWN" -eq 0 ] && open_from_shade "$1"; then
    VIEW="$(active_view)"; echo "$VIEW" > "$OUT/$1-view.json"   # 用藥那一頁規定不給截圖，拍出來是黑的，用程式問
    if echo "$VIEW" | grep -q status; then pass "App 開著收到通知、點開" "照樣跳，點下去到對的頁面" "$1-banner.png、$1-view.json"; else fail "App 開著收到通知、點開" "停在 $VIEW" "$1-view.json"; fi
  else
    fail "App 開著收到通知、點開" "沒跳或點不到" "$1-banner.png"
  fi
}

step_cold() {
  close_app
  feed "$1" "munea://medications/ci" contact_set
  if wait_for "$1" && open_from_shade "$1" && connect; then
    sleep 3; VIEW="$(active_view)"; echo "$VIEW" > "$OUT/$1-view.json"
    if echo "$VIEW" | grep -q status; then pass "App 關著點通知" "打開後到對的頁面" "$1-view.json"; else fail "App 關著點通知" "停在 $VIEW" "$1-view.json"; fi
  else
    shot "$1-opened"; fail "App 關著點通知" "沒跳或點不到" "$1-opened.png"
  fi
}

echo "== 3. App 關著 =="
step_with_retry step_closed "ci-closed"; CLOSED_ID="$STEP_ID"
echo "== 4. App 開著 =="
step_with_retry step_open "ci-open"
echo "== 5. App 關著，點通知要到對的頁面 =="
step_with_retry step_cold "ci-cold"

# 第 3 步點過的那一則，App 被收掉又打開之後不能再算一次（第二輪抓到：算了兩次）。重做過就數新的那一則，舊的也不能超過一次
opened_times() { grep -c "\"eventId\":\"$1\"" "$OUT/logcat.txt"; }
OPENED="$(opened_times "$CLOSED_ID")"; FIRST="$(opened_times "ci-closed")"
if [ "$OPENED" -eq 1 ] && [ "$FIRST" -le 1 ]; then pass "點過的通知只算一次" "App 被收掉再打開也沒有重來" "logcat.txt"; else fail "點過的通知只算一次" "$CLOSED_ID 算了 $OPENED 次、ci-closed 算了 $FIRST 次" "logcat.txt"; fi

no_crash
kill "$LOGCAT_PID" >/dev/null 2>&1; sleep 1
summary "緊急聯絡人通知：安卓模擬器" "API 34、有 Google Play 服務的映像。通知內容由主機程式組出來，照 Google 交件的格式從手機這端餵進去（不是 Google 送來的）。"

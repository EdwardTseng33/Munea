#!/usr/bin/env bash
# 真的從 Google 送到安卓模擬器（2026-12-23）。跟 android-push-smoke.sh 的差別：通知不是從手機這端餵的。
#
# 自動測試的雲端身分沒有送推播的權限（刻意不給），所以由電腦這邊送：scripts/android-push-real-send.py 會
# 產生一次性的鑰匙、叫起這一關、收下加密過的手機代碼、照著步驟名字在對的時間送兩則。
# 每一段是流程裡單獨的一步，電腦那邊看得到現在走到哪；模擬器一直開著。
#   prepare  裝 App、開通知、向 Google 要代碼，用電腦給的公鑰加密，關掉 App
#   closed   App 關著，等 real-closed-<流程編號>；截圖後點開
#   open     App 開著，等 real-open-<流程編號>
#   login    順便確認 Google 登入照舊走瀏覽器（設定檔帶了一組登入代號，不能影響它）
#   finish   整理結果
set -uo pipefail

OUT="push-real-shots"
APK="./apk-download/app-debug.apk"
source "$(dirname "$0")/android-push-lib.sh"
RUN="${GITHUB_RUN_ID:-local}"
WAIT_ROUNDS=200   # 每一則最多等 200 輪，約 6 到 8 分鐘

wait_google() {
  local i
  for i in $(seq 1 "$WAIT_ROUNDS"); do
    adb shell dumpsys notification --noredact 2>/dev/null > "$OUT/$1-dumpsys.txt"
    grep "NotificationRecord(" "$OUT/$1-dumpsys.txt" | grep "pkg=$PKG" | grep "tag=$1 " | grep -q "channel=munea-safety" && return 0
    if [ "${2:-}" = "keep-open" ] && [ -z "$(app_pid)" ]; then echo "App 被系統收掉，重新打開" >> "$OUT/notes.txt"; open_app; fi
    sleep 1
  done
  return 1
}
in_front() { adb shell dumpsys window | grep mCurrentFocus | grep -q "$PKG"; }

case "$1" in
  prepare)
    start_logcat
    turn_on_notifications
    TOKEN="$(js "return (await MuneaAndroidNotify.registerRemoteNotifications()).token || ''" | tr -d '"\r\n')"
    [ -n "$TOKEN" ] && [ "$TOKEN" != "null" ] || { echo "沒拿到手機代碼"; exit 1; }
    echo "::add-mask::$TOKEN"
    mkdir -p push-real-handover
    printf '%s' "$PUSH_PUBLIC_KEY" | base64 -d > "$RUNNER_TEMP/push-public.der"
    printf '%s' "$TOKEN" | openssl pkeyutl -encrypt -pubin -keyform DER -inkey "$RUNNER_TEMP/push-public.der" \
      -pkeyopt rsa_padding_mode:oaep -pkeyopt rsa_oaep_md:sha256 -out push-real-handover/token.enc || exit 1
    if close_app; then pass "關掉 App" "手機裡查不到 App 在跑" "-"; else fail "關掉 App" "還在跑" "-"; exit 1; fi
    ;;
  closed)
    ID="real-closed-$RUN"
    if ! close_app; then fail "App 關著，Google 送來" "App 沒有關著，這輪不算" "-"; exit 1; fi
    if wait_google "$ID"; then
      open_from_shade "$ID"; TAPPED=$?
      if grep -q "王阿姨" "$OUT/$ID-dumpsys.txt"; then fail "App 關著，Google 送來" "看得到家人的名字" "$ID-dumpsys.txt"; else pass "App 關著，Google 送來" "收到 \`$ID\`，跳在通知列上，沒有露出是哪位家人" "$ID-notification.png"; fi
      if [ "$TAPPED" -eq 0 ] && in_front; then pass "點那一則" "App 打開了" "-"; else fail "點那一則" "App 沒打開" "$ID-shade.xml"; fi
    else
      shot "$ID-NOTFOUND"; fail "App 關著，Google 送來" "等到時限都沒看到" "$ID-dumpsys.txt"
    fi
    in_front || open_app; connect; sleep 3
    ;;
  open)
    ID="real-open-$RUN"
    in_front || { open_app; connect; sleep 3; }
    if wait_google "$ID" keep-open; then
      in_front; FRONT=$?; shot "$ID-banner"
      sleep 2
      # App 自己收到才會有這一行：證明是開著的 App 跳出來的，不是系統在背景代跳
      if [ "$FRONT" -eq 0 ] && grep "\"eventId\":\"$ID\"" "$OUT/logcat.txt" | grep -q '"source":"remote"'; then pass "App 開著，Google 送來" "收到 \`$ID\`，App 在前面照樣跳" "$ID-banner.png"; else fail "App 開著，Google 送來" "跳了，但那時 App 不在前面，不算" "$ID-banner.png"; fi
      open_from_shade "$ID" && pass "通知列上也看得到同一則" "點得開" "$ID-notification.png" || fail "通知列上也看得到同一則" "點不到" "$ID-notification.png"
    else
      shot "$ID-NOTFOUND"; fail "App 開著，Google 送來" "等到時限都沒看到" "$ID-dumpsys.txt"
    fi
    ;;
  login)
    in_front || open_app; connect
    adb shell svc wifi disable; adb shell svc data disable; sleep 3   # 只看它往哪裡開，不真的連到正式的登入主機
    LOGIN="$(js "const r = await MuneaAuth.signInWithProvider('google'); const u = new URL(r.result.data.url); return { ok: r.ok, authPath: r.authPath, provider: u.searchParams.get('provider') }")"
    echo "$LOGIN" > "$OUT/google-login.json"
    sleep 8; shot "google-login"; adb shell dumpsys window | grep mCurrentFocus > "$OUT/google-login-focus.txt"
    if echo "$LOGIN" | grep -q '"ok":true,"authPath":"browser-oauth","provider":"google"' && ! in_front; then pass "Google 登入" "照舊打開瀏覽器去登入，沒被設定檔影響" "google-login.png"; else fail "Google 登入" "\`$LOGIN\`" "google-login.png"; fi
    ;;
  finish)
    [ -s "$ROWS" ] || record "準備" "❌ 前面沒跑完" "-"
    for STEP in "App 關著，Google 送來" "App 開著，Google 送來"; do grep -q "$STEP" "$ROWS" || fail "$STEP" "沒跑到" "-"; done
    no_crash
    pkill -f "adb logcat" || true
    summary "緊急聯絡人通知：真的從 Google 送到安卓模擬器" "API 34、有 Google Play 服務的映像。通知由電腦用主機的 engine/fcm_service.py 送給 Google，再由 Google 交到這台模擬器；這一關沒有從手機這端餵任何東西。"
    ;;
esac

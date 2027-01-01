#!/usr/bin/env bash
# Android 健康資料流程（2026-12-22）：手錶的 App 寫進 Google「健康資料同步」→ 沐寧讀到一樣的數字。
#
# 只在 reactivecircus/android-emulator-runner 的 script 區塊跑（模擬器已開機、adb 已連上）。
# 走使用者真的會走的路：連接裝置頁按「連接」→ 系統的授權畫面真的點下去，不用 adb 直接給沐寧權限。
#   1. 假手錶（android/health-writer）寫入固定數字
#   2. 沐寧：連接頁 → 連接 → 系統授權畫面 → 全部允許
#   3. 比對：外掛讀到的、狀態頁顯示的，都要等於寫進去的
#   4. 手錶晚一點又同步一次 → 回到沐寧，數字要跟著更新
#   5. 解除連接 → 再按連接 → 要接得回來
#   6. 全新安裝、在授權畫面按「取消」→ 不可以說已連接；再按「連接」帶去健康資料同步，打開項目回來要自己接上
#   7. 系統早就允許、但還沒按沐寧的「同意」→ 一筆都不可以讀；按了同意才自己接上
# 模擬器只能證明「資料進了健康資料同步，沐寧就讀得到」；各牌手錶的 App 有沒有把資料交出來，要真的手錶才驗得到。
#
# 故意不用 set -e：哪一步壞了照實記在表上，後面能驗的照樣驗。
set -uo pipefail

APK="${1:-./apk-download/app-debug.apk}"
WRITER_APK="${2:-./apk-download/health-writer-debug.apk}"
PKG="net.munea.app"
WRITER="net.munea.healthwriter"
OUT="health-shots"
PORT=9444
OK=1
mkdir -p "$OUT"

adb logcat -c >/dev/null 2>&1 || true
adb logcat -v time > "$OUT/logcat.txt" 2>&1 &
LOGCAT_PID=$!
trap 'kill "$LOGCAT_PID" >/dev/null 2>&1 || true' EXIT

declare -a ROWS=()
pass() { ROWS+=("| $1 | ✅ $2 | $3 |"); echo "[PASS] $1 — $2"; }
fail() { ROWS+=("| $1 | ❌ $2 | $3 |"); echo "[FAIL] $1 — $2"; OK=0; }
shot() { adb exec-out screencap -p > "$OUT/$1.png" 2>/dev/null; }
tap() { python3 scripts/android-ui-tap-by-text.py --text "$1" --dump-path "$OUT/$2.xml" --timeout "${3:-20}"; }

connect_webview() {
  local pid="" i
  for i in $(seq 1 45); do
    pid="$(adb shell pidof "$PKG" 2>/dev/null | tr -d '\r' | awk '{print $1}')"
    if [ -n "$pid" ] && adb shell cat /proc/net/unix 2>/dev/null | grep -q "webview_devtools_remote_$pid"; then break; fi
    pid=""; sleep 2
  done
  [ -n "$pid" ] || { echo "devtools socket not found"; return 1; }
  adb forward --remove "tcp:$PORT" >/dev/null 2>&1 || true
  adb forward "tcp:$PORT" "localabstract:webview_devtools_remote_$pid" >/dev/null
  for i in $(seq 1 15); do
    node scripts/android-webview-eval.mjs --port "$PORT" --timeout 10 --expr "!!(window.MuneaHealth && document.getElementById('cnHealthBtn') && document.readyState === 'complete')" 2>/dev/null | grep -q true && return 0
    sleep 2
  done
  echo "App page did not become ready"; return 1
}
front() {
  adb shell am start -n "$PKG/.MainActivity" >/dev/null 2>&1
  sleep "${1:-4}"
  connect_webview
}
js() { # $1 運算式；$2（可省略）順便從網頁殼裡面拍一張，存成這個檔名
  local out i
  for i in 1 2; do
    if out="$(node scripts/android-webview-eval.mjs --port "$PORT" --timeout 40 --expr "$1" ${2:+--shot 1} 2>>"$OUT/js-errors.txt")"; then
      [ -n "${2:-}" ] && sed -n 's/^SHOT://p' <<<"$out" | base64 -d > "$OUT/$2.png"
      grep -v '^SHOT:' <<<"$out"
      return 0
    fi
    connect_webview >/dev/null 2>&1 || true   # App 重開過，偵錯連線要重接
  done
  return 1
}
wait_js() { # $1 運算式變成 true 為止，最多 $2 秒
  local i
  for i in $(seq 1 $(( ${2:-30} / 3 ))); do js "$1" 2>/dev/null | grep -q true && return 0; sleep 3; done
  return 1
}
intro() { # 開場三頁，照真人的順序點
  local i
  for i in $(seq 1 10); do
    tap "開始使用,Get started" "$1-intro" 4 && break
    tap "下一步,Next" "$1-next" 20 || true
    sleep 2
  done
  sleep 1
}
agree() { # 資料使用同意畫面
  # Play 服務自己更新時，Android 會把 App 一起收掉，剛好收在按下去之前就按在空氣上。
  # 只有「App 換了一個行程」才重按；行程沒換卻沒記下來＝真的壞了，後面的步驟會照樣失敗。
  local i before after
  for i in 1 2 3; do
    before="$(adb shell pidof "$PKG" | tr -d '\r')"
    tap "同意，開始使用,Agree and start" "$1-consent" 30 || true
    sleep 3
    connect_webview
    js "!!localStorage.getItem('munea.consent.data.v1')" | grep -q true && return 0
    after="$(adb shell pidof "$PKG" | tr -d '\r')"
    [ -n "$after" ] && [ "$before" = "$after" ] && break
    echo "App 在按同意前後被系統收掉（${before:-無} → ${after:-無}），叫回來重按"
    front 5
  done
  echo "沒有同意紀錄"; return 1
}
onboard() { intro "$1"; agree "$1"; }
forget() { # 清空成全新的手機。先收掉、等舊的真的消失再清
  adb shell am force-stop "$PKG" >/dev/null 2>&1
  local i
  for i in $(seq 1 10); do [ -z "$(adb shell pidof "$PKG" | tr -d '\r')" ] && break; sleep 1; done
  adb shell pm clear "$PKG" >/dev/null 2>&1
  sleep 3
}
open_app() { # 從桌面點開，8 秒後同一個行程還在才算開好
  # 2026-12-24 踩到：清空後馬上開，系統延遲收「舊的那個」時把剛開的新行程一起收了，後面全按在空畫面上。
  local i first now
  for i in 1 2 3; do
    adb shell monkey -p "$PKG" -c android.intent.category.LAUNCHER 1 >/dev/null 2>&1
    sleep 3; first="$(adb shell pidof "$PKG" | tr -d '\r')"
    sleep 5; now="$(adb shell pidof "$PKG" | tr -d '\r')"
    [ -n "$now" ] && [ "$first" = "$now" ] && return 0
    echo "App 沒開起來或被系統收掉（${first:-無} → ${now:-無}），再開一次"
  done
  return 1
}
watch_sync() { # 假手錶寫入一組資料
  adb shell am start -W -n "$WRITER/.WriteActivity" --es set "$1" >/dev/null 2>&1
  local i
  for i in $(seq 1 20); do
    grep -q "HealthWriter.*OK $1" "$OUT/logcat.txt" && return 0
    grep "HealthWriter.*FAIL $1" "$OUT/logcat.txt" && return 1
    sleep 2
  done
  return 1
}
# 狀態列的兩種結論：頁面上寫的字、按鍵、內部記號一起看
STATUS_TAB="document.querySelector('.tab-btn[data-view=\"status\"]').click()"
STATE="({ ui: MuneaHealth.uiState(), label: document.getElementById('healthSettingsStateLabel').textContent, button: document.getElementById('cnHealthBtn').textContent, action: document.getElementById('cnHealthBtn').dataset.action, read: document.getElementById('cnHealthReadState').textContent, flag: localStorage.getItem('munea.devicesOn') })"
NUMBERS="({ steps: stepsNum.textContent, hr: hrNum.textContent, bp: bpNum.textContent, sleep: sleepNum.textContent, card: document.getElementById('stConnectCard').hidden })"
press_connect() { js "document.getElementById('cnHealthBtn').click(); return true" >/dev/null; }

echo "== 0. 裝好兩支 App =="
adb install -r "$APK" >/dev/null && adb install -r -g "$WRITER_APK" >/dev/null || fail "安裝" "裝不起來" "-"
for p in STEPS HEART_RATE OXYGEN_SATURATION BLOOD_PRESSURE SLEEP; do adb shell pm grant "$WRITER" "android.permission.health.WRITE_$p" 2>&1 | head -1; done

echo "== 1. 假手錶寫入 =="
if watch_sync first; then pass "手錶的 App 把資料交給「健康資料同步」" "步數、心率、血氧、血壓、睡眠都寫進去了" "logcat.txt"
else fail "手錶的 App 把資料交給「健康資料同步」" "寫不進去" "logcat.txt"; fi

echo "== 2. 沐寧：連接前 =="
adb shell monkey -p "$PKG" -c android.intent.category.LAUNCHER 1 >/dev/null 2>&1
sleep 8
python3 scripts/android-ui-tap-by-text.py --dismiss-anr-only --dump-path "$OUT/00-pre.xml" || true
onboard 01
B="$(js "$STATUS_TAB; await new Promise(r => setTimeout(r, 1500)); return { card: stConnectCard.hidden, msg: stConnectMsg.textContent, all: document.getElementById('status').innerText }" 02-status-before)"
echo "$B" > "$OUT/02-status-before.json"
if echo "$B" | grep -q '"card":false' && ! echo "$B" | grep -qE 'Apple|iPhone'; then pass "連接前的狀態頁" "出現「接上手錶或手環」、沒有提到 Apple" "02-status-before.png"
else fail "連接前的狀態頁" "$(echo "$B" | head -c 160)" "02-status-before.png"; fi
js "document.getElementById('setDevices').click(); return true" >/dev/null; sleep 2; shot 03-connect-before

echo "== 3. 按連接、在系統畫面全部允許 =="
press_connect; sleep 5; shot 04-system-dialog
tap "Get started,開始使用" 04-hc-intro 6 && { sleep 3; shot 04-system-dialog-2; } || true
if tap "Allow all,全部允許" 05-allow-all 30 && sleep 1 && shot 05-allow-all && tap "Allow,允許" 05-allow 15; then pass "系統授權畫面" "出現、真的點了「全部允許」→「允許」" "04-system-dialog.png／05-allow-all.png"
else shot 05-allow-FAILED; fail "系統授權畫面" "沒有出現或點不到" "05-allow-FAILED.png"; fi
sleep 5; connect_webview
wait_js "MuneaHealth.uiState() === 'on'" 45 || true
S="$(js "$STATE")"; echo "$S" > "$OUT/06-state.json"; shot 06-connected
echo "$S" | grep -q '"ui":"on"' && echo "$S" | grep -qE '"label":"(On|已連接)"' && echo "$S" | grep -qE '"button":"(Disconnect|解除連接)"' && pass "連接後" "顯示已連接、按鍵變成解除連接" "06-connected.png" || fail "連接後" "$(echo "$S" | head -c 200)" "06-connected.png"

echo "== 4. 數字一模一樣 =="
R="$(js "await Capacitor.Plugins.Health.getSummary()")"; echo "$R" > "$OUT/07-summary.json"
if echo "$R" | python3 -c '
import json,sys
got=json.load(sys.stdin); want=dict(steps=3456,hr=71,spo2=97,bpSys=128,bpDia=79,sleepHours=7.5)
bad={k:(v,got.get(k)) for k,v in want.items() if got.get(k)!=v}
print("errors",got.get("errors"),"bad",bad); sys.exit(1 if bad or got.get("errors") else 0)'; then pass "讀到的數字" "步數 3456、心率 71、血氧 97、血壓 128／79、睡眠 7.5 小時，跟寫進去的一樣" "07-summary.json"
else fail "讀到的數字" "$(echo "$R" | head -c 220)" "07-summary.json"; fi
N="$(js "$STATUS_TAB; await new Promise(r => setTimeout(r, 2500)); return $NUMBERS" 08-status-connected)"; echo "$N" > "$OUT/08-status.json"
if echo "$N" | tr -d ',' | grep -q '"steps":"3456"' && echo "$N" | grep -q '"hr":"71"' && echo "$N" | grep -q '128' && echo "$N" | grep -q '79'; then pass "狀態頁顯示的數字" "$(echo "$N" | head -c 160)" "08-status-connected.png"
else fail "狀態頁顯示的數字" "$(echo "$N" | head -c 200)" "08-status-connected.png"; fi
H="$(js "await Capacitor.Plugins.Health.getHistory({ days: 35 })")"; echo "$H" > "$OUT/09-history.json"
if echo "$H" | python3 -c '
import json,sys
h=json.load(sys.stdin); d=h["days"]; print(h["rangeDays"],d)
ok=any(x.get("steps")==2100 and x.get("hr")==68 and x.get("bpSys")==131 and x.get("bpDia")==82 for x in d) and any(x.get("steps")==3456 for x in d)
sys.exit(0 if ok else 1)'; then pass "每天的紀錄" "昨天和今天各自算在對的那一天" "09-history.json"
else fail "每天的紀錄" "$(echo "$H" | head -c 220)" "09-history.json"; fi

echo "== 5. 手錶又同步一次 =="
adb shell input keyevent KEYCODE_HOME; sleep 2
watch_sync second || fail "手錶第二次同步" "寫不進去" "logcat.txt"
front 5
if wait_js "/^3,?956$/.test(stepsNum.textContent.trim()) && hrNum.textContent.trim() === '82'" 75; then pass "手錶晚一點又同步" "切回沐寧，步數變 3956、心率變 82" "10-status-updated.png"
else fail "手錶晚一點又同步" "$(js "$NUMBERS" | head -c 200)" "10-status-updated.png"; fi
js "$STATUS_TAB; await new Promise(r => setTimeout(r, 1500)); return true" 10-status-updated >/dev/null

echo "== 6. 解除再接回 =="
js "document.getElementById('setDevices').click(); return true" >/dev/null; sleep 1
press_connect; sleep 1; press_connect; sleep 2
S="$(js "$STATE")"; echo "$S" > "$OUT/11-disconnected.json"
echo "$S" | grep -q '"ui":"off"' && pass "解除連接" "按兩下後變回未連接" "11-disconnected.json" || fail "解除連接" "$(echo "$S" | head -c 200)" "11-disconnected.json"
press_connect; sleep 4
wait_js "MuneaHealth.uiState() === 'on'" 20 && pass "再按連接" "接得回來" "12-reconnected.png" || fail "再按連接" "$(js "$STATE" | head -c 200)" "12-reconnected.png"
shot 12-reconnected

echo "== 7. 全新的手機、在授權畫面按取消 =="
forget
for p in STEPS HEART_RATE OXYGEN_SATURATION BLOOD_PRESSURE SLEEP; do adb shell pm revoke "$PKG" "android.permission.health.READ_$p" >/dev/null 2>&1; done
open_app; onboard 13
js "document.getElementById('setDevices').click(); return true" >/dev/null; sleep 1
press_connect; sleep 5; shot 13-system-dialog
tap "Cancel,取消,Don't allow,Don’t allow,不允許" 13-deny 20 || fail "按「取消」" "找不到按鈕" "13-system-dialog.png"
sleep 4; connect_webview
S="$(js "$STATE")"; echo "$S" > "$OUT/14-denied.json"; shot 14-denied
if echo "$S" | grep -q '"ui":"off"' && echo "$S" | grep -q '"flag":null' && echo "$S" | grep -q '"action":"openHealth"'; then pass "按取消之後" "照實說未連接，沒有假裝連上" "14-denied.png"
else fail "按取消之後" "$(echo "$S" | head -c 200)" "14-denied.png"; fi
press_connect; sleep 5; shot 15-health-connect-page
# 看「現在在最上面的是哪個畫面」。第二輪用 mCurrentFocus 的第一行，拿到的是桌面（截圖明明已經在系統頁）。
FOCUS=""
for i in 1 2 3 4 5; do
  FOCUS="$(adb shell dumpsys activity activities 2>/dev/null | grep -E 'topResumedActivity|mResumedActivity' | tr -d '\r' | tr '\n' ' ')"
  echo "$FOCUS" | grep -qiE 'healthconnect|healthdata' && break
  sleep 2
done
if echo "$FOCUS" | grep -qiE 'healthconnect|healthdata'; then pass "再按連接" "帶到系統的「健康資料同步」" "15-health-connect-page.png"
else fail "再按連接" "$FOCUS" "15-health-connect-page.png"; fi
tap "Allow all,全部允許" 15-allow-all 15 || { tap "App permissions,應用程式權限" 15-perms 10; tap "Munea" 15-munea 10; tap "Allow all,全部允許" 15-allow-all-2 15; }
sleep 2; shot 16-turned-on
front 5
if wait_js "MuneaHealth.uiState() === 'on'" 60; then pass "在那裡打開項目、切回沐寧" "自己接上了，不用再按" "17-connected-later.png"
else fail "在那裡打開項目、切回沐寧" "$(js "$STATE" | head -c 200)" "17-connected-later.png"; fi
shot 17-connected-later

echo "== 8. 系統早就允許、但還沒按沐寧的同意 =="
# 重裝過、或以前開過權限的人就是這樣：系統那邊放行，同意畫面還蓋著。
forget
for p in STEPS HEART_RATE OXYGEN_SATURATION BLOOD_PRESSURE SLEEP; do adb shell pm grant "$PKG" "android.permission.health.READ_$p" 2>&1 | head -1; done
open_app; intro 18; connect_webview; sleep 3; shot 18-before-consent
# direct 是對照：直接問系統拿得到數字，才證明「沒讀」是沐寧自己擋的，不是權限沒開。
S="$(js "({ pending: window.__muneaDataConsentPending(), direct: (await Capacitor.Plugins.Health.getSummary()).steps, refresh: await MuneaHealth.refresh({ force: true }), ui: MuneaHealth.uiState(), flag: localStorage.getItem('munea.devicesOn'), steps: stepsNum.textContent })")"; echo "$S" > "$OUT/18-before-consent.json"
if echo "$S" | python3 -c '
import json,sys
d=json.load(sys.stdin); print(d)
sys.exit(0 if d["pending"] is True and d["direct"]==3956 and d["refresh"] is None and d["ui"]!="on" and d["flag"] is None and "956" not in str(d["steps"]) else 1)'; then pass "還沒按同意" "系統已經允許，沐寧還是一筆都不讀" "18-before-consent.png"
else fail "還沒按同意" "$(echo "$S" | head -c 220)" "18-before-consent.json"; fi
agree 19
if wait_js "MuneaHealth.uiState() === 'on' && /^3,?956$/.test(stepsNum.textContent.trim())" 45; then pass "按了同意之後" "自己接上、讀到 3956 步" "19-after-consent.png"
else fail "按了同意之後" "$(js "$STATE" | head -c 200)" "19-after-consent.png"; fi
shot 19-after-consent

sleep 1; kill "$LOGCAT_PID" >/dev/null 2>&1 || true
{
  echo "## Android 健康資料：別的 App 寫入 → 系統授權 → 沐寧讀到"
  echo ""
  echo "環境：Android 14 模擬器、正式設定的 debug 安裝檔。數字由測試用的「假手錶」寫入，不是真的手錶。"
  echo ""
  echo "| 步驟 | 結果 | 證據 |"
  echo "|---|---|---|"
  printf '%s\n' "${ROWS[@]}"
  echo ""
  [ "$OK" -eq 1 ] && echo "**整體：每一步都照預期。**" || echo "**整體：至少一步沒照預期，不要當成通過。**"
} | tee "$OUT/summary.md" >> "${GITHUB_STEP_SUMMARY:-/dev/null}"
cat "$OUT/summary.md"
[ "$OK" -eq 1 ] || exit 1

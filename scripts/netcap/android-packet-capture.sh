#!/usr/bin/env bash
# 資安檢測封包實錄（基準 4.1.4.2.4「封包流向與宣告一致」、4.1.2.4.1「傳輸加密」）
#
# 只在 reactivecircus/android-emulator-runner 的 script 區塊跑：模擬器已開機、adb 已連上，
# 而且模擬器是用 `-tcpdump <檔>` 開的（整台模擬器的封包由模擬器自己錄，這支不管那份檔）。
#
# 這支做的事：
#   1. 先不裝 App、放著 N 秒——錄一段「系統自己的連線」當基準（Google 服務、對時、連線檢查）
#   2. 裝 App、查出它的系統帳號編號（UID），在模擬器裡加規則：凡是這個 UID 開的連線都做記號，
#      有記號的封包另外抄一份到 app-uid.pcap ——這份就是「確定是 App 發出的」
#   3. 跑既有的流程腳本（開 App → 聊聊 → 按通話），再把其餘分頁各點一次
#   4. 收檔：兩份封包、每一步的時間、截圖、系統的 UID 流量統計
#
# 分析在 pcap-host-summary.py，不在這裡。這支只負責「錄」。
# 不用 `set -e`：任何一步失敗都照實記下來、繼續把封包收完，不讓證據半途消失。

set -uo pipefail

SEGMENT="${1:?用法：android-packet-capture.sh <guest|login>}"
APK="${NETCAP_APK:?要給 NETCAP_APK（安裝檔路徑）}"
OUT="${NETCAP_OUT:-netcap-out}"
BASELINE_SECONDS="${NETCAP_BASELINE_SECONDS:-90}"
CALL_HOLD_SECONDS="${NETCAP_CALL_HOLD_SECONDS:-30}"
PKG="net.munea.app"
# 既有流程腳本寫死從這個路徑裝 App；把這次要錄的安裝檔放過去，就不必改那支腳本
FLOW_APK_PATH="android/app/build/outputs/apk/debug/app-debug.apk"
GUEST_DIR="/data/local/tmp"
MARK_BIT="0x80000000/0x80000000"   # Android 自己只用連線記號的低 21 位，最高位沒人用
NFLOG_GROUP=30

mkdir -p "$OUT/shots"
LOG="$OUT/capture-log.txt"
MARKS="$OUT/marks.tsv"
STEPS="$OUT/steps.tsv"
: > "$LOG"; : > "$MARKS"; : > "$STEPS"

log()  { echo "[$(date -u +%H:%M:%S)] $*" | tee -a "$LOG"; }
mark() { printf '%s\t%s\t%s\n' "$(date +%s.%N)" "$1" "$2" >> "$MARKS"; log "== 階段 $1：$2"; }
step() { printf '%s\t%s\t%s\n' "$1" "$2" "$3" >> "$STEPS"; log "步驟｜$1｜$2｜$3"; }
shot() { adb exec-out screencap -p > "$OUT/shots/$1.png" 2>/dev/null || true; }
gsh()  { adb shell "$@" 2>&1 | tr -d '\r'; }

log "段落＝$SEGMENT；安裝檔＝$APK"
sha256sum "$APK" | tee -a "$LOG" > "$OUT/apk-sha256.txt"

# ── 0. 取得模擬器最高權限（google_apis 映像檔可以；只用來錄封包與讀統計，不改 App）──
adb root >> "$LOG" 2>&1 || true
adb wait-for-device
sleep 2
WHOAMI="$(gsh id -u)"
log "模擬器內身分 uid=$WHOAMI（0＝有最高權限，可以分 UID 錄）"
{
  echo "fingerprint=$(gsh getprop ro.build.fingerprint)"
  echo "sdk=$(gsh getprop ro.build.version.sdk)"
  echo "release=$(gsh getprop ro.build.version.release)"
  echo "webview=$(gsh dumpsys webviewupdate | grep -m1 -E 'Current WebView package' || true)"
  echo "private_dns_mode=$(gsh settings get global private_dns_mode)"
  echo "guest_epoch=$(gsh date +%s)"
  echo "host_epoch=$(date +%s)"
  echo "whoami_uid=$WHOAMI"
} > "$OUT/device.txt"
gsh ip -o addr > "$OUT/guest-ip-addr.txt"
gsh getprop | grep -E "net\.|dns" > "$OUT/guest-net-props.txt" || true

# 模擬器內也錄一份全部封包（備份：萬一模擬器的 -tcpdump 沒錄到，分析改用這份）
GUEST_ALL_PID=""
if [ "$WHOAMI" = "0" ]; then
  adb shell "tcpdump -i any -U -s 0 -w $GUEST_DIR/netcap-all.pcap" >> "$LOG" 2>&1 &
  GUEST_ALL_PID=$!
  sleep 2
  log "模擬器內全量錄製已開始（備份用）"
else
  log "[WARN] 沒有最高權限：只能靠模擬器的 -tcpdump，分不出哪些封包是 App 的 UID"
fi

# ── 1. 基準：App 還沒裝，放著錄 ──────────────────────────────────────────────
if gsh pm list packages | grep -q "package:$PKG$"; then
  log "[WARN] 開始前 App 已經在模擬器上（不該發生），先移除"
  adb uninstall "$PKG" >> "$LOG" 2>&1 || true
fi
mark baseline "App 還沒安裝，放著 ${BASELINE_SECONDS} 秒錄系統自己的連線"
sleep "$BASELINE_SECONDS"

# ── 2. 裝 App、依 UID 做記號另錄一份 ─────────────────────────────────────────
mark install "安裝 App"
if adb install -r "$APK" >> "$LOG" 2>&1; then
  step "安裝 App" "成功" "-"
else
  step "安裝 App" "失敗（看 capture-log.txt）" "-"
fi
APP_UID="$(gsh cmd package list packages -U "$PKG" | sed -n "s/^package:$PKG uid:\([0-9]*\).*/\1/p" | head -1)"
if [ -z "$APP_UID" ]; then
  APP_UID="$(gsh dumpsys package "$PKG" | sed -n 's/.*userId=\([0-9]*\).*/\1/p' | head -1)"
fi
echo "app_uid=$APP_UID" >> "$OUT/device.txt"
log "App 的系統帳號編號 UID=$APP_UID"
gsh dumpsys package "$PKG" | grep -E "versionName|versionCode|pkgFlags|flags=|userId=|firstInstallTime" | sed 's/^ *//' > "$OUT/installed-package.txt"

UID_CAPTURE="none"
APP_PCAP_PID=""
if [ "$WHOAMI" = "0" ] && [ -n "$APP_UID" ]; then
  OK=1
  for T in iptables ip6tables; do
    # 規則一：這個 UID 開的連線打上記號。規則二、三：有記號的連線，去回封包都抄一份到錄製群組。
    gsh $T -w -t mangle -I OUTPUT 1 -m owner --uid-owner "$APP_UID" -j CONNMARK --set-xmark "$MARK_BIT" >> "$LOG" 2>&1
    gsh $T -w -t mangle -I OUTPUT 2 -m connmark --mark "$MARK_BIT" -j NFLOG --nflog-group "$NFLOG_GROUP" >> "$LOG" 2>&1
    gsh $T -w -t mangle -I INPUT 1 -m connmark --mark "$MARK_BIT" -j NFLOG --nflog-group "$NFLOG_GROUP" >> "$LOG" 2>&1
    if ! gsh $T -w -t mangle -S OUTPUT | grep -q "uid-owner $APP_UID"; then OK=0; fi
    if ! gsh $T -w -t mangle -S INPUT | grep -q "nflog-group $NFLOG_GROUP"; then OK=0; fi
  done
  if [ "$OK" -eq 1 ]; then
    UID_CAPTURE="connmark"
  else
    log "[WARN] 連線記號規則沒有全部加成功，退回「只錄這個 UID 送出去的封包」"
    for T in iptables ip6tables; do
      gsh $T -w -t mangle -I OUTPUT 1 -m owner --uid-owner "$APP_UID" -j NFLOG --nflog-group "$NFLOG_GROUP" >> "$LOG" 2>&1
    done
    if gsh iptables -w -t mangle -S OUTPUT | grep -q "uid-owner $APP_UID -j NFLOG"; then UID_CAPTURE="owner-out-only"; fi
  fi
  if [ "$UID_CAPTURE" != "none" ]; then
    adb shell "tcpdump -i nflog:$NFLOG_GROUP -U -s 0 -w $GUEST_DIR/netcap-app-uid.pcap" >> "$LOG" 2>&1 &
    APP_PCAP_PID=$!
    sleep 2
    if ! gsh pidof tcpdump >/dev/null; then
      log "[WARN] 分 UID 的錄製程式沒有起來"
      UID_CAPTURE="none"
    fi
  fi
fi
echo "uid_capture=$UID_CAPTURE" >> "$OUT/device.txt"
log "分 UID 錄製方式＝$UID_CAPTURE"

# ── 3. 既有流程：開 App → 聊聊 → 按通話 ──────────────────────────────────────
mkdir -p "$(dirname "$FLOW_APK_PATH")"
if [ "$(readlink -f "$APK")" != "$(readlink -f "$FLOW_APK_PATH")" ]; then
  cp "$APK" "$FLOW_APK_PATH"
fi
mark flow "跑既有流程腳本 scripts/android-flow-smoke.sh（開 App → 聊聊 → 按通話）"
# 那支腳本會把步驟表寫進 GITHUB_STEP_SUMMARY，表頭寫的是測試包——這裡改寫到檔案，免得誤導
GITHUB_STEP_SUMMARY="$OUT/flow-smoke-summary.md" bash scripts/android-flow-smoke.sh >> "$OUT/flow-smoke-log.txt" 2>&1
FLOW_RC=$?
if [ "$FLOW_RC" -eq 0 ]; then
  step "既有流程（開 App → 聊聊 → 按通話）" "每一步都點得到" "flows-shots/"
else
  step "既有流程（開 App → 聊聊 → 按通話）" "有步驟沒過（結束碼 $FLOW_RC），看 flow-smoke-log.txt 與截圖" "flows-shots/"
fi
[ -d flows-shots ] && cp -r flows-shots "$OUT/flows-shots" 2>/dev/null || true

mark call_hold "按下通話後停留 ${CALL_HOLD_SECONDS} 秒（模擬器沒有麥克風，只看它連了誰）"
sleep "$CALL_HOLD_SECONDS"
shot "10-after-call-hold"
gsh uiautomator dump /sdcard/netcap-ui.xml >/dev/null; adb pull /sdcard/netcap-ui.xml "$OUT/shots/10-after-call-hold.xml" >/dev/null 2>&1 || true

# ── 4. 其餘分頁各點一次（找不到就照實記「沒走到」，不硬闖）──────────────────
tap_tab() {
  # $1＝代號、$2＝候選字串（中,英）、$3＝點完停幾秒
  if python3 scripts/android-ui-tap-by-text.py --text "$2" --dump-path "$OUT/shots/$1.xml" --timeout 20 >> "$LOG" 2>&1; then
    sleep "$3"
    shot "$1"
    step "點「$2」分頁" "點到了，停 $3 秒" "shots/$1.png"
  else
    shot "$1-NOTFOUND"
    step "點「$2」分頁" "畫面上找不到（可能被別的畫面蓋住）——這一頁沒走到" "shots/$1-NOTFOUND.png"
  fi
}
mark tabs "其餘分頁各點一次：首頁、狀態、家人、設定"
# 先試著結束通話／收掉蓋在上面的畫面：再按一次通話鈕，找不到就按一次返回
python3 scripts/android-ui-tap-by-text.py --text "開始或結束通話,Start or end call" --dump-path "$OUT/shots/11-end-call.xml" --timeout 8 >> "$LOG" 2>&1 \
  || adb shell input keyevent KEYCODE_BACK >/dev/null 2>&1 || true
sleep 3
shot "11-after-end-call"
tap_tab "12-tab-home" "首頁,Home" 12
tap_tab "13-tab-status" "狀態,Status" 10
tap_tab "14-tab-family" "家人,Family" 10
tap_tab "15-tab-settings" "設定,Settings" 10

mark idle_end "停手，放著 20 秒收尾"
sleep 20
shot "19-end"
mark end "錄製結束"

# ── 5. 收檔 ───────────────────────────────────────────────────────────────
gsh dumpsys netstats --poll detail > "$OUT/netstats-detail.txt" || true
if [ -n "$APP_UID" ]; then
  grep -n -E "uid=$APP_UID( |$)" -A 6 "$OUT/netstats-detail.txt" | head -80 > "$OUT/netstats-app-uid.txt" || true
fi
if [ "$WHOAMI" = "0" ]; then
  { echo "## iptables mangle（封包計數＝規則真的有比對到）"; gsh iptables -w -t mangle -L OUTPUT -v -n --line-numbers | head -12; gsh iptables -w -t mangle -L INPUT -v -n --line-numbers | head -8;
    echo "## ip6tables mangle"; gsh ip6tables -w -t mangle -L OUTPUT -v -n --line-numbers | head -12; gsh ip6tables -w -t mangle -L INPUT -v -n --line-numbers | head -8; } > "$OUT/uid-rules-counters.txt" 2>&1
  adb shell "pkill -2 tcpdump" >/dev/null 2>&1 || true
  sleep 3
  [ -n "$GUEST_ALL_PID" ] && wait "$GUEST_ALL_PID" 2>/dev/null
  [ -n "$APP_PCAP_PID" ] && wait "$APP_PCAP_PID" 2>/dev/null
  adb pull "$GUEST_DIR/netcap-all.pcap" "$OUT/guest-all.pcap" >> "$LOG" 2>&1 || log "[WARN] 模擬器內全量封包檔拉不回來"
  adb pull "$GUEST_DIR/netcap-app-uid.pcap" "$OUT/app-uid.pcap" >> "$LOG" 2>&1 || log "[WARN] 分 UID 封包檔拉不回來"
fi
ls -l "$OUT" | tee -a "$LOG"
log "錄製完成（分析在下一步）"
exit 0

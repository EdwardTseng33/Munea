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
#   3. 跑既有的流程腳本（開 App → 聊聊 → 按通話），再補走：開場介紹卡、聊聊前說明卡、其餘分頁；
#      未登入那段按通話會跳登入卡，按一次「使用 Google 登入」，只開到 Google 的登入頁為止、不輸入帳密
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

# ── 4. 補走：開場介紹卡、聊聊前說明卡、其餘分頁、登入入口 ─────────────────────
# 既有流程腳本是為「已經看過開場介紹的測試包」寫的。正式設定的包第一次開會先出三頁開場介紹卡、
# 蓋住整個畫面；聊聊第一次按通話會先出「開始聊之前」說明卡。這裡照使用者會按的順序把它們按掉。
tap() {
  # $1＝代號、$2＝候選字串（中,英）、$3＝最多等幾秒。回 0＝點到了
  python3 scripts/android-ui-tap-by-text.py --text "$2" --dump-path "$OUT/shots/$1.xml" --timeout "$3" >> "$LOG" 2>&1
}
visit() {
  # $1＝代號、$2＝候選字串、$3＝點完停幾秒、$4＝步驟名稱
  if tap "$1" "$2" 20; then
    sleep "$3"
    shot "$1"
    step "$4" "點到了，停 $3 秒" "shots/$1.png"
    return 0
  fi
  shot "$1-NOTFOUND"
  step "$4" "畫面上找不到——這一步沒走到" "shots/$1-NOTFOUND.png"
  return 1
}

mark intro "開場介紹卡（有就按完；沒有就略過）"
INTRO=0
for i in 1 2 3 4; do
  if tap "20-intro-next-$i" "下一步,Next" 4; then INTRO=$((INTRO + 1)); sleep 2; else break; fi
done
if tap "20-intro-start" "開始使用,Get started" 4; then INTRO=$((INTRO + 1)); sleep 3; fi
shot "20-after-intro"
if [ "$INTRO" -gt 0 ]; then
  step "開場介紹卡" "出現了，按了 $INTRO 下按完" "shots/20-after-intro.png"
else
  step "開場介紹卡" "沒有出現（測試包預設略過）" "shots/20-after-intro.png"
fi

# 資料使用同意卡：第一次開 App、看完介紹卡之後才出現，蓋住分頁列。不按掉的話後面每一下都點在卡上
# （2026-12-22 錄到：點「聊聊」卻進了隱私說明，整段只錄到同意之前的連線）。
mark consent "資料使用同意卡按「同意，開始使用」（有就按；沒有就略過）"
if tap "20-data-consent" "同意，開始使用,Agree and start" 8; then
  sleep 6
  shot "20-after-data-consent"
  step "資料使用同意卡" "出現了，按「同意，開始使用」" "shots/20-after-data-consent.png"
else
  step "資料使用同意卡" "沒有出現（既有流程已按過）" "-"
fi

mark call "聊聊 → 按通話 → 說明卡按「我知道了，開始聊」→ 停 ${CALL_HOLD_SECONDS} 秒"
visit "21-tab-talk" "聊聊,Talk" 3 "點「聊聊」分頁" || true
# 說明卡可能在既有流程那一段就跳出來了。它蓋住通話鈕，這時照通話鈕的位置點，會點到卡上的
# 「先看完整隱私說明」而跑進隱私頁（2026-12-22 錄到）。所以先看卡在不在；按完它就會直接開始通話，不能再按通話鈕。
CONSENT_AGREE="我知道了，開始聊,I understand. Start talking"
if tap "23-consent-agree" "$CONSENT_AGREE" 5; then
  step "聊聊前說明卡" "已經在畫面上，按「我知道了，開始聊」就開始通話" "-"
elif tap "22-call-button" "開始或結束通話,Start or end call" 15; then
  sleep 3
  shot "22-after-call-tap"
  step "按通話鈕" "按到了" "shots/22-after-call-tap.png"
  if tap "23-consent-agree-after" "$CONSENT_AGREE" 8; then
    step "聊聊前說明卡" "出現了，按「我知道了，開始聊」" "-"
  else
    step "聊聊前說明卡" "沒有出現（或已同意過）" "-"
  fi
else
  shot "22-call-NOTFOUND"
  step "按通話鈕" "畫面上找不到通話鈕" "shots/22-call-NOTFOUND.png"
fi
sleep "$CALL_HOLD_SECONDS"
shot "24-call-hold"
gsh uiautomator dump /sdcard/netcap-ui.xml >/dev/null; adb pull /sdcard/netcap-ui.xml "$OUT/shots/24-call-hold.xml" >/dev/null 2>&1 || true
python3 - "$OUT/shots/24-call-hold.xml" >> "$STEPS" 2>/dev/null <<'PY' || true
import sys, xml.etree.ElementTree as ET
texts = []
for n in ET.parse(sys.argv[1]).getroot().iter('node'):
    t = (n.get('text') or n.get('content-desc') or '').strip()
    if t and t not in texts and len(t) < 60:
        texts.append(t)
print('通話畫面停留後畫面上的字\t' + '｜'.join(texts[:14]).replace('\t', ' ') + '\tshots/24-call-hold.png')
PY

if [ "$SEGMENT" = "guest" ]; then
  # 未登入按通話，App 會跳「登入 Munea」卡。按「使用 Google 登入」會交給系統瀏覽器開 Google 的登入頁
  # ——只開到登入頁為止，不輸入任何帳號密碼。
  mark signin "登入卡按「使用 Google 登入」（只開到 Google 登入頁，不輸入帳密）"
  if visit "41-google" "使用 Google 登入,Continue with Google" 5 "登入卡按「使用 Google 登入」"; then
    # 模擬器上的瀏覽器第一次開會先問要不要登入瀏覽器，按掉才會真的去載入登入頁
    for i in 1 2; do
      tap "43-browser-first-run-$i" "Use without an account,Accept & continue,No thanks,No, thanks,Got it,不用了,接受並繼續" 6 || break
      sleep 4
    done
    sleep 12
    shot "44-google-sign-in-page"
    gsh dumpsys activity activities | grep -E "topResumedActivity|ResumedActivity:" | head -2 > "$OUT/shots/44-foreground.txt"
    gsh uiautomator dump /sdcard/netcap-ui.xml >/dev/null; adb pull /sdcard/netcap-ui.xml "$OUT/shots/44-google-sign-in-page.xml" >/dev/null 2>&1 || true
    step "系統瀏覽器開 Google 登入頁" "看截圖（前景程式記在 shots/44-foreground.txt）" "shots/44-google-sign-in-page.png"
    adb shell input keyevent KEYCODE_BACK >/dev/null 2>&1 || true
    sleep 2
    adb shell monkey -p "$PKG" -c android.intent.category.LAUNCHER 1 >/dev/null 2>&1 || true
    sleep 5
    shot "45-back-in-app"
  fi
  tap "46-close-sign-in-card" "關閉,Close" 6 || true
  sleep 2
fi

mark tabs "結束通話、回首頁，其餘分頁各點一次：首頁、狀態、家人、設定"
if [ "$SEGMENT" != "guest" ]; then
  tap "25-end-call" "開始或結束通話,Start or end call" 8 || true
  sleep 2
fi
tap "26-close-chat" "關閉聊聊並返回首頁,Close conversation and return home" 8 || adb shell input keyevent KEYCODE_BACK >/dev/null 2>&1 || true
sleep 3
shot "26-after-close-chat"
visit "31-tab-home" "首頁,Home" 12 "點「首頁」分頁" || true
visit "32-tab-status" "狀態,Status" 10 "點「狀態」分頁" || true
visit "33-tab-family" "家人,Family" 10 "點「家人」分頁" || true
visit "34-tab-settings" "設定,Settings" 10 "點「設定」分頁" || true

mark idle_end "停手，放著 20 秒收尾"
sleep 20
shot "19-end"
mark end "錄製結束"

# ── 5. 收檔 ───────────────────────────────────────────────────────────────
gsh dumpsys netstats --poll > /dev/null || true
sleep 2
gsh dumpsys netstats detail > "$OUT/netstats-detail.txt" || true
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
# ── 6. 手機裡有沒有明碼 ──────────────────────────────────────
# 把 App 自己的資料夾整包拉出來找「munea.」開頭的存放名稱。只記檔名、次數與名稱，不記內容。
if [ "$WHOAMI" = "0" ]; then
  adb exec-out "tar -cf - /data/data/$PKG 2>/dev/null" > /tmp/appdata.tar || true
  python3 - /tmp/appdata.tar "$OUT/storage-plaintext.tsv" <<'PY' || log "[WARN] 手機存放檢查沒跑完"
import collections, re, sys, tarfile
WATCH = ['munea.syncOutbox.v1', 'munea.pendingReleases.v1', 'munea.store.verifyFailures']
files, hits = 0, []
with tarfile.open(sys.argv[1], errorlevel=0) as tar:
    for m in tar:
        if not m.isfile():
            continue
        files += 1
        raw = tar.extractfile(m).read()
        names = collections.Counter(x.decode() for x in re.findall(rb'munea\.[A-Za-z][A-Za-z0-9_.]{2,60}', raw))
        names.update(x.decode() for x in re.findall(rb'munea\.[A-Za-z][A-Za-z0-9_.]{2,60}', raw.replace(b'\x00', b'')) if x.decode() not in names)
        for name, count in names.items():
            hits.append((m.name, name, count))
with open(sys.argv[2], 'w', encoding='utf-8') as out:
    out.write('檔案\t存放名稱\t次數\n')
    for row in sorted(hits):
        out.write('\t'.join(map(str, row)) + '\n')
    out.write(f'# 共看了 {files} 個檔；三個指定名稱：' + '、'.join(f'{w}={sum(c for _, n, c in hits if n.startswith(w))}' for w in WATCH) + '\n')
print(open(sys.argv[2], encoding='utf-8').read()[-3000:])
if files == 0:
    sys.exit(1)
PY
  rm -f /tmp/appdata.tar
fi

ls -l "$OUT" | tee -a "$LOG"
log "錄製完成（分析在下一步）"
exit 0

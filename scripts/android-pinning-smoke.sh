#!/usr/bin/env bash
# CI 專用（2026-12-17 資安檢測 4.1.4.2.2）：在 Android 模擬器上實測「憑證綁定真的生效」。
# 不會打包進 APK。debug 包才跑得動（要 WebView 遠端偵錯）。
#
# 用法：bash scripts/android-pinning-smoke.sh <apk 路徑> <connect|blocked>
#   connect：安裝包用的是正確名單——有綁定的主機、對照組都要連得上。
#   blocked：安裝包故意放錯名單（node scripts/cert-pinning.js --write --bogus）——
#            有綁定的主機（網頁層 fetch、網頁層 WebSocket、原生連線）都要被擋；
#            沒綁定的對照組（首頁天氣）仍要連得上，證明被擋的原因是綁定、不是模擬器沒網路。
# 結果寫在 $OUT/summary.txt 與本頁摘要；跟預期不符就讓工作變紅。
set -uo pipefail

APK="${1:?apk path required}"
EXPECT="${2:?connect or blocked}"
PKG="net.munea.app"
PORT="${PORT:-9334}"
OUT="${OUT:-android-pinning}"
mkdir -p "$OUT"
SUMMARY="$OUT/summary.txt"
: > "$SUMMARY"
say() { echo "$*" | tee -a "$SUMMARY"; }

connect_webview() {
  local pid="" socket="" i
  for i in $(seq 1 45); do
    pid="$(adb shell pidof "$PKG" 2>/dev/null | tr -d '\r' | awk '{print $1}')"
    if [ -n "$pid" ] && adb shell cat /proc/net/unix 2>/dev/null | grep -q "webview_devtools_remote_$pid"; then
      socket="webview_devtools_remote_$pid"
      break
    fi
    sleep 2
  done
  if [ -z "$socket" ]; then echo "devtools socket not found (pid=$pid)"; return 1; fi
  adb forward --remove "tcp:$PORT" >/dev/null 2>&1 || true
  adb forward "tcp:$PORT" "localabstract:$socket" >/dev/null
  for i in $(seq 1 30); do
    if node scripts/android-webview-eval.mjs --port "$PORT" --timeout 10 --expr "document.readyState !== 'loading' && typeof window.Capacitor === 'object' && typeof window.Capacitor.nativePromise === 'function'" 2>/dev/null | grep -q true; then
      return 0
    fi
    sleep 2
  done
  echo "App page did not become ready"
  return 1
}

say "Android 模擬器：憑證綁定實測（預期：${EXPECT}）"
say "系統版本：Android $(adb shell getprop ro.build.version.release | tr -d '\r')（API $(adb shell getprop ro.build.version.sdk | tr -d '\r')）"
say "WebView 版本：$(adb shell dumpsys package com.google.android.webview 2>/dev/null | grep -m1 versionName | tr -d '\r ' || true)"
if unzip -l "$APK" 2>/dev/null | grep -q "res/xml/network_security_config.xml"; then
  say "安裝包裡有 res/xml/network_security_config.xml"
else
  say "安裝包裡找不到 res/xml/network_security_config.xml"
fi

adb install -r "$APK" >/dev/null || { say "安裝失敗"; exit 1; }
adb logcat -c >/dev/null 2>&1 || true
# 2026-12-17 遇過一次：模擬器開機後第一次開 App 的指令落空（畫面停在桌面、沒有 App 的行程），探針根本沒跑到。
# 所以開完確認 App 的行程真的在，不在就回桌面再開一次，最多三次；三次都不行就把當機紀錄留下來，
# 才分得出是模擬器沒準備好，還是 App 一開就當掉。
launch_app() {
  local try
  for try in 1 2 3; do
    adb shell input keyevent KEYCODE_HOME >/dev/null 2>&1 || true
    sleep 2
    adb shell am start -W -n "$PKG/.MainActivity" >/dev/null 2>&1 \
      || adb shell monkey -p "$PKG" -c android.intent.category.LAUNCHER 1 >/dev/null 2>&1
    sleep 6
    if [ -n "$(adb shell pidof "$PKG" 2>/dev/null | tr -d '\r')" ]; then return 0; fi
    echo "App 沒有開起來（第 ${try} 次）"
  done
  return 1
}
if ! launch_app; then
  say "App 開不起來（試了三次），這次沒有測到連線。當機紀錄（空白＝App 沒有當掉，是模擬器沒把它開起來）："
  adb logcat -d -b crash 2>/dev/null | tail -30 | cut -c1-260 | tee -a "$SUMMARY"
  adb exec-out screencap -p > "$OUT/screen.png" 2>/dev/null || true
  exit 1
fi
if ! connect_webview; then
  say "接不上 App 的網頁層"
  adb exec-out screencap -p > "$OUT/screen.png" 2>/dev/null || true
  exit 1
fi

node scripts/android-webview-net-probe.mjs --port "$PORT" > "$OUT/probe.json" 2> "$OUT/probe-errors.txt"
PROBE_STATUS=$?
adb exec-out screencap -p > "$OUT/screen.png" 2>/dev/null || true
# 系統與瀏覽器核心留下的紀錄（當佐證；有沒有、長什麼樣依系統版本而定）
adb logcat -d 2>/dev/null | grep -i -E "pin verification|pinning|net_error|SSLHandshake|CertPathValidator|NetworkSecurityConfig|handshake failed" | tail -60 > "$OUT/logcat-tls.txt" || true
adb forward --remove "tcp:$PORT" >/dev/null 2>&1 || true
adb shell am force-stop "$PKG" >/dev/null 2>&1 || true

if [ "$PROBE_STATUS" -ne 0 ] || [ ! -s "$OUT/probe.json" ]; then
  say "探針沒有跑完："
  head -20 "$OUT/probe-errors.txt" | tee -a "$SUMMARY"
  exit 1
fi

python3 - "$OUT/probe.json" "$EXPECT" <<'PY' | tee -a "$SUMMARY"
import json, sys
data = json.load(open(sys.argv[1], encoding="utf-8"))
expect = sys.argv[2]
rows = data.get("rows", [])
print("網頁來源：%s" % data.get("origin"))
print("瀏覽器核心：%s" % data.get("userAgent"))
print("")
print("%-18s %-18s %-8s %-6s %s" % ("哪一條路", "連到哪", "有綁定", "結果", "細節"))
bad = []
for row in rows:
    state = "略過" if row.get("skipped") else ("連上" if row["connected"] else "被擋")
    print("%-18s %-18s %-8s %-6s %s（%s，%d ms）" % (row["layer"], row["id"], "是" if row["pinned"] else "否（對照）", state, row["detail"], row["host"], row["ms"]))
    if row.get("skipped"):
        bad.append("%s %s 沒有跑到" % (row["layer"], row["id"]))
    elif expect == "connect" and not row["connected"]:
        bad.append("%s %s 應該連得上卻失敗" % (row["layer"], row["id"]))
    elif expect == "blocked" and row["pinned"] and row["connected"]:
        bad.append("%s %s 放錯釘仍然連得上（這條路不吃綁定設定）" % (row["layer"], row["id"]))
    elif expect == "blocked" and not row["pinned"] and not row["connected"]:
        bad.append("%s %s 對照組也連不上（可能是模擬器沒網路，這次結果不能用）" % (row["layer"], row["id"]))
print("")
print("瀏覽器核心回報的失敗原因：")
errors = data.get("networkErrors", [])
if not errors:
    print("  （沒有）")
for item in errors:
    print("  %s  ←  %s" % (item.get("error"), item.get("url")))
for text in data.get("consoleErrors", [])[:12]:
    print("  [console] %s" % text)
print("")
if bad:
    print("結論：不符預期")
    for item in bad:
        print("  - " + item)
    sys.exit(1)
print("結論：符合預期（%s）" % ("正確名單：全部連得上" if expect == "connect" else "故意放錯名單：有綁定的全部被擋、對照組連得上"))
PY
VERDICT=${PIPESTATUS[0]}

if [ -s "$OUT/logcat-tls.txt" ]; then
  say ""
  say "系統紀錄節錄（logcat）："
  cut -c1-260 "$OUT/logcat-tls.txt" | tail -15 | tee -a "$SUMMARY"
fi

{
  echo "### Android 模擬器：憑證綁定實測（預期：${EXPECT}）"
  echo '```'
  cat "$SUMMARY"
  echo '```'
} >> "${GITHUB_STEP_SUMMARY:-/dev/null}"
exit "$VERDICT"

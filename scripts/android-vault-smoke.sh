#!/usr/bin/env bash
# CI 專用（2026-12-16 資安檢測 4.1.2.3.6）：在 Android 模擬器上實跑「本機資料加密儲存」。
# 不會打包進 APK。debug 包才跑得動（要 WebView 遠端偵錯與 run-as）。
#
# 做的事：
#   1. 開 App，從網頁層用 localStorage 寫一個「保險箱標記」（等同 App 平常存用藥、健康資料的路）；
#      另外用同來源的空白內嵌頁，直接往「原本的 WebView 儲存區」寫一個「對照標記」。
#   2. 關掉 App，把 App 私有資料夾整包拉出來，逐檔搜兩個標記（UTF-8、UTF-16 都搜）：
#      保險箱標記應該 0 筆；對照標記應該搜得到（證明搜法有效）。
#   3. 再開一次：保險箱標記要讀得回來；對照標記要被搬進保險箱、原處清空。
#
# 結果寫在 $OUT/summary.txt。發現問題不讓整個工作變紅：先看真實結果，再決定怎麼修。
set -uo pipefail

PKG="net.munea.app"
PORT="${PORT:-9333}"
OUT="${OUT:-android-vault}"
VAULT_MARK="MUNEAVAULTPLAINTEXTMARKER20261216"
CONTROL_MARK="MUNEACONTROLPLAINTEXTMARKER20261216"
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
    if node scripts/android-webview-eval.mjs --port "$PORT" --timeout 10 --expr "typeof window.MuneaSecureStore === 'object' && document.readyState !== 'loading'" 2>/dev/null | grep -q true; then
      return 0
    fi
    sleep 2
  done
  echo "App page did not become ready"
  return 1
}

js() { node scripts/android-webview-eval.mjs --port "$PORT" --timeout "${2:-30}" --expr "$1" 2>>"$OUT/js-errors.txt"; }

start_app() {
  adb shell monkey -p "$PKG" -c android.intent.category.LAUNCHER 1 >/dev/null 2>&1
  sleep 6
  connect_webview
}

stop_app() {
  adb forward --remove "tcp:$PORT" >/dev/null 2>&1 || true
  adb shell am force-stop "$PKG" >/dev/null 2>&1
  sleep 3
}

search_data() { # $1 = label
  say ""
  say "---- $1：逐檔搜 App 私有資料夾 ----"
  rm -rf "$OUT/data" && mkdir -p "$OUT/data"
  if ! adb exec-out run-as "$PKG" tar -cf - . 2>/dev/null | tar -xf - -C "$OUT/data" 2>/dev/null; then
    say "(資料夾沒有完整拉出來，以下是拉到的部分)"
  fi
  python3 - "$OUT/data" "$VAULT_MARK" "$CONTROL_MARK" <<'PY' | tee -a "$SUMMARY"
import os, sys
root, vault_mark, control_mark = sys.argv[1], sys.argv[2], sys.argv[3]
marks = {"保險箱標記": vault_mark, "對照標記": control_mark}
hits = {label: [] for label in marks}
files = 0
total = 0
for base, _dirs, names in os.walk(root):
    for name in names:
        path = os.path.join(base, name)
        try:
            with open(path, "rb") as handle:
                blob = handle.read()
        except Exception:
            continue
        files += 1
        total += len(blob)
        for label, text in marks.items():
            for encoding in ("utf-8", "utf-16-le", "utf-16-be"):
                if text.encode(encoding) in blob:
                    hits[label].append("%s (%s)" % (os.path.relpath(path, root), encoding))
print("讀了 %d 個檔、%d 位元組" % (files, total))
for label in marks:
    print("%s：在 %d 個檔裡讀得到明碼" % (label, len(hits[label])))
    for item in hits[label][:12]:
        print("   - " + item)
vault_dir = os.path.join(root, "no_backup", "munea_vault")
if os.path.isdir(vault_dir):
    entries = sorted(os.listdir(vault_dir))
    print("加密資料夾 no_backup/munea_vault：%d 個檔" % len(entries))
    for name in entries[:8]:
        full = os.path.join(vault_dir, name)
        with open(full, "rb") as handle:
            head = handle.read(24)
        print("   - %s  %d 位元組  開頭 %s" % (name[:16] + "...", os.path.getsize(full), head.hex()))
else:
    print("加密資料夾 no_backup/munea_vault：不存在")
PY
  rm -rf "$OUT/data"
}

STATE_EXPR="JSON.stringify({active: MuneaSecureStore.active, platform: MuneaSecureStore.platform, mode: MuneaSecureStore.mode, degraded: MuneaSecureStore.degraded, migrated: MuneaSecureStore.migrated, count: localStorage.length})"

say "Android 模擬器：本機資料加密儲存實跑"
stop_app

say ""
say "---- 第 1 次開 App ----"
if start_app; then
  say "狀態：$(js "$STATE_EXPR")"
  say "寫入保險箱標記：$(js "(localStorage.setItem('munea.simVaultMarker', '$VAULT_MARK-用藥與健康'), localStorage.getItem('munea.simVaultMarker') === '$VAULT_MARK-用藥與健康')")"
  say "寫入對照標記（原本的 WebView 儲存區）：$(js "(() => { const f = document.createElement('iframe'); f.style.display = 'none'; document.body.appendChild(f); const real = f.contentWindow.localStorage; real.setItem('munea.simControl', '$CONTROL_MARK'); const out = { realLength: real.length, sameObjectAsApp: real === localStorage }; f.remove(); return JSON.stringify(out); })()")"
  sleep 20   # WebView 把本機儲存寫進磁碟要幾秒
else
  say "第 1 次開 App 接不上網頁層"
fi
adb exec-out screencap -p > "$OUT/run1.png" 2>/dev/null || true
stop_app
search_data "第 1 次之後（預期：保險箱標記 0 個檔；對照標記至少 1 個檔）"

say ""
say "---- 第 2 次開 App ----"
if start_app; then
  say "狀態：$(js "$STATE_EXPR")"
  say "保險箱標記讀得回來：$(js "localStorage.getItem('munea.simVaultMarker') === '$VAULT_MARK-用藥與健康'")"
  say "對照標記被搬進保險箱：$(js "localStorage.getItem('munea.simControl') === '$CONTROL_MARK'")"
  sleep 20
else
  say "第 2 次開 App 接不上網頁層"
fi
stop_app
search_data "第 2 次之後（預期：保險箱標記 0 個檔；對照標記可能還搜得到——WebView 舊資料庫檔的殘留，要到下一次開 App、WebView 起來之前才刪）"

say ""
say "---- 第 3 次開 App ----"
if start_app; then
  say "狀態（預期 migrated 0）：$(js "$STATE_EXPR")"
  say "保險箱標記讀得回來：$(js "localStorage.getItem('munea.simVaultMarker') === '$VAULT_MARK-用藥與健康'")"
fi
stop_app
search_data "第 3 次之後（預期：兩個標記都是 0 個檔——WebView 舊資料庫資料夾已在這次開啟前整個刪掉）"

# 收尾：把測試標記從加密儲存拿掉
if start_app; then
  js "(localStorage.removeItem('munea.simVaultMarker'), localStorage.removeItem('munea.simControl'), true)" >/dev/null || true
fi
stop_app

{
  echo '### Android 模擬器：本機資料加密儲存實跑'
  echo '```'
  cat "$SUMMARY"
  echo '```'
} >> "${GITHUB_STEP_SUMMARY:-/dev/null}"
exit 0

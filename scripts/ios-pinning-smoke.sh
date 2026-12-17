#!/usr/bin/env bash
# CI 專用（2026-12-17 資安檢測 4.1.4.2.2）：在雲端 Mac 的 iPhone 模擬器上實測
# 「Info.plist 的 NSPinnedDomains 對 App 的網頁層（WKWebView）有沒有效」。不會進任何送審的安裝包。
#
# 用法：APP_PATH=<App.app> bash scripts/ios-pinning-smoke.sh <connect|blocked|observe>
#   connect：正確名單——全部要連得上（連不上就讓工作變紅：代表名單會把 App 鎖死）。
#   blocked：故意放錯名單——有綁定的主機三條路（原生、網頁層 fetch、網頁層 WebSocket）都要被擋，
#            沒綁定的對照組要連得上；不符就讓工作變紅（2026-12-17 實測 iOS 16.4～26.2 都是這樣）。
#   observe：只記錄每一條路被擋還是連上，不讓工作變紅（備案「掛點拒絕」那一版用）。
set -uo pipefail

EXPECT="${1:?connect, blocked or observe}"
OUT="${OUT:-ios-pinning}"
APP_PATH="${APP_PATH:?APP_PATH is required}"
BUNDLE="net.munea.app"
mkdir -p "$OUT"
SUMMARY="$OUT/summary.txt"
: > "$SUMMARY"
say() { echo "$*" | tee -a "$SUMMARY"; }

# 要哪一版系統：IOS_RUNTIME=latest（預設，機器上最新的）或版本開頭，例如 18、17.5、16.4。
# 那一版沒有現成的 iPhone 模擬器就自己建一台。
PICK="$(IOS_RUNTIME="${IOS_RUNTIME:-latest}" python3 -c '
import json, os, subprocess, sys
want = os.environ.get("IOS_RUNTIME", "latest")
def simctl(*args):
    return subprocess.check_output(["xcrun", "simctl"] + list(args)).decode()
runtimes = [r for r in json.loads(simctl("list", "runtimes", "-j"))["runtimes"]
            if r.get("isAvailable", True) and (r.get("platform") == "iOS" or str(r.get("name", "")).startswith("iOS"))]
def ver(r):
    return tuple(int(x) for x in str(r.get("version", "0")).split(".") if x.isdigit())
if want != "latest":
    runtimes = [r for r in runtimes if r.get("version") == want or str(r.get("version", "")).startswith(want + ".")]
if not runtimes:
    sys.stderr.write("no iOS runtime matching %s\n" % want)
    print("")
    sys.exit(0)
rt = max(runtimes, key=ver)
def plain(name):
    return all(tag not in name for tag in ("Pro", "Plus", "SE", "Air", "mini", "Max"))
devices = json.loads(simctl("list", "devices", "available", "-j"))["devices"].get(rt["identifier"], [])
phones = sorted([d for d in devices if d.get("name", "").startswith("iPhone")], key=lambda d: (1 if plain(d["name"]) else 0, d["name"]))
if phones:
    udid, name = phones[-1]["udid"], phones[-1]["name"]
else:
    types = [t for t in rt.get("supportedDeviceTypes", []) if t.get("productFamily") == "iPhone"]
    types = sorted(types, key=lambda t: (1 if plain(t["name"]) else 0, t["name"]))
    if not types:
        sys.stderr.write("runtime %s has no iPhone device type\n" % rt.get("name"))
        print("")
        sys.exit(0)
    name = types[-1]["name"]
    udid = simctl("create", "munea-pin-probe", types[-1]["identifier"], rt["identifier"]).strip()
print("%s|%s|%s (%s)" % (udid, name, rt.get("name"), rt.get("buildversion", "")))
')"
UDID="${PICK%%|*}"
if [ -z "$UDID" ]; then echo "no iPhone simulator available for IOS_RUNTIME=${IOS_RUNTIME:-latest}"; xcrun simctl list runtimes; exit 1; fi

say "iPhone 模擬器：憑證綁定實測（這一版：${VARIANT:-未標示}，預期：${EXPECT}）"
say "模擬器：$(echo "$PICK" | cut -d'|' -f2)，系統：$(echo "$PICK" | cut -d'|' -f3)"
say "Xcode：$(xcodebuild -version | tr '\n' ' ')"

say "安裝包 Info.plist 裡的綁定設定："
python3 - "$APP_PATH/Info.plist" <<'PY' | tee -a "$SUMMARY"
import plistlib, sys
with open(sys.argv[1], "rb") as handle:
    info = plistlib.load(handle)
pinned = (info.get("NSAppTransportSecurity") or {}).get("NSPinnedDomains") or {}
if not pinned:
    print("  （沒有 NSPinnedDomains）")
for domain, rule in pinned.items():
    ids = rule.get("NSPinnedCAIdentities") or []
    first = ids[0].get("SPKI-SHA256-BASE64") if ids else ""
    print("  %s：含子網域=%s，%d 個釘，第一個 %s" % (domain, rule.get("NSIncludesSubdomains"), len(ids), first))
PY

xcrun simctl boot "$UDID" || true
xcrun simctl bootstatus "$UDID" -b || true
open -a Simulator --args -CurrentDeviceUDID "$UDID" >/dev/null 2>&1 || true
sleep 5
xcrun simctl install "$UDID" "$APP_PATH" || { say "install failed"; exit 1; }

# perl alarm＝每台 Mac 都有的逾時：模擬器指令卡住就切掉。
sc() { perl -e 'alarm shift; exec @ARGV' "$1" xcrun simctl "${@:2}"; }

CONSOLE="$OUT/app-console.txt"
: > "$CONSOLE"
python3 -c '
import pty, sys
pty.spawn(["xcrun", "simctl", "launch", "--console-pty", sys.argv[1], sys.argv[2],
           "-AppleLanguages", "(zh-Hant-TW)", "-AppleLocale", "zh_TW"])
' "$UDID" "$BUNDLE" >> "$CONSOLE" 2>&1 < /dev/null &
LAUNCH_PID=$!
# 最多等 5 分鐘：十條連線、每條最長 20 秒。印出 done 就提早收。
for _ in $(seq 1 60); do
  if grep -a -E -q 'MUNEA_PIN (done|error)' "$CONSOLE"; then break; fi
  sleep 5
done
sc 45 io "$UDID" screenshot "$OUT/screen.png" >/dev/null 2>&1 || echo "screenshot failed"
sc 60 terminate "$UDID" "$BUNDLE" >/dev/null 2>&1 || echo "terminate failed"
sleep 4
kill "$LAUNCH_PID" >/dev/null 2>&1 || true

# 系統紀錄裡跟憑證有關的幾行（當佐證；有沒有、長什麼樣依系統版本而定）
sc 90 spawn "$UDID" log show --last 6m --style compact \
  --predicate '(process == "App" OR process == "com.apple.WebKit.Networking") AND (eventMessage CONTAINS[c] "pinn" OR eventMessage CONTAINS[c] "ATS failed" OR eventMessage CONTAINS[c] "trust evaluation" OR eventMessage CONTAINS[c] "-1200" OR eventMessage CONTAINS[c] "-9802")' \
  2>/dev/null | tail -40 | cut -c1-300 > "$OUT/system-log.txt" || true

grep -a -o 'MUNEA_PIN [a-z]* {.*}' "$CONSOLE" > "$OUT/probe-lines.txt" || true
if ! grep -q 'MUNEA_PIN row' "$OUT/probe-lines.txt"; then
  say "App 沒有回報任何連線結果（主控台最後幾行如下）"
  tail -20 "$CONSOLE" | cut -c1-300 | tee -a "$SUMMARY"
  exit 1
fi

python3 - "$OUT/probe-lines.txt" "$EXPECT" <<'PY' | tee -a "$SUMMARY"
import json, sys
expect = sys.argv[2]
rows, env, challenges = [], {}, []
for line in open(sys.argv[1], encoding="utf-8", errors="replace"):
    _, tag, payload = line.strip().split(" ", 2)
    try:
        obj = json.loads(payload)
    except Exception:
        continue
    if tag == "row":
        rows.append(obj)
    elif tag == "challenge":
        challenges.append(obj)
    elif tag == "env":
        env = obj
print("網頁來源：%s" % env.get("origin"))
print("瀏覽器核心：%s" % env.get("userAgent"))
print("")
print("%-18s %-18s %-8s %-6s %s" % ("哪一條路", "連到哪", "有綁定", "結果", "細節"))
for row in rows:
    state = "略過" if row.get("skipped") else ("連上" if row["connected"] else "被擋")
    print("%-18s %-18s %-8s %-6s %s（%s，%d ms）" % (row["layer"], row["id"], "是" if row["pinned"] else "否（對照）", state, row["detail"], row["host"], row["ms"]))
print("")

def group(layer, pinned=True):
    return [r for r in rows if r["layer"] == layer and r["pinned"] == pinned and not r.get("skipped")]

def verdict(items):
    if not items:
        return "沒有跑到"
    blocked = sum(1 for r in items if not r["connected"])
    if blocked == len(items):
        return "全部被擋"
    if blocked == 0:
        return "全部連上"
    return "%d 條被擋、%d 條連上" % (blocked, len(items) - blocked)

control_ok = all(r["connected"] for r in rows if not r["pinned"] and not r.get("skipped"))
print("有綁定的主機——原生連線：%s｜網頁層 fetch：%s｜網頁層 WebSocket：%s" % (
    verdict(group("native-http")), verdict(group("webview-fetch")), verdict(group("webview-websocket"))))
print("沒綁定的對照組：%s" % ("連得上" if control_ok else "有連不上的（模擬器網路可能有問題，這次結果要打折）"))
if challenges:
    seen = {}
    for item in challenges:
        key = (item.get("host"), item.get("method"), item.get("cancelled"))
        seen[key] = seen.get(key, 0) + 1
    print("系統把憑證檢查交給 App 決定的次數（觀察外掛收到的）：")
    for (host, method, cancelled), count in sorted(seen.items(), key=lambda kv: str(kv[0])):
        print("  %s  %s  %d 次%s" % (host, method, count, "（外掛回：拒絕）" if cancelled else ""))
else:
    print("系統把憑證檢查交給 App 決定的次數（觀察外掛收到的）：0")
if expect == "connect":
    failed = [r for r in rows if not r["connected"] and not r.get("skipped")]
    if failed:
        print("結論：不符預期——正確名單卻有連不上的")
        sys.exit(1)
    print("結論：符合預期（正確名單：全部連得上）")
elif expect == "blocked":
    leaked = [r for r in rows if r["pinned"] and r["connected"] and not r.get("skipped")]
    if leaked or not control_ok:
        print("結論：不符預期——" + ("放錯名單仍有連得上的：" + "、".join("%s %s" % (r["layer"], r["id"]) for r in leaked) if leaked else "對照組連不上，這次結果不能用"))
        sys.exit(1)
    print("結論：符合預期（故意放錯名單：有綁定的三條路全部被擋、對照組連得上）")
else:
    print("結論：只記錄、不判定（這一版不是送審用的做法）。")
PY
VERDICT=${PIPESTATUS[0]}

if [ -s "$OUT/system-log.txt" ]; then
  say ""
  say "系統紀錄節錄："
  tail -12 "$OUT/system-log.txt" | tee -a "$SUMMARY"
fi

{
  echo "### iPhone 模擬器：憑證綁定實測（這一版：${VARIANT:-未標示}，預期：${EXPECT}）"
  echo '```'
  cat "$SUMMARY"
  echo '```'
} >> "${GITHUB_STEP_SUMMARY:-/dev/null}"
exit "$VERDICT"

#!/usr/bin/env bash
# 資安檢測 L3 自我驗證（2026-12-21）：在 Android 模擬器上實際驗「憑證綁定」與「擋截圖」，並拍下新設計畫面。
#
# 憑證綁定怎麼驗（不改 App，用跟正式版同一份網路設定的 debug 包）：
#   1. 模擬器（Android 11，可寫系統）把 mitmproxy 的根憑證裝進「系統」憑證庫——等於手機被裝了別人的憑證，
#      所有 App 都會信它。這正是憑證綁定要擋的情境。
#   2. A 段：不開代理，從 App 內網頁 fetch 自家 5 台主機與 Google 對照組，應該全部連得上。
#   3. B 段：開代理（中間人），再 fetch 一次：自家主機要「連不上」，Google 對照組要「連得上」
#      （對照組連得上，才證明中間人憑證真的被手機信任；不然自家主機連不上也不算數）。
#   4. 代理那端的紀錄也要對上：自家主機在 TLS 握手就被 App 拒絕，對照組有正常的請求。
# 擋截圖怎麼驗：用自動登入的測試包切到首頁／狀態／家人／設定，系統截圖在狀態、家人、設定要全黑，首頁不黑。
# 畫面長怎樣：系統截圖被擋，改從網頁層拍（只在 CI 用，不進 APK）。
set -uo pipefail
PKG=net.munea.app
PORT=9222
MODE="${1:-all}"   # pinning＝只驗憑證綁定（Android 11、可寫系統）；screens＝只驗擋截圖與畫面（Android 14，新版網頁元件）
OUT="${OUT:-l3-out-$MODE}"
mkdir -p "$OUT"
SUMMARY="$OUT/summary.txt"
: > "$SUMMARY"
FAILS=0
say() { echo "$*" | tee -a "$SUMMARY"; }
fail() { say "✗ $*"; FAILS=$((FAILS+1)); }
pass() { say "✓ $*"; }

wait_boot() {
  adb wait-for-device
  for i in $(seq 1 120); do
    [ "$(adb shell getprop sys.boot_completed 2>/dev/null | tr -d '\r')" = "1" ] && return 0
    sleep 2
  done
  return 1
}

connect_webview() {
  local pid="" socket="" i
  adb shell am force-stop "$PKG" >/dev/null 2>&1
  adb shell monkey -p "$PKG" -c android.intent.category.LAUNCHER 1 >/dev/null 2>&1
  sleep 8
  for i in $(seq 1 45); do
    pid="$(adb shell pidof "$PKG" 2>/dev/null | tr -d '\r' | awk '{print $1}')"
    if [ -n "$pid" ] && adb shell cat /proc/net/unix 2>/dev/null | grep -q "webview_devtools_remote_$pid"; then
      socket="webview_devtools_remote_$pid"; break
    fi
    sleep 2
  done
  [ -n "$socket" ] || { echo "devtools socket not found"; return 1; }
  adb forward --remove "tcp:$PORT" >/dev/null 2>&1 || true
  adb forward "tcp:$PORT" "localabstract:$socket" >/dev/null
  for i in $(seq 1 30); do
    node scripts/android-webview-eval.mjs --port "$PORT" --timeout 10 --expr "document.readyState === 'complete'" 2>/dev/null | grep -q true && return 0
    sleep 2
  done
  return 1
}

js() { node scripts/android-webview-eval.mjs --port "$PORT" --timeout "${2:-90}" --expr "$1"; }

PROBE_EXPR=$(node -e '
const pins = require("./deploy/cert-pins/pins.json");
// munea.net 不在 App 網頁的連線白名單（CSP），App 本來就不會從網頁連它，這裡不測
const own = pins.hosts.filter(h => !h.subdomains).map(h => ({ host: h.host, url: h.host.includes("supabase") ? `https://${h.host}/auth/v1/health` : `https://${h.host}/`, own: true }));
// 對照組：App 網頁白名單內、但沒有綁定的主機。測試機大腦跟正式機同網域、同一家憑證機構，只差有沒有綁
const ctl = [
  { host: "munea-brain-staging-491603544409.asia-east1.run.app", url: "https://munea-brain-staging-491603544409.asia-east1.run.app/", own: false },
  { host: "api.open-meteo.com", url: "https://api.open-meteo.com/v1/forecast?latitude=25&longitude=121&current=temperature_2m", own: false },
  { host: "geocoding-api.open-meteo.com", url: "https://geocoding-api.open-meteo.com/v1/search?name=Taipei&count=1", own: false },
];
const list = JSON.stringify(own.concat(ctl));
process.stdout.write(`const list = ${list};
const one = async (t) => { const c = new AbortController(); const k = setTimeout(() => c.abort(), 20000);
  try { await fetch(t.url, { mode: "no-cors", cache: "no-store", signal: c.signal }); return { ...t, ok: true }; }
  catch (e) { return { ...t, ok: false, err: String(e && e.message || e) }; } finally { clearTimeout(k); } };
return await Promise.all(list.map(one));`);
')

if [ "$MODE" != "screens" ]; then
# ---------- 1. 模擬器裝上中間人根憑證（系統層） ----------
say "== 準備：mitmproxy 根憑證裝進模擬器系統憑證庫 =="
timeout 8 mitmdump --listen-port 8081 >/dev/null 2>&1 || true
CA="$HOME/.mitmproxy/mitmproxy-ca-cert.pem"
[ -f "$CA" ] || { fail "mitmproxy 根憑證沒產生"; exit 1; }
HASH="$(openssl x509 -inform PEM -subject_hash_old -in "$CA" | head -1)"
cp "$CA" "$OUT/$HASH.0"
adb root >/dev/null; sleep 3
adb shell avbctl disable-verification >/dev/null 2>&1 || true
adb disable-verity >/dev/null 2>&1 || true
adb reboot; wait_boot || { fail "模擬器重開後沒起來"; exit 1; }
adb root >/dev/null; sleep 3
adb remount 2>&1 | tail -2
adb push "$OUT/$HASH.0" "/system/etc/security/cacerts/$HASH.0" >/dev/null && adb shell chmod 644 "/system/etc/security/cacerts/$HASH.0"
if adb shell ls "/system/etc/security/cacerts/$HASH.0" 2>/dev/null | grep -q "$HASH"; then pass "中間人根憑證已裝進系統憑證庫（手機會信任它）"; else fail "中間人根憑證沒裝進系統憑證庫"; fi
adb reboot; wait_boot

# ---------- 2. 憑證綁定：正式設定的 debug 包 ----------
adb install -r apks/clean.apk >/dev/null || { fail "裝不上 debug 包"; exit 1; }
adb shell settings put global http_proxy :0
connect_webview || { fail "接不上 App 網頁層"; exit 1; }
say "== A 段：沒有中間人 =="
js "$PROBE_EXPR" > "$OUT/probe-A.json" 2>>"$OUT/js-errors.txt"
cat "$OUT/probe-A.json" | tee -a "$SUMMARY"

mitmdump --listen-port 8080 -s scripts/mitm-local-answer.py --set upstream_cert=false --set flow_detail=1 > "$OUT/mitm.log" 2>&1 &
MITM=$!
sleep 5
adb shell settings put global http_proxy 10.0.2.2:8080
connect_webview || { fail "開代理後接不上 App 網頁層"; }
say "== B 段：有中間人（手機信任它的憑證） =="
js "$PROBE_EXPR" > "$OUT/probe-B.json" 2>>"$OUT/js-errors.txt"
cat "$OUT/probe-B.json" | tee -a "$SUMMARY"
say "== B 段：語音 WebSocket =="
js "const u='wss://munea-voice-491603544409.asia-east1.run.app/'; return await new Promise(r=>{let w; try{w=new WebSocket(u);}catch(e){return r('throw:'+e.message);} w.onopen=()=>{r('open');w.close();}; w.onerror=()=>r('error'); setTimeout(()=>r('timeout'),15000);});" > "$OUT/ws-B.json" 2>>"$OUT/js-errors.txt"
cat "$OUT/ws-B.json" | tee -a "$SUMMARY"
sleep 3
adb shell settings put global http_proxy :0
kill $MITM 2>/dev/null; sleep 2

python3 - "$OUT" <<'PY' | tee -a "$SUMMARY"
import json, sys, re
out = sys.argv[1]
A = json.load(open(f"{out}/probe-A.json")) or []
B = json.load(open(f"{out}/probe-B.json")) or []
log = open(f"{out}/mitm.log", errors="replace").read()
bad = 0
sys_ok = sorted(set(re.findall(r"(?:GET|HEAD|POST) https://([^/\s]+)/", log)))
if not sys_ok:
    print("✗ 中間人底下沒有任何 HTTPS 請求成功：看不出手機信任中間人憑證，這輪憑證綁定結果不算數"); bad += 1
else:
    print("✓ 同一時間，手機其他 HTTPS 連線經過中間人都成功（" + "、".join(sys_ok[:6]) + "）：手機確實信任中間人憑證，自家主機被擋是因為綁定")
for a in A:
    print(("✓" if a["ok"] else "✗"), "A 段（沒有中間人）", a["host"], "連得上" if a["ok"] else "連不上：" + a.get("err", ""))
    if not a["ok"]: bad += 1
for b in B:
    if b["own"]:
        tls = re.search(r"(client TLS handshake failed|does not trust the proxy|certificate unknown|bad certificate)[^\n]*" + re.escape(b["host"]), log, re.I) or re.search(re.escape(b["host"]) + r"[^\n]*(handshake failed|certificate unknown|bad certificate|does not trust)", log, re.I)
        reached = re.search(r"(GET|POST|HEAD) https://" + re.escape(b["host"]), log)
        ok = (not b["ok"]) and not reached
        print(("✓" if ok else "✗"), "B 段（有中間人）自家主機", b["host"], "被擋下" if not b["ok"] else "居然連上了", "｜代理紀錄：", "TLS 握手被 App 拒絕" if tls else ("有請求通過" if reached else "沒有請求通過"))
        if not ok: bad += 1
    else:
        seen = re.search(r"https://" + re.escape(b["host"]), log)
        print("·", "B 段（有中間人）App 網頁對照組（參考，不計分）", b["host"], "連得上" if b["ok"] else "連不上", "｜代理紀錄：", "請求經過中間人" if seen else "沒看到請求")
ws_host = "munea-voice-491603544409.asia-east1.run.app"
ws_reached = re.search(r"https://" + re.escape(ws_host), log)
print(("✓" if not ws_reached else "✗"), "B 段語音 WebSocket：代理紀錄", "沒有任何請求通過" if not ws_reached else "有請求通過（沒擋住）")
if ws_reached: bad += 1
open(f"{out}/pinning-bad.txt", "w").write(str(bad))
PY
grep -iE "handshake|trust|certificate" "$OUT/mitm.log" | cut -c1-220 | head -20 | tee -a "$SUMMARY"
say "== 代理完整紀錄（前 60 行） =="; grep -vE "^\s*$" "$OUT/mitm.log" | cut -c1-220 | head -60 | tee -a "$SUMMARY"
say "模擬器網頁元件版本：$(js "navigator.userAgent" 2>/dev/null)"
[ "$(cat "$OUT/pinning-bad.txt" 2>/dev/null)" = "0" ] && pass "憑證綁定：全部對上" || fail "憑證綁定：有項目沒對上"

fi

if [ "$MODE" != "pinning" ]; then
# ---------- 3. 擋截圖＋新設計畫面：自動登入測試包 ----------
adb uninstall "$PKG" >/dev/null 2>&1
adb install -r apks/devprofile.apk >/dev/null || { fail "裝不上測試包"; exit 1; }
adb shell cmd locale set-app-locales "$PKG" --locales zh-TW >/dev/null 2>&1 || true   # 跟 Edward 看的一樣用繁中（Android 13 以上的 App 語言設定）
connect_webview || { fail "測試包接不上網頁層"; exit 1; }
for i in $(seq 1 40); do
  js "!!document.querySelector('#tabBar .tab-btn') && getComputedStyle(document.querySelector('#tabBar')).display !== 'none' && !document.querySelector('#tabBar').classList.contains('hidden')" 15 2>/dev/null | grep -q true && break
  sleep 3
done
node scripts/android-webview-console.mjs --port "$PORT" --seconds 25 > "$OUT/load-errors.json" 2>&1 || true
say "測試包重新載入時的錯誤："; head -c 4000 "$OUT/load-errors.json" | tee -a "$SUMMARY"; echo
for i in $(seq 1 30); do
  js "!!document.querySelector('#tabBar .tab-btn') && getComputedStyle(document.querySelector('#tabBar')).display !== 'none'" 15 2>/dev/null | grep -q true && break
  sleep 2
done
js "Array.from(document.querySelectorAll('.show,.active')).map(e=>e.id).filter(Boolean)" > "$OUT/open-before.json" 2>&1
say "登入後畫面上開著的：$(cat "$OUT/open-before.json")"
# 開場／同意畫面若蓋在上面，拍畫面前先收起（只為了拍照，記錄在 summary）
CLOSE="['onboarding','consentSheet','dataConsentSheet','companionSheet','versionSheet','pushAskModal'].forEach(id=>{const e=document.getElementById(id); if(e){e.classList.remove('show');}}); return true"
declare -A TABTEXT=([home]="首頁,Home" [status]="狀態,Status" [family]="家人,Family" [settings]="設定,Settings")
for v in home status family settings; do
  js "$CLOSE" >/dev/null 2>&1
  # 真的點下底部分頁（跟人手點一樣），點不到才退回用網頁層按
  if ! python3 scripts/android-ui-tap-by-text.py --text "${TABTEXT[$v]}" --dump-path "$OUT/tab-$v.xml" --timeout 30 >/dev/null 2>&1; then
    js "window.__l3e=[]; addEventListener('error', e => __l3e.push(e.message)); const b = document.querySelector('#tabBar .tab-btn[data-view=\"$v\"]'); if (!b) return 'no button'; b.click(); return 'js-click'" > "$OUT/tabjs-$v.json" 2>&1
    say "點 $v 分頁：畫面上找不到字，改用網頁層按：$(cat "$OUT/tabjs-$v.json" | head -c 200)"
  fi
  sleep 3
  js "({ active: Array.from(document.querySelectorAll('.screen.active')).map(e => e.id), errs: window.__l3e || [] })" > "$OUT/view-$v-state.json" 2>&1
  js "document.getElementById('$v').classList.contains('active')" > "$OUT/view-$v.json" 2>&1
  say "切到 $v：$(cat "$OUT/view-$v-state.json" | head -c 300)"
  adb exec-out screencap -p > "$OUT/syscap-$v.png" 2>"$OUT/syscap-$v.err"
  say "系統截圖 $v：$(wc -c < "$OUT/syscap-$v.png") bytes；開頭：$(head -c 60 "$OUT/syscap-$v.png" | tr -c '[:print:]' '.')；錯誤訊息：$(head -c 200 "$OUT/syscap-$v.err")"
  node scripts/android-webview-shot.mjs --port "$PORT" --out "$OUT/web-$v.jpg" --scroll-shots 4 >/dev/null 2>>"$OUT/js-errors.txt" || true
done
python3 scripts/android-ui-tap-by-text.py --text "首頁,Home" --dump-path "$OUT/tab-home-2.xml" --timeout 30 >/dev/null 2>&1 || true
sleep 3
node scripts/android-webview-shot.mjs --port "$PORT" --out "$OUT/web-home-mood.jpg" --selector '#homeMoodCard' >/dev/null 2>>"$OUT/js-errors.txt" || true
sleep 4
node scripts/android-webview-shot.mjs --port "$PORT" --out "$OUT/web-home-mood-2.jpg" --selector '#homeMoodCard' >/dev/null 2>>"$OUT/js-errors.txt" || true

python3 - "$OUT" <<'PY' | tee -a "$SUMMARY"
import sys, json
from PIL import Image
out = sys.argv[1]
want = {"home": False, "status": True, "family": True, "settings": True}
bad = 0
for v, secure in want.items():
    try:
        active = json.load(open(f"{out}/view-{v}.json"))
    except Exception:
        active = None
    try:
        im = Image.open(f"{out}/syscap-{v}.png").convert("L")
        px = list(im.resize((90, 200)).getdata())
        dark = sum(1 for p in px if p < 12) / len(px)
        black = dark > 0.98
    except Exception:
        # 系統拒絕截圖（擋截圖的頁面在 Android 14 會直接拿不到圖），當成「截不到」
        dark, black = 1.0, True
    ok = (black == secure) and active is True
    print(("✓" if ok else "✗"), f"擋截圖 {v}：頁面切換{'成功' if active is True else '失敗'}，系統截圖{'全黑' if black else '有畫面'}（黑色比例 {dark:.0%}），應該{'全黑' if secure else '有畫面'}")
    if not ok: bad += 1
open(f"{out}/guard-bad.txt", "w").write(str(bad))
PY
[ "$(cat "$OUT/guard-bad.txt" 2>/dev/null)" = "0" ] && pass "擋截圖：全部對上" || fail "擋截圖：有項目沒對上"

# ---------- 4. 把畫面縮小印進紀錄（讓看不到附件的人也讀得到） ----------
python3 - "$OUT" <<'PY'
import sys, base64, io, glob, os
from PIL import Image
out = sys.argv[1]
for f in sorted(glob.glob(f"{out}/web-*.jpg")) + sorted(glob.glob(f"{out}/syscap-*.png")):
    try:
        im = Image.open(f).convert("RGB")
    except Exception:
        print(f"=====SKIP {os.path.basename(f)}（不是圖檔，系統拒絕截圖）====="); continue
    w = 300 if "syscap" in f else 360
    h = int(im.height * w / im.width)
    if h > 2400: im = im.crop((0, 0, im.width, int(2400 * im.width / w))); h = 2400
    im = im.resize((w, h))
    buf = io.BytesIO(); im.save(buf, "JPEG", quality=55)
    print(f"=====IMG {os.path.basename(f)}=====")
    print(base64.b64encode(buf.getvalue()).decode())
    print("=====END=====")
PY
fi

say ""
say "總結：$FAILS 項沒過"
cat "$OUT/js-errors.txt" 2>/dev/null | tail -20
exit $FAILS

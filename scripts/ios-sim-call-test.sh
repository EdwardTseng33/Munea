#!/usr/bin/env bash
# iOS simulator call test (test branch only).
# Installs the simulator build, lets the injected scenario (scripts/ios-sim-scenario.js) drive
# the App, and plays the part of the thumb: sends the App to the background and brings it back.
#
# The host runs on a FIXED TIMETABLE (seconds after launch). Run 3 showed that reading the App's
# console to decide when to act lags badly (the stream is buffered), so the timetable is the
# master and the scenario simply reacts to being hidden/shown. The console is still recorded.
# Never fails the job on a product finding: the point is to see what really happens.
set -uo pipefail

OUT="${OUT:-ios-sim-out}"
APP_PATH="${APP_PATH:?APP_PATH is required}"
BUNDLE="net.munea.app"
mkdir -p "$OUT"
CONSOLE="$OUT/app-console.txt"
: > "$CONSOLE"

echo "== pick simulator =="
UDID="$(xcrun simctl list devices available -j | python3 -c '
import json, sys
d = json.load(sys.stdin)["devices"]
best = None
for runtime, devs in d.items():
    if "iOS" not in runtime:
        continue
    ver = tuple(int(x) for x in runtime.split("iOS-")[-1].split("-") if x.isdigit())
    for dev in devs:
        name = dev.get("name", "")
        if not name.startswith("iPhone") or not dev.get("isAvailable", True):
            continue
        plain = all(tag not in name for tag in ("Pro", "Plus", "SE", "Air", "mini"))
        score = (ver[0], "Duo" not in name, 1 if name.endswith("Pro Max") else 0, ver, name)
        if best is None or score > best[0]:
            best = (score, dev["udid"], name, runtime)
print(best[1] if best else "")
sys.stderr.write("picked: %s on %s\n" % (best[2], best[3]) if best else "none\n")
')"
if [ -z "$UDID" ]; then echo "no iPhone simulator available"; xcrun simctl list devices available; exit 1; fi
echo "UDID=$UDID"

xcrun simctl boot "$UDID" || true
xcrun simctl bootstatus "$UDID" -b || true
open -a Simulator --args -CurrentDeviceUDID "$UDID" >/dev/null 2>&1 || true
sleep 5

echo "== install =="
xcrun simctl install "$UDID" "$APP_PATH" || { echo "install failed"; exit 1; }
xcrun simctl privacy "$UDID" grant microphone "$BUNDLE" || true
echo "== warm up Settings (it is what we switch to when sending the App away) =="
xcrun simctl launch "$UDID" com.apple.Preferences >/dev/null 2>&1 || true
sleep 20

# perl alarm = a timeout that exists on every Mac: a hung simulator command gets cut off.
sc() { perl -e 'alarm shift; exec @ARGV' "$1" xcrun simctl "${@:2}"; }
T0=$(date +%s)
shot() { sc 45 io "$UDID" screenshot "$OUT/$1.png" >/dev/null 2>&1 || echo "screenshot $1 failed"; echo "  shot $1 at $(( $(date +%s) - T0 ))s"; }
to_background() { sc 90 launch "$UDID" com.apple.Preferences >/dev/null 2>&1 || echo "could not open Settings"; echo "  -> background at $(( $(date +%s) - T0 ))s"; }
to_foreground() { sc 90 launch "$UDID" "$BUNDLE" >/dev/null 2>&1 || echo "could not bring App back"; echo "  -> foreground at $(( $(date +%s) - T0 ))s"; }
at() { # sleep until N seconds after launch
  local now=$(( $(date +%s) - T0 ))
  if [ "$now" -lt "$1" ]; then sleep $(( $1 - now )); fi
}

echo "== launch =="
# A pty around simctl keeps the console stream flowing line by line instead of in big late chunks.
python3 -c '
import pty, sys
pty.spawn(["xcrun", "simctl", "launch", "--console-pty", sys.argv[1], sys.argv[2],
           "-AppleLanguages", "(zh-Hant-TW)", "-AppleLocale", "zh_TW"])
' "$UDID" "$BUNDLE" >> "$CONSOLE" 2>&1 < /dev/null &
LAUNCH_PID=$!
T0=$(date +%s)

# --- inner page tour. The scenario prints when each stop starts and ends; screenshots are taken
# back to back with their own start/end time and matched to a stop afterwards (the console
# arrives late in big chunks, so it cannot be used as a live clock). ---
now_ms() { python3 -c 'import time; print(int(time.time()*1000))'; }
mkdir -p "$OUT/raw"; : > "$OUT/shots.txt"
DEADLINE=$(( $(date +%s) + 900 )); N=0
while [ "$(date +%s)" -lt "$DEADLINE" ]; do
  N=$((N+1)); F="raw/$(printf %03d "$N").png"; A=$(now_ms)
  sc 45 io "$UDID" screenshot "$OUT/$F" >/dev/null 2>&1 && echo "$F $A $(now_ms)" >> "$OUT/shots.txt"
  grep -aq 'MUNEA_SIM TOUR_DONE\|MUNEA_SIM SCENARIO_FAILED' "$CONSOLE" && break
done
python3 - "$OUT" <<'PY'
import json, os, re, shutil, sys
out = sys.argv[1]
text = open(os.path.join(out, 'app-console.txt'), encoding='utf-8', errors='replace').read()
stops = []
for m in re.finditer(r'MUNEA_SIM STOP (\{.*\})', text):
    try: stops.append(json.loads(m.group(1)))
    except Exception as e: print('unreadable stop', e)
shots = [l.split() for l in open(os.path.join(out, 'shots.txt'))]
for n, st in enumerate(stops, 1):
    inside = [f for f, a, b in shots if int(a) >= st['at'] and int(b) <= st['until'] + 400]
    if inside: shutil.copy(os.path.join(out, inside[-1]), os.path.join(out, '%02d-%s.png' % (n, st['name'])))
    print(n, st['name'], 'shots', len(inside))
shutil.rmtree(os.path.join(out, 'raw'))
PY

kill "$LAUNCH_PID" >/dev/null 2>&1 || true

echo "== summary =="
grep -ao 'MUNEA_SIM .*' "$CONSOLE" | cut -c1-1400 > "$OUT/summary.txt"
wc -l "$OUT/summary.txt" "$CONSOLE"
grep -aE 'MUNEA_SIM (CSP_|JS_|MISSING|LAYOUT|BRACKET|SEED_|NO_|TOUR_DONE|SCENARIO_)' "$OUT/summary.txt" | cut -c1-900
ls -la "$OUT"
exit 0

#!/usr/bin/env bash
# iOS simulator vault test (test branch only).
# Launches the simulator build three times and, between launches, searches the App's whole data
# container for two markers the injected scenario (scripts/ios-sim-vault-scenario.js) wrote:
#   - VAULT marker   : written through the App's localStorage  -> must NOT be readable on disk
#   - CONTROL marker : written into the real WebView store      -> must be found after run 1 (proves the search works),
#                      then migrated into the vault by run 2.
# Never fails the job on a finding: the point is to see what really happens. Read the summary.
set -uo pipefail

OUT="${OUT:-ios-sim-out}"
APP_PATH="${APP_PATH:?APP_PATH is required}"
BUNDLE="net.munea.app"
mkdir -p "$OUT"
SUMMARY="$OUT/summary.txt"
: > "$SUMMARY"
say() { echo "$*" | tee -a "$SUMMARY"; }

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
        score = (ver, 1 if plain else 0, name)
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

# perl alarm = a timeout that exists on every Mac: a hung simulator command gets cut off.
sc() { perl -e 'alarm shift; exec @ARGV' "$1" xcrun simctl "${@:2}"; }

run_once() { # $1 = run number, $2 = seconds to stay open
  local console="$OUT/app-console-run$1.txt"
  : > "$console"
  python3 -c '
import pty, sys
pty.spawn(["xcrun", "simctl", "launch", "--console-pty", sys.argv[1], sys.argv[2],
           "-AppleLanguages", "(zh-Hant-TW)", "-AppleLocale", "zh_TW"])
' "$UDID" "$BUNDLE" >> "$console" 2>&1 < /dev/null &
  local pid=$!
  sleep "$2"
  sc 45 io "$UDID" screenshot "$OUT/run$1.png" >/dev/null 2>&1 || echo "screenshot run$1 failed"
  sc 60 terminate "$UDID" "$BUNDLE" >/dev/null 2>&1 || echo "terminate failed"
  sleep 6
  kill "$pid" >/dev/null 2>&1 || true
  say ""
  say "---- run $1: what the App reported ----"
  grep -a -o 'MUNEA_SIM vault_[a-z_]* {.*}' "$console" | cut -c1-900 | tee -a "$SUMMARY" || true
  if ! grep -a -q 'MUNEA_SIM vault_boot' "$console"; then say "(no vault_boot line captured in run $1 — console tail follows)"; tail -15 "$console" | cut -c1-300 | tee -a "$SUMMARY"; fi
}

search_container() { # $1 = label
  local data
  data="$(xcrun simctl get_app_container "$UDID" "$BUNDLE" data 2>/dev/null)"
  say ""
  say "---- $1: searching every file in the App data container ----"
  if [ -z "$data" ] || [ ! -d "$data" ]; then say "container not found"; return; fi
  python3 - "$data" <<'PY' | tee -a "$SUMMARY"
import os, sys
root = sys.argv[1]
marks = {"VAULT": "MUNEAVAULTPLAINTEXTMARKER20261216", "CONTROL": "MUNEACONTROLPLAINTEXTMARKER20261216"}
needles = {}
for label, text in marks.items():
    needles[label] = [("utf-8", text.encode("utf-8")), ("utf-16le", text.encode("utf-16-le")), ("utf-16be", text.encode("utf-16-be"))]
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
        for label, variants in needles.items():
            for encoding, needle in variants:
                if needle in blob:
                    hits[label].append("%s (%s)" % (os.path.relpath(path, root), encoding))
print("files read: %d, bytes: %d" % (files, total))
for label in ("VAULT", "CONTROL"):
    print("%s marker readable on disk in %d file(s)" % (label, len(hits[label])))
    for item in hits[label][:12]:
        print("   - " + item)
vault_dir = os.path.join(root, "Library", "Application Support", "MuneaVault")
if os.path.isdir(vault_dir):
    entries = sorted(os.listdir(vault_dir))
    print("MuneaVault folder: %d file(s)" % len(entries))
    for name in entries[:8]:
        full = os.path.join(vault_dir, name)
        with open(full, "rb") as handle:
            head = handle.read(24)
        print("   - %s  %d bytes  first bytes %s" % (name[:16] + "...", os.path.getsize(full), head.hex()))
else:
    print("MuneaVault folder: missing")
PY
}

say "iOS simulator vault test"
run_once 1 50
search_container "after run 1 (expect: VAULT 0 files, CONTROL at least 1 file)"
run_once 2 45
search_container "after run 2 (expect: VAULT 0 files; CONTROL 0 files — it was migrated into the vault and the old WebView database was removed in this same launch)"
run_once 3 35
search_container "after run 3"

say ""
say "Expected in the App reports: run 1 active=true platform=ios degraded=false; run 2 run=1 markerSurvived=true migrated>=1 controlMigratedIn=true; run 3 run=2 markerSurvived=true migrated=0."
{
  echo '### iOS 模擬器：本機資料加密儲存實跑'
  echo '```'
  cat "$SUMMARY"
  echo '```'
} >> "${GITHUB_STEP_SUMMARY:-/dev/null}"
exit 0

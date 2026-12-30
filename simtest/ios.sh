#!/usr/bin/env bash
set -euo pipefail
H="$1"; OUT="$2"; mkdir -p "$OUT"; B=net.munea.app; ROOT="$GITHUB_WORKSPACE"
sc() { perl -e 'alarm shift; exec @ARGV' "$1" xcrun simctl "${@:2}"; }
read -r UDID DEVICE <<< "$(xcrun simctl list devices available -j | python3 -c '
import json, sys
best = None
for runtime, devices in json.load(sys.stdin)["devices"].items():
    if ".iOS-" not in runtime: continue
    v = tuple(int(x) for x in runtime.split(".iOS-")[-1].split("-") if x.isdigit())
    for d in devices:
        if d["name"].startswith("iPhone") and "Duo" not in d["name"]:
            score = (v, d["name"].endswith("Pro"), d["name"])
            if best is None or score > best[0]: best = (score, d["udid"], d["name"], ".".join(map(str, v)))
print(best[1], best[2] + " iOS " + best[3])')"
echo "device: $DEVICE"
( xcrun simctl boot "$UDID" || true; sc 420 bootstatus "$UDID" -b ) > "$OUT/boot.txt" 2>&1 & BP=$!
for v in old new; do
  pushd "$ROOT/$v" >/dev/null
  node scripts/enable-ios-development-profile.mjs ios/App/App/public/src/auth-config.js >/dev/null
  python3 "$H/hook.py"
  xcodebuild -project ios/App/App.xcodeproj -scheme App -configuration Release -sdk iphonesimulator -destination "id=$UDID" -derivedDataPath "$RUNNER_TEMP/dd-$v" CODE_SIGN_IDENTITY=- CODE_SIGNING_REQUIRED=NO CODE_SIGNING_ALLOWED=YES CODE_SIGN_STYLE=Manual build > "$OUT/build-$v.log" 2>&1 || { grep -E "error:" "$OUT/build-$v.log" | sort -u | tail -20; exit 1; }
  popd >/dev/null; echo "built $v"
done
wait $BP || true
launch() { sc 60 terminate "$UDID" $B >/dev/null 2>&1 || true; sleep 1; sc 90 launch "$UDID" $B -AppleLanguages "(zh-Hant)" -AppleLocale zh_TW | tail -1; sleep "${1:-7}"; }
for v in old new; do
  sc 60 ui "$UDID" appearance light || true
  sc 60 uninstall "$UDID" $B >/dev/null 2>&1 || true
  sc 180 install "$UDID" "$RUNNER_TEMP/dd-$v/Build/Products/Release-iphonesimulator/App.app"; launch 10
  D="$(sc 60 get_app_container "$UDID" $B data)/Documents"; mkdir -p "$D"
  python3 -c 'import json,sys;[print(a+"\t"+b) for a,b in json.load(open(sys.argv[1]))]' "$H/steps.json" > "$OUT/steps.tsv"
  while IFS=$'\t' read -r name js <&3; do
    case "$name" in
      @relaunch) launch 7; continue;; @dark) sc 60 ui "$UDID" appearance dark; sleep 2; continue;; @light) sc 60 ui "$UDID" appearance light; sleep 1; continue;;
    esac
    rm -f "$D/out.txt"; printf '%s' "$js" > "$D/cmd.tmp"; mv "$D/cmd.tmp" "$D/cmd.js"
    for _ in $(seq 40); do [ -f "$D/out.txt" ] && break; sleep 0.25; done
    case "$name" in 13glad) sleep 0.5;; 15fps) sleep 6;; *) sleep 1.8;; esac
    sc 60 io "$UDID" screenshot "$OUT/ios-$v-$name.png" >/dev/null 2>&1 || echo "no shot"
    echo "## ios $v $name :: $(tr '\n' ' ' < "$D/out.txt" 2>/dev/null | cut -c1-260 || echo no-answer)"
  done 3< "$OUT/steps.tsv"
done

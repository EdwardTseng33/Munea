#!/usr/bin/env bash
set -uo pipefail
H="$1"; OUT="$2"; mkdir -p "$OUT"; B=net.munea.app; PORT=9333
adb shell settings put global hide_error_dialogs 1; adb shell am broadcast -a android.intent.action.CLOSE_SYSTEM_DIALOGS >/dev/null; sleep 20
connect() { for _ in $(seq 40); do pid="$(adb shell pidof $B | tr -d '\r')"; if [ -n "$pid" ]; then adb forward tcp:$PORT localabstract:webview_devtools_remote_$pid >/dev/null; node "$H/../scripts/android-webview-eval.mjs" --port $PORT --timeout 8 --expr "document.readyState==='complete'&&!!document.querySelector('.tab-btn')" 2>/dev/null | grep -q true && return 0; fi; sleep 1; done; echo "no webview"; return 1; }
launch() { adb shell am force-stop $B; sleep 1; adb shell monkey -p $B -c android.intent.category.LAUNCHER 1 >/dev/null 2>&1; sleep 6; connect; sleep 2; }
for v in old new; do
  adb shell cmd uimode night no >/dev/null; adb uninstall $B >/dev/null 2>&1; adb install -r "apk-$v/app-debug.apk" >/dev/null && echo "installed $v"
  adb shell pm grant $B android.permission.POST_NOTIFICATIONS 2>/dev/null || true
  adb shell cmd locale set-app-locales $B --user 0 --locales zh-TW
  launch
  python3 -c 'import json,sys;[print(a+"\t"+b) for a,b in json.load(open(sys.argv[1]))]' "$H/steps.json" > "$OUT/steps.tsv"
  while IFS=$'\t' read -r name js <&3; do
    case "$name" in @relaunch) launch; continue;; @dark) adb shell cmd uimode night yes >/dev/null; sleep 4; connect; continue;; @light) adb shell cmd uimode night no >/dev/null; sleep 4; connect; continue;; esac
    r="$(node "$H/../scripts/android-webview-eval.mjs" --port $PORT --timeout 20 --expr "return $js" 2>&1 </dev/null | tr '\n' ' ' | cut -c1-260)"
    case "$name" in 13glad) sleep 0.3;; 15fps) sleep 8;; 23tomorrow) sleep 6; connect;; *) sleep 1.8;; esac
    adb exec-out screencap -p > "$OUT/and-$v-$name.png" </dev/null
    echo "## android $v $name :: $r"
  done 3< "$OUT/steps.tsv"
  if true; then   # 手機系統把字放大 1.3 倍
    adb shell settings put system font_scale 1.3; sleep 2; launch
    for t in home status family settings; do node "$H/../scripts/android-webview-eval.mjs" --port $PORT --timeout 20 --expr "return (document.querySelector('.tab-btn[data-view=$t]').click(),innerWidth+' '+document.documentElement.scrollWidth)" </dev/null; sleep 1.8; adb exec-out screencap -p > "$OUT/and-${v}font-$t.png" </dev/null; done
    adb shell settings put system font_scale 1.0
  fi
done
adb logcat -d | grep -i -E "Capacitor/Console.*(E |Error|Uncaught)" | tail -20
exit 0

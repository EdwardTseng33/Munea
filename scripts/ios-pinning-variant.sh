#!/usr/bin/env bash
# CI 專用（2026-12-17 資安檢測 4.1.4.2.2）：在雲端 Mac 上準備一種 iPhone 模擬器包、建置、實測。
# 由 .github/workflows/cert-pinning-check.yml 呼叫；前一步已把探針與觀察外掛接進簽出來的檔案。
#
# 用法：bash scripts/ios-pinning-variant.sh <real|bogus|delegate-cancel> <connect|blocked|observe>
#   real            正確名單寫進 Info.plist（NSPinnedDomains）
#   bogus           故意放錯的名單寫進 Info.plist
#   delegate-cancel Info.plist 照版控裡的樣子；觀察外掛對有綁定的網域一律回「拒絕」
set -euo pipefail

VARIANT="${1:?variant}"
EXPECT="${2:?connect, blocked or observe}"
SWIFT=ios/App/App/MuneaViewController.swift
BUILD_ROOT="${RUNNER_TEMP:-/tmp}/munea-sim"
mkdir -p "$BUILD_ROOT"

git checkout -- ios/App/App/Info.plist
case "$VARIANT" in
  real) node scripts/cert-pinning.js --write --with-ios ;;
  bogus) node scripts/cert-pinning.js --write --with-ios --bogus ;;
  delegate-cancel) echo "Info.plist stays as checked in" ;;
  *) echo "unknown variant $VARIANT"; exit 2 ;;
esac

python3 - "$SWIFT" "$VARIANT" <<'PY'
import re, sys
path, variant = sys.argv[1], sys.argv[2]
text = open(path, encoding="utf-8").read()
flag = re.compile(r"private let muneaPinObserverCancels = (true|false)")
assert len(flag.findall(text)) == 1, "observer flag not found (was the observer appended?)"
text = flag.sub("private let muneaPinObserverCancels = " + ("true" if variant == "delegate-cancel" else "false"), text)
open(path, "w", encoding="utf-8").write(text)
PY
grep -n "muneaPinObserverCancels = " "$SWIFT"

if ! xcodebuild \
  -project ios/App/App.xcodeproj \
  -scheme App \
  -configuration Debug \
  -sdk iphonesimulator \
  -destination "generic/platform=iOS Simulator" \
  -derivedDataPath "$BUILD_ROOT/dd" \
  -clonedSourcePackagesDirPath "$BUILD_ROOT/spm" \
  CODE_SIGN_IDENTITY=- \
  CODE_SIGNING_REQUIRED=NO \
  CODE_SIGNING_ALLOWED=YES \
  DEVELOPMENT_TEAM= \
  PROVISIONING_PROFILE_SPECIFIER= \
  CODE_SIGN_STYLE=Manual \
  build > "$BUILD_ROOT/build-$VARIANT.log" 2>&1; then
  grep -n -E "error:" "$BUILD_ROOT/build-$VARIANT.log" | head -60 || true
  tail -60 "$BUILD_ROOT/build-$VARIANT.log"
  exit 1
fi
APP="$BUILD_ROOT/dd/Build/Products/Debug-iphonesimulator/App.app"
test -d "$APP"

APP_PATH="$APP" OUT="ios-pinning/$VARIANT" VARIANT="$VARIANT" bash scripts/ios-pinning-smoke.sh "$EXPECT"

#!/usr/bin/env bash
# 測試證據會公開放在 GitHub 上，手機的推播代碼不能留在裡面（2026-12-23）。
# 測試用的安裝檔會把外掛回傳的內容寫進手機紀錄，正式版不會。放成單獨一步：測試中途逾時，這步照樣會跑；
# 遮不乾淨就回失敗，流程那邊就不上傳。
#   用法：bash scripts/android-scrub-push-token.sh <證據資料夾>
set -euo pipefail
DIR="$1"
[ -d "$DIR" ] || exit 0
find "$DIR" -type f ! -name '*.png' -print0 | xargs -0 -r sed -i -E \
  -e 's/[A-Za-z0-9_-]+(:|%3A)APA91[A-Za-z0-9_-]+/（代碼已遮掉）/g' \
  -e 's/(\\?"token\\?":\\?")[^"\\（]+/\1（代碼已遮掉）/g'
if grep -rlE 'APA91|"token\\?":\\?"[^"\\（]' "$DIR" --include='*' ; then
  echo "::error::上面這些檔還看得到手機代碼，不上傳"; exit 1
fi
echo "證據裡沒有手機代碼"

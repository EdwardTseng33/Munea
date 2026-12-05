#!/bin/bash
# B3 真機 100 輪量測：讓 Mac 用台灣國語女聲（Meijia）對著 iPhone 一句一句講。
# 用法：bash b3-auto-talk-mac.sh [每句間隔秒數，預設 15]
# 做法：iPhone 開沐寧 → 按通話 → 等寧寧打完招呼 → 執行這支。Mac 喇叭靠近 iPhone 約 30 公分。
# 一通講 25 句（約 7 分鐘），講完腳本會提醒你掛斷再開下一通。打 5 通＝125 輪，留 25 輪餘裕。
cd "$(dirname "$0")"
GAP="${1:-15}"
VOICE="Meijia"
say -v "$VOICE" "測試" >/dev/null 2>&1 || VOICE=""
n=0
while IFS= read -r line; do
  [ -z "$line" ] && continue
  n=$((n+1))
  echo "$(date '+%H:%M:%S') 第 $n 句：$line"
  if [ -n "$VOICE" ]; then say -v "$VOICE" "$line"; else say "$line"; fi
  sleep "$GAP"
done < sentences-zh-TW.txt
echo "這通講完 $n 句。請在 iPhone 上掛斷，等 10 秒再撥下一通。"
afplay /System/Library/Sounds/Glass.aiff 2>/dev/null

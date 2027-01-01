#!/usr/bin/env bash
# B2B 網站（munea-b2b.vercel.app）唯一發佈工具（2026-12-02）。
#
# 為什麼有這支：發佈方法以前只寫在筆記裡，被改寫、推翻過好幾次；從舊資料夾發佈
# （主 checkout 的 munea-b2b/、.b2b-deploy-768/、.worktrees/*/munea-b2b/）會讓 11/5 已拿掉的
# call.html 和會自動開機器的 api/call-key.js 默默復活。這支把正確做法寫死：
#   一律從 origin/main 匯出到全新空資料夾 → 擋禁止復活的檔 → 跟線上比對 → 發佈 → 驗收。
#
# 用法：
#   bash scripts/deploy-b2b.sh            # 預演：匯出＋檢查＋跟線上比，不發佈
#   bash scripts/deploy-b2b.sh --prod     # 真的發佈到正式網址並驗收
# 需要：git、curl、md5sum、vercel CLI（--prod 才需要）；Vercel 專案連結檔
#   預設讀 <主 checkout>/munea-b2b/.vercel/project.json，可用 MUNEA_B2B_VERCEL_PROJECT 指定別的路徑。
set -euo pipefail

SITE="${MUNEA_B2B_SITE:-https://munea-b2b.vercel.app}"
MODE="${1:-dry-run}"
case "$MODE" in dry-run|--prod) ;; *) echo "用法：bash scripts/deploy-b2b.sh [--prod]"; exit 2 ;; esac

ROOT="$(git rev-parse --show-toplevel)"
MAIN_CHECKOUT="$(cd "$(git rev-parse --git-common-dir)/.." && pwd)"
PROJECT_JSON="${MUNEA_B2B_VERCEL_PROJECT:-$MAIN_CHECKOUT/munea-b2b/.vercel/project.json}"
PAGES=("" "en/" "ja/" "es/")
FORBIDDEN=("call.html" "api/call-key.js")

git -C "$ROOT" fetch -q origin main
REV="$(git -C "$ROOT" rev-parse --short origin/main)"
OUT="$(mktemp -d)"
git -C "$ROOT" archive origin/main munea-b2b | tar -x -C "$OUT"
SRC="$OUT/munea-b2b"
echo "① 已從 origin/main（$REV）匯出到 $SRC"

for f in "${FORBIDDEN[@]}"; do
  if [ -e "$SRC/$f" ]; then echo "⛔ 主線裡出現已禁止的 $f——先查是誰加回來的，不發佈"; exit 1; fi
done
echo "② 禁止復活的檔案不在（${FORBIDDEN[*]}）"

if [ -f "$ROOT/package.json" ] && command -v node >/dev/null 2>&1 && [ -d "$ROOT/node_modules" ]; then
  (cd "$ROOT" && node scripts/test-b2b-i18n.js >/dev/null && node munea-b2b/test-static.mjs >/dev/null) \
    && echo "③ 四語文案守門通過" || { echo "⛔ 四語文案守門沒過"; exit 1; }
else
  echo "③（略過文案守門：這個資料夾沒有 node_modules）"
fi

echo "④ 跟線上比（只該差這次要改的行）："
for p in "${PAGES[@]}"; do
  live="$(curl -fsSL --max-time 20 "$SITE/${p}?cb=$RANDOM$RANDOM" || true)"
  changed="$(diff <(printf '%s\n' "$live") "$SRC/${p}index.html" | grep -c '^[<>]' || true)"
  echo "   /${p}：$changed 行不同"
done

if [ "$MODE" != "--prod" ]; then
  echo "預演結束，沒有發佈。要發佈：bash scripts/deploy-b2b.sh --prod"
  exit 0
fi

[ -f "$PROJECT_JSON" ] || { echo "⛔ 找不到 Vercel 專案連結檔 $PROJECT_JSON"; exit 1; }
mkdir -p "$SRC/.vercel" && cp "$PROJECT_JSON" "$SRC/.vercel/project.json"
vercel deploy --prod --yes --cwd "$SRC"

echo "⑤ 發佈後驗收："
fail=0
for p in "${PAGES[@]}"; do
  b="$(md5sum < "$SRC/${p}index.html" | cut -d' ' -f1)"
  # 發佈完正式網址要幾秒才切到新版（2026-12-23 太早比、誤判成沒上去）：最多等 60 秒
  for _ in $(seq 1 12); do
    a="$(curl -fsSL --max-time 20 "$SITE/${p}?cb=$RANDOM$RANDOM" | md5sum | cut -d' ' -f1 || true)"
    [ "$a" = "$b" ] && break
    sleep 5
  done
  [ "$a" = "$b" ] && echo "   /${p} 跟主線一致" || { echo "   ✗ /${p} 跟主線不一致"; fail=1; }
done
code="$(curl -s -o /dev/null -w '%{http_code}' "$SITE/api/call-key")"
[ "$code" = "404" ] && echo "   /api/call-key 404（沒復活）" || { echo "   ✗ /api/call-key 回 $code"; fail=1; }
code="$(curl -s -o /dev/null -w '%{http_code}' "$SITE/call.html")"
case "$code" in 30[1278]) echo "   /call.html $code 導回首頁" ;; *) echo "   ✗ /call.html 回 $code"; fail=1 ;; esac
bad=0
while IFS= read -r f; do
  c="$(curl -s -o /dev/null -w '%{http_code}' "$SITE/${f#"$SRC"/}")"
  [ "$c" = "200" ] || { echo "   ✗ ${f#"$SRC"/} 回 $c"; bad=1; }
done < <(find "$SRC/assets" -type f)
[ "$bad" = 0 ] && echo "   素材 $(find "$SRC/assets" -type f | wc -l) 個都 200" || fail=1
[ "$fail" = 0 ] && echo "✅ 發佈並驗收通過（origin/main $REV）" || { echo "⛔ 驗收沒過：用 vercel rollback 退回上一版"; exit 1; }

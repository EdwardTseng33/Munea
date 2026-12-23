#!/usr/bin/env bash
# 沐寧 · staging canary 部署（安全閘 1/2）—— 新版先不接 staging 預設流量
# 用法：bash deploy/cloudrun/canary-deploy.sh brain   （或 voice）
#
# 服務角色以 deploy/cloudrun/SERVICE-TOPOLOGY.md 為準：
#   munea-brain-staging / munea-voice-staging = staging（開發包、預演、真人驗證）
#   munea-brain / munea-voice                 = production（App Store 包預設）
set -euo pipefail
cd "$(dirname "$0")/../.."
REGION="asia-east1"
PROJECT="${MUNEA_GCP_PROJECT:-gen-lang-client-0229303523}"
# 2026-07-16 事故夜鐵律（STATUS 102 號⑤）：預設 0＝雙門（有證驗證、沒證走通行碼薄門）。
# 現役 App（含 Edward 開發包）走薄門直連；改回 1（一律要證）的時機＝App 全面走總機
# 領證的包出貨且真人驗過、Edward 拍板後。7/16 18:04 事故＝部署時吃到舊預設 1、薄門被焊死。
VOICE_CALL_CONTROL_REQUIRED="${MUNEA_VOICE_CALL_CONTROL_REQUIRED:-0}"
case "$VOICE_CALL_CONTROL_REQUIRED" in
  0|1) ;;
  *) echo "⛔ MUNEA_VOICE_CALL_CONTROL_REQUIRED 只能是 0 或 1"; exit 1 ;;
esac
VOICE_ALLOW_LEGACY_LOCALE_CONTEXT="${MUNEA_VOICE_ALLOW_LEGACY_LOCALE_CONTEXT:-1}"
case "$VOICE_ALLOW_LEGACY_LOCALE_CONTEXT" in
  0|1) ;;
  *) echo "⛔ MUNEA_VOICE_ALLOW_LEGACY_LOCALE_CONTEXT 只能是 0 或 1"; exit 1 ;;
esac
if [ "$VOICE_ALLOW_LEGACY_LOCALE_CONTEXT" = "0" ] && [ "$VOICE_CALL_CONTROL_REQUIRED" != "1" ]; then
  echo "⛔ strict LocaleContext canary 必須同時設定 MUNEA_VOICE_CALL_CONTROL_REQUIRED=1"
  echo "   否則無 token 的薄門直連仍可繞過可信 locale_context。"
  exit 1
fi
if [ "$VOICE_ALLOW_LEGACY_LOCALE_CONTEXT" = "0" ]; then
  VOICE_LOCALE_MODE="strict"
else
  VOICE_LOCALE_MODE="compatibility"
fi

resolve_gcloud() {
  if command -v gcloud >/dev/null 2>&1; then
    GCLOUD=(gcloud)
  elif command -v gcloud.cmd >/dev/null 2>&1; then
    GCLOUD=(cmd //c gcloud.cmd)
  else
    echo "⛔ 找不到 gcloud；請先將 Google Cloud SDK 加入 PATH"
    exit 1
  fi
}

gcloud_run() {
  "${GCLOUD[@]}" "$@"
}

resolve_gcloud

WHAT="${1:-}"
# 語音模型（2026-11-13 立、2026-12-02 改）：第二個參數可選 31｜38，不給＝38。
# 11/16 起正式已是 3.8；以前不給＝31，忘了帶參數就會悄悄退回舊模型（只靠筆記提醒擋不住）。
# 3.1 最早 2026-11-17 被 Google 關閉，換 3.8 用這個參數明確切，不靠環境變數夾帶。
# 2026-12-15：加 4＝gemini-4-live（3.8 的官方接替者、同價）。
# 2026-12-16：正式線 12/15 20:35 已切到 4（Edward「開始換吧」），預設跟著改成 4——
#   跟 12/02 同一個教訓：預設值要等於正式線在跑的模型，不然忘了帶參數就悄悄退回舊模型。
#   要退回 3.8 請明確帶 38。
VOICE_ENGINE="${2:-4}"
case "$VOICE_ENGINE" in
  31|38|4) ;;
  *) echo "⛔ 語音模型參數只能是 31、38 或 4"; exit 1 ;;
esac
# 試聽開關（2026-12-04）：第三個參數可選 agent｜server｜agent-server，不給＝兩個都清空
#   （現行說明書；查詢方式回到服務上原本的 MUNEA_VOICE_LIVE_LOOKUP 設定——有設 1 就是她自己查，沒設就是不查）。
#   agent＝新版三層說明書（只繁中）；server＝系統代查。只有測試機有；prod-deploy.sh 沒有這個參數。
# 每次部署都把兩個值明講出來（不給就寫成空白），不讓上一版的設定黏在服務上、悄悄帶到下一版。
VOICE_TRIAL="${3:-}"
case "$VOICE_TRIAL" in
  "")           VOICE_PROMPT_STYLE="";      VOICE_SEARCH_MODE="" ;;
  agent)        VOICE_PROMPT_STYLE="agent"; VOICE_SEARCH_MODE="" ;;
  server)       VOICE_PROMPT_STYLE="";      VOICE_SEARCH_MODE="server" ;;
  agent-server) VOICE_PROMPT_STYLE="agent"; VOICE_SEARCH_MODE="server" ;;
  *) echo "⛔ 試聽開關只能是 agent、server、agent-server，或不給"; exit 1 ;;
esac
# 寧寧試聽聲音（2026-12-18 Edward 要換更有磁性溫和的女聲，選「三個都試聽」）：
#   用環境變數帶聲音名，例：MUNEA_NINGNING_VOICE=Sulafat bash deploy/cloudrun/canary-deploy.sh voice 4
#   不給＝空白＝寧寧照用 characters.json 的預設 Despina。只有測試機有；正式機一律清成空白。
#   每次部署都明講這個值，不讓上一輪試聽的聲音黏在服務上。名字打錯直接擋下，免得以為在聽新聲音其實是預設。
NINGNING_VOICE="${MUNEA_NINGNING_VOICE:-}"
case "$NINGNING_VOICE" in
  ""|Achernar|Aoede|Autonoe|Callirrhoe|Despina|Erinome|Gacrux|Kore|Laomedeia|Leda|Pulcherrima|Sulafat|Vindemiatrix|Zephyr) ;;
  *) echo "⛔ MUNEA_NINGNING_VOICE 只能是官方女聲（例：Sulafat、Gacrux、Vindemiatrix），或不給"; exit 1 ;;
esac
case "$WHAT" in
  brain) SVC="munea-brain-staging" ;;
  voice) SVC="munea-voice-staging" ;;
  *) echo "用法：bash deploy/cloudrun/canary-deploy.sh brain|voice [4|38|31] [agent|server|agent-server]"; exit 1 ;;
esac

# 薄門通行碼：App 帶這把碼才進得來門
KEY="${MUNEA_APP_KEY:-}"
if [ -z "$KEY" ] && [ -f deploy/.munea-app-key ]; then
  KEY=$(cat deploy/.munea-app-key)
fi
[ -n "$KEY" ] || { echo "⛔ 找不到 MUNEA_APP_KEY 或 deploy/.munea-app-key——薄門沒鑰匙不准部署"; exit 1; }

echo "== 更新前快照（回滾用）=="
gcloud_run run revisions list --service "$SVC" --region "$REGION" --project "$PROJECT" --limit=1 --format="value(name)" || true

echo "== 只打包 committed 程式碼（git archive HEAD）=="
echo "   不用『--source .』——工作目錄裡有別的 agent 正在動的未提交檔（例：web/app.js），"
echo "   直接打包會把半成品一起送上雲、混淆這次要測的東西。"
TMP=$(mktemp -d)
RELEASE_COMMIT="$(git rev-parse HEAD)"
git archive --format=tar "$RELEASE_COMMIT" | tar -x -C "$TMP"
RELEASE_VERSION=$(node -p "require(process.argv[1]).version" "$TMP/package.json")
[[ "$RELEASE_COMMIT" =~ ^[0-9a-fA-F]{40,64}$ ]] || { echo "⛔ 無效的 release commit"; exit 1; }
[[ "$RELEASE_VERSION" =~ ^[A-Za-z0-9][A-Za-z0-9._+-]{0,127}$ ]] || { echo "⛔ 無效的 release version"; exit 1; }
echo "   打包來源：${RELEASE_COMMIT:0:12} · v${RELEASE_VERSION} · $(git log -1 --format=%s "$RELEASE_COMMIT")"

TAG="stg-$(date +%m%d-%H%M%S)-${RELEASE_COMMIT:0:7}"

# ⚠ env-drop 地雷（2026-07-12 踩過、memory: deploy-env-drop-gotcha）：
#   一定要用 --update-env-vars / --update-secrets（合併），不要用 --set-env-vars / --set-secrets
#   （那兩個是「先清空全部、再設」——只帶一兩個值會把其餘 env/secrets 全洗掉，服務會壞）。
if [ "$WHAT" = "brain" ]; then
  echo "== 部署 ${SVC}（管家腦・--no-traffic + --tag=${TAG}，不影響 staging 預設流量）=="
  gcloud_run run deploy "$SVC" --source "$TMP" --clear-base-image --region "$REGION" --project "$PROJECT" \
    --no-traffic --tag "$TAG" \
    --update-secrets "GEMINI_API_KEY=munea-gemini-key-staging:latest,SUPABASE_SERVICE_ROLE_KEY=munea-supabase-service-staging:latest,MUNEA_ADMIN_API_TOKEN=munea-admin-token-staging:latest,MUNEA_ADMIN_PASSWORD=munea-admin-password:latest,MUNEA_VOICE_BRAIN_SECRET=munea-voice-brain-secret:latest,MUNEA_APNS_PRIVATE_KEY=munea-apns-private-key:latest,MUNEA_GATEWAY_ADMIN_KEY=munea-gateway-admin-key:latest" \
    --update-env-vars "^|^MUNEA_APP_KEY=$KEY|MUNEA_APNS_KEY_ID=59QVAHNMZP|MUNEA_APNS_TEAM_ID=V77L5245MR|MUNEA_FCM_PROJECT_ID=$PROJECT|MUNEA_DATABASE_PROVIDER=supabase|MUNEA_ENV_NAME=staging|MUNEA_RELEASE_VERSION=$RELEASE_VERSION|MUNEA_RELEASE_COMMIT=$RELEASE_COMMIT|MUNEA_REQUIRE_AUTH=1|MUNEA_ENABLE_DEV_AUTH_BYPASS=false|MUNEA_ADMIN_EMAIL=edwardt0303@gmail.com|MUNEA_CALL_CONTROL_URL=https://munea-call-control-fiu65jd4da-de.a.run.app|SUPABASE_URL=https://fespbkdwafueyonppzwq.supabase.co|SUPABASE_PUBLISHABLE_KEY=sb_publishable_fP-PoA531waoIOmxl8tsWg_kCeZQD0e|MUNEA_SUPABASE_ACCOUNT_ID=11111111-1111-4111-8111-111111111111|MUNEA_SUPABASE_PERSON_ID=22222222-2222-4222-8222-222222222222|MUNEA_SUPABASE_FAMILY_GROUP_ID=33333333-3333-4333-8333-333333333333" \
    --memory 1Gi --min-instances 0 --max-instances 2 --concurrency 40 --allow-unauthenticated --quiet
else
  echo "== 部署 ${SVC}（語音橋・--no-traffic + --tag=${TAG}，不影響 staging 預設流量）=="
  gcloud_run run deploy "$SVC" --source "$TMP" --clear-base-image --region "$REGION" --project "$PROJECT" \
    --no-traffic --tag "$TAG" \
    --update-secrets "GEMINI_API_KEY=munea-gemini-key-staging:latest,MUNEA_GATEWAY_ADMIN_KEY=munea-gateway-admin-key:latest,MUNEA_CALL_TOKEN_SECRET=munea-call-token-secret:latest,MUNEA_VOICE_BRAIN_SECRET=munea-voice-brain-secret:latest" \
    --remove-env-vars "MUNEA_VOICE_EXPLICIT_TURN_TAIL_MS,MUNEA_VERTEX_LOCATION,MUNEA_VOICE_MODEL_OVERRIDE" \
    --update-env-vars "MUNEA_SERVICE=voice,MUNEA_APP_KEY=$KEY,MUNEA_ENV_NAME=staging,MUNEA_RELEASE_VERSION=$RELEASE_VERSION,MUNEA_RELEASE_COMMIT=$RELEASE_COMMIT,MUNEA_CALL_CONTROL_URL=https://munea-call-control-fiu65jd4da-de.a.run.app,MUNEA_CALL_CONTROL_REQUIRED=$VOICE_CALL_CONTROL_REQUIRED,MUNEA_CALL_PROTOCOL_REQUIRED=3,MUNEA_VOICE_FACE_DIRECT=1,MUNEA_VOICE_ALLOW_LEGACY_LOCALE_CONTEXT=$VOICE_ALLOW_LEGACY_LOCALE_CONTEXT,MUNEA_VOICE_ENGINE=$VOICE_ENGINE,MUNEA_VOICE_SHARD_ID=gemini-live-asia-east1-01,MUNEA_BRAIN_INTERNAL_URL=https://munea-brain-staging-fiu65jd4da-de.a.run.app,MUNEA_VOICE_PROMPT_STYLE=$VOICE_PROMPT_STYLE,MUNEA_VOICE_SEARCH_MODE=$VOICE_SEARCH_MODE,MUNEA_NINGNING_VOICE=$NINGNING_VOICE" \
    --timeout 3600 --session-affinity --memory 1Gi --min-instances 0 --max-instances 2 --concurrency 20 \
    --allow-unauthenticated --quiet
fi

rm -rf "$TMP"

echo
if [ "$WHAT" = "voice" ]; then
  echo "== 寧寧聲音：${NINGNING_VOICE:-Despina（預設）} =="
fi
echo "== 新版測試網址（帶 tag、不影響 staging 預設流量）=="
gcloud_run run services describe "$SVC" --region "$REGION" --project "$PROJECT" --format="value(status.traffic)"
echo
echo "測試網址（規則：https://<tag>---<服務網域>）："
DOMAIN=$(gcloud_run run services describe "$SVC" --region "$REGION" --project "$PROJECT" --format="value(status.url)" | sed 's#https://##')
echo "  https://${TAG}---${DOMAIN}"
echo
echo "== 自動驗證 0% canary（不切 staging 預設流量）=="
VERIFY_LOCALE_MODE=""
if [ "$WHAT" = "voice" ]; then
  VERIFY_LOCALE_MODE="$VOICE_LOCALE_MODE"
fi
bash deploy/cloudrun/canary-verify.sh \
  "$WHAT" "$TAG" staging "$RELEASE_VERSION" "$RELEASE_COMMIT" \
  "$VERIFY_LOCALE_MODE"
echo
if [ "$WHAT" = "voice" ] && [ "$VOICE_LOCALE_MODE" = "strict" ]; then
  echo "strict LocaleContext canary 僅供 0% 驗收；promote.sh 會拒絕切流量。"
  echo "完成 exact-build App E2E 並更新發布證據前，不得把 strict revision 升成 staging 預設。"
else
  echo "真人測過 OK 後，只能用這組 exact release 證據切 staging 流量："
  echo "  bash deploy/cloudrun/promote.sh staging $WHAT $TAG $RELEASE_VERSION $RELEASE_COMMIT"
  echo "不 OK：什麼都不用做——沒 promote 就沒切流量，staging 預設版完全沒被動到。"
fi

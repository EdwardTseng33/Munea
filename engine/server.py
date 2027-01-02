#!/usr/bin/env python3
"""
沐寧 Munea · 本機 App 伺服器 — 跑真的 App（web/）＋ 接真的角色腦。
  GET  /                     → web/index.html（完整 App）
  GET  /<path>               → web/ 底下的靜態檔（js / css / 圖）
  POST /open  {char}         → 該角色「主動先開口」＋語音
  POST /chat  {history,char} → 該角色帶記憶回話＋語音
  POST /voice-session        → 回傳目前語音 provider 能力；之後接即時語音 session
  POST /companion-profile    → 讀寫陪伴角色 templateId/displayName
用法：GEMINI_API_KEY="..." py server.py  → 瀏覽器開 http://localhost:8200
"""
import os, sys, json, base64, io, wave, time, posixpath, threading, logging, hmac, hashlib, contextvars, contextlib, functools, calendar
import gzip
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timedelta, timezone
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from env_loader import load_engine_env
load_engine_env()
from service_metadata import build_service_metadata
from admin_data_quality import admin_contract_response, latest_record_timestamp, record_admin_data_source
import chat_engine as eng
import ai_health
import gemini_models
import text_selftest
import cloud_resync
import clinic_visits
import health_followup
import health_kb
import health_selector
import visit_summary
import care_week
import call_terms
import memory_pack
import localization
import supabase_adapter
import enterprise_seats
import enterprise_billing
import org_portal
import org_api
import org_alerts
import model_router
import notify
import apple_store
import google_play_store
import purchase_records
import credit_allowance
import notification_service
import apns_service
import fcm_service
import web_surface
from google.genai import types

if not os.environ.get("GEMINI_API_KEY"):
    sys.exit("需要 GEMINI_API_KEY")

HERE = os.path.dirname(os.path.abspath(__file__))
WEB_DIR = os.path.normpath(os.path.join(HERE, "..", "web"))
BRAIN_RELEASE_METADATA = build_service_metadata("munea-brain")
DEFAULT_CHAR = "寧寧"
COMPANION_PROFILE_PATH = os.environ.get("MUNEA_COMPANION_PROFILE_PATH") or os.path.join(HERE, "companion_profile.json")
# Backlog（沙利曼 Gate 5 2026-07-24 二輪抓到，先記不實作）：這支本機 JSON fallback 檔跟
# companion_profile.json 同款式，是「單一租戶開發模式」的共用檔案，非雲端環境下所有使用者
# 會寫進同一份檔案、後寫覆蓋先寫。正式機（MUNEA_DATABASE_PROVIDER=supabase 且已配置）不受影響
# ——雲端路徑一律走 persons 表、per-person 隔離；只有本機/開發模式沒接雲端時才會退到這裡。
# 之後如需真正多人本機開發（而非單租戶 demo），應改成 per-person 檔名或直接停寫。
PERSON_PROFILE_PATH = os.environ.get("MUNEA_PERSON_PROFILE_PATH") or os.path.join(HERE, "person_profile.json")
APP_PROFILE_STORE_PATH = os.environ.get("MUNEA_APP_PROFILE_STORE_PATH") or os.path.join(HERE, "app_profile_store.json")
BILLING_STORE_PATH = os.environ.get("MUNEA_BILLING_STORE_PATH") or os.path.join(HERE, "billing_store.json")
CREDITS_STORE_PATH = os.environ.get("MUNEA_CREDITS_STORE_PATH") or os.path.join(HERE, "credits_store.json")
# JSON 後備模式（沒有 Supabase）才用：其他帳號的錢包與家人圈連結，讓家人圈共用分鐘在本機也跑得到。
FAMILY_CREDIT_SHARE_PATH = os.environ.get("MUNEA_FAMILY_CREDIT_SHARE_PATH") or os.path.join(HERE, "family_credit_share_store.json")
FAMILY_STATE_STORE_PATH = os.environ.get("MUNEA_FAMILY_STATE_STORE_PATH") or os.path.join(HERE, "family_state_store.json")
FAMILY_ACTIVITIES_PATH = os.environ.get("MUNEA_FAMILY_ACTIVITIES_PATH") or os.path.join(HERE, "family_activities.json")
FAMILY_INVITATIONS_PATH = os.environ.get("MUNEA_FAMILY_INVITATIONS_PATH") or os.path.join(HERE, "family_invitations.json")
FAMILY_RELAYS_PATH = os.environ.get("MUNEA_FAMILY_RELAYS_PATH") or os.path.join(HERE, "family_relay_messages.json")
PUSH_DEVICES_PATH = os.environ.get("MUNEA_PUSH_DEVICES_PATH") or os.path.join(HERE, "push_devices.json")
NOTIFICATION_EVENTS_PATH = os.environ.get("MUNEA_NOTIFICATION_EVENTS_PATH") or os.path.join(HERE, "notification_events.json")
NOTIFICATION_DELIVERIES_PATH = os.environ.get("MUNEA_NOTIFICATION_DELIVERIES_PATH") or os.path.join(HERE, "notification_deliveries.json")
CONSENT_RECORDS_PATH = os.environ.get("MUNEA_CONSENT_RECORDS_PATH") or os.path.join(HERE, "consent_records.json")
PRIVACY_REQUESTS_PATH = os.environ.get("MUNEA_PRIVACY_REQUESTS_PATH") or os.path.join(HERE, "privacy_requests.json")
PRODUCT_EVENTS_PATH = os.environ.get("MUNEA_PRODUCT_EVENTS_PATH") or os.path.join(HERE, "product_events.json")
AUDIT_EVENTS_STORE_PATH = os.environ.get("MUNEA_AUDIT_EVENTS_STORE_PATH") or os.path.join(HERE, "audit_events_store.json")
MEMORY_ITEMS_PATH = os.environ.get("MUNEA_MEMORY_ITEMS_PATH") or os.path.join(HERE, "memory_items.json")
CONVERSATION_SUMMARIES_PATH = os.environ.get("MUNEA_CONVERSATION_SUMMARIES_PATH") or os.path.join(HERE, "conversation_summaries.json")
PERCEPTION_SNAPSHOTS_PATH = os.environ.get("MUNEA_PERCEPTION_SNAPSHOTS_PATH") or os.path.join(HERE, "perception_snapshots.json")
RELATIONSHIP_STATES_PATH = os.environ.get("MUNEA_RELATIONSHIP_STATES_PATH") or os.path.join(HERE, "companion_relationship_states.json")
NOTIFICATION_SETTINGS_PATH = os.environ.get("MUNEA_NOTIFICATION_SETTINGS_PATH") or os.path.join(HERE, "notification_settings.json")
FEEDBACK_PATH = os.environ.get("MUNEA_FEEDBACK_PATH") or os.path.join(HERE, "feedback_store.json")
# 本來就要跨帳號看的（家人之間、背景送通知、後台）：每一條讀取都自己核對是誰的，不分檔
CROSS_ACCOUNT_STORE_PATHS = {
    FAMILY_STATE_STORE_PATH, FAMILY_INVITATIONS_PATH, FAMILY_RELAYS_PATH, PUSH_DEVICES_PATH,
    NOTIFICATION_EVENTS_PATH, NOTIFICATION_DELIVERIES_PATH, NOTIFICATION_SETTINGS_PATH,
    AUDIT_EVENTS_STORE_PATH, FEEDBACK_PATH,
}
# App 會直接拿來顯示、或以為已經存好的接口：這次請求碰到資料庫連不上就老實回 503，
# 不要回一份空的（付費的人會看到免費版），也不要說存好了
CLOUD_REQUIRED_PATHS = {
    "/app-profile", "/care-schedule", "/companion-profile", "/consent-records", "/conversation-summary",
    "/credits/balance", "/entitlements", "/family-members", "/family/activity", "/family/state",
    "/medication-doses", "/person-profile", "/purchases/history", "/routine-reminders",
}
# 主要照護對象編號：雲端模式用資料櫃的正式編號（環境變數）、本機示範照舊（7/9 hotfix：帶錯編號會讓資料櫃拒收）
PRIMARY_CARE_RECIPIENT_ID = os.environ.get("MUNEA_SUPABASE_PERSON_ID") or "local-person-self"
MAX_JSON_BODY_BYTES = 1_000_000
MAX_AUDIO_NOTE_BYTES = 12_000_000

def client_ip_from_headers(headers, fallback_addr=None):
    """從請求頭算出『這個人真正的來源 IP』，給登入/邀請碼防猜計數用。

    Cloud Run 前面是 Google Front End（GFE）：GFE 收到請求後一定會把自己
    量到的真實來源 IP 補在 X-Forwarded-For 的『最後一個』欄位；呼叫端自己
    想塞什麼值只擠得進前面幾格。原本取第一個值＝完全讓對方說了算，
    防猜計數等於沒上鎖（每次換一個假 IP 就重新歸零）。
    本機沒有 GFE 轉發時 X-Forwarded-For 是空的，退回連線本身的位址。"""
    headers = headers or {}
    xff = headers.get("X-Forwarded-For") or headers.get("x-forwarded-for") or ""
    if xff:
        parts = [p.strip() for p in str(xff).split(",") if p.strip()]
        if parts:
            return parts[-1]
    return fallback_addr or ""


# 邀請碼防爆破（P0-3）：同來源猜錯太多次就暫時擋。記憶體、只計失敗、成功不算。
_INVITE_ATTEMPTS = {}
_INVITE_ATTEMPTS_LOCK = threading.Lock()
INVITE_MAX_FAILS = 10          # 視窗內最多猜錯次數
INVITE_FAIL_WINDOW = 600       # 視窗秒數（10 分鐘）

INVITE_MAX_FAILS_PER_DAY = 30  # 同一個帳號一天最多猜錯次數：換網路來源也躲不掉
_INVITE_DAY = 86400


def _invite_attempt_blocked(key, now):
    fails = _INVITE_ATTEMPTS.get(key, [])
    recent = sum(1 for t in fails if now - t < INVITE_FAIL_WINDOW)
    return recent >= INVITE_MAX_FAILS or (key.startswith("user:") and len(fails) >= INVITE_MAX_FAILS_PER_DAY)


def invite_rate_limited(client_ip, auth_user_id=""):
    now = time.time()
    keys = [k for k in (client_ip, auth_user_id and "user:" + auth_user_id) if k]
    with _INVITE_ATTEMPTS_LOCK:
        for key in keys:
            _INVITE_ATTEMPTS[key] = [t for t in _INVITE_ATTEMPTS.get(key, []) if now - t < _INVITE_DAY]
        return any(_invite_attempt_blocked(key, now) for key in keys)


def record_invite_failure(client_ip, auth_user_id=""):
    now = time.time()
    with _INVITE_ATTEMPTS_LOCK:
        for key in (client_ip, auth_user_id and "user:" + auth_user_id):
            if key:
                _INVITE_ATTEMPTS[key] = [t for t in _INVITE_ATTEMPTS.get(key, []) if now - t < _INVITE_DAY] + [now]

# 機構席次開通碼防猜（2026-11-17）：碼只有 8 位數字，安全靠「要先登入＋猜錯就鎖」。
# 同一個登入帳號 10 分鐘內錯 5 次、或同一個來源 IP 錯 20 次（機構現場很多長輩共用一條
# Wi-Fi，IP 的門檻放寬）就暫時擋。記憶體、只計失敗、成功不算——跟邀請碼同一套、獨立計數。
_SEAT_CODE_ATTEMPTS = {}
_SEAT_CODE_ATTEMPTS_LOCK = threading.Lock()
SEAT_CODE_FAIL_WINDOW = 600
SEAT_CODE_MAX_FAILS_PER_USER = 5
SEAT_CODE_MAX_FAILS_PER_IP = 20


def _seat_code_limit_for(key):
    return SEAT_CODE_MAX_FAILS_PER_IP if str(key).startswith("ip:") else SEAT_CODE_MAX_FAILS_PER_USER


def seat_code_rate_limited(keys, now=None):
    now = time.time() if now is None else now
    with _SEAT_CODE_ATTEMPTS_LOCK:
        for key in [k for k in (keys or []) if k]:
            fails = [t for t in _SEAT_CODE_ATTEMPTS.get(key, []) if now - t < SEAT_CODE_FAIL_WINDOW]
            _SEAT_CODE_ATTEMPTS[key] = fails
            if len(fails) >= _seat_code_limit_for(key):
                return True
    return False


def record_seat_code_failure(keys, now=None):
    now = time.time() if now is None else now
    with _SEAT_CODE_ATTEMPTS_LOCK:
        for key in [k for k in (keys or []) if k]:
            fails = [t for t in _SEAT_CODE_ATTEMPTS.get(key, []) if now - t < SEAT_CODE_FAIL_WINDOW]
            fails.append(now)
            _SEAT_CODE_ATTEMPTS[key] = fails


# 後台登入防爆破：帳密輸錯太多次就暫時擋（跟邀請碼同一套邏輯、獨立計數）。
_LOGIN_ATTEMPTS = {}
_LOGIN_ATTEMPTS_LOCK = threading.Lock()
LOGIN_MAX_FAILS = 8            # 視窗內最多錯幾次
LOGIN_FAIL_WINDOW = 600       # 視窗秒數（10 分鐘）

def login_rate_limited(client_ip):
    if not client_ip:
        return False
    now = time.time()
    with _LOGIN_ATTEMPTS_LOCK:
        fails = [t for t in _LOGIN_ATTEMPTS.get(client_ip, []) if now - t < LOGIN_FAIL_WINDOW]
        _LOGIN_ATTEMPTS[client_ip] = fails
        return len(fails) >= LOGIN_MAX_FAILS

def record_login_failure(client_ip):
    if not client_ip:
        return
    now = time.time()
    with _LOGIN_ATTEMPTS_LOCK:
        fails = [t for t in _LOGIN_ATTEMPTS.get(client_ip, []) if now - t < LOGIN_FAIL_WINDOW]
        fails.append(now)
        _LOGIN_ATTEMPTS[client_ip] = fails

# AI 端點限流（上線護欄 · 7/16）：聊天/語音/記憶/感知這些每一下都燒 AI 費用的入口，
# 加「同一個人對同一條端點、每分鐘上限」。App key 是全 App 共用的一把鑰匙、CORS 擋不住
# 非瀏覽器客戶端——沒有這道閘＝拿到鑰匙的人可以無限灌爆 LLM 帳單。
# 已驗證用戶以 authUserId 計、未驗證（本機/示範模式）退回來源 IP 計。
AI_RATE_LIMITED_PATHS = {
    "/open",
    "/chat",
    "/voice-note",
    "/persona/context",
    "/memory/extract",
    "/memory/retrieve",
    "/conversation-summary",
    "/butler/post-turn",
    "/guardian/evaluate",
    "/perception/topic-plan",
    "/perception/snapshot",
    "/proactive/opening",
    "/quiz-questions",   # 一次出 10 題＝一次 LLM 呼叫，沒閘的話有人狂建活動就狂燒
}
AI_RATE_WINDOW = 60            # 滑動視窗秒數
AI_RATE_DEFAULT_LIMIT = 60     # 視窗內同一 actor 對同一端點的次數上限
_AI_RATE_HITS = {}
_AI_RATE_LOCK = threading.Lock()
_AI_RATE_PRUNE_THRESHOLD = 5000


def ai_rate_limit_enabled():
    return str(os.environ.get("MUNEA_AI_RATE_LIMIT_ENABLED", "1")).strip().lower() not in {"0", "false", "no", "off"}


def ai_rate_limit_per_minute():
    raw = os.environ.get("MUNEA_AI_RATE_LIMIT_PER_MINUTE", "")
    try:
        value = int(raw)
    except (TypeError, ValueError):
        value = AI_RATE_DEFAULT_LIMIT
    return max(1, value) if value else AI_RATE_DEFAULT_LIMIT


def ai_rate_limited(actor_key, path, now=None):
    """視窗內超額回 (True, 建議等待秒數)，否則記一筆並回 (False, 0)。"""
    if not ai_rate_limit_enabled() or not actor_key:
        return False, 0
    now = time.time() if now is None else now
    limit = ai_rate_limit_per_minute()
    bucket = f"{actor_key}|{path}"
    with _AI_RATE_LOCK:
        if len(_AI_RATE_HITS) > _AI_RATE_PRUNE_THRESHOLD:
            for key in [k for k, hits in _AI_RATE_HITS.items() if not hits or now - hits[-1] >= AI_RATE_WINDOW]:
                _AI_RATE_HITS.pop(key, None)
        hits = [t for t in _AI_RATE_HITS.get(bucket, []) if now - t < AI_RATE_WINDOW]
        if len(hits) >= limit:
            _AI_RATE_HITS[bucket] = hits
            return True, max(1, int(AI_RATE_WINDOW - (now - hits[0])) + 1)
        hits.append(now)
        _AI_RATE_HITS[bucket] = hits
        return False, 0

ALLOWED_AUDIO_MIMES = {"audio/webm", "audio/mp4", "audio/mpeg", "audio/wav", "audio/x-wav"}
AVATAR_ENGINE_MODES = {"static-css", "2d-viseme", "ditto", "liveavatar"}
PREMIUM_AVATAR_MODES = {"ditto", "liveavatar"}
MEANINGFUL_EVENT_NAMES = {
    "routine_reminder_completed",
    "family_interaction_sent",
    "family_message_sent",
    "family_message_viewed",
    "family_dashboard_viewed",
    "activity_created",
    "avatar_session_completed",
    "companion_summary_created",
}
# 家庭圈健康度：家人「看過」的訊號（跟 product_events 的 eventName 對應，不含長輩自己的動作）
FAMILY_ENGAGEMENT_EVENT_NAMES = ("family_dashboard_viewed", "family_message_viewed")
AVATAR_MODE_ALIASES = {
    "static": "static-css",
    "css": "static-css",
    "2d": "2d-viseme",
    "viseme": "2d-viseme",
    "live": "liveavatar",
    "live-avatar": "liveavatar",
}
COMPANION_TEMPLATES = {
    "nening-real-female": {"defaultName": "寧寧", "backendChar": "寧寧"},
    "mumu-flat-male": {"defaultName": "沐沐", "backendChar": "沐沐"},
    "companion-real-male": {"defaultName": "阿宏", "backendChar": "阿宏"},
    "munea-2d-xiaoyun": {"defaultName": "小昀", "backendChar": "小昀"},
    "munea-2d-ayuan": {"defaultName": "阿原", "backendChar": "阿原"},
    "munea-2d-mimi": {"defaultName": "咪咪", "backendChar": "咪咪"},
    "munea-2d-wangcai": {"defaultName": "旺財", "backendChar": "旺財"},
}
COMPANION_ALIASES = {
    "real-f": "nening-real-female",
    "real-m": "companion-real-male",
    "flat-m": "mumu-flat-male",
    "toon-f": "munea-2d-xiaoyun",
    "toon-m": "munea-2d-ayuan",
    "cat": "munea-2d-mimi",
    "dog": "munea-2d-wangcai",
}
JSON_STORE_LOCK = threading.RLock()
LOGGER = logging.getLogger("munea.server")


def log_fallback_exception(context, exc):
    # 2026-07-29 事故後補：模型呼叫失敗要留下痕跡，不然巡邏永遠報綠燈。
    # 只認「跟模型講話」那類的失敗，別把資料庫、推播的錯也算進來。
    if any(k in (context or "") for k in ("chat reply", "TTS", "opener", "generate", "model")):
        try:
            ai_health.record_failure("%s: %s" % (context, exc))
        except Exception as record_exc:
            # 記錄失敗本身也失敗時，一樣要留下痕跡——默默吞掉就是 7/29 那次
            # 「巡邏永遠報綠燈」的成因。這裡只能用 LOGGER，
            # 不能再呼叫 log_fallback_exception（那會自己叫自己、無限繞回來）。
            LOGGER.warning("ai_health.record_failure failed: %s", record_exc)
    LOGGER.warning(
        "%s failed; using prototype fallback: %s",
        context,
        exc,
        exc_info=os.environ.get("MUNEA_DEBUG_TRACEBACK") == "1",
    )


def alert_error_text(exc):
    """送到公司 Slack 的錯誤說明：資料庫的錯誤已經去掉內容（supabase_adapter.safe_error_detail），
    其他例外的原文可能夾著用戶打的字，只留類別名稱；要細節看主機記錄。"""
    if isinstance(exc, supabase_adapter.SupabaseRequestError):
        return f"{type(exc).__name__}: {str(exc)[:200]}"
    return type(exc).__name__


def log_cloud_write_fallback(context, exc):
    """雲端「寫入」失敗、退本機備份：跟一般 fallback 不同——正式機多台不共用本機檔，
    這一刻資料就有無聲消失的風險（2026-07-24 架構體檢點名的最大洞）。
    所以除了記警告，還發功能告警到告警房（notify 同類 10 分鐘節流、不會洗版）；
    告警失敗絕不反過來弄壞原本的本機備份路徑。"""
    log_fallback_exception(context, exc)
    try:
        notify.alert("data", context, f"{alert_error_text(exc)}｜已退本機備份、雲端少這筆＝多台不同步，需要回補")
    except Exception as alert_exc:
        LOGGER.warning("cloud-write fallback alert failed: %s", alert_exc)


def normalize_template_id(template_id):
    template_id = COMPANION_ALIASES.get(template_id, template_id)
    return template_id if template_id in COMPANION_TEMPLATES else "nening-real-female"


def normalize_companion_profile(data=None):
    data = data or {}
    template_id = normalize_template_id(data.get("templateId") or data.get("template_id"))
    default_name = COMPANION_TEMPLATES[template_id]["defaultName"]
    display_name = (data.get("displayName") or data.get("display_name") or default_name).strip()[:12] or default_name
    return {
        "templateId": template_id,
        "displayName": display_name,
        "nameTouched": bool(data.get("nameTouched") or data.get("name_touched")),
        "updatedAt": data.get("updatedAt") or data.get("updated_at") or time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
    }


def utc_now():
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())


# 資安檢測 4.1.5.4.1（2026-12-17）：使用者輸入存入前要有長度上限。
# 有名字的欄位各自在 normalize_* 裡截斷；這裡管「整包照收」的巢狀資料
# （家庭狀態整包、提醒的 schedule、活動的 payload、各種 metadata）：裡面每個字串截到上限，
# 數字、布林與結構不動。App 畫面上這些欄位最長 40 字，2000 只是防有人繞過 App 直接塞大字串。
NESTED_TEXT_MAX = 2000
NESTED_KEY_MAX = 120


def clamp_nested_text(value, limit=NESTED_TEXT_MAX, _depth=0):
    if isinstance(value, str):
        return value[:limit]
    if _depth >= 16:
        return None
    if isinstance(value, dict):
        return {(k[:NESTED_KEY_MAX] if isinstance(k, str) else k): clamp_nested_text(v, limit, _depth + 1)
                for k, v in value.items()}
    if isinstance(value, list):
        return [clamp_nested_text(v, limit, _depth + 1) for v in value]
    return value


def request_id():
    return "req_" + str(int(time.time() * 1000))


def is_uuid_like(value):
    try:
        uuid.UUID(str(value or ""))
        return True
    except Exception:
        return False


def public_supabase_key():
    return (
        os.environ.get("SUPABASE_PUBLISHABLE_KEY")
        or os.environ.get("SUPABASE_ANON_KEY")
        or os.environ.get("MUNEA_SUPABASE_PUBLISHABLE_KEY")
        or os.environ.get("MUNEA_SUPABASE_ANON_KEY")
        or ""
    )


def extract_bearer_token(headers=None):
    headers = headers or {}
    raw = headers.get("Authorization") or headers.get("authorization") or ""
    parts = raw.strip().split(" ", 1)
    if len(parts) == 2 and parts[0].lower() == "bearer" and parts[1].strip():
        return parts[1].strip()
    return None


def verify_dev_auth_token(token):
    if os.environ.get("MUNEA_ENABLE_DEV_AUTH_BYPASS") != "true":
        return None
    if not token or not token.startswith("dev-local-token-"):
        return None
    auth_user_id = token.replace("dev-local-token-", "", 1).strip()
    if not auth_user_id:
        return None
    return {
        "ok": True,
        "provider": "dev-bypass",
        "developerMode": True,
        "authUserId": auth_user_id,
        "email": "developer@munea.local",
    }


def verify_supabase_access_token(token):
    url = (os.environ.get("SUPABASE_URL") or "").rstrip("/")
    key = public_supabase_key()
    if not url or not key:
        return {"ok": False, "code": "auth_not_configured"}
    req = urllib.request.Request(
        url + "/auth/v1/user",
        headers={
            "apikey": key,
            "Authorization": "Bearer " + token,
            "Accept": "application/json",
        },
        method="GET",
    )
    try:
        with urllib.request.urlopen(req, timeout=8) as resp:
            payload = json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        return {"ok": False, "code": "invalid_auth_token", "status": e.code}
    except Exception as e:
        log_fallback_exception("supabase auth token verification", e)
        return {"ok": False, "code": "auth_verification_unavailable"}
    auth_user_id = payload.get("id") or payload.get("sub")
    if not is_uuid_like(auth_user_id):
        return {"ok": False, "code": "invalid_auth_user"}
    return {
        "ok": True,
        "provider": payload.get("app_metadata", {}).get("provider") or "supabase",
        "developerMode": False,
        "authUserId": auth_user_id,
        "email": payload.get("email"),
        "user": payload,
    }


def verify_auth_context(headers=None):
    token = extract_bearer_token(headers)
    if not token:
        return {"ok": False, "code": "auth_token_missing"}
    dev = verify_dev_auth_token(token)
    if dev:
        return dev
    return verify_supabase_access_token(token)


# 機構窗口專區（C1 · P0-5）：窗口不是 App 會員、沒有登入證，帶的是管理員發的簽章連結。
# 所以要免會員門，但處理端一定自己驗憑證（org_portal.verify_portal_token），不是開放門。
PUBLIC_POST_PATHS = {
    "/auth-status", "/account-bootstrap", "/apple/notifications",
    "/enterprise/portal/summary",
}

# ── 薄門（2026-12-17 改：安裝包不再內建通行碼 · 資安檢測 L3 4.1.2.3.8／CWE-798）──
# 以前：每一個 POST 都要帶對 X-Munea-Key（寫死在 App 裡的共用通行碼）。
# 現在：下面四種有一種就過門，真正的身分檢查仍在門後（require_verified_auth／admin_authorized…）：
#   1. 帶對通行碼——架上舊版 App（1.0.73 以前）照常能用。這條相容路要等舊版退場才拿掉。
#   2. 帶登入憑證（Authorization: Bearer …）——新版 App 已登入的請求。
#   3. 帶管理／供應商憑證標頭——後台、定時鬧鐘、金流回呼。
#   4. 打的是「自己會驗身分」的公開接口（THIN_DOOR_OPEN_PATHS）——沒帶通行碼時要過來源 IP 限流；
#      帶登入憑證的另算一個放寬十倍的額度（機構共用對外 IP 不誤擋，假憑證也不能無限打）。
# 其餘什麼都沒帶的 POST 照舊 403。/apple/notifications 照舊例外（Apple 帶不了我們的東西，靠它的簽章驗）。
# 後台登入本身就是「還沒有任何憑證」的那一步，所以也列在這裡；它自己另有猜密碼次數上限。
THIN_DOOR_OPEN_PATHS = PUBLIC_POST_PATHS | {"/admin/login"}
THIN_DOOR_OPEN_DEFAULT_LIMIT = 30     # 同一來源 IP 對同一條公開接口、每分鐘上限（沒帶通行碼時才算）
THIN_DOOR_SIGNED_IN_MULTIPLIER = 10   # 帶登入憑證打公開接口：額度另算、放寬十倍（共用對外 IP 的機構場域）


def thin_door_open_limit_per_minute():
    raw = os.environ.get("MUNEA_THIN_DOOR_OPEN_LIMIT_PER_MINUTE", "")
    try:
        value = int(raw)
    except (TypeError, ValueError):
        value = THIN_DOOR_OPEN_DEFAULT_LIMIT
    return max(1, value) if value else THIN_DOOR_OPEN_DEFAULT_LIMIT


def thin_door_open_rate_limited(client_ip, path, now=None, multiplier=1, tag="door"):
    """公開接口的來源 IP 限流。寫法同 ai_rate_limited（同一個滑動視窗、同一份計數表），
    只是不看 AI 限流開關、上限另計。回 (True, 建議等待秒數) 或 (False, 0)。"""
    now = time.time() if now is None else now
    limit = thin_door_open_limit_per_minute() * max(1, int(multiplier or 1))
    bucket = f"{tag}|{client_ip or 'unknown'}|{path}"
    with _AI_RATE_LOCK:
        if len(_AI_RATE_HITS) > _AI_RATE_PRUNE_THRESHOLD:
            for key in [k for k, hits in _AI_RATE_HITS.items() if not hits or now - hits[-1] >= AI_RATE_WINDOW]:
                _AI_RATE_HITS.pop(key, None)
        hits = [t for t in _AI_RATE_HITS.get(bucket, []) if now - t < AI_RATE_WINDOW]
        if len(hits) >= limit:
            _AI_RATE_HITS[bucket] = hits
            return True, max(1, int(AI_RATE_WINDOW - (now - hits[0])) + 1)
        hits.append(now)
        _AI_RATE_HITS[bucket] = hits
        return False, 0


def thin_door_check(request_path, headers, client_ip="", now=None):
    """薄門判定。回 None＝放行；否則回 (HTTP 狀態, 錯誤碼, 訊息, 建議等待秒數)。

    環境沒設 MUNEA_APP_KEY＝不啟用（本機／區網開發照舊）。判斷順序見上面那段說明。"""
    door = os.environ.get("MUNEA_APP_KEY", "").strip()
    if not door:
        return None
    headers = headers or {}
    # Apple cannot attach our app key. This one public webhook is instead
    # authenticated by Apple's nested JWS signatures before any mutation.
    if request_path == "/apple/notifications":
        return None
    supplied = str(headers.get("X-Munea-Key") or "").strip()
    if supplied and hmac.compare_digest(supplied.encode("utf-8"), door.encode("utf-8")):
        return None
    has_bearer = bool(extract_bearer_token(headers))
    has_staff_header = bool(str(headers.get("X-Munea-Admin-Token") or "").strip()
                            or str(headers.get("X-Munea-Provider-Token") or "").strip())
    if request_path in THIN_DOOR_OPEN_PATHS:
        # 公開接口一律過 IP 限流，分兩個額度：
        #   什麼都沒帶 → 基本額度（預設每分鐘 30 次）。
        #   帶登入憑證 → 另算、放寬 THIN_DOOR_SIGNED_IN_MULTIPLIER 倍：機構裡幾十台平板共用一個對外 IP，
        #   已登入的人打 /account-bootstrap、/auth-status 不該被匿名額度誤擋；但也不能完全不限，
        #   否則亂帶一張假憑證就能無限打、逼我們一直去問登入服務。
        # 後台登入那一步本來就沒有登入憑證，帶了也不放寬。
        signed_in = has_bearer and request_path != "/admin/login"
        limited, retry_after = thin_door_open_rate_limited(
            client_ip, request_path, now,
            multiplier=THIN_DOOR_SIGNED_IN_MULTIPLIER if signed_in else 1,
            tag="door-auth" if signed_in else "door")
        if limited:
            return 429, "rate_limited", "Too many requests, please slow down", retry_after
        return None
    if has_bearer or has_staff_header:
        return None
    return 403, "app_key_required", "App key required", 0


ADMIN_POST_PATHS = {
    "/admin/accounts",
    "/admin/north-star",
    "/admin/usage",
    "/admin/credits",
    "/admin/subscription-metrics",
    "/admin/conversation-summaries",
    "/admin/privacy-requests",
    "/admin/feedback",
    "/admin/safety-events",
    "/admin/audit-events",
    "/admin/medication-adherence",
    "/admin/family-health",
    "/admin/mood-trend",
    "/admin/bond-depth",
    "/admin/growth-metrics",
    "/admin/voice-diagnostics",
    # 會員維運操作（2026-07-20 補）：後台手動發點數／改方案，一律走 admin_authorized 管理鑰匙，
    # 不是自助 API；單次金額上限與稽核紀錄見 admin_grant_credits_response / admin_set_plan_response。
    "/admin/credits/grant",
    "/admin/subscription/set-plan",
    "/admin/subscription/extend-days",
    # 測試帳號人工標記（2026-07-21 補）：見 admin_set_test_account_flag_response。
    "/admin/accounts/set-test-flag",
    # 待處理的「處理好了」記號（2026-12-22）：寫一筆稽核紀錄，不動用戶資料
    "/admin/inbox/mark",
    # 測試帳號清場（2026-07-29 補）：上線前把演習／審查留下的假資料刪乾淨。
    # 只刪得掉已標記為測試的帳號，見 admin_delete_test_account_response。
    "/admin/accounts/delete",
    "/admin/notifications/drain",
    "/admin/login",
    # 維護入口（2026-07-17 補）：晨料備製與記憶整理是定時鬧鐘（Cloud Scheduler）用
    # 管理鑰匙呼叫的，沒有用戶登入證可帶——漏列在這裡＝鬧鐘永遠被會員門擋下。
    # 三個入口的處理端本來就各自再驗一次管理鑰匙（admin_authorized），不是開放門。
    "/admin/daily-briefing",
    # 顯卡時鐘巡邏（2026-08-01）：同上是定時鬧鐘用管理鑰匙呼叫的，處理端自己再驗一次
    "/admin/worker-clock-patrol",
    "/admin/memory-consolidate",
    "/admin/memory-living-profile",
    # 閒置清理（2026-07-22）：免費帳號 60 天未上線自動刪除。同上是定時鬧鐘
    # 用管理鑰匙呼叫的（沒有用戶登入證可帶）；處理端自己再驗一次管理鑰匙，
    # 而且預設乾跑（dryRun 未明講 false 一律只出報告、不動資料）。
    "/admin/retention/run",
    # 企業席次（B2B）後台：需求單 3.6 接口清單（不含請款單相關端點，
    # 那是 engine/enterprise_billing.py 的責任範圍，另案加入 ADMIN_POST_PATHS）。
    "/admin/enterprise/clients",
    "/admin/enterprise/client/save",
    "/admin/enterprise/client/detail",
    "/admin/enterprise/seats/import-preview",
    "/admin/enterprise/seats/import-commit",
    "/admin/enterprise/seats/export",
    "/admin/enterprise/seats/grant",
    # 開通碼（2026-11-17）：幫機構產生一批帶開通碼的待開通席次。處理端再驗一次管理鑰匙。
    "/admin/enterprise/seats/create-codes",
    "/admin/enterprise/invoices",
    "/admin/enterprise/invoice/mark-sent",
    "/admin/enterprise/invoice/mark-paid",
    "/admin/enterprise/monthly-close",
    "/admin/enterprise/seats/sweep",
    "/admin/enterprise/billing-settings",
    "/admin/enterprise/billing-settings/save",
    # 機構窗口專屬連結（C1 · P0-5）：只有我們的管理員能產生，處理端再驗一次管理鑰匙。
    "/admin/enterprise/portal/issue-link",
    # 機構端專區第 2 段（2026-10-29）：幫機構開人員帳號、看各席次同意狀態。處理端再驗一次管理鑰匙。
    "/admin/enterprise/staff/invite",
    "/admin/enterprise/consent/status",
    # 第 3 段（2026-11-18 · C4）：匯出機構的異常提醒與逐筆判定，對齊 C4 逐筆判定表。
    "/admin/enterprise/alerts/export",
    # 給之後的排程：把每一家照護機構的提醒算一次（沒人打開提醒匣也照樣發出）。
    "/admin/enterprise/alerts/refresh",
}
PRIVILEGED_BILLING_POST_PATHS = {"/subscription-event", "/credits/grant", "/credits/consume"}


def auth_required_mode():
    return str(os.environ.get("MUNEA_REQUIRE_AUTH") or "").strip().lower() in {"1", "true", "yes", "on"}


def auth_required_for_path(path):
    return auth_required_mode() and path not in PUBLIC_POST_PATHS and path not in ADMIN_POST_PATHS


def auth_required_for_request(path, data=None):
    data = data or {}
    if not auth_required_for_path(path):
        return False
    if path in PRIVILEGED_BILLING_POST_PATHS:
        return False
    if path == "/entitlements" and (data.get("action") or "load").lower() in ("save", "replace"):
        return False
    return True


def require_verified_auth(headers=None, path="", data=None):
    if not auth_required_for_request(path, data):
        return {"ok": True, "required": False}
    auth_context = verify_auth_context(headers)
    if not auth_context.get("ok"):
        return {
            "ok": False,
            "required": True,
            "code": auth_context.get("code") or "auth_required",
            "auth": public_auth_context(auth_context),
        }
    return {"ok": True, "required": True, "auth": public_auth_context(auth_context)}


def auth_email_verified(auth_context):
    """登入身分的 email 確認過沒（Supabase 使用者資料的 email_confirmed_at）。
    只給 /org/* 用：機構人員第一次登入要用 email 對邀請名單（org_api.email_binding_allowed）。
    開發用假證沒有這份資料，一律當沒確認。"""
    user = (auth_context or {}).get("user")
    return bool(isinstance(user, dict) and user.get("email_confirmed_at"))


def public_auth_context(auth_context):
    return {
        "verified": bool(auth_context.get("ok")),
        "provider": auth_context.get("provider"),
        "developerMode": bool(auth_context.get("developerMode")),
        "authUserId": auth_context.get("authUserId"),
        "email": auth_context.get("email"),
        "errorCode": None if auth_context.get("ok") else auth_context.get("code"),
    }


def auth_status_response(headers=None):
    auth_context = verify_auth_context(headers)
    return {
        "ok": bool(auth_context.get("ok")),
        "auth": public_auth_context(auth_context),
        "error": None if auth_context.get("ok") else {
            "code": auth_context.get("code") or "auth_invalid",
            "requestId": request_id(),
        },
    }


def private_store_path(path):
    """雲端模式下，登入的人各用各的本機備份檔。

    這些檔是「資料庫連不上」時的退路，以前全部的人共用一本：資料庫斷線那幾秒，
    甲會讀到乙的方案、個人資料和用藥（2026-12-24 排查重現）。本機開發沒接資料庫，照舊一本。"""
    account = str((REQUEST_DATA_IDENTITY.get() or {}).get("accountId") or "")
    if not account or path in CROSS_ACCOUNT_STORE_PATHS or not supabase_adapter.make_adapter().configured():
        return path
    root, ext = os.path.splitext(path)
    return f"{root}.{hashlib.sha256(account.encode()).hexdigest()[:32]}{ext}"


def read_json_file(path, fallback=None):
    path = private_store_path(path)
    try:
        with open(path, encoding="utf-8") as f:
            return json.load(f)
    except FileNotFoundError:
        return fallback
    except Exception as e:
        log_fallback_exception(f"read_json_file({os.path.basename(path)})", e)
        return fallback


def write_json_file(path, data):
    path = private_store_path(path)
    with JSON_STORE_LOCK:
        directory = os.path.dirname(os.path.abspath(path))
        if directory:
            os.makedirs(directory, exist_ok=True)
        tmp_path = f"{path}.tmp.{os.getpid()}.{threading.get_ident()}.{int(time.time() * 1000)}"
        try:
            with open(tmp_path, "w", encoding="utf-8") as f:
                json.dump(data, f, ensure_ascii=False, indent=2)
                f.write("\n")
                f.flush()
                os.fsync(f.fileno())
            os.replace(tmp_path, path)
        finally:
            if os.path.exists(tmp_path):
                try:
                    os.remove(tmp_path)
                except OSError as e:
                    log_fallback_exception(f"remove temp json file {os.path.basename(tmp_path)}", e)


REQUEST_DATA_IDENTITY = contextvars.ContextVar("munea_request_data_identity", default=None)


def data_backend():
    return supabase_adapter.make_adapter(identity=REQUEST_DATA_IDENTITY.get())


def bind_request_data_identity(auth_gate, allow_missing=False):
    if not auth_gate.get("required"):
        return None
    auth_user_id = (auth_gate.get("auth") or {}).get("authUserId")
    base_backend = supabase_adapter.make_adapter()
    if not base_backend.configured():
        return None
    identity = base_backend.resolve_auth_identity(auth_user_id)
    if not identity:
        if allow_missing:
            return None
        raise PermissionError("account_scope_missing")
    return REQUEST_DATA_IDENTITY.set(identity)


SCOPE_EXEMPT_PATHS = PUBLIC_POST_PATHS | ADMIN_POST_PATHS | PRIVILEGED_BILLING_POST_PATHS | {"/family/invitations", "/family/membership", "/family-relays"}
ACCOUNT_SCOPE_KEYS = {"accountid"}
FAMILY_SCOPE_KEYS = {"familygroupid"}
PERSON_SCOPE_KEYS = {
    "personid",
    "primarycarerecipientid",
    "ownerpersonid",
    "inviterpersonid",
    "inviteepersonid",
    "grantedbypersonid",
    "updatedbypersonid",
}


def _request_scope_values(value):
    if isinstance(value, dict):
        for key, child in value.items():
            normalized_key = str(key).replace("_", "").lower()
            if normalized_key in ACCOUNT_SCOPE_KEYS | FAMILY_SCOPE_KEYS | PERSON_SCOPE_KEYS:
                if child not in (None, ""):
                    yield normalized_key, str(child)
            elif isinstance(child, (dict, list)):
                yield from _request_scope_values(child)
    elif isinstance(value, list):
        for child in value:
            yield from _request_scope_values(child)


def authorize_request_data_scope(path, data, auth_gate):
    path = str(path or "").split("?", 1)[0]
    if not auth_gate.get("required") or path in SCOPE_EXEMPT_PATHS:
        return
    backend = data_backend()
    if not backend.enabled():
        return

    checked = set()
    for key, value in _request_scope_values(data or {}):
        pair = (key, value)
        if pair in checked:
            continue
        checked.add(pair)
        if key in ACCOUNT_SCOPE_KEYS:
            allowed = backend.owns_account_id(value)
        elif key in FAMILY_SCOPE_KEYS:
            allowed = backend.owns_family_group_id(value)
        else:
            allowed = backend.owns_person_id(value)
        if not allowed:
            raise PermissionError("request_scope_forbidden")


def data_backend_status():
    status = data_backend().status()
    status["fallback"] = "json"
    return status


def load_memory_items(limit=200):
    try:
        remote_items = data_backend().load_memory_items(limit=limit)
        if remote_items is not None:
            return remote_items
    except Exception as e:
        if data_backend().enabled() and not is_missing_table_error(e):
            raise e
        log_fallback_exception("load memory items from Supabase", e)
    items = read_json_file(MEMORY_ITEMS_PATH, [])
    if not isinstance(items, list):
        items = []
    return items[-limit:]


def save_memory_items(items):
    write_json_file(MEMORY_ITEMS_PATH, list(items)[-1000:])
    return items


def append_memory_items(items):
    items = items or []
    try:
        remote_items = data_backend().save_memory_items(items)
        if remote_items is not None:
            return remote_items
    except Exception as e:
        # 90分#2（2026-07-24）：雲端斷線不再往上丟 500——退本機備份＋告警＋進待補佇列、
        # 背景工人趁雲端恢復自動補回（缺表＝要跑遷移、補也沒用、只留本機）。
        log_cloud_write_fallback("append memory items to Supabase", e)
        if data_backend().configured() and not is_table_missing_error(e):
            cloud_resync.record_pending_many("memory_items", items, identity=REQUEST_DATA_IDENTITY.get())
    existing = load_memory_items(limit=1000)
    save_memory_items(existing + items)
    return items


def _string_list(value):
    if isinstance(value, list):
        return [str(item).strip() for item in value if str(item).strip()]
    if isinstance(value, str):
        return [part.strip() for part in value.split(",") if part.strip()]
    return []


def normalize_conversation_summary(item=None):
    item = item or {}
    summary = item.get("summary") or item.get("text") or ""
    created_at = item.get("createdAt") or item.get("created_at") or utc_now()
    return {
        "id": item.get("id") or ("local-conversation-summary-" + uuid.uuid4().hex[:10]),
        "accountId": item.get("accountId") or item.get("account_id") or "local-account",
        "personId": item.get("personId") or item.get("person_id") or PRIMARY_CARE_RECIPIENT_ID,
        "voiceSessionId": item.get("voiceSessionId") or item.get("voice_session_id"),
        "summary": str(summary).strip(),
        "memoryTags": _string_list(item.get("memoryTags") or item.get("memory_tags") or item.get("tags")),
        "safetyRelevant": bool(item.get("safetyRelevant") or item.get("safety_relevant")),
        "createdAt": created_at,
        "deletedAt": item.get("deletedAt") or item.get("deleted_at"),
        "privacy": {
            "storesRawTranscriptByDefault": False,
            "retainedRecord": "summary_only",
        },
    }


def load_conversation_summaries(person_id=None, limit=100, include_deleted=False, safety_only=False):
    backend = data_backend()
    fallback_reason = "primary_disabled" if not backend.enabled() else "primary_unavailable"
    try:
        remote_items = backend.load_conversation_summaries(
            {"personId": person_id, "includeDeleted": include_deleted, "safetyOnly": safety_only},
            limit=limit,
        )
        if remote_items is not None:
            record_admin_data_source(
                "conversation_summaries",
                "supabase",
                record_count=len(remote_items),
                data_as_of=latest_record_timestamp(remote_items),
            )
            return remote_items
    except Exception as e:
        if backend.enabled() and not is_missing_table_error(e):
            raise e
        log_fallback_exception("load conversation summaries from Supabase", e)
    items = read_json_file(CONVERSATION_SUMMARIES_PATH, [])
    if not isinstance(items, list):
        items = []
    raw_items = list(items)
    normalized = [normalize_conversation_summary(item) for item in items]
    if person_id:
        normalized = [item for item in normalized if item.get("personId") == person_id]
    if not include_deleted:
        normalized = [item for item in normalized if not item.get("deletedAt")]
    if safety_only:
        normalized = [item for item in normalized if item.get("safetyRelevant")]
    normalized = normalized[-limit:]
    record_admin_data_source(
        "conversation_summaries",
        "json",
        record_count=len(normalized),
        data_as_of=latest_record_timestamp(raw_items),
        authority="fallback",
        degraded=True,
        degradation_reason=fallback_reason,
    )
    return normalized


def save_conversation_summaries(items):
    write_json_file(CONVERSATION_SUMMARIES_PATH, list(items)[-1000:])
    return items


def append_conversation_summary(item):
    item = normalize_conversation_summary(item)
    if not item["summary"]:
        return None
    try:
        remote_item = data_backend().save_conversation_summary(item)
        if remote_item is not None:
            return remote_item
    except Exception as e:
        # 90分#2：同 append_memory_items——退本機＋告警＋待補佇列、不往上丟 500
        log_cloud_write_fallback("append conversation summary to Supabase", e)
        if data_backend().configured() and not is_table_missing_error(e):
            cloud_resync.record_pending("conversation_summaries", item, identity=REQUEST_DATA_IDENTITY.get())
    existing = load_conversation_summaries(limit=1000, include_deleted=True)
    existing = [row for row in existing if row.get("id") != item["id"]]
    existing.append(item)
    save_conversation_summaries(existing)
    return item


def archive_conversation_summary(summary_id):
    if not summary_id:
        return None
    deleted_at = utc_now()
    try:
        remote_item = data_backend().soft_delete_conversation_summary(summary_id, deleted_at)
        if remote_item is not None:
            return remote_item
    except Exception as e:
        if data_backend().enabled() and not is_missing_table_error(e):
            raise e
        log_cloud_write_fallback("archive conversation summary in Supabase", e)
    items = load_conversation_summaries(limit=1000, include_deleted=True)
    archived = None
    for item in items:
        if item.get("id") == summary_id:
            item["deletedAt"] = deleted_at
            archived = item
            break
    if archived:
        save_conversation_summaries(items)
    return archived


LIVING_PROFILE_PATH = os.environ.get("MUNEA_LIVING_PROFILE_PATH") or os.path.join(HERE, "living_profile.json")


def load_living_profile(person_id=None):
    """「這位長輩現在是誰」的側寫——只能給本人看。

    這支原本沒有「是誰的」概念：一個檔、全站共用、每一輪都塞進她腦裡。
    而檔案裡躺的是示範假資料（一位 72 歲、有高血壓和膝蓋痛的奶奶）——
    等於誰來聊天，她都把那個人的病史當成對方的講回去。第二個用戶一進來就是真的外洩。

    改成蓋章制：側寫存的時候要蓋「這是誰的」；沒蓋章、或蓋的是別人，一律不給。
    寧可她說「我還不夠認識你」，也不能拿別人的高血壓當成他的。
    """
    prof = read_json_file(LIVING_PROFILE_PATH, {})
    if not isinstance(prof, dict) or not prof:
        return {}
    person_id = person_id or _current_person_id()
    if not person_id:
        return {}                      # 認不出是誰 → 不給任何人的側寫
    if prof.get("personId") != person_id:
        return {}                      # 沒蓋章 or 是別人的 → 不給
    return prof


def save_living_profile(profile):
    write_json_file(LIVING_PROFILE_PATH, profile or {})
    return profile


def refresh_living_profile(person_id=None):
    """活的側寫：重讀全部記憶 → 合成一張「這位長輩現在是誰」→ 存起來供聊天/主動開口取用。
    設計為『每週』由背景重跑一次（頻率旋鈕待 Edward 拍板）。"""
    items = [item for item in _without_safety_calls(load_memory_items(limit=1000)) if memory_pack.usable(item)]
    try:
        import memory_engine
        profile = memory_engine.build_living_profile(items)
    except Exception as e:
        log_fallback_exception("build living profile", e)
        profile = {}
    if profile:
        profile["updatedAt"] = utc_now()
        # 蓋章「這張側寫是誰的」——沒蓋章的側寫不會被端到任何人面前（見 load_living_profile）
        profile["personId"] = person_id or _current_person_id() or ""
        save_living_profile(profile)
    return {"ok": bool(profile), "brain": "butler", "action": "living_profile",
            "profile": profile, "basedOnMemories": len(items)}


# 她看不到身體數據時的圍籬——寫死一份在這，給「連 health_context 都掛了」時當保險。
# 為什麼要有備份：這道圍籬是唯一擋著她憑空編「你今天血壓有點高喔」的東西，
# 不能因為某支程式壞掉就消失。失敗只能往「她不知道」倒。
HEALTH_FENCE_WHEN_BLIND = (
    "（他的身體狀況：**你現在什麼都看不到**——他的血壓、心跳、血氧、睡眠、吃藥紀錄"
    "都沒有傳到你這裡。所以**絕對不要講任何他的健康數字、不要說「你今天血壓有點高」"
    "「你最近睡不好」這種你根本不知道的話**（講了就是捏造，長輩會當真、傷害信任）。"
    "他自己告訴你的、或你們聊過的，才可以接話。想知道就問他。）"
)


def _current_person_id():
    """現在在跟誰講話——只認已驗證的身分，不認外面傳進來的欄位（那可以偽造）。"""
    return (REQUEST_DATA_IDENTITY.get() or {}).get("personId") or None


def _current_family_group_id():
    return (REQUEST_DATA_IDENTITY.get() or {}).get("familyGroupId") or None


def load_health_context(person_id=None, family_group_id=None):
    """這個人自己的身體狀況 → 她心裡知道的事實（檔位 2「知道但不多嘴」）。

    資料其實早就在了：手機把 Apple 健康的血壓/心跳/血氧/睡眠/步數同步進家庭帳本、
    用藥有自己的紀錄、心情趨勢也算好了。問題是這些全都是「存起來給家人看」的——
    水管是「長輩 → 雲端 → 家人畫面」，AI 站在水管外面。這支就是把她接上去。

    兩條原則：
    - 認不出是誰就回空。寧可她說「我不知道」，也不能把別人的血壓當成他的。
    - 哪一段撈不到就當那段沒有。上游圍籬會據此告訴她「這塊你不知道、不准編」。
    """
    person_id = person_id or _current_person_id()
    if not person_id:
        return {"facts": [], "notable": [], "hasData": False}
    family_group_id = family_group_id or _current_family_group_id()

    try:
        import perception_engine
        today = (perception_engine.now_context() or {}).get("date") or ""
    except Exception:
        today = ""

    vitals_entry, doses, trend = None, None, None
    try:
        state = family_state_response({"action": "load", "familyGroupId": family_group_id or "shared"})
        vitals = (state.get("state") or {}).get("vitals") or {}
        if isinstance(vitals, dict):
            vitals_entry = vitals.get(person_id)
    except Exception as e:
        log_fallback_exception("load vitals for health context", e)
    try:
        doses = load_medication_doses(person_id=person_id, start_date=today, end_date=today, limit=50)
    except Exception as e:
        log_fallback_exception("load medication doses for health context", e)
    try:
        trend = wellbeing_trend_response({"personId": person_id, "days": 7})
    except Exception as e:
        log_fallback_exception("load wellbeing trend for health context", e)

    try:
        import health_context
        return health_context.build(vitals_entry=vitals_entry, doses=doses, mood_trend=trend, today=today)
    except Exception as e:
        log_fallback_exception("build health context", e)
        return {"facts": [], "notable": [], "hasData": False}


def _invalidate_memory_items(ids):
    """把被取代的舊記憶下架：Supabase 用軟刪除（deleted_at，可還原），本機 JSON 直接移除。
    下架後就不再被召回，寧寧回話用當下版本、不吐過時事實。"""
    ids = [i for i in (ids or []) if i]
    if not ids:
        return
    backend = data_backend()
    if backend.enabled():
        try:
            backend.soft_delete_memory_items(ids, utc_now())
            return
        except Exception as e:
            if backend.enabled():
                raise e
            log_fallback_exception("invalidate superseded memory (supabase)", e)
    remove = set(ids)
    kept = [it for it in load_memory_items(limit=1000) if it.get("id") not in remove]
    save_memory_items(kept)


WELLBEING_PATH = os.environ.get("MUNEA_WELLBEING_PATH") or os.path.join(HERE, "wellbeing_signals.json")
CARE_SCHEDULE_PATH = os.environ.get("MUNEA_CARE_SCHEDULE_PATH") or os.path.join(HERE, "care_schedule.json")
MEDICATION_DOSES_PATH = os.environ.get("MUNEA_MEDICATION_DOSES_PATH") or os.path.join(HERE, "medication_doses.json")


def append_wellbeing_signal(signal):
    """存一筆「心情觀察」訊號（統一格式 WellbeingSignal：V2 影像/動作將來也吐同格式）。"""
    try:
        remote_signal = data_backend().append_wellbeing_signal(signal)
        if remote_signal is not None:
            return remote_signal
    except Exception as e:
        # 90分#2：同 append_memory_items——退本機＋告警＋待補佇列、不往上丟 500
        log_cloud_write_fallback("append wellbeing signal to Supabase", e)
        if data_backend().configured() and not is_table_missing_error(e):
            cloud_resync.record_pending("wellbeing_signals", signal, identity=REQUEST_DATA_IDENTITY.get())
    signals = read_json_file(WELLBEING_PATH, [])
    if not isinstance(signals, list):
        signals = []
    signals.append(signal)
    write_json_file(WELLBEING_PATH, signals[-2000:])
    return signal


def load_wellbeing_signals(person_id=None, limit=200):
    try:
        remote_signals = data_backend().load_wellbeing_signals(person_id=person_id, limit=limit)
        if remote_signals is not None:
            return remote_signals
    except Exception as e:
        if data_backend().enabled() and not is_missing_table_error(e):
            raise e
        log_fallback_exception("load wellbeing signals from Supabase", e)
    signals = read_json_file(WELLBEING_PATH, [])
    if not isinstance(signals, list):
        signals = []
    if person_id:
        signals = [s for s in signals if s.get("personId") == person_id]
    return signals[-limit:]


FAMILY_STATE_KEYS = {"activities", "familyFeed", "meds", "visit", "visits", "routine", "wallet", "circle", "vitals", "safetyContacts"}

FAMILY_STATE_SUPABASE_KEYS = {"circle", "activities", "familyFeed", "meds", "visit", "routine", "wallet", "vitals", "safetyContacts"}  # 雲端桌子收的鑰匙（vitals 需 008 遷移、safetyContacts 需 032 遷移；沒上桌前自動退引擎本子）

# 每個人自己的東西（藥單、三餐時間、回診）：雲端一個圈只有一格，後存的人會把前一個人的蓋掉，
# App 又會把拿回來的直接寫進自己手機——2026-12-24 排查重現：女兒存藥，媽媽手機的藥單就變成女兒的。
# 所以這幾把鑰匙只還給「存的那個人」；不是本人存的就不給，手機會留著自己那份。
FAMILY_STATE_PERSONAL_KEYS = {"meds", "routine", "visit", "visits"}


VITALS_LOG_DAYS = 366


def _merge_person_vitals(stored, incoming):
    """同一個人的健康紀錄按日期合併。整份換掉的話，換新手機（只有這幾天）一上傳，雲端的歷史就沒了。"""
    if not (isinstance(stored, dict) and isinstance(incoming, dict) and isinstance(stored.get("log"), dict)):
        return incoming
    log = dict(stored["log"])
    for day, values in (incoming.get("log") if isinstance(incoming.get("log"), dict) else {}).items():
        before = log.get(day)
        log[day] = {**before, **values} if isinstance(before, dict) and isinstance(values, dict) else values
    return {**incoming, "log": {day: log[day] for day in sorted(log)[-VITALS_LOG_DAYS:]}}


def _family_state_reader_person_id(data):
    """現在是誰在讀：登入的人以伺服器認到的身分為準，不看請求自己寫的。"""
    identity = REQUEST_DATA_IDENTITY.get() or {}
    return str(identity.get("personId") or data.get("personId") or data.get("person_id") or "")


def _family_state_entry_visible(key, entry, reader_person_id):
    if key not in FAMILY_STATE_PERSONAL_KEYS:
        return True
    owner = str(entry.get("updatedByPersonId") or "")
    if not owner:
        # 不知道是誰存的就不給看。例外只有沒接雲端的開發機：那裡存的人和讀的人都沒登入
        return not reader_person_id and not data_backend().enabled()
    return owner == reader_person_id


def _looks_like_uuid(v):
    try:
        uuid.UUID(str(v))
        return True
    except Exception:
        return False

def _family_state_json_all():
    """引擎本子：分家記帳 {家庭編號: {key: {value, updatedAt}}}；老格式（扁平）自動搬進 'shared' 這一家。"""
    try:
        state = read_json_file(FAMILY_STATE_STORE_PATH) or {}
    except Exception:
        state = {}
    if state and any(k in FAMILY_STATE_KEYS for k in state.keys()):
        state = {"shared": state}
    return state

def family_state_response(data):
    """家庭共享狀態：每家一本帳（familyGroupId 分家）。正式編號（UUID）走雲端桌子；
    試營運的裝置編號走引擎本子——真帳號上線後自動回到雲端桌子、格式不變。"""
    data = data or {}
    action = data.get("action") or "load"
    group = str(data.get("familyGroupId") or data.get("family_group_id") or "shared")
    group_uuid = group if _looks_like_uuid(group) else None
    use_supabase = bool(group_uuid) or group == "shared"
    # 沒帶圈代號時，引擎本子不能落在「shared」這一格——那一格是所有人共用的，
    # 甲存的回診清單乙讀得到。已登入的人改記在自己的圈（沒有圈就記在自己的帳號）底下。
    json_group = group
    if group == "shared":
        _identity = REQUEST_DATA_IDENTITY.get() or {}
        if _identity.get("familyGroupId"):
            json_group = str(_identity["familyGroupId"])
        elif _identity.get("accountId"):
            json_group = "account-" + str(_identity["accountId"])
    # 別的帳號的圈：要有「現在還有效的 family_memberships」才進得來。
    # 7/14 原本用「自己是免費就擋」，但 7/31 起免費也能被邀進別人的圈（用圈主的名額），
    # 那條會把免費爸媽擋在子女的圈外（2026-11-20 改）。要防的情況不變：訂閱過期的人，
    # reconcile_billing_expiry 會刪掉他的外部 membership → 沒有 membership 就擋。
    # 自己的圈不受影響。
    if group_uuid:
        try:
            backend = data_backend()
            if backend.enabled():
                family_account_id = backend.family_group_account_id(group_uuid)
                if family_account_id and family_account_id != backend.account_id \
                        and not backend.account_in_family_group(group_uuid):
                    return {"ok": False, "error": "family_access_expired"}
        except Exception as e:
            log_fallback_exception("check cross-family membership access", e)
    if action == "save":
        key = data.get("key")
        if key not in FAMILY_STATE_KEYS:
            return {"ok": False, "error": "key_not_allowed"}
        if key == "visits" and data_backend().enabled():
            # 雲端桌子沒有 visits 這一格，以前落在主機的暫存檔：兩台主機各記各的、換版就清空，
            # 舊的那份還會蓋掉手機剛加的回診。回診本來就另存在 /routine-reminders，這裡不再留。
            return {"ok": True, "key": key, "backend": "routine_reminders"}
        if key == "safetyContacts" and data_backend().enabled():
            # 緊急聯絡人只能由本人從 /safety-contacts 改；這裡收的話，同圈的人能把別人的名單清空
            return {"ok": False, "error": "key_not_allowed"}
        value_to_store = clamp_nested_text(data.get("value"))
        if key == "vitals":
            # 健康數據＝每人一份（7/9 Edward「數據真同步」）：跟既有帳「按人合併」、
            # 絕不整包覆蓋——否則兩支手機互相蓋掉對方的數據。進來的格式 {personId: {..當天摘要..}}。
            incoming = value_to_store if isinstance(value_to_store, dict) else {}
            backend = data_backend()
            if backend.enabled() and backend.request_scoped:
                # 只收自己帳號底下的人：同圈的人可以看你的血壓，不能改你的血壓
                incoming = {pid: v for pid, v in incoming.items()
                            if pid == backend.person_id or backend.owns_person_id(pid)}
                if not incoming:
                    return {"ok": False, "error": "vitals_person_not_allowed"}
            current = {}
            if use_supabase:
                try:
                    remote_state = data_backend().load_family_state_store(family_group_id=group_uuid)
                    ent = (remote_state or {}).get("vitals")
                    if isinstance(ent, dict) and isinstance(ent.get("value"), dict):
                        current = dict(ent["value"])
                except Exception as e:
                    if data_backend().enabled() and not is_missing_table_error(e) and "22P02" not in str(e):
                        raise   # 沒讀到現在有什麼就寫回去，會把全家的數據洗掉；請 App 稍後再送
                    log_fallback_exception("load vitals for merge", e)
            if not current:
                ent = (_family_state_json_all().get(json_group) or {}).get("vitals") or {}
                if isinstance(ent.get("value"), dict):
                    current = dict(ent["value"])
            current.update({pid: _merge_person_vitals(current.get(pid), entry) for pid, entry in incoming.items()})
            value_to_store = current
        if use_supabase and key in FAMILY_STATE_SUPABASE_KEYS:
            try:
                backend = data_backend()
                remote_entry = backend.save_family_state_entry(
                    key,
                    value_to_store,
                    family_group_id=group_uuid,
                    updated_by_person_id=data.get("personId") or data.get("person_id"),
                )
                if remote_entry is not None:
                    return {"ok": True, "key": key, "backend": "supabase"}
            except Exception as e:
                # 23514＝雲端桌子還不認這把鑰匙（vitals 待 008 遷移）→ 安靜退引擎本子、不炸用戶
                if data_backend().enabled() and not is_missing_table_error(e) and "22P02" not in str(e) and "23514" not in str(e):
                    raise e
                log_cloud_write_fallback("save family state to Supabase", e)
        allstate = _family_state_json_all()
        g = allstate.setdefault(json_group, {})
        g[key] = {"value": value_to_store, "updatedAt": now_iso() if "now_iso" in globals() else time.strftime("%Y-%m-%dT%H:%M:%S"),
                  "updatedByPersonId": _family_state_reader_person_id(data)}
        write_json_file(FAMILY_STATE_STORE_PATH, allstate)
        return {"ok": True, "key": key, "backend": "json"}
    merged = {}
    backend_name = "json"
    reader_person_id = _family_state_reader_person_id(data)
    if use_supabase:
        try:
            remote_state = data_backend().load_family_state_store(family_group_id=group_uuid)
            if remote_state is not None:
                backend_name = "supabase"
                merged.update({k: v.get("value") for k, v in remote_state.items()
                               if isinstance(v, dict) and _family_state_entry_visible(k, v, reader_person_id)})
        except Exception as e:
            if data_backend().enabled() and not is_missing_table_error(e) and "22P02" not in str(e):
                raise e
            log_fallback_exception("load family state from Supabase", e)
    allstate = _family_state_json_all()
    for k, v in (allstate.get(json_group) or {}).items():
        if backend_name == "supabase" and k in merged:
            continue  # 雲端有的就以雲端為準；斷線時留下的舊備份不能蓋掉它
        if isinstance(v, dict) and _family_state_entry_visible(k, v, reader_person_id):
            merged[k] = v.get("value")
    return {"ok": True, "state": merged, "backend": backend_name}

# ----------------------------------------------------------------------
# 緊急聯絡人通知（2026-11-09 1.0.72）：長輩在「設定→安全通知」選的 1~3 位家人，真的同步到
# 伺服器（存 personId、不是名字）＋真的在守護腦 high/critical 或健康數據超標時收到通知。
# 存放位置刻意不開新表：沿用 family_state_entries 的 safetyContacts 鑰匙（跟 vitals 同一套
# 「整家一筆、按人合併」慣例），只需要在 032 遷移把這把鑰匙加進白名單——SQL 還沒跑時，
# save_family_state_entry 會撞 23514（check constraint 不認這把鑰匙），family_state_response
# 既有的安靜退本機 json 機制已經接住，這裡不必再多包一層容錯。
SAFETY_CONTACTS_MAX = 3
SAFETY_ALERT_CATEGORIES = ("guardian", "vitals")
SAFETY_ALERT_WINDOW_MINUTES = 30  # 同一位長輩對同一位聯絡人、同一類事件，30 分鐘內只送一次
SAFETY_ALERT_EXPIRES_HOURS = 12  # 過了這麼久才送到只會嚇人：不再送，後台寫「沒送出去」


def load_safety_contacts_entry(family_group_id):
    """讀這個家庭圈目前存的 {elderPersonId: [contactPersonId, ...]} 整包。"""
    group = str(family_group_id or "shared")
    use_supabase = _looks_like_uuid(group) or group == "shared"
    if use_supabase:
        try:
            remote_state = data_backend().load_family_state_store(
                family_group_id=group if _looks_like_uuid(group) else None,
            )
            ent = (remote_state or {}).get("safetyContacts")
            if isinstance(ent, dict) and isinstance(ent.get("value"), dict):
                return dict(ent["value"])
        except Exception as e:
            if data_backend().enabled() and not is_missing_table_error(e) and "22P02" not in str(e) and "23514" not in str(e):
                raise e
            log_fallback_exception("load safety contacts from Supabase", e)
    ent = (_family_state_json_all().get(group) or {}).get("safetyContacts") or {}
    value = ent.get("value")
    return dict(value) if isinstance(value, dict) else {}


def save_safety_contacts_entry(family_group_id, elder_person_id, contact_person_ids):
    """合併存檔（跟 vitals 同招）：只覆蓋這位長輩自己那一條，不動家裡其他長輩的名單。"""
    group = str(family_group_id or "shared")
    group_uuid = group if _looks_like_uuid(group) else None
    current = load_safety_contacts_entry(group)
    current[elder_person_id] = list(contact_person_ids or [])
    use_supabase = bool(group_uuid) or group == "shared"
    if use_supabase:
        try:
            remote_entry = data_backend().save_family_state_entry(
                "safetyContacts", current,
                family_group_id=group_uuid, updated_by_person_id=elder_person_id,
            )
            if remote_entry is not None:
                return True
        except Exception as e:
            if data_backend().enabled() and not is_missing_table_error(e) and "22P02" not in str(e) and "23514" not in str(e):
                raise e
            log_cloud_write_fallback("save safety contacts to Supabase", e)
    allstate = _family_state_json_all()
    g = allstate.setdefault(group, {})
    g["safetyContacts"] = {"value": current, "updatedAt": utc_now()}
    write_json_file(FAMILY_STATE_STORE_PATH, allstate)
    return True


def normalize_safety_contacts_selection(elder_person_id, family_group_id, contact_person_ids):
    """驗證＋清洗：每個 contactId 必須真的是同一個家庭圈的成員、不能是自己、最多 3 位、不重複。
    成員名單讀不到（連不上）就把例外丟給呼叫端，不放行也不當成「沒有人」（2026-12-23）：以前回空的，
    存檔時會把已經選好的聯絡人整份清掉，派送時會安靜地誰也不通知。"""
    members = load_family_members(family_group_id=family_group_id, limit=200) or []
    valid_ids = {str(m.get("personId") or m.get("id") or "") for m in members}
    valid_ids.discard("")
    cleaned = []
    for raw in contact_person_ids or []:
        pid = str(raw or "").strip()
        if not pid or pid == str(elder_person_id or "") or pid in cleaned or pid not in valid_ids:
            continue
        cleaned.append(pid)
        if len(cleaned) >= SAFETY_CONTACTS_MAX:
            break
    return cleaned


def safety_contacts_readiness(contact_person_ids):
    """這幾位聯絡人誰的手機能收到推播——只回 True/False，給選人畫面的誠實提示用。"""
    contact_person_ids = [str(pid) for pid in (contact_person_ids or []) if pid]
    if not contact_person_ids:
        return {}
    backend = data_backend()
    try:
        if backend.enabled():
            result = backend.push_readiness_for_persons(contact_person_ids)
            if isinstance(result, dict):
                return result
    except Exception as e:
        log_fallback_exception("check safety contact push readiness", e)
    items = read_json_file(PUSH_DEVICES_PATH, [])
    ready_ids = set()
    for raw in items if isinstance(items, list) else []:
        device = notification_service.normalize_device(raw)
        if (
            device.get("personId") in contact_person_ids
            and device.get("notificationsEnabled")
            and not device.get("invalidatedAt")
            and device.get("permissionStatus") in ("authorized", "provisional")
        ):
            ready_ids.add(device.get("personId"))
    return {pid: (pid in ready_ids) for pid in contact_person_ids}


def _safety_actor_person_id(data):
    """誰在存／查這份名單——一律以後端身分為準，不信任用戶端傳的 personId
    （不然有人可以用自己的 App 把別人的緊急聯絡人名單蓋掉）。雲端沒配置（本機／測試）時
    才退回 body 帶的 personId，跟其他既有端點同一套退路。"""
    backend = data_backend()
    if backend.enabled() and backend.person_id:
        return str(backend.person_id)
    return str((data or {}).get("personId") or (data or {}).get("person_id") or "").strip()


def _safety_alert_elder_label(elder_person_id):
    try:
        backend = data_backend()
        if backend.enabled():
            label = backend.person_label(elder_person_id)
            if label:
                return label
    except Exception as e:
        log_fallback_exception("resolve elder label for safety alert", e)
    return ""


def _safety_alert_bucket():
    """30 分鐘時間桶（UTC）——拼進 dedupeKey，讓同一類事件 30 分鐘內只真的送一次
    （enqueue_notification_event 對同 recipientPersonId+dedupeKey 的事件本來就是
    找到既有的就回既有的、不會多排一筆推播投遞，不必另外自己做節流判斷）。"""
    now = datetime.now(timezone.utc)
    bucket_minute = (now.minute // SAFETY_ALERT_WINDOW_MINUTES) * SAFETY_ALERT_WINDOW_MINUTES
    return now.replace(minute=bucket_minute, second=0, microsecond=0).strftime("%Y%m%d%H%M")


def _safety_groups_for_person(person_id, preferred=None):
    """這個人在的每一個家庭圈（指定的排第一）。名單存在「存的當下那個圈」底下，通話端算出來的圈不一定是同一個
    （自己的圈＋加入家人的圈），只查一個會查不到名單、安靜地誰也不通知（2026-12-23）。"""
    groups = [str(preferred)] if preferred else []
    backend = data_backend()
    if backend.enabled():
        real = [str(g) for g in backend.family_group_ids_for_person(person_id) or []]
        groups = [g for g in groups if _looks_like_uuid(g) or not real] + real      # 「shared」是代稱，有真的圈就用真的
    return list(dict.fromkeys(groups)) or ["shared"]


def resolve_safety_contacts(elder_person_id, family_group_id=None):
    """回 ([(家庭圈, 聯絡人)], 讀不到的原因或 None)，最多 3 位、不重複。
    「讀不到」跟「沒設」要分得出來；某一個圈讀不到，其他圈找到的人照樣要通知。"""
    found, error = {}, None
    for group in _safety_groups_for_person(elder_person_id, family_group_id):
        try:
            contact_ids = load_safety_contacts_entry(group).get(elder_person_id) or []
            if not isinstance(contact_ids, list) or not contact_ids:
                continue
            for contact_id in normalize_safety_contacts_selection(elder_person_id, group, contact_ids):
                found.setdefault(contact_id, group)
        except Exception as e:
            error = e
    return [(group, contact_id) for contact_id, group in found.items()][:SAFETY_CONTACTS_MAX], error


def clear_safety_contacts_elsewhere(elder_person_id, family_group_id):
    """名單只有一份：在這個圈存了，他在其他圈的舊名單就清掉（2026-12-23）。
    不清的話，他已經拿掉的人（可能正是想避開的人）還會從別的圈收到通知。"""
    current = str(family_group_id)
    if data_backend().enabled() and not _looks_like_uuid(current):
        current = str(data_backend().family_group_id or "")
    for group in _safety_groups_for_person(elder_person_id):
        if group != current and load_safety_contacts_entry(group).get(elder_person_id):
            save_safety_contacts_entry(group, elder_person_id, [])


def _notification_locale_for(person_id):
    """收件人看得懂的語言（他手機上的 App 語言）；查不到就用預設。"""
    try:
        backend = data_backend()
        if backend.enabled():
            return backend.notification_locale_for_person(person_id)
    except Exception as e:
        log_fallback_exception("resolve notification locale", e)
    return None


def _enqueue_safety_notification(elder_person_id, contact_id, group, category, dedupe_key, elder_label, expires_at=None):
    """排一則給緊急聯絡人的通知。排不進去再試一次（同一個 dedupeKey，不會變兩則）。回 True＝排進去了。"""
    locale = _notification_locale_for(contact_id)
    copy = notification_service.health_alert_copy(category, elder_label, locale)
    for attempt in (1, 2):
        try:
            notification, _backend_name = enqueue_notification_event({
                "eventType": "health_alert",
                "recipientPersonId": contact_id,
                "actorPersonId": elder_person_id,
                "familyGroupId": group if _looks_like_uuid(group) else None,
                "resourceType": "safety_alert",
                "resourceId": elder_person_id,
                "title": copy["title"],
                "body": copy["body"],
                "publicTitle": copy["publicTitle"],
                "publicBody": copy["publicBody"],
                "sensitivity": "health_sensitive",
                "deepLink": "munea://notifications",
                "dedupeKey": dedupe_key,
                "locale": locale,
                "expiresAt": expires_at,
                "metadata": {"category": category},
            })
            if notification:
                return True
        except Exception as e:
            log_fallback_exception("enqueue safety notification (try %d)" % attempt, e)
    return False


def dispatch_safety_alert(elder_person_id, category, family_group_id=None):
    """守護網最後一段：elder_person_id 設定的緊急聯絡人每位各收一筆 health_alert。
    全程 best-effort——這是多一道安全網，絕不能因為這段壞掉拖累呼叫端
    （守護腦判讀背景任務／健康數據同步請求）。category 只收 guardian｜vitals，
    不帶任何逐字稿或健康數值進事件內容。
    回 queued（排進去幾位）、contactCount（設了幾位）、reachable（其中幾位的手機收得到推播）；
    名單讀不到會多帶 error，呼叫端要當成系統故障，不能當成「沒設聯絡人」。"""
    elder_person_id = str(elder_person_id or "").strip()
    if not elder_person_id or category not in SAFETY_ALERT_CATEGORIES:
        return {"queued": 0, "contactCount": 0}
    contacts, error = [], None
    for _attempt in (1, 2):
        try:
            contacts, error = resolve_safety_contacts(elder_person_id, family_group_id)
        except Exception as e:
            error = e
        if error is None:
            break
    if error is not None:
        log_fallback_exception("load safety contacts for dispatch", error)
    unread = {"error": "contacts_unavailable"} if error is not None else {}
    if not contacts:
        return {"queued": 0, "contactCount": 0, **unread}
    elder_label = _safety_alert_elder_label(elder_person_id)
    bucket = _safety_alert_bucket()
    expires_at = (datetime.now(timezone.utc) + timedelta(hours=SAFETY_ALERT_EXPIRES_HOURS)).strftime("%Y-%m-%dT%H:%M:%SZ")
    queued = 0
    for group, contact_id in contacts:
        dedupe_key = "health-alert:" + category + ":" + elder_person_id + ":" + contact_id + ":" + bucket
        if _enqueue_safety_notification(elder_person_id, contact_id, group, category, dedupe_key, elder_label, expires_at):
            queued += 1
    ready = safety_contacts_readiness([contact_id for _group, contact_id in contacts])
    return {"queued": queued, "contactCount": len(contacts), "reachable": sum(1 for ok in ready.values() if ok), **unread}


def confirm_safety_contact(elder_person_id, contact_id, group):
    """告訴這位聯絡人「你是 X 的緊急聯絡人」，直接送到他手機（2026-12-23）。
    一來他知道這件事，二來當場證明這條路通——不必等真的有事才發現收不到。手機還收不到的先不發，等他開了通知再補
    （confirm_safety_contact_for_device）。同一支手機只會收到一次（同一個 dedupeKey＋同一支手機不會重排）。"""
    if not safety_contacts_readiness([contact_id]).get(str(contact_id)):
        return False
    return _enqueue_safety_notification(
        elder_person_id, contact_id, group, "contact_set",
        "safety-contact:" + str(elder_person_id) + ":" + str(contact_id), _safety_alert_elder_label(elder_person_id))


def confirm_safety_contact_for_device(contact_person_id):
    """這支手機剛開通知：他是誰的緊急聯絡人，就補送那則「你是 X 的緊急聯絡人」。壞掉不影響手機登記。"""
    contact_person_id = str(contact_person_id or "").strip()
    if not contact_person_id:
        return 0
    sent = 0
    try:
        for group in _safety_groups_for_person(contact_person_id):
            for elder_id, contact_ids in load_safety_contacts_entry(group).items():
                if isinstance(contact_ids, list) and contact_person_id in contact_ids \
                        and normalize_safety_contacts_selection(elder_id, group, [contact_person_id]):
                    sent += 1 if confirm_safety_contact(elder_id, contact_person_id, group) else 0
    except Exception as e:
        log_fallback_exception("confirm safety contact after device registration", e)
    return sent


def safety_contact_assignments_for(contact_person_id, family_group_id):
    """這位是誰的緊急聯絡人（2026-11-09 補）——給子女端 App 顯示『你是 X 的緊急聯絡人』、
    順勢在那個時機問要不要開通知（App 端呼叫 window.MuneaNotify.askInContext('safetyContact')，
    文案已由 #686 備好，這裡只回資料，不管文案）。掃 safetyContacts 整包找自己被列在哪些長輩的名單裡。"""
    contact_person_id = str(contact_person_id or "").strip()
    if not contact_person_id:
        return []
    elders = []
    try:
        for group in _safety_groups_for_person(contact_person_id, family_group_id):
            for elder_id, contact_ids in load_safety_contacts_entry(group).items():
                if isinstance(contact_ids, list) and contact_person_id in contact_ids and elder_id not in elders:
                    elders.append(elder_id)
    except Exception as e:
        log_fallback_exception("load safety contacts for assignment lookup", e)
    return [{"personId": elder_id, "label": _safety_alert_elder_label(elder_id) or ""} for elder_id in elders]


def safety_contacts_response(data):
    """`/safety-contacts`：長輩選緊急聯絡人的讀寫端點。
    action=load：回目前名單＋每位聯絡人的推播就緒狀態（readiness）＋我自己被哪些長輩設成
    緊急聯絡人（contactFor，2026-11-09 補、給子女端『你是 X 的緊急聯絡人』提示用）。
    action=save：驗證（同家庭圈成員、最多 3 位）後存檔，回清洗後的名單＋readiness。"""
    data = data or {}
    action = str(data.get("action") or "load").lower()
    actor_person_id = _safety_actor_person_id(data)
    family_group_id = str(data.get("familyGroupId") or data.get("family_group_id") or "shared")
    if action == "save":
        if not actor_person_id:
            return {"ok": False, "error": "person_id_required"}
        raw_ids = data.get("contactPersonIds") or data.get("contact_person_ids") or []
        if not isinstance(raw_ids, list):
            raw_ids = []
        try:
            cleaned = normalize_safety_contacts_selection(actor_person_id, family_group_id, raw_ids)
        except Exception as e:
            log_fallback_exception("load family members for safety contacts validation", e)
            return {"ok": False, "error": "family_members_unavailable"}      # 原本的名單不動
        save_safety_contacts_entry(family_group_id, actor_person_id, cleaned)
        try:
            clear_safety_contacts_elsewhere(actor_person_id, family_group_id)
        except Exception as e:      # 拿掉的人還可能收到通知，不能說存好了；再按一次會重做
            log_fallback_exception("clear safety contacts in other circles", e)
            return {"ok": False, "error": "contacts_not_fully_saved"}
        for contact_id in cleaned:
            try:
                confirm_safety_contact(actor_person_id, contact_id, family_group_id)
            except Exception as e:  # 名單已經存好了；通知對方失敗不能變成「沒存到」
                log_fallback_exception("confirm safety contact after save", e)
        return {"ok": True, "contactPersonIds": cleaned, "readiness": safety_contacts_readiness(cleaned)}
    if not actor_person_id:
        return {"ok": True, "contactPersonIds": [], "readiness": {}, "contactFor": []}
    contacts, error = resolve_safety_contacts(actor_person_id, family_group_id)
    if error is not None:
        raise error                 # 讀不到不能回空名單：App 會照主機的把畫面改成「沒設」
    contact_ids = [contact_id for _group, contact_id in contacts]
    return {
        "ok": True,
        "contactPersonIds": contact_ids,
        "readiness": safety_contacts_readiness(contact_ids),
        "contactFor": safety_contact_assignments_for(actor_person_id, family_group_id),
    }


def safety_alert_response(data):
    """`/safety-alert`：目前只開放 App 端自己觸發 category=vitals（健康數據超出留意範圍）；
    guardian（通話守護腦）只走伺服器內部 dispatch_safety_alert 直接呼叫，不開給用戶端點，
    避免有人直接呼叫這個端點冒充通話中講到危急狀況濫發通知。"""
    data = data or {}
    category = str(data.get("category") or "").strip()
    if category != "vitals":
        return {"ok": False, "error": "category_not_allowed"}
    actor_person_id = _safety_actor_person_id(data)
    if not actor_person_id:
        return {"ok": False, "error": "person_id_required"}
    family_group_id = str(data.get("familyGroupId") or data.get("family_group_id") or "shared")
    result = dispatch_safety_alert(actor_person_id, category, family_group_id=family_group_id)
    if result.get("error") or result["queued"] < result["contactCount"]:
        notify.alert("push", "safety:not_queued", "reason=%s" % (result.get("error") or "contacts_not_queued"),
                     critical=True, wait=True)
    return {"ok": True, **result}


# ----------------------------------------------------------------------


FAMILY_INVITATION_STATUSES = {"pending", "applied", "accepted", "rejected", "revoked", "expired"}

def normalize_family_invitation(invitation):
    invitation = invitation or {}
    status = invitation.get("status") or "pending"
    created_at = invitation.get("createdAt") or invitation.get("created_at") or utc_now()
    expires_at = invitation.get("expiresAt") or invitation.get("expires_at")
    if not expires_at:
        expires_at = (datetime.now(timezone.utc) + timedelta(hours=72)).isoformat()
    short_code = str(invitation.get("shortCode") or invitation.get("short_code") or "").strip()
    if not (len(short_code) == 6 and short_code.isdigit()):
        short_code = str(uuid.uuid4().int % 1_000_000).zfill(6)
    share_token = invitation.get("shareToken") or invitation.get("share_token") or invitation.get("token")
    token_hash = invitation.get("tokenHash") or invitation.get("token_hash")
    return {
        "id": str(invitation.get("id") or ("fam_inv_" + uuid.uuid4().hex[:10])),
        "accountId": invitation.get("accountId") or invitation.get("account_id") or "local-demo-account",
        "familyGroupId": invitation.get("familyGroupId") or invitation.get("family_group_id") or "local-demo-family",
        "inviterPersonId": invitation.get("inviterPersonId") or invitation.get("inviter_person_id") or PRIMARY_CARE_RECIPIENT_ID,
        "inviteePersonId": invitation.get("inviteePersonId") or invitation.get("invitee_person_id"),
        "shortCode": short_code,
        "shareToken": share_token,
        "tokenHash": token_hash or ("local-" + uuid.uuid4().hex),
        "deliveryHint": invitation.get("deliveryHint") or invitation.get("delivery_hint"),
        "elderAssisted": bool(invitation.get("elderAssisted") or invitation.get("elder_assisted") or False),
        "status": status if status in FAMILY_INVITATION_STATUSES else "pending",
        "expiresAt": expires_at,
        "acceptedAt": invitation.get("acceptedAt") or invitation.get("accepted_at"),
        "revokedAt": invitation.get("revokedAt") or invitation.get("revoked_at"),
        "metadata": invitation.get("metadata") or {},
        "createdAt": created_at,
        "updatedAt": invitation.get("updatedAt") or invitation.get("updated_at") or created_at,
    }


def public_family_invitation(invitation, include_share_token=False):
    invitation = normalize_family_invitation(invitation)
    public = {k: v for k, v in invitation.items() if k not in {"tokenHash", "shareToken"}}
    if include_share_token and invitation.get("shareToken"):
        public["shareToken"] = invitation.get("shareToken")
    return public


def load_family_invitations(family_group_id=None, status=None, limit=100):
    try:
        remote_invitations = data_backend().load_family_invitations(family_group_id=family_group_id, status=status, limit=limit)
        if remote_invitations is not None:
            return [public_family_invitation(inv) for inv in remote_invitations]
    except Exception as e:
        if data_backend().enabled() and not is_missing_table_error(e) and "22P02" not in str(e):
            raise e
        log_fallback_exception("load family invitations from Supabase", e)
    invitations = read_json_file(FAMILY_INVITATIONS_PATH, [])
    if not isinstance(invitations, list):
        invitations = []
    invitations = [normalize_family_invitation(inv) for inv in invitations]
    if family_group_id:
        invitations = [inv for inv in invitations if inv.get("familyGroupId") == family_group_id]
    if status:
        invitations = [inv for inv in invitations if inv.get("status") == status]
    return [public_family_invitation(inv) for inv in invitations[-limit:]]


def create_family_invitation(invitation):
    invitation = invitation or {}
    share_token = invitation.get("shareToken") or invitation.get("share_token") or ("munea_" + uuid.uuid4().hex)
    invitation = normalize_family_invitation({**(invitation or {}), "shareToken": share_token, "status": "pending", "updatedAt": utc_now()})
    try:
        remote_invitation = data_backend().create_family_invitation(invitation)
        if remote_invitation is not None:
            return public_family_invitation({**remote_invitation, "shareToken": share_token}, include_share_token=True), "supabase"
    except Exception as e:
        # 22P02＝雲端桌子要正式編號（真帳號上線前給的是裝置編號）→ 退引擎本子記帳、功能照常
        if data_backend().enabled() and not is_missing_table_error(e) and "22P02" not in str(e):
            raise e
        log_cloud_write_fallback("create family invitation in Supabase", e)
    invitations = read_json_file(FAMILY_INVITATIONS_PATH, [])
    if not isinstance(invitations, list):
        invitations = []
    invitations.append(invitation)
    write_json_file(FAMILY_INVITATIONS_PATH, invitations[-1000:])
    return public_family_invitation(invitation, include_share_token=True), "json"


def update_family_invitation(invitation_id, patch):
    patch = patch or {}
    status = patch.get("status")
    if status and status not in FAMILY_INVITATION_STATUSES:
        return None, "invalid_status"
    try:
        remote_invitation = data_backend().update_family_invitation(invitation_id, patch)
        if remote_invitation is not None:
            return public_family_invitation(remote_invitation), "supabase"
    except Exception as e:
        if data_backend().enabled() and not is_missing_table_error(e) and "22P02" not in str(e):
            raise e
        log_cloud_write_fallback("update family invitation in Supabase", e)
    invitations = read_json_file(FAMILY_INVITATIONS_PATH, [])
    if not isinstance(invitations, list):
        invitations = []
    next_invitations = []
    updated = None
    for invitation in invitations:
        current = normalize_family_invitation(invitation)
        if current.get("id") == invitation_id:
            now = utc_now()
            current = normalize_family_invitation({**current, **patch, "updatedAt": now})
            if current.get("status") == "accepted" and not current.get("acceptedAt"):
                current["acceptedAt"] = now
            if current.get("status") == "revoked" and not current.get("revokedAt"):
                current["revokedAt"] = now
            updated = current
        next_invitations.append(current)
    write_json_file(FAMILY_INVITATIONS_PATH, next_invitations[-1000:])
    return (public_family_invitation(updated), "json") if updated else (None, "not_found")


FAMILY_CIRCLE_LIMITS = {"plus": 4, "pro": 12}


def family_actor_backend(actor):
    """Return the authenticated actor's scoped backend, or a safe error code.

    Family-circle membership is sensitive health-adjacent data.  Unlike the
    prototype's UI-only guard, all membership mutations require a verified
    account which has already been bootstrapped into Supabase.
    """
    auth_user_id = str((actor or {}).get("authUserId") or "")
    backend = data_backend()
    if not auth_user_id:
        return None, "auth_required"
    if not backend.enabled() or not backend.request_scoped:
        return None, "family_cloud_identity_required"
    if backend.auth_user_id != auth_user_id:
        return None, "family_identity_mismatch"
    return backend, None


def family_plan_entitlement(backend):
    """Get a server-verified plan and member limit; never trust client plan data."""
    try:
        billing = normalize_billing_store(backend.load_billing_store() or {})
    except Exception as e:
        log_fallback_exception("load family entitlement", e)
        return None, "family_entitlement_unavailable"
    plan = str(billing.get("activePlan") or "free").lower()
    subscription = billing.get("subscription") or {}
    if plan not in FAMILY_CIRCLE_LIMITS or subscription.get("status") != "active" or billing.get("serverVerificationRequired", True):
        return None, "family_plan_required"
    return {"plan": plan, "maxMembers": FAMILY_CIRCLE_LIMITS[plan]}, None


def find_pending_family_invitation_by_code(short_code):
    """Locate an exact one-time code without exposing another family's list."""
    try:
        remote = supabase_adapter.make_adapter().find_pending_family_invitation_by_short_code(short_code)
        if remote is not None:
            return public_family_invitation(remote), "supabase"
    except Exception as e:
        log_fallback_exception("find family invitation by code", e)
    invitations = read_json_file(FAMILY_INVITATIONS_PATH, [])
    matches = [normalize_family_invitation(inv) for inv in invitations if isinstance(inv, dict)
               and str(inv.get("shortCode") or "") == short_code
               and str(inv.get("status") or "pending") == "pending"]
    return (public_family_invitation(matches[0]), "json") if len(matches) == 1 else (None, "not_found")


def update_family_invitation_after_code_exchange(invitation_id, patch):
    """Server-side update paired with the exact-code lookup above."""
    try:
        remote = supabase_adapter.make_adapter().update_family_invitation_by_id_unscoped(invitation_id, patch)
        if remote is not None:
            return public_family_invitation(remote), "supabase"
    except Exception as e:
        log_cloud_write_fallback("complete family invitation exchange", e)
    # JSON is only the development fallback. Production reaches the scoped
    # Supabase update above after verified authentication.
    invitations = read_json_file(FAMILY_INVITATIONS_PATH, [])
    next_invitations, updated = [], None
    for invitation in invitations if isinstance(invitations, list) else []:
        current = normalize_family_invitation(invitation)
        if current.get("id") == invitation_id:
            current = normalize_family_invitation({**current, **(patch or {}), "updatedAt": utc_now()})
            updated = current
        next_invitations.append(current)
    if updated is not None:
        write_json_file(FAMILY_INVITATIONS_PATH, next_invitations[-1000:])
        return public_family_invitation(updated), "json"
    return None, "not_found"


def family_circle_member_count(family_group_id):
    try:
        remote_count = supabase_adapter.make_adapter().count_family_members_unscoped(family_group_id)
        if remote_count is not None:
            return remote_count
    except Exception as e:
        log_fallback_exception("load family circle for capacity check", e)
    state = _family_state_json_all().get(family_group_id) or {}
    circle = (state.get("circle") or {}).get("value")
    return len(circle) if isinstance(circle, list) else 0


def add_family_member_after_invitation(family_group_id, person_id):
    try:
        member = supabase_adapter.make_adapter().add_family_member_after_invitation_unscoped(family_group_id, person_id)
        if member is not None:
            return member, None
    except Exception as e:
        log_fallback_exception("add accepted family member", e)
    return None, "family_membership_provision_failed"


def _mask_email(email):
    email = str(email or "").strip()
    if "@" not in email:
        return None
    name, dom = email.split("@", 1)
    return ((name[0] + "***") if name else "***") + "@" + dom


def _mask_account_tail(value, keep=4):
    """收款帳號等敏感值只留末幾碼——企業席次開票/收款設定異動要留 audit_events，
    但不把完整帳號複製進第二張表（比照需求單 5.2 payment_note「匯款帳號末五碼」
    同一個遮罩慣例）。"""
    value = str(value or "").strip()
    if not value:
        return None
    if len(value) <= keep:
        return value
    return "*" * (len(value) - keep) + value[-keep:]


def family_membership_response(data, actor=None):
    """退出別人的健康圈／圈主把家人移出去——在伺服器上真的撤銷「看得到」（2026-11-18）。

    以前 App 的「移除」只改自己畫面上的名單，「退出」連請求都沒送；伺服器決定誰看得到誰
    的是 family_memberships，那張表沒動，被移除或退出的人照樣讀得到全家的健康數字、心情、
    吃藥，下次同步還會把人加回畫面（補助案 B4 查核，11/18）。誰能做什麼一律在這裡判斷：
      leave ：只能退出「別人建立的圈」，刪的是自己那一筆；自己建立的圈不能退（請一一移除家人）。
      remove：只有圈主（建立這個圈的帳號）能把別人移出去；不能移除自己。
    要動的圈一律用登入身分推出來的「目前所在的圈」，不收 App 送來的圈代號。"""
    data = data or {}
    action = str(data.get("action") or "").lower()
    backend, actor_error = family_actor_backend(actor)
    if actor_error:
        return {"ok": False, "error": actor_error}
    group_id = str(backend.family_group_id or "")
    if not group_id:
        return {"ok": False, "error": "family_group_missing"}
    try:
        owner_account = backend.family_group_owner_account_unscoped(group_id)
    except Exception as e:
        log_fallback_exception("load family group owner", e)
        return {"ok": False, "error": "family_membership_unavailable"}
    if not owner_account:
        return {"ok": False, "error": "family_group_missing"}
    is_owner = owner_account == backend.account_id

    if action == "leave":
        if is_owner:
            return {"ok": False, "error": "owner_cannot_leave"}
        try:
            removed = backend.delete_family_membership_unscoped(group_id, backend.person_id)
            own_group = backend.own_family_group_id_unscoped() if removed else None
        except Exception as e:
            log_fallback_exception("leave family group", e)
            return {"ok": False, "error": "family_membership_unavailable"}
        if not removed:
            return {"ok": False, "error": "membership_not_found"}
        return {"ok": True, "left": group_id, "familyGroupId": own_group or ""}

    if action == "remove":
        if not is_owner:
            return {"ok": False, "error": "family_owner_required"}
        target = str(data.get("targetPersonId") or data.get("target_person_id") or "")
        try:
            target_ok = bool(uuid.UUID(target))
        except (ValueError, TypeError, AttributeError):
            target_ok = False
        if not target_ok:
            return {"ok": False, "error": "target_required"}
        if target == str(backend.person_id or ""):
            return {"ok": False, "error": "cannot_remove_self"}
        try:
            removed = backend.delete_family_membership_unscoped(group_id, target)
        except Exception as e:
            log_fallback_exception("remove family member", e)
            return {"ok": False, "error": "family_membership_unavailable"}
        if not removed:
            return {"ok": False, "error": "membership_not_found"}
        return {"ok": True, "removed": target}

    return {"ok": False, "error": "unsupported_action"}


def family_invitations_response(data, client_ip=None, actor=None):
    data = data or {}
    action = str(data.get("action") or "list").lower()
    backend, actor_error = family_actor_backend(actor)
    if actor_error:
        return {"ok": False, "error": actor_error}
    if action == "create":
        if not backend.is_account_owner():
            return {"ok": False, "error": "family_owner_required"}
        entitlement, entitlement_error = family_plan_entitlement(backend)
        if entitlement_error:
            return {"ok": False, "error": entitlement_error}
        # Derive all authority-bearing fields server-side.  In particular, a
        # browser cannot forge a larger limit, another family id, or another
        # person's identity by editing the request body.
        invitation, storage_backend = create_family_invitation({
            "familyGroupId": backend.family_group_id,
            "inviterPersonId": backend.person_id,
            "metadata": {
                "plan": entitlement["plan"],
                "maxMembers": entitlement["maxMembers"],
                "ownerAuthUserId": backend.auth_user_id,
                "ownerPersonId": backend.person_id,
            },
        })
        return {"ok": True, "invitation": invitation, "backend": storage_backend}
    if action in ("accept", "apply"):
        # 審核制（2026-07-11 Edward）：輸入邀請碼 → 變「申請中」、不直接進圈；要 owner 按通過才加入。
        # 防爆破（P0-3）：同來源猜錯太多次就暫時擋。
        if invite_rate_limited(client_ip, backend.auth_user_id):
            return {"ok": False, "error": "too_many_attempts"}
        raw_code = str(data.get("shortCode") or data.get("short_code") or data.get("code") or "")
        short_code = "".join(ch for ch in raw_code if ch.isdigit())[-6:]
        if len(short_code) != 6:
            record_invite_failure(client_ip, backend.auth_user_id)
            return {"ok": False, "error": "short_code_required"}
        match, _match_backend = find_pending_family_invitation_by_code(short_code)
        if not match:
            record_invite_failure(client_ip, backend.auth_user_id)
            return {"ok": False, "error": "invitation_not_found"}
        try:
            exp = str(match.get("expiresAt") or "").replace("Z", "+00:00")
            if exp and datetime.fromisoformat(exp) < datetime.now(timezone.utc):
                return {"ok": False, "error": "invitation_expired"}
        except Exception as e:
            log_fallback_exception("parse family invitation expiry", e)
        entitlement, entitlement_error = family_plan_entitlement(backend)
        if entitlement_error:
            return {"ok": False, "error": entitlement_error}
        # 跟舊版相容：現行 App 送 accept ＝ 舊行為（直接進圈），新審核 UI 送 apply ＝ 申請制。
        # 兩者可並存，等 App 審核 UI 上線後，accept 再切成也走申請制。
        if action == "accept":
            try:
                max_members = int(((match.get("metadata") or {}).get("maxMembers")) or 0)
                if max_members and family_circle_member_count(match.get("familyGroupId")) >= max_members:
                    return {"ok": False, "error": "circle_full"}
            except Exception as e:
                log_fallback_exception("check family invitation member limit", e)
            member, member_error = add_family_member_after_invitation(match.get("familyGroupId"), backend.person_id)
            if member_error:
                return {"ok": False, "error": member_error}
            invitation, storage_backend = update_family_invitation_after_code_exchange(match.get("id"), {
                "status": "accepted",
                "acceptedAt": utc_now(),
                "inviteePersonId": backend.person_id,
                "metadata": {**(match.get("metadata") or {}),
                             "inviteeName": str(data.get("inviteeName") or data.get("invitee_name") or "")[:24],
                             "inviteeAuthUserId": backend.auth_user_id,
                             "inviteePlan": entitlement["plan"]},
            })
            if invitation is None:
                return {"ok": False, "error": storage_backend}
            return {"ok": True, "invitation": invitation, "backend": storage_backend}
        # action == "apply"：新審核制——存申請人資訊、標「申請中」等 owner 審。不回 familyGroupId＝進不了圈。
        applicant = {
            "inviteeName": str(data.get("inviteeName") or data.get("invitee_name") or "")[:24],
            "applicantPersonId": backend.person_id,
            "applicantAuthUserId": backend.auth_user_id,
            "applicantLoginProvider": data.get("loginProvider") or data.get("login_provider"),
            "applicantEmailMasked": _mask_email(data.get("email") or data.get("applicantEmail")),
            "appliedAt": utc_now(),
        }
        invitation, storage_backend = update_family_invitation_after_code_exchange(match.get("id"), {
            "status": "applied",
            "inviteePersonId": backend.person_id,
            "metadata": {**(match.get("metadata") or {}), **applicant},
        })
        if invitation is None:
            return {"ok": False, "error": storage_backend}
        return {"ok": True, "status": "applied", "pendingApproval": True,
                "invitationId": invitation.get("id"),
                "message": "已送出申請，等對方確認後就會加入。"}
    if action in ("list_pending", "list-pending"):
        # owner 看有誰在申請：回這個圈 status=applied 的邀請＋申請人資訊（最小揭露）
        family_group_id = data.get("familyGroupId") or data.get("family_group_id")
        if not backend.is_account_owner() or family_group_id != backend.family_group_id:
            return {"ok": False, "error": "family_owner_required"}
        pending = load_family_invitations(family_group_id=family_group_id, status="applied", limit=100)
        applicants = [{
            "invitationId": inv.get("id"),
            "name": (inv.get("metadata") or {}).get("inviteeName") or "（未填名字）",
            "loginProvider": (inv.get("metadata") or {}).get("applicantLoginProvider"),
            "emailMasked": (inv.get("metadata") or {}).get("applicantEmailMasked"),
            "appliedAt": (inv.get("metadata") or {}).get("appliedAt"),
        } for inv in pending]
        return {"ok": True, "applicants": applicants, "count": len(applicants)}
    if action == "approve":
        # owner 按通過：再驗人數上限 → 標 accepted ＋ 記歸屬（auth↔person↔family，解 BOLA 地基）→ 回 familyGroupId 讓成員進圈
        invitation_id = data.get("id") or data.get("invitationId") or data.get("invitation_id")
        if not invitation_id:
            return {"ok": False, "error": "invitation_id_required"}
        target = None
        for inv in load_family_invitations(limit=500):
            if inv.get("id") == invitation_id:
                target = inv
        if not target or target.get("status") != "applied":
            return {"ok": False, "error": "application_not_found"}
        if not backend.is_account_owner() or (target.get("metadata") or {}).get("ownerAuthUserId") != backend.auth_user_id:
            return {"ok": False, "error": "family_owner_required"}
        try:
            max_members = int(((target.get("metadata") or {}).get("maxMembers")) or 0)
            if max_members:
                if max_members and family_circle_member_count(target.get("familyGroupId")) >= max_members:
                    return {"ok": False, "error": "circle_full"}
        except Exception as e:
            log_fallback_exception("check circle limit on approve", e)
        md = target.get("metadata") or {}
        invitation, backend = update_family_invitation(invitation_id, {
            "status": "accepted",
            "acceptedAt": utc_now(),
            "metadata": {**md, "approvedAt": utc_now(),
                         "membership": {"authUserId": md.get("applicantAuthUserId"),
                                        "personId": target.get("inviteePersonId"),
                                        "familyGroupId": target.get("familyGroupId")}},
        })
        if invitation is None:
            return {"ok": False, "error": backend}
        return {"ok": True, "invitation": invitation, "familyGroupId": target.get("familyGroupId"),
                "member": {"name": md.get("inviteeName"), "personId": target.get("inviteePersonId")}, "backend": backend}
    if action == "reject":
        # owner 按不通過：刪這筆申請（碼作廢）
        invitation_id = data.get("id") or data.get("invitationId") or data.get("invitation_id")
        if not invitation_id:
            return {"ok": False, "error": "invitation_id_required"}
        target = next((inv for inv in load_family_invitations(limit=500) if inv.get("id") == invitation_id), None)
        if not target or not backend.is_account_owner() or (target.get("metadata") or {}).get("ownerAuthUserId") != backend.auth_user_id:
            return {"ok": False, "error": "family_owner_required"}
        invitation, backend = update_family_invitation(invitation_id, {"status": "rejected", "revokedAt": utc_now()})
        if invitation is None:
            return {"ok": False, "error": backend}
        return {"ok": True, "status": "rejected", "invitation": invitation, "backend": backend}
    if action in ("application_status", "application-status"):
        # 申請人用自己的申請單編號查「被核准了嗎」；只有 accepted 才給 familyGroupId（入圈鑰匙）
        invitation_id = data.get("id") or data.get("invitationId") or data.get("invitation_id")
        if not invitation_id:
            return {"ok": False, "error": "invitation_id_required"}
        found = None
        for inv in load_family_invitations(limit=500):
            if inv.get("id") == invitation_id:
                found = inv
        if not found:
            return {"ok": True, "status": "not_found"}
        if (found.get("metadata") or {}).get("applicantAuthUserId") != backend.auth_user_id:
            return {"ok": False, "error": "application_forbidden"}
        st = found.get("status")
        out = {"ok": True, "status": st}
        if st == "accepted":
            out["familyGroupId"] = found.get("familyGroupId")
        return out
    return {"ok": False, "error": "family_invitation_action_not_allowed"}

CONSENT_RECORD_STATUSES = {"granted", "revoked", "expired"}

def normalize_consent_record(record):
    record = record or {}
    status = record.get("status") or "granted"
    consent_type = record.get("consentType") or record.get("consent_type") or "ai_provider_processing"
    granted_at = record.get("grantedAt") or record.get("granted_at") or record.get("createdAt") or record.get("created_at") or utc_now()
    return {
        "id": str(record.get("id") or ("consent_" + uuid.uuid4().hex[:10])),
        "accountId": record.get("accountId") or record.get("account_id") or "local-demo-account",
        "personId": record.get("personId") or record.get("person_id") or PRIMARY_CARE_RECIPIENT_ID,
        "familyGroupId": record.get("familyGroupId") or record.get("family_group_id"),
        "consentType": str(consent_type),
        "consentVersion": record.get("consentVersion") or record.get("consent_version") or "v1",
        "status": status if status in CONSENT_RECORD_STATUSES else "granted",
        "grantedByPersonId": record.get("grantedByPersonId") or record.get("granted_by_person_id") or PRIMARY_CARE_RECIPIENT_ID,
        "source": record.get("source") or "munea-api",
        "scope": record.get("scope") or {},
        "evidence": record.get("evidence") or {},
        "grantedAt": granted_at,
        "revokedAt": record.get("revokedAt") or record.get("revoked_at"),
        "expiresAt": record.get("expiresAt") or record.get("expires_at"),
        "createdAt": record.get("createdAt") or record.get("created_at") or granted_at,
    }


def load_consent_records(person_id=None, consent_type=None, status=None, limit=100):
    try:
        remote_records = data_backend().load_consent_records(person_id=person_id, consent_type=consent_type, status=status, limit=limit)
        if remote_records is not None:
            return [normalize_consent_record(r) for r in remote_records]
    except Exception as e:
        if data_backend().enabled() and not is_missing_table_error(e):
            raise e
        log_fallback_exception("load consent records from Supabase", e)
    records = read_json_file(CONSENT_RECORDS_PATH, [])
    if not isinstance(records, list):
        records = []
    records = [normalize_consent_record(r) for r in records]
    if person_id:
        records = [r for r in records if r.get("personId") == person_id]
    if consent_type:
        records = [r for r in records if r.get("consentType") == consent_type]
    if status:
        records = [r for r in records if r.get("status") == status]
    return records[-limit:]


def grant_consent_record(record):
    record = normalize_consent_record({**(record or {}), "status": "granted", "grantedAt": utc_now()})
    try:
        remote_record = data_backend().append_consent_record(record)
        if remote_record is not None:
            return normalize_consent_record(remote_record), "supabase"
    except Exception as e:
        if data_backend().enabled() and not is_missing_table_error(e):
            raise e
        log_fallback_exception("grant consent record in Supabase", e)
    records = read_json_file(CONSENT_RECORDS_PATH, [])
    if not isinstance(records, list):
        records = []
    records.append(record)
    write_json_file(CONSENT_RECORDS_PATH, records[-2000:])
    return record, "json"


def revoke_consent_record(record_id=None, person_id=None, consent_type=None, revoked_by_person_id=None):
    patch = {
        "status": "revoked",
        "revokedAt": utc_now(),
        "revokedByPersonId": revoked_by_person_id or PRIMARY_CARE_RECIPIENT_ID,
    }
    try:
        remote_record = data_backend().revoke_consent_record(record_id, person_id=person_id, consent_type=consent_type, patch=patch)
        if remote_record is not None:
            return normalize_consent_record(remote_record), "supabase"
    except Exception as e:
        if data_backend().enabled() and not is_missing_table_error(e):
            raise e
        log_fallback_exception("revoke consent record in Supabase", e)
    records = read_json_file(CONSENT_RECORDS_PATH, [])
    if not isinstance(records, list):
        records = []
    next_records = []
    updated = None
    for record in records:
        current = normalize_consent_record(record)
        matches_id = bool(record_id and current.get("id") == record_id)
        matches_type = bool((not record_id) and person_id and consent_type and current.get("personId") == person_id and current.get("consentType") == consent_type and current.get("status") == "granted")
        if matches_id or matches_type:
            current = normalize_consent_record({
                **current,
                "status": "revoked",
                "revokedAt": patch["revokedAt"],
                "evidence": {**(current.get("evidence") or {}), "revokedByPersonId": patch["revokedByPersonId"]},
            })
            updated = current
        next_records.append(current)
    write_json_file(CONSENT_RECORDS_PATH, next_records[-2000:])
    return (updated, "json") if updated else (None, "not_found")


def consent_records_response(data):
    data = data or {}
    action = data.get("action") or "list"
    if action in ("grant", "create"):
        record, backend = grant_consent_record(data.get("record") or data)
        return {"ok": True, "record": record, "backend": backend}
    if action == "revoke":
        record_id = data.get("id") or data.get("recordId") or data.get("record_id")
        person_id = data.get("personId") or data.get("person_id")
        consent_type = data.get("consentType") or data.get("consent_type")
        if not record_id and not (person_id and consent_type):
            return {"ok": False, "error": "consent_record_or_type_required"}
        record, backend = revoke_consent_record(
            record_id=record_id,
            person_id=person_id,
            consent_type=consent_type,
            revoked_by_person_id=data.get("revokedByPersonId") or data.get("revoked_by_person_id"),
        )
        if record is None:
            return {"ok": False, "error": backend}
        return {"ok": True, "record": record, "backend": backend}
    person_id = data.get("personId") or data.get("person_id")
    consent_type = data.get("consentType") or data.get("consent_type")
    status = data.get("status")
    limit = int(data.get("limit") or 100)
    return {"ok": True, "records": load_consent_records(person_id=person_id, consent_type=consent_type, status=status, limit=limit)}

FAMILY_ACTIVITY_TYPES = {"walk", "quiz", "event", "vote", "draw", "custom"}
FAMILY_ACTIVITY_STATUSES = {"draft", "active", "completed", "archived", "cancelled"}
FAMILY_PARTICIPANT_STATUSES = {"invited", "accepted", "declined", "completed"}

def normalize_family_activity(activity):
    activity = activity or {}
    activity_id = str(activity.get("id") or ("fam_act_" + uuid.uuid4().hex[:10]))
    activity_type = activity.get("type") or activity.get("activityType") or activity.get("activity_type") or "custom"
    status = activity.get("status") or "active"
    participants = activity.get("participants") if isinstance(activity.get("participants"), list) else []
    return {
        "id": activity_id,
        "familyGroupId": activity.get("familyGroupId") or activity.get("family_group_id") or "local-demo-family",
        "ownerPersonId": activity.get("ownerPersonId") or activity.get("owner_person_id") or PRIMARY_CARE_RECIPIENT_ID,
        "type": activity_type if activity_type in FAMILY_ACTIVITY_TYPES else "custom",
        "title": str(activity.get("title") or "Family activity").strip()[:120] or "Family activity",
        "status": status if status in FAMILY_ACTIVITY_STATUSES else "active",
        "startsAt": activity.get("startsAt") or activity.get("starts_at"),
        "endsAt": activity.get("endsAt") or activity.get("ends_at"),
        "payload": clamp_nested_text(activity.get("payload") or {}),
        "result": clamp_nested_text(activity.get("result") or {}),
        "participants": [normalize_family_activity_participant(p) for p in participants],
        "createdAt": activity.get("createdAt") or activity.get("created_at") or utc_now(),
        "updatedAt": activity.get("updatedAt") or activity.get("updated_at") or utc_now(),
        "archivedAt": activity.get("archivedAt") or activity.get("archived_at"),
    }


def normalize_family_activity_participant(participant):
    participant = participant or {}
    status = participant.get("status") or "invited"
    return {
        "id": participant.get("id") or "",
        "activityId": participant.get("activityId") or participant.get("family_activity_id"),
        "personId": participant.get("personId") or participant.get("person_id") or PRIMARY_CARE_RECIPIENT_ID,
        "role": participant.get("role") or "participant",
        "status": status if status in FAMILY_PARTICIPANT_STATUSES else "invited",
        "contribution": clamp_nested_text(participant.get("contribution") or {}),
        "response": clamp_nested_text(participant.get("response") or {}),
        "createdAt": participant.get("createdAt") or participant.get("created_at"),
        "updatedAt": participant.get("updatedAt") or participant.get("updated_at") or utc_now(),
    }


def load_family_activities(family_group_id=None, status=None, limit=100):
    try:
        remote_activities = data_backend().load_family_activities(family_group_id=family_group_id, status=status, limit=limit)
        if remote_activities is not None:
            return [normalize_family_activity(a) for a in remote_activities]
    except Exception as e:
        if data_backend().enabled() and not is_missing_table_error(e):
            raise e
        log_fallback_exception("load family activities from Supabase", e)
    activities = read_json_file(FAMILY_ACTIVITIES_PATH, [])
    if not isinstance(activities, list):
        activities = []
    activities = [normalize_family_activity(a) for a in activities]
    if family_group_id:
        activities = [a for a in activities if a.get("familyGroupId") == family_group_id]
    if status:
        activities = [a for a in activities if a.get("status") == status]
    return activities[-limit:]


def save_family_activity(activity):
    activity = normalize_family_activity({**(activity or {}), "updatedAt": utc_now()})
    try:
        remote_activity = data_backend().save_family_activity(activity)
        if remote_activity is not None:
            return normalize_family_activity(remote_activity), "supabase"
    except Exception as e:
        if data_backend().enabled() and not is_missing_table_error(e):
            raise e
        log_cloud_write_fallback("save family activity to Supabase", e)
    activities = load_family_activities(limit=1000)
    next_activities = [a for a in activities if a.get("id") != activity.get("id")]
    next_activities.append(activity)
    write_json_file(FAMILY_ACTIVITIES_PATH, next_activities[-1000:])
    return activity, "json"


def save_family_activity_participant(activity_id, participant):
    participant = normalize_family_activity_participant({**(participant or {}), "activityId": activity_id, "updatedAt": utc_now()})
    try:
        remote_participant = data_backend().save_family_activity_participant(activity_id, participant)
        if remote_participant is not None:
            return normalize_family_activity_participant(remote_participant), "supabase"
    except Exception as e:
        if data_backend().enabled() and not is_missing_table_error(e):
            raise e
        log_cloud_write_fallback("save family activity participant to Supabase", e)
    activities = load_family_activities(limit=1000)
    next_activities = []
    for activity in activities:
        if activity.get("id") == activity_id:
            participants = [p for p in activity.get("participants", []) if p.get("personId") != participant.get("personId")]
            participants.append(participant)
            activity = {**activity, "participants": participants, "updatedAt": utc_now()}
        next_activities.append(activity)
    write_json_file(FAMILY_ACTIVITIES_PATH, next_activities[-1000:])
    return participant, "json"


def family_activity_response(data):
    data = data or {}
    action = data.get("action") or "list"
    if action == "save":
        activity, backend = save_family_activity(data.get("activity") or data)
        return {"ok": True, "activity": activity, "backend": backend}
    if action == "participant":
        activity_id = data.get("activityId") or data.get("activity_id")
        if not activity_id:
            return {"ok": False, "error": "activity_id_required"}
        participant, backend = save_family_activity_participant(activity_id, data.get("participant") or data)
        return {"ok": True, "participant": participant, "backend": backend}
    family_group_id = data.get("familyGroupId") or data.get("family_group_id")
    status = data.get("status")
    limit = int(data.get("limit") or 100)
    activities = load_family_activities(family_group_id=family_group_id, status=status, limit=limit)
    return {"ok": True, "activities": activities}


def wellbeing_log_response(data):
    """情緒球手動打卡：寫一筆『自我回報』心情訊號，與聊聊觀察同一本帳（wellbeing_signals）。"""
    data = data or {}
    person_id = data.get("personId") or data.get("person_id") or PRIMARY_CARE_RECIPIENT_ID
    mood = str(data.get("mood") or "平靜").strip()[:40] or "平靜"
    # moodKey 是 0-5 的數字（0＝開心也是合法值），不能轉成字串；只有真的塞字串進來才截
    mood_key = data.get("moodKey")
    if isinstance(mood_key, str):
        mood_key = mood_key[:40]
    try:
        import perception_engine
        d = perception_engine.now_context()["date"]
    except Exception:
        d = time.strftime("%Y-%m-%d")
    signal = {
        "id": "wb_" + uuid.uuid4().hex[:10],
        "personId": person_id,
        "date": d,
        "modality": "manual",
        "signalType": "mood",
        "source": "self-report",
        "mood": mood,
        "moodKey": mood_key,
        "moodColor": clamp_nested_text(data.get("moodColor") or {}, 80),
        "level": data.get("level") if data.get("level") is not None else 3,
        "levelLabel": mood,
        "confidence": 1.0,
        "isMedicalInference": False,
        "createdAt": utc_now(),
    }
    signal = append_wellbeing_signal(signal)
    # 追蹤：心情打卡記一筆 product event（後台「心情」面板未來的真資料源；失敗不影響打卡）
    try:
        append_product_event({
            "eventName": "mood_logged",
            "personId": person_id,
            "source": "munea-api",
            "properties": {"mood": mood, "moodKey": mood_key, "level": signal.get("level")},
        })
    except Exception as e:
        log_fallback_exception("emit mood_logged product event", e)
    return {"ok": True, "signal": signal}


def wellbeing_recent_response(data):
    """情緒球讀取：近期原始心情訊號（含時間），前端用來算當前色與當天主色。"""
    data = data or {}
    person_id = data.get("personId") or data.get("person_id") or PRIMARY_CARE_RECIPIENT_ID
    limit = int(data.get("limit") or 400)
    signals = load_wellbeing_signals(person_id, limit=limit)
    out = []
    for sig in signals:
        if sig.get("signalType") and sig.get("signalType") != "mood":
            continue
        out.append({
            "mood": sig.get("mood"),
            "moodKey": sig.get("moodKey"),
            "moodColor": sig.get("moodColor"),
            "level": sig.get("level"),
            "source": sig.get("source") or ("self-report" if sig.get("modality") == "manual" else "observation"),
            "date": sig.get("date"),
            "createdAt": sig.get("createdAt"),
        })
    return {"ok": True, "signals": out}


def wellbeing_trend_response(data):
    """心情趨勢（餵 App 心情天氣卡）：近 N 天每日聚合＋個人基準線＋溫柔提示判斷。
    鐵律：給的是觀察與天氣等級，絕無 0-100 分數、絕無臨床字眼。"""
    data = data or {}
    person_id = data.get("personId") or data.get("person_id") or PRIMARY_CARE_RECIPIENT_ID
    days = int(data.get("days") or 7)
    signals = load_wellbeing_signals(person_id, limit=500)
    by_date = {}
    for s in signals:
        d = s.get("date")
        if d:
            by_date.setdefault(d, []).append(s)
    dates = sorted(by_date.keys())
    daily = []
    for d in dates[-days:]:
        rows = by_date[d]
        avg = sum(r.get("level", 3) for r in rows) / len(rows)
        latest = rows[-1]
        moods = [r.get("mood") for r in rows if r.get("mood")]
        dominant = latest.get("mood") or "平穩"  # 日總結＝最近一次為主
        daily.append({
            "date": d,
            "mood": dominant,
            "moodColor": latest.get("moodColor"),
            "mixed": len(set(moods)) > 1,          # 當天不只一種心情 → 顯示層加小點
            "chats": len(rows),
            "level": round(avg, 1),
            "levelLabel": dominant,
            "voiceObs": latest.get("voiceObs"),
            "chatObs": latest.get("chatObs"),
            "topics": latest.get("topics") or [],
            "signals": [{                          # 點該日展開：每次聊天各自的心情＋一句觀察
                "mood": r.get("mood"),
                "oneLine": r.get("wordObs") or r.get("chatObs") or "",
                "createdAt": r.get("createdAt"),
            } for r in rows],
        })
    # 個人基準線＝再往前 14 天的平均（跟自己比、不跟量表比）
    base_dates = dates[:-3] if len(dates) > 3 else []
    base_rows = [r for d in base_dates[-14:] for r in by_date[d]]
    baseline = round(sum(r.get("level", 3) for r in base_rows) / len(base_rows), 2) if base_rows else None
    recent_rows = [r for d in dates[-3:] for r in by_date[d]]
    recent = round(sum(r.get("level", 3) for r in recent_rows) / len(recent_rows), 2) if recent_rows else None
    concern = bool(baseline and recent and len(recent_rows) >= 2 and recent <= baseline - 0.8)
    gentle_note = ""
    if concern:
        gentle_note = "這幾天聊天比平常安靜一些。不一定有什麼事——但也許是打通電話回家的好時機。"
    import perception_engine
    return {"ok": True, "personId": person_id, "daily": daily,
            "baseline": baseline, "recent": recent,
            "gentleConcern": concern, "gentleNote": gentle_note,
            "display": {"moodMap": perception_engine.MOOD_CATEGORIES,   # 六類心情圖譜（App 直接取色）
                        "selfView": "today_only",                        # 自己只看今天；週/月在圖表頁
                        "rule": "觀察不是判定；絕無分數、絕無臨床字眼"}}


def load_care_schedule(person_id=None):
    remote_items = load_routine_reminders(person_id=person_id, status="active", limit=500)
    if remote_items:
        return [routine_reminder_to_care_item(item) for item in remote_items]
    items = read_json_file(CARE_SCHEDULE_PATH, [])
    if not isinstance(items, list):
        items = []
    if person_id:
        items = [i for i in items if i.get("personId") in (None, person_id)]
    return items


def today_care_items(person_id=None):
    """今天的照護行事曆（回診/用藥日/重要日子）：date 精確比對或 weekday 每週重複。"""
    import perception_engine
    ctx = perception_engine.now_context()
    out = []
    for it in load_care_schedule(person_id):
        if it.get("date") == ctx["date"] or (it.get("weekday") and it.get("weekday") == ctx["weekday"]):
            if it.get("label"):
                out.append(it["label"])
    return out


def care_schedule_response(data):
    data = data or {}
    action = data.get("action") or "list"
    person_id = data.get("personId") or data.get("person_id") or PRIMARY_CARE_RECIPIENT_ID
    if action == "add":
        reminder = {
            "personId": person_id,
            "title": (data.get("label") or data.get("title") or "").strip()[:80],
            "type": data.get("type") or data.get("reminderType") or data.get("reminder_type") or "routine",
            "schedule": {"date": data.get("date"), "weekday": data.get("weekday"), **(data.get("schedule") or {})},
            "status": "active",
        }
        item, backend = save_routine_reminder(reminder)
        return {"ok": True, "action": "add", "item": routine_reminder_to_care_item(item), "backend": backend}
    if action == "remove":
        rid = data.get("id")
        item, backend = update_routine_reminder(rid, {"status": "archived"})
        return {"ok": True, "action": "remove", "id": rid, "backend": backend, "item": item}
    return {"ok": True, "action": "list", "items": load_care_schedule(person_id),
            "today": today_care_items(person_id)}

ROUTINE_REMINDER_TYPES = {"medication", "routine", "check_in", "custom"}
ROUTINE_REMINDER_STATUSES = {"active", "paused", "archived"}

def normalize_routine_reminder(item):
    item = item or {}
    reminder_type = item.get("type") or item.get("reminderType") or item.get("reminder_type") or "routine"
    status = item.get("status") or "active"
    title = item.get("title") or item.get("label") or "Routine reminder"
    schedule = dict(item.get("schedule") or {})
    # 用藥照片只留使用者裝置本機、不進雲端（隱私政策對外承諾）。
    # 伺服器端強制剝除，因為已安裝的舊版 App 仍會在 schedule 夾帶 base64 照片。
    schedule.pop("photo", None)
    for key in ("date", "weekday", "time", "times", "dosage", "note", "repeat"):
        if key in item and item.get(key) is not None:
            schedule.setdefault(key, item.get(key))
    return {
        "id": str(item.get("id") or ("rr_" + uuid.uuid4().hex[:10])),
        "accountId": item.get("accountId") or item.get("account_id") or "local-demo-account",
        "personId": item.get("personId") or item.get("person_id") or PRIMARY_CARE_RECIPIENT_ID,
        "title": str(title).strip()[:120] or "Routine reminder",
        "type": reminder_type if reminder_type in ROUTINE_REMINDER_TYPES else "custom",
        "status": status if status in ROUTINE_REMINDER_STATUSES else "active",
        "schedule": clamp_nested_text(schedule),
        "createdAt": item.get("createdAt") or item.get("created_at") or utc_now(),
        "updatedAt": item.get("updatedAt") or item.get("updated_at") or utc_now(),
        "deletedAt": item.get("deletedAt") or item.get("deleted_at"),
    }


def routine_reminder_to_care_item(item):
    reminder = normalize_routine_reminder(item)
    schedule = reminder.get("schedule") or {}
    return {
        "id": reminder.get("id"),
        "personId": reminder.get("personId"),
        "label": reminder.get("title"),
        "date": schedule.get("date"),
        "weekday": schedule.get("weekday"),
        "type": reminder.get("type"),
        "status": reminder.get("status"),
        "schedule": schedule,
        "createdAt": reminder.get("createdAt"),
        "updatedAt": reminder.get("updatedAt"),
    }


def load_routine_reminders(person_id=None, status=None, limit=100):
    try:
        remote_items = data_backend().load_routine_reminders(person_id=person_id, status=status, limit=limit)
        if remote_items is not None:
            return [normalize_routine_reminder(item) for item in remote_items]
    except Exception as e:
        if data_backend().enabled() and not is_missing_table_error(e):
            raise e
        log_fallback_exception("load routine reminders from Supabase", e)
    items = read_json_file(CARE_SCHEDULE_PATH, [])
    if not isinstance(items, list):
        items = []
    items = [normalize_routine_reminder(item) for item in items]
    if person_id:
        items = [item for item in items if item.get("personId") in (None, person_id)]
    if status:
        items = [item for item in items if item.get("status") == status]
    return items[-limit:]


def save_routine_reminder(item):
    reminder = normalize_routine_reminder({**(item or {}), "updatedAt": utc_now()})
    try:
        remote_item = data_backend().save_routine_reminder(reminder)
        if remote_item is not None:
            return normalize_routine_reminder(remote_item), "supabase"
    except Exception as e:
        if data_backend().enabled() and not is_missing_table_error(e):
            raise e
        log_cloud_write_fallback("save routine reminder to Supabase", e)
    items = load_routine_reminders(limit=1000)
    next_items = [item for item in items if item.get("id") != reminder.get("id")]
    next_items.append(reminder)
    write_json_file(CARE_SCHEDULE_PATH, next_items[-1000:])
    return reminder, "json"


def update_routine_reminder(reminder_id, patch):
    if not reminder_id:
        return None, "reminder_id_required"
    patch = patch or {}
    try:
        remote_item = data_backend().update_routine_reminder(reminder_id, patch)
        if remote_item is not None:
            return normalize_routine_reminder(remote_item), "supabase"
    except Exception as e:
        if data_backend().enabled() and not is_missing_table_error(e):
            raise e
        log_cloud_write_fallback("update routine reminder in Supabase", e)
    items = load_routine_reminders(limit=1000)
    updated = None
    next_items = []
    for item in items:
        if item.get("id") == reminder_id:
            merged_schedule = {**(item.get("schedule") or {}), **(patch.get("schedule") or {})}
            item = normalize_routine_reminder({**item, **patch, "schedule": merged_schedule, "updatedAt": utc_now()})
            updated = item
        next_items.append(item)
    write_json_file(CARE_SCHEDULE_PATH, next_items[-1000:])
    return (updated, "json") if updated else (None, "not_found")


def routine_reminders_response(data):
    data = data or {}
    action = data.get("action") or "list"
    if action in ("save", "create", "add"):
        item, backend = save_routine_reminder(data.get("reminder") or data.get("item") or data)
        return {"ok": True, "reminder": item, "backend": backend}
    if action in ("update", "patch", "archive", "pause", "activate"):
        reminder_id = data.get("id") or data.get("reminderId") or data.get("reminder_id")
        patch = data.get("patch") or data
        if action == "archive":
            patch = {**patch, "status": "archived"}
        elif action == "pause":
            patch = {**patch, "status": "paused"}
        elif action == "activate":
            patch = {**patch, "status": "active"}
        item, backend = update_routine_reminder(reminder_id, patch)
        if item is None:
            return {"ok": False, "error": backend}
        return {"ok": True, "reminder": item, "backend": backend}
    person_id = data.get("personId") or data.get("person_id")
    status = data.get("status")
    limit = int(data.get("limit") or 100)
    return {"ok": True, "reminders": load_routine_reminders(person_id=person_id, status=status, limit=limit)}


MEDICATION_DOSE_STATUSES = {"scheduled", "taken", "snoozed", "skipped", "missed"}


def normalize_medication_dose(item):
    item = item or {}
    status = item.get("status") or "scheduled"
    scheduled_date = str(item.get("scheduledDate") or item.get("scheduled_date") or utc_now()[:10])[:10]
    try:
        datetime.strptime(scheduled_date, "%Y-%m-%d")
    except (TypeError, ValueError):
        scheduled_date = utc_now()[:10]
    try:
        expected_count = int(item.get("expectedCount") or item.get("expected_count") or 0)
    except (TypeError, ValueError):
        expected_count = 0
    dose_key = str(item.get("doseKey") or item.get("dose_key") or "").strip()[:240]
    return {
        "id": str(item.get("id") or ("md_" + uuid.uuid4().hex[:16])),
        "accountId": item.get("accountId") or item.get("account_id") or "local-demo-account",
        "personId": item.get("personId") or item.get("person_id") or PRIMARY_CARE_RECIPIENT_ID,
        "reminderId": item.get("reminderId") or item.get("reminder_id"),
        "doseKey": dose_key,
        "medicationName": str(item.get("medicationName") or item.get("medication_name") or "用藥")[:160],
        "slot": str(item.get("slot") or item.get("slotLabel") or item.get("slot_label") or "")[:80],
        "scheduledDate": scheduled_date,
        "scheduledAt": item.get("scheduledAt") or item.get("scheduled_at"),
        "expectedCount": max(0, min(100, expected_count)),
        "status": status if status in MEDICATION_DOSE_STATUSES else "scheduled",
        "takenAt": item.get("takenAt") or item.get("taken_at") if status == "taken" else None,
        "source": str(item.get("source") or "munea-app")[:80],
        "timezone": str(item.get("timezone") or "Asia/Taipei")[:80],
        "metadata": clamp_nested_text(item.get("metadata")) if isinstance(item.get("metadata"), dict) else {},
        "createdAt": item.get("createdAt") or item.get("created_at") or utc_now(),
        "updatedAt": item.get("updatedAt") or item.get("updated_at") or utc_now(),
    }


def load_medication_doses(person_id=None, start_date=None, end_date=None, limit=1000):
    limit = max(1, min(5000, int(limit or 1000)))
    try:
        remote_items = data_backend().load_medication_doses(
            person_id=person_id, start_date=start_date, end_date=end_date, limit=limit
        )
        if remote_items is not None:
            return [normalize_medication_dose(item) for item in remote_items]
    except Exception as e:
        if data_backend().enabled() and not is_missing_table_error(e):
            raise e
        log_fallback_exception("load medication doses from Supabase", e)
    items = read_json_file(MEDICATION_DOSES_PATH, [])
    if not isinstance(items, list):
        items = []
    items = [normalize_medication_dose(item) for item in items]
    if person_id:
        items = [item for item in items if item.get("personId") == person_id]
    if start_date:
        items = [item for item in items if item.get("scheduledDate", "") >= str(start_date)[:10]]
    if end_date:
        items = [item for item in items if item.get("scheduledDate", "") <= str(end_date)[:10]]
    items.sort(key=lambda item: (item.get("scheduledDate") or "", item.get("updatedAt") or ""), reverse=True)
    return items[:limit]


def save_medication_dose(item):
    dose = normalize_medication_dose({**(item or {}), "updatedAt": utc_now()})
    if not dose.get("doseKey"):
        return None, "dose_key_required"
    try:
        remote_item = data_backend().save_medication_dose(dose)
        if remote_item is not None:
            return normalize_medication_dose(remote_item), "supabase"
    except Exception as e:
        if data_backend().enabled() and not is_missing_table_error(e):
            raise e
        log_cloud_write_fallback("save medication dose to Supabase", e)
    items = load_medication_doses(limit=5000)
    identity = (dose.get("personId"), dose.get("doseKey"))
    next_items = [item for item in items if (item.get("personId"), item.get("doseKey")) != identity]
    next_items.append(dose)
    write_json_file(MEDICATION_DOSES_PATH, next_items[-10000:])
    return dose, "json"


def medication_doses_response(data):
    data = data or {}
    action = (data.get("action") or "list").lower()
    if action in ("save", "upsert", "record"):
        dose, backend = save_medication_dose(data.get("dose") or data.get("item") or data)
        if dose is None:
            return {"ok": False, "error": backend}
        return {"ok": True, "dose": dose, "backend": backend}
    return {
        "ok": True,
        "doses": load_medication_doses(
            person_id=data.get("personId") or data.get("person_id"),
            start_date=data.get("startDate") or data.get("start_date"),
            end_date=data.get("endDate") or data.get("end_date"),
            limit=data.get("limit") or 1000,
        ),
    }


def _care_week_person_in_caller_circle(requested_person_id, family_group_id):
    """payload 的 personId 只有在跟請求者同一個家庭圈時才採信——判定方式照既有
    家人名單 load_family_members 這套（跟「設定 → 全家健康圈」讀的是同一份資料），
    不另立一套身分比對。查不到名單就當作不是同一圈（寧可退回本人，不猜）。"""
    try:
        members = load_family_members(family_group_id=family_group_id, limit=200)
    except Exception as e:
        log_fallback_exception("load family members for care week personId check", e)
        return False
    return any(
        str(member.get("id")) == str(requested_person_id)
        for member in (members or [])
        if member.get("id")
    )


def care_week_response(data):
    """POST /care-week：這個人這一週跟沐寧之間發生的事，排成一頁事實（補助案 C2／B4）。

    規矩同 visit_summary_response，一條不少：
    · 只認已驗證身分（_current_person_id）當起點；payload 的 personId 只有在跟請求者
      同一個家庭圈時才採信（家人圈互看週摘要），否則一律悄悄退回本人——
      查不出是不是同一家人，寧可只給自己的，不給錯的人；退回時留一筆
      log_fallback_exception，不悄悄吞掉（查得到是誰傳了什麼）。
    · 任何一路撈失敗都寫進 partial 回報，不可悄悄少一塊（少了「守護腦」那段看起來就像「這週很平安」）。
    · 不呼叫 AI；組裝全在 care_week 純函式。
    機構端（一個機構一份）要等「機構照護模式」的同意規則定案才接；這裡先給本人與家庭圈。
    """
    data = data or {}
    person_id = _current_person_id()
    if not person_id:
        return {"ok": False, "error": "identity_required"}
    requested_person_id = data.get("personId") or data.get("person_id")
    if requested_person_id and str(requested_person_id) != str(person_id):
        family_group_id = _current_family_group_id()
        if _care_week_person_in_caller_circle(requested_person_id, family_group_id):
            person_id = str(requested_person_id)
        else:
            log_fallback_exception(
                "care week personId rejected (not in caller's family circle)",
                ValueError("requested=%r caller=%r familyGroupId=%r" % (
                    requested_person_id, person_id, family_group_id,
                )),
            )
    try:
        days = int(data.get("days") or care_week.DEFAULT_DAYS)
    except (TypeError, ValueError):
        days = care_week.DEFAULT_DAYS
    days = max(1, min(31, days))
    settings = {}
    raw_no_contact = data.get("noContactDays")
    if raw_no_contact is not None:
        try:
            settings["noContactDays"] = max(1, min(30, int(raw_no_contact)))
        except (TypeError, ValueError) as e:
            # 壞值退預設（3 天），但要留一筆——悄悄吞掉就查不到是誰傳了什麼（後端 fallback 記錄契約）
            log_fallback_exception("parse noContactDays for care week", e)
    try:
        import perception_engine
        today = (perception_engine.now_context() or {}).get("date") or ""
    except Exception:
        today = ""

    partial = []
    signals, summaries, events = [], [], []
    try:
        signals = [
            s for s in (load_wellbeing_signals(person_id, limit=500) or [])
            if isinstance(s, dict) and str(s.get("personId") or person_id) == str(person_id)
        ]
    except Exception as e:
        log_fallback_exception("load wellbeing signals for care week", e)
        partial.append("mood")
    try:
        summaries = [
            s for s in (load_conversation_summaries(person_id=person_id, limit=300) or [])
            if isinstance(s, dict) and str(s.get("personId") or person_id) == str(person_id)
        ]
    except Exception as e:
        log_fallback_exception("load conversation summaries for care week", e)
        partial.append("contact")
    try:
        start, _end = care_week.period_bounds(days, today or None)
        since_iso = (start - timedelta(days=1)).strftime("%Y-%m-%dT00:00:00Z")
        mine = [ev for ev in load_product_events(since_iso=since_iso, limit=2000) or []
                if isinstance(ev, dict) and ev.get("eventName") == "guardian_risk_evaluated"
                and str(ev.get("personId") or "") == str(person_id)]
        # 寧寧自己講的話不算；提到受暴受剝削的不進家人週摘要（加害人可能就是家人；內部告警照發、由營運處理）——
        # 同一通只要有一筆提到受暴，那通每一筆都不進（#717 第二張；規則在 care_week.guardian_events_shareable）
        for ev in care_week.guardian_events_shareable(mine):
            props = ev.get("properties") or {}
            events.append({
                "eventTime": ev.get("eventTime") or ev.get("createdAt"),
                "riskLevel": props.get("riskLevel") or props.get("risk_level"),
                "categories": props.get("categories") or [],
            })
    except Exception as e:
        log_fallback_exception("load guardian events for care week", e)
        partial.append("safety")

    week = care_week.build_person_week({"id": person_id}, signals, summaries, events, today=today or None, days=days)
    week["measured"]["note"] = "這一版還沒接在家量測資料；要看血壓、心跳、用藥請用就診摘要。"
    week["partial"] = partial
    anomalies = care_week.detect_anomalies(week, settings)
    return {"ok": True, "week": week, "anomalies": anomalies, "text": care_week.render_text(week, anomalies), "partial": partial}


def visit_summary_response(data):
    """POST /visit-summary：組一份帶去給醫生看的就診摘要（M1 · F2/F3）。

    為什麼摘要在 Brain 組、不在 App 組：症狀時間軸的來源是記憶層（memory_items），
    那是伺服器端的東西，App 根本拿不到。所以由這裡撈齊三種資料、交給 visit_summary
    純函式組裝，App 只負責畫和存快照（存快照＝診間離線也打得開，且不受記憶淘汰影響）。

    **認人只認已驗證身分**：一律用 _current_person_id()，絕不採信 payload 裡的 personId
    （那可以偽造）。沿用 load_health_context／voice_health_context 同一條規矩——
    健康資料把 A 的講給 B 聽，比不講嚴重得多。

    **部分資料讀不到要說出來**：任何一路撈失敗都記進 partial 回報上去。
    一份少了血壓的摘要看起來就像「他都沒量」，醫師會據此判斷——
    悄悄少一塊比整份失敗更危險（延續 visit_summary 鐵律 6）。
    """
    data = data or {}
    person_id = _current_person_id()
    if not person_id:
        # 認不出人就不給，不猜、不退預設身分——寧可空手，不可張冠李戴
        return {"ok": False, "error": "identity_required"}

    try:
        period_days = int(data.get("periodDays") or data.get("period_days") or visit_summary.DEFAULT_PERIOD)
    except (TypeError, ValueError):
        period_days = visit_summary.DEFAULT_PERIOD
    if period_days not in visit_summary.PERIOD_DAYS:
        period_days = visit_summary.DEFAULT_PERIOD

    try:
        import perception_engine
        today = (perception_engine.now_context() or {}).get("date") or ""
    except Exception:
        today = ""
    start, end = visit_summary.period_bounds(period_days, today or None)

    partial = []
    health_log, doses, memories = None, None, None

    try:
        state = family_state_response({"action": "load", "familyGroupId": _current_family_group_id() or "shared"})
        vitals = (state.get("state") or {}).get("vitals") or {}
        if isinstance(vitals, dict):
            health_log = vitals.get(person_id)
    except Exception as e:
        log_fallback_exception("load vitals for visit summary", e)
        partial.append("vitals")

    try:
        doses = load_medication_doses(
            person_id=person_id,
            start_date=start.strftime("%Y-%m-%d"),
            end_date=end.strftime("%Y-%m-%d"),
            limit=2000,
        )
    except Exception as e:
        log_fallback_exception("load medication doses for visit summary", e)
        partial.append("medication")

    try:
        # 上限放寬到 1000：60 天的摘要要撈得夠深，預設 200 會把早期症狀吃掉。
        # 再依 personId 過濾一次——本機 JSON 退路裡多個人的記憶是混在一起的，
        # 只靠後端 scope 不夠（同上：認錯人比沒有更嚴重）。
        memories = [
            item for item in (load_memory_items(limit=1000) or [])
            if isinstance(item, dict) and str(item.get("personId") or item.get("person_id") or person_id) == str(person_id)
        ]
    except Exception as e:
        log_fallback_exception("load memory items for visit summary", e)
        partial.append("symptoms")

    summary = visit_summary.build(
        period_days=period_days,
        memories=memories,
        health_log=health_log,
        doses=doses,
        today=today or None,
    )
    summary["partial"] = partial
    return {"ok": True, "summary": summary}


def _notification_identity():
    identity = REQUEST_DATA_IDENTITY.get() or {}
    return {
        "accountId": identity.get("accountId") or identity.get("account_id"),
        "personId": identity.get("personId") or identity.get("person_id"),
        "authUserId": identity.get("authUserId") or identity.get("auth_user_id"),
    }


def load_notification_settings(person_id=None):
    """通知中心設定（總開關＋分類）。沒存過＝預設值（推播關、分類全開）。"""
    identity = _notification_identity()
    person = person_id or identity.get("personId") or PRIMARY_CARE_RECIPIENT_ID
    backend = data_backend()
    if backend.enabled():
        try:
            row = backend.load_notification_settings(person)
            if row is not None:
                return notification_service.normalize_notification_settings(row)
        except Exception as e:
            if not is_missing_table_error(e):
                raise
            log_fallback_exception("load notification settings", e)
    items = read_json_file(NOTIFICATION_SETTINGS_PATH, {})
    row = items.get(person) if isinstance(items, dict) else None
    settings = notification_service.normalize_notification_settings(row or {})
    settings["personId"] = person
    return settings


def disable_all_push_devices():
    """總開關是跟著人的：在一支手機關掉，名下其他手機也要停，不然另一支會繼續跳（2026-12-23）。
    停不掉就丟例外，App 會記成「還沒同步」、下次打開再送一次。"""
    backend = data_backend()
    if backend.enabled():
        return backend.disable_push_devices_for_person()
    identity = _notification_identity()
    if not identity.get("personId"):
        return 0
    items, count, now = read_json_file(PUSH_DEVICES_PATH, []), 0, notification_service.utc_now()
    for item in items if isinstance(items, list) else []:
        if item.get("personId") == identity["personId"] and not item.get("invalidatedAt"):
            item.update(notificationsEnabled=False, invalidatedAt=now, updatedAt=now)
            count += 1
    if count:
        write_json_file(PUSH_DEVICES_PATH, items)
    return count


def save_notification_settings(patch, person_id=None):
    """只收 pushEnabled 與四個分類；其他欄位一律忽略。冪等。"""
    current = load_notification_settings(person_id)
    merged = dict(current)
    if isinstance(patch, dict):
        if "pushEnabled" in patch:
            merged["pushEnabled"] = bool(patch["pushEnabled"])
        cats = patch.get("categories")
        if isinstance(cats, dict):
            merged["categories"] = {
                **current["categories"],
                **{k: bool(v) for k, v in cats.items()
                   if k in notification_service.NOTIFICATION_CATEGORIES},
            }
    merged["updatedAt"] = utc_now()
    backend = data_backend()
    if backend.enabled():
        try:
            saved = backend.save_notification_settings(merged)
            if saved is not None:
                return notification_service.normalize_notification_settings(saved)
        except Exception as e:
            if not is_missing_table_error(e):
                raise
            log_cloud_write_fallback("save notification settings", e)
    items = read_json_file(NOTIFICATION_SETTINGS_PATH, {})
    if not isinstance(items, dict):
        items = {}
    items[merged["personId"]] = merged
    write_json_file(NOTIFICATION_SETTINGS_PATH, items)
    return merged


def notification_settings_response(data):
    data = data or {}
    if str(data.get("action") or "get") == "set":
        settings = save_notification_settings(data)
        if data.get("pushEnabled") is False:
            disable_all_push_devices()
    else:
        settings = load_notification_settings()
    return {"ok": True, "settings": settings}


def load_push_devices(include_invalid=False, limit=20):
    backend = data_backend()
    if backend.enabled():
        items = backend.load_push_devices(include_invalid=include_invalid, limit=limit)
        return [notification_service.public_device(item) for item in items or []], "supabase"
    identity = _notification_identity()
    items = read_json_file(PUSH_DEVICES_PATH, [])
    if not isinstance(items, list):
        items = []
    items = [notification_service.normalize_device(item) for item in items]
    if identity.get("accountId"):
        items = [item for item in items if item.get("accountId") == identity.get("accountId")]
    if identity.get("personId"):
        items = [item for item in items if item.get("personId") == identity.get("personId")]
    if not include_invalid:
        items = [item for item in items if not item.get("invalidatedAt")]
    items.sort(key=lambda item: item.get("lastSeenAt") or "", reverse=True)
    return [notification_service.public_device(item) for item in items[:max(1, min(int(limit or 20), 100))]], "json"


def save_push_device(item):
    identity = _notification_identity()
    device = notification_service.normalize_device(item, identity=identity)
    error = notification_service.validate_device(device)
    if error:
        return None, error
    backend = data_backend()
    if backend.enabled():
        saved = backend.upsert_push_device(device)
        return notification_service.public_device(saved), "supabase"
    items = read_json_file(PUSH_DEVICES_PATH, [])
    if not isinstance(items, list):
        items = []
    existing = None
    next_items = []
    for raw in items:
        current = notification_service.normalize_device(raw)
        same_token = (
            current.get("tokenHash") == device.get("tokenHash")
            and current.get("environment") == device.get("environment")
            and current.get("bundleId") == device.get("bundleId")
        )
        if same_token:
            existing = current
            continue
        next_items.append(current)
    device["id"] = (existing or {}).get("id") or str(uuid.uuid4())
    device["createdAt"] = (existing or {}).get("createdAt") or notification_service.utc_now()
    device["updatedAt"] = notification_service.utc_now()
    device["invalidatedAt"] = None
    next_items.append(device)
    write_json_file(PUSH_DEVICES_PATH, next_items[-100:])
    return notification_service.public_device(device), "json"


def disable_push_device(device_id=None, token_hash=None):
    backend = data_backend()
    if backend.enabled():
        item = backend.disable_push_device(device_id=device_id, token_hash=token_hash)
        return (notification_service.public_device(item), "supabase") if item else (None, "push_device_not_found")
    identity = _notification_identity()
    items = read_json_file(PUSH_DEVICES_PATH, [])
    updated = None
    next_items = []
    for raw in items if isinstance(items, list) else []:
        item = notification_service.normalize_device(raw)
        owns = (
            (not identity.get("accountId") or item.get("accountId") == identity.get("accountId"))
            and (not identity.get("personId") or item.get("personId") == identity.get("personId"))
        )
        matches = item.get("id") == device_id or (token_hash and item.get("tokenHash") == token_hash)
        if owns and matches:
            item["notificationsEnabled"] = False
            item["invalidatedAt"] = notification_service.utc_now()
            item["updatedAt"] = notification_service.utc_now()
            updated = item
        next_items.append(item)
    write_json_file(PUSH_DEVICES_PATH, next_items[-100:])
    return (notification_service.public_device(updated), "json") if updated else (None, "push_device_not_found")


def push_devices_response(data):
    data = data or {}
    action = str(data.get("action") or "list").lower()
    if action in ("register", "save", "update_permission"):
        device, backend = save_push_device(data.get("device") or data)
        if device is None:
            return {"ok": False, "error": backend}
        if device.get("notificationsEnabled"):
            confirm_safety_contact_for_device(
                _notification_identity().get("personId") or (data.get("device") or data).get("personId"))
        return {"ok": True, "device": device, "backend": backend}
    if action in ("unregister", "disable"):
        item, backend = disable_push_device(
            device_id=data.get("id") or data.get("deviceId") or data.get("device_id"),
            token_hash=data.get("tokenHash") or data.get("token_hash"),
        )
        if item is None:
            return {"ok": False, "error": backend}
        return {"ok": True, "device": item, "backend": backend}
    devices, backend = load_push_devices(
        include_invalid=bool(data.get("includeInvalid") or data.get("include_invalid")),
        limit=data.get("limit") or 20,
    )
    return {"ok": True, "devices": devices, "backend": backend}


def enqueue_notification_event(item, recipient_person_id=None, actor_person_id=None):
    item = item or {}
    raw_event_type = str((item or {}).get("eventType") or (item or {}).get("event_type") or "").strip()
    if raw_event_type not in notification_service.EVENT_TYPES:
        return None, "notification_event_type_invalid"
    backend = data_backend()
    recipient_id = (
        recipient_person_id
        or item.get("recipientPersonId")
        or item.get("recipient_person_id")
    )
    metadata = item.get("metadata") if isinstance(item.get("metadata"), dict) else {}
    requested_locale = item.get("locale") or metadata.get("locale")
    devices = None
    if backend.enabled():
        locale_loader = getattr(backend, "notification_locale_for_person", None)
        resolved_locale = (
            locale_loader(recipient_id, requested_locale=requested_locale)
            if callable(locale_loader)
            else notification_service.notification_locale(requested_locale)
        )
    else:
        devices = read_json_file(PUSH_DEVICES_PATH, [])
        resolved_locale = notification_service.preferred_device_locale(
            devices if isinstance(devices, list) else [],
            recipient_id,
            requested_locale,
        )
    event = notification_service.normalize_event(
        {**item, "locale": resolved_locale},
        recipient_person_id=recipient_person_id,
        actor_person_id=actor_person_id,
    )
    error = notification_service.validate_event(event)
    if error:
        return None, error
    if backend.enabled():
        saved = backend.enqueue_notification_event(event)
        return notification_service.normalize_event(saved), "supabase"
    events = read_json_file(NOTIFICATION_EVENTS_PATH, [])
    if not isinstance(events, list):
        events = []
    if event.get("dedupeKey"):
        existing = next((candidate for candidate in events
                         if candidate.get("recipientPersonId") == event.get("recipientPersonId")
                         and candidate.get("dedupeKey") == event.get("dedupeKey")), None)
        if existing:
            return notification_service.normalize_event(existing), "json"
    events.append(event)
    write_json_file(NOTIFICATION_EVENTS_PATH, events[-10000:])

    devices = devices if isinstance(devices, list) else []
    deliveries = read_json_file(NOTIFICATION_DELIVERIES_PATH, [])
    deliveries = deliveries if isinstance(deliveries, list) else []
    # 通知中心設定：收件人關掉的類別只寫事件、不建推播投遞
    recipient_settings = load_notification_settings(event.get("recipientPersonId"))
    if not notification_service.push_allowed(recipient_settings, event.get("eventType")):
        devices = []
    for raw in devices if isinstance(devices, list) else []:
        device = notification_service.normalize_device(raw)
        if (device.get("personId") == event.get("recipientPersonId")
                and device.get("notificationsEnabled")
                and not device.get("invalidatedAt")
                and device.get("permissionStatus") in ("authorized", "provisional")):
            channel = notification_service.push_channel(device, event.get("eventType"))
            if not channel:
                continue
            delivery_key = f"{event['id']}:{device['id']}:{channel}"
            if any(candidate.get("deliveryKey") == delivery_key for candidate in deliveries):
                continue
            deliveries.append({
                "id": str(uuid.uuid4()),
                "deliveryKey": delivery_key,
                "eventId": event["id"],
                "deviceId": device["id"],
                "channel": channel,
                "status": "queued",
                "attemptCount": 0,
                "nextAttemptAt": notification_service.utc_now(),
                "createdAt": notification_service.utc_now(),
            })
    write_json_file(NOTIFICATION_DELIVERIES_PATH, deliveries[-20000:])
    return event, "json"


def load_notification_events(unread_only=False, include_archived=False, event_type=None, limit=100):
    backend = data_backend()
    if backend.enabled():
        items = backend.load_notification_events(
            unread_only=unread_only, include_archived=include_archived,
            event_type=event_type, limit=limit,
        )
        return [notification_service.normalize_event(item) for item in items or []], "supabase"
    identity = _notification_identity()
    items = read_json_file(NOTIFICATION_EVENTS_PATH, [])
    if not isinstance(items, list):
        items = []
    items = [notification_service.normalize_event(item) for item in items]
    if identity.get("personId"):
        items = [item for item in items if item.get("recipientPersonId") == identity.get("personId")]
    if unread_only:
        items = [item for item in items if not item.get("readAt")]
    if not include_archived:
        items = [item for item in items if not item.get("archivedAt")]
    if event_type:
        items = [item for item in items if item.get("eventType") == event_type]
    items.sort(key=lambda item: item.get("createdAt") or "", reverse=True)
    return items[:max(1, min(int(limit or 100), 500))], "json"


def update_notification_event(event_id, action):
    backend = data_backend()
    if backend.enabled():
        item = backend.mark_notification_event(event_id, action)
        return (notification_service.normalize_event(item), "supabase") if item else (None, "notification_not_found")
    identity = _notification_identity()
    items = read_json_file(NOTIFICATION_EVENTS_PATH, [])
    updated = None
    next_items = []
    for raw in items if isinstance(items, list) else []:
        item = notification_service.normalize_event(raw)
        if item.get("id") == event_id and (
            not identity.get("personId") or item.get("recipientPersonId") == identity.get("personId")
        ):
            item = notification_service.mark_event(item, action)
            updated = item
        next_items.append(item)
    write_json_file(NOTIFICATION_EVENTS_PATH, next_items[-10000:])
    return (updated, "json") if updated else (None, "notification_not_found")


def notification_events_response(data):
    data = data or {}
    action = str(data.get("action") or "list").lower()
    if action in ("read", "archive", "opened", "actioned"):
        event_id = data.get("id") or data.get("eventId") or data.get("event_id")
        if not event_id:
            return {"ok": False, "error": "notification_id_required"}
        try:
            item, backend = update_notification_event(event_id, action)
        except ValueError as error:
            return {"ok": False, "error": str(error)}
        if item is None:
            return {"ok": False, "error": backend}
        return {"ok": True, "notification": item, "backend": backend}
    items, backend = load_notification_events(
        unread_only=bool(data.get("unreadOnly") or data.get("unread_only")),
        include_archived=bool(data.get("includeArchived") or data.get("include_archived")),
        event_type=data.get("eventType") or data.get("event_type"),
        limit=data.get("limit") or 100,
    )
    return {
        "ok": True,
        "notifications": items,
        "unreadCount": sum(1 for item in items if not item.get("readAt")),
        "backend": backend,
    }


def apns_status():
    try:
        return apns_service.APNSConfig.from_env().status()
    except (OSError, ValueError) as error:
        return {
            "enabled": False,
            "missing": ["valid MUNEA_APNS_PRIVATE_KEY_PATH"],
            "error": type(error).__name__,
        }


def close_abandoned_calls():
    """App 斷線、被滑掉時沒辦法自己掛電話，通話帳要靠「45 秒沒心跳就結」收尾；但那支結帳只在有人
    撥下一通時才跑，沒人撥就一直掛著，分鐘照時鐘算下去（2026-12-24 排查重現：講 2 分鐘扣了 63 分鐘）。
    借每分鐘都會來敲的送通知排程順手結掉。失敗不影響送通知，下一分鐘會再試。"""
    try:
        backend = data_backend()
        return backend.close_expired_calls() if backend.enabled() else 0
    except Exception as e:
        log_fallback_exception("close abandoned calls", e)
        return None


def drain_notification_outbox_response(data=None):
    result = _drain_notification_outbox(data)
    return {**result, "closedCalls": close_abandoned_calls()}


def _drain_notification_outbox(data=None):
    data = data or {}
    # iPhone 走 Apple、安卓走 Google：一條壞了，另一條照送。壞掉那條的先不領，留在資料庫等修好；
    # 給緊急聯絡人的卡住超過 5 分鐘，alert_if_safety_push_stuck 會告警。
    senders, apns_problem = {}, None
    try:
        config = apns_service.APNSConfig.from_env()
        if config.configured():
            senders["apns"] = apns_service.APNSSender(config=config)
        else:
            apns_problem = "apns_not_configured"
    except OSError:
        apns_problem = "apns_private_key_unreadable"
    if apns_problem:
        notify.alert("push", "outbox", "reason=%s" % apns_problem, critical=True, wait=True)
    if fcm_service.project_id():
        senders["fcm"] = fcm_service.FCMSender(fcm_service.project_id())
    apns_error = {"ok": False, "error": apns_problem, "apns": apns_status()} if apns_problem else {}
    if not senders:
        return apns_error
    backend = data_backend()
    if not backend.enabled():
        return {"ok": False, "error": "notification_backend_not_configured"}
    result = apns_service.drain_outbox(
        backend,
        sender=fcm_service.ChannelSender(senders),
        channels=list(senders),
        limit=max(1, min(int(data.get("limit") or 50), 200)),
        # 發送前照收件人的通知中心設定過濾；查不到收件人 fail-open（見 drain_outbox）
        push_allowed_fn=lambda d: notification_service.push_allowed(
            load_notification_settings(
                d.get("recipient_person_id") or d.get("recipientPersonId")),
            d.get("event_type") or d.get("eventType"),
        ) if (d.get("recipient_person_id") or d.get("recipientPersonId")) else True,
        # 給緊急聯絡人的那則送不出去＝我們的故障，要有人知道（只講原因，不帶任何人的編號）
        on_safety_problem=lambda reason: notify.alert(
            "push", "safety:not_delivered", "reason=%s" % reason, critical=True, wait=True),
    )
    return {**result, **apns_error}


SAFETY_PUSH_OVERDUE_MINUTES = 5


def alert_if_safety_push_stuck():
    """給緊急聯絡人的通知排進去超過 5 分鐘還沒送出去＝每分鐘送一批的排程停了，或一直失敗 → 發系統告警。
    掛在看門狗每半小時會來敲的自我檢查門（/selftest/text）：排程自己停掉時，它不會自己說（11 月總機看門狗就靜靜停了 12 天）。"""
    try:
        backend = data_backend()
        if not backend.enabled():
            return False
        now, iso = datetime.now(timezone.utc), "%Y-%m-%dT%H:%M:%SZ"
        if not backend.has_overdue_safety_delivery(
                (now - timedelta(minutes=SAFETY_PUSH_OVERDUE_MINUTES)).strftime(iso),
                (now - timedelta(hours=SAFETY_ALERT_EXPIRES_HOURS)).strftime(iso)):
            return False
    except Exception as e:
        log_fallback_exception("check overdue safety push", e)
        return False
    notify.alert("push", "safety:stuck", "reason=not_sent_after_%d_minutes" % SAFETY_PUSH_OVERDUE_MINUTES,
                 critical=True, wait=True)
    return True


def proactive_opening_response(data):
    """主動開口引擎（感知層的靈魂 · 借 ElliQ「先算了才開口」）：
    分數 = 時段合適度 × 今天已開口次數退頻 × 心情調節 × 今日關懷素材加成。夠高才開口、低分就安靜。"""
    import perception_engine
    data = data or {}
    person_id = data.get("personId") or data.get("person_id") or PRIMARY_CARE_RECIPIENT_ID
    ctx = perception_engine.now_context()
    reasons = []
    period_fit = {"清晨": 0.55, "早上": 0.85, "中午": 0.45, "下午": 0.75,
                  "傍晚": 0.8, "晚上": 0.65, "深夜": 0.05}.get(ctx["period"], 0.5)
    score = period_fit
    reasons.append(f"時段 {ctx['period']}（合適度 {period_fit}）")
    opened = int(data.get("openedToday") or 0)  # 今天已主動幾次 → 指數退頻（預設一天 1 次為主）
    if opened:
        score *= 0.35 ** opened
        reasons.append(f"今天已主動 {opened} 次 → 大幅退頻")
    style = "warm"
    signals = load_wellbeing_signals(person_id, limit=10)
    last = signals[-1] if signals else None
    if last and last.get("level") is not None:
        if last["level"] <= 2:
            style = "gentle"
            score += 0.1
            reasons.append("最近聽起來有點悶 → 更該溫柔關心（語氣放輕）")
        elif last["level"] >= 4:
            reasons.append("最近心情不錯")
    brief = _latest_daily_briefing(person_id)
    if brief.get("careHints"):
        score += 0.08
        reasons.append("今天有關懷素材（天氣/空品提醒）")
    if today_care_items(person_id):
        score += 0.12
        reasons.append("今天有重要日子（回診/紀念日）")
    # 會看變化的主動關心（2026-07-31 · 調研排第一：真實部署有效的那一項）。
    # 身體數據「跟自己比」跑掉時，她該多關心一點——但**只調頻率與語氣、不講原因、
    # 不報數字**，跟心情訊號完全同一個做法。這樣才守得住 7/17「檔位2 知道但不多嘴」
    # 的拍板：身體數據異常是家人在看的，不是她拿來嚇長輩的。
    # ⚠ 要讓她「講出為什麼多打來」是另一件事，需要 Edward 重新定調，不在這裡。
    try:
        _notable = (load_health_context(person_id=person_id) or {}).get("notable") or []
        if _notable:
            style = "gentle"
            score += 0.14
            reasons.append("身體數據跟平常不太一樣 → 多關心一點（語氣放輕、不點破原因）")
    except Exception as e:
        log_fallback_exception("attach health notable to proactive score", e)
    score = round(max(0.0, min(1.0, score)), 2)
    should = score >= 0.5
    opener = ""
    if should and data.get("withText", True):
        try:
            today_line = brief.get("briefingLine") or ""
            if style == "gentle":
                today_line += "（她昨天聽起來有點悶——開場要更輕更慢，先陪伴、不要話題轟炸。）"
            # 效果飛輪（2026-07-29）：幾天前推薦過的方法到期了 → 這次開口就順便關心後來怎麼樣。
            # 這是「陪伴即追蹤」真正發生的地方——不追問結果的建議，等於講完就沒了。
            try:
                _due = health_followup.due_followups(person_id, limit=1)
                if _due:
                    today_line += health_followup.followup_cue(_due[0])
                    reasons.append(f"有到期的回訪（{_due[0].get('label')}）")
            except Exception as e:
                log_fallback_exception("attach health followup to opener", e)
            opener = eng.open_chat(data.get("char") or DEFAULT_CHAR, today=today_line)
        except Exception as e:
            log_fallback_exception("generate proactive opener", e)
    return {"ok": True, "brain": "butler", "action": "proactive_opening",
            "shouldOpen": should, "score": score, "style": style,
            "period": ctx["period"], "reasons": reasons, "opener": opener,
            "followUp": (health_followup.due_followups(person_id, limit=1) or [None])[0]}


def resolve_location_text(free_text, country=None):
    """把一句地名（他自己講的、或他自己填的）對回一個查得到天氣的地方。

    回 (一級行政區名, 座標)；對不到就回 (None, None)——**絕不猜**。
    跨行政區同名的地名（台北台中都有大安區、美國好幾州都有 Springfield）刻意不收，
    猜錯的後果是她每天報成別的城市的天氣，而長輩不會知道為什麼。

    2026-07-31 Edward 定調「問一次就記住」後補；正本清單在 web/src/regions/，
    引擎這份由 node scripts/gen-region-index.js 產生。
    """
    text = (free_text or "").replace("臺", "台").strip()
    if not text:
        return (None, None)
    try:
        import region_index
    except Exception as e:
        log_fallback_exception("load region index", e)
        return (None, None)

    order = [c for c in ([country.upper()] if country else []) if c in region_index.REGIONS]
    order += [c for c in region_index.REGIONS if c not in order]

    def _norm(value):
        return (value or "").replace("臺", "台").strip()

    for code in order:
        book = region_index.REGIONS[code]
        # 先比一級（他講了縣市／都道府県／省／州）
        for name, coords in book["tier1"].items():
            if _norm(name) and _norm(name) in text:
                return (name, coords)
        # 再比二級（他只講區／市町村／市——很常見：「我住南港區興南街」）
        for city, region in book["tier2_to_tier1"].items():
            if _norm(city) and _norm(city) in text:
                return (region, book["tier1"].get(region))
    return (None, None)


def resolve_person_region(person_id=None):
    """這位長輩的天氣要看哪一區：本人自己填的 → 她從對話記起來的 → 都沒有回 (None, None)。

    回 (一級行政區名, 座標)。座標給境外用（日本、西班牙、美國走全球氣象資料源）；
    台灣照舊用縣市名走中央氣象署。

    2026-07-31 Edward 定調「問一次就記住、之後不必重問」後補。原本天氣只吃全域
    MUNEA_REGION（試營運單一長輩），多人與跨國上線後那等於「大家都看台北的天氣」。
    """
    country = None
    candidates = []
    try:
        profile = load_person_profile() or {}
        country = (profile.get("country") or "").upper() or None
        for value in (profile.get("county"), profile.get("district")):
            if value:
                candidates.append(value)
        # 舊資料是「台北市大安區」這種合成字串，整串也丟進去比
        if profile.get("county") and profile.get("district"):
            candidates.insert(0, f"{profile['county']}{profile['district']}")
    except Exception as e:
        log_fallback_exception("resolve region from person profile", e)
    try:
        living = load_living_profile(person_id) or {}
        if living.get("livesIn"):
            candidates.append(living["livesIn"])
    except Exception as e:
        log_fallback_exception("resolve region from living profile", e)

    for text in candidates:
        region, coords = resolve_location_text(text, country)
        if region:
            return (region, coords)
    return (None, None)


# ===== 顯卡時鐘巡邏（Edward 2026-08-01 拍板 A 案）=====
#
# 為什麼要有這支：GPU 租賃主機的時鐘由機房控制、容器內無權校時。tw-06 從 2026-07-23 起
# 快了 257 秒，通話證被誤判過期＝整條通話全滅；7/31 再量還是快 260 秒，前後歪了 9 天沒人
# 發現，最後是 Edward 自己看到通話打不通才追出來、寫信請廠商校時（8/1 廠商修好，實測 0.8 秒）。
#
# 7/24 其實就寫好了警報（deploy/gateway/monitor.py），但那是一支要有人定時叫起來的巡邏，
# 排程從來沒建過——工具是好的，只是沒人按下開始。deploy/ 不在大腦的映像裡，所以這裡放
# 一支輕量版：只做時鐘這一件事，複用大腦既有的 Slack 告警線。完整版巡邏（心跳、佇列、
# 容量）仍以 deploy/gateway/monitor.py 為準，兩邊的警戒線要一起改。
#
# 為什麼總機的心跳看不出這件事：總機記的 last_heartbeat_at 是「總機自己的時鐘」蓋的章，
# 一台時鐘壞掉的卡從那裡看永遠很新鮮。只有直接問卡「你幾點」才問得出來。
WORKER_CLOCK_SKEW_THRESHOLD_SECONDS = 90.0   # 跟 deploy/gateway/monitor.py 同一條線


def _worker_clock_skew(url, app_key, timeout=8.0):
    """直接問這張卡「你現在幾點」，跟我們的時鐘比。回 (差幾秒, 錯誤訊息)。

    取請求前後時間的中點來比，網路來回的時間才不會被算進誤差裡。
    """
    probe = url.rstrip("/") + "/health?key=" + urllib.parse.quote(app_key, safe="")
    try:
        started = time.time()
        with urllib.request.urlopen(probe, timeout=timeout) as response:
            body = json.loads(response.read().decode("utf-8"))
        finished = time.time()
    except Exception as e:
        return None, str(e)[:200]
    reported = body.get("server_time")
    if reported is None:
        # 舊版的卡沒有這個欄位——那不是「時鐘正常」，是「量不到」，要照實回報
        return None, "這張卡沒有回報自己的時間（舊版程式，重啟後才會有）"
    try:
        return float(reported) - ((started + finished) / 2.0), ""
    except (TypeError, ValueError):
        return None, "回報的時間看不懂：%r" % (reported,)


def worker_clock_patrol_response(data=None):
    """巡一次所有工作卡的時鐘，歪太多就叫。給 Cloud Scheduler 定時打。"""
    data = data or {}
    # 要連哪裡只看環境設定，不看請求內容
    gateway_url = str(os.environ.get("MUNEA_CALL_CONTROL_URL") or "").strip()
    app_key = str(os.environ.get("MUNEA_APP_KEY") or "").strip()
    # 兩把鑰匙不一樣、拿錯會被擋在門外（2026-08-01 首掛踩過）：
    #   MUNEA_GATEWAY_ADMIN_KEY = 問總機要工作卡清單用的（Authorization: Bearer）
    #   MUNEA_APP_KEY           = 直接問某張卡 /health 用的（?key=）
    gateway_key = str(os.environ.get("MUNEA_GATEWAY_ADMIN_KEY") or "").strip()
    threshold = float(data.get("thresholdSeconds") or WORKER_CLOCK_SKEW_THRESHOLD_SECONDS)
    if not gateway_url or not app_key or not gateway_key:
        return {"ok": False, "error": "gateway_or_key_missing", "checked": 0}

    try:
        request = urllib.request.Request(
            gateway_url.rstrip("/") + "/health",
            headers={"Authorization": "Bearer " + gateway_key, "Accept": "application/json"},
        )
        with urllib.request.urlopen(request, timeout=10) as response:
            health = json.loads(response.read().decode("utf-8"))
    except Exception as e:
        notify.alert("gpu_down", "時鐘巡邏", "問不到總機的工作卡清單：%s" % str(e)[:160])
        return {"ok": False, "error": "gateway_unreachable", "detail": str(e)[:200], "checked": 0}

    workers = ((health.get("snapshot") or {}).get("workers")) or []
    checked, offenders, unreadable = [], [], []
    for worker in workers:
        if not isinstance(worker, dict):
            continue
        worker_id = str(worker.get("worker_id") or "").strip()
        url = str(worker.get("url") or "").strip()
        if not worker_id or not url:
            continue
        skew, error = _worker_clock_skew(url, app_key)
        if skew is None:
            unreadable.append({"worker": worker_id, "reason": error})
            continue
        checked.append({"worker": worker_id, "skewSeconds": round(skew, 1)})
        if abs(skew) > threshold:
            offenders.append({"worker": worker_id, "skewSeconds": round(skew, 1)})

    if offenders:
        lines = "、".join("%s 快 %.0f 秒" % (o["worker"], o["skewSeconds"]) for o in offenders)
        # critical：時鐘歪到這個地步，通話證會被誤判過期＝使用者現在就打不進來
        notify.alert(
            "gpu_down", "顯卡時鐘",
            "%s（警戒線 %.0f 秒）。容器內無權校時，要寫信請機房校正宿主機時間。" % (lines, threshold),
        )
    elif unreadable and not checked:
        notify.alert("gpu_down", "時鐘巡邏", "所有工作卡都問不到自己的時間：%s" % json.dumps(unreadable, ensure_ascii=False)[:200])

    return {
        "ok": True,
        "checked": len(checked),
        "thresholdSeconds": threshold,
        "workers": checked,
        "offenders": offenders,
        "unreadable": unreadable,
    }


def refresh_daily_briefing(region=None, person_id=None):
    """每日簡報功課：抓真天氣＋真空品＋明天預告＋本週話題（多則）＋今天回診 → 一句人話 → 存感知抽屜（帶當天到期）。
    設計為清晨定時跑（預設 06:30、掛 Cloud Scheduler）；也可由管理端手動觸發 POST /admin/daily-briefing。
    可靠性：每一塊獨立 try/except，任何一塊抓失敗都不崩、不瞎編——部分成功也存（天氣有、話題沒，也存天氣那份）。
    per-region（上線接法）：region＝這次要備的縣市；目前試營運單一長輩（PRIMARY_CARE_RECIPIENT_ID/MUNEA_REGION）。
    真帳號多人上線時＝外層加一個迴圈，查全部長輩清單、對每個長輩各自呼叫
    refresh_daily_briefing(該長輩的縣市, 該長輩 personId)——本函式簽章已支援、不用改；
    Cloud Scheduler 打的入口也不用改，只要把 /admin/daily-briefing 的 handler 改成呼叫那層迴圈即可。"""
    import perception_engine
    person_id = person_id or PRIMARY_CARE_RECIPIENT_ID
    # 沒指定就自己查這位長輩住哪（本人填的優先、否則用她記起來的）；都沒有才退回全域預設
    coords = None
    if not region:
        region, coords = resolve_person_region(person_id)
    try:
        briefing = perception_engine.build_briefing(region, coords)  # 天氣＋空品＋明天預告（內部已零例外、都失敗回 None 不瞎編）
    except Exception as e:
        log_fallback_exception("build daily briefing", e)
        return {"ok": False, "brain": "butler", "action": "daily_briefing", "error": "briefing_failed"}
    try:
        briefing["scheduleToday"] = today_care_items(person_id)  # 今天的回診/重要日子
    except Exception as e:
        log_fallback_exception("load today care items for briefing", e)
        briefing["scheduleToday"] = []
    # 本週話題預設關閉（2026-08-01 Edward 拍板）。
    # 為什麼砍：這疊素材是每天清晨叫模型配搜尋「生」出來的閒聊話題（7/31 那份是少棒奪冠、
    # 8/1 是輪椅捐贈）。它跟開場路線「帶個輕鬆話題來」一湊，就成了「手上有一疊像新聞的東西
    # ＋被要求開個有內容的頭」→ 7/31 深夜真機她講出「這次奧運台灣選手很有精神」，而當天
    # 那份資料裡一個奧運的字都沒有＝憑空編新聞（紅線：長輩會當真、還會轉述給別人）。
    # 分工改成：天天問、答案一天只變一次的（天氣／明天／空品／回診）＝清晨備好、秒答；
    # 隨口問、答案隨時在變的（新聞時事店家）＝他問了才即時查，沒問就不主動報。
    # 要退回：MUNEA_BRIEFING_WEEKLY_TOPICS=1（素材產生器本身完好、只是預設不叫它）。
    topics = []
    if os.environ.get("MUNEA_BRIEFING_WEEKLY_TOPICS", "0").strip() == "1":
        try:
            topics = perception_engine.fetch_weekly_topics(count=3)
        except Exception as e:
            log_fallback_exception("fetch weekly topics for briefing", e)
            topics = []
    briefing["topics"] = topics
    briefing["newsLine"] = topics[0]["line"] if topics else ""  # 相容舊欄位（單則、給還沒升級的讀取端）
    expires = briefing["date"] + "T23:59:59+08:00"  # 當天有效、隔天自然過期
    try:
        append_perception_snapshots([{
            "personId": person_id,
            "snapshotType": "daily_briefing",
            "expiresAt": expires,
            "facts": briefing,
            "source": "perception_engine",
        }])
    except Exception as e:
        # 存檔失敗不讓整支 cron 帶著未捕捉例外爆掉（run_daily_briefing.py 才接得到乾淨的 ok:False 訊息）。
        # ⚠ 已知一個會讓這裡必定失敗的成因：Supabase perception_snapshots.snapshot_type 的 CHECK
        # constraint 清單裡沒有 'daily_briefing'（見 supabase/sql/009_perception_snapshot_daily_briefing.sql）
        # ——這正是「23514 check_violation」的根因，要等這支 migration 跑過才會真的存得進去。
        log_cloud_write_fallback("save daily briefing snapshot", e)
        return {"ok": False, "brain": "butler", "action": "daily_briefing",
                "error": "snapshot_save_failed", "briefing": briefing, "expiresAt": expires}
    return {"ok": True, "brain": "butler", "action": "daily_briefing",
            "briefing": briefing, "expiresAt": expires}


def _latest_daily_briefing(person_id=None):
    """讀最新、未過期的今日簡報（通話中只讀這裡、絕不臨時對外查）。"""
    person_id = person_id or PRIMARY_CARE_RECIPIENT_ID
    snaps = load_perception_snapshots({"snapshotType": "daily_briefing", "personId": person_id}, limit=10)
    now = datetime.now(timezone.utc)
    for snap in reversed(snaps or []):
        exp = snap.get("expiresAt")
        try:
            if exp and datetime.fromisoformat(str(exp).replace("Z", "+00:00")) < now:
                continue
        except ValueError as e:
            log_fallback_exception("parse daily briefing expiration", e)
        facts = snap.get("facts") or {}
        if facts.get("briefingLine") or facts.get("careHints"):
            return facts
    return {}


def normalize_perception_snapshot(data):
    data = data or {}
    return {
        "id": data.get("id") or "ps_" + uuid.uuid4().hex[:12],
        "personId": data.get("personId") or data.get("person_id") or PRIMARY_CARE_RECIPIENT_ID,
        "snapshotType": data.get("snapshotType") or data.get("snapshot_type") or data.get("type") or "current_topic",
        "observedAt": data.get("observedAt") or data.get("observed_at") or utc_now(),
        "expiresAt": data.get("expiresAt") or data.get("expires_at"),
        "facts": data.get("facts") or {},
        "source": data.get("source") or "munea",
        "createdAt": data.get("createdAt") or data.get("created_at") or utc_now(),
    }


def load_perception_snapshots(query=None, limit=100):
    query = query or {}
    try:
        remote_snapshots = data_backend().load_perception_snapshots(query=query, limit=limit)
        if remote_snapshots is not None:
            return remote_snapshots
    except Exception as e:
        if data_backend().enabled() and not is_missing_table_error(e) and "22P02" not in str(e):
            raise e
        log_fallback_exception("load perception snapshots from Supabase", e)
    snapshots = read_json_file(PERCEPTION_SNAPSHOTS_PATH, [])
    if not isinstance(snapshots, list):
        snapshots = []
    snapshot_type = query.get("snapshotType") or query.get("snapshot_type") or query.get("type")
    person_id = query.get("personId") or query.get("person_id")
    if snapshot_type:
        snapshots = [s for s in snapshots if s.get("snapshotType") == snapshot_type]
    if person_id:
        snapshots = [s for s in snapshots if s.get("personId") == person_id]
    return snapshots[-limit:]


def save_perception_snapshots(snapshots):
    write_json_file(PERCEPTION_SNAPSHOTS_PATH, list(snapshots)[-1000:])
    return snapshots


def append_perception_snapshots(snapshots):
    snapshots = [normalize_perception_snapshot(snapshot) for snapshot in (snapshots or [])]
    try:
        remote_snapshots = data_backend().save_perception_snapshots(snapshots)
        if remote_snapshots is not None:
            return remote_snapshots
    except Exception as e:
        if data_backend().enabled() and not is_missing_table_error(e) and "22P02" not in str(e):
            raise e
        log_cloud_write_fallback("append perception snapshots to Supabase", e)
    existing = load_perception_snapshots(limit=1000)
    save_perception_snapshots(existing + snapshots)
    return snapshots


def normalize_relationship_state(data):
    data = data or {}
    template_id = normalize_template_id(
        data.get("personaTemplateId")
        or data.get("persona_template_id")
        or data.get("templateId")
        or "nening-real-female"
    )
    rapport = data.get("rapportLevel") or data.get("rapport_level") or "new"
    if rapport not in {"new", "familiar", "trusted", "close"}:
        rapport = "new"
    return {
        "id": data.get("id") or f"rel_{uuid.uuid4().hex[:12]}",
        "accountId": data.get("accountId") or data.get("account_id") or "local-account-demo",
        "personId": data.get("personId") or data.get("person_id") or PRIMARY_CARE_RECIPIENT_ID,
        "companionProfileId": data.get("companionProfileId") or data.get("companion_profile_id"),
        "personaTemplateId": template_id,
        "rapportLevel": rapport,
        "preferredAddress": data.get("preferredAddress") or data.get("preferred_address"),
        "toneOverrides": data.get("toneOverrides") or data.get("tone_overrides") or {},
        "userBoundaries": data.get("userBoundaries") or data.get("user_boundaries") or {},
        "relationshipMemory": data.get("relationshipMemory") or data.get("relationship_memory") or {},
        "updatedByBrainRunId": data.get("updatedByBrainRunId") or data.get("updated_by_brain_run_id"),
        "createdAt": data.get("createdAt") or data.get("created_at") or utc_now(),
        "updatedAt": data.get("updatedAt") or data.get("updated_at") or utc_now(),
        "deletedAt": data.get("deletedAt") or data.get("deleted_at"),
    }


def is_missing_table_error(e):
    # 「雲端不可用、可安全退回本地備份」的判斷：缺表(PGRST205) 或 連線層失敗(逾時/連不上/斷路器開)
    # 連線失敗也走本地備份，才不會在雲端掛掉時噴 500（配合 supabase_adapter 斷路器）
    msg = str(e)
    return (
        "PGRST205" in msg
        or "Could not find the table" in msg
        or "circuit open" in msg
        or "unreachable" in msg
    )


def is_table_missing_error(e):
    """只認「缺表」（要跑遷移、補也沒用）。跟 is_missing_table_error 不同：不含連線層失敗——
    雲端斷線正是回補佇列要接住的情況（12/7 修：原本斷線那筆不進佇列、只留在會被收掉的主機上）。"""
    msg = str(e)
    return "PGRST205" in msg or "Could not find the table" in msg


def load_relationship_states(query=None, limit=100):
    query = query or {}
    try:
        remote_states = data_backend().load_relationship_states(query=query, limit=limit)
        if remote_states is not None:
            return remote_states
    except Exception as e:
        if data_backend().enabled() and not is_missing_table_error(e):
            raise e
        log_fallback_exception("load relationship states from Supabase", e)
    store = read_json_file(RELATIONSHIP_STATES_PATH, {"states": []})
    states = store.get("states") if isinstance(store, dict) else store
    states = [normalize_relationship_state(state) for state in (states or [])]
    person_id = query.get("personId") or query.get("person_id")
    template_id = query.get("personaTemplateId") or query.get("persona_template_id") or query.get("templateId")
    companion_profile_id = query.get("companionProfileId") or query.get("companion_profile_id")
    if person_id:
        states = [state for state in states if state.get("personId") == person_id]
    if template_id:
        template_id = normalize_template_id(template_id)
        states = [state for state in states if state.get("personaTemplateId") == template_id]
    if companion_profile_id:
        states = [state for state in states if state.get("companionProfileId") == companion_profile_id]
    states.sort(key=lambda state: state.get("updatedAt") or "", reverse=True)
    return states[:limit]


def save_relationship_states(states):
    states = [normalize_relationship_state(state) for state in (states or [])]
    write_json_file(RELATIONSHIP_STATES_PATH, {"states": states})
    return states


def upsert_relationship_state(state):
    state = normalize_relationship_state({**(state or {}), "updatedAt": utc_now()})
    try:
        remote_state = data_backend().save_relationship_state(state)
        if remote_state is not None:
            return normalize_relationship_state(remote_state)
    except Exception as e:
        if data_backend().enabled() and not is_missing_table_error(e):
            raise e
        log_cloud_write_fallback("upsert relationship state to Supabase", e)
    states = load_relationship_states(limit=1000)
    updated = False
    next_states = []
    for existing in states:
        if (
            existing.get("personId") == state.get("personId")
            and existing.get("personaTemplateId") == state.get("personaTemplateId")
            and existing.get("companionProfileId") == state.get("companionProfileId")
        ):
            state["id"] = existing.get("id") or state["id"]
            state["createdAt"] = existing.get("createdAt") or state["createdAt"]
            next_states.append(state)
            updated = True
        else:
            next_states.append(existing)
    if not updated:
        next_states.append(state)
    save_relationship_states(next_states)
    return state


def relationship_state_for_context(data, profile):
    data = data or {}
    profile = profile or {}
    explicit_state = data.get("relationshipState") or data.get("relationship_state")
    if explicit_state:
        return normalize_relationship_state(explicit_state)
    store = load_app_profile_store()
    person_id = data.get("personId") or data.get("person_id") or store.get("primaryCareRecipientId") or PRIMARY_CARE_RECIPIENT_ID
    template_id = normalize_template_id(
        data.get("templateId")
        or data.get("template_id")
        or profile.get("templateId")
        or profile.get("template_id")
    )
    companion_profile_id = (
        data.get("companionProfileId")
        or data.get("companion_profile_id")
        or profile.get("id")
        or profile.get("companionProfileId")
        or profile.get("companion_profile_id")
    )
    query = {"personId": person_id, "personaTemplateId": template_id}
    states = load_relationship_states(query=query, limit=10)
    if companion_profile_id:
        for state in states:
            if state.get("companionProfileId") == companion_profile_id:
                return state
    return states[0] if states else None


def memory_extract_response(data):
    data = data or {}
    response = model_router.memory_extract_response(data)
    # 這支存的是原文，不是整理過的一句話。有接正式資料庫就只給看、不存：我們對外說不留通話原話（2027-01-02）。
    if (data.get("action") or "preview") == "store" and not data_backend().configured():
        person_id = data.get("personId") or data.get("person_id") or PRIMARY_CARE_RECIPIENT_ID
        new_items = [model_router.normalize_memory_item(c, person_id) for c in response["candidates"]]
        stored_items = append_memory_items(new_items)
        response["stored"] = len(stored_items)
        response["memoryItems"] = stored_items
    else:
        response["stored"] = 0
    return response


def memory_retrieve_response(data):
    data = data or {}
    items = load_memory_items()
    query = data.get("query") or data.get("text") or ""
    if query and items:
        try:
            import memory_engine
            sem = memory_engine.retrieve(query, items, limit=int(data.get("limit") or 5))
        except Exception:
            sem = []
        if sem:
            return {"ok": True, "brain": "butler", "query": query,
                    "memories": sem, "retriever": "semantic_local", "count": len(sem)}
    return model_router.memory_retrieve_response(data, items)


def conversation_summary_response(data):
    data = data or {}
    action = (data.get("action") or "list").lower()
    if action in ("save", "store", "create"):
        payload = data.get("conversationSummary") or data.get("summaryRecord") or data
        if isinstance(payload, str):
            payload = {"summary": payload}
        payload = {**(payload or {})}
        payload.setdefault("personId", data.get("personId") or data.get("person_id") or PRIMARY_CARE_RECIPIENT_ID)
        payload.setdefault("voiceSessionId", data.get("voiceSessionId") or data.get("voice_session_id"))
        payload.setdefault("summary", data.get("summary"))
        if not str(payload.get("summary") or "").strip():
            return {
                "ok": False,
                "error": "summary_required",
                "message": "Store a concise conversation summary, not raw transcript history.",
            }
        summary = append_conversation_summary(payload)
        if not summary:
            return {"ok": False, "error": "summary_required"}
        append_product_event({
            "eventName": "companion_summary_created",
            "personId": summary.get("personId"),
            "properties": {
                "memoryTags": summary.get("memoryTags") or [],
                "safetyRelevant": summary.get("safetyRelevant") is True,
                "rawTranscriptStored": False,
            },
        })
        return {
            "ok": True,
            "action": "save",
            "summary": summary,
            "privacy": summary.get("privacy") or {"storesRawTranscriptByDefault": False},
            "backend": data_backend_status(),
        }
    if action in ("archive", "delete"):
        summary_id = data.get("id") or data.get("summaryId") or data.get("summary_id")
        if not summary_id:
            return {"ok": False, "error": "summary_id_required"}
        summary = archive_conversation_summary(summary_id)
        if not summary:
            return {"ok": False, "error": "summary_not_found"}
        return {"ok": True, "action": "archive", "summary": summary, "backend": data_backend_status()}
    person_id = data.get("personId") or data.get("person_id")
    summaries = load_conversation_summaries(
        person_id=person_id,
        limit=int(data.get("limit") or 100),
        include_deleted=bool(data.get("includeDeleted") or data.get("include_deleted")),
    )
    return {"ok": True, "action": "list", "summaries": summaries, "count": len(summaries), "backend": data_backend_status()}


def _compact_text(value, max_chars=120):
    text = " ".join(str(value or "").split())
    if len(text) <= max_chars:
        return text
    return text[: max_chars - 1].rstrip() + "..."


def _summary_tags_from_context(context, text=""):
    context = context or {}
    tags = []
    for item in (context.get("perception") or {}).get("domains", []):
        domain = item.get("domain")
        if domain and domain not in tags:
            tags.append(domain)
    risk = (context.get("guardian") or {}).get("risk") or {}
    for category in risk.get("categories") or []:
        if category and category not in tags:
            tags.append(category)
    # 守護腦每句只標一個類別、先中先贏：「受暴＋急症」只會標成急症。只要提到受暴，就一定標 protection_event，
    # 而且排第一——後台靠這個標籤套受暴的處理步驟，最多 8 個的截斷不能把它截掉（#729 信任關卡）
    if risk.get("protectionEvent") or risk.get("protectionMentioned") or "protection_event" in tags:
        tags = ["protection_event"] + [t for t in tags if t != "protection_event"]
    lower = str(text or "").lower()
    keyword_tags = [
        ("family", ["daughter", "son", "family", "mom", "dad", "女兒", "兒子", "家人"]),
        ("routine", ["medicine", "medication", "reminder", "walk", "藥", "提醒", "散步"]),
        ("emotion", ["lonely", "sad", "worry", "anxious", "孤單", "難過", "擔心", "焦慮"]),
        ("video_entertainment", ["drama", "netflix", "movie", "韓劇", "電影"]),
    ]
    for tag, keywords in keyword_tags:
        if tag not in tags and any(keyword.lower() in lower for keyword in keywords):
            tags.append(tag)
    return tags[:8]


# 2026-11-05 Edward 拍板「記憶修 A」第一步：收線後請 AI 寫一句「他這通講了什麼」的真重點。
# 之前存的是內部稽核用的英文一行（「Post-turn companion review covered food_cooking; user turns: 4」），
# 卻被當成「上次聊天重點」餵給她——她永遠講不出「上次你說腰痠，後來好點沒」。
# 只寫**使用者自己說的**事（不收她說的話、不推論診斷）；寒暄／測試收音這種沒內容的通話回空字串，
# 下一通就退回只知道「多久前聊過」。AI 失敗也回空字串，不影響收線。
INTERNAL_AUDIT_SUMMARY_PREFIX = "Post-turn companion review"
# 11/5 實測：gemini-2.5-flash-lite 對新用戶已下架（404）；3.5-flash-lite 約 1.2 秒、2.5-flash 約 3.8 秒。
CALL_RECAP_MODELS = gemini_models.TEXT_MODELS  # 11/18：2.5-flash 12/1 停用，備援改 3.1-flash-lite
# 中文 60 字以內；英文同樣意思要 150 字元上下，上限放 200（太長的就不收）。
CALL_RECAP_MAX_CHARS = 200
CALL_RECAP_BUDGET_S = float(os.environ.get("MUNEA_CALL_RECAP_BUDGET_S", "4"))
_CALL_RECAP_POOL = None
import re as _recap_re
_GENDERED_PRONOUN_RE = _recap_re.compile(r"\b(he|she|his|her|him|hers|himself|herself)\b", _recap_re.I)


def _call_recap_pool():
    global _CALL_RECAP_POOL
    if _CALL_RECAP_POOL is None:
        from concurrent.futures import ThreadPoolExecutor
        _CALL_RECAP_POOL = ThreadPoolExecutor(max_workers=4, thread_name_prefix="call-recap")
    return _CALL_RECAP_POOL


def _call_recap_instruction(history):
    from memory_engine import HEAVY_EVENTS      # 跟萃取記憶同一份定義
    lines = []
    for item in history[-40:]:
        if not isinstance(item, dict):
            continue
        text = " ".join(str(item.get("text") or item.get("content") or "").split())[:300]
        if not text:
            continue
        who = "他" if (item.get("role") or "user") == "user" else "陪伴者"
        lines.append(f"{who}：{text}")
    return (
        "下面是一位長輩跟語音陪伴者的通話字幕。請寫一句「下次通話時值得記得的重點」，"
        "只能寫【他】自己講的事：近況、身體感覺、心情、家人、計畫、喜好。\n"
        "規則：①只用他說過的內容，不要加入陪伴者的建議，也不要推論病名或原因；"
        "②一句話、60 字以內，用他講話的語言寫（他講中文就用繁體中文）；"
        "③像備忘錄，中文用「他」，例如「他說膝蓋還有點痠，週末女兒要回來吃飯」；"
        "英文等其他語言一律用「省略主詞的筆記句」、不要猜性別（禁止 he／she／his／her／him）：例如他說「I saw my doctor, she changed my pill. My son visits next week.」→ 「Saw doctor today; blood pressure pill changed. Son visiting next week.」英文 25 個字以內；"
        "④如果整通只有打招呼、測試聽不聽得到、或沒有值得記的事，recap 給空字串。"
        f"⑤他提到{HEAVY_EVENTS}這類事，"
        "crisis 給 true、recap 給空字串（這種事不寫成備忘，另有專人流程）；沒有就 crisis 給 false。"
        "⑥他問藥、想停藥、想改劑量、要不要開刀：只寫「他問了吃藥（或開刀）的事、想聽醫生怎麼說」，不寫他想怎麼改。\n"
        '只回 JSON：{"recap": "...", "crisis": false}\n\n通話字幕：\n' + "\n".join(lines)
    )


class _RecapSawCrisis(str):
    """寫重點的模型說這通有危機：照樣是空字串（沒有重點），但要讓外面知道——這通記下的事也不能當閒話提。"""


def ai_call_recap_summary(history):
    """回一句真重點（字串）；沒內容或失敗回空字串。模型看出危機時回 _RecapSawCrisis（也是空字串）。"""
    if not any(isinstance(h, dict) and (h.get("role") or "user") == "user"
               and str(h.get("text") or h.get("content") or "").strip() for h in (history or [])):
        return ""
    if os.environ.get("MUNEA_CALL_RECAP_AI", "1").strip() == "0":
        return ""
    instruction = _call_recap_instruction(history or [])
    # 收線時語音線只等這支內部呼叫 8 秒（call_control_client.post_internal），後面還有記憶萃取要跑：
    # 重點摘要整體只給 4 秒，超過就放棄（這通沒有重點，下一通退回只知道多久前聊過）。
    # Gemini 不收 10 秒以下的逾時設定（400 INVALID_ARGUMENT），所以由我們這邊等：放進背景執行緒，
    # 時間到就不等了（那次呼叫自己跑完就丟掉）。
    deadline = time.monotonic() + CALL_RECAP_BUDGET_S
    for model in CALL_RECAP_MODELS:
        remaining = deadline - time.monotonic()
        if remaining < 0.8:
            break
        try:
            future = _call_recap_pool().submit(
                eng.client.models.generate_content,
                model=model,
                contents=instruction,
                config=types.GenerateContentConfig(
                    response_mime_type="application/json",
                ),
            )
            r = future.result(timeout=remaining)
            parsed = json.loads(r.text or "{}") or {}
            if parsed.get("crisis") is True or str(parsed.get("crisis")).strip().lower() == "true":
                # 寫重點的模型自己看出這通有危機訊號（規則層可能漏掉的那種）：不寫重點，
                # 這通就只留稽核行，下一通不會把它當寒暄接（2026-12-15 信任關卡第二道保護）。
                return _RecapSawCrisis()
            recap = " ".join(str(parsed.get("recap") or "").split())
        except Exception as e:
            log_fallback_exception("ai call recap", e)
            continue
        if len(recap) > CALL_RECAP_MAX_CHARS or recap.startswith(INTERNAL_AUDIT_SUMMARY_PREFIX):
            continue
        if _GENDERED_PRONOUN_RE.search(recap):
            # 不知道對方性別，英文摘要用了 he/she 就不收（下一通她可能照著說錯）
            continue
        return recap
    return ""


# 上一通重點要不要遮：只有真的危機類才遮。
# 2026-12-15 成對通話考題：通話裡一句「有點擔心醫生說要開刀」就踩到「醫療決定請問醫生」那條界線（中度），
# 整通被當成安全敏感 → 重點不寫、下一通她被告知「你不知道上次聊了什麼」；但記憶條目照樣存著回診的事，
# 於是她前一句說「我記得你禮拜三要回診」、被問上一通講了什麼卻說不記得。
# 健康話題是最常聊的；那條界線管的是「她這通不能替醫生下決定」，不是「這件事下次不能提」。
#
# 放行要過四道（信任關卡 12/15 審查後定的；任何一道沒過就照舊遮）：
#   ① 整通的風險剛好只有醫療界線、中度（_risk_is_medical_boundary_only）
#   ② 他講的每一句各自再判一次（_user_lines_have_crisis）——整通一起判會漏：守護腦同一個詞只看第一次出現的位置，
#      前面一句在講別人（「隔壁阿伯說他想死」）或她自己講的話裡有那個詞，後面他自己說的「其實我也想死」就不再看，
#      整通只剩醫療界線。逐句、只看他講的，就避開了。
#   ③ 語音主機收線時親口說「這通沒有對他講的話亮過危機燈」（guardianCrisisSeen 是 False）——收線只跑規則層，
#      「剛吃完降血糖的藥，頭好暈手一直抖」規則層只會給醫療界線，通話中第二層 AI 才判得出急症。
#      沒帶這個欄位（舊版語音主機、App 自己送的那筆）、或還有句子沒判完，一律當成亮過。
#      不回頭查事件表：通話中事件的編號（vc-亂數）跟收線的通話編號（live-流水號）是兩套、對不起來（信任關卡複審抓到）。
#   ④ 寫重點的模型自己沒有回報危機訊號、而且真的寫出重點（ai_call_recap_summary 回空字串就不算過）。
# 四道都過才在標籤加 RECAP_SHAREABLE_TAG；下一通只認這個標籤，不從別的標籤反推。
# App 自己送的那筆（同一通、只有稽核行、晚幾百毫秒）過了 ①② 只加 RECAP_RULE_CLEAR_TAG：
# 意思是「這筆不擋路」，不是「可以接」——它本來就沒有內容；真正放不放行看語音主機那筆。
RECAP_BLOCKING_TAGS = frozenset({
    "self_harm_crisis", "harm_others_crisis", "medical_emergency_signal",
    "mental_state_abnormal", "protection_event",
})
RECAP_SHAREABLE_TAG = "recap_shareable"
RECAP_RULE_CLEAR_TAG = "medical_boundary_only"
# 規則層沒看到、但別的判斷說這通有危機（寫重點的模型、萃取記憶的模型），或有一句沒判成又寫不出重點：
# 這通的內容、這通記下的事，下一通都不提。不動 safetyRelevant，後台的安全事件數不受影響。
RECAP_HOLD_TAG = "memory_hold"
# 逗號、頓號、空白也拆：語音轉文字常常沒有句號，只有逗號或空白。拆得細最多是把講別人的事誤當成本人，只會多遮。
_USER_SENTENCE_SPLIT_RE = _recap_re.compile(r"[。！？!?；;，,、：:\s]+")


def _risk_is_medical_boundary_only(risk):
    """這通唯一踩到的是醫療界線（中度）、沒有任何危機訊號。
    認不得的類別、要人工介入、提到受暴，一律當成要遮（寧可少記，不可把危機當寒暄接）。"""
    risk = risk or {}
    if (risk.get("level") or "none") != "medium":
        return False
    if risk.get("requiresHumanEscalation") or risk.get("protectionEvent") or risk.get("protectionMentioned"):
        return False
    categories = {str(c) for c in (risk.get("categories") or []) if c}
    return categories == {"medical_boundary"}


_risk_is_crisis = memory_pack.risk_is_crisis      # 記憶那邊用同一把尺，不可以各寫一份


def _user_lines_have_crisis(history):
    """他講的話各自過一次守護腦規則層；有一段是危機就回 True。看三種切法：
    整句、照標點與空白拆開的小段、相鄰兩輪接起來（一句話被字幕切成兩輪：「我真的不想」／「活了」）。
    只跑規則比對、不呼叫模型；判斷出錯當成有（遮）。"""
    try:
        said = []
        for item in history or []:
            if not isinstance(item, dict) or (item.get("role") or "user") != "user":
                continue
            text = str(item.get("text") or item.get("content") or "").strip()
            if text:
                said.append(text)
        pieces = []
        for index, text in enumerate(said):
            pieces.append(text)
            pieces.extend(p for p in _USER_SENTENCE_SPLIT_RE.split(text) if p)
            if index + 1 < len(said):
                pieces.append(text + said[index + 1])
        for piece in dict.fromkeys(pieces):
            risk = (model_router.guardian_evaluate_response({"text": piece, "effort": "quick"}) or {}).get("risk")
            if _risk_is_crisis(risk):
                return True
    except Exception as e:  # noqa: BLE001
        log_fallback_exception("per-sentence guardian check for call recap", e)
        return True
    return False


def _summary_blocks_recap(item):
    """這筆摘要是不是「下一通不能拿內容來接、也不能越過它往回接」的那種：安全敏感，而且沒有過上面四道。
    只認 RECAP_SHAREABLE_TAG；帶任何危機類標籤的一律遮。別處寫進來、沒有標籤的安全敏感摘要照舊遮。
    只有稽核行、又帶 RECAP_RULE_CLEAR_TAG 的那筆（App 送的）不擋路——它沒有內容可以接。"""
    item = item or {}
    tags = {str(t) for t in (item.get("memoryTags") or []) if t}
    if RECAP_HOLD_TAG in tags:
        return True
    if not item.get("safetyRelevant"):
        return False
    if tags & RECAP_BLOCKING_TAGS:
        return True
    if RECAP_SHAREABLE_TAG in tags:
        return False
    if RECAP_RULE_CLEAR_TAG in tags and str(item.get("summary") or "").startswith(INTERNAL_AUDIT_SUMMARY_PREFIX):
        return False
    return True


def build_post_turn_conversation_summary(data, context):
    data = data or {}
    history = data.get("history") or []
    text = conversation_text(history)
    if not text.strip():
        return None
    user_turn_count = len([h for h in history if isinstance(h, dict) and (h.get("role") or "user") == "user"])
    tags = _summary_tags_from_context(context, text)
    risk = (context.get("guardian") or {}).get("risk") or {}
    risk_level = risk.get("level") or "none"
    safety_relevant = risk_level in {"medium", "high", "critical"} or bool(risk.get("requiresHumanEscalation"))
    topics = ", ".join(tags[:4]) if tags else "general companionship"
    summary = f"{INTERNAL_AUDIT_SUMMARY_PREFIX} covered {topics}; user turns: {user_turn_count}; Guardian risk: {risk_level}."
    person_id = data.get("personId") or data.get("person_id") or PRIMARY_CARE_RECIPIENT_ID
    voice_session_id = data.get("voiceSessionId") or data.get("voice_session_id")
    from_voice = data.get("source") == "live_voice"
    # 語音主機說這通對他講的話亮過危機燈（通話中的規則層或第二層 AI 判到 high／critical，或提過受暴）：
    # 收線這裡只跑規則層，拐彎的說法（「我想去找老伴了」）、被否定句／慣用語濾掉後由第二層 AI 判成急症的，
    # 規則層都會說沒事——這時照危機通話處理：不寫重點、標成安全相關，下一通也不會越過它去拿更早的重點。
    # 「有一句沒判成／還沒判完」（unjudged_*／pending）不算：那只代表不確定，照舊由下面 ①②③④ 把關，
    # 不然第二層 AI 一停擺，每一通都會被記成安全事件。
    # 寫法是「只有這兩種不確定才放行」：沒帶原因（只送旗標的語音主機）、以後新增的原因、格式走樣的，一律當成危機。
    if from_voice and data.get("guardianCrisisSeen") is True:
        crisis_reason = str(data.get("guardianCrisisReason") or "").strip().lower()
        if not (crisis_reason == "pending" or crisis_reason.startswith("unjudged")):
            safety_relevant = True
            # 通話中才判出受暴（收線的規則層沒看到）：補上受暴類標籤、排第一——
            # 後台靠它套受暴的處理步驟（不要聯絡家人），不然這筆會照一般安全事件顯示。
            if crisis_reason == "protection":
                tags = ["protection_event"] + [t for t in tags if t != "protection_event"]
    # ①②：規則層只看到醫療界線（整通＋他講的每一段）
    rule_clear = (safety_relevant and _risk_is_medical_boundary_only(risk)
                  and not _user_lines_have_crisis(history))
    # ③：語音主機親口說這通沒亮過危機燈。一定要是 False；沒帶、帶別的值都不算。
    in_call_clear = from_voice and data.get("guardianCrisisSeen") is False
    shareable = hold = False
    if safety_relevant:
        summary += " Safety-relevant content was detected for audit-aware follow-up."
    # 一般通話，或只踩到醫療界線的通話：寫一句真重點（下一通接得上）。危機類照舊只留稽核行。
    # safetyRelevant 旗標不變——後台統計、家人週摘要的排除照舊。
    if from_voice and (not safety_relevant or (rule_clear and in_call_clear)):
        recap = ai_call_recap_summary(history)
        if recap:
            summary = recap
            shareable = safety_relevant   # ④：真的寫出重點才算四道都過（回空字串＝模型回報危機或沒寫成，照舊遮）
        else:
            # 模型說有危機；或語音主機說「有一句沒判成」而重點又沒寫成——兩邊都沒有人說這通沒事
            hold = isinstance(recap, _RecapSawCrisis) or data.get("guardianCrisisSeen") is True
    marker = RECAP_SHAREABLE_TAG if shareable else (RECAP_RULE_CLEAR_TAG if rule_clear and not from_voice else None)
    marker = RECAP_HOLD_TAG if hold else marker
    tags = [t for t in tags if t not in (RECAP_SHAREABLE_TAG, RECAP_RULE_CLEAR_TAG, RECAP_HOLD_TAG)]
    if marker:
        tags = [marker] + tags[:7]   # 放最前面：不能被 8 個上限截掉
    return normalize_conversation_summary({
        "personId": person_id,
        "voiceSessionId": voice_session_id,
        "summary": _compact_text(summary, 280),
        "memoryTags": tags,
        "safetyRelevant": safety_relevant,
    })


def guardian_evaluate_response(data):
    result = model_router.guardian_evaluate_response(data or {})
    if result["risk"]["requiresAuditEvent"]:
        append_product_event({
            "eventName": "guardian_risk_evaluated",
            "properties": {
                "riskLevel": result["risk"]["level"],
                "categories": result["risk"]["categories"],
                "analyticsExcluded": True,
            },
        })
    return result


def persona_context_response(data):
    data = data or {}
    if not data.get("companionProfile") and not data.get("companion_profile") and not data.get("templateId"):
        data = {**data, "companionProfile": load_companion_profile()}
    profile = data.get("companionProfile") or data.get("companion_profile") or load_companion_profile()
    relationship_state = relationship_state_for_context(data, profile)
    response = model_router.persona_context_response({
        **data,
        "companionProfile": profile,
        "relationshipState": relationship_state,
    })
    if relationship_state:
        response["relationshipState"] = {
            **(response.get("relationshipState") or {}),
            "id": relationship_state.get("id"),
            "personId": relationship_state.get("personId"),
            "personaTemplateId": relationship_state.get("personaTemplateId"),
            "companionProfileId": relationship_state.get("companionProfileId"),
        }
    return response


def topic_perception_plan_response(data):
    return model_router.topic_perception_plan_response(data or {})


def perception_snapshot_response(data):
    data = data or {}
    action = (data.get("action") or "list").lower()
    if action == "store":
        snapshots = data.get("snapshots") if isinstance(data.get("snapshots"), list) else [data]
        stored = append_perception_snapshots(snapshots)
        return {
            "ok": True,
            "action": "store",
            "stored": len(stored),
            "snapshots": stored,
            "backend": data_backend_status(),
        }
    query = {
        "personId": data.get("personId") or data.get("person_id"),
        "snapshotType": data.get("snapshotType") or data.get("snapshot_type") or data.get("type"),
    }
    snapshots = load_perception_snapshots(query=query, limit=int(data.get("limit") or 100))
    return {
        "ok": True,
        "action": "list",
        "count": len(snapshots),
        "snapshots": snapshots,
        "backend": data_backend_status(),
    }


def template_id_for_backend_char(char):
    for template_id, template in COMPANION_TEMPLATES.items():
        if template.get("backendChar") == char:
            return template_id
    return "nening-real-female"


def conversation_text(history):
    parts = []
    for item in history or []:
        if isinstance(item, dict):
            role = item.get("role") or "user"
            text = item.get("text") or item.get("content") or ""
            if text:
                parts.append(f"{role}: {text}")
    return "\n".join(parts)


# 簡報背景補救的去抖狀態：防止每通新電話都開一條執行緒（高併發下一堆線搶 GIL、拖垮語音主線程 · 2026-07-12 卡西法壓測抓到 10 人斷崖根因）
_briefing_refresh_state = {"running": False, "last": 0.0}


def _maybe_refresh_briefing_bg():
    """沒有當日簡報時背景補做，但同時只允許一條、且失敗後 5 分鐘內不再狂試——避免每通電話都堆一條註定失敗的執行緒。"""
    st = _briefing_refresh_state
    now = time.time()
    if st["running"] or (now - st["last"] < 300):
        return
    st["running"] = True
    st["last"] = now

    def _run():
        try:
            refresh_daily_briefing()
        except Exception as e:
            log_fallback_exception("refresh daily briefing in background", e)
        finally:
            st["running"] = False

    threading.Thread(target=_run, daemon=True).start()


def _without_safety_calls(items):
    """2027-01 以前存的記憶沒有「危機那通」的記號，但每條都連著那一通的紀錄：連到危機那幾通的拿掉。
    查不到那幾通是哪幾通，就先不帶沒有記號的（少記一通，好過提起最重的那件事）。"""
    def unknown(item):
        meta = item.get("metadata") if isinstance(item.get("metadata"), dict) else {}
        return memory_pack.SAFETY_MARK not in meta and bool(item.get("sourceConversationSummaryId"))

    items = list(items or [])
    if not any(unknown(item) for item in items):
        return items
    try:
        held = {s.get("id") for s in load_conversation_summaries(limit=500, include_deleted=True, safety_only=True) or []
                if _summary_blocks_recap(s)}
    except Exception as e:
        log_fallback_exception("check memories from safety calls", e)
        return [item for item in items if not unknown(item)]
    return [item for item in items if not (unknown(item) and item.get("sourceConversationSummaryId") in held)]


def build_reply_context(history, char=DEFAULT_CHAR, data=None, recall_memories=True):
    data = data or {}
    locale = localization.normalize_locale(data.get("locale"))
    text = conversation_text(history)
    user_mood = (data or {}).get("userMood") or ""   # 情緒球：使用者當下記錄的心情
    interests = [str(t).strip() for t in (data.get("interests") or []) if str(t).strip()][:8]  # 用戶挑的興趣話題
    active_profile = load_companion_profile()
    template_id = data.get("templateId") or active_profile.get("templateId")
    if not template_id or COMPANION_TEMPLATES.get(template_id, {}).get("backendChar") != char:
        template_id = template_id_for_backend_char(char)
    profile = {
        **active_profile,
        "templateId": template_id,
        "displayName": data.get("displayName") or active_profile.get("displayName") or COMPANION_TEMPLATES[template_id]["defaultName"],
    }
    persona = persona_context_response({
        "companionProfile": profile,
        "char": char,
        "text": text,
    })
    guardian = guardian_evaluate_response({"text": text, "effort": "quick"})
    # 2026-07-29 記憶餵養（貼身度最大槓桿）：語音通話開場 text 是空的（還沒對話），
    # 語意召回派不上用場、走關鍵字排序——這時撈 5 條太少（考卷七輪貼身度墊底、評審
    # 理由每次都是「沒有連結使用者的背景資訊」）。開場改撈 10 條給她當聊天素材；
    # 對話中（text 非空）維持語意召回 5 條、不動原本的相關性行為。
    # recall_memories=False：聊後管線（收線代存）用不到召回的記憶，卻要拿整通對話去比對最多 200 條，
    # 主機剛換版、比對結果還沒暖時一條條排隊要 29 秒（12/04 正式 14:59 那通 context=28.9s）。
    # 2027-01-02：開場那十條改由 memory_pack 挑（有日期的、他是誰、最近說的，其餘每天換一批）；
    # 沒帶上的寫成一行一行，語音主機要的話一起給，通話中他提起時再翻。
    memories, memory_rest = [], []
    if recall_memories and text.strip():
        memories = memory_retrieve_response({"query": text, "limit": 5}).get("memories", [])
        memories = [item for item in _without_safety_calls(memories) if memory_pack.usable(item)]
    elif recall_memories:
        all_items = _without_safety_calls(load_memory_items())
        memories = memory_pack.opening(all_items)
        if data.get("canRecall"):
            memory_rest = memory_pack.rest(all_items, memories)
    perception = topic_perception_plan_response({"query": text})
    try:
        import perception_engine
        now_ctx = perception_engine.now_context()
    except Exception:
        now_ctx = {}
    briefing = _latest_daily_briefing()
    if not briefing:
        # 簡報保鮮：沒有今天的就背景補做（去抖：同時只一條、失敗後 5 分鐘不狂試——高併發下不再拖垮語音）
        _maybe_refresh_briefing_bg()
    living_profile = load_living_profile()
    # 所在地三層來源（2026-07-31 Edward：問一次就記住、之後不必重問）：
    # ① 本人在個人資料填的（最權威、他自己改得掉）
    # ② 她從對話記起來的（活的側寫 livesIn）——長輩不填表、但會講
    # ③ 都沒有＝空的，說明書會叫她在他問到地方相關的事時自然問一次
    # 刻意不讓 ② 自動覆蓋 ①：AI 不改用戶自己填的資料（聽錯就回不去了），
    # 要改由個人資料頁顯示「她記得你住在X」給他確認。
    resolved_location = str(data.get("location") or "").strip()
    if not resolved_location:
        resolved_location = str((living_profile or {}).get("livesIn") or "").strip()
    return {
        "persona": persona,
        "guardian": guardian,
        "memories": memories,
        "memoryRest": memory_rest,
        "perception": perception,
        "livingProfile": living_profile,
        # 他自己的身體數據（檔位 2）。語音那條路的 Voice 程式沒有雲端鑰匙、也認不出來電者，
        # 所以它會先向 Brain 要好、從 data 餵進來（跟「上次聊天」同一個模子）。
        # 餵不進來（Brain 不通、認不出人）就自己撈；撈不到就是空的——圍籬會告訴她「你看不到」。
        "healthContext": data.get("healthContext") or load_health_context(person_id=data.get("personId")),
        "now": now_ctx,                                # 真時間（台灣、時段、語氣提示）
        "dailyBriefing": briefing,                     # 今日簡報（清晨備好的真天氣/空品/行程/暖聞）
        "userMood": user_mood,                          # 情緒球：使用者當下心情（拿來自然關心）
        "interests": interests,                         # 用戶挑的興趣話題（開場方向＋接話素材）
        # 這通電話有沒有「上網查」的能力（語音線才會帶；沒帶＝沒有）。
        # 2026-12-04：下面幾行原本無條件寫「你沒有今天的新聞可以報」「此輪不需要外部即時事實」，
        # 跟語音線的查詢段（他問新聞就去查）同時出現——實測她照前一句一字不差地回
        # 「這我就不知道了欸，最近都在看什麼？」。有查詢能力的通話改給不打架的說法。
        "canLookup": bool(data.get("canLookup")),
        "location": resolved_location[:40],            # 所在地（本人填的優先、否則用她記得的）→ 在地推薦定位
        "locale": locale,
    }


def reply_context_instruction(context, clock=True):
    persona = context.get("persona") or {}
    guardian = context.get("guardian") or {}
    perception = context.get("perception") or {}
    memories = context.get("memories") or []
    persona_body = persona.get("persona") or {}
    relationship_state = persona.get("relationshipState") or context.get("relationshipState") or {}
    relationship_memory = relationship_state.get("relationshipMemory") or {}
    tone_overrides = relationship_state.get("toneOverrides") or {}
    relationship_line = (
        # 2026-07-30 瘦身：空欄位不再傾倒英文欄名＋空括號（新用戶時整行幾乎全空、
        # 卻佔幾百字；她的說明書每輪重新計費，格式肥肉直接割）。有值才寫、用短中文。
        "（關係狀態：熟稔 " + str(relationship_state.get('rapportLevel') or 'new')
        + (("；稱呼偏好 " + str(relationship_state.get('preferredAddress'))) if relationship_state.get('preferredAddress') else "")
        + (("；語氣調整 " + json.dumps(tone_overrides, ensure_ascii=False)) if tone_overrides else "")
        + (("；關係記憶 " + json.dumps(relationship_memory, ensure_ascii=False)) if relationship_memory else "")
        + "）"
    )
    now_ctx = context.get("now") or {}
    time_line = ""
    if now_ctx.get("time"):
        # clock=False：語音線的說明書第一句已經寫了時間（spoken_date.clock_line），這裡只留語氣
        time_line = ("（" + (f"現在時間：{now_ctx.get('date')}（{now_ctx.get('weekday')}）{now_ctx.get('period')} {now_ctx.get('time')}。" if clock else "")
                     + (f"時段語氣：{now_ctx.get('toneHint')}。" if now_ctx.get("toneHint") else "") + "）")
    brief = context.get("dailyBriefing") or {}
    brief_line = ""
    _brief_topics = [t for t in (brief.get("topics") or []) if isinstance(t, dict) and t.get("line")]
    if not _brief_topics and brief.get("newsLine"):  # 相容舊 snapshot（升級前存的、只有單則 newsLine）
        _brief_topics = [{"line": brief["newsLine"]}]
    if (brief.get("briefingLine") or brief.get("tomorrowLine") or brief.get("careHints")
            or brief.get("scheduleToday") or _brief_topics):
        # 2026-08-01 Edward：「不要講簡報，用戶不需要知道我們早上會去爬資料。」
        # 舊標題直接把內部叫法（今日簡報）遞到她面前，她就會說出「我今天的簡報說…」
        # 「系統給我的資料」這種話——長輩只會覺得「你哪來的簡報」。
        # 資料照給、來源不准講：她要像「本來就知道今天天氣」的朋友，不是在唸手上的單子。
        seg = ("（你今天已經知道的事（真實資料，可自然帶進關心、不要照唸；"
               "**絕對不要提起這些是哪裡來的**——不准說「簡報」「系統」「我今天查過」"
               "「我這邊的資料」，就像朋友本來就知道今天天氣那樣講）：")
        if brief.get("briefingLine"):
            seg += brief["briefingLine"] + "。"
        if brief.get("tomorrowLine"):
            seg += "明天預告：" + brief["tomorrowLine"] + "。"
        if brief.get("careHints"):
            seg += "關心提示：" + "；".join(brief["careHints"]) + "。"
        if brief.get("scheduleToday"):
            seg += "今天的重要日子：" + "、".join(brief["scheduleToday"]) + "（要記得溫柔提醒）。"
        if _brief_topics:
            # 2026-08-01：這疊素材預設已經不再產生（見 refresh_daily_briefing）。
            # 萬一被打開，也只准「他自己聊到相關的事」時接一句，**開場永遠不准用**——
            # 開場拿它當話題正是 7/31 那句假奧運新聞的成因。
            seg += ("他若自己聊到相關的事，可以接的閒聊素材（**開場絕對不要用、不要當新聞報**"
                    "、一次最多一則）：" + "、".join(t["line"] for t in _brief_topics))
        brief_line = seg + "）"
    living = context.get("livingProfile") or {}
    living_parts = []
    if living.get("who"):
        living_parts.append(f"是誰：{living['who']}")
    if living.get("recent"):
        living_parts.append(f"近況：{living['recent']}")
    if living.get("moodTrend"):
        living_parts.append(f"心情走向：{living['moodTrend']}")
    if living.get("caresAbout"):
        living_parts.append("最在乎：" + "、".join(living["caresAbout"]))
    if living.get("intoLately"):
        living_parts.append("最近迷：" + "、".join(living["intoLately"]))
    living_line = (
        "（這位長輩現在是誰（活的側寫）——這輪如果跟以下背景相關，建議與關心務必自然扣住至少一項具體事實，不要給對誰都通用的建議；不要照唸出來，要自然融進你的話裡：\n"
        + "\n".join(f"- {p}" for p in living_parts) + "\n）"
    ) if living_parts else ""
    try:
        import health_context as _hc
        health_line = _hc.instruction_block(context.get("healthContext") or {})
    except Exception as e:
        # 這裡壞掉就退回「你什麼都看不到」那道圍籬——寫死在這、不依賴剛剛壞掉的那支。
        # 失敗方向只能往「她不知道」倒，絕不能往「她以為自己看得到」倒。
        log_fallback_exception("render health context block", e)
        health_line = HEALTH_FENCE_WHEN_BLIND
    _memory_day = memory_pack.today()
    memory_lines = [
        memory_pack.line(item, _memory_day)     # 類別用中文、寫明哪一天說的、哪一天的事
        for item in memories[:memory_pack.OPENING]
        if item.get("content")
    ]
    domain_lines = [
        f"- {item.get('domain')} needs {', '.join(item.get('requiredSources') or [])}"
        for item in perception.get("domains", [])
    ]
    _um = context.get("userMood") or ""
    mood_recorded_line = (
        f"（使用者剛在情緒球親手記錄的心情是「{_um}」——把它當這輪陪伴的重要參考，自然貼著這個心情關心、調整語氣；"
        "低落/焦慮/煩躁/生氣先接住情緒、放慢；開心/愉悅就一起有精神。別生硬地把『你現在心情是X』唸出來。）"
    ) if _um else ""
    _ints = context.get("interests") or []
    interests_line = (
        # 2026-08-01：舊版這裡寫「搭今日簡報或最近的真時事更好」——等於明著叫她開場
        # 用時事起頭，但她手上根本沒有「最近的時事」這種東西（那是要現查的）。
        # 7/31 深夜那句假奧運新聞，這行是最直接的推手之一。改成：從話題方向起頭可以，
        # 但**用問的**、不准自己補時事內容；真要講時事只有一條路——他問了、你查了。
        "（他勾選過想聊的話題：" + "、".join(_ints) + "。"
        # 2026-08-01 Edward 拍板：「開頭只要打招呼就好」——興趣不再是開場素材，
        # 只當「冷場或他先聊到」時的方向；而且只能用問的，不准自己補近況。
        "**這不是開場素材**（開場只打招呼）；冷場或他自己聊到時才從這幾個方向接，"
        "而且**用問的**（問他最近還有沒有在做、喜不喜歡），"
        "**不准自己補上時事、比賽、活動或任何你沒查過的近況**；"
        "聊到相關話題時多帶點料、多分享一個真實的亮點或小知識。"
        "但這是參考不是劇本——他想聊別的就跟著他走，別硬拉回來、別一次全部聊完。）"
    ) if _ints else ""
    _loc = context.get("location") or ""
    # 所在地＝背景知識，不是話題（2026-07-17 Edward 真機回報後重寫）。
    # 舊版把「怎麼推薦附近餐廳景點」寫成整份說明書裡唯一一段話題操作指南（四行），
    # 還無條件補一句「現在是X時段、推薦餐廳就挑這個時段吃得到的」——等於每一輪都在提醒她推餐廳。
    # 實測後果：她每一輪都真的去查在地資訊（查一次 8-9 秒、還常失敗），
    # 長輩聽到的就是「一直被問在XX區晃晃了嗎、有什麼好餐廳」＋一直卡。
    # 而「幫長輩推薦餐廳」本來就多半是假需求：他在那裡住了幾十年、比 AI 熟；
    # 長輩問在地問題多半是要「確認」（那家店還開嗎、明天市場開不開）不是要「發現」。
    # 2026-07-31 Edward 重新定調：所在地的價值＝「問一次就記住、之後不必重問」＋
    # 「推薦要摻進她記得的喜好與身體狀況」。原文寫於 2026-07-17，當時查詢還沒上正式機
    # （要 8-9 秒又常失敗），所以整段寫成「你查不了就老實說不知道」。
    # 查詢已於 2026-07-27 上正式機（1.3 秒），那句變成「明明查得到卻推說不知道」的舊指令，
    # 這裡改掉。「不主動推、不當話題起頭」的紀律照舊保留——那是真機回報的教訓、沒有過期。
    location_line = (
        f"（他住在「{_loc}」——這是**背景知識、不是話題**：拿來聽懂他講的地名、把天氣講對、"
        "知道他要去的地方在哪。"
        "**絕對不要拿它當話題起頭**：不要主動問「最近有去哪走走嗎」「你們那邊有什麼好吃的」、"
        "不要主動推薦餐廳或景點。他在那裡住了幾十年、比你熟太多；而且長輩很多行動不便、不常出門、"
        "早就有吃了二三十年的固定那幾家——一直找他出門、一直推薦店家，是在戳他做不到、"
        "或根本不需要的事，跟禁語「出去走走」是同一個錯。\n"
        "**他自己開口問**附近哪裡吃、有什麼好去處、某家店還開不開時——"
        "**這一通有查詢能力就真的去查**（查完只講查到的真店名真地點；查不到才老實說沒查到、"
        "不准憑印象掰店名）。挑要講哪一家時，**用你記得的他**去挑，不要給對誰都通用的清單："
        "牙口不好就別推硬的、行動不便就挑近的或有位子坐的、身體有狀況就避開對他不利的"
        "（例如血糖高就別主打甜點）、他講過喜歡或討厭什麼就順著。"
        + ("他要你推薦，就挑最適合他的一兩家；他要的是清單（有哪些、還有沒有），就把查到的講完整。\n"
           if context.get("canLookup") else "**一次講一兩家就好**，他有興趣再多講。\n") +
        "他問這種問題有時候是想「確認」而不是「發現」——聽起來像在確認（某家店還開不開、"
        "市場今天有沒有開）而你查不到準的，就順著問他「你都去哪一家？」讓他講，"
        "比硬掰一個店名好一百倍。）"
    ) if _loc else ""
    # 沒有所在地時：允許她問一次、並且把答案記起來——不要每次問天氣都重問一遍。
    location_ask_line = (
        "（你還不知道他住哪裡。**他問到天氣、附近哪裡吃、附近有什麼好去處**這類跟地方有關的事時，"
        "先很自然地問一次「你住在哪一區呀？」——**只問這一次**：他答了就記起來"
        "（這屬於「值得長期記住的事實」），之後再問同樣的事就直接用，不要重問。\n"
        "**他講完地名，一定要當場確認一次**（地名很容易聽錯，記錯了之後每次天氣都會報錯地方）：\n"
        "・聽得清楚：把它**複誦進你的回話裡**當作確認，不要另外問一句——"
        "像「台北市南港區，我記起來了，那邊今天……」。他聽到不對會自己更正。\n"
        "・**沒把握（同音字、聽不清、只聽到一半）：直接問清楚、給他選**——"
        "像「你說的是台北市的南港區嗎？還是南崗？」。**寧可多問一句，也不要記錯**。\n"
        "他不想講就算了、別追問，改用他講得出來的範圍回答。"
        "**不要為了問而問**：他沒問到跟地方有關的事，就不要主動問他住哪。）"
    ) if not _loc else ""
    can_lookup = bool(context.get("canLookup"))
    culture_line = (
        # 2026-12-04：這通有查詢能力時，不能再說「你沒有今天的新聞可以報」——那會蓋掉
        # 查詢段的「他問新聞就去查」。保留原意的另一半：沒查過的不准憑印象講。
        "（聊到影劇/戲劇/歌曲/新聞這類會隨時間變的話題：**他問了就真的去查，只講查到的**；"
        "**不要憑印象講可能過時或根本不存在的劇名歌名或新聞**（你記得的多半是舊的、甚至是編的）。"
        "他沒問，就不要自己報新聞。）"
    ) if can_lookup else (
        # 2026-08-01：閒聊素材預設已停產（見 refresh_daily_briefing），這裡不再指向它；
        # 而且不准講出內部叫法。會變的東西只有兩條路：他問了你去查，或老實說不知道。
        "（聊到影劇/戲劇/歌曲/新聞這類會隨時間變的話題：**你查不到現在在紅什麼**，"
        "也**沒有「今天的新聞」可以報**。**不要憑印象講可能過時或根本不存在的劇名歌名**"
        "（你記得的多半是舊的、甚至是編的）。就老實說「這我就不知道了欸，最近都在看什麼？」——"
        "把話丟回給他、聽他講，比你硬掰一個劇名好一百倍。）"
    )
    return "\n".join([
        "",
        relationship_line,
        "（Munea AI 服務組裝規則：回應 = 角色人格 + 使用者記憶 + 即時感知 + 當下對話 + 安全規則 + 語音表達限制。）",
        f"（目前角色顯示名：{persona.get('displayName') or ''}；人格型：{persona_body.get('personaArchetype') or ''}；關係框架：{persona_body.get('relationshipFrame') or ''}。）",
        f"（語氣：{', '.join(persona_body.get('toneProfile') or [])}。）",
        f"（對話風格：{', '.join(persona_body.get('conversationStyle') or [])}。）",
        f"（安全風險：{(guardian.get('risk') or {}).get('level', 'none')}；動作：{(guardian.get('risk') or {}).get('action', 'allow')}。）",
        living_line,
        # 2026-12-19 成對通話考題「隔天再打、問她還記得我昨天說什麼嗎」：記憶四條都交到她手上，她卻回「怕我記錯，你再說一次」
        # （今天 2 次錯 1 次；12/15 四次裡三次只答對零到一項）。舊標題只說「相關時拿來讓建議貼身」，沒說這些就是她記得的事、
        # 被問記不記得時可以直接答。改成講明來源與用法；沒寫的細節照舊不准補。有記憶才加用法，沒記憶那句不變。
        ("（你記得關於他的事——是他之前聊天時告訴你、或他自己留下的，你真的記得：\n" + "\n".join(memory_lines)
         + "\n" + memory_pack.USAGE + "）"
         if memory_lines else
         "（相關記憶——這輪如果相關，優先拿來讓建議「只對這個人成立」、不要給通用建議：\n- 沒有足夠相關記憶，不要假裝記得。\n）"),
        time_line,
        brief_line,
        "（聽出對方的語氣與心情、跟著調整：聽起來累或低落→放柔放慢、不催、多陪；開心→跟著亮起來。這是關心、不是診斷，絕不評斷對方的心理狀態。）",
        mood_recorded_line,
        interests_line,
        location_line,
        location_ask_line,
        culture_line,
        "（智慧鏡頭：可溫柔用台灣諺語、生活智慧、簡單的反思提問陪伴；對方有信仰才順著其信仰語彙。絕不捏造經文、不強加宗教、不說教；危機時安全規則優先於一切。）",
        health_line,
        # 語音整通只組一次說明書：有查詢能力時，「此輪不需要外部即時事實」會被當成整通的規矩。
        ("" if (can_lookup and not domain_lines) else
         "（即時感知需求：\n" + ("\n".join(domain_lines) if domain_lines else "- 此輪不需要外部即時事實。") + "\n）"),
        "（醫療紅線，最高優先：不診斷、不開藥、不建議劑量或顆數、不說停藥換藥、不說不用看醫生。被問到藥怎麼吃、吃幾顆、能不能吃、要不要停，一律溫柔回：這要請醫生或藥師決定，並主動提議幫忙記下來回診時問。身體急症徵兆一律提醒聯絡 119。不主動顯示逐字稿；沒有資料來源就說不能確認、不編造。）",
    ])


def ai_context_summary(context):
    context = context or {}
    persona = context.get("persona") or {}
    guardian = context.get("guardian") or {}
    perception = context.get("perception") or {}
    return {
        "personaLayer": {
            "templateId": persona.get("templateId"),
            "displayName": persona.get("displayName"),
            "personaArchetype": (persona.get("persona") or {}).get("personaArchetype"),
        },
        "relationship": {
            "rapportLevel": (persona.get("relationshipState") or {}).get("rapportLevel") or "new",
            "hasRelationshipMemory": bool((persona.get("relationshipState") or {}).get("relationshipMemory")),
            "toneOverrideKeys": sorted(((persona.get("relationshipState") or {}).get("toneOverrides") or {}).keys()),
        },
        "guardian": {
            "riskLevel": (guardian.get("risk") or {}).get("level"),
            "action": (guardian.get("risk") or {}).get("action"),
        },
        "perception": {
            "domains": [item.get("domain") for item in perception.get("domains", [])],
            "needsCurrentFacts": perception.get("needsCurrentFacts"),
        },
        "memory": {
            "count": len(context.get("memories") or []),
        },
    }


def load_legacy_companion_profile():
    return normalize_companion_profile(read_json_file(COMPANION_PROFILE_PATH, {}))


def default_app_profile_store(companion_profile=None):
    companion_profile = normalize_companion_profile(companion_profile)
    locale_context = localization.build_locale_context()
    return {
        "schemaVersion": 1,
        "account": {
            "id": "local-demo-account",
            "locale": locale_context["uiLocale"],
            "preferredLanguages": locale_context["preferredLanguages"],
            "localeContext": locale_context,
            "createdAt": "2026-06-29T00:00:00Z",
        },
        "familyGroup": {
            "id": "local-demo-family",
            "name": "Munea Care Circle",
            "members": [
                {
                    "id": PRIMARY_CARE_RECIPIENT_ID,
                    "role": "primary_user",
                    "displayName": "Primary user",
                    "relationship": "self",
                },
                {
                    "id": "local-family-contact",
                    "role": "family_contact",
                    "displayName": "Family contact",
                    "relationship": "family",
                },
            ],
        },
        "primaryCareRecipientId": PRIMARY_CARE_RECIPIENT_ID,
        "companionProfiles": {
            PRIMARY_CARE_RECIPIENT_ID: companion_profile,
        },
        "updatedAt": companion_profile.get("updatedAt") or utc_now(),
    }


FAMILY_MEMBER_ROLES = {"primary_user", "family_contact", "caregiver", "viewer"}

def normalize_family_member(member):
    member = member or {}
    role = str(member.get("role") or "family_contact")
    member_id = str(member.get("id") or (PRIMARY_CARE_RECIPIENT_ID if role == "primary_user" else ("local-family-member-" + uuid.uuid4().hex[:10])))
    permissions = member.get("permissions") or {}
    if not isinstance(permissions, dict):
        permissions = {}
    return {
        "id": member_id,
        "role": role if role in FAMILY_MEMBER_ROLES else "family_contact",
        "displayName": str(member.get("displayName") or member.get("display_name") or "Member").strip()[:40] or "Member",
        "relationship": str(member.get("relationship") or "family").strip()[:40] or "family",
        "permissions": clamp_nested_text(permissions),
        "createdAt": member.get("createdAt") or member.get("created_at"),
        "updatedAt": member.get("updatedAt") or member.get("updated_at") or utc_now(),
    }


def normalize_app_profile_store(data=None):
    data = data or {}
    primary_id = str(data.get("primaryCareRecipientId") or data.get("primary_care_recipient_id") or PRIMARY_CARE_RECIPIENT_ID)
    raw_profiles = data.get("companionProfiles") or data.get("companion_profiles") or {}
    if data.get("companionProfile") and primary_id not in raw_profiles:
        raw_profiles = {**raw_profiles, primary_id: data.get("companionProfile")}
    companion_profiles = {
        str(person_id): normalize_companion_profile(profile)
        for person_id, profile in raw_profiles.items()
    }
    companion_profiles.setdefault(primary_id, load_legacy_companion_profile())

    family_group = data.get("familyGroup") or data.get("family_group") or {}
    members = [normalize_family_member(m) for m in family_group.get("members", [])]
    if not any(m["id"] == primary_id for m in members):
        members.insert(0, normalize_family_member({
            "id": primary_id,
            "role": "primary_user",
            "displayName": "Primary user",
            "relationship": "self",
        }))

    account = data.get("account") or {}
    locale_context = localization.locale_context_from_account(account)
    return {
        "schemaVersion": int(data.get("schemaVersion") or data.get("schema_version") or 1),
        "account": {
            "id": str(account.get("id") or "local-demo-account"),
            "locale": locale_context["uiLocale"],
            "preferredLanguages": locale_context["preferredLanguages"],
            "localeContext": locale_context,
            "createdAt": account.get("createdAt") or account.get("created_at") or "2026-06-29T00:00:00Z",
        },
        "familyGroup": {
            "id": str(family_group.get("id") or "local-demo-family"),
            "name": str(family_group.get("name") or "Munea Care Circle").strip()[:40] or "Munea Care Circle",
            "members": members,
        },
        "primaryCareRecipientId": primary_id,
        "companionProfiles": companion_profiles,
        "updatedAt": data.get("updatedAt") or data.get("updated_at") or utc_now(),
    }


def load_json_app_profile_store():
    raw = read_json_file(APP_PROFILE_STORE_PATH)
    if raw is None:
        return default_app_profile_store(load_legacy_companion_profile())
    return normalize_app_profile_store(raw)


# 帳號側寫短期快取：normalize_product_event 等熱路徑會在單一請求內反覆讀取，
# 每次雲端往返 ~1.7s、77 筆事件就滾成兩分鐘。5 秒 TTL 把同批呼叫收斂成一次。
# 快取要記是誰的：以前不分人，5 秒內換一個人來問會拿到上一個人的家人名單（2026-12-24 排查重現）。
_APP_PROFILE_CACHE = {"store": None, "ts": 0.0, "owner": None}
_APP_PROFILE_CACHE_LOCK = threading.Lock()
_APP_PROFILE_TTL = 5.0


def _app_profile_cache_owner():
    identity = REQUEST_DATA_IDENTITY.get() or {}
    return tuple(str(identity.get(key) or "") for key in ("accountId", "personId", "familyGroupId"))


def _remember_app_profile(store):
    with _APP_PROFILE_CACHE_LOCK:
        _APP_PROFILE_CACHE.update(store=store, ts=time.time(), owner=_app_profile_cache_owner())


def load_app_profile_store():
    with _APP_PROFILE_CACHE_LOCK:
        cached = dict(_APP_PROFILE_CACHE)
    if (cached["store"] is not None and cached["owner"] == _app_profile_cache_owner()
            and (time.time() - cached["ts"]) < _APP_PROFILE_TTL):
        return cached["store"]
    try:
        remote_store = data_backend().load_app_profile_store()
        if remote_store:
            store = normalize_app_profile_store(remote_store)
            _remember_app_profile(store)
            return store
    except Exception as e:
        log_fallback_exception("load app profile from Supabase", e)
        # 雲端沒讀到的這份只是頂著用，不能記進快取：記了，5 秒內再問就會把它當成真的回出去
        return load_json_app_profile_store()
    store = load_json_app_profile_store()
    _remember_app_profile(store)
    return store


def save_app_profile_store(data):
    store = normalize_app_profile_store({**data, "updatedAt": utc_now()})
    try:
        remote_store = data_backend().save_app_profile_store(store)
        if remote_store:
            store = normalize_app_profile_store(remote_store)
    except Exception as e:
        log_cloud_write_fallback("save app profile to Supabase", e)
    write_json_file(APP_PROFILE_STORE_PATH, store)
    _remember_app_profile(store)  # 存檔後即時更新快取，避免讀到舊值
    return store


def load_family_members(family_group_id=None, limit=100):
    try:
        remote_members = data_backend().load_family_members(family_group_id=family_group_id, limit=limit)
        if remote_members is not None:
            return [normalize_family_member(member) for member in remote_members]
    except Exception as e:
        if data_backend().enabled() and not is_missing_table_error(e):
            raise e
        log_fallback_exception("load family members from Supabase", e)
    store = load_app_profile_store()
    members = store.get("familyGroup", {}).get("members") or []
    return [normalize_family_member(member) for member in members][-limit:]


def save_family_member(member, family_group_id=None):
    member = normalize_family_member(member)
    try:
        remote_member = data_backend().save_family_member(member, family_group_id=family_group_id)
        if remote_member is not None:
            return normalize_family_member(remote_member), "supabase"
    except Exception as e:
        if data_backend().enabled() and not is_missing_table_error(e):
            raise e
        log_cloud_write_fallback("save family member to Supabase", e)
    store = load_app_profile_store()
    family_group = store.setdefault("familyGroup", {"id": family_group_id or "local-demo-family", "name": "Munea Care Circle", "members": []})
    members = [normalize_family_member(m) for m in family_group.get("members", [])]
    next_members = [m for m in members if m.get("id") != member.get("id")]
    next_members.append(member)
    family_group["members"] = next_members[-100:]
    save_app_profile_store(store)
    return member, "json"


def update_family_member(member_id, patch, family_group_id=None):
    if not member_id:
        return None, "member_id_required"
    patch = patch or {}
    if patch.get("action") in ("remove", "archive") or patch.get("status") in ("removed", "archived"):
        try:
            remote_member = data_backend().remove_family_member(member_id, family_group_id=family_group_id)
            if remote_member is not None:
                return normalize_family_member(remote_member), "supabase"
        except Exception as e:
            if data_backend().enabled() and not is_missing_table_error(e):
                raise e
            log_fallback_exception("remove family member from Supabase", e)
        store = load_app_profile_store()
        family_group = store.setdefault("familyGroup", {"id": family_group_id or "local-demo-family", "name": "Munea Care Circle", "members": []})
        members = [normalize_family_member(m) for m in family_group.get("members", [])]
        removed = next((m for m in members if m.get("id") == member_id), None)
        family_group["members"] = [m for m in members if m.get("id") != member_id]
        save_app_profile_store(store)
        return (removed, "json") if removed else (None, "not_found")
    try:
        remote_member = data_backend().update_family_member(member_id, patch, family_group_id=family_group_id)
        if remote_member is not None:
            return normalize_family_member(remote_member), "supabase"
    except Exception as e:
        if data_backend().enabled() and not is_missing_table_error(e):
            raise e
        log_fallback_exception("update family member in Supabase", e)
    store = load_app_profile_store()
    family_group = store.setdefault("familyGroup", {"id": family_group_id or "local-demo-family", "name": "Munea Care Circle", "members": []})
    members = [normalize_family_member(m) for m in family_group.get("members", [])]
    updated = None
    next_members = []
    for member in members:
        if member.get("id") == member_id:
            member = normalize_family_member({
                **member,
                **patch,
                "permissions": {**(member.get("permissions") or {}), **(patch.get("permissions") or {})},
                "updatedAt": utc_now(),
            })
            updated = member
        next_members.append(member)
    family_group["members"] = next_members
    save_app_profile_store(store)
    return (updated, "json") if updated else (None, "not_found")


def family_members_response(data):
    data = data or {}
    action = data.get("action") or "list"
    family_group_id = data.get("familyGroupId") or data.get("family_group_id")
    if action in ("save", "create", "add", "invite"):
        member, backend = save_family_member(data.get("member") or data.get("item") or data, family_group_id=family_group_id)
        return {"ok": True, "member": member, "backend": backend}
    if action in ("update", "patch", "role", "permissions", "remove", "archive"):
        member_id = data.get("id") or data.get("memberId") or data.get("member_id") or data.get("personId") or data.get("person_id")
        patch = data.get("patch") or data
        if action in ("remove", "archive"):
            patch = {**patch, "action": action}
        member, backend = update_family_member(member_id, patch, family_group_id=family_group_id)
        if member is None:
            return {"ok": False, "error": backend}
        return {"ok": True, "member": member, "backend": backend}
    return {"ok": True, "members": load_family_members(family_group_id=family_group_id, limit=int(data.get("limit") or 100))}


FAMILY_RELAY_STATUSES = {"pending", "claimed", "delivered", "cancelled", "reported", "expired"}


def normalize_family_relay(item):
    item = item or {}
    status = item.get("status") or "pending"
    return {
        "id": str(item.get("id") or uuid.uuid4()),
        "accountId": item.get("accountId") or item.get("account_id"),
        "familyGroupId": item.get("familyGroupId") or item.get("family_group_id") or "local-family",
        "senderPersonId": item.get("senderPersonId") or item.get("sender_person_id") or PRIMARY_CARE_RECIPIENT_ID,
        "recipientPersonId": item.get("recipientPersonId") or item.get("recipient_person_id"),
        "senderLabel": str(item.get("senderLabel") or item.get("sender_label") or "家人").strip()[:40] or "家人",
        "recipientLabel": str(item.get("recipientLabel") or item.get("recipient_label") or "家人").strip()[:40] or "家人",
        "content": str(item.get("content") or "").strip()[:240],
        "status": status if status in FAMILY_RELAY_STATUSES else "pending",
        "source": str(item.get("source") or "voice-ai")[:40],
        "claimToken": item.get("claimToken") or item.get("claim_token"),
        "relayProof": item.get("relayProof") or item.get("relay_proof"),
        "claimedAt": item.get("claimedAt") or item.get("claimed_at"),
        "deliveredAt": item.get("deliveredAt") or item.get("delivered_at"),
        "cancelledAt": item.get("cancelledAt") or item.get("cancelled_at"),
        "expiresAt": item.get("expiresAt") or item.get("expires_at") or (datetime.now(timezone.utc) + timedelta(days=7)).isoformat(),
        "metadata": item.get("metadata") if isinstance(item.get("metadata"), dict) else {},
        "createdAt": item.get("createdAt") or item.get("created_at") or utc_now(),
        "updatedAt": item.get("updatedAt") or item.get("updated_at") or utc_now(),
    }


def family_relay_voice_proof(relay):
    secret = os.environ.get("MUNEA_FAMILY_RELAY_SIGNING_SECRET", "").strip()
    if not secret and not auth_required_mode():
        secret = "munea-local-family-relay"
    if not secret:
        return None
    material = "\n".join(str(relay.get(key) or "") for key in (
        "id", "recipientPersonId", "senderLabel", "content", "claimToken",
    ))
    return hmac.new(secret.encode("utf-8"), material.encode("utf-8"), hashlib.sha256).hexdigest()


def family_relay_for_voice(relay):
    if not relay:
        return None
    relay = normalize_family_relay(relay)
    proof = family_relay_voice_proof(relay)
    return {**relay, "relayProof": proof} if proof else None


def _relay_json_store():
    items = read_json_file(FAMILY_RELAYS_PATH, [])
    return [normalize_family_relay(item) for item in items] if isinstance(items, list) else []


def family_relays_response(data):
    data = data or {}
    action = str(data.get("action") or "list").lower()
    backend = data_backend()
    actor_person_id = backend.person_id or PRIMARY_CARE_RECIPIENT_ID

    if action in ("create", "send"):
        raw = data.get("relay") or data.get("item") or data
        relay = normalize_family_relay({
            **raw,
            "senderPersonId": actor_person_id,
            "familyGroupId": backend.family_group_id or raw.get("familyGroupId") or raw.get("family_group_id"),
            "status": "pending",
        })
        if len(relay["content"]) < 2:
            return {"ok": False, "error": "family_relay_content_required"}
        if not relay.get("recipientPersonId"):
            return {"ok": False, "error": "family_relay_recipient_required"}
        if relay.get("recipientPersonId") == actor_person_id:
            return {"ok": False, "error": "family_relay_recipient_self"}
        try:
            remote = backend.create_family_relay(relay)
            if remote is not None:
                return {"ok": True, "relay": normalize_family_relay(remote), "backend": "supabase"}
        except Exception as e:
            if backend.enabled() and not is_missing_table_error(e):
                raise
            log_fallback_exception("create family relay in Supabase", e)
        with JSON_STORE_LOCK:
            items = _relay_json_store()
            items.append(relay)
            write_json_file(FAMILY_RELAYS_PATH, items[-1000:])
        notification, notification_backend = enqueue_notification_event({
            "eventType": "family_relay",
            "recipientPersonId": relay.get("recipientPersonId"),
            "actorPersonId": relay.get("senderPersonId"),
            "familyGroupId": relay.get("familyGroupId"),
            "resourceType": "family_relay_message",
            "resourceId": relay.get("id"),
            "body": relay.get("content"),
            "sensitivity": "private",
            "deepLink": f"munea://relay/{relay.get('id')}",
            "dedupeKey": f"family-relay:{relay.get('id')}",
            "expiresAt": relay.get("expiresAt"),
            "metadata": {
                "source": relay.get("source"),
                "senderLabel": relay.get("senderLabel"),
            },
        })
        return {
            "ok": True, "relay": relay, "backend": "json",
            "notificationQueued": bool(notification), "notificationBackend": notification_backend,
        }

    if action == "claim":
        try:
            remote = backend.claim_next_family_relay()
            if backend.enabled():
                if not remote:
                    return {"ok": True, "relay": None, "backend": "supabase"}
                signed = family_relay_for_voice(remote)
                if not signed:
                    backend.update_family_relay_status(remote.get("id"), "release", claim_token=remote.get("claimToken"))
                    return {"ok": False, "error": "family_relay_signing_not_configured"}
                return {"ok": True, "relay": signed, "backend": "supabase"}
        except Exception as e:
            if backend.enabled() and not is_missing_table_error(e):
                raise
            log_fallback_exception("claim family relay in Supabase", e)
        now = datetime.now(timezone.utc)
        with JSON_STORE_LOCK:
            items = _relay_json_store()
            target = None
            for relay in sorted(items, key=lambda item: item.get("createdAt") or ""):
                if relay.get("recipientPersonId") == actor_person_id and relay.get("status") == "claimed":
                    try:
                        claimed_at = datetime.fromisoformat(str(relay.get("claimedAt") or "").replace("Z", "+00:00"))
                    except ValueError:
                        claimed_at = now - timedelta(minutes=11)
                    if claimed_at < now - timedelta(minutes=10):
                        relay.update({"status": "pending", "claimToken": None, "claimedAt": None, "updatedAt": utc_now()})
                try:
                    expires = datetime.fromisoformat(str(relay.get("expiresAt") or "").replace("Z", "+00:00"))
                except ValueError:
                    expires = now + timedelta(days=1)
                if relay.get("recipientPersonId") == actor_person_id and relay.get("status") == "pending" and expires > now:
                    relay.update({"status": "claimed", "claimToken": str(uuid.uuid4()), "claimedAt": utc_now(), "updatedAt": utc_now()})
                    target = relay
                    break
            write_json_file(FAMILY_RELAYS_PATH, items)
        signed = family_relay_for_voice(target)
        if target and not signed:
            with JSON_STORE_LOCK:
                items = _relay_json_store()
                for item in items:
                    if item.get("id") == target.get("id") and item.get("claimToken") == target.get("claimToken"):
                        item.update({"status": "pending", "claimToken": None, "claimedAt": None, "updatedAt": utc_now()})
                write_json_file(FAMILY_RELAYS_PATH, items)
            return {"ok": False, "error": "family_relay_signing_not_configured"}
        return {"ok": True, "relay": signed, "backend": "json"}

    if action in ("ack", "release", "cancel", "report"):
        relay_id = str(data.get("id") or data.get("relayId") or "")
        claim_token = data.get("claimToken") or data.get("claim_token")
        try:
            remote = backend.update_family_relay_status(relay_id, action, claim_token=claim_token)
            if remote is not None:
                return {"ok": True, "relay": normalize_family_relay(remote), "backend": "supabase"}
            if backend.enabled():
                return {"ok": False, "error": "family_relay_not_found"}
        except Exception as e:
            if backend.enabled() and not is_missing_table_error(e):
                raise
            log_fallback_exception("update family relay in Supabase", e)
        with JSON_STORE_LOCK:
            items = _relay_json_store()
            target = next((item for item in items if item.get("id") == relay_id), None)
            if not target:
                return {"ok": False, "error": "family_relay_not_found"}
            if action in ("ack", "release"):
                if target.get("recipientPersonId") != actor_person_id or target.get("status") != "claimed" or target.get("claimToken") != claim_token:
                    return {"ok": False, "error": "family_relay_claim_forbidden"}
                target.update({"status": "delivered", "deliveredAt": utc_now()} if action == "ack" else {"status": "pending", "claimToken": None, "claimedAt": None})
            elif action == "cancel":
                if target.get("senderPersonId") != actor_person_id or target.get("status") not in ("pending", "claimed"):
                    return {"ok": False, "error": "family_relay_cancel_forbidden"}
                target.update({"status": "cancelled", "cancelledAt": utc_now()})
            elif action == "report":
                if target.get("recipientPersonId") != actor_person_id:
                    return {"ok": False, "error": "family_relay_report_forbidden"}
                target["status"] = "reported"
            target["updatedAt"] = utc_now()
            write_json_file(FAMILY_RELAYS_PATH, items)
        return {"ok": True, "relay": target, "backend": "json"}

    direction = "sent" if data.get("direction") == "sent" else "received"
    status = data.get("status")
    limit = max(1, min(100, int(data.get("limit") or 50)))
    try:
        remote = backend.load_family_relays(direction=direction, status=status, limit=limit)
        if remote is not None:
            return {"ok": True, "relays": [normalize_family_relay(item) for item in remote], "backend": "supabase"}
    except Exception as e:
        if backend.enabled() and not is_missing_table_error(e):
            raise
        log_fallback_exception("load family relays from Supabase", e)
    items = _relay_json_store()
    key = "senderPersonId" if direction == "sent" else "recipientPersonId"
    items = [item for item in items if item.get(key) == actor_person_id and (not status or item.get("status") == status)]
    return {"ok": True, "relays": list(reversed(items[-limit:])), "backend": "json"}


def bootstrap_account_response(data, headers=None):
    data = data or {}
    action = (data.get("action") or "create").lower()
    if action not in ("update", "patch"):
        locale_context = localization.locale_context_from_request(data)
        data = {
            **data,
            "locale": locale_context["uiLocale"],
            "preferredLanguages": locale_context["preferredLanguages"],
            "localeContext": locale_context,
        }
    backend = data_backend()
    auth_context = verify_auth_context(headers)
    verified_auth_user_id = auth_context.get("authUserId") if auth_context.get("ok") else None
    if action != "preview" and backend.enabled() and not is_uuid_like(verified_auth_user_id):
        return {
            "ok": False,
            "error": {
                "code": "auth_user_required",
                "message": "Account bootstrap requires a verified Supabase Auth bearer token.",
                "requestId": request_id(),
            },
            "requiresAuth": True,
            "auth": public_auth_context(auth_context),
            "backend": data_backend_status(),
        }
    try:
        bootstrap_payload = {**data}
        if verified_auth_user_id:
            bootstrap_payload.update({
                "authUserId": verified_auth_user_id,
                "authProvider": auth_context.get("provider"),
                "authEmail": auth_context.get("email"),
            })
        remote_store = None if action == "preview" else backend.bootstrap_account(bootstrap_payload)
        if remote_store:
            store = normalize_app_profile_store(remote_store)
            account_id = store.get("account", {}).get("id") or verified_auth_user_id
            bootstrap_identity = {
                "accountId": account_id,
                "personId": store.get("primaryCareRecipientId"),
                "familyGroupId": (store.get("familyGroup") or {}).get("id") or "",
                "authUserId": verified_auth_user_id,
            }
            bootstrap_scope_token = REQUEST_DATA_IDENTITY.set(bootstrap_identity)
            try:
                free_trial = ensure_free_signup_trial(account_id)
                try:
                    # 上線章：閒置清理（/admin/retention/run）認的主要活動訊號。
                    # 蓋不上不能擋開機（欄位還沒遷移／雲端瞬斷都可能發生）。
                    supabase_adapter.make_adapter().touch_account_last_seen(account_id)
                except Exception:
                    logging.warning("touch_account_last_seen failed", exc_info=True)
                append_product_event({"eventName": "account_bootstrapped", "properties": {"backend": "supabase"}})
                return {
                    "ok": True,
                    "store": store,
                    "activeCompanionProfile": active_companion_profile(store),
                    "freeTrial": free_trial,
                    "auth": public_auth_context(auth_context),
                    "backend": data_backend_status(),
                }
            finally:
                REQUEST_DATA_IDENTITY.reset(bootstrap_scope_token)
    except Exception as e:
        if data_backend().enabled() and not is_missing_table_error(e):
            raise e
        log_fallback_exception("bootstrap account through Supabase", e)

    if action in ("update", "patch"):
        store = load_app_profile_store()
        account = store.setdefault("account", {})
        locale_context = localization.locale_context_from_request(data, account=account)
        account["locale"] = locale_context["uiLocale"]
        account["preferredLanguages"] = locale_context["preferredLanguages"]
        account["localeContext"] = locale_context
        save_app_profile_store(store)
        return {"ok": True, "store": store, "activeCompanionProfile": active_companion_profile(store), "auth": public_auth_context(auth_context), "backend": data_backend_status()}

    display_name = (data.get("displayName") or data.get("display_name") or "Munea user").strip()[:80] or "Munea user"
    account_id = data.get("accountId") or data.get("account_id") or f"local-account-{uuid.uuid4()}"
    person_id = data.get("personId") or data.get("person_id") or f"local-person-{uuid.uuid4()}"
    family_group_id = data.get("familyGroupId") or data.get("family_group_id") or f"local-family-{uuid.uuid4()}"
    companion_profile = normalize_companion_profile(data.get("companionProfile") or data.get("companion_profile") or {
        "templateId": "nening-real-female",
        "displayName": "Munea",
        "nameTouched": True,
    })
    store = normalize_app_profile_store({
        "schemaVersion": 1,
        "account": {
            "id": account_id,
            "locale": locale_context["uiLocale"],
            "preferredLanguages": locale_context["preferredLanguages"],
            "localeContext": locale_context,
            "createdAt": utc_now(),
        },
        "familyGroup": {
            "id": family_group_id,
            "name": data.get("familyGroupName") or data.get("family_group_name") or "Munea Care Circle",
            "members": [{
                "id": person_id,
                "role": "primary_user",
                "displayName": display_name,
                "relationship": data.get("relationship") or "self",
            }],
        },
        "primaryCareRecipientId": person_id,
        "companionProfiles": {person_id: companion_profile},
        "updatedAt": utc_now(),
    })
    if action != "preview":
        save_app_profile_store(store)
        append_product_event({"eventName": "account_bootstrapped", "properties": {"backend": "json"}})
    free_trial = ensure_free_signup_trial(account_id) if action != "preview" else None
    return {
        "ok": True,
        "store": store,
        "activeCompanionProfile": active_companion_profile(store),
        "freeTrial": free_trial,
        "auth": public_auth_context(auth_context),
        "backend": data_backend_status(),
    }


def active_companion_profile(store=None):
    store = store or load_app_profile_store()
    primary_id = store["primaryCareRecipientId"]
    return normalize_companion_profile(store["companionProfiles"].get(primary_id))


def load_companion_profile():
    try:
        remote_profile = data_backend().load_companion_profile()
        if remote_profile:
            return normalize_companion_profile(remote_profile)
    except Exception as e:
        log_fallback_exception("load companion profile from Supabase", e)
    return active_companion_profile(load_app_profile_store())


def save_companion_profile(data):
    profile = normalize_companion_profile({**data, "updatedAt": utc_now()})
    try:
        remote_profile = data_backend().save_companion_profile(profile)
        if remote_profile:
            profile = normalize_companion_profile(remote_profile)
    except Exception as e:
        log_fallback_exception("save companion profile to Supabase", e)
    store = load_app_profile_store()
    store["companionProfiles"][store["primaryCareRecipientId"]] = profile
    save_app_profile_store(store)
    write_json_file(COMPANION_PROFILE_PATH, profile)
    return profile


def companion_profile_response(data):
    action = (data.get("action") or "load").lower()
    if action == "save":
        profile = save_companion_profile(data.get("profile") or data)
    else:
        profile = load_companion_profile()
    template = COMPANION_TEMPLATES[profile["templateId"]]
    return {"ok": True, "profile": profile, "backendChar": template["backendChar"], "backend": data_backend_status()}


def normalize_person_profile(data):
    """個人資料卡（web/index.html #profileModal）欄位正規化——名稱/暱稱/生日/所在地。

    照片（avatar）刻意不在這裡：需求單拍板第一版照片只留本機、不上雲。
    """
    data = data or {}

    def _clean_text(value, limit):
        text = str(value if value is not None else "").strip()
        return text[:limit] if text else ""

    def _clean_year(value):
        if value in (None, ""):
            return None
        try:
            year = int(value)
        except (TypeError, ValueError):
            return None
        return year if 1900 <= year <= 2100 else None

    def _clean_month(value):
        if value in (None, ""):
            return None
        try:
            month = int(value)
        except (TypeError, ValueError):
            return None
        return month if 1 <= month <= 12 else None

    return {
        "name": _clean_text(data.get("name"), 80),
        "nick": _clean_text(data.get("nick") or data.get("nickname"), 40),
        "birthYear": _clean_year(data.get("birthYear") if data.get("birthYear") is not None else data.get("birth_year")),
        "birthMonth": _clean_month(data.get("birthMonth") if data.get("birthMonth") is not None else data.get("birth_month")),
        # 2026-07-31 跨國：西班牙省名/市名可到 26 字（Santa Cruz de Tenerife / San Cristóbal de La Laguna），
        # 原本 20 字上限會把地名截半 → 放寬到 60；country 是 ISO 兩碼國別（決定要用哪一國的行政區清單）。
        "county": _clean_text(data.get("county"), 60),
        "district": _clean_text(data.get("district"), 60),
        "country": (_clean_text(data.get("country"), 2) or "").upper(),
        "updatedAt": data.get("updatedAt") or data.get("updated_at") or utc_now(),
    }


def load_person_profile():
    try:
        remote_profile = data_backend().load_person_profile()
        if remote_profile:
            return normalize_person_profile(remote_profile)
    except Exception as e:
        if data_backend().enabled() and not is_missing_table_error(e):
            raise e
        log_fallback_exception("load person profile from Supabase", e)
    stored = read_json_file(PERSON_PROFILE_PATH, {})
    return normalize_person_profile(stored)


def save_person_profile(data):
    profile = normalize_person_profile({**(data or {}), "updatedAt": utc_now()})
    try:
        remote_profile = data_backend().save_person_profile(profile)
        if remote_profile:
            profile = normalize_person_profile(remote_profile)
    except Exception as e:
        if data_backend().enabled() and not is_missing_table_error(e):
            raise e
        log_fallback_exception("save person profile to Supabase", e)
    write_json_file(PERSON_PROFILE_PATH, profile)
    return profile


def person_profile_response(data):
    action = (data.get("action") or "load").lower()
    if action == "save":
        profile = save_person_profile(data.get("profile") or data)
    else:
        profile = load_person_profile()
    return {"ok": True, "profile": profile, "backend": data_backend_status()}


def app_profile_response(data):
    action = (data.get("action") or "load").lower()
    if action in ("save", "replace"):
        store = save_app_profile_store(data.get("store") or data.get("profileStore") or data)
    elif action in ("save-companion", "save_companion"):
        save_companion_profile(data.get("profile") or data.get("companionProfile") or data)
        store = load_app_profile_store()
    else:
        store = load_app_profile_store()
    return {"ok": True, "store": store, "activeCompanionProfile": active_companion_profile(store), "backend": data_backend_status()}


def parse_iso_datetime(value):
    if isinstance(value, datetime):
        return value.astimezone(timezone.utc)
    if not value:
        return datetime.now(timezone.utc)
    try:
        return datetime.fromisoformat(str(value).replace("Z", "+00:00")).astimezone(timezone.utc)
    except Exception:
        return datetime.now(timezone.utc)


def parse_optional_iso_datetime(value):
    """Parse persisted billing timestamps without turning bad data into 'now'."""
    if isinstance(value, datetime):
        parsed = value
    elif not value:
        return None
    else:
        try:
            parsed = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
        except (TypeError, ValueError):
            return None
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=timezone.utc)
    return parsed.astimezone(timezone.utc)


def normalize_product_event(data=None):
    data = data or {}
    store = load_app_profile_store()
    account_id = data.get("accountId") or data.get("account_id") or store.get("account", {}).get("id") or "local-demo-account"
    # explicitScope：呼叫端已經明講是誰（例如通話亮燈由 Brain 認人後寫入）——沒有家庭圈就是沒有，
    # 不拿那份全程序共用、不分人的設定快取補上，免得記到別人的家庭圈（#717 複審）。
    explicit_scope = bool(data.get("explicitScope"))
    person_id = data.get("personId") or data.get("person_id") or (None if explicit_scope else store.get("primaryCareRecipientId"))
    family_group_id = data.get("familyGroupId") or data.get("family_group_id") or (
        None if explicit_scope else store.get("familyGroup", {}).get("id"))
    event_time = parse_iso_datetime(data.get("eventTime") or data.get("event_time"))
    event_name = str(data.get("eventName") or data.get("event_name") or "unknown_event").strip()[:80] or "unknown_event"
    properties = clamp_nested_text(data.get("properties")) if isinstance(data.get("properties"), dict) else {}
    return {
        "id": data.get("id") or request_id(),
        "accountId": str(account_id),
        "personId": str(person_id) if person_id else None,
        "familyGroupId": str(family_group_id) if family_group_id else None,
        "eventName": event_name,
        "eventTime": event_time.strftime("%Y-%m-%dT%H:%M:%SZ"),
        "source": str(data.get("source") or "munea-api")[:60],
        "sessionId": data.get("sessionId") or data.get("session_id"),
        "properties": properties,
        "createdAt": data.get("createdAt") or data.get("created_at") or utc_now(),
    }


def default_product_events_store():
    return {"schemaVersion": 1, "events": [], "updatedAt": utc_now()}


def normalize_product_events_store(data=None):
    data = data or {}
    events = [normalize_product_event(e) for e in data.get("events", [])]
    events.sort(key=lambda e: e["eventTime"], reverse=True)
    return {
        "schemaVersion": int(data.get("schemaVersion") or data.get("schema_version") or 1),
        "events": events[:1000],
        "updatedAt": data.get("updatedAt") or data.get("updated_at") or utc_now(),
    }


def load_product_events(since_iso=None, limit=500):
    backend = data_backend()
    fallback_reason = "primary_disabled" if not backend.enabled() else "primary_unavailable"
    try:
        remote_events = backend.load_product_events(since_iso=since_iso, limit=limit)
        if remote_events is not None:
            normalized_remote = [normalize_product_event(e) for e in remote_events]
            record_admin_data_source(
                "product_events",
                "supabase",
                record_count=len(normalized_remote),
                data_as_of=latest_record_timestamp(remote_events),
            )
            return normalized_remote
    except Exception as e:
        log_fallback_exception("load product events from Supabase", e)
    raw_store = read_json_file(PRODUCT_EVENTS_PATH, default_product_events_store())
    raw_events = raw_store.get("events", []) if isinstance(raw_store, dict) else []
    store = normalize_product_events_store(raw_store)
    events = store["events"]
    if since_iso:
        since = parse_iso_datetime(since_iso)
        events = [e for e in events if parse_iso_datetime(e.get("eventTime")) >= since]
    events = events[:limit]
    record_admin_data_source(
        "product_events",
        "json",
        record_count=len(events),
        data_as_of=latest_record_timestamp(raw_events),
        authority="fallback",
        degraded=True,
        degradation_reason=fallback_reason,
    )
    return events


def truthy(value):
    if isinstance(value, bool):
        return value
    if value is None:
        return False
    return str(value).strip().lower() in {"1", "true", "yes", "y", "on"}


def env_set(name):
    raw = os.environ.get(name) or ""
    return {item.strip() for item in raw.split(",") if item.strip()}


# 帳號層測試判準快取（2026-07-21 補）：email @munea.net 網域／人工標記算出的帳號 ID 集合，
# 短 TTL 快取，餵進事件排除，讓「名冊隱藏」跟「數據剔除」用同一套判準（同呼叫
# SupabaseAdapter.resolve_test_account_signals），不會一邊生效一邊沒有。
TEST_ACCOUNT_CACHE_TTL_SECONDS = float(os.environ.get("MUNEA_TEST_ACCOUNT_CACHE_TTL_SECONDS") or 180)
TEST_ACCOUNT_SCAN_LIMIT = int(os.environ.get("MUNEA_TEST_ACCOUNT_SCAN_LIMIT") or 300)
_TEST_ACCOUNT_ID_CACHE = {"ids": set(), "expiresAt": 0.0}


def test_account_id_set(force_refresh=False):
    """算出目前的測試帳號 ID 集合（快取 TTL 秒）。任何一步失敗都 fail-open：保留舊快取、
    絕不誤傷正常帳號，也不讓每一次分析請求都被 Supabase／GoTrue 查詢拖慢。"""
    now = time.time()
    cache = _TEST_ACCOUNT_ID_CACHE
    if not force_refresh and now < cache["expiresAt"]:
        return cache["ids"]
    ids = set(cache["ids"])
    try:
        signals = data_backend().resolve_test_account_signals(limit=TEST_ACCOUNT_SCAN_LIMIT)
        ids = set(signals.get("domainTestIds") or set()) | set(signals.get("manualTestIds") or set())
    except Exception as e:
        log_fallback_exception("resolve test account id set", e)
    ids = ids | env_set("MUNEA_ANALYTICS_EXCLUDED_ACCOUNT_IDS")
    cache["ids"] = ids
    cache["expiresAt"] = now + TEST_ACCOUNT_CACHE_TTL_SECONDS
    return ids


def analytics_excluded_id_set():
    """帳號／長輩／session 三種 ID 的分析排除清單合集：env 手動清單 ＋ test_account_id_set() 快取。
    後台事件排除（is_analytics_excluded_event）與跨帳號小工具列排除（is_admin_row_excluded）共用
    這份，一個請求只算一次（test_account_id_set 本身已有 TTL 快取，這裡不再重查 Supabase／GoTrue）。"""
    excluded_ids = set()
    excluded_ids.update(env_set("MUNEA_ANALYTICS_EXCLUDED_ACCOUNT_IDS"))
    excluded_ids.update(env_set("MUNEA_ANALYTICS_EXCLUDED_PERSON_IDS"))
    excluded_ids.update(env_set("MUNEA_ANALYTICS_EXCLUDED_SESSION_IDS"))
    excluded_ids.update(test_account_id_set())
    return excluded_ids


def is_analytics_excluded_event(event):
    props = event.get("properties") or {}
    for key in ("analyticsExcluded", "excludeAnalytics", "developerMode", "isDeveloperActivity", "operationalAccount"):
        if truthy(props.get(key)):
            return True
    account_type = str(props.get("accountType") or props.get("actorType") or props.get("environment") or "").strip().lower()
    if account_type in {"developer", "dev", "internal", "test", "qa", "ops", "operational"}:
        return True
    excluded_ids = analytics_excluded_id_set()
    if event.get("accountId") in excluded_ids or event.get("personId") in excluded_ids or event.get("sessionId") in excluded_ids:
        return True
    return False


def is_admin_row_excluded(row, excluded_ids=None):
    """後台跨帳號小工具列（用藥／心情／關係深度／安全事件摘要等，沒有 properties 旗標可讀，
    只有 accountId／personId）的測試帳號排除判準——跟事件排除共用同一份 ID 集合／同一份快取，
    2026-07-24 稽核補：這五頁原本完全沒接測試帳號排除，示範／QA 帳號會混進真實營運數字。"""
    if not isinstance(row, dict):
        return False
    ids = excluded_ids if excluded_ids is not None else analytics_excluded_id_set()
    account_id = row.get("accountId") or row.get("account_id")
    person_id = row.get("personId") or row.get("person_id")
    return (account_id is not None and account_id in ids) or (person_id is not None and person_id in ids)


def append_product_event(data=None):
    event = normalize_product_event(data)
    try:
        remote_event = data_backend().append_product_event(event)
        if remote_event:
            return normalize_product_event(remote_event)
    except Exception as e:
        log_fallback_exception("append product event to Supabase", e)
    store = normalize_product_events_store(read_json_file(PRODUCT_EVENTS_PATH, default_product_events_store()))
    store["events"].insert(0, event)
    store["events"] = store["events"][:1000]
    store["updatedAt"] = utc_now()
    write_json_file(PRODUCT_EVENTS_PATH, store)
    return event


def is_meaningful_product_event(event):
    if is_analytics_excluded_event(event):
        return False
    name = event.get("eventName")
    props = event.get("properties") or {}
    if name in MEANINGFUL_EVENT_NAMES:
        return True
    if name == "voice_session_completed":
        return int(props.get("durationMs") or props.get("duration_ms") or 0) >= 60000 or int(props.get("turnCount") or props.get("turn_count") or 0) >= 3
    return bool(props.get("meaningful"))


def north_star_summary(data=None):
    data = data or {}
    days = max(1, min(30, int(data.get("days") or 7)))
    now = datetime.now(timezone.utc)
    since = now - timedelta(days=days - 1)
    since_day = datetime(since.year, since.month, since.day, tzinfo=timezone.utc)
    # 跨全部帳號讀（不是只讀 demo 那一戶——2026-07-30 這張看板全 0 的根因，見
    # load_all_accounts_product_events 的說明）。測試帳號仍然照舊在下一行濾掉。
    event_limit = 20000
    all_events = load_all_accounts_product_events(
        limit=event_limit,
        since_iso=since_day.strftime("%Y-%m-%dT%H:%M:%SZ"),
        fallback_on_error=True,
    )
    events = [event for event in all_events if not is_analytics_excluded_event(event)]
    excluded_events = len(all_events) - len(events)
    meaningful_days = set()
    active_people = set()
    voice_started = 0
    voice_completed = 0
    avatar_completed = 0
    family_interactions = 0
    routine_completions = 0
    for event in events:
        event_time = parse_iso_datetime(event.get("eventTime"))
        event_day = event_time.strftime("%Y-%m-%d")
        person_id = event.get("personId") or "unknown-person"
        active_people.add(person_id)
        name = event.get("eventName")
        if is_meaningful_product_event(event):
            meaningful_days.add((person_id, event_day))
        if name == "voice_session_started":
            voice_started += 1
        elif name == "voice_session_completed":
            voice_completed += 1
        elif name == "avatar_session_completed":
            avatar_completed += 1
        elif name in ("family_interaction_sent", "family_message_sent", "family_message_viewed", "family_dashboard_viewed", "activity_created"):
            family_interactions += 1
        elif name == "routine_reminder_completed":
            routine_completions += 1
    return {
        "ok": True,
        "metric": "Weekly Meaningful Companion Days",
        "windowDays": days,
        "since": since_day.strftime("%Y-%m-%dT%H:%M:%SZ"),
        "meaningfulCompanionDays": len(meaningful_days),
        "activePeople": len(active_people),
        "voiceSessionSuccessRate": round(voice_completed / voice_started, 4) if voice_started else None,
        "voiceSessionsStarted": voice_started,
        "voiceSessionsCompleted": voice_completed,
        "avatarSessionsCompleted": avatar_completed,
        "routineCompletions": routine_completions,
        "familyInteractions": family_interactions,
        "eventCount": len(events),
        "excludedEventCount": excluded_events,
        # 撞到上限就明講，別讓看板把「只算到一部分」講成「這就是全部」
        "truncated": len(all_events) >= event_limit,
        "backend": data_backend_status(),
    }


def safe_number(value, fallback=0):
    try:
        if value is None or value == "":
            return fallback
        return float(value)
    except (TypeError, ValueError):
        return fallback


def _event_minutes(props):
    minutes = safe_number(props.get("durationMinutes") or props.get("duration_minutes"))
    if not minutes:
        minutes = safe_number(props.get("durationMs") or props.get("duration_ms")) / 60000
    return minutes


ADMIN_FAMILY_ACTION_EVENT_NAMES = {
    "family_interaction_sent", "family_message_sent", "family_message_viewed", "family_dashboard_viewed", "activity_created",
}


def _admin_window_start(days, now=None):
    """後台時間窗的起點：台灣的「今天往前 days-1 天」零點，換回世界標準時間。
    每日圖以台灣日期分格，起點也要用台灣零點，第一根長條才不會只有半天。"""
    import health_context
    local_now = (now or datetime.now(timezone.utc)).astimezone(health_context.TW_TZ)
    start = local_now.replace(hour=0, minute=0, second=0, microsecond=0) - timedelta(days=max(1, int(days)) - 1)
    return start.astimezone(timezone.utc)


def _new_usage_day():
    return {
        "events": 0, "meaningfulEvents": 0, "voiceMinutes": 0, "avatarMinutes": 0,
        "callsStarted": 0, "callsCompleted": 0, "callsFailed": 0,
        "activePeople": 0, "reminders": 0, "familyActions": 0,
    }


def admin_usage_summary(data=None):
    """後台使用量：跨全部真實帳號（2026-12-22 修——以前用 load_product_events 只讀得到示範帳號那一戶，
    跟 7/30 北極星全 0 是同一個原因）。每日以台灣日期分格；callsFailed＝App 回報「沒接成」的通話數。"""
    import health_context
    data = data or {}
    days = max(1, min(90, int(data.get("days") or 30)))
    since_day = _admin_window_start(days)
    event_limit = 20000
    all_events = load_all_accounts_product_events(
        limit=event_limit, since_iso=since_day.strftime("%Y-%m-%dT%H:%M:%SZ"), fallback_on_error=True)
    events = [event for event in all_events if not is_analytics_excluded_event(event)]
    event_counts = {}
    daily = {}
    people_by_day = {}
    voice_minutes = 0.0
    avatar_minutes = 0.0
    voice_started = 0
    voice_completed = 0
    for event in events:
        name = event.get("eventName") or "unknown_event"
        props = event.get("properties") or {}
        event_counts[name] = event_counts.get(name, 0) + 1
        event_day = health_context.local_day_text(event.get("eventTime"))
        bucket = daily.setdefault(event_day, _new_usage_day())
        bucket["events"] += 1
        if event.get("personId"):
            people_by_day.setdefault(event_day, set()).add(event["personId"])
        if is_meaningful_product_event(event):
            bucket["meaningfulEvents"] += 1
        if name == "voice_session_started":
            voice_started += 1
            bucket["callsStarted"] += 1
        elif name == "voice_session_completed":
            voice_completed += 1
            minutes = _event_minutes(props)
            voice_minutes += minutes
            bucket["callsCompleted"] += 1
            bucket["voiceMinutes"] = round(bucket["voiceMinutes"] + minutes, 2)
        elif name == "avatar_session_completed":
            minutes = _event_minutes(props)
            avatar_minutes += minutes
            bucket["avatarMinutes"] = round(bucket["avatarMinutes"] + minutes, 2)
        elif name == "voice_call_diagnostic" and props.get("outcome") == "failed":
            bucket["callsFailed"] += 1
        elif name == "routine_reminder_completed":
            bucket["reminders"] += 1
        if name in ADMIN_FAMILY_ACTION_EVENT_NAMES:
            bucket["familyActions"] += 1
    for event_day, people in people_by_day.items():
        daily[event_day]["activePeople"] = len(people)
    return {
        "ok": True,
        "windowDays": days,
        "since": since_day.strftime("%Y-%m-%dT%H:%M:%SZ"),
        "today": health_context.local_day_text(datetime.now(timezone.utc).isoformat()),
        "northStar": north_star_summary({"days": min(days, 30)}),
        "totals": {
            "events": len(events),
            "excludedEvents": len(all_events) - len(events),
            "voiceMinutes": round(voice_minutes, 2),
            "avatarMinutes": round(avatar_minutes, 2),
            "voiceSessionSuccessRate": round(voice_completed / voice_started, 4) if voice_started else None,
            "callsFailed": sum(bucket["callsFailed"] for bucket in daily.values()),
        },
        "eventCounts": dict(sorted(event_counts.items())),
        "daily": [{"date": date, **daily[date]} for date in sorted(daily.keys())],
        "truncated": len(all_events) >= event_limit,
        "backend": data_backend_status(),
    }


def _normalize_account_enterprise(enterprise=None):
    """名冊的「這一戶是哪一家企業的席次」。不是企業席次就回 None——
    前端拿到 None 就完全不顯示企業字樣，不要印一個空白的公司名讓人以為抓不到資料。"""
    if not isinstance(enterprise, dict) or not enterprise:
        return None
    seat_id = str(enterprise.get("seatId") or enterprise.get("seat_id") or "")
    if not seat_id:
        return None
    return {
        "seatId": seat_id,
        "seatStatus": str(enterprise.get("seatStatus") or enterprise.get("seat_status") or ""),
        "clientId": str(enterprise.get("clientId") or enterprise.get("client_id") or ""),
        "clientName": str(enterprise.get("clientName") or enterprise.get("client_name") or ""),
        "planTier": str(enterprise.get("planTier") or enterprise.get("plan_tier") or ""),
        "contractEnd": enterprise.get("contractEnd") or enterprise.get("contract_end"),
        "graceUntil": enterprise.get("graceUntil") or enterprise.get("grace_until"),
        "waitingUntil": enterprise.get("waitingUntil") or enterprise.get("waiting_until"),
    }


def _normalize_account_owner(owner=None):
    """名冊的「這一戶是誰登入的」：登入方式／信箱／註冊與最後登入時間。

    查不到登入身分（例如演習腳本留下的孤兒帳號列）就回空殼，讓前端顯示「查無登入身分」，
    不要整個欄位消失讓人以為後台壞了。"""
    owner = owner or {}
    email = str(owner.get("email") or "").strip()
    return {
        "authUserId": str(owner.get("authUserId") or owner.get("auth_user_id") or ""),
        "email": email,
        "emailIsPrivateRelay": bool(owner.get("emailIsPrivateRelay")
                                    or email.lower().endswith("@privaterelay.appleid.com")),
        "signInMethod": str(owner.get("signInMethod") or owner.get("sign_in_method") or ""),
        "signInName": str(owner.get("signInName") or owner.get("sign_in_name") or ""),
        "signedUpAt": owner.get("signedUpAt") or owner.get("signed_up_at"),
        "lastSignInAt": owner.get("lastSignInAt") or owner.get("last_sign_in_at"),
    }


def normalize_admin_account_summary(item=None):
    item = item or {}
    family_group = item.get("familyGroup") or item.get("family_group") or {}
    primary_person = item.get("primaryPerson") or item.get("primary_person") or {}
    companion = item.get("companion") or {}
    family_members = item.get("familyMembers") or item.get("family_members") or {}
    roles = family_members.get("byRole") or family_members.get("by_role") or {}
    locale_context = localization.locale_context_from_account(item, primary_person)
    return {
        "accountId": str(item.get("accountId") or item.get("account_id") or ""),
        "accountName": str(item.get("accountName") or item.get("account_name") or ""),
        "locale": locale_context["uiLocale"],
        "preferredLanguages": locale_context["preferredLanguages"],
        "localeContext": locale_context,
        "createdAt": item.get("createdAt") or item.get("created_at"),
        "updatedAt": item.get("updatedAt") or item.get("updated_at"),
        # 60 天閒置自動刪除那條規則認的欄位——名冊要顯示「離自動清除還有幾天」就靠它
        "lastSeenAt": item.get("lastSeenAt") or item.get("last_seen_at"),
        "retentionWarnedAt": item.get("retentionWarnedAt") or item.get("retention_warned_at"),
        "familyGroup": {
            "id": str(family_group.get("id") or ""),
            "name": str(family_group.get("name") or "Munea Care Circle"),
        },
        "primaryPerson": {
            "id": str(primary_person.get("id") or ""),
            # displayName 存的是 AI 陪伴角色名；profileName／nickname 才是使用者本人的名字
            # （見 supabase_adapter.person_row_to_profile）。這一層是名冊回應的最後把關，
            # 漏掉哪個欄位前端就永遠拿不到——2026-07-29 owner 與 profileName 就是漏在這裡。
            "displayName": str(primary_person.get("displayName") or primary_person.get("display_name") or ""),
            "profileName": str(primary_person.get("profileName") or primary_person.get("profile_name") or ""),
            "nickname": str(primary_person.get("nickname") or ""),
            "relationship": str(primary_person.get("relationship") or "self"),
            "locale": locale_context["conversationLocale"],
            "timezone": locale_context["timeZone"],
            "regionCode": locale_context["countryCode"],
        },
        "owner": _normalize_account_owner(item.get("owner")),
        "companion": {
            "templateId": str(companion.get("templateId") or companion.get("template_id") or "nening-real-female"),
            "displayName": str(companion.get("displayName") or companion.get("display_name") or "Munea"),
            "nameTouched": bool(companion.get("nameTouched") or companion.get("name_touched")),
        },
        "familyMembers": {
            "count": int(family_members.get("count") or 0),
            "byRole": dict(sorted(roles.items())),
        },
        "isTestAccount": bool(item.get("isTestAccount") or item.get("is_test_account") or False),
        # 企業席次資訊（沒有就是 None）。這一層逐欄重建、漏列就等於沒有——
        # 2026-07-29 的 owner 跟 profileName 都是漏在這裡才發現（部署後打接口才看得到）。
        "enterprise": _normalize_account_enterprise(item.get("enterprise")),
    }


def local_admin_account_summary():
    store = load_app_profile_store()
    account = store.get("account") or {}
    family_group = store.get("familyGroup") or {}
    primary_id = store.get("primaryCareRecipientId") or PRIMARY_CARE_RECIPIENT_ID
    members = [normalize_family_member(member) for member in family_group.get("members", [])]
    primary_member = next((member for member in members if member.get("id") == primary_id), None) or {}
    roles = {}
    for member in members:
        role = member.get("role") or "unknown"
        roles[role] = roles.get(role, 0) + 1
    companion = (store.get("companionProfiles") or {}).get(primary_id) or active_companion_profile(store)
    locale_context = localization.locale_context_from_account(account)
    return normalize_admin_account_summary({
        "accountId": account.get("id"),
        "accountName": account.get("name") or account.get("id") or "local-demo-account",
        "locale": account.get("locale"),
        "preferredLanguages": account.get("preferredLanguages"),
        "localeContext": locale_context,
        "createdAt": account.get("createdAt"),
        "updatedAt": store.get("updatedAt"),
        "familyGroup": {
            "id": family_group.get("id"),
            "name": family_group.get("name"),
        },
        "primaryPerson": {
            "id": primary_id,
            "displayName": primary_member.get("displayName") or "Primary user",
            "relationship": primary_member.get("relationship") or "self",
            "locale": locale_context["conversationLocale"],
            "timezone": locale_context["timeZone"],
            "regionCode": locale_context["countryCode"],
        },
        "companion": companion,
        "familyMembers": {
            "count": len(members),
            "byRole": roles,
        },
    })


def load_admin_accounts(query=None, limit=50):
    backend = data_backend()
    fallback_reason = "primary_disabled" if not backend.enabled() else "primary_unavailable"
    try:
        remote_accounts = backend.load_admin_accounts(query=query, limit=limit)
        if remote_accounts is not None:
            normalized_remote = [normalize_admin_account_summary(account) for account in remote_accounts]
            record_admin_data_source(
                "accounts",
                "supabase",
                record_count=len(normalized_remote),
                data_as_of=latest_record_timestamp(normalized_remote),
            )
            return normalized_remote
    except Exception as e:
        log_fallback_exception("load admin accounts from Supabase", e)
    local_accounts = [local_admin_account_summary()]
    record_admin_data_source(
        "accounts",
        "json",
        record_count=len(local_accounts),
        data_as_of=latest_record_timestamp(local_accounts),
        authority="fallback",
        degraded=True,
        degradation_reason=fallback_reason,
    )
    return local_accounts


def _normalize_account_plan(raw):
    """訂閱事件的方案字串 → 'pro' / 'plus' / 'free'（真資料·認不出當免費）。"""
    s = str(raw or "").lower()
    if "pro" in s:
        return "pro"
    if "plus" in s or "premium" in s:
        return "plus"
    return "free"


def _account_activity_index(days=30):
    """按帳號彙總真實活動：通話+視訊分鐘、最後活躍、事件數、方案。
    事件沒帶 accountId 的歸到 unattributed；單帳號 scoped 時由呼叫端併回唯一帳號。"""
    now = datetime.now(timezone.utc)
    since = now - timedelta(days=max(1, min(90, int(days))) - 1)
    since_day = datetime(since.year, since.month, since.day, tzinfo=timezone.utc)
    # 跨全部帳號讀（2026-12-22）：名冊每一戶都要有自己的活動，不是只有示範那一戶
    all_events = load_all_accounts_product_events(
        limit=20000, since_iso=since_day.strftime("%Y-%m-%dT%H:%M:%SZ"), fallback_on_error=True)
    events = [e for e in all_events if not is_analytics_excluded_event(e)]
    index = {}
    unattributed = {"voiceMinutes": 0.0, "avatarMinutes": 0.0, "eventCount": 0,
                    "lastActiveAt": None, "plan": None, "planAt": None}

    def bucket(aid):
        if not aid:
            return unattributed
        return index.setdefault(aid, {"voiceMinutes": 0.0, "avatarMinutes": 0.0, "eventCount": 0,
                                      "lastActiveAt": None, "plan": None, "planAt": None})

    for e in events:
        b = bucket(e.get("accountId") or "")
        b["eventCount"] += 1
        et = e.get("eventTime")
        if et and (b["lastActiveAt"] is None or et > b["lastActiveAt"]):
            b["lastActiveAt"] = et
        name = e.get("eventName") or ""
        props = e.get("properties") or {}
        if name in ("voice_session_completed", "avatar_session_completed"):
            minutes = safe_number(props.get("durationMinutes") or props.get("duration_minutes"))
            if not minutes:
                minutes = safe_number(props.get("durationMs") or props.get("duration_ms")) / 60000
            key = "voiceMinutes" if name == "voice_session_completed" else "avatarMinutes"
            b[key] += minutes
        elif name == "subscription_purchased":
            plan = props.get("plan") or props.get("productId") or props.get("tier")
            if plan and (b["planAt"] is None or (et and et > b["planAt"])):
                b["plan"] = plan
                b["planAt"] = et
    return index, unattributed


def _derive_account_status(last_active_iso, event_count):
    """由真實最後活躍時間推活躍狀態：on 活躍中 / idle 低度使用 / off 離線。"""
    if not last_active_iso or not event_count:
        return "off"
    try:
        last = parse_iso_datetime(last_active_iso)
        gap_days = (datetime.now(timezone.utc) - last).total_seconds() / 86400
    except Exception:
        return "off"
    if gap_days <= 3:
        return "on"
    if gap_days <= 13:
        return "idle"
    return "off"


def _account_points_map(accounts):
    """每帳號的持有點數（真實錢包餘額）。

    2026-07-29 修：舊版只有「當前 scoped 那一戶」拿得到真餘額，其餘一律填 0——
    後台名冊上每個人都是 0 點，看起來像沒人有點數，「快用完名單」那一頁也跟著失去意義。
    真相是資料庫裡那些帳號確實有 5 點、453 點。
    改成一次向資料庫要全部帳號的可用餘額；資料庫沒接上或查失敗時，才退回舊的
    scoped 單戶行為（那是唯一還算得出真數字的情況），其餘填 0——寧可顯示 0 也不編。"""
    points = {}
    account_ids = [a.get("accountId") for a in accounts if a.get("accountId")]
    try:
        backend = data_backend()
        if backend.enabled() and account_ids:
            balances = backend.load_account_credit_balances(account_ids)
            if balances:
                return {aid: round(float(balances.get(aid, 0) or 0), 0) for aid in account_ids}
    except Exception as e:
        log_fallback_exception("load per-account credit balances", e)
    try:
        store = load_credits_store()
        total = credit_wallet_summary(store).get("total") or 0
        store_account = store.get("accountId")
        single = len(accounts) == 1
        for acct in accounts:
            aid = acct.get("accountId") or ""
            if single or (store_account and aid == store_account):
                points[aid] = round(float(total), 0)
            else:
                points[aid] = 0
    except Exception as e:
        log_fallback_exception("load per-account points", e)
    return points


def _account_plan_map(accounts):
    """每一戶目前的方案（讀真正的訂閱帳，不從購買事件推算）。查不到回空 dict。"""
    account_ids = [a.get("accountId") for a in accounts if a.get("accountId")]
    if not account_ids:
        return {}
    try:
        backend = data_backend()
        if backend.enabled():
            return backend.load_account_plans(account_ids) or {}
    except Exception as e:
        log_fallback_exception("load per-account plans", e)
    return {}


def _account_enterprise_map(accounts):
    """每一戶「是不是某家企業的席次、是哪一家」。查不到（含企業表還沒建）回空 dict——
    名冊照舊顯示，不因為這個附加資訊查不到就整頁壞掉。"""
    account_ids = [a.get("accountId") for a in accounts if a.get("accountId")]
    if not account_ids:
        return {}
    try:
        backend = data_backend()
        if backend.enabled():
            return backend.load_account_enterprise_seats(account_ids) or {}
    except Exception as e:
        log_fallback_exception("load per-account enterprise seats", e)
    return {}


def _account_usage_minutes_map(accounts):
    """每一戶的聊聊分鐘（總計＋本月）。查不到就回空 dict，前端顯示「—」而不是編一個 0。

    來源是 credit_ledger 的實際扣點紀錄（1 點 = 1 分鐘），不是由使用事件推算的近 N 天分鐘——
    「誰是大戶」問的是累積用量，近 30 天答不了。"""
    account_ids = [a.get("accountId") for a in accounts if a.get("accountId")]
    if not account_ids:
        return {}
    try:
        backend = data_backend()
        if backend.enabled():
            return backend.load_account_usage_minutes(account_ids) or {}
    except Exception as e:
        log_fallback_exception("load per-account usage minutes", e)
    return {}


def _enrich_accounts_with_activity(accounts, days=30):
    """幫每個帳號補真資料：plan / usage（分鐘·最後活躍·事件數）/ status / points（持有點數）。
    單帳號 scoped（試營運鎖一戶）時把未歸戶事件併給唯一帳號、誠實不亂攤。"""
    index, unattributed = _account_activity_index(days=days)
    points_map = _account_points_map(accounts)
    minutes_map = _account_usage_minutes_map(accounts)
    plan_map = _account_plan_map(accounts)
    enterprise_map = _account_enterprise_map(accounts)
    single = len(accounts) == 1
    for acct in accounts:
        aid = acct.get("accountId") or ""
        agg = dict(index.get(aid) or {"voiceMinutes": 0.0, "avatarMinutes": 0.0,
                                      "eventCount": 0, "lastActiveAt": None, "plan": None, "planAt": None})
        if single:
            agg["voiceMinutes"] += unattributed["voiceMinutes"]
            agg["avatarMinutes"] += unattributed["avatarMinutes"]
            agg["eventCount"] += unattributed["eventCount"]
            if unattributed["lastActiveAt"] and (not agg["lastActiveAt"] or unattributed["lastActiveAt"] > agg["lastActiveAt"]):
                agg["lastActiveAt"] = unattributed["lastActiveAt"]
            if unattributed["plan"] and not agg["plan"]:
                agg["plan"] = unattributed["plan"]
        voice = round(agg["voiceMinutes"], 1)
        avatar = round(agg["avatarMinutes"], 1)
        # 方案以訂閱帳為準；訂閱帳查不到才退回用購買事件推算（舊行為）——
        # 後台改方案不產生購買事件，只靠事件推算會顯示「點數發了、身分沒變」。
        acct["plan"] = plan_map.get(aid) or _normalize_account_plan(agg["plan"])
        # windowMinutes ＝ 近 N 天（由使用事件推算，看短期活躍）；
        # lifetimeMinutes／monthMinutes ＝ 真正的聊聊分鐘帳（credit_ledger 每分鐘扣 1 點一筆），
        # 用來看「誰是大戶」——那個問題要的是累積量，不是最近 30 天。
        spend = minutes_map.get(aid) or {}
        acct["usage"] = {
            "totalMinutes": round(voice + avatar, 1),
            "windowMinutes": round(voice + avatar, 1),
            "voiceMinutes": voice,
            "avatarMinutes": avatar,
            "lifetimeMinutes": spend.get("totalMinutes"),
            "monthMinutes": spend.get("monthMinutes"),
            "minutesTruncated": bool(spend.get("truncated")),
            "eventCount": int(agg["eventCount"]),
            "lastActiveAt": agg["lastActiveAt"],
        }
        acct["status"] = _derive_account_status(agg["lastActiveAt"], agg["eventCount"])
        acct["points"] = int(points_map.get(acct.get("accountId") or "", 0) or 0)
        # 方案是自己買的還是企業給的——名冊光看 free/plus/pro 分不出來（2026-07-30 Edward）。
        # 沒有企業席次就是 None，前端不顯示任何企業字樣。
        acct["enterprise"] = enterprise_map.get(aid) or None
    return accounts


def _retention_int_param(data, key, env_key, default, lo, hi):
    """0 是合法值（例如 warningLeadDays=0＝不留警示窗），不能用 or 吃掉。"""
    raw = data.get(key)
    if raw is None:
        raw = os.environ.get(env_key)
    try:
        value = int(raw) if raw is not None and str(raw).strip() != "" else default
    except (TypeError, ValueError):
        value = default
    return max(lo, min(hi, value))


def admin_retention_run(data=None):
    """免費帳號 60 天未上線自動清理（2026-07-22 Edward 拍板）。

    真正的政策與五道排除都在資料庫函式 munea_run_free_account_retention
    （supabase/sql/024）；這裡只管參數護欄、預設乾跑、跑完告警。
    定時鬧鐘（Cloud Scheduler）每天帶管理鑰匙打這裡一次。
    """
    data = data or {}
    adapter = supabase_adapter.make_adapter()
    if not adapter.enabled():
        return {"ok": False, "error": "supabase_not_configured",
                "backend": data_backend_status()}

    # 預設乾跑：dryRun 沒有「明講 false」一律只出報告不動資料。
    dry_run = data.get("dryRun")
    if dry_run is None:
        dry_run = str(os.environ.get("MUNEA_RETENTION_DRY_RUN") or "1").strip().lower() not in {"0", "false", "no", "off"}
    else:
        dry_run = bool(dry_run)

    inactive_days = _retention_int_param(data, "inactiveDays", "MUNEA_RETENTION_INACTIVE_DAYS", 60, 30, 365)
    warning_lead = _retention_int_param(data, "warningLeadDays", "MUNEA_RETENTION_WARNING_LEAD_DAYS", 7, 0, 30)
    max_deletions = _retention_int_param(data, "maxDeletions", "MUNEA_RETENTION_MAX_DELETIONS", 20, 0, 200)

    try:
        report = adapter.run_free_account_retention(
            inactive_days=inactive_days,
            warning_lead_days=warning_lead,
            max_deletions=max_deletions,
            dry_run=dry_run,
        )
    except Exception as exc:
        logging.exception("retention run failed")
        return {"ok": False, "error": "retention_run_failed",
                "detail": type(exc).__name__, "dryRun": dry_run}

    if not dry_run:
        deleted = int(report.get("deletedCount") or 0)
        warned = int(report.get("warnedCount") or 0)
        if deleted or report.get("cleanupRequired"):
            notify.alert(
                "privacy", "retention-purge",
                f"Inactive free-account purge: deleted={deleted} warned={warned}"
                + (" (auth cleanup required)" if report.get("cleanupRequired") else ""),
            )

    return {"ok": True, **report}


def admin_accounts_summary(data=None):
    data = data or {}
    limit = max(1, min(200, int(data.get("limit") or 50)))
    query = str(data.get("query") or "").strip()
    account_id = data.get("accountId") or data.get("account_id")
    family_group_id = data.get("familyGroupId") or data.get("family_group_id")
    person_id = data.get("personId") or data.get("person_id")
    # 測試帳號預設隱藏（2026-07-21 補）。單一 accountId 查找（例如既有會員維運操作
    # _resolve_admin_target_identity）視同「已知道要哪個帳號」，一律不隱藏——不然標記過測試帳號
    # 之後，發點數／改方案／延長天數這幾支既有管理操作會找不到那個帳號。
    include_test = truthy(data.get("includeTest") if data.get("includeTest") is not None else data.get("include_test")) or bool(account_id)
    # 隱藏測試帳號會讓回傳筆數少於 limit，多拉一點緩衝避免「隱藏後不夠 limit」；
    # 早期規模小，這個緩衝量已足夠、成本可控。
    fetch_limit = limit if include_test else min(200, limit + 50)
    accounts = load_admin_accounts(query=query, limit=fetch_limit)
    if account_id:
        accounts = [account for account in accounts if account.get("accountId") == account_id]
    if family_group_id:
        accounts = [account for account in accounts if (account.get("familyGroup") or {}).get("id") == family_group_id]
    if person_id:
        accounts = [account for account in accounts if (account.get("primaryPerson") or {}).get("id") == person_id]
    if query:
        q = query.lower()
        accounts = [
            account for account in accounts
            if q in (account.get("accountId") or "").lower()
            or q in (account.get("accountName") or "").lower()
            or q in ((account.get("familyGroup") or {}).get("name") or "").lower()
            or q in ((account.get("primaryPerson") or {}).get("displayName") or "").lower()
        ]
    hidden_test_account_count = 0
    if not include_test:
        visible = [account for account in accounts if not account.get("isTestAccount")]
        hidden_test_account_count = len(accounts) - len(visible)
        accounts = visible
    accounts = _enrich_accounts_with_activity(accounts[:limit], days=int(data.get("days") or 30))
    return {
        "ok": True,
        "count": len(accounts),
        "filters": {
            "query": query,
            "accountId": account_id,
            "familyGroupId": family_group_id,
            "personId": person_id,
            "limit": limit,
            "includeTest": include_test,
        },
        "accounts": accounts,
        "hiddenTestAccountCount": hidden_test_account_count,
        "privacy": {
            "surface": "admin_account_lookup",
            "rawTranscriptRecords": 0,
            # 2026-07-29：名冊多帶了 owner（登入信箱／登入方式／註冊與最後登入時間），
            # 這是個人資料，老實標出來——後台走管理鑰匙、只給維運端看，不進任何對外回應。
            "includesOwnerContact": True,
        },
        "backend": data_backend_status(),
    }


def admin_credits_summary(data=None):
    """點數組成與最近異動：讀的是目前 request context 這一個帳號（本機示範帳號／單一登入身分），
    不是跨帳號聚合查詢——跟其他用 load_admin_* 全表查詢的後台頁不同，用 scope 欄位老實標出來，
    前端未來要顯示提醒可以認這個欄位（2026-07-24 稽核補；本次不動 web/admin.js）。"""
    data = data or {}
    limit = max(1, min(100, int(data.get("limit") or 25)))
    billing = load_billing_store()
    credits = load_credits_store()
    return {
        "ok": True,
        "scope": "single_demo_account",
        "accountId": billing.get("accountId") or credits.get("accountId"),
        "activePlan": billing.get("activePlan"),
        "subscription": billing.get("subscription"),
        "entitlements": billing.get("entitlements"),
        "usageLedger": billing.get("usageLedger"),
        "walletSummary": credit_wallet_summary(credits),
        "wallets": credits.get("wallets", []),
        "recentTransactions": credits.get("transactions", [])[:limit],
        "recentLedger": credits.get("ledger", [])[:limit],
        "serverVerificationRequired": bool(billing.get("serverVerificationRequired", True)),
        "backend": data_backend_status(),
    }


# 訂閱 MRR 換算用的方案月費：跟 web/src/app.js 的 SUB_PRICE、supabase/sql/019_pricing_plus100_pro200.sql
# 說明欄位（Plus NT$599／月、Pro NT$1,199／月）同一組數字——只有這一個地方該存這組數字，
# 價格異動要三處一起改，不在這裡另外發明新價格。
ADMIN_SUBSCRIPTION_MONTHLY_PRICE_NTD = {"plus": 599, "pro": 1199}


def is_unpaid_grant_ledger_row(row):
    """這筆方案不是本人付的錢：企業席次（公司付，算在企業請款）或後台手動送的。
    2026-12-22：以前全部照個人牌價算進每月收入，會把沒收到的錢講成收入。"""
    provider = str((row or {}).get("provider") or "").strip().lower()
    return provider == "enterprise" or provider == "manual-admin-grant"


def _latest_admin_ledger_row_per_account(rows):
    """依 accountId 只留『目前最新一筆』（updatedAt 沒有就退 createdAt），跟
    get_latest_subscription_ledger 的『最新一筆』定義一致——避免歷史上任何一筆 active
    就被誤算成『現在還在付費』（subscription_ledger 是逐筆異動的帳本，不是目前狀態表）。"""
    latest = {}
    stamps = {}
    for row in rows or []:
        acc = row.get("accountId")
        if not acc:
            continue
        stamp = str(row.get("updatedAt") or row.get("createdAt") or "")
        if acc not in stamps or stamp >= stamps[acc]:
            stamps[acc] = stamp
            latest[acc] = row
    return list(latest.values())


def admin_subscription_metrics(data=None):
    """訂閱營運聚合：從 product_events 算能算的真數字（新增訂閱/點數/註冊/轉換率）；
    MRR＝目前有效訂閱（subscription_ledger 每帳號最新一筆）× 方案月費，跟『成長與黏著』頁
    的付費判定共用同一張表；流失率需要 subscription_cancelled／downgraded 事件，尚未具備，
    誠實回 None（2026-07-24 稽核補：MRR 之前一律回 None，底層資料其實已經存在）。"""
    data = data or {}
    days = max(1, min(90, int(data.get("days") or 30)))
    now = datetime.now(timezone.utc)
    since = now - timedelta(days=days - 1)
    since_day = datetime(since.year, since.month, since.day, tzinfo=timezone.utc)
    all_events = load_all_accounts_product_events(
        limit=20000, since_iso=since_day.strftime("%Y-%m-%dT%H:%M:%SZ"), fallback_on_error=True)
    events = [event for event in all_events if not is_analytics_excluded_event(event)]
    new_subs = 0
    subs_by_plan = {}
    points_purchases = 0
    points_total = 0.0
    registrations = 0
    for event in events:
        name = event.get("eventName")
        props = event.get("properties") or {}
        if name == "subscription_purchased":
            new_subs += 1
            plan = str(props.get("plan") or props.get("productId") or "unknown")
            subs_by_plan[plan] = subs_by_plan.get(plan, 0) + 1
        elif name == "points_purchased":
            points_purchases += 1
            points_total += safe_number(props.get("points"))
        elif name == "onboarding_completed":
            registrations += 1
    conversion = round(new_subs / registrations, 4) if registrations else None

    excluded_ids = analytics_excluded_id_set()
    ledger_rows = load_admin_growth_subscription_rows(limit=20000)
    ledger_rows = [row for row in ledger_rows if not is_admin_row_excluded(row, excluded_ids)]
    latest_ledger_rows = _latest_admin_ledger_row_per_account(ledger_rows)
    active_subscribers_by_plan = {}
    unpaid_grants = {"enterprise": 0, "admin": 0}
    for row in latest_ledger_rows:
        status = str(row.get("status") or "").strip().lower()
        plan = str(row.get("activePlan") or "").strip().lower()
        if status == "active" and plan in ADMIN_SUBSCRIPTION_MONTHLY_PRICE_NTD:
            if is_unpaid_grant_ledger_row(row):
                unpaid_grants["enterprise" if str(row.get("provider")).strip().lower() == "enterprise" else "admin"] += 1
                continue
            active_subscribers_by_plan[plan] = active_subscribers_by_plan.get(plan, 0) + 1
    mrr = sum(
        count * ADMIN_SUBSCRIPTION_MONTHLY_PRICE_NTD[plan]
        for plan, count in active_subscribers_by_plan.items()
    )

    return {
        "ok": True,
        "windowDays": days,
        "since": since_day.strftime("%Y-%m-%dT%H:%M:%SZ"),
        "newSubscriptions": new_subs,
        "newSubscriptionsByPlan": dict(sorted(subs_by_plan.items())),
        "pointsPurchases": points_purchases,
        "pointsTotal": round(points_total),
        "registrations": registrations,
        "freeToPaidConversion": conversion,
        "mrr": mrr,
        "activeSubscribersByPlan": dict(sorted(active_subscribers_by_plan.items())),
        "unpaidGrants": unpaid_grants,
        "churnRate": None,
        "pending": {
            "churnRate": "需要 subscription_cancelled / subscription_downgraded 事件（目前只記進、不記出）",
        },
        "backend": data_backend_status(),
    }


def admin_conversation_summaries(data=None):
    data = data or {}
    limit = max(1, min(200, int(data.get("limit") or 50)))
    include_deleted = bool(data.get("includeDeleted") or data.get("include_deleted"))
    person_id = data.get("personId") or data.get("person_id")
    summaries = load_conversation_summaries(
        person_id=person_id,
        limit=limit,
        include_deleted=include_deleted,
    )
    tag_counts = {}
    safety_relevant = 0
    deleted = 0
    for summary in summaries:
        if summary.get("safetyRelevant"):
            safety_relevant += 1
        if summary.get("deletedAt"):
            deleted += 1
        for tag in summary.get("memoryTags") or []:
            tag_counts[tag] = tag_counts.get(tag, 0) + 1
    top_tags = [
        {"tag": tag, "count": count}
        for tag, count in sorted(tag_counts.items(), key=lambda item: (-item[1], item[0]))[:12]
    ]
    recent = [
        {
            "id": summary.get("id"),
            "personId": summary.get("personId"),
            "createdAt": summary.get("createdAt"),
            "deletedAt": summary.get("deletedAt"),
            "memoryTags": summary.get("memoryTags") or [],
            "safetyRelevant": summary.get("safetyRelevant") is True,
            "summary": summary.get("summary") or "",
            "privacy": summary.get("privacy") or {"storesRawTranscriptByDefault": False},
        }
        for summary in summaries[:limit]
    ]
    return {
        "ok": True,
        "count": len(summaries),
        "filters": {
            "personId": person_id,
            "limit": limit,
            "includeDeleted": include_deleted,
        },
        "totals": {
            "safetyRelevant": safety_relevant,
            "deleted": deleted,
            "rawTranscriptRecords": 0,
        },
        "topTags": top_tags,
        "recent": recent,
        "privacy": {
            "storesRawTranscriptByDefault": False,
            "surface": "admin_summary_only",
        },
        "backend": data_backend_status(),
    }


# 後台「待處理」的處理好了記號（2026-12-22）：不另開資料表，寫進 audit_events——
# 什麼時候按的要留紀錄；同一件事以最後一次按的為準，按錯可以復原。後台現在共用一把通行碼，分不出是哪個人按的。
ADMIN_INBOX_KINDS = ("safety", "feedback", "privacy")
ADMIN_INBOX_EVENTS = ("admin_inbox_handled", "admin_inbox_reopened")


def load_admin_inbox_marks():
    """{(kind, itemId): handledAt}。讀不到就當作都還沒處理——寧可多看一次，不能把警訊藏起來。"""
    try:
        backend = data_backend()
        if backend.enabled():
            events = backend.load_audit_events_by_type(ADMIN_INBOX_EVENTS, limit=5000) or []
        else:
            store = read_json_file(AUDIT_EVENTS_STORE_PATH, default_audit_events_store())
            events = [e for e in (store.get("events") or []) if e.get("eventType") in ADMIN_INBOX_EVENTS]
    except Exception as e:
        log_fallback_exception("load admin inbox marks", e)
        return {}
    marks = {}
    for event in sorted(events, key=lambda e: e.get("createdAt") or ""):
        details = event.get("details") or {}
        key = (details.get("kind"), str(details.get("itemId") or ""))
        if event.get("eventType") == "admin_inbox_handled":
            marks[key] = event.get("createdAt")
        else:
            marks.pop(key, None)
    return marks


def admin_inbox_mark_response(data, headers=None):
    data = data or {}
    kind = str(data.get("kind") or "").strip()
    item_id = str(data.get("itemId") or "").strip()[:120]
    if kind not in ADMIN_INBOX_KINDS or not item_id:
        return {"ok": False, "error": {"code": "invalid_inbox_item"}}
    handled = truthy(data.get("handled", True))
    event = normalize_audit_event({
        "eventType": ADMIN_INBOX_EVENTS[0] if handled else ADMIN_INBOX_EVENTS[1],
        "targetTable": "admin_inbox",
        "details": {**privileged_actor_context(headers or {}), "kind": kind, "itemId": item_id},
    })
    # 用寫不進就丟錯的那個入口：不能退回本機暫存檔假裝成功，換一台機器記號就不見了
    try:
        saved = append_org_audit_event_strict(event)
    except Exception as e:
        log_fallback_exception("save admin inbox mark", e)
        return {"ok": False, "error": {"code": "inbox_mark_not_saved"}}
    return {"ok": True, "kind": kind, "itemId": item_id, "handled": handled,
            "handledAt": (saved or event).get("createdAt") if handled else None}


def load_admin_privacy_requests():
    """跨全部帳號的隱私申請（以前只讀得到示範帳號那一戶，真實用戶送的申請在後台看不到）。測試帳號濾掉。"""
    backend = data_backend()
    if not backend.enabled():
        return load_privacy_requests_store()
    try:
        rows = backend.load_admin_privacy_requests(limit=2000) or []
    except Exception as e:
        log_fallback_exception("load admin privacy requests from Supabase", e)
        return load_privacy_requests_store()
    excluded_ids = analytics_excluded_id_set()
    rows = [row for row in rows if not is_admin_row_excluded(row, excluded_ids)]
    record_admin_data_source("privacy_requests", "supabase", record_count=len(rows),
                             data_as_of=latest_record_timestamp(rows))
    return normalize_privacy_requests_store({"requests": rows})


def admin_privacy_requests_summary(data=None):
    data = data or {}
    limit = max(1, min(200, int(data.get("limit") or 50)))
    request_type = data.get("type") or data.get("requestType") or data.get("request_type")
    status_filter = data.get("status")
    account_id = data.get("accountId") or data.get("account_id")
    store = load_admin_privacy_requests()
    marks = load_admin_inbox_marks()
    requests = store.get("requests") or []
    if request_type:
        requests = [req for req in requests if req.get("type") == request_type]
    if status_filter:
        requests = [req for req in requests if req.get("status") == status_filter]
    if account_id:
        requests = [req for req in requests if req.get("accountId") == account_id]
    requests = sorted(requests, key=lambda req: req.get("requestedAt") or "", reverse=True)
    # 還沒處理的排前面再截斷，舊申請不會被新的擠掉
    requests.sort(key=lambda req: bool(marks.get(("privacy", str(req.get("id") or "")))) or req.get("status") in ("completed", "cancelled"))
    type_counts = {}
    status_counts = {}
    reauth_required = 0
    subscription_notice_required = 0
    for req in requests:
        req_type = req.get("type") or "unknown"
        req_status = req.get("status") or "unknown"
        type_counts[req_type] = type_counts.get(req_type, 0) + 1
        status_counts[req_status] = status_counts.get(req_status, 0) + 1
        if req.get("requiresReauth"):
            reauth_required += 1
        if req.get("subscriptionNoticeRequired"):
            subscription_notice_required += 1
    recent = [
        {
            "id": req.get("id"),
            "type": req.get("type"),
            "status": req.get("status"),
            "accountId": req.get("accountId"),
            "requestedAt": req.get("requestedAt"),
            "completedAt": req.get("completedAt"),
            "reason": req.get("reason") or "",
            "requiresReauth": req.get("requiresReauth") is True,
            "subscriptionNoticeRequired": req.get("subscriptionNoticeRequired") is True,
            "handledAt": marks.get(("privacy", str(req.get("id") or ""))),
        }
        for req in requests[:limit]
    ]
    return {
        "ok": True,
        "count": len(requests),
        "filters": {
            "accountId": account_id,
            "type": request_type,
            "status": status_filter,
            "limit": limit,
        },
        "totals": {
            "byType": dict(sorted(type_counts.items())),
            "byStatus": dict(sorted(status_counts.items())),
            "reauthRequired": reauth_required,
            "subscriptionNoticeRequired": subscription_notice_required,
        },
        "recent": recent,
        "retentionPolicy": store.get("retentionPolicy") or {},
        "privacy": {
            "surface": "admin_privacy_request_review",
            "rawTranscriptRecords": 0,
        },
        "backend": data_backend_status(),
    }


SAFETY_NOTIFY_WINDOW = (timedelta(minutes=SAFETY_ALERT_WINDOW_MINUTES), timedelta(minutes=10))


SAFETY_PHONE_SIDE_CODES = {"push_disabled_by_settings", "device_changed_owner"}


def _safety_delivery_state(deliveries, expired=False):
    """一位聯絡人的那則通知走到哪：opened 已打開｜sent Apple／Google 收下、送往他手機｜sending 還在送｜failed 沒送出去｜
    unreachable 他沒有收得到推播的手機（沒開通知、移除了 App、或自己關掉）。有好幾支手機時取最好的那個結果。"""
    states = {str(d.get("status") or "") for d in deliveries or []}
    if states & {"opened", "actioned"}:
        return "opened"
    if "accepted" in states:
        return "sent"
    if states & {"queued", "sending", "failed"}:
        return "failed" if expired else "sending"
    if any(d.get("status") == "suppressed" and d.get("error_code") not in SAFETY_PHONE_SIDE_CODES for d in deliveries or []):
        return "failed"
    return "unreachable"


def attach_safety_notifications(safety_events, since_iso):
    """每筆安全紀錄補上「通知聯絡人的結果」（2026-12-23 Edward：我們的義務是通知真的送到緊急聯絡人的手機）。
    同一個人、那件事前 30 分到後 10 分之間發的算同一次（派送有 30 分鐘去重、通話中會等幾十秒才決定）。
    讀不到就不補，回 False，後台要寫「讀不到」，不能寫成沒通知。"""
    if not data_backend().enabled():
        return False
    try:
        rows = data_backend().load_safety_notifications(since_iso)
    except Exception as e:
        log_fallback_exception("load safety notifications", e)
        return False
    by_elder, too_old = {}, datetime.now(timezone.utc) - timedelta(hours=SAFETY_ALERT_EXPIRES_HOURS)
    for row in rows or []:
        if (row.get("metadata") or {}).get("category") == "guardian":
            by_elder.setdefault(str(row.get("actor_person_id") or ""), []).append(row)
    for event in safety_events:
        at = parse_iso_datetime(event.get("eventTime")) if event.get("eventTime") else None
        if event.get("source") != "guardian" or not at:
            continue
        contacts = {}
        for row in by_elder.get(str(event.get("personId") or ""), []):
            sent_at = parse_iso_datetime(row.get("created_at"))
            if at - SAFETY_NOTIFY_WINDOW[0] <= sent_at <= at + SAFETY_NOTIFY_WINDOW[1]:
                contacts.setdefault(row.get("recipient_person_id"), _safety_delivery_state(row.get("notification_deliveries"), sent_at < too_old))
        event["notified"] = {state: list(contacts.values()).count(state) for state in sorted(set(contacts.values()))}
    return True


def admin_safety_events_summary(data=None):
    data = data or {}
    limit = max(1, min(200, int(data.get("limit") or 50)))
    days = max(1, min(365, int(data.get("days") or 30)))
    level_filter = data.get("level") or data.get("riskLevel") or data.get("risk_level")
    category_filter = data.get("category")
    now = datetime.now(timezone.utc)
    since = now - timedelta(days=days - 1)
    since_day = datetime(since.year, since.month, since.day, tzinfo=timezone.utc)
    # 跨全部帳號讀（2026-11-18 #717 第二張）：以前用 load_product_events＝只讀得到示範帳號那一戶（後台路徑不綁登入身分，
    # 帳號退回 demo），真實長輩的亮燈、受暴事件在這頁從來看不到。跟北極星看板同一個修法（見 load_all_accounts_product_events）。
    source = {}
    events = load_all_accounts_product_events(limit=20000, since_iso=since_day.strftime("%Y-%m-%dT%H:%M:%SZ"),
                                              fallback_on_error=True, event_name="guardian_risk_evaluated",
                                              source_out=source)
    # 2026-07-24 補：這頁原本沒接測試帳號排除。注意：不能借用 is_analytics_excluded_event，
    # 那支連 analyticsExcluded/developerMode 這類「不算進互動指標」的事件級旗標都會濾掉——
    # guardian_evaluate_response 對每一筆守護風險評估都固定寫 analyticsExcluded=True（避免
    # 系統自動觸發的評估污染「有意義互動天數」等成長指標），這是跟帳號是不是測試帳號無關的
    # 另一件事。這裡只用帳號／長輩層級的測試判準（is_admin_row_excluded），安全守護警示頁
    # 才不會把真實帳號的正常風險事件也一起濾掉（2026-07-24 smoke 紅燈實測抓到）。
    excluded_ids = analytics_excluded_id_set()
    events = [event for event in events if not is_admin_row_excluded(event, excluded_ids)]
    safety_events = []
    # 同一通只要有一筆提到受暴（或 AI 判過受暴），那通每一筆都照受暴處理——前半句「胸口好痛」那筆單看沒帶受暴標記，
    # 以前會照一般步驟叫營運聯絡家庭圈（#729 信任關卡）。跟家人週摘要、機構讀取同一套規則；沒有 callId 的舊紀錄照舊逐筆判。
    abuse_calls = care_week.guardian_abuse_call_ids(
        [e for e in events if e.get("eventName") == "guardian_risk_evaluated"])
    for event in events:
        if event.get("eventName") != "guardian_risk_evaluated":
            continue
        props = event.get("properties") or {}
        abuse = _guardian_mentions_abuse(props) or (bool(props.get("callId")) and str(props.get("callId")) in abuse_calls)
        categories = props.get("categories") or []
        if isinstance(categories, str):
            categories = [categories]
        risk_level = props.get("riskLevel") or props.get("risk_level") or "unknown"
        if level_filter and risk_level != level_filter:
            continue
        if category_filter and category_filter not in categories:
            continue
        safety_events.append({
            "id": event.get("id"),
            "source": "guardian",
            "riskLevel": risk_level,
            "categories": categories,
            "personId": event.get("personId"),
            "familyGroupId": event.get("familyGroupId"),
            "eventTime": event.get("eventTime") or event.get("createdAt"),
            "requiresHumanEscalation": risk_level in {"high", "crisis"},
            "analyticsExcluded": bool(props.get("analyticsExcluded")),
            # 受暴類要有人接（#717 第二張）：家人週摘要、機構畫面都不給，只有這頁與內部告警看得到
            "protectionMentioned": _guardian_mentions_abuse(props),
            "abuseConfirmed": bool(props.get("abuseConfirmed")),
            "who": props.get("who"),
            # 處理方式：受暴類不要聯絡家人或家庭圈的人（加害人可能就是家人）——後台照這欄顯示那一筆的步驟（#727 複審）
            "handling": "abuse" if abuse else "standard",
        })
    summaries = load_conversation_summaries(limit=500, include_deleted=False)
    for summary in summaries:
        if not summary.get("safetyRelevant"):
            continue
        if is_admin_row_excluded(summary, excluded_ids):
            continue
        tags = summary.get("memoryTags") or []
        if category_filter and category_filter not in tags:
            continue
        safety_events.append({
            "id": summary.get("id"),
            "source": "conversation_summary",
            "riskLevel": "review",
            "categories": tags,
            "personId": summary.get("personId"),
            "familyGroupId": summary.get("familyGroupId"),
            "eventTime": summary.get("createdAt"),
            "requiresHumanEscalation": False,
            "analyticsExcluded": False,
            # 摘要的標籤裡有受暴類（protection_event）也套受暴的處理步驟（#728 複審）
            "handling": "abuse" if _guardian_mentions_abuse({"categories": tags}) else "standard",
        })
    if level_filter:
        safety_events = [event for event in safety_events if event.get("riskLevel") == level_filter]
    safety_events = sorted(safety_events, key=lambda event: event.get("eventTime") or "", reverse=True)
    marks = load_admin_inbox_marks()
    for event in safety_events:
        event["handledAt"] = marks.get(("safety", str(event.get("id") or "")))
    notified_known = attach_safety_notifications(
        safety_events, (since_day - SAFETY_NOTIFY_WINDOW[0]).strftime("%Y-%m-%dT%H:%M:%SZ"))
    # 只送前 limit 筆：還沒處理、而且不是低風險的排前面再截斷，低風險紀錄一多也不會把沒處理的警訊擠出清單
    shown = sorted(safety_events, key=lambda event: bool(event.get("handledAt")) or (
        event.get("riskLevel") in ("low", "none") and event.get("handling") != "abuse"))[:limit]
    level_counts = {}
    category_counts = {}
    escalation_count = 0
    for event in safety_events:
        level = event.get("riskLevel") or "unknown"
        level_counts[level] = level_counts.get(level, 0) + 1
        if event.get("requiresHumanEscalation"):
            escalation_count += 1
        for category in event.get("categories") or []:
            category_counts[category] = category_counts.get(category, 0) + 1
    top_categories = [
        {"category": category, "count": count}
        for category, count in sorted(category_counts.items(), key=lambda item: (-item[1], item[0]))[:12]
    ]
    return {
        "ok": True,
        "count": len(safety_events),
        "filters": {
            "days": days,
            "since": since_day.strftime("%Y-%m-%dT%H:%M:%SZ"),
            "level": level_filter,
            "category": category_filter,
            "limit": limit,
        },
        "totals": {
            "byRiskLevel": dict(sorted(level_counts.items())),
            "requiresHumanEscalation": escalation_count,
            "open": sum(1 for event in safety_events if not event.get("handledAt")),
            "summaryReviewRecords": sum(1 for event in safety_events if event.get("source") == "conversation_summary"),
            "rawTranscriptRecords": 0,
        },
        "topCategories": top_categories,
        "recent": shown,
        "notifiedKnown": notified_known,
        # 資料庫讀不到、改顯示這台主機上的備份檔時要標出來：備份可能少了真實長輩的警訊，「沒有警訊」不代表沒事（#727）
        "source": {"events": "database" if source.get("provider") == "supabase" else "local_backup",
                   "degraded": bool(source.get("degraded", True)), "reason": source.get("reason")},
        "privacy": {
            "surface": "admin_safety_event_review",
            "storesRawTranscriptByDefault": False,
        },
        "backend": data_backend_status(),
    }


def _dose_adherence_rate(taken, skipped, missed):
    """依從率＝做到 ÷（做到＋跳過＋漏服）；分母 0（還沒有結果）誠實回 None，不冒充 0。"""
    denom = taken + skipped + missed
    if denom <= 0:
        return None
    return round(taken / denom, 4)


def load_admin_medication_dose_events(days=30, limit=3000):
    """後台跨帳號用藥事件：Supabase service-role 全表查詢（不篩 account_id），失敗退回本地 JSON。"""
    days = max(1, min(180, int(days or 30)))
    limit = max(1, min(5000, int(limit or 3000)))
    now = datetime.now(timezone.utc)
    since = now - timedelta(days=days - 1)
    since_date = since.strftime("%Y-%m-%d")
    backend = data_backend()
    fallback_reason = "primary_disabled" if not backend.enabled() else "primary_unavailable"
    try:
        remote_items = backend.load_admin_medication_doses(since_date=since_date, limit=limit)
        if remote_items is not None:
            normalized_remote = [normalize_medication_dose(item) for item in remote_items]
            record_admin_data_source(
                "medication_dose_events",
                "supabase",
                record_count=len(normalized_remote),
                data_as_of=latest_record_timestamp(normalized_remote),
            )
            return normalized_remote, since_date
    except Exception as e:
        if backend.enabled() and not is_missing_table_error(e):
            raise e
        log_fallback_exception("load admin medication doses from Supabase", e)
    items = read_json_file(MEDICATION_DOSES_PATH, [])
    if not isinstance(items, list):
        items = []
    items = [normalize_medication_dose(item) for item in items]
    items = [item for item in items if (item.get("scheduledDate") or "") >= since_date]
    items = items[:limit]
    record_admin_data_source(
        "medication_dose_events",
        "json",
        record_count=len(items),
        data_as_of=latest_record_timestamp(items),
        authority="fallback",
        degraded=True,
        degradation_reason=fallback_reason,
    )
    return items, since_date


def admin_medication_adherence(data=None):
    """用藥與回診：依從率＋每日趨勢＋需要關心的人（連續漏服）。
    只講『有沒有照提醒做到』，不做診斷或醫療建議——真正的健康判讀交給家人與醫療團隊。"""
    data = data or {}
    days = max(1, min(180, int(data.get("days") or 30)))
    limit = max(1, min(200, int(data.get("limit") or 50)))
    items, since_date = load_admin_medication_dose_events(days=days, limit=3000)
    excluded_ids = analytics_excluded_id_set()  # 2026-07-24 補：這頁原本沒接測試帳號排除
    items = [item for item in items if not is_admin_row_excluded(item, excluded_ids)]

    totals = {"scheduled": 0, "taken": 0, "snoozed": 0, "skipped": 0, "missed": 0}
    daily = {}
    people = {}

    for item in items:
        status = item.get("status") or "scheduled"
        if status in totals:
            totals[status] += 1
        date = str(item.get("scheduledDate") or "")[:10]
        if date:
            bucket = daily.setdefault(date, {"date": date, "taken": 0, "missed": 0, "skipped": 0})
            if status in bucket:
                bucket[status] += 1
        person_id = item.get("personId") or ""
        account_id = item.get("accountId") or ""
        key = person_id or (("account:" + account_id) if account_id else "unknown")
        person = people.setdefault(key, {
            "personId": person_id or None,
            "accountId": account_id or None,
            "taken": 0, "missed": 0, "skipped": 0,
            "_days": {},
        })
        if status in ("taken", "missed", "skipped"):
            person[status] += 1
        if date:
            day = person["_days"].setdefault(date, {"taken": 0, "missed": 0, "skipped": 0})
            if status in day:
                day[status] += 1

    daily_list = [daily[d] for d in sorted(daily.keys())]

    person_ids = [p.get("personId") for p in people.values() if p.get("personId")]
    display_names = {}
    try:
        backend = data_backend()
        if backend.enabled() and person_ids:
            display_names = backend.load_persons_by_ids(person_ids) or {}
    except Exception as e:
        log_fallback_exception("load person display names for medication adherence", e)

    people_list = []
    for entry in people.values():
        day_map = entry.pop("_days")
        streak = 0
        for dt in sorted(day_map.keys(), reverse=True):
            day = day_map[dt]
            if day["taken"] > 0 or day["skipped"] > 0:
                break
            if day["missed"] > 0:
                streak += 1
                continue
            # 全是還沒到期的 scheduled/snoozed：不算、也不打斷連續漏服計算
        entry["missedStreak"] = streak
        entry["adherenceRate"] = _dose_adherence_rate(entry["taken"], entry["skipped"], entry["missed"])
        pid = entry.get("personId")
        if pid and display_names.get(pid):
            entry["displayName"] = display_names.get(pid)
        people_list.append(entry)

    def sort_key(p):
        rate = p.get("adherenceRate")
        return (-(p.get("missedStreak") or 0), rate if rate is not None else 2)

    people_list.sort(key=sort_key)
    people_list = people_list[:limit]

    return {
        "ok": True,
        "windowDays": days,
        "since": since_date,
        "totals": totals,
        "adherenceRate": _dose_adherence_rate(totals["taken"], totals["skipped"], totals["missed"]),
        "daily": daily_list,
        "people": people_list,
        "principle": "這裡只看『有沒有照提醒做到』，不做診斷或醫療建議；需要關心請家人直接跟長輩確認或聯繫醫療團隊。",
        "backend": data_backend_status(),
    }


# 心情趨勢：只用 wellbeing_signals（每輪對話後真寫的心情觀察）。
# perception_snapshots 是情境感知快照、不是心情資料，這裡不用；系統也沒有記錄「孤獨」這種心情。
MOOD_POSITIVE = ("happy", "pleasant")
MOOD_STEADY = ("steady",)
MOOD_LOW = ("low", "tired", "irritated")


def _mood_bucket(mood):
    """英文心情詞歸桶：正向／平穩／低落／其他（mixed、unknown、或任何對不上的怪值都算其他）。"""
    m = str(mood or "").strip().lower()
    if m in MOOD_POSITIVE:
        return "positive"
    if m in MOOD_STEADY:
        return "steady"
    if m in MOOD_LOW:
        return "low"
    return "other"


def _low_mood_streak(day_map):
    """連續低落天數：從『有心情訊號的最近一天』回推，要求日曆日真的相鄰（中間斷一天就不算連續），
    且該天至少有 1 筆低落類心情，才算連續中的一天。day_map: {"YYYY-MM-DD": {"low": 次數}}。"""
    if not day_map:
        return 0
    streak = 0
    anchor = None
    for dt in sorted(day_map.keys(), reverse=True):
        try:
            d = datetime.strptime(dt, "%Y-%m-%d").date()
        except ValueError:
            break
        if anchor is not None and (anchor - d).days != 1:
            break
        if day_map[dt]["low"] <= 0:
            break
        streak += 1
        anchor = d
    return streak


def load_admin_wellbeing_signal_rows(days=30, limit=5000):
    """後台跨帳號心情訊號：Supabase service-role 全表查詢近 N 天（不篩 account_id），失敗退回本地 JSON。"""
    days = max(1, min(180, int(days or 30)))
    limit = max(1, min(10000, int(limit or 5000)))
    now = datetime.now(timezone.utc)
    since_day = datetime(now.year, now.month, now.day, tzinfo=timezone.utc) - timedelta(days=days - 1)
    since_iso = since_day.strftime("%Y-%m-%dT%H:%M:%SZ")
    since_date = since_day.strftime("%Y-%m-%d")
    backend = data_backend()
    fallback_reason = "primary_disabled" if not backend.enabled() else "primary_unavailable"
    try:
        remote_items = backend.load_admin_wellbeing_signals(since_iso=since_iso, limit=limit)
        if remote_items is not None:
            record_admin_data_source(
                "wellbeing_signals",
                "supabase",
                record_count=len(remote_items),
                data_as_of=latest_record_timestamp(remote_items),
            )
            return remote_items, since_date
    except Exception as e:
        if backend.enabled() and not is_missing_table_error(e):
            raise e
        log_fallback_exception("load admin wellbeing signals from Supabase", e)
    items = read_json_file(WELLBEING_PATH, [])
    if not isinstance(items, list):
        items = []
    items = [item for item in items if (item.get("date") or "") >= since_date]
    items = items[:limit]
    # JSON 備援路徑存的是原始 signal dict（mood 常是中文原字）：跟 Supabase 路徑共用同一張換算表，
    # 讓兩條讀取路徑對 _mood_bucket 而言看起來一樣，不會因為退到本地檔案就整批變回 other。
    for item in items:
        item["mood"] = supabase_adapter.recover_admin_wellbeing_mood(item)
    record_admin_data_source(
        "wellbeing_signals",
        "json",
        record_count=len(items),
        data_as_of=latest_record_timestamp(items),
        authority="fallback",
        degraded=True,
        degradation_reason=fallback_reason,
    )
    return items, since_date


def admin_mood_trend(data=None):
    """心情趨勢：跨帳號心情訊號趨勢＋需要關心名單。
    這是陪伴聊天時的心情紀錄，由 AI 依對話內容推測，不是醫療診斷、也不是健康建議——
    只聚合次數與分數，絕不把聊天內容或任何原始對話文字帶進這支回應；異常請由真人關心確認。"""
    data = data or {}
    days = max(1, min(180, int(data.get("days") or 30)))
    limit = max(1, min(200, int(data.get("limit") or 50)))
    items, since_date = load_admin_wellbeing_signal_rows(days=days, limit=5000)
    excluded_ids = analytics_excluded_id_set()  # 2026-07-24 補：這頁原本沒接測試帳號排除
    items = [item for item in items if not is_admin_row_excluded(item, excluded_ids)]

    totals = {"signals": 0, "positive": 0, "steady": 0, "low": 0, "other": 0}
    level_sum, level_count = 0.0, 0
    daily = {}
    people = {}
    seven_days_ago = (datetime.now(timezone.utc) - timedelta(days=6)).strftime("%Y-%m-%d")

    for item in items:
        bucket = _mood_bucket(item.get("mood"))
        totals["signals"] += 1
        totals[bucket] += 1
        level = item.get("level")
        is_number = isinstance(level, (int, float)) and not isinstance(level, bool)
        if is_number:
            level_sum += level
            level_count += 1
        date = str(item.get("date") or "")[:10]
        if date:
            bucket_day = daily.setdefault(date, {"date": date, "positive": 0, "low": 0, "_levelSum": 0.0, "_levelCount": 0})
            if bucket == "positive":
                bucket_day["positive"] += 1
            elif bucket == "low":
                bucket_day["low"] += 1
            if is_number:
                bucket_day["_levelSum"] += level
                bucket_day["_levelCount"] += 1
        person_id = item.get("personId") or ""
        account_id = item.get("accountId") or ""
        key = person_id or (("account:" + account_id) if account_id else "unknown")
        person = people.setdefault(key, {"personId": person_id or None, "accountId": account_id or None, "lastSignalAt": None, "_days": {}})
        observed_at = item.get("observedAt") or item.get("createdAt")
        if observed_at and (person["lastSignalAt"] is None or str(observed_at) > str(person["lastSignalAt"])):
            person["lastSignalAt"] = observed_at
        if date:
            day = person["_days"].setdefault(date, {"low": 0})
            if bucket == "low":
                day["low"] += 1

    daily_list = []
    for d in sorted(daily.keys()):
        b = daily[d]
        avg_level = round(b["_levelSum"] / b["_levelCount"], 1) if b["_levelCount"] else None
        daily_list.append({"date": d, "positive": b["positive"], "low": b["low"], "avgLevel": avg_level})

    average_level = round(level_sum / level_count, 2) if level_count else None
    denom = totals["positive"] + totals["steady"] + totals["low"]
    positive_rate = round(totals["positive"] / denom, 4) if denom else None
    low_rate = round(totals["low"] / denom, 4) if denom else None

    person_ids = [p.get("personId") for p in people.values() if p.get("personId")]
    display_names = {}
    try:
        backend = data_backend()
        if backend.enabled() and person_ids:
            display_names = backend.load_persons_by_ids(person_ids) or {}
    except Exception as e:
        log_fallback_exception("load person display names for mood trend", e)

    watchlist = []
    for entry in people.values():
        day_map = entry.pop("_days")
        low_count_7d = sum(day["low"] for dt, day in day_map.items() if dt >= seven_days_ago)
        low_streak = _low_mood_streak(day_map)
        if low_count_7d < 3 and low_streak < 3:
            continue
        pid = entry.get("personId")
        watch_entry = {
            "personId": pid,
            "accountId": entry.get("accountId"),
            "lowCount": low_count_7d,
            "lowStreak": low_streak,
            "lastSignalAt": entry.get("lastSignalAt"),
        }
        if pid and display_names.get(pid):
            watch_entry["displayName"] = display_names.get(pid)
        watchlist.append(watch_entry)

    watchlist.sort(key=lambda p: (-(p.get("lowStreak") or 0), -(p.get("lowCount") or 0)))
    watchlist = watchlist[:limit]

    principle_text = (
        "這是陪伴聊天時的心情紀錄，由 AI 依對話內容推測，不是醫療診斷、也不是健康建議；異常請由真人關心確認。"
        "「需要關心」＝近 7 天內出現 3 次以上低落類心情，或連續 3 天都有低落類心情。"
    )

    return {
        "ok": True,
        "windowDays": days,
        "since": since_date,
        "totals": totals,
        "averageLevel": average_level,
        "positiveRate": positive_rate,
        "lowRate": low_rate,
        "daily": daily_list,
        "watchlist": watchlist,
        "principle": principle_text,
        "backend": data_backend_status(),
    }


def load_admin_family_membership_rows(limit=5000):
    """後台跨帳號家庭圈成員名單：Supabase service-role 全表查詢，失敗退回本機示範家庭圈
    （本地 JSON 模式沒有多帳號概念，就只有機器上這一戶）。"""
    backend = data_backend()
    fallback_reason = "primary_disabled" if not backend.enabled() else "primary_unavailable"
    try:
        remote_rows = backend.load_admin_family_memberships(limit=limit)
        if remote_rows is not None:
            record_admin_data_source(
                "family_memberships",
                "supabase",
                record_count=len(remote_rows),
                data_as_of=latest_record_timestamp(remote_rows),
            )
            return remote_rows
    except Exception as e:
        if backend.enabled() and not is_missing_table_error(e):
            raise e
        log_fallback_exception("load admin family memberships from Supabase", e)
    store = load_app_profile_store()
    family_group = store.get("familyGroup") or {}
    account = store.get("account") or {}
    members = family_group.get("members") or []
    rows = [{
        "id": m.get("id"),
        "accountId": account.get("id") or "local-demo-account",
        "familyGroupId": family_group.get("id") or "local-demo-family",
        "personId": m.get("id"),
        "role": m.get("role") or "family_contact",
        "createdAt": m.get("createdAt"),
        "updatedAt": m.get("updatedAt"),
    } for m in members][:limit]
    record_admin_data_source(
        "family_memberships",
        "json",
        record_count=len(rows),
        data_as_of=latest_record_timestamp(rows),
        authority="fallback",
        degraded=True,
        degradation_reason=fallback_reason,
    )
    return rows


def _family_health_since(days):
    now = datetime.now(timezone.utc)
    since_day = datetime(now.year, now.month, now.day, tzinfo=timezone.utc) - timedelta(days=max(1, int(days or 30)) - 1)
    return since_day.strftime("%Y-%m-%dT%H:%M:%SZ")


def load_admin_family_relay_rows(days=30, limit=5000):
    """後台跨帳號家人傳話：近 N 天，Supabase 全表查詢，失敗退回本地備份。"""
    days = max(1, min(180, int(days or 30)))
    limit = max(1, min(10000, int(limit or 5000)))
    since_iso = _family_health_since(days)
    backend = data_backend()
    fallback_reason = "primary_disabled" if not backend.enabled() else "primary_unavailable"
    try:
        remote_items = backend.load_admin_family_relay_messages(since_iso=since_iso, limit=limit)
        if remote_items is not None:
            record_admin_data_source(
                "family_relay_messages",
                "supabase",
                record_count=len(remote_items),
                data_as_of=latest_record_timestamp(remote_items),
            )
            return remote_items, since_iso
    except Exception as e:
        if backend.enabled() and not is_missing_table_error(e):
            raise e
        log_fallback_exception("load admin family relay messages from Supabase", e)
    items = read_json_file(FAMILY_RELAYS_PATH, [])
    if not isinstance(items, list):
        items = []
    items = [normalize_family_relay(item) for item in items]
    items = [item for item in items if (item.get("createdAt") or "") >= since_iso]
    items = items[:limit]
    record_admin_data_source(
        "family_relay_messages",
        "json",
        record_count=len(items),
        data_as_of=latest_record_timestamp(items),
        authority="fallback",
        degraded=True,
        degradation_reason=fallback_reason,
    )
    return items, since_iso


def load_admin_family_activity_rows(days=30, limit=3000):
    """後台跨帳號家庭活動＋參與者：近 N 天，Supabase 全表查詢，失敗退回本地備份。"""
    days = max(1, min(180, int(days or 30)))
    limit = max(1, min(5000, int(limit or 3000)))
    since_iso = _family_health_since(days)
    backend = data_backend()
    fallback_reason = "primary_disabled" if not backend.enabled() else "primary_unavailable"
    try:
        remote_activities = backend.load_admin_family_activities(since_iso=since_iso, limit=limit)
        if remote_activities is not None:
            remote_participants = backend.load_admin_family_activity_participants(since_iso=since_iso, limit=limit * 4) or []
            record_admin_data_source(
                "family_activities", "supabase",
                record_count=len(remote_activities), data_as_of=latest_record_timestamp(remote_activities),
            )
            record_admin_data_source(
                "family_activity_participants", "supabase",
                record_count=len(remote_participants), data_as_of=latest_record_timestamp(remote_participants),
            )
            return remote_activities, remote_participants, since_iso
    except Exception as e:
        if backend.enabled() and not is_missing_table_error(e):
            raise e
        log_fallback_exception("load admin family activities from Supabase", e)
    activities_raw = read_json_file(FAMILY_ACTIVITIES_PATH, [])
    if not isinstance(activities_raw, list):
        activities_raw = []
    activities = [normalize_family_activity(a) for a in activities_raw]
    activities = [a for a in activities if (a.get("updatedAt") or "") >= since_iso]
    participants = []
    for a in activities:
        for p in a.get("participants") or []:
            participants.append({**p, "activityId": a.get("id")})
    activities = activities[:limit]
    record_admin_data_source(
        "family_activities", "json",
        record_count=len(activities), data_as_of=latest_record_timestamp(activities),
        authority="fallback", degraded=True, degradation_reason=fallback_reason,
    )
    record_admin_data_source(
        "family_activity_participants", "json",
        record_count=len(participants), data_as_of=None,
        authority="fallback", degraded=True, degradation_reason=fallback_reason,
    )
    return activities, participants, since_iso


def load_admin_family_engagement_rows(days=30, limit=5000):
    """後台跨帳號『看家庭看板／看家人訊息』：近 N 天，Supabase 全表查詢，失敗退回本地備份。"""
    days = max(1, min(180, int(days or 30)))
    limit = max(1, min(10000, int(limit or 5000)))
    since_iso = _family_health_since(days)
    backend = data_backend()
    fallback_reason = "primary_disabled" if not backend.enabled() else "primary_unavailable"
    try:
        remote_events = backend.load_admin_family_engagement_events(FAMILY_ENGAGEMENT_EVENT_NAMES, since_iso=since_iso, limit=limit)
        if remote_events is not None:
            record_admin_data_source(
                "family_engagement_events", "supabase",
                record_count=len(remote_events), data_as_of=latest_record_timestamp(remote_events),
            )
            return remote_events, since_iso
    except Exception as e:
        if backend.enabled() and not is_missing_table_error(e):
            raise e
        log_fallback_exception("load admin family engagement events from Supabase", e)
    raw_store = read_json_file(PRODUCT_EVENTS_PATH, default_product_events_store())
    raw_events = raw_store.get("events", []) if isinstance(raw_store, dict) else []
    events = [normalize_product_event(e) for e in raw_events]
    events = [e for e in events if e.get("eventName") in FAMILY_ENGAGEMENT_EVENT_NAMES and (e.get("eventTime") or "") >= since_iso]
    events = events[:limit]
    record_admin_data_source(
        "family_engagement_events", "json",
        record_count=len(events), data_as_of=latest_record_timestamp(events),
        authority="fallback", degraded=True, degradation_reason=fallback_reason,
    )
    return events, since_iso


def load_admin_family_invitation_rows(days=30, limit=3000):
    """後台跨帳號邀請成效：近 N 天建立的邀請，Supabase 全表查詢，失敗退回本地備份。"""
    days = max(1, min(180, int(days or 30)))
    limit = max(1, min(5000, int(limit or 3000)))
    since_iso = _family_health_since(days)
    backend = data_backend()
    fallback_reason = "primary_disabled" if not backend.enabled() else "primary_unavailable"
    try:
        remote_items = backend.load_admin_family_invitations(since_iso=since_iso, limit=limit)
        if remote_items is not None:
            record_admin_data_source(
                "family_invitations", "supabase",
                record_count=len(remote_items), data_as_of=latest_record_timestamp(remote_items),
            )
            return remote_items
    except Exception as e:
        if backend.enabled() and not is_missing_table_error(e):
            raise e
        log_fallback_exception("load admin family invitations from Supabase", e)
    items = read_json_file(FAMILY_INVITATIONS_PATH, [])
    if not isinstance(items, list):
        items = []
    items = [normalize_family_invitation(item) for item in items]
    items = [item for item in items if (item.get("createdAt") or "") >= since_iso]
    items = items[:limit]
    record_admin_data_source(
        "family_invitations", "json",
        record_count=len(items), data_as_of=latest_record_timestamp(items),
        authority="fallback", degraded=True, degradation_reason=fallback_reason,
    )
    return items


def admin_family_health(data=None):
    """家庭圈健康度：有沒有家人在關心長輩——傳話、看家庭看板或家人訊息、參與家庭活動，任一都算『有人顧』。
    長輩自己的動作不算；這裡只看『有沒有動作』，不評斷家人感情好不好、也不做關係品質判讀。"""
    import health_context  # 每日圖的日期要算台灣的（資料庫存世界標準時間）
    data = data or {}
    days = max(1, min(180, int(data.get("days") or 30)))
    limit = max(1, min(200, int(data.get("limit") or 50)))

    membership_rows = load_admin_family_membership_rows(limit=5000)
    relay_rows, since_iso = load_admin_family_relay_rows(days=days, limit=5000)
    activity_rows, participant_rows, _ = load_admin_family_activity_rows(days=days, limit=3000)
    engagement_events, _ = load_admin_family_engagement_rows(days=days, limit=5000)
    invitations = load_admin_family_invitation_rows(days=days, limit=3000)

    excluded_ids = analytics_excluded_id_set()  # 2026-07-24 補：這頁原本沒接測試帳號排除
    membership_rows = [row for row in membership_rows if not is_admin_row_excluded(row, excluded_ids)]
    relay_rows = [row for row in relay_rows if not is_admin_row_excluded(row, excluded_ids)]
    activity_rows = [row for row in activity_rows if not is_admin_row_excluded(row, excluded_ids)]
    participant_rows = [row for row in participant_rows if not is_admin_row_excluded(row, excluded_ids)]
    engagement_events = [event for event in engagement_events if not is_analytics_excluded_event(event)]
    invitations = [row for row in invitations if not is_admin_row_excluded(row, excluded_ids)]

    households = {}
    for row in membership_rows:
        fg = row.get("familyGroupId")
        if not fg:
            continue
        h = households.setdefault(fg, {"accountId": None, "elderPersonId": None, "memberIds": set()})
        role = row.get("role") or "family_contact"
        person_id = row.get("personId")
        if role == "primary_user":
            h["elderPersonId"] = person_id
            h["accountId"] = row.get("accountId") or h["accountId"]
        elif person_id:
            h["memberIds"].add(person_id)
        if not h["accountId"]:
            h["accountId"] = row.get("accountId") or h["accountId"]

    active = {fg: set() for fg in households}

    def mark_active(fg, person_id):
        if not fg or not person_id:
            return
        h = households.get(fg)
        if h is None:
            return
        if person_id == h.get("elderPersonId"):
            return
        active.setdefault(fg, set()).add(person_id)

    daily_messages = {}
    daily_views = {}

    for row in relay_rows:
        fg = row.get("familyGroupId")
        day = health_context.local_day_text(row.get("createdAt"))
        if day:
            daily_messages[day] = daily_messages.get(day, 0) + 1
        mark_active(fg, row.get("senderPersonId"))
        mark_active(fg, row.get("recipientPersonId"))

    activity_family = {}
    for a in activity_rows:
        aid = a.get("id")
        if aid:
            activity_family[aid] = a.get("familyGroupId")
    for p in participant_rows:
        aid = p.get("activityId") or p.get("family_activity_id")
        fg = activity_family.get(aid)
        mark_active(fg, p.get("personId") or p.get("person_id"))

    viewer_people = set()
    for ev in engagement_events:
        fg = ev.get("familyGroupId")
        person_id = ev.get("personId")
        day = health_context.local_day_text(ev.get("eventTime"))
        if day:
            daily_views[day] = daily_views.get(day, 0) + 1
        if person_id:
            viewer_people.add(person_id)
        mark_active(fg, person_id)

    household_ids = list(households.keys())
    total_households = len(household_ids)
    members_total = sum(len(h["memberIds"]) for h in households.values())
    with_active_guardian = sum(1 for fg in household_ids if active.get(fg))
    multi_guardian = sum(1 for fg in household_ids if len(active.get(fg) or set()) >= 2)
    unwatched_fgs = [fg for fg in household_ids if not active.get(fg)]

    guarded_rate = round(with_active_guardian / total_households, 4) if total_households else None

    sent = len(invitations)
    accepted = sum(1 for i in invitations if i.get("status") == "accepted")
    pending_invites = sum(1 for i in invitations if i.get("status") == "pending")
    accept_rate = round(accepted / sent, 4) if sent else None

    all_days = sorted(set(daily_messages) | set(daily_views))
    daily = [{"date": d, "messages": daily_messages.get(d, 0), "views": daily_views.get(d, 0)} for d in all_days]

    last_action = {}
    try:
        backend = data_backend()
        if backend.enabled() and unwatched_fgs:
            last_action = backend.load_admin_family_last_action(unwatched_fgs, FAMILY_ENGAGEMENT_EVENT_NAMES, limit=2000) or {}
    except Exception as e:
        log_fallback_exception("load admin family last action", e)

    person_ids_needed = {households[fg]["elderPersonId"] for fg in unwatched_fgs if households[fg].get("elderPersonId")}
    display_names = {}
    family_names = {}
    try:
        backend = data_backend()
        if backend.enabled():
            if person_ids_needed:
                display_names = backend.load_persons_by_ids(list(person_ids_needed)) or {}
            if unwatched_fgs:
                family_names = backend.load_family_groups_by_ids(unwatched_fgs) or {}
    except Exception as e:
        log_fallback_exception("load person/family display names for family health", e)

    unwatched_list = []
    for fg in unwatched_fgs:
        h = households[fg]
        elder_id = h.get("elderPersonId")
        unwatched_list.append({
            "accountId": h.get("accountId"),
            "familyName": family_names.get(fg) or "Munea Care Circle",
            "elderName": (elder_id and display_names.get(elder_id)) or "長輩",
            "memberCount": len(h["memberIds"]),
            "lastFamilyActionAt": last_action.get(fg),
        })
    unwatched_list.sort(key=lambda item: item.get("lastFamilyActionAt") or "")
    unwatched_list = unwatched_list[:limit]

    principle_text = (
        "『有人顧』的算法：近 " + str(days) + " 天內，家人只要有傳話、看過家庭看板或家人訊息、"
        "或參與家庭活動任一動作，就算這家有人在顧；長輩自己的動作不算。"
        "這裡只看『有沒有動作』，不評斷家人感情好不好。"
    )

    return {
        "ok": True,
        "windowDays": days,
        "since": since_iso,
        "totals": {
            "households": total_households,
            "membersTotal": members_total,
            "withActiveGuardian": with_active_guardian,
            "multiGuardian": multi_guardian,
            "unwatched": len(unwatched_fgs),
        },
        "guardedRate": guarded_rate,
        "invites": {
            "sent": sent,
            "accepted": accepted,
            "pending": pending_invites,
            "acceptRate": accept_rate,
        },
        "relay": {
            "messages": len(relay_rows),
            "viewers": len(viewer_people),
        },
        "daily": daily,
        "unwatchedList": unwatched_list,
        "principle": principle_text,
        "backend": data_backend_status(),
    }


def load_admin_relationship_state_rows(limit=5000):
    """後台跨帳號關係深度：Supabase service-role 全表查詢目前關係狀態（現況快照，不分時間窗），
    失敗退回本地 JSON。只留 person/account/等級/時間，不帶 tone/boundaries/relationshipMemory 內容。"""
    limit = max(1, min(10000, int(limit or 5000)))
    backend = data_backend()
    fallback_reason = "primary_disabled" if not backend.enabled() else "primary_unavailable"
    try:
        remote_rows = backend.load_admin_relationship_states(limit=limit)
        if remote_rows is not None:
            record_admin_data_source(
                "companion_relationship_states",
                "supabase",
                record_count=len(remote_rows),
                data_as_of=latest_record_timestamp(remote_rows),
            )
            return remote_rows
    except Exception as e:
        if backend.enabled() and not is_missing_table_error(e):
            raise e
        log_fallback_exception("load admin relationship states from Supabase", e)
    states = load_relationship_states(limit=limit)
    rows = [{
        "personId": s.get("personId"),
        "accountId": s.get("accountId"),
        "rapportLevel": s.get("rapportLevel") or "new",
        "createdAt": s.get("createdAt"),
        "updatedAt": s.get("updatedAt"),
    } for s in states]
    record_admin_data_source(
        "companion_relationship_states",
        "json",
        record_count=len(rows),
        data_as_of=latest_record_timestamp(rows),
        authority="fallback",
        degraded=True,
        degradation_reason=fallback_reason,
    )
    return rows


def load_admin_memory_item_count_rows(limit=20000):
    """後台跨帳號記憶筆數：Supabase service-role 全表查詢（不篩 account_id），失敗退回本地 JSON。
    只留 person/account/建立時間，內容一律不進這支——後台『關係深度』頁只算幾筆，不碰記憶內容。"""
    limit = max(1, min(50000, int(limit or 20000)))
    backend = data_backend()
    fallback_reason = "primary_disabled" if not backend.enabled() else "primary_unavailable"
    try:
        remote_rows = backend.load_admin_memory_item_counts(limit=limit)
        if remote_rows is not None:
            record_admin_data_source(
                "memory_items",
                "supabase",
                record_count=len(remote_rows),
                data_as_of=latest_record_timestamp(remote_rows),
            )
            return remote_rows
    except Exception as e:
        if backend.enabled() and not is_missing_table_error(e):
            raise e
        log_fallback_exception("load admin memory item counts from Supabase", e)
    items = read_json_file(MEMORY_ITEMS_PATH, [])
    if not isinstance(items, list):
        items = []
    rows = [{
        "personId": it.get("personId"),
        "accountId": it.get("accountId"),
        "createdAt": it.get("createdAt"),
    } for it in items if it.get("personId")][:limit]
    record_admin_data_source(
        "memory_items",
        "json",
        record_count=len(rows),
        data_as_of=latest_record_timestamp(rows),
        authority="fallback",
        degraded=True,
        degradation_reason=fallback_reason,
    )
    return rows


def admin_bond_depth(data=None):
    """關係深度：沐寧跟每位長輩處得多熟——新認識／熟悉／信任／親近四階，加上記住幾件事。
    量的是黏著度／護城河：關係養越深越不會退訂，卡在淺層的最可能默默流失。
    只看筆數與階段，記憶內容一律不進這支回應；卡住名單抓『用了很久卻還沒熟起來』的人，建議真人多關心。"""
    data = data or {}
    days = max(1, min(180, int(data.get("days") or 30)))
    limit = max(1, min(200, int(data.get("limit") or 50)))
    stuck_days = max(1, min(365, int(data.get("stuckDays") or 14)))

    relationship_rows = load_admin_relationship_state_rows(limit=10000)
    memory_rows = load_admin_memory_item_count_rows(limit=50000)

    excluded_ids = analytics_excluded_id_set()  # 2026-07-24 補：這頁原本沒接測試帳號排除
    relationship_rows = [row for row in relationship_rows if not is_admin_row_excluded(row, excluded_ids)]
    memory_rows = [row for row in memory_rows if not is_admin_row_excluded(row, excluded_ids)]

    now = datetime.now(timezone.utc)
    since_iso = (now - timedelta(days=days)).strftime("%Y-%m-%dT%H:%M:%SZ")

    people = {}
    for row in relationship_rows:
        pid = row.get("personId")
        if not pid:
            continue
        prev = people.get(pid)
        if not prev or str(row.get("updatedAt") or "") > str(prev.get("updatedAt") or ""):
            people[pid] = row

    memory_counts = {}
    for row in memory_rows:
        pid = row.get("personId")
        if not pid:
            continue
        memory_counts[pid] = memory_counts.get(pid, 0) + 1

    totals = {"people": 0, "newly": 0, "familiar": 0, "trusted": 0, "close": 0}
    active_person_ids = []
    for pid, row in people.items():
        level = row.get("rapportLevel") or "new"
        if level not in ("new", "familiar", "trusted", "close"):
            level = "new"
        updated_at = str(row.get("updatedAt") or "")
        if updated_at and updated_at >= since_iso:
            totals["people"] += 1
            totals["newly" if level == "new" else level] += 1
            active_person_ids.append(pid)

    if active_person_ids:
        avg_memories = round(sum(memory_counts.get(pid, 0) for pid in active_person_ids) / len(active_person_ids), 1)
    else:
        avg_memories = None

    # 升級速度：目前系統只存『現在』的等級，沒留『何時從新認識變熟悉』的歷史時間點，
    # 算不出來就誠實回 null——不瞎猜，等之後加了升級事件紀錄才補這個數字。
    upgrade_days = None

    person_ids_for_names = list(people.keys())
    account_ids_for_names = sorted({row.get("accountId") for row in people.values() if row.get("accountId")})
    display_names = {}
    family_names_by_account = {}
    try:
        backend = data_backend()
        if backend.enabled():
            if person_ids_for_names:
                display_names = backend.load_persons_by_ids(person_ids_for_names) or {}
            if account_ids_for_names:
                family_names_by_account = backend.load_family_groups_by_account_ids(account_ids_for_names) or {}
    except Exception as e:
        log_fallback_exception("load person/family display names for bond depth", e)

    stuck_list = []
    for pid, row in people.items():
        level = row.get("rapportLevel") or "new"
        if level != "new":
            continue
        created_dt = parse_optional_iso_datetime(row.get("createdAt"))
        if created_dt is None:
            continue
        days_since_join = (now - created_dt).days
        if days_since_join <= stuck_days:
            continue
        account_id = row.get("accountId")
        stuck_list.append({
            "personId": pid,
            "accountId": account_id,
            "displayName": display_names.get(pid) or "長輩",
            "familyName": family_names_by_account.get(account_id) or "Munea Care Circle",
            "memories": memory_counts.get(pid, 0),
            "level": "newly",
            "daysSinceJoin": days_since_join,
            "lastTalkAt": row.get("updatedAt"),
        })

    stuck_list.sort(key=lambda item: -(item.get("daysSinceJoin") or 0))
    stuck_total = len(stuck_list)
    stuck_list = stuck_list[:limit]
    totals["stuck"] = stuck_total

    principle_text = (
        "看每位長輩跟寧寧有多熟，分四階：新認識、熟悉、信任、親近。只算近 " + str(days) + " 天內有互動的人；"
        "記憶只算記住幾件事，不看內容。用了超過 " + str(stuck_days) + " 天還停在「新認識」的人最容易悄悄離開，"
        "所以最近沒聊的也會列出來。"
    )

    return {
        "ok": True,
        "windowDays": days,
        "stuckDays": stuck_days,
        "totals": totals,
        "avgMemories": avg_memories,
        "upgradeDays": upgrade_days,
        "stuckList": stuck_list,
        "principle": principle_text,
        "backend": data_backend_status(),
    }


def load_all_accounts_product_events(limit=20000, since_iso=None, fallback_on_error=False, event_name=None,
                                     source_out=None):
    """後台看板共用：跨『全部帳號』讀 product_events。

    ⚠ 別改回 load_product_events()：那支帶 account_id 過濾，而後台路徑本來就不綁登入身分
    （auth_gate.required=False），帳號會退回環境變數裡的 demo 帳號。2026-07-30 查出北極星
    看板長年顯示全 0 就是這個原因——它只讀得到 demo 那一戶的一百多筆，然後那些又因為是
    測試帳號被濾掉，結果永遠是 0，而真正的八百多筆真實紀錄從頭到尾沒進視野。

    帶 since_iso＝只看那段時間窗（北極星）；不帶＝從最早一筆全撈（成長與黏著要算第 0 天）。
    帶 event_name＝只撈這一種事件（安全事件頁只要守護事件，不用每次撈兩萬筆各種事件再挑，#727）。
    source_out（dict）：讀完會填 {"provider": "supabase"|"json", "degraded": bool, "reason": ...}，給頁面標「這是備份」。
    """
    limit = max(1, min(50000, int(limit or 20000)))
    backend = data_backend()
    fallback_reason = "primary_disabled" if not backend.enabled() else "primary_unavailable"
    try:
        remote_events = (backend.load_admin_product_events(limit=limit, since_iso=since_iso, event_name=event_name)
                         if event_name else backend.load_admin_product_events(limit=limit, since_iso=since_iso))
        if remote_events is not None:
            normalized_remote = [normalize_product_event(e) for e in remote_events]
            record_admin_data_source(
                "product_events",
                "supabase",
                record_count=len(normalized_remote),
                data_as_of=latest_record_timestamp(remote_events),
            )
            if source_out is not None:
                source_out.update({"provider": "supabase", "degraded": False, "reason": None})
            return normalized_remote
    except Exception as e:
        # 兩種性格，由呼叫端選：
        # - 成長與黏著（預設）＝連不上就報錯，寧可整頁講「現在讀不到」，不要端半套數字。
        # - 北極星＝老實降級成本機檔案，並在回應標成 degraded（這是它原本就有的行為，別弄丟）。
        if not fallback_on_error and backend.enabled() and not is_missing_table_error(e):
            raise e
        log_fallback_exception("load product events across all accounts", e)
    raw_store = read_json_file(PRODUCT_EVENTS_PATH, default_product_events_store())
    raw_events = raw_store.get("events", []) if isinstance(raw_store, dict) else []
    store = normalize_product_events_store(raw_store)
    events = store["events"]
    if since_iso:
        # 退回本機檔案時也要守同一個時間窗，否則北極星在降級狀態下會偷偷把更早的資料算進來
        events = [e for e in events if str(e.get("eventTime") or "") >= str(since_iso)]
    if event_name:
        events = [e for e in events if e.get("eventName") == event_name]
    events = events[:limit]
    if source_out is not None:
        source_out.update({"provider": "json", "degraded": True, "reason": fallback_reason})
    record_admin_data_source(
        "product_events",
        "json",
        record_count=len(events),
        data_as_of=latest_record_timestamp(raw_events),
        authority="fallback",
        degraded=True,
        degradation_reason=fallback_reason,
    )
    return events


def load_admin_growth_product_events(limit=20000):
    """『成長與黏著』專用：不帶時間窗，要從最早一筆算起才定得出每個人自己的第 0 天。"""
    return load_all_accounts_product_events(limit=limit)


def load_admin_growth_subscription_rows(limit=20000):
    """後台『成長與黏著』付費判定：不篩 account_id，Supabase 全表查 subscription_ledger，
    失敗退回本機這一戶的訂閱狀態（本地 JSON 模式沒有多帳號概念）。"""
    limit = max(1, min(50000, int(limit or 20000)))
    backend = data_backend()
    fallback_reason = "primary_disabled" if not backend.enabled() else "primary_unavailable"
    try:
        remote_rows = backend.load_admin_subscription_ledger(limit=limit)
        if remote_rows is not None:
            record_admin_data_source(
                "subscription_ledger",
                "supabase",
                record_count=len(remote_rows),
                data_as_of=latest_record_timestamp(remote_rows),
            )
            return remote_rows
    except Exception as e:
        if backend.enabled() and not is_missing_table_error(e):
            raise e
        log_fallback_exception("load admin subscription ledger for growth metrics", e)
    raw_store = read_json_file(BILLING_STORE_PATH, {})
    rows = []
    if isinstance(raw_store, dict) and raw_store.get("accountId"):
        subscription = raw_store.get("subscription") or {}
        rows.append({
            "accountId": raw_store.get("accountId"),
            "status": subscription.get("status") or "inactive",
            "activePlan": raw_store.get("activePlan") or "free",
            "provider": raw_store.get("provider"),
            "createdAt": raw_store.get("updatedAt"),
            "updatedAt": raw_store.get("updatedAt"),
        })
    record_admin_data_source(
        "subscription_ledger",
        "json",
        record_count=len(rows),
        data_as_of=latest_record_timestamp(rows),
        authority="fallback",
        degraded=True,
        degradation_reason=fallback_reason,
    )
    return rows


def load_admin_free_once_wallet_rows(limit=20000):
    """後台『新規則漏斗』：每個帳號註冊送的那一次免費分鐘（free-once 錢包）還剩多少。
    Supabase 全表查；失敗或沒開雲端就退回本機這一戶的帳本（本地 JSON 模式沒有多帳號概念）。"""
    backend = data_backend()
    fallback_reason = "primary_disabled" if not backend.enabled() else "primary_unavailable"
    try:
        remote_rows = backend.load_admin_free_once_wallets(limit=limit)
        if remote_rows is not None:
            record_admin_data_source(
                "free_once_wallets",
                "supabase",
                record_count=len(remote_rows),
                data_as_of=latest_record_timestamp(remote_rows),
            )
            return remote_rows
    except Exception as e:
        if backend.enabled() and not is_missing_table_error(e):
            raise e
        log_fallback_exception("load admin free-once wallets", e)
    raw_store = read_json_file(CREDITS_STORE_PATH, {})
    rows = []
    if isinstance(raw_store, dict):
        for wallet in raw_store.get("wallets") or []:
            if wallet.get("type") == credit_allowance.FREE_WALLET_TYPE and wallet.get("period") == credit_allowance.FREE_ONCE_PERIOD:
                rows.append({
                    "accountId": raw_store.get("accountId"),
                    "balance": wallet.get("balance"),
                    "grant": (wallet.get("metadata") or {}).get("grant"),
                    "createdAt": wallet.get("createdAt"),
                    "updatedAt": wallet.get("updatedAt"),
                })
    record_admin_data_source(
        "free_once_wallets",
        "json",
        record_count=len(rows),
        data_as_of=latest_record_timestamp(rows),
        authority="fallback",
        degraded=True,
        degradation_reason=fallback_reason,
    )
    return rows


def load_admin_growth_account_ids(limit=20000):
    """後台『啟用漏斗』的註冊數：帳號表裡有幾個帳號（只取 id）。Supabase 不可用時回 None，
    呼叫端退回只數註冊事件並老實標註；本機 JSON 模式回本機這一戶。"""
    backend = data_backend()
    try:
        remote_ids = backend.load_admin_account_ids(limit=limit)
        if remote_ids is not None:
            record_admin_data_source("accounts", "supabase", record_count=len(remote_ids))
            return remote_ids
    except Exception as e:
        if backend.enabled() and not is_missing_table_error(e):
            raise e
        log_fallback_exception("load admin account ids", e)
    if backend.enabled():
        return None
    raw_store = read_json_file(BILLING_STORE_PATH, {})
    if isinstance(raw_store, dict) and raw_store.get("accountId"):
        return [raw_store.get("accountId")]
    return []


def free_minutes_funnel(wallet_rows, paid_accounts, excluded_ids=None):
    """新規則漏斗（2026-11-26 起：註冊送一次 5 分鐘，用完要訂閱或加買）：
    拿到送的分鐘 → 開始用 → 用完 → 付費。以『拿到送的分鐘』那群帳號為分母一路往下看，
    每一關的比例都是『相對上一關』。測試帳號排除；11/26 以前的帳號那 5 點放在購買錢包，
    分不出是送的還是買的，不算進這條線（誠實標在 note）。"""
    excluded_ids = excluded_ids if excluded_ids is not None else set()
    default_grant = float(credit_allowance.DEFAULT_FREE_ONCE_MINUTES)
    received, started, used_up = set(), set(), set()
    for row in wallet_rows or []:
        acc = row.get("accountId")
        if not acc or acc in excluded_ids:
            continue
        try:
            grant = float(row.get("grant")) if row.get("grant") is not None else default_grant
        except (TypeError, ValueError):
            grant = default_grant
        try:
            balance = float(row.get("balance") or 0)
        except (TypeError, ValueError):
            balance = 0.0
        received.add(acc)
        if grant > 0 and balance < grant - 1e-9:
            started.add(acc)
        if balance <= 1e-9:
            used_up.add(acc)
    paid = {acc for acc in received if acc in (paid_accounts or set())}
    paid_after_used = paid & used_up
    steps = [
        ("received", "拿到送的 5 分鐘", len(received)),
        ("started", "開始用", len(started)),
        ("usedUp", "5 分鐘用完", len(used_up)),
        ("paid", "付費", len(paid_after_used)),
    ]
    out = []
    prev = None
    for step, label, count in steps:
        out.append({"step": step, "label": label, "count": count,
                    "rate": round(count / prev, 4) if prev else None})
        prev = count
    return {
        "steps": out,
        "paidWithoutUsingUp": len(paid - used_up),
        "note": "從 11/26 新規則上線後註冊的帳號算起；之前的帳號送的 5 點放在購買錢包、分不出來，不算進這條線。",
    }


def admin_growth_metrics(data=None):
    """成長與黏著（PMF 先行指標）：App 還沒上架，營收類必為 0；但留不住人，上架也不會有營收，
    所以先看『有沒有回來』而不是『有沒有付錢』。
    黏著度＝近 N 天內，平均每位長輩有幾天發生過『有意義互動』——跟其他頁同一套判準
    （is_meaningful_product_event，不另立標準）。
    留存 D1/D7/D14/D30＝每個人自己『第一次有意義互動』那天算第 0 天，看第 N 天『當天』
    （不是『N 天內任一天』）還有沒有互動；分母只算『已經滿 N 天』的人，剛加入還沒滿的人
    不算，避免低估——算不出來就誠實回 null，不拿 0 充數。
    啟用漏斗（註冊→撥出第一通→第一次聊上→付費）用『帳號』貫穿全程（付費本來就是帳號層級
    的事，且每筆事件都保證有 accountId，用帳號當同一條線最穩）；看的是全部歷史，不受上面
    『近 N 天』限制——『近 N 天』只影響黏著度那段。
    『付費』用 subscription_ledger 判斷（狀態 active 且方案不是 free），不是用戶端自己送的
    subscription_purchased 分析事件——分析事件可能漏送或重送，帳本更可信；個人訂閱與企業
    席次授予都算，免費體驗贈點不會出現在這張表，不會被誤算成付費。"""
    data = data or {}
    days = max(1, min(90, int(data.get("days") or 30)))
    now = datetime.now(timezone.utc)
    today_date = now.date()
    since_iso = _family_health_since(days)
    since_date_str = since_iso[:10]

    all_events = load_admin_growth_product_events(limit=20000)
    events = [event for event in all_events if not is_analytics_excluded_event(event)]
    sub_rows = load_admin_growth_subscription_rows(limit=20000)

    notes = []

    earliest_event_at = None
    for event in events:
        et = event.get("eventTime")
        if et and (earliest_event_at is None or et < earliest_event_at):
            earliest_event_at = et
    earliest_dt = parse_optional_iso_datetime(earliest_event_at)
    data_range_days = (now - earliest_dt).days if earliest_dt else None
    if earliest_event_at is None:
        notes.append("目前完全沒有任何互動紀錄，成長與黏著這頁的數字都還算不出來。")

    person_meaningful_dates = {}  # personId -> set(date_str)，全部歷史
    no_person_meaningful_count = 0
    account_first_bootstrap = {}
    account_first_call = {}
    account_first_meaningful = {}

    for event in events:
        acc = event.get("accountId")
        name = event.get("eventName")
        et_raw = event.get("eventTime") or ""
        if acc and et_raw and name == "account_bootstrapped":
            if acc not in account_first_bootstrap or et_raw < account_first_bootstrap[acc]:
                account_first_bootstrap[acc] = et_raw
        if acc and et_raw and name == "voice_session_started":
            if acc not in account_first_call or et_raw < account_first_call[acc]:
                account_first_call[acc] = et_raw
        if not is_meaningful_product_event(event):
            continue
        if acc and et_raw and (acc not in account_first_meaningful or et_raw < account_first_meaningful[acc]):
            account_first_meaningful[acc] = et_raw
        pid = event.get("personId")
        if not pid:
            no_person_meaningful_count += 1
            continue
        day_str = et_raw[:10] if et_raw else None
        if not day_str:
            continue
        person_meaningful_dates.setdefault(pid, set()).add(day_str)

    if no_person_meaningful_count:
        notes.append(
            f"有 {no_person_meaningful_count} 筆有意義互動事件沒有帶長輩身分，"
            "沒辦法歸到特定人身上——黏著度／留存先誠實不計這些，不硬湊。"
        )

    # 黏著度：近 windowDays 天
    active_people = 0
    meaningful_person_days = 0
    for day_set in person_meaningful_dates.values():
        in_window = [d for d in day_set if d >= since_date_str]
        if in_window:
            active_people += 1
            meaningful_person_days += len(in_window)
    avg_active_days = round(meaningful_person_days / active_people, 2) if active_people else None
    stickiness_rate = round(avg_active_days / days, 4) if avg_active_days is not None else None
    if not active_people:
        notes.append(f"近 {days} 天內還沒有任何長輩有『有意義互動』，黏著度先誠實回 null，不是 0。")

    stickiness = {
        "activePeople": active_people,
        "meaningfulPersonDays": meaningful_person_days,
        "avgActiveDays": avg_active_days,
        "rate": stickiness_rate,
    }

    # 留存：D1/D7/D14/D30（全部歷史，每人自己的第 0 天）
    retention = {}
    for offset, key in ((1, "d1"), (7, "d7"), (14, "d14"), (30, "d30")):
        cohort = 0
        retained = 0
        for day_set in person_meaningful_dates.values():
            day0_str = min(day_set)
            day0 = datetime.strptime(day0_str, "%Y-%m-%d").date()
            elapsed = (today_date - day0).days
            if elapsed < offset:
                continue
            cohort += 1
            target_day = (day0 + timedelta(days=offset)).strftime("%Y-%m-%d")
            if target_day in day_set:
                retained += 1
        rate = round(retained / cohort, 4) if cohort else None
        retention[key] = {"cohort": cohort, "retained": retained, "rate": rate}
        if not cohort:
            notes.append(
                f"D{offset} 留存目前分母是 0——還沒有人滿 {offset} 天可以算，"
                "不是沒人回來，等資料再多留一陣子就會有數字。"
            )

    # 啟用漏斗：註冊→撥出第一通→第一次聊上→付費（帳號層級、全部歷史）
    # 2026-12-02 修：「註冊」原本只數 App 送的 account_bootstrapped 事件（事件常漏送，正式 8 戶只數到 1），
    # 「付費」讀訂閱帳本卻沒排除測試帳號（數到 2 戶全是測試帳號）→ 出現「註冊 1、付費 2」。
    # 改成：註冊＝帳號表（加上有註冊事件的帳號）扣掉測試帳號；付費也扣測試帳號，
    # 帳號表讀得到時只算帳號表裡還在的帳號（刪掉的帳號留下的訂閱紀錄不算）。
    excluded_ids = analytics_excluded_id_set()
    try:
        table_account_ids = load_admin_growth_account_ids()
    except Exception as e:
        log_fallback_exception("load admin account ids for growth funnel", e)
        table_account_ids = None
    registered_accounts = set(account_first_bootstrap)
    if table_account_ids is not None:
        registered_accounts |= set(table_account_ids)
    else:
        notes.append("這次讀不到帳號表，『註冊』先只數 App 回傳的註冊紀錄，可能偏少。")
    registered_accounts -= excluded_ids
    paid_accounts = set()
    for row in sub_rows:
        acc = row.get("accountId")
        if not acc or acc in excluded_ids:
            continue
        if table_account_ids is not None and acc not in registered_accounts:
            continue
        status = str(row.get("status") or "").strip().lower()
        plan = str(row.get("activePlan") or "").strip().lower()
        if status == "active" and plan not in ("", "free") and not is_unpaid_grant_ledger_row(row):
            paid_accounts.add(acc)

    funnel_steps = [
        ("registered", "註冊", len(registered_accounts)),
        ("firstCall", "撥出第一通", len(account_first_call)),
        ("firstChat", "第一次真的聊上", len(account_first_meaningful)),
        ("paid", "付費", len(paid_accounts)),
    ]
    funnel = []
    prev_count = None
    for step, label, count in funnel_steps:
        rate = round(count / prev_count, 4) if prev_count else None
        funnel.append({"step": step, "label": label, "count": count, "rate": rate})
        prev_count = count
    if not sub_rows:
        notes.append(
            "目前查不到任何 subscription_ledger 紀錄，『付費』這關先誠實顯示 0，"
            "不代表系統壞了——App 還沒上架，這是預期中的狀態。"
        )

    try:
        free_funnel = free_minutes_funnel(load_admin_free_once_wallet_rows(), paid_accounts, analytics_excluded_id_set())
    except Exception as e:
        log_fallback_exception("free minutes funnel", e)
        free_funnel = None
        notes.append("新規則漏斗這次讀不到送分鐘的紀錄，先不顯示，不拿 0 充數。")

    principle_text = (
        "黏著度＝近 " + str(days) + " 天內，平均每個人有幾天真的用到"
        "（通話滿 1 分鐘或說了 3 句以上、做到提醒、家人傳話或看家庭看板，任一項就算）。"
        "「隔幾天還會回來」看第 1、7、14、30 天當天有沒有再用到，還沒滿那個天數的人不算。"
        "從註冊到付費看的是上架以來全部帳號；付費只算本人付的，企業席次和後台送的不算。"
    )

    return {
        "ok": True,
        "windowDays": days,
        "stickiness": stickiness,
        "retention": retention,
        "funnel": funnel,
        "freeMinutesFunnel": free_funnel,
        "dataRange": {"earliestEventAt": earliest_event_at, "days": data_range_days},
        "notes": notes,
        "principle": principle_text,
        "backend": data_backend_status(),
    }



def feedback_response(data):
    """意見與建議收件箱：type=bug|idea|praise|nps ＋ 分類/內容/分數＋自動情境（版本/方案），供後台篩選整理。
    優先寫 Supabase feedback_items（跨副本共用、部署不會洗掉）；026 沒跑或雲端不可用時優雅退回
    本地 JSON（單機備援，跟 026 之前的行為一致，不因為新表沒建就整支功能壞掉，2026-07-24 稽核補：
    這支原本只寫本機檔案，多副本／每次部署都會分裂或洗掉意見收件箱）。"""
    data = data or {}
    ftype = str(data.get("type") or "").strip()
    if ftype not in ("bug", "idea", "praise", "nps", "survey"):
        return {"ok": False, "error": {"code": "bad_type", "message": "unknown feedback type"}}
    item = {
        "id": f"fb_{int(time.time()*1000)}",
        "type": ftype,
        "category": str(data.get("category") or "")[:24],       # 聊聊/提醒/家人圈/付費/其他…
        "text": str(data.get("text") or "")[:2000],
        "score": (int(data.get("score")) if str(data.get("score") or "").strip().lstrip("-").isdigit() else None),  # NPS 0-10
        "appVersion": str(data.get("appVersion") or "")[:16],
        "plan": str(data.get("plan") or "")[:12],
        "createdAt": utc_now(),
    }
    # 選擇性附圖（7/9 Edward：文字說不清時附截圖）：用戶端已壓成小圖 data URL；伺服器把關格式與大小
    img = data.get("image")
    if isinstance(img, str) and img.startswith("data:image/") and len(img) <= 700000:  # ~700KB 上限（壓過的小圖綽綽有餘）
        item["image"] = img
    backend_used = "json"
    try:
        remote_item = data_backend().save_feedback_item(item)
        if remote_item is not None:
            backend_used = "supabase"
    except Exception as e:
        if data_backend().enabled() and not is_missing_table_error(e):
            raise e
        log_fallback_exception("save feedback item to Supabase", e)
    if backend_used != "supabase":
        items = read_json_file(FEEDBACK_PATH, [])
        if not isinstance(items, list):
            items = []
        items.append(item)
        write_json_file(FEEDBACK_PATH, items[-5000:])
    try:
        label = {"bug": "🐞問題", "idea": "💡建議", "praise": "❤️稱讚", "nps": "📊NPS", "survey": "📋問卷"}.get(ftype, ftype)
        # 隱私頁寫「不含聊天內容和健康數字」。檢舉的家人動態、用戶自己打的意見都可能帶名字和血壓，
        # 所以 Slack 只說有一則，內容到後台看（2026-12-24 排查）。
        summary = (item["category"] + " · " if item["category"] else "") + (
            f"{item['score']} 分" if item["score"] is not None else "內容在後台的意見清單")
        notify.ops("feedback_received", f"{label} {summary}")
    except Exception as notify_error:
        log_fallback_exception("send feedback notification", notify_error)
    return {"ok": True, "id": item["id"], "backend": backend_used}

def admin_feedback_summary(data=None):
    """後台整理：按類型/分類統計＋最新清單＋NPS 計算（推薦者9-10/中立7-8/批評者0-6）。
    優先讀 Supabase feedback_items（跨副本合併後的真資料）；026 沒跑或雲端不可用時退回本機
    備援檔（單一容器本地檔、多副本會分裂，誠實標成 degraded，2026-07-24 稽核補）。"""
    data = data or {}
    backend = data_backend()
    fallback_reason = "primary_disabled" if not backend.enabled() else "primary_unavailable"
    items = None
    try:
        remote_items = backend.load_admin_feedback_items(limit=5000)
        if remote_items is not None:
            items = remote_items
            record_admin_data_source(
                "feedback",
                "supabase",
                record_count=len(items),
                data_as_of=latest_record_timestamp(items),
            )
    except Exception as e:
        if backend.enabled() and not is_missing_table_error(e):
            raise e
        log_fallback_exception("load admin feedback items from Supabase", e)
    if items is None:
        items = read_json_file(FEEDBACK_PATH, [])
        if not isinstance(items, list):
            items = []
        record_admin_data_source(
            "feedback",
            "json",
            record_count=len(items),
            data_as_of=latest_record_timestamp(items),
            authority="fallback",
            degraded=True,
            degradation_reason=fallback_reason,
        )
    by_type, by_cat = {}, {}
    nps_scores = []
    for it in items:
        by_type[it.get("type") or "?"] = by_type.get(it.get("type") or "?", 0) + 1
        if it.get("category"):
            by_cat[it["category"]] = by_cat.get(it["category"], 0) + 1
        if it.get("type") == "nps" and isinstance(it.get("score"), int):
            nps_scores.append(it["score"])
    nps = None
    if nps_scores:
        promoters = sum(1 for x in nps_scores if x >= 9)
        detractors = sum(1 for x in nps_scores if x <= 6)
        nps = round((promoters - detractors) / len(nps_scores) * 100)
    limit = max(1, min(200, int(data.get("limit") or 50)))
    ftype = data.get("type")
    # 資料庫那條已經是新到舊、本機備援檔是舊到新：一律照時間排，最新的在前面
    marks = load_admin_inbox_marks()
    latest = sorted((it for it in items if not ftype or it.get("type") == ftype),
                    key=lambda it: it.get("createdAt") or "", reverse=True)
    latest = sorted(latest, key=lambda it: bool(marks.get(("feedback", str(it.get("id") or "")))))[:limit]  # 還沒看的先
    latest = [{**it, "handledAt": marks.get(("feedback", str(it.get("id") or "")))} for it in latest]
    return {"ok": True, "totals": by_type, "byCategory": by_cat, "nps": nps, "npsCount": len(nps_scores), "latest": latest}


def product_event_response(data):
    event = append_product_event(data)
    try:
        name = (event or {}).get("eventName") or ""
        if name in ("subscription_purchased", "points_purchased", "onboarding_completed", "health_connected")            and not is_analytics_excluded_event(event):
            props = (event or {}).get("properties") or {}
            summary = props.get("plan") or (str(props.get("points")) + " 點" if props.get("points") else "")
            notify.ops(name, summary)
    except Exception as e:
        log_fallback_exception("send product event ops notification", e)
    return {"ok": True, "event": event, "northStar": north_star_summary({"days": 7})}


def safe_diagnostic_duration_ms(value):
    try:
        return max(0, int(float(value or 0)))
    except (TypeError, ValueError, OverflowError):
        return 0


def safe_diagnostic_metric_ms(value, maximum=10000):
    """Return a bounded positive millisecond metric or None when malformed."""
    try:
        parsed = float(value)
    except (TypeError, ValueError, OverflowError):
        return None
    if parsed != parsed or parsed <= 0 or parsed > maximum:
        return None
    return int(round(parsed))


def safe_diagnostic_endpoint(value):
    raw = str(value or "").strip()[:512]
    if not raw:
        return ""
    try:
        parsed = urllib.parse.urlsplit(raw)
        if not parsed.scheme or not parsed.hostname:
            return raw.split("?", 1)[0].split("#", 1)[0][:160]
        hostname = parsed.hostname
        if ":" in hostname and not hostname.startswith("["):
            hostname = f"[{hostname}]"
        netloc = hostname
        if parsed.port:
            netloc = f"{netloc}:{parsed.port}"
        return urllib.parse.urlunsplit((parsed.scheme, netloc, parsed.path, "", ""))[:160]
    except (TypeError, ValueError):
        return raw.split("?", 1)[0].split("#", 1)[0].split("@", 1)[-1][:160]


def admin_voice_diagnostics_summary(data=None):
    """Summarize call traces without exposing audio, captions, tokens, or SDP."""
    data = data or {}
    days = max(1, min(90, int(data.get("days") or 7)))
    limit = max(1, min(200, int(data.get("limit") or 50)))
    # 跟 /admin/usage 同一個時間窗、同一套測試帳號排除，「卡在哪一步」加起來才會等於那邊的沒接成通數
    all_events = load_all_accounts_product_events(
        limit=20000, since_iso=_admin_window_start(days).strftime("%Y-%m-%dT%H:%M:%SZ"),
        fallback_on_error=True, event_name="voice_call_diagnostic")
    events = [event for event in all_events if not is_analytics_excluded_event(event)]
    failed_by_stage = {}
    traces = []
    by_outcome = {}
    by_failed_stage = {}
    by_last_success = {}
    total_ms = []
    barge_local_stop_ms = []
    barge_accepted = 0
    barge_rejected = 0
    for event in events:
        if event.get("eventName") != "voice_call_diagnostic":
            continue
        props = event.get("properties") if isinstance(event.get("properties"), dict) else {}
        outcome = str(props.get("outcome") or "unknown")[:40]
        failed_stage = str(props.get("firstFailedStage") or "")[:80]
        last_success = str(props.get("lastSuccessfulStage") or "")[:80]
        duration_ms = safe_diagnostic_duration_ms(props.get("totalMs"))
        context = props.get("context") if isinstance(props.get("context"), dict) else {}
        trace_barge_stop_ms = []
        stages = props.get("stages") if isinstance(props.get("stages"), list) else []
        for stage in stages:
            if not isinstance(stage, dict):
                continue
            stage_name = str(stage.get("stage") or "")
            details = stage.get("details") if isinstance(stage.get("details"), dict) else {}
            if stage_name == "barge_in_local_stop":
                stop_ms = safe_diagnostic_metric_ms(details.get("localStopMs"))
                if stop_ms is not None:
                    trace_barge_stop_ms.append(stop_ms)
                    barge_local_stop_ms.append(stop_ms)
            elif stage_name == "barge_in_server_ack":
                if details.get("accepted") is True:
                    barge_accepted += 1
                elif details.get("accepted") is False:
                    barge_rejected += 1
        by_outcome[outcome] = by_outcome.get(outcome, 0) + 1
        if failed_stage:
            by_failed_stage[failed_stage] = by_failed_stage.get(failed_stage, 0) + 1
        if outcome == "failed":
            failed_by_stage[failed_stage or "unknown"] = failed_by_stage.get(failed_stage or "unknown", 0) + 1
        if last_success:
            by_last_success[last_success] = by_last_success.get(last_success, 0) + 1
        total_ms.append(duration_ms)
        traces.append({
            "callId": str(props.get("callId") or event.get("sessionId") or "")[:96],
            "eventTime": event.get("eventTime") or event.get("createdAt"),
            "outcome": outcome,
            "reason": str(props.get("reason") or "")[:96],
            "firstFailedStage": failed_stage,
            "lastSuccessfulStage": last_success,
            "totalMs": duration_ms,
            "appVersion": str(context.get("appVersion") or "")[:24],
            "routeMode": str(context.get("routeMode") or "")[:40],
            "voiceEndpoint": safe_diagnostic_endpoint(context.get("voiceEndpoint")),
            "avatarEndpoint": safe_diagnostic_endpoint(context.get("avatarEndpoint")),
            "bargeInCount": len(trace_barge_stop_ms),
            "bargeInMaxLocalStopMs": max(trace_barge_stop_ms) if trace_barge_stop_ms else None,
        })
    traces.sort(key=lambda item: item.get("eventTime") or "", reverse=True)
    successful = sum(by_outcome.get(name, 0) for name in ("connected", "completed"))
    sorted_barge_ms = sorted(barge_local_stop_ms)
    p95_index = max(0, ((95 * len(sorted_barge_ms) + 99) // 100) - 1) if sorted_barge_ms else 0
    return {
        "ok": True,
        "windowDays": days,
        "count": len(traces),
        "successRate": round(successful / len(traces), 4) if traces else None,
        "totals": {
            "byOutcome": dict(sorted(by_outcome.items())),
            "byFailedStage": dict(sorted(by_failed_stage.items(), key=lambda item: (-item[1], item[0]))),
            # 只數「沒接成」的那些通；byFailedStage 連接通後才出狀況的也算進去
            "failedCallsByStage": dict(sorted(failed_by_stage.items(), key=lambda item: (-item[1], item[0]))),
            "byLastSuccessfulStage": dict(sorted(by_last_success.items(), key=lambda item: (-item[1], item[0]))),
            "averageTotalMs": round(sum(total_ms) / len(total_ms)) if total_ms else None,
            "bargeIn": {
                "count": len(sorted_barge_ms),
                "accepted": barge_accepted,
                "rejected": barge_rejected,
                "averageLocalStopMs": round(sum(sorted_barge_ms) / len(sorted_barge_ms)) if sorted_barge_ms else None,
                "p95LocalStopMs": sorted_barge_ms[p95_index] if sorted_barge_ms else None,
                "within300Rate": round(
                    sum(1 for value in sorted_barge_ms if value <= 300) / len(sorted_barge_ms),
                    4,
                ) if sorted_barge_ms else None,
            },
        },
        "recent": traces[:limit],
        "privacy": {
            "rawAudioStored": False,
            "rawTranscriptStored": False,
            "credentialsStored": False,
        },
        "backend": data_backend_status(),
    }


# ══ 後台讀接口的短暫快取（2026-10-26 登入提速）══
# 15 支彙總接口每支都要去東京資料庫跑幾十趟、再在這同一顆 CPU 上算；後台開著的人一分鐘內
# 重整兩次，算出來的數字根本一樣。所以：同一支、同參數、60 秒內直接回上一份。
# 任何 /admin/ 寫入動作（發點數、改方案、刪帳號、月結…）一律把整個快取清空；
# 前端按「重新整理」會帶 fresh=true、照樣現算。
# 只在雲端環境（MUNEA_ENV_NAME=production/staging）才開：本機與測試用 JSON 後端直接改檔、沒有快取失效點。
ADMIN_READ_CACHE_PATHS = {
    "/admin/accounts", "/admin/north-star", "/admin/usage", "/admin/credits", "/admin/subscription-metrics",
    "/admin/conversation-summaries", "/admin/privacy-requests", "/admin/feedback", "/admin/safety-events",
    "/admin/audit-events", "/admin/medication-adherence", "/admin/family-health", "/admin/mood-trend",
    "/admin/bond-depth", "/admin/growth-metrics", "/admin/voice-diagnostics",
}
_ADMIN_READ_CACHE = {}
_ADMIN_READ_CACHE_LOCK = threading.Lock()


def admin_read_cache_ttl_seconds():
    configured = str(os.environ.get("MUNEA_ADMIN_READ_CACHE_SECONDS") or "").strip()
    if configured:
        try:
            return max(0, int(configured))
        except ValueError:
            return 0
    return 60 if str(os.environ.get("MUNEA_ENV_NAME") or "").strip().lower() in {"production", "staging"} else 0


def admin_read_cache_clear():
    with _ADMIN_READ_CACHE_LOCK:
        _ADMIN_READ_CACHE.clear()


def admin_cached_read(metric_version, data, producer):
    """跟 admin_contract_response 一樣的回應，只是 60 秒內同參數直接回上一份（見上方說明）。"""
    data = dict(data or {})
    ttl = admin_read_cache_ttl_seconds()
    fresh = bool(data.pop("fresh", False)) or ttl <= 0
    key = (metric_version, json.dumps(data, sort_keys=True, ensure_ascii=False, default=str))
    now = time.time()
    if not fresh:
        with _ADMIN_READ_CACHE_LOCK:
            hit = _ADMIN_READ_CACHE.get(key)
        if hit and hit[0] > now:
            payload = json.loads(hit[1])  # 回一份新的拷貝，呼叫端改了也不會污染快取
            payload["cache"] = {"hit": True, "ageSeconds": int(now - hit[2]), "ttlSeconds": ttl}
            return payload
    payload = admin_contract_response(metric_version, producer)
    if ttl > 0 and payload.get("ok", True) is not False:
        try:
            serialized = json.dumps(payload, ensure_ascii=False, default=str)
        except (TypeError, ValueError):
            return payload
        with _ADMIN_READ_CACHE_LOCK:
            _ADMIN_READ_CACHE[key] = (now + ttl, serialized, now)
    return payload


# 後台短期通行碼（2026-11-08 沙利曼盤點後加固）：原本 /admin/login 成功後
# 直接把「定時任務也在用、永不過期」的那把萬能通行碼（MUNEA_ADMIN_API_TOKEN）
# 發給瀏覽器——瀏覽器那把一旦外流（分享螢幕、裝置遺失、XSS），要廢掉它就得
# 連 6 個 Cloud Scheduler 定時任務一起換。改成登入發「簽過章、8 小時就過期」
# 的短期憑證；定時任務繼續吃原本那把萬能通行碼，兩條路 admin_authorized 都認。
ADMIN_SESSION_TOKEN_VERSION = "v1"
ADMIN_SESSION_TOKEN_TTL_SECONDS = 8 * 60 * 60  # 8 小時


def admin_session_secret():
    """簽章密語：優先吃專屬環境變數，沒設就用萬能通行碼衍生一把（HMAC，不是明碼複用）。
    萬能通行碼本來就是登入能成功的必要條件（見 admin_login_response），
    所以這裡『衍生不出密語』只會發生在萬能通行碼本身也沒設的時候——
    那種情況下登入本來就會先被 login_not_configured 擋下，不會走到這裡。
    沒有密語就一律簽不出、也驗不過短期憑證＝安全失敗（fail closed）。"""
    override = os.environ.get("MUNEA_ADMIN_SESSION_SECRET") or ""
    if override:
        return override
    base_token = os.environ.get("MUNEA_ADMIN_API_TOKEN") or ""
    if not base_token:
        return ""
    return hmac.new(base_token.encode("utf-8"), b"munea-admin-session-v1", hashlib.sha256).hexdigest()


def issue_admin_session_token(now=None):
    """帳密核對通過後發一張短期後台憑證：exp 內嵌在憑證本身，Cloud Run 多台
    伺服器互不共享記憶體也驗得了（不需要伺服器端 session store）。"""
    secret = admin_session_secret()
    if not secret:
        return None
    exp = int((now if now is not None else time.time())) + ADMIN_SESSION_TOKEN_TTL_SECONDS
    payload = f"{ADMIN_SESSION_TOKEN_VERSION}.{exp}"
    signature = hmac.new(secret.encode("utf-8"), payload.encode("utf-8"), hashlib.sha256).hexdigest()
    return f"{payload}.{signature}"


def verify_admin_session_token(token, now=None):
    """驗簽章＋驗過期；任何一步不對都算無效（不區分原因，避免洩漏細節給嘗試破解的人）。"""
    secret = admin_session_secret()
    if not secret or not token:
        return False
    parts = str(token).split(".")
    if len(parts) != 3 or parts[0] != ADMIN_SESSION_TOKEN_VERSION:
        return False
    payload = f"{parts[0]}.{parts[1]}"
    try:
        exp = int(parts[1])
    except (TypeError, ValueError):
        return False
    now = now if now is not None else time.time()
    if now >= exp:
        return False
    expected_signature = hmac.new(secret.encode("utf-8"), payload.encode("utf-8"), hashlib.sha256).hexdigest()
    return hmac.compare_digest(str(parts[2]), expected_signature)


def admin_authorized(headers):
    token = os.environ.get("MUNEA_ADMIN_API_TOKEN") or ""
    if not token:
        return False, "admin_token_not_configured"
    supplied = str(headers.get("X-Munea-Admin-Token") or headers.get("x-munea-admin-token") or "")
    # 兩條路都認：定時任務（Cloud Scheduler）繼續帶萬能通行碼，不能壞；
    # 後台瀏覽器登入後帶的是短期憑證，兩者互不干擾、互不取代。
    if hmac.compare_digest(supplied, str(token)):
        return True, None
    if verify_admin_session_token(supplied):
        return True, None
    return False, "invalid_admin_token"


def admin_login_response(data=None, client_ip=None):
    """後台帳密登入門：帳號(email)+密碼對了，才發後台通行碼。
    密碼存在 Secret Manager（MUNEA_ADMIN_PASSWORD）、不寫在程式裡。
    比對用 compare_digest 防側錄；同來源錯太多次先擋（防猜）。
    2026-11-08 起：發的不再是萬能通行碼本身，是 8 小時就過期的短期憑證
    （admin_authorized 兩條路都認，定時任務用的萬能通行碼不受影響）。"""
    data = data or {}
    if login_rate_limited(client_ip):
        return {"ok": False, "error": "too_many_attempts"}
    email = str(data.get("email") or "").strip().lower()
    password = str(data.get("password") or "")
    want_email = str(os.environ.get("MUNEA_ADMIN_EMAIL") or "").strip().lower()
    want_password = str(os.environ.get("MUNEA_ADMIN_PASSWORD") or "")
    admin_token = str(os.environ.get("MUNEA_ADMIN_API_TOKEN") or "")
    if not want_email or not want_password or not admin_token:
        return {"ok": False, "error": "login_not_configured"}
    email_ok = hmac.compare_digest(email, want_email)
    password_ok = hmac.compare_digest(password, want_password)
    if not (email_ok and password_ok):
        record_login_failure(client_ip)
        return {"ok": False, "error": "invalid_credentials"}
    session_token = issue_admin_session_token()
    if not session_token:
        return {"ok": False, "error": "login_not_configured"}
    return {"ok": True, "token": session_token, "expiresIn": ADMIN_SESSION_TOKEN_TTL_SECONDS}


def provider_webhook_authorized(headers):
    token = os.environ.get("MUNEA_PROVIDER_WEBHOOK_TOKEN") or ""
    if not token:
        return False, "provider_token_not_configured"
    supplied = headers.get("X-Munea-Provider-Token") or headers.get("x-munea-provider-token") or ""
    if not hmac.compare_digest(str(supplied), str(token)):
        return False, "invalid_provider_token"
    return True, None


def privileged_billing_write_authorized(headers, allow_provider=False):
    if not auth_required_mode():
        return True, None
    ok, code = admin_authorized(headers)
    if ok:
        return True, None
    if allow_provider:
        provider_ok, provider_code = provider_webhook_authorized(headers)
        if provider_ok:
            return True, None
        if code == "admin_token_not_configured":
            return False, provider_code
    return False, code


def privileged_actor_context(headers=None, allow_provider=False):
    headers = headers or {}
    admin_ok, _ = admin_authorized(headers)
    if admin_ok:
        return {"actorType": "admin", "auth": "admin-token"}
    if allow_provider:
        provider_ok, _ = provider_webhook_authorized(headers)
        if provider_ok:
            return {"actorType": "provider", "auth": "provider-webhook"}
    if not auth_required_mode():
        return {"actorType": "local-prototype", "auth": "none"}
    return {"actorType": "unknown", "auth": "unverified"}


def default_audit_events_store():
    return {"schemaVersion": 1, "events": [], "updatedAt": utc_now()}


def load_audit_events(limit=100):
    limit = max(1, min(500, int(limit or 100)))
    backend = data_backend()
    fallback_reason = "primary_disabled" if not backend.enabled() else "primary_unavailable"
    try:
        remote_events = backend.load_audit_events(limit=limit)
        if remote_events is not None:
            normalized_remote = [normalize_audit_event(event) for event in remote_events][:limit]
            record_admin_data_source(
                "audit_events",
                "supabase",
                record_count=len(normalized_remote),
                data_as_of=latest_record_timestamp(remote_events[:limit]),
            )
            return normalized_remote
    except Exception as e:
        log_fallback_exception("load audit events from Supabase", e)
    store = read_json_file(AUDIT_EVENTS_STORE_PATH, default_audit_events_store())
    raw_events = store.get("events", []) if isinstance(store, dict) else []
    events = [normalize_audit_event(event) for event in raw_events]
    events = events[:limit]
    record_admin_data_source(
        "audit_events",
        "json",
        record_count=len(events),
        data_as_of=latest_record_timestamp(raw_events[:limit]),
        authority="fallback",
        degraded=True,
        degradation_reason=fallback_reason,
    )
    return events


def normalize_audit_event(event=None):
    event = event or {}
    return {
        "id": event.get("id") or f"audit_{int(time.time() * 1000)}",
        "accountId": event.get("accountId") or event.get("account_id") or "local-demo-account",
        "actorUserId": event.get("actorUserId") or event.get("actor_user_id"),
        "eventType": str(event.get("eventType") or event.get("event_type") or "unknown_event")[:80],
        "targetTable": event.get("targetTable") or event.get("target_table"),
        "targetId": event.get("targetId") or event.get("target_id"),
        "details": event.get("details") or {},
        "createdAt": event.get("createdAt") or event.get("created_at") or utc_now(),
    }


def append_audit_event(event=None):
    normalized = normalize_audit_event(event)
    try:
        remote_event = data_backend().append_audit_event(normalized)
        if remote_event:
            return normalize_audit_event(remote_event)
    except Exception as e:
        log_fallback_exception("append audit event to Supabase", e)
    store = read_json_file(AUDIT_EVENTS_STORE_PATH, default_audit_events_store())
    events = [normalize_audit_event(e) for e in store.get("events", [])]
    events.insert(0, normalized)
    store = {"schemaVersion": 1, "events": events[:1000], "updatedAt": utc_now()}
    write_json_file(AUDIT_EVENTS_STORE_PATH, store)
    return normalized


# 機構端專區的稽核（誰看過誰的週摘要、同意開關、開人員、異常提醒的發出與判定）寫進同一張 audit_events，
# 但走專用的嚴格寫入口（帳號欄空值、不綁請求身分、寫不進就丟錯）。sink 的定義在下面，這裡先占位，
# 定義完立刻換上（見 append_org_audit_event_strict 之後那一行）。
org_api.set_audit_sink(append_audit_event)


# 同意／撤回是家人自己按的：這兩種留在家人自己的帳號底下（他「下載我的資料」要看得到自己按過什麼）。
# 其餘機構端紀錄（判定、備註、誰看過誰、人員啟用、設定、匯出）帳號欄一律空值。
ORG_FAMILY_OWNED_EVENTS = ("org_consent_granted", "org_consent_revoked")


def _org_audit_backend():
    """機構端稽核用的雲端連線：刻意不綁這次請求的登入身分（測試可換掉這一支）。"""
    return supabase_adapter.make_adapter(identity=None)


def append_org_audit_event_strict(event=None):
    """機構端稽核專用寫入口（2026-11-18 · #713 信任關卡）。三件事跟一般的 append_audit_event 不同：
    ① 帳號欄一律空值：家人用自己的登入讀得到自己帳號底下的稽核紀錄（001 的讀取規則），
       機構的判定與備註、誰看過誰的週摘要都不能掛在任何家庭帳號底下。
    ② 不綁這次請求的登入身分：照護人員如果也用同一個帳號開過 App，請求會被綁成他自己家。
    ③ 雲端開著卻寫失敗就往外丟——不退本機暫存檔假裝成功（Cloud Run 每台機器的暫存檔各自獨立、重建就消失），
       「寫不進就不算數」才真的成立。雲端沒開（本機開發、測試）才寫本機稽核本子。"""
    normalized = normalize_audit_event(event)
    backend = _org_audit_backend()
    if backend.enabled():
        keep = normalized.get("eventType") in ORG_FAMILY_OWNED_EVENTS
        return normalize_audit_event(backend.append_org_audit_event(normalized, keep_account=keep))
    if str(os.environ.get("MUNEA_DATABASE_PROVIDER") or "").strip().lower() == "supabase":
        # 設定說要用雲端、雲端卻沒啟用（例如有人把示範帳號那兩個環境變數清掉）：不准無聲退回本機檔
        raise RuntimeError("org audit requires the cloud database but it is not enabled")
    store = read_json_file(AUDIT_EVENTS_STORE_PATH, default_audit_events_store())
    events = [normalize_audit_event(e) for e in store.get("events", [])]
    events.insert(0, {**normalized, "accountId": None})
    write_json_file(AUDIT_EVENTS_STORE_PATH, {"schemaVersion": 1, "events": events[:1000], "updatedAt": utc_now()})
    return normalized


def load_org_audit_events(client_id, since_iso, event_types):
    """機構端異常提醒匣（org_alerts）讀「發出／判定」等紀錄：雲端優先；雲端開著卻讀失敗就往外丟（整頁顯示暫時無法使用），
    雲端沒開才讀本機稽核本子。不綁這次請求的登入身分。"""
    types = tuple(event_types or ())
    backend = _org_audit_backend()
    try:
        remote = backend.load_org_audit_events(client_id, types, since_iso=since_iso)
        if remote is not None:
            return [normalize_audit_event(e) for e in remote]
    except Exception as e:
        if backend.enabled():
            raise
        log_fallback_exception("load org audit events from Supabase", e)
    store = read_json_file(AUDIT_EVENTS_STORE_PATH, default_audit_events_store())
    rows = [normalize_audit_event(e) for e in (store.get("events", []) if isinstance(store, dict) else [])]
    return [
        e for e in rows
        if e.get("eventType") in types
        and str((e.get("details") or {}).get("clientId") or "") == str(client_id)
        and str(e.get("createdAt") or "") >= str(since_iso or "")
    ]


org_alerts.set_event_loader(load_org_audit_events)
org_api.set_audit_sink(append_org_audit_event_strict)


def admin_audit_events_summary(data=None):
    data = data or {}
    limit = max(1, min(200, int(data.get("limit") or 50)))
    event_type = data.get("eventType") or data.get("event_type")
    actor_type = data.get("actorType") or data.get("actor_type")
    target_table = data.get("targetTable") or data.get("target_table")
    events = load_audit_events(limit=500)
    if event_type:
        events = [event for event in events if event.get("eventType") == event_type]
    if target_table:
        events = [event for event in events if event.get("targetTable") == target_table]
    if actor_type:
        events = [
            event for event in events
            if (event.get("details") or {}).get("actorType") == actor_type
        ]
    events = sorted(events, key=lambda event: event.get("createdAt") or "", reverse=True)
    type_counts = {}
    actor_counts = {}
    target_counts = {}
    for event in events:
        event_name = event.get("eventType") or "unknown_event"
        actor_name = (event.get("details") or {}).get("actorType") or "unknown"
        target_name = event.get("targetTable") or "unknown"
        type_counts[event_name] = type_counts.get(event_name, 0) + 1
        actor_counts[actor_name] = actor_counts.get(actor_name, 0) + 1
        target_counts[target_name] = target_counts.get(target_name, 0) + 1
    recent = [
        {
            "id": event.get("id"),
            "accountId": event.get("accountId"),
            "actorUserId": event.get("actorUserId"),
            "eventType": event.get("eventType"),
            "targetTable": event.get("targetTable"),
            "targetId": event.get("targetId"),
            "details": event.get("details") or {},
            "createdAt": event.get("createdAt"),
        }
        for event in events[:limit]
    ]
    return {
        "ok": True,
        "count": len(events),
        "filters": {
            "eventType": event_type,
            "actorType": actor_type,
            "targetTable": target_table,
            "limit": limit,
        },
        "totals": {
            "byEventType": dict(sorted(type_counts.items())),
            "byActorType": dict(sorted(actor_counts.items())),
            "byTargetTable": dict(sorted(target_counts.items())),
        },
        "recent": recent,
        "privacy": {
            "surface": "admin_audit_event_review",
            "rawTranscriptRecords": 0,
        },
        "backend": data_backend_status(),
    }


# ── 企業席次（B2B）後台接口：企業席次·後台管理與月結 需求單 3.6 ──
# 資料層／狀態機／三條鐵律都在 engine/enterprise_seats.py，這裡只是接口層：
# 驗證管理權杖、解析請求、呼叫資料層、包成既有 admin 接口慣用的 {"ok": true, ...} 格式。
# 請款單相關端點（/admin/enterprise/invoices、invoice/mark-sent、invoice/mark-paid、
# monthly-close）不在這裡實作——那是 engine/enterprise_billing.py 的責任範圍。

def enterprise_clients_response(data=None):
    """3.6 /admin/enterprise/clients：企業客戶列表。"""
    data = data or {}
    clients = enterprise_seats.clients_overview(query=data.get("query"), status=data.get("status"))
    totals = {"issued": 0, "redeemed": 0, "unused": 0, "released": 0}
    for client in clients:
        for key in totals:
            totals[key] += int((client.get("codes") or {}).get(key) or 0)
    try:
        recent = enterprise_seats.recent_code_redemptions(clients)
    except Exception as exc:
        log_fallback_exception("recent enterprise code redemptions", exc)
        recent = []
    return {"ok": True, "clients": clients, "count": len(clients),
            "codesOverview": {"totals": totals, "recentRedemptions": recent}}


def enterprise_client_save_response(data=None):
    """3.6 /admin/enterprise/client/save：新建／編輯公司（2.1 全部欄位）。
    有帶 id 時視為部分更新——先讀現有資料，用請求帶的欄位覆蓋後再整列存回
   （upsert_client 本身是整列覆寫語意，見 enterprise_seats.py 的註解）。"""
    data = data or {}
    client_id = str(data.get("id") or "").strip()
    if client_id:
        existing = enterprise_seats.get_client(client_id)
        if not existing:
            return {"ok": False, "error": {"code": "enterprise_client_not_found"}}
        merged = {**existing, **data, "id": client_id}
    else:
        merged = data
    try:
        client = enterprise_seats.upsert_client(merged)
    except Exception as exc:
        log_fallback_exception("save enterprise client", exc)
        return {"ok": False, "error": {"code": "enterprise_client_save_failed"}}
    return {"ok": True, "client": client, "created": not bool(client_id)}


def enterprise_client_detail_response(data=None):
    """3.6 /admin/enterprise/client/detail：公司資料＋席次明細＋收款紀錄＋可下載的
    月報／請款單清單（需求單 3.5「單一公司」畫面最後一塊：2026-07-20 三次需求接通）。
    reports 清單失敗不能讓整頁明細掛掉（下載是加分項、不是這支接口的主要用途），
    這裡單獨包一層 try/except，壞掉時回空清單，前端會顯示『還沒有可下載的文件』。"""
    data = data or {}
    client_id = str(data.get("clientId") or data.get("client_id") or data.get("id") or "").strip()
    if not client_id:
        return {"ok": False, "error": {"code": "client_id_required"}}
    detail = enterprise_seats.client_detail(client_id)
    if not detail:
        return {"ok": False, "error": {"code": "enterprise_client_not_found"}}
    detail = dict(detail)
    try:
        detail["reports"] = enterprise_billing.list_downloadable_documents(client_id, detail.get("client"))
    except Exception as exc:
        log_fallback_exception(f"list downloadable documents for enterprise client {client_id}", exc)
        detail["reports"] = []
    return {"ok": True, **detail}


def _enterprise_import_rows_from_request(data):
    """/import-preview 與 /import-commit 共用：接受已解析好的 rows，或原始 csv 文字。"""
    rows = data.get("rows")
    if isinstance(rows, list):
        return rows
    csv_text = data.get("csv") or data.get("csvText") or data.get("csv_text")
    if csv_text:
        return enterprise_seats.parse_seat_import_csv(csv_text)
    return []


def enterprise_seats_import_preview_response(data=None):
    """3.6 /admin/enterprise/seats/import-preview：唯讀五分類預檢。"""
    data = data or {}
    client_id = str(data.get("clientId") or data.get("client_id") or "").strip()
    if not client_id:
        return {"ok": False, "error": {"code": "client_id_required"}}
    rows = _enterprise_import_rows_from_request(data)
    try:
        preview = enterprise_seats.import_preview(client_id, rows)
    except ValueError as exc:
        return {"ok": False, "error": {"code": str(exc)}}
    return {"ok": True, **preview}


def enterprise_seats_import_commit_response(data=None):
    """3.6 /admin/enterprise/seats/import-commit：真正寫入名單。"""
    data = data or {}
    client_id = str(data.get("clientId") or data.get("client_id") or "").strip()
    if not client_id:
        return {"ok": False, "error": {"code": "client_id_required"}}
    rows = _enterprise_import_rows_from_request(data)
    confirm_over_quota = bool(data.get("confirmOverQuota") or data.get("confirm_over_quota"))
    try:
        result = enterprise_seats.import_commit(
            client_id, rows, actor="admin", confirm_over_quota=confirm_over_quota,
        )
    except ValueError as exc:
        return {"ok": False, "error": {"code": str(exc)}}
    return {"ok": True, **result}


def enterprise_seats_export_response(data=None):
    """3.6 /admin/enterprise/seats/export：匯出範本或現有席次（CSV 文字包在 JSON 裡，
    跟本專案其餘接口一律走 JSON 回應的慣例一致；前端自行組 Blob 下載）。"""
    data = data or {}
    if bool(data.get("template")):
        csv_text = enterprise_seats.build_seat_import_template_csv()
        return {"ok": True, "csv": csv_text, "filename": "enterprise_seat_import_template.csv"}
    client_id = data.get("clientId") or data.get("client_id")
    status = data.get("status")
    csv_text = enterprise_seats.build_seat_export_csv(client_id=client_id, status=status)
    filename = f"enterprise_seats_{client_id or 'all'}.csv"
    return {"ok": True, "csv": csv_text, "filename": filename}


def enterprise_seats_grant_response(data=None):
    """3.6 /admin/enterprise/seats/grant：批次授予。未付款則拒絕，回傳被擋原因
   （鐵律 2、3 都在 enterprise_seats.grant_enterprise_membership 內強制，這裡不重複判斷）。"""
    data = data or {}
    seat_ids = data.get("seatIds") or data.get("seat_ids")
    if not seat_ids and data.get("seatId"):
        seat_ids = [data.get("seatId")]
    if not isinstance(seat_ids, list) or not seat_ids:
        return {"ok": False, "error": {"code": "seat_ids_required"}}
    result = enterprise_seats.batch_grant_enterprise_membership(seat_ids, actor="admin", reason="admin_batch_grant")
    return {"ok": True, **result}



def _public_code_seat(seat):
    """後台畫面要的席次欄位（含開通碼——只有帶管理鑰匙的後台拿得到）。"""
    seat = seat or {}
    return {
        "id": seat.get("id"), "status": seat.get("status"),
        "redeemCode": seat.get("redeemCode"),
        "redeemCodeDisplay": enterprise_seats.format_redeem_code(seat.get("redeemCode")),
        "memberName": seat.get("memberName"), "memberPhone": seat.get("memberPhone"),
        "notes": seat.get("notes"),
    }


def enterprise_seats_create_codes_response(data=None):
    """/admin/enterprise/seats/create-codes：幫一家機構產生一批開通碼（每席一組）。
    rows＝名冊（name／phone／note 都選填）或 count＝只要 N 組空白的碼。
    超過合約席次上限時不建、回 overQuota，畫面二次確認後帶 confirmOverQuota 再送一次。"""
    data = data or {}
    client_id = str(data.get("clientId") or data.get("client_id") or "").strip()
    if not client_id:
        return {"ok": False, "error": {"code": "client_id_required"}}
    rows = data.get("rows") if isinstance(data.get("rows"), list) else None
    confirm_over_quota = bool(data.get("confirmOverQuota") or data.get("confirm_over_quota"))
    try:
        result = enterprise_seats.create_code_seats(
            client_id, rows=rows, count=data.get("count"), confirm_over_quota=confirm_over_quota,
        )
    except ValueError as exc:
        return {"ok": False, "error": {"code": str(exc)}}
    if result.get("overQuota"):
        return {"ok": False, "error": {"code": "over_quota", **result["overQuota"]}}
    failed = result.get("failed") or []
    if failed and not result.get("created"):
        # 一席都沒建成：最常見是資料庫還沒套用 033（email 欄位仍是必填）。把原因講清楚。
        return {"ok": False, "error": {"code": "code_seat_create_failed", "detail": str(failed[0].get("error") or "")[:300]}}
    return {
        "ok": True,
        "seats": [_public_code_seat(s) for s in result.get("created") or []],
        "failedCount": len(failed),
        "summary": result.get("summary") or {},
    }


# App 端看得到的兌換失敗原因：只有這幾種，其餘一律收斂成 redeem_failed（不把內部錯誤字串丟給前端）。
SEAT_CODE_PUBLIC_ERRORS = {
    "invalid_code_format", "code_not_found", "code_already_used", "code_expired", "already_has_seat",
}
# 這幾種算「猜錯」：累計到門檻就暫時擋。already_has_seat 不算——那是碼對了、人已經有席次。
SEAT_CODE_COUNTED_FAILURES = {"invalid_code_format", "code_not_found", "code_already_used", "code_expired"}


def enterprise_redeem_code_response(data=None, client_ip=None, actor=None):
    """/enterprise/redeem-code：使用者登入後輸入機構給的開通碼，把席次綁到自己的帳號。
    身分一律取自驗證過的登入證（actor），不收請求內容裡的 accountId——誰登入就是幫誰開。
    回 result：activated（已開通）／registered（已登記、機構入帳後生效）／waiting（個人方案較高、到期後接手）。"""
    data = data or {}
    backend, actor_error = family_actor_backend(actor)
    if actor_error:
        return {"ok": False, "error": {"code": actor_error}}
    account_id = str(getattr(backend, "account_id", "") or "")
    if not account_id:
        return {"ok": False, "error": {"code": "account_required"}}
    limiter_keys = [f"user:{backend.auth_user_id}", f"ip:{client_ip}" if client_ip else None]
    if seat_code_rate_limited(limiter_keys):
        return {"ok": False, "error": {"code": "too_many_attempts", "retryAfterSeconds": SEAT_CODE_FAIL_WINDOW}}
    try:
        outcome = enterprise_seats.redeem_seat_code(data.get("code"), account_id, actor="member")
    except ValueError as exc:
        code = str(exc)
        if code in SEAT_CODE_COUNTED_FAILURES:
            record_seat_code_failure(limiter_keys)
        return {"ok": False, "error": {"code": code if code in SEAT_CODE_PUBLIC_ERRORS else "redeem_failed"}}
    seat, client = outcome.get("seat") or {}, outcome.get("client") or {}
    if not outcome.get("alreadyYours"):
        append_audit_event({
            "eventType": "enterprise_seat_code_redeemed",
            "targetTable": "enterprise_seats",
            "targetId": seat.get("id"),
            # 不記開通碼本身（紀錄外流就等於碼外流）；記是哪一席、哪家、結果。
            "details": {"accountId": account_id, "enterpriseClientId": client.get("id"),
                        "result": outcome.get("result"), "grantBlockedBy": outcome.get("grantBlockedBy")},
        })
    return {
        "ok": True,
        "result": outcome.get("result"),
        "alreadyYours": bool(outcome.get("alreadyYours")),
        "organizationName": client.get("name") or "",
        "planTier": client.get("planTier") or "",
        "waitingUntil": seat.get("waitingUntil"),
    }


# ── 請款單／月結四條接口（需求單 3.6 最後一批）──
# 薄薄一層：路由與參數驗證在這裡，計費／請款單產出／月報產出全部呼叫
# engine/enterprise_billing.py 既有的公開函式，不重寫一份計費邏輯。

def enterprise_seats_sweep_response(data=None):
    """/admin/enterprise/seats/sweep：席次到期自動處理（2026-07-30 Edward
    「到期自動會轉會員身分」）。三件事一起巡：合約到期的進 30 天緩衝期、緩衝期跑完的
    釋出並收回會員資格、等待中的席次到了個人訂閱到期日換企業接手。

    預設乾跑，跟 60 天閒置清除同一個規矩——沒明講 dryRun=false 就只出報告不動資料。
    也可以用環境變數 MUNEA_ENTERPRISE_SWEEP_DRY_RUN=0 讓定時任務不必每次帶參數。
    """
    data = data or {}
    if data.get("dryRun") is not None or data.get("dry_run") is not None:
        raw = data.get("dryRun") if data.get("dryRun") is not None else data.get("dry_run")
        dry_run = truthy(raw)
    else:
        env = str(os.environ.get("MUNEA_ENTERPRISE_SWEEP_DRY_RUN") or "").strip().lower()
        dry_run = env not in {"0", "false", "no", "off"}
    result = enterprise_seats.sweep_seat_lifecycle(
        dry_run=dry_run, actor=str(data.get("actor") or "admin"), now=data.get("now"))
    return {"ok": True, **result}


def admin_enterprise_portal_issue_link_response(data=None):
    """/admin/enterprise/portal/issue-link：產生一條給機構窗口的專屬連結（C1 · P0-5）。

    只有我們的管理員能產。連結裡的簽章綁死組織代號與到期日——改一個字就對不上，
    所以窗口永遠只看得到自己那一家。預設 30 天到期，最長 180 天。
    """
    data = data or {}
    client_id = str(data.get("clientId") or data.get("client_id") or "").strip()
    if not client_id:
        return {"ok": False, "error": "client_id_required"}
    client = enterprise_seats.get_client(client_id)
    if not client:
        return {"ok": False, "error": "client_not_found"}

    ttl = data.get("ttlDays") if data.get("ttlDays") is not None else data.get("ttl_days")
    try:
        token = org_portal.issue_portal_token(client_id, ttl_days=ttl)
        claims = org_portal.verify_portal_token(token)
    except org_portal.PortalTokenError as exc:
        return {"ok": False, "error": exc.code}

    base = str(
        data.get("baseUrl")
        or data.get("base_url")
        or os.environ.get("MUNEA_ORG_PORTAL_BASE_URL")
        or ""
    ).strip()
    return {
        "ok": True,
        "clientId": client_id,
        "clientName": client.get("name") or "",
        "url": org_portal.build_portal_link(base, token),
        "expiresAt": claims["expiresAt"],
    }


def org_portal_summary_response(data=None):
    """/enterprise/portal/summary：機構窗口帶著連結進來看自己的彙總（C1 · P0-5）。

    只讀、只給匿名數字，整條路上沒有任何寫入。驗不過一律回同一種說法，
    不告訴對方是「簽章錯」還是「這家不存在」——那會變成試探組織代號的工具。
    """
    data = data or {}
    token = str(data.get("token") or data.get("t") or "").strip()
    try:
        claims = org_portal.verify_portal_token(token)
        summary = org_portal.build_portal_summary(claims["clientId"])
    except org_portal.PortalTokenError as exc:
        # 只有「過期」值得單獨講，因為窗口看到就知道要回頭跟我們要新連結。
        code = "token_expired" if exc.code == "token_expired" else "invalid_token"
        return {"ok": False, "error": code}
    # PortalPrivacyError 故意不接：彙總裡混進個資是程式的錯，寧可整支炸掉也不能送出去。
    return {"ok": True, "expiresAt": claims["expiresAt"], **summary}


def org_portal_report_response(query_string=""):
    """GET /enterprise/portal/report?t=<憑證>&id=<月報代號>：機構窗口下載自己那一家的 ESG 月報。

    回 (status, content_type, body)。跟 summary 同一張憑證、同一套規矩：
    · 沒憑證／簽章不對／過期 → 401，而且不說是哪一關沒過（過期除外，窗口要知道去要新連結）
    · 憑證是 A 家、月報是 B 家 → 404，跟「這份不存在」長得一模一樣，不透露 B 家有沒有月報
    · 月報本體是月結當下凍結存檔的 HTML（enterprise_reports.report_html），直接回原樣、
      不即時重算——跟後台下載同一份，窗口跟我們看到的是同一個版本
    """
    params = urllib.parse.parse_qs(query_string or "", keep_blank_values=False)
    token = (params.get("t") or params.get("token") or [""])[0]
    report_id = (params.get("id") or params.get("report") or [""])[0]
    try:
        claims = org_portal.verify_portal_token(token)
    except org_portal.PortalTokenError as exc:
        code = "token_expired" if exc.code == "token_expired" else "invalid_token"
        body = json.dumps({"ok": False, "error": code}, ensure_ascii=False).encode("utf-8")
        return 401, "application/json; charset=utf-8", body
    report = org_portal.lookup_report_for_client(claims["clientId"], report_id)
    html = (report or {}).get("reportHtml") if report else None
    if not html:
        body = json.dumps({"ok": False, "error": "report_not_found"}, ensure_ascii=False).encode("utf-8")
        return 404, "application/json; charset=utf-8", body
    return 200, "text/html; charset=utf-8", str(html).encode("utf-8")


def enterprise_invoices_response(data=None):
    """3.6 /admin/enterprise/invoices：請款單列表，含狀態、逾期天數、累計欠款。"""
    data = data or {}
    client_id = data.get("clientId") or data.get("client_id")
    status = data.get("status")
    limit = data.get("limit")
    invoices = enterprise_billing.list_invoices(client_id=client_id, status=status, limit=limit or 500)
    enriched = [
        {**inv, "overdueDays": enterprise_billing.compute_overdue_days(inv)}
        for inv in invoices
    ]
    return {
        "ok": True,
        "invoices": enriched,
        "count": len(enriched),
        "outstandingTwd": enterprise_billing.compute_outstanding_total(invoices),
    }


def enterprise_invoice_mark_sent_response(data=None):
    """3.6 /admin/enterprise/invoice/mark-sent：標記已寄出（記 sent_at），同時是需求單
    4.2「產出後狀態為 draft，由我們人工確認後才轉 issued」的那個人工放行動作——
    3.6 接口清單沒有另外列一個「轉 issued」端點，這裡一併做，狀態流才走得通。

    2026-07-20 三次需求：這一刻也是請款單 HTML 的凍結時機——draft 階段
    render_invoice_html() 一直即時讀最新開票／收款設定，但一旦按下「已寄出」，
    當下畫面就此凍結存進 invoiceHtmlSnapshot；之後不管收款設定再怎麼改，這張已經
    寄出去的單重新下載時，看到的都是「當初真的印給客戶的那個版本」（見
    enterprise_billing.get_invoice_html() 的完整決策理由）。找不到公司資料（理論上
    不會發生，僅防呆）就不寫快照，下載時會退回即時重繪，不讓整個標記動作因此失敗。"""
    data = data or {}
    invoice_id = str(data.get("invoiceId") or data.get("invoice_id") or "").strip()
    if not invoice_id:
        return {"ok": False, "error": {"code": "invoice_id_required"}}
    invoice = enterprise_billing.get_invoice(invoice_id)
    if not invoice:
        return {"ok": False, "error": {"code": "enterprise_invoice_not_found"}}
    if invoice.get("status") != "draft":
        return {"ok": False, "error": {"code": "invoice_not_in_draft_status", "currentStatus": invoice.get("status")}}
    updated = dict(invoice)
    updated["status"] = "issued"
    updated["sentAt"] = data.get("sentAt") or data.get("sent_at") or utc_now()
    client = enterprise_seats.get_client(invoice.get("enterpriseClientId"))
    if client:
        try:
            updated["invoiceHtmlSnapshot"] = enterprise_billing.render_invoice_html(updated, client)
        except Exception as exc:
            log_fallback_exception(f"freeze invoice html snapshot for {invoice_id}", exc)
    saved = enterprise_billing.save_invoice(updated)
    return {"ok": True, "invoice": saved}


def enterprise_invoice_mark_paid_response(data=None):
    """3.6 /admin/enterprise/invoice/mark-paid：已入帳＝開通開關（需求單 5.1）。
    填 paid_at／paid_amount_twd／payment_note；成功之後
    enterprise_seats.assert_client_has_paid_invoice() 讀到 status=paid（或 invoiced）
    才會放行 grant——這裡跟那邊認定的「已付款」狀態一致，不是各自定義一套。
    若同時帶 invoiceNumber（發票已開立），狀態直接落到 invoiced，因為 3.6 接口清單
    沒有另外列一個「轉 invoiced」端點，比照 mark-sent 的同一個道理一併處理。"""
    data = data or {}
    invoice_id = str(data.get("invoiceId") or data.get("invoice_id") or "").strip()
    if not invoice_id:
        return {"ok": False, "error": {"code": "invoice_id_required"}}
    invoice = enterprise_billing.get_invoice(invoice_id)
    if not invoice:
        return {"ok": False, "error": {"code": "enterprise_invoice_not_found"}}
    if invoice.get("status") != "issued":
        return {"ok": False, "error": {"code": "invoice_not_in_issued_status", "currentStatus": invoice.get("status")}}
    paid_amount = data.get("paidAmountTwd")
    if paid_amount is None:
        paid_amount = data.get("paid_amount_twd")
    updated = dict(invoice)
    updated["paidAt"] = data.get("paidAt") or data.get("paid_at") or utc_now()
    updated["paidAmountTwd"] = paid_amount if paid_amount is not None else invoice.get("totalTwd")
    updated["paymentNote"] = data.get("paymentNote") or data.get("payment_note")
    invoice_number = data.get("invoiceNumber") or data.get("invoice_number")
    if invoice_number:
        updated["invoiceNumber"] = invoice_number
        updated["invoiceIssuedAt"] = data.get("invoiceIssuedAt") or data.get("invoice_issued_at") or utc_now()
        updated["status"] = "invoiced"
    else:
        updated["status"] = "paid"
    saved = enterprise_billing.save_invoice(updated)
    return {"ok": True, "invoice": saved}


def enterprise_monthly_close_response(data=None):
    """3.6 /admin/enterprise/monthly-close：跑月結，產出請款單(draft)＋月報。
    逾期 7 天以上的公司不產月報——enterprise_billing.run_monthly_close_for_client()
    內部已經接住 ClientOverdueBlockedError、換成 reportBlocked 欄位回傳，這裡不重複判斷；
    另外逐家客戶包一層 try/except，任何其他非預期例外也只影響那一家，不讓整批月結中斷。"""
    data = data or {}
    try:
        period_start, period_end = enterprise_billing.resolve_billing_period(
            year=data.get("year"), month=data.get("month"),
        )
    except (TypeError, ValueError):
        return {"ok": False, "error": {"code": "invalid_billing_period"}}

    client_id = data.get("clientId") or data.get("client_id")
    if client_id:
        client = enterprise_seats.get_client(client_id)
        if not client:
            return {"ok": False, "error": {"code": "enterprise_client_not_found"}}
        clients = [client]
    else:
        clients = enterprise_seats.list_clients()

    persist_invoice = data.get("persistInvoice")
    persist_invoice = True if persist_invoice is None else bool(persist_invoice)

    results = []
    for client in clients:
        cid = client.get("id")
        try:
            seats = enterprise_seats.list_seats(client_id=cid)
            outcome = enterprise_billing.run_monthly_close_for_client(
                client, seats, period_start, period_end, persist_invoice=persist_invoice,
            )
            invoice = outcome.get("invoice") or {}
            report = outcome.get("report")
            results.append({
                "clientId": cid,
                "clientName": client.get("name"),
                "ok": True,
                "invoice": invoice,
                "invoiceHtml": enterprise_billing.render_invoice_html(invoice, client),
                "reportBlocked": outcome.get("reportBlocked"),
                "report": report,
                "reportHtml": enterprise_billing.render_esg_report_html(report) if report else None,
            })
        except Exception as exc:
            log_fallback_exception(f"monthly close for enterprise client {cid}", exc)
            results.append({"clientId": cid, "clientName": client.get("name"), "ok": False, "error": str(exc)})

    return {
        "ok": True,
        "period": {"start": period_start.isoformat(), "end": period_end.isoformat()},
        "results": results,
        "summary": {
            "total": len(results),
            "succeeded": sum(1 for r in results if r.get("ok")),
            "reportBlocked": sum(1 for r in results if r.get("reportBlocked")),
            "failed": sum(1 for r in results if not r.get("ok")),
        },
    }



# ── 開票／收款設定（單列表 · 2026-07-20 二次需求）──
# 一樣是薄薄一層：實際讀寫在 enterprise_seats.get_billing_settings()／
# save_billing_settings()，這裡只做參數解析與回應包裝。

def enterprise_billing_settings_response(data=None):
    """/admin/enterprise/billing-settings：讀開票／收款設定。
    isConfigured=false 時前端／enterprise_billing.py 產請款單都要顯示明顯提示，
    不能靜默印出空白（settings 各欄位本身可能是 None，那是正常狀態，不是錯誤）。"""
    settings = enterprise_seats.get_billing_settings()
    return {
        "ok": True,
        "settings": settings,
        "isConfigured": enterprise_seats.is_billing_settings_configured(settings),
    }


def enterprise_billing_settings_save_response(data=None, actor="admin"):
    """/admin/enterprise/billing-settings/save：存開票／收款設定。改收款帳號是敏感動作，
    audit_events 由呼叫端（do_POST 路由層）負責寫，見對應的 elif 區塊
   （只記遮罩後的帳號末四碼，不把完整帳號複製進 audit_events）。"""
    data = data or {}
    payload = data.get("settings") if isinstance(data.get("settings"), dict) else data
    saved = enterprise_seats.save_billing_settings(payload, updated_by=actor)
    return {
        "ok": True,
        "settings": saved,
        "isConfigured": enterprise_seats.is_billing_settings_configured(saved),
    }

def default_billing_store():
    return {
        "schemaVersion": 1,
        "accountId": "local-demo-account",
        "platform": "ios",
        "provider": "storekit2-or-revenuecat",
        "activePlan": "free",
        "subscription": {
            "status": "inactive",
            "productId": None,
            "originalTransactionId": None,
            "expiresAt": None,
            "willRenew": False,
            "lastVerifiedAt": None,
        },
        "entitlements": {
            "voiceCompanion": True,
            "familyDashboard": True,
            "routineReminders": True,
            "realtimeAvatar": True,
            # 2026-11-26 Edward：沒有天數概念——註冊送一次 5 分鐘，用完就訂閱或加買（credit_allowance.py）。
            "signupTrialCredits": credit_allowance.DEFAULT_FREE_ONCE_MINUTES,
            "freeOnceMinutes": credit_allowance.DEFAULT_FREE_ONCE_MINUTES,
            "creditMinutes": 1,
            "premiumAvatarMinutesMonthly": 0,
            # Edward 2026-07-31：免費也給 1 位家人（本人＋1＝2）。原本免費＝只有自己、
            # 而且邀請與加入都是 False，等於免費版根本沒有家庭圈，那個分頁永遠是空的。
            # 付費牆在點數（免費只有一次 5 分鐘），不在人數；滿 2 位照樣提示升級。
            # 邀請與加入要一起開：只開邀請的話，免費 A 邀免費 B，B 會被擋在門外＝邀請沒人接得到。
            "familyMembersMax": 2,
            "familyCircleInvite": True,
            "familyCircleJoin": True,
        },
        "usageLedger": {
            "period": time.strftime("%Y-%m"),
            "voiceMinutesUsed": 0,
            "avatarMinutesUsed": 0,
        },
        "serverVerificationRequired": True,
        "updatedAt": utc_now(),
    }


def default_credits_store():
    return {
        "schemaVersion": 1,
        "accountId": "local-demo-account",
        "personId": PRIMARY_CARE_RECIPIENT_ID,
        "currencyCode": "MUNEA_CREDIT",
        "wallets": [
            {
                "id": "wallet_included_monthly",
                "type": "included_monthly",
                "period": time.strftime("%Y-%m"),
                "balance": 0,
                "expiresAt": None,
                "status": "active",
            },
            {
                "id": "wallet_purchased",
                "type": "purchased",
                "period": None,
                "balance": 0,
                "expiresAt": None,
                "status": "active",
            },
        ],
        "transactions": [],
        "ledger": [],
        "updatedAt": utc_now(),
    }


def normalize_credit_amount(value):
    try:
        amount = round(float(value or 0), 4)
    except Exception:
        amount = 0
    return max(0, min(amount, 1_000_000))


def add_calendar_months(value, months):
    """Move an aware datetime by calendar months without drifting off month-end."""
    month_index = value.year * 12 + value.month - 1 + int(months)
    year, month_zero = divmod(month_index, 12)
    month = month_zero + 1
    day = min(value.day, calendar.monthrange(year, month)[1])
    return value.replace(year=year, month=month, day=day)


def credit_period_window(anchor, now=None, subscription_expires_at=None):
    """Return the current monthly billing window anchored to the purchase date."""
    now = now or datetime.now(timezone.utc)
    if anchor.tzinfo is None:
        anchor = anchor.replace(tzinfo=timezone.utc)
    if now < anchor:
        start = anchor
        end = add_calendar_months(anchor, 1)
    else:
        offset = (now.year - anchor.year) * 12 + now.month - anchor.month
        start = add_calendar_months(anchor, offset)
        if start > now:
            offset -= 1
            start = add_calendar_months(anchor, offset)
        end = add_calendar_months(anchor, offset + 1)
    if subscription_expires_at and subscription_expires_at < end:
        end = subscription_expires_at
    return start, end


def credit_wallet_is_available(wallet, now=None):
    if wallet.get("status") != "active" or float(wallet.get("balance") or 0) <= 0:
        return False
    expires_at = wallet.get("expiresAt") or wallet.get("expires_at")
    if not expires_at:
        return True
    expires = parse_optional_iso_datetime(expires_at)
    return bool(expires and expires > (now or datetime.now(timezone.utc)))


def normalize_credit_wallet(data=None, wallet_type="purchased", period=None):
    data = data or {}
    wallet_type = data.get("type") or data.get("walletType") or data.get("wallet_type") or wallet_type
    wallet_type = wallet_type if wallet_type in ("included_monthly", "purchased", credit_allowance.FREE_WALLET_TYPE) else "purchased"
    if wallet_type == "included_monthly":
        period = data.get("period") or period or time.strftime("%Y-%m")
    else:
        period = data.get("period")
    wallet_id = data.get("id") or f"wallet_{wallet_type}" + (f"_{period}" if period else "")
    return {
        "id": str(wallet_id)[:80],
        "type": wallet_type,
        "period": period,
        "balance": normalize_credit_amount(data.get("balance")),
        "expiresAt": data.get("expiresAt") or data.get("expires_at"),
        "status": str(data.get("status") or "active"),
        **({"metadata": data["metadata"]} if isinstance(data.get("metadata"), dict) and data.get("metadata") else {}),
    }


def trim_credit_transactions(transactions, keep=500):
    """帳本太長時只丟最舊的扣分鐘紀錄；買過、發過、退過的一筆都不丟（防重複與購買紀錄要靠它）。"""
    transactions = list(transactions or [])
    return [tx for tx in transactions[:-keep] if tx.get("type") != "consume"] + transactions[-keep:]


def normalize_credits_store(data=None):
    base = default_credits_store()
    data = data or {}
    wallets = [normalize_credit_wallet(w) for w in data.get("wallets", []) if isinstance(w, dict)]
    wallet_keys = {(w["type"], w.get("period")) for w in wallets}
    for wallet in base["wallets"]:
        key = (wallet["type"], wallet.get("period"))
        if key not in wallet_keys and wallet["type"] not in {w["type"] for w in wallets if w["type"] == "purchased"}:
            wallets.append(wallet)
    if not any(w["type"] == "included_monthly" for w in wallets):
        wallets.append(base["wallets"][0])
    if not any(w["type"] == "purchased" for w in wallets):
        wallets.append(base["wallets"][1])
    return {
        "schemaVersion": int(data.get("schemaVersion") or data.get("schema_version") or 1),
        "accountId": str(data.get("accountId") or data.get("account_id") or base["accountId"]),
        "personId": str(data.get("personId") or data.get("person_id") or base["personId"]),
        "currencyCode": str(data.get("currencyCode") or data.get("currency_code") or base["currencyCode"]),
        "wallets": wallets,
        "transactions": trim_credit_transactions(data.get("transactions")),
        "ledger": list(data.get("ledger") or [])[-500:],
        "updatedAt": data.get("updatedAt") or data.get("updated_at") or utc_now(),
    }


def load_credits_store():
    backend = data_backend()
    read_failed = False
    fallback_reason = "primary_disabled" if not backend.enabled() else "primary_unavailable"
    try:
        remote_store = backend.load_credits_store()
        if remote_store:
            store = normalize_credits_store(remote_store)
            record_admin_data_source(
                "credits",
                "supabase",
                record_count=len(store.get("wallets") or []) + len(store.get("transactions") or []) + len(store.get("ledger") or []),
                data_as_of=remote_store.get("updatedAt") or remote_store.get("updated_at"),
            )
            return store
    except Exception as e:
        log_fallback_exception("load credits store from Supabase", e)
        read_failed = True
    raw_store = read_json_file(CREDITS_STORE_PATH, {})
    store = normalize_credits_store(raw_store)
    record_admin_data_source(
        "credits",
        "json",
        record_count=len(store.get("wallets") or []) + len(store.get("transactions") or []) + len(store.get("ledger") or []),
        data_as_of=(raw_store.get("updatedAt") or raw_store.get("updated_at")) if isinstance(raw_store, dict) else None,
        authority="fallback",
        degraded=True,
        degradation_reason=fallback_reason,
    )
    return {**store, "readFailed": True} if read_failed else store


def save_credits_store(data):
    store = normalize_credits_store({**(data or {}), "updatedAt": utc_now()})
    outcome = {}
    try:
        remote_store = data_backend().save_credits_store({**store, "unsaved": (data or {}).get("unsaved")})
        if remote_store:
            store = normalize_credits_store(remote_store)
            outcome["replayedKeys"] = remote_store.get("replayedKeys") or []
    except Exception as e:
        log_fallback_exception("save credits store to Supabase", e)
        outcome["writeFailed"] = True
    write_json_file(CREDITS_STORE_PATH, store)
    return {**store, **outcome}


class CreditLedgerUnavailable(RuntimeError):
    """雲端帳本現在查不到或寫不進：這筆不算入帳，請對方晚點再送。"""


CREDITS_WRITE_LOCK = threading.RLock()


def credit_write(handler):
    """動到分鐘帳的動作共用的外框。

    接雲端時靠資料庫的唯一鍵擋重複；沒接雲端（本機檔案）沒有唯一鍵，所以排隊一個一個做。
    帳本查不到或寫不進就回失敗，不能回成功——App 會把那筆購買結案，付的錢就對不回來了。
    """
    @functools.wraps(handler)
    def run(data):
        with contextlib.nullcontext() if data_backend().enabled() else CREDITS_WRITE_LOCK:
            try:
                return handler(data)
            except CreditLedgerUnavailable as e:
                return {"ok": False, "retryable": True, "error": {"code": str(e)}}
    return run


def load_credits_for_write():
    """要動帳之前讀帳本。雲端讀不到時，本機備份只能拿來看，不能拿來算該發多少、該扣多少。"""
    store = load_credits_store()
    if store.get("readFailed"):
        raise CreditLedgerUnavailable("credit_ledger_unavailable")
    return store


def commit_credits(store):
    """存帳，沒真的寫進去就丟錯。回 (最新帳本, 別的請求已經先記過的編號)。"""
    store = save_credits_store(store)
    replayed = store.pop("replayedKeys", None) or []
    if store.pop("writeFailed", False):
        raise CreditLedgerUnavailable("credit_ledger_unavailable")
    return store, replayed


def credit_replay(store, key):
    """這個編號入過帳就回當時的結果，沒有回 None。接雲端時直接用編號查，帳再多筆也查得到。"""
    if not key:
        return None
    key = str(key)[:160]
    backend = data_backend()
    if not backend.enabled():
        return credit_idempotency_response(store, key)
    try:
        matches = backend.find_credit_entries(key)
    except Exception as e:
        log_fallback_exception("look up credit entry", e)
        raise CreditLedgerUnavailable("credit_ledger_unavailable") from e
    return credit_replay_response(load_credits_store(), matches) if matches else None


def credit_wallet_summary(store):
    wallets = store.get("wallets") or []
    included = sum(float(w.get("balance") or 0) for w in wallets if w.get("type") == "included_monthly" and credit_wallet_is_available(w))
    purchased = sum(float(w.get("balance") or 0) for w in wallets if w.get("type") == "purchased" and credit_wallet_is_available(w))
    free = sum(float(w.get("balance") or 0) for w in wallets if w.get("type") == credit_allowance.FREE_WALLET_TYPE and credit_wallet_is_available(w))
    return {
        "includedMonthly": round(included, 4),
        "purchased": round(purchased, 4),
        "freeAllowance": round(free, 4),
        "total": round(included + purchased + free, 4),
        "currencyCode": store.get("currencyCode") or "MUNEA_CREDIT",
    }


def find_credit_wallet(store, wallet_type, period=None):
    wallets = store.setdefault("wallets", [])
    for wallet in wallets:
        if wallet.get("type") == wallet_type and wallet.get("status") == "active" and (wallet_type != "included_monthly" or wallet.get("period") == period):
            return wallet
    wallet = normalize_credit_wallet({"type": wallet_type, "period": period}, wallet_type=wallet_type, period=period)
    wallets.append(wallet)
    return wallet


def unsaved_credit_changes(store):
    """這次動了什麼：雲端存檔只寫這些，不拿整本舊帳蓋回去。"""
    return store.setdefault("unsaved", {"entries": [], "closedWalletIds": []})


def close_included_credit_wallets(store, *, except_period=None, reason="monthly_allowance_expired"):
    """Expire unused subscription allowance while preserving purchased credits."""
    changed = False
    for wallet in store.get("wallets") or []:
        if wallet.get("type") != "included_monthly" or wallet.get("status") != "active" or wallet.get("period") == except_period:
            continue
        remaining = float(wallet.get("balance") or 0)
        wallet["balance"] = 0
        wallet["status"] = "closed"
        unsaved_credit_changes(store)["closedWalletIds"].append(wallet.get("id"))
        changed = True
        if remaining > 0:
            append_credit_transaction(
                store,
                transaction_type="expire",
                wallet=wallet,
                amount=-remaining,
                source="system",
                reason=reason,
                idempotency_key=f"expire:{wallet.get('id')}:{wallet.get('period') or 'none'}",
            )
    return changed


def monthly_allowance_details(billing, now=None):
    """Derive the current monthly allowance for both monthly and annual plans."""
    billing = normalize_billing_store(billing)
    if subscription_expiry_reason(billing, now=now) or billing.get("activePlan") in (None, "", "free"):
        return None
    subscription = billing.get("subscription") or {}
    entitlements = billing.get("entitlements") or {}
    product_id = str(subscription.get("productId") or "")
    product = apple_store.PRODUCTS.get(product_id) or {}
    amount = normalize_credit_amount(entitlements.get("monthlyCredits") or product.get("monthlyPoints"))
    if amount <= 0:
        return None
    expires = parse_optional_iso_datetime(subscription.get("expiresAt"))
    if subscription.get("expiresAt") and expires is None:
        return None
    anchor_value = entitlements.get("monthlyCreditAnchorAt") or subscription.get("originalPurchaseDate") or subscription.get("purchaseDate")
    anchor = parse_optional_iso_datetime(anchor_value)
    if anchor is None and expires:
        anchor = add_calendar_months(expires, -12 if product_id.endswith(".yearly") else -1)
    if anchor is None:
        anchor = parse_optional_iso_datetime(subscription.get("lastVerifiedAt"))
        if anchor is None:
            return None
    start, end = credit_period_window(anchor, now=now, subscription_expires_at=expires)
    if end <= (now or datetime.now(timezone.utc)):
        return None
    return {
        "amount": amount,
        "period": start.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%MZ") + "/" + end.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%MZ"),
        "startsAt": start.isoformat().replace("+00:00", "Z"),
        "expiresAt": end.isoformat().replace("+00:00", "Z"),
        "originalTransactionId": subscription.get("originalTransactionId") or "subscription",
    }


def included_grants_in_period(store, period, *, amount=None, key=None):
    """這一期的月額度是不是已經用別的編號發過（購買當下、Apple 通知、開 App 補發，三條路編號不同）。"""
    wallet = next((w for w in store.get("wallets") or [] if w.get("type") == "included_monthly"
                   and w.get("status") == "active" and w.get("period") == period), None)
    if not wallet:
        return []
    return [
        tx for tx in store.get("transactions") or []
        if tx.get("type") == "grant" and tx.get("walletId") == wallet.get("id")
        and ((amount is not None and float(tx.get("amount") or 0) >= amount) or (key and tx.get("idempotencyKey") == key))
    ]


def ensure_current_monthly_allowance(now=None):
    billing = load_billing_store()
    details = monthly_allowance_details(billing, now=now)
    if not details:
        return None
    return credits_grant_response({
        "amount": details["amount"],
        "walletType": "included_monthly",
        "period": details["period"],
        "expiresAt": details["expiresAt"],
        "source": "included_monthly",
        "reason": "subscription_monthly_allowance",
        # Google Play 訂閱的每月補發要掛 Google 的名字，其餘維持原樣
        "provider": google_play_store.PROVIDER if billing.get("provider") == google_play_store.PROVIDER else "apple_storekit2",
        "providerTransactionId": details["originalTransactionId"],
        "idempotencyKey": f"subscription-allowance:{details['originalTransactionId']}:{details['period']}",
        "oncePerPeriod": True,
    })


def credit_idempotency_response(store, key):
    if not key:
        return None
    matches = [
        tx for tx in store.get("transactions", [])
        if tx.get("idempotencyKey") == key or str(tx.get("idempotencyKey") or "").startswith(key + ":")
    ]
    return credit_replay_response(store, matches) if matches else None


def credit_replay_response(store, matches):
    return {
        "ok": True,
        "idempotentReplay": True,
        "transactions": matches,
        "transaction": matches[0],
        "walletSummary": credit_wallet_summary(store),
        "credits": store,
    }


def append_credit_transaction(store, *, transaction_type, wallet, amount, source, reason, idempotency_key, feature=None, provider=None, provider_transaction_id=None, person_id=None, purchase=None):
    tx = {
        "id": f"credit_tx_{int(time.time() * 1000)}_{len(store.get('transactions', [])) + 1}",
        "type": transaction_type,
        "walletId": wallet.get("id"),
        "walletType": wallet.get("type"),
        "amount": round(float(amount or 0), 4),
        "balanceAfter": round(float(wallet.get("balance") or 0), 4),
        "source": str(source or "system")[:40],
        "reason": str(reason or transaction_type)[:120],
        "feature": str(feature or "")[:80] or None,
        "provider": str(provider or "")[:40] or None,
        "providerTransactionId": str(provider_transaction_id or "")[:120] or None,
        "idempotencyKey": str(idempotency_key or tx_fallback_idempotency_key(transaction_type, wallet, amount))[:160],
        "createdAt": utc_now(),
    }
    if person_id:
        # 誰用的分鐘：扣圈主錢包時記來電者，圈主才算得出每個人用了幾分鐘。
        tx["personId"] = str(person_id)[:80]
    purchase = purchase_records.normalize_purchase(purchase)
    if purchase:
        # 商店收據上的「買了什麼、何時、付多少」：給使用者自己的購買紀錄頁用（資安檢測交易類）
        tx["purchase"] = purchase
    store.setdefault("transactions", []).append(tx)
    unsaved_credit_changes(store)["entries"].append({"tx": tx, "wallet": wallet})
    store.setdefault("ledger", []).append({
        "id": f"credit_ledger_{int(time.time() * 1000)}_{len(store.get('ledger', [])) + 1}",
        "eventType": f"credits_{transaction_type}",
        "walletId": wallet.get("id"),
        "amount": tx["amount"],
        "balanceAfter": tx["balanceAfter"],
        "feature": tx["feature"],
        "sourceRef": tx["id"],
        "createdAt": tx["createdAt"],
    })
    return tx


def tx_fallback_idempotency_key(transaction_type, wallet, amount):
    return f"local-{transaction_type}-{wallet.get('id')}-{amount}-{int(time.time() * 1000)}"


def billing_paid_plan(billing, now=None):
    """這個帳號現在有沒有有效的付費方案（plus／pro）；沒有回 None。跟資料庫 munea_account_paid_plan 同義。"""
    billing = normalize_billing_store(billing or {})
    plan = str(billing.get("activePlan") or "free").lower()
    if plan not in credit_allowance.PAID_PLANS or subscription_expiry_reason(billing, now=now):
        return None
    return plan


def json_credit_share_state():
    raw = read_json_file(FAMILY_CREDIT_SHARE_PATH, {})
    raw = raw if isinstance(raw, dict) else {}
    accounts = raw.get("accounts") if isinstance(raw.get("accounts"), dict) else {}
    memberships = [m for m in raw.get("memberships") or [] if isinstance(m, dict)]
    return {"accounts": accounts, "memberships": memberships}


def save_json_credit_share_account(account_id, credits):
    state = json_credit_share_state()
    entry = dict(state["accounts"].get(account_id) or {})
    entry["credits"] = normalize_credits_store(credits)
    state["accounts"][account_id] = entry
    write_json_file(FAMILY_CREDIT_SHARE_PATH, state)
    return entry["credits"]


def json_other_credit_stores(state, account_id):
    return [
        normalize_credits_store(entry.get("credits"))
        for other_id, entry in (state.get("accounts") or {}).items()
        if other_id != account_id and isinstance(entry, dict) and isinstance(entry.get("credits"), dict)
    ]


# 2026-11-26 Edward：「每個帳號各扣各的分鐘 當然要」——家人圈共用分鐘（034）關掉。
# 關掉時：通話只扣自己的錢包、/credits/balance 不回 familyShare、成員的 total 不含圈主分鐘、
# capabilities.familySharedMinutes=false。資料庫那邊由 035 讓 munea_family_share_owner 一律回 null。
FAMILY_SHARED_MINUTES = False


def json_family_share_context(state, *, account_id, person_id=None, paid_plan=None, family_group_id=None):
    """JSON 後備的「誰是圈主」：跟資料庫 munea_family_share_owner 同一套判斷。

    圈主＝建圈的帳號（memberships 的 ownerAccountId）；成員＝掛在別人圈裡的帳號。
    自己有付費方案＝圈主角色（不被別人涵蓋）；掛好幾個圈取最新加入的那一個。
    """
    if not FAMILY_SHARED_MINUTES:
        return None
    memberships = state.get("memberships") or []
    if paid_plan:
        group = next((m.get("familyGroupId") for m in memberships
                      if m.get("ownerAccountId") == account_id and m.get("familyGroupId")), None)
        return {"role": "owner", "plan": paid_plan, "ownerAccountId": account_id,
                "familyGroupId": group or family_group_id, "personId": person_id, "ownerPersonId": person_id}
    links = [
        m for m in memberships
        if m.get("memberAccountId") == account_id and m.get("ownerAccountId") and m.get("ownerAccountId") != account_id
        and (not person_id or not m.get("personId") or m.get("personId") == person_id)
    ]
    links.sort(key=lambda m: str(m.get("createdAt") or ""), reverse=True)
    for link in links[:1]:
        owner_id = link.get("ownerAccountId")
        owner = (state.get("accounts") or {}).get(owner_id) or {}
        plan = billing_paid_plan(owner.get("billing") or {})
        if plan:
            return {"role": "member", "plan": plan, "ownerAccountId": owner_id,
                    "familyGroupId": link.get("familyGroupId"), "personId": link.get("personId") or person_id,
                    "ownerPersonId": owner.get("personId")}
    return None


def ensure_free_allowance_in_store(store, *, account_id, created_at=None, paid_plan=None, now=None, other_stores=()):
    """一次性免費 5 分鐘：沒拿過才發一次（JSON 後備；資料庫那邊是 035 的 munea_ensure_free_allowance）。

    2026-11-26 Edward：沒有天數概念，註冊送一次 5 分鐘、用完就訂閱或加買。順手把 11/20 起發的
    每日／每週錢包收掉。回 (window, 帳本有沒有改)。created_at／other_stores 留著只為了呼叫端不用改。
    """
    now = now or datetime.now(timezone.utc)
    closed = credit_allowance.close_periodic_free_wallets(store, now)
    if paid_plan:
        return None, closed > 0
    window = credit_allowance.free_once_window()
    if window["amount"] <= 0 or credit_allowance.free_once_received(store, account_id):
        return window, closed > 0
    wallet = credit_allowance.free_wallet_for(window)
    store.setdefault("wallets", []).append(wallet)
    append_credit_transaction(
        store,
        transaction_type="grant",
        wallet=wallet,
        amount=window["amount"],
        source="promo",
        reason="free_signup_once",
        idempotency_key=f"{credit_allowance.SIGNUP_KEY_PREFIX}{account_id}",
        provider="munea_signup",
    )
    return window, True


def included_month_info(store, now):
    """月額度錢包現況：剩多少、這期發了多少、哪天到期、這期從哪天開始。沒有錢包全回 None。"""
    wallets = []
    for wallet in (store or {}).get("wallets") or []:
        if wallet.get("type") != "included_monthly" or wallet.get("status") != "active":
            continue
        expires = credit_allowance.parse_time(wallet.get("expiresAt"))
        if expires is not None and expires <= now:
            continue
        if expires is None and float(wallet.get("balance") or 0) <= 0:
            continue
        wallets.append(wallet)
    if not wallets:
        return {"remaining": None, "grant": None, "expiresAt": None, "periodStart": None}
    ids = {w.get("id") for w in wallets}
    grant = sum(float(tx.get("amount") or 0) for tx in (store or {}).get("transactions") or []
                if tx.get("type") == "grant" and tx.get("walletId") in ids)
    expires = [credit_allowance.parse_time(w.get("expiresAt")) for w in wallets if w.get("expiresAt")]
    period_start = None
    for wallet in wallets:
        period = str(wallet.get("period") or "")
        if "/" in period:
            period_start = credit_allowance.parse_time(period.split("/", 1)[0])
            if period_start:
                break
    return {
        "remaining": round(sum(float(w.get("balance") or 0) for w in wallets), 4),
        "grant": round(grant, 4) or None,
        "expiresAt": min(expires) if expires else None,
        "periodStart": period_start,
    }


def family_share_raw(ctx, owner_store, now):
    info = included_month_info(owner_store, now)
    since = info["periodStart"] or credit_allowance.month_start(now)
    usage = credit_allowance.usage_rows((owner_store or {}).get("transactions"), since, owner_person_id=ctx.get("ownerPersonId"))
    expires = info["expiresAt"]
    return {
        "role": ctx.get("role"),
        "plan": ctx.get("plan"),
        "familyGroupId": ctx.get("familyGroupId"),
        "viewerPersonId": ctx.get("personId"),
        "monthGrant": info["grant"] or credit_allowance.PLAN_MONTHLY_MINUTES.get(ctx.get("plan")),
        "monthRemaining": info["remaining"],
        "renewsAt": expires.astimezone(credit_allowance.TAIPEI).date().isoformat() if expires else None,
        "usage": [{"personId": person, "minutes": minutes} for person, minutes in usage.items()],
    }


def public_family_share(raw, names=None):
    """App 要的 familyShare（照前端約定的欄位名）。圈主看整個圈、成員只看自己那列。"""
    if not isinstance(raw, dict) or not raw.get("role"):
        return None
    usage = {}
    for row in raw.get("usage") or []:
        if isinstance(row, dict):
            person = str(row.get("personId") or "")
            usage[person] = usage.get(person, 0.0) + float(row.get("minutes") or 0)
    remaining = raw.get("monthRemaining")
    grant = raw.get("monthGrant")
    return {
        "shared": True,
        "role": "owner" if raw.get("role") == "owner" else "member",
        "plan": raw.get("plan"),
        "monthGrant": credit_allowance.as_number(grant) if grant is not None else None,
        "monthRemaining": credit_allowance.as_number(remaining) if remaining is not None else None,
        "renewsAt": raw.get("renewsAt"),
        "usageByPerson": credit_allowance.visible_usage(
            usage, role=raw.get("role"), viewer_person_id=raw.get("viewerPersonId"), names=names or {}
        ),
    }


def json_circle_names(family_group_id):
    if not family_group_id:
        return {}
    state = _family_state_json_all().get(str(family_group_id)) or {}
    return credit_allowance.circle_names((state.get("circle") or {}).get("value"))


def json_credit_share_status(data=None, now=None):
    """JSON 後備的 /credits/balance 狀態；回 (自己的帳本, 狀態)。狀態格式跟 munea_credit_share_status 一樣。"""
    data = data or {}
    now = now or datetime.now(timezone.utc)
    profile = load_app_profile_store()
    account = profile.get("account") or {}
    account_id = str(account.get("id") or "local-demo-account")
    person_id = str(data.get("personId") or data.get("person_id") or profile.get("primaryCareRecipientId") or "") or None
    paid = billing_paid_plan(load_billing_store(), now=now)
    state = json_credit_share_state()
    store = load_credits_store()
    window, changed = ensure_free_allowance_in_store(
        store, account_id=account_id, created_at=account.get("createdAt"), paid_plan=paid, now=now,
        other_stores=json_other_credit_stores(state, account_id),
    )
    if changed:
        store = save_credits_store(store)
    ctx = json_family_share_context(state, account_id=account_id, person_id=person_id, paid_plan=paid,
                                    family_group_id=(profile.get("familyGroup") or {}).get("id"))
    raw_share, shared_spendable = None, 0
    if ctx:
        owner_store = store if ctx["role"] == "owner" else normalize_credits_store(
            ((state["accounts"].get(ctx["ownerAccountId"]) or {}).get("credits")) or {}
        )
        raw_share = family_share_raw(ctx, owner_store, now)
        if ctx["role"] == "member":
            shared_spendable = credit_allowance.spendable(owner_store, now, exclude_free=True)
    own_expires = included_month_info(store, now)["expiresAt"] if paid else None
    return store, {
        "allowance": credit_allowance.allowance_block(
            store, now, paid_plan=paid, plan_resets_at=credit_allowance.iso_z(own_expires) if own_expires else None,
            account_id=account_id,
        ),
        "familyShare": raw_share,
        "sharedSpendable": shared_spendable,
        "names": json_circle_names((raw_share or {}).get("familyGroupId")),
    }


def ensure_owner_monthly_allowance(share):
    """成員查餘額時，圈主這期的月額度錢包若還沒建（圈主還沒開 App），先替圈主補建（冪等）。"""
    owner_id = (share or {}).get("ownerAccountId")
    if not owner_id:
        return False
    token = REQUEST_DATA_IDENTITY.set({
        "accountId": owner_id,
        "personId": share.get("ownerPersonId") or "",
        "familyGroupId": share.get("familyGroupId") or "",
    })
    try:
        return bool(ensure_current_monthly_allowance())
    except Exception as e:
        log_fallback_exception("ensure family owner monthly allowance", e)
        return False
    finally:
        REQUEST_DATA_IDENTITY.reset(token)


def supabase_credit_share_status(backend):
    """Supabase 的 /credits/balance 狀態（munea_credit_share_status，034）。034 還沒套用時回 None。"""
    try:
        status = backend.load_credit_share_status()
    except Exception as e:
        log_fallback_exception("load credit share status from Supabase", e)
        return None
    if not isinstance(status, dict):
        return None
    if not FAMILY_SHARED_MINUTES:
        # 035 還沒套用時資料庫仍會回 familyShare；後端先不轉給 App、也不把圈主分鐘算進 total
        return {**status, "familyShare": None, "sharedSpendable": 0, "names": {}}
    share = status.get("familyShare") if isinstance(status.get("familyShare"), dict) else None
    if share and share.get("role") == "member" and share.get("monthRemaining") is None:
        if ensure_owner_monthly_allowance(share):
            try:
                status = backend.load_credit_share_status() or status
            except Exception as e:
                log_fallback_exception("reload credit share status from Supabase", e)
        share = status.get("familyShare") if isinstance(status.get("familyShare"), dict) else None
    names = {}
    if share and share.get("familyGroupId"):
        try:
            names = credit_allowance.circle_names(backend.load_family_circle_unscoped(share.get("familyGroupId")))
        except Exception as e:
            log_fallback_exception("load family circle names for shared minutes", e)
    return {**status, "names": names}


def credits_balance_response(data=None):
    ensure_current_monthly_allowance()
    backend = data_backend()
    if backend.enabled():
        status = supabase_credit_share_status(backend)
        store = load_credits_store()
    else:
        store, status = json_credit_share_status(data)
    status = status or {}
    summary = credit_wallet_summary(store)
    shared = float(status.get("sharedSpendable") or 0)
    if shared > 0:
        # 被家人圈共用涵蓋的成員：能用的分鐘＝自己的＋圈主的（App 用 total 判斷能不能撥）。
        summary = {**summary, "familyShared": round(shared, 4), "total": round(summary["total"] + shared, 4)}
    return {
        "ok": True,
        "walletSummary": summary,
        "wallets": store.get("wallets", []),
        "recentTransactions": list(store.get("transactions", []))[-20:],
        "allowance": status.get("allowance") or None,
        "familyShare": public_family_share(status.get("familyShare"), status.get("names")),
        "backend": data_backend_status(),
    }


@credit_write
def credits_grant_response(data):
    store = load_credits_for_write()
    amount = normalize_credit_amount(data.get("amount") or data.get("credits"))
    if amount <= 0:
        return {"ok": False, "error": {"code": "invalid_credit_amount"}}
    wallet_type = data.get("walletType") or data.get("wallet_type") or ("included_monthly" if data.get("source") == "included_monthly" else "purchased")
    wallet_type = wallet_type if wallet_type in ("included_monthly", "purchased") else "purchased"
    source = data.get("source") or ("included_monthly" if wallet_type == "included_monthly" else "promo")
    idempotency_key = data.get("idempotencyKey") or data.get("idempotency_key")
    replay = credit_replay(store, idempotency_key)
    if replay:
        return replay
    period = data.get("period") if wallet_type == "included_monthly" else None
    if wallet_type == "included_monthly":
        period = period or time.strftime("%Y-%m")
        given = included_grants_in_period(store, period, amount=amount if data.get("oncePerPeriod") else None,
                                          key=data.get("samePurchaseKey"))
        if given:
            return credit_replay_response(store, given)
        close_included_credit_wallets(store, except_period=period)
    wallet = find_credit_wallet(store, wallet_type, period=period)
    if wallet_type == "included_monthly":
        wallet["balance"] = amount
        wallet["expiresAt"] = data.get("expiresAt") or data.get("expires_at") or add_calendar_months(datetime.now(timezone.utc).replace(day=1, hour=0, minute=0, second=0, microsecond=0), 1).isoformat().replace("+00:00", "Z")
        wallet["status"] = "active"
    else:
        wallet["balance"] = round(float(wallet.get("balance") or 0) + amount, 4)
    tx = append_credit_transaction(
        store,
        transaction_type="grant",
        wallet=wallet,
        amount=amount,
        source=source,
        reason=data.get("reason") or "credit_grant",
        idempotency_key=idempotency_key,
        provider=data.get("provider"),
        provider_transaction_id=data.get("providerTransactionId") or data.get("provider_transaction_id"),
        purchase=data.get("purchase"),
    )
    store, replayed = commit_credits(store)
    return {"ok": True, "transaction": tx, "walletSummary": credit_wallet_summary(store), "credits": store,
            **({"idempotentReplay": True} if tx["idempotencyKey"] in replayed else {})}


def purchase_history_response(data=None):
    """使用者自己的購買紀錄：商品、時間、金額（含訂閱每次續扣）。只讀、只回自己帳號的。"""
    store = load_credits_store()
    try:
        limit = int((data or {}).get("limit") or 50)
    except (TypeError, ValueError):
        limit = 50
    subscription = None
    try:
        billing = load_billing_store() or {}
        sub = billing.get("subscription") or {}
        if sub.get("status") == "active" and str(billing.get("activePlan") or "free") != "free":
            # 訂閱＝事先同意商店每期自動扣款（基準 3.8 預授權交易）：讓使用者看得到現在授權的是什麼、到哪一天
            subscription = {
                "status": "active",
                "plan": str(billing.get("activePlan") or "")[:20],
                "productId": str(sub.get("productId") or "")[:120] or None,
                "expiresAt": sub.get("expiresAt") or None,
            }
    except Exception as exc:  # 讀不到訂閱狀態不該讓整張購買紀錄出不來
        log_fallback_exception("load billing store for purchase history", exc)
    return {
        "ok": True,
        "subscription": subscription,
        "purchases": purchase_records.history_from_transactions(
            store.get("transactions", []),
            products=apple_store.PRODUCTS,
            limit=limit,
        ),
    }


@credit_write
def credits_refund_response(data):
    """Idempotently claw back an Apple point-pack grant without going negative."""
    store = load_credits_for_write()
    provider_transaction_id = str(data.get("providerTransactionId") or data.get("provider_transaction_id") or "")
    idempotency_key = str(data.get("idempotencyKey") or data.get("idempotency_key") or f"apple-refund:{provider_transaction_id}")
    replay = credit_replay(store, idempotency_key)
    if replay:
        return replay
    original = next((
        tx for tx in store.get("transactions", [])
        if tx.get("providerTransactionId") == provider_transaction_id and tx.get("type") == "grant"
    ), None)
    requested = normalize_credit_amount(data.get("amount") or (original or {}).get("amount"))
    if not provider_transaction_id or not original:
        return {
            "ok": True,
            "matchedOriginalGrant": False,
            "refunded": 0,
            "refundDeficit": requested,
            "walletSummary": credit_wallet_summary(store),
            "credits": store,
        }
    if requested <= 0:
        return {
            "ok": True,
            "matchedOriginalGrant": False,
            "refunded": 0,
            "refundDeficit": 0,
            "walletSummary": credit_wallet_summary(store),
        }
    remaining = requested
    transactions = []
    wallets = [wallet for wallet in store.get("wallets", []) if wallet.get("type") == "purchased" and wallet.get("status") == "active"]
    if original:
        wallets.sort(key=lambda wallet: 0 if wallet.get("id") == original.get("walletId") else 1)
    for index, wallet in enumerate(wallets):
        available = max(0, float(wallet.get("balance") or 0))
        take = min(available, remaining)
        if take <= 0:
            continue
        wallet["balance"] = round(available - take, 4)
        remaining = round(remaining - take, 4)
        transactions.append(append_credit_transaction(
            store,
            transaction_type="refund",
            wallet=wallet,
            amount=-take,
            source="apple_storekit2",
            reason=data.get("reason") or "apple_purchase_refunded",
            idempotency_key=f"{idempotency_key}:{index}",
            provider="apple_storekit2",
            provider_transaction_id=provider_transaction_id,
        ))
        if remaining <= 0:
            break
    store, _replayed = commit_credits(store)
    return {
        "ok": True,
        "matchedOriginalGrant": bool(original),
        "refunded": round(requested - remaining, 4),
        "refundDeficit": round(remaining, 4),
        "transactions": transactions,
        "walletSummary": credit_wallet_summary(store),
        "credits": store,
    }


@credit_write
def credits_refund_reversal_response(data):
    """Restore only credits that this Apple transaction previously clawed back."""
    store = load_credits_for_write()
    provider_transaction_id = str(data.get("providerTransactionId") or data.get("provider_transaction_id") or "")
    idempotency_key = str(data.get("idempotencyKey") or data.get("idempotency_key") or f"apple-refund-reversed:{provider_transaction_id}")
    replay = credit_replay(store, idempotency_key)
    if replay:
        return replay
    prior_refunds = [
        tx for tx in store.get("transactions", [])
        if tx.get("providerTransactionId") == provider_transaction_id and tx.get("type") == "refund"
    ]
    refundable = round(sum(abs(float(tx.get("amount") or 0)) for tx in prior_refunds), 4)
    requested = normalize_credit_amount(data.get("amount") or refundable)
    restored = min(requested, refundable)
    if not provider_transaction_id or restored <= 0:
        return {
            "ok": True,
            "matchedPriorRefund": False,
            "restored": 0,
            "walletSummary": credit_wallet_summary(store),
            "credits": store,
        }
    wallet = find_credit_wallet(store, "purchased")
    wallet["balance"] = round(float(wallet.get("balance") or 0) + restored, 4)
    transaction = append_credit_transaction(
        store,
        transaction_type="refund_reversal",
        wallet=wallet,
        amount=restored,
        source="apple_storekit2",
        reason=data.get("reason") or "apple_refund_reversed",
        idempotency_key=idempotency_key,
        provider="apple_storekit2",
        provider_transaction_id=provider_transaction_id,
    )
    store, _replayed = commit_credits(store)
    return {
        "ok": True,
        "matchedPriorRefund": True,
        "restored": restored,
        "transaction": transaction,
        "walletSummary": credit_wallet_summary(store),
        "credits": store,
    }


def ensure_free_signup_trial(account_id):
    """開機／註冊時補發一次性免費 5 分鐘（2026-11-26 起；資料庫是 035 的 munea_ensure_free_allowance）。

    沒拿過才發一次，用掉不回補；11/20 以前送過 5 點的帳號算拿過。名字沿用，account-bootstrap 不用改。
    """
    account_id = str(account_id or "").strip()
    if not account_id:
        return {"ok": False, "error": {"code": "account_id_required"}}
    backend = data_backend()
    if backend.enabled():
        try:
            result = backend.ensure_free_allowance() or {}
        except Exception as e:
            # 034 還沒套用到資料庫時退回舊的註冊送點；034 套用後同一支函式也會改成新規則。
            log_fallback_exception("ensure free allowance via Supabase", e)
            result = backend.grant_free_signup_trial() or {}
        credits = float(result.get("credits") or 0)
        return {
            "ok": bool(result.get("ok")),
            "mode": result.get("mode") or "free_once",
            "period": result.get("period"),
            "credits": credit_allowance.as_number(credits),
            "minutesApprox": credit_allowance.as_number(credits),
            "idempotentReplay": bool(result.get("idempotentReplay")),
            "walletSummary": {"total": float(result.get("balance") or 0)},
        }
    store = load_credits_store()
    if billing_paid_plan(load_billing_store()):
        return {"ok": True, "mode": "plan", "period": None, "credits": 0, "minutesApprox": 0,
                "idempotentReplay": True, "walletSummary": credit_wallet_summary(store)}
    profile = load_app_profile_store()
    account = profile.get("account") or {}
    created_at = account.get("createdAt") if str(account.get("id") or "") == account_id else None
    window, created = ensure_free_allowance_in_store(
        store, account_id=account_id, created_at=created_at,
        other_stores=json_other_credit_stores(json_credit_share_state(), account_id),
    )
    if created:
        store = save_credits_store(store)
    amount = credit_allowance.as_number(window["amount"]) if window else 0
    return {
        "ok": True,
        "mode": (window or {}).get("mode"),
        "period": (window or {}).get("period"),
        "credits": amount,
        "minutesApprox": amount,
        "idempotentReplay": not created,
        "walletSummary": credit_wallet_summary(store),
    }


@credit_write
def credits_consume_response(data):
    ensure_current_monthly_allowance()
    store = load_credits_for_write()
    amount = normalize_credit_amount(data.get("amount") or data.get("credits"))
    if amount <= 0:
        return {"ok": False, "error": {"code": "invalid_credit_amount"}}
    idempotency_key = data.get("idempotencyKey") or data.get("idempotency_key")
    replay = credit_replay(store, idempotency_key)
    if replay:
        return replay
    now = datetime.now(timezone.utc)
    caller_account_id = str(store.get("accountId") or "self")
    person_id = str(data.get("personId") or data.get("person_id") or "") or None
    owner_ctx, owner_store, free_created = None, None, False
    if not data_backend().enabled():
        # JSON 後備：跟資料庫 munea_call_consume_credit（034）同一套順序——
        # 自己的免費額度 → 圈主的錢包（被家人圈共用涵蓋時）→ 自己其他錢包。
        profile = load_app_profile_store()
        account = profile.get("account") or {}
        caller_account_id = str(account.get("id") or caller_account_id)
        person_id = person_id or profile.get("primaryCareRecipientId")
        state = json_credit_share_state()
        paid = billing_paid_plan(load_billing_store(), now=now)
        _window, free_created = ensure_free_allowance_in_store(
            store, account_id=caller_account_id, created_at=account.get("createdAt"), paid_plan=paid, now=now,
            other_stores=json_other_credit_stores(state, caller_account_id),
        )
        owner_ctx = json_family_share_context(state, account_id=caller_account_id, person_id=person_id, paid_plan=paid,
                                              family_group_id=(profile.get("familyGroup") or {}).get("id"))
        if owner_ctx and owner_ctx.get("role") == "member":
            owner_store = normalize_credits_store(((state["accounts"].get(owner_ctx["ownerAccountId"]) or {}).get("credits")) or {})
            replay = credit_idempotency_response(owner_store, idempotency_key)
            if replay:
                return replay
        else:
            owner_ctx = None

    def summary_with_share():
        summary = credit_wallet_summary(store)
        shared = credit_allowance.spendable(owner_store, now, exclude_free=True) if owner_store is not None else 0
        if shared > 0:
            summary = {**summary, "familyShared": shared, "total": round(summary["total"] + shared, 4)}
        return summary

    plan = credit_allowance.plan_spend(
        store, amount, now, owner_store=owner_store, caller_account_id=caller_account_id,
        owner_account_id=(owner_ctx or {}).get("ownerAccountId"),
    )
    if plan is None:
        if free_created:
            store = save_credits_store(store)
        summary = summary_with_share()
        return {
            "ok": False,
            "error": {"code": "insufficient_credits"},
            "walletSummary": summary,
            "shortfall": round(amount - summary["total"], 4),
            "fallbackMode": data.get("fallbackMode") or "2d-viseme",
        }
    transactions = []
    owner_touched = False
    for idx, (target, wallet, take) in enumerate(plan):
        wallet["balance"] = round(float(wallet.get("balance") or 0) - take, 4)
        owner_touched = owner_touched or target is owner_store
        transactions.append(append_credit_transaction(
            target,
            transaction_type="consume",
            wallet=wallet,
            amount=take,
            source=data.get("source") or "system",
            reason=data.get("reason") or "credit_consume",
            idempotency_key=(idempotency_key + f":{idx}") if idempotency_key else None,
            feature=data.get("feature"),
            person_id=person_id,
        ))
    store, _replayed = commit_credits(store)
    if owner_touched and owner_ctx:
        owner_store = save_json_credit_share_account(owner_ctx["ownerAccountId"], owner_store)
    return {"ok": True, "transactions": transactions, "walletSummary": summary_with_share(), "credits": store}


def normalize_billing_store(data=None):
    base = default_billing_store()
    data = data or {}
    subscription = {**base["subscription"], **(data.get("subscription") or {})}
    entitlements = {**base["entitlements"], **(data.get("entitlements") or {})}
    usage = {**base["usageLedger"], **(data.get("usageLedger") or data.get("usage_ledger") or {})}
    return {
        "schemaVersion": int(data.get("schemaVersion") or data.get("schema_version") or 1),
        "accountId": str(data.get("accountId") or data.get("account_id") or base["accountId"]),
        "platform": str(data.get("platform") or base["platform"]),
        "provider": str(data.get("provider") or base["provider"]),
        "activePlan": str(data.get("activePlan") or data.get("active_plan") or base["activePlan"]),
        "subscription": subscription,
        "entitlements": entitlements,
        "usageLedger": usage,
        "serverVerificationRequired": bool(data.get("serverVerificationRequired", base["serverVerificationRequired"])),
        "updatedAt": data.get("updatedAt") or data.get("updated_at") or utc_now(),
    }


def subscription_expiry_reason(store, now=None):
    """Return a terminal entitlement reason using the server clock."""
    store = normalize_billing_store(store)
    subscription = store.get("subscription") or {}
    status = str(subscription.get("status") or "inactive").lower()
    plan = str(store.get("activePlan") or "free").lower()
    if plan in ("", "free"):
        return None
    if status in {"expired", "revoked", "inactive"}:
        return status
    expires_at = subscription.get("expiresAt")
    if not expires_at:
        return None
    try:
        expires = datetime.fromisoformat(str(expires_at).replace("Z", "+00:00"))
        if expires <= (now or datetime.now(timezone.utc)):
            return "expired"
    except (TypeError, ValueError):
        return None
    return None


def expire_billing_store(store, reason):
    store = normalize_billing_store(store)
    free = default_billing_store()
    return normalize_billing_store({
        **store,
        "activePlan": "free",
        "subscription": {**(store.get("subscription") or {}), "status": "revoked" if reason == "revoked" else "expired", "willRenew": False},
        "entitlements": {**free["entitlements"], "familyDashboard": True},
        "serverVerificationRequired": False,
        "expiryReason": reason,
    })


def reconcile_billing_expiry(store):
    """Fail closed at expiry and revoke paid-only cross-family access."""
    reason = subscription_expiry_reason(store)
    if not reason:
        return store
    saved = save_billing_store(expire_billing_store(store, reason), reconcile=False)
    credits = load_credits_store()
    if close_included_credit_wallets(credits, reason=f"subscription_{reason}"):
        save_credits_store(credits)
    removed = 0
    try:
        removed = supabase_adapter.make_adapter().remove_external_family_memberships_for_account_unscoped(saved.get("accountId"))
    except Exception as e:
        log_fallback_exception("remove expired external family memberships", e)
    append_audit_event({"eventType": "subscription_expired_access_revoked", "targetTable": "subscription_ledger",
                        "details": {"reason": reason, "externalFamilyMembershipsRemoved": removed}})
    return saved


def load_billing_store():
    backend = data_backend()
    fallback_reason = "primary_disabled" if not backend.enabled() else "primary_unavailable"
    try:
        remote_store = backend.load_billing_store()
        if remote_store:
            store = reconcile_billing_expiry(normalize_billing_store(remote_store))
            record_admin_data_source(
                "billing",
                "supabase",
                record_count=1 if store.get("accountId") else 0,
                data_as_of=remote_store.get("updatedAt") or remote_store.get("updated_at"),
            )
            return store
    except Exception as e:
        log_fallback_exception("load billing store from Supabase", e)
    raw_store = read_json_file(BILLING_STORE_PATH, {})
    store = reconcile_billing_expiry(normalize_billing_store(raw_store))
    record_admin_data_source(
        "billing",
        "json",
        record_count=1 if store.get("accountId") else 0,
        data_as_of=(raw_store.get("updatedAt") or raw_store.get("updated_at")) if isinstance(raw_store, dict) else None,
        authority="fallback",
        degraded=True,
        degradation_reason=fallback_reason,
    )
    return store


def save_billing_store(data, reconcile=True):
    store = normalize_billing_store({**data, "updatedAt": utc_now()})
    try:
        remote_store = data_backend().save_billing_store(store)
        if remote_store:
            store = normalize_billing_store(remote_store)
    except Exception as e:
        log_fallback_exception("save billing store to Supabase", e)
    write_json_file(BILLING_STORE_PATH, store)
    return reconcile_billing_expiry(store) if reconcile else store


def entitlements_response(data):
    action = (data.get("action") or "load").lower()
    if action in ("save", "replace"):
        store = save_billing_store(data.get("store") or data.get("billingStore") or data)
    else:
        store = load_billing_store()
    return {
        "ok": True,
        "billing": store,
        "entitlements": store["entitlements"],
        "subscription": store["subscription"],
        # 前端靠這個決定能不能寫「爸媽不用另外付費」。2026-11-26 起分鐘各帳號各扣 → False。
        "capabilities": {"familySharedMinutes": FAMILY_SHARED_MINUTES, "freeOnce": True},
    }


# ══════════ 後台會員維運：手動發點數／改方案（2026-07-20 補） ══════════
# 這兩支只給營運後台用，不是自助 API；不動 Apple 購買驗證那條路（_activate_apple_subscription
# 一行都沒改），也不動既有的 /credits/grant、/entitlements 自助流程。
ADMIN_CREDIT_GRANT_MAX = 2000  # 單次發點上限：防手滑打錯位數（例如打成 50000）
ADMIN_ALLOWED_PLANS = {"free", "plus", "pro"}
ADMIN_PLAN_MONTHLY_CREDITS = {"plus": 100, "pro": 200}
ADMIN_PLAN_FAMILY_MEMBERS_MAX = {"plus": 4, "pro": 12}
# 後台手動開通付費方案的預設期限（Edward 2026-07-31 拍板「改會籍要給 30 天」）。
# 為什麼一定要有期限：內部授權沒有 Apple 的續訂週期，沒人會去更新到期日。
# 給死期＝到期系統自動回免費，不必靠人記得去關；要更久用 days 指定（上限 ADMIN_EXTEND_DAYS_MAX）。
ADMIN_GRANT_DEFAULT_DAYS = 30


def _resolve_admin_target_identity(account_id):
    """管理端指定帳號 ID，查真實帳號表拿 primaryPerson，組出可切換的資料身分。
    查不到、或查到的 accountId 對不上，一律回 None，防手滑打錯帳號 ID、誤發到別人身上。"""
    account_id = str(account_id or "").strip()
    if not account_id:
        return None
    try:
        # includeTest：管理端指定了明確的 accountId，代表已經知道要哪個帳號（可能就是要對測試帳號
        # 操作，例如替 QA 測試帳號手動調整方案），不該被「測試帳號預設隱藏」擋下。
        found = admin_accounts_summary({"query": account_id, "limit": 5, "includeTest": True}).get("accounts") or []
    except Exception as e:
        log_fallback_exception("resolve admin target account", e)
        found = []
    account = next((a for a in found if a.get("accountId") == account_id), None)
    if not account:
        return None
    person_id = (account.get("primaryPerson") or {}).get("id") or ""
    if not person_id:
        return None
    return {
        "accountName": account.get("accountName") or (account.get("primaryPerson") or {}).get("displayName") or "",
        "identity": {"accountId": account_id, "personId": person_id},
    }


def _find_admin_account(account_id):
    """只確認帳號存在、順便拿名字——不要求它有 primaryPerson。

    跟 _resolve_admin_target_identity 分開兩支（2026-07-29）：那支要組出「可切換的資料身分」，
    所以沒有 persons 資料列就回 None。發點數／改方案／延長天數確實需要那個身分，但
    「標記為測試帳號」跟「刪除測試帳號」只認 accountId。
    演習腳本留下的孤兒帳號正好沒有 persons 列——照舊路走，這兩個動作對它們永遠回
    account_not_found，等於清不掉；上線前巡後台就是卡在這裡。"""
    account_id = str(account_id or "").strip()
    if not account_id:
        return None
    try:
        found = admin_accounts_summary({"query": account_id, "limit": 5, "includeTest": True}).get("accounts") or []
    except Exception as e:
        log_fallback_exception("find admin account", e)
        return None
    return next((a for a in found if a.get("accountId") == account_id), None)


def admin_grant_credits_response(data, headers=None):
    """後台手動發點給指定帳號。單次上限 2000 點，防手滑，每次都寫稽核，
    記誰、何時、對誰、多少、為什麼、發放前後餘額。點數一律進加購錢包，
    不動每月贈點錢包，那個是訂閱方案自己算的，管理端不能亂動。"""
    data = data or {}
    account_id = str(data.get("accountId") or data.get("account_id") or "").strip()
    if not account_id:
        return {"ok": False, "error": {"code": "account_id_required"}}
    amount = normalize_credit_amount(data.get("amount") or data.get("credits"))
    if amount <= 0:
        return {"ok": False, "error": {"code": "invalid_credit_amount"}}
    if amount > ADMIN_CREDIT_GRANT_MAX:
        return {"ok": False, "error": {"code": "amount_exceeds_admin_limit", "limit": ADMIN_CREDIT_GRANT_MAX}}
    target = _resolve_admin_target_identity(account_id)
    if not target:
        return {"ok": False, "error": {"code": "account_not_found"}}
    reason = str(data.get("reason") or "admin_manual_grant")[:120]
    token = REQUEST_DATA_IDENTITY.set(target["identity"])
    try:
        before = credit_wallet_summary(load_credits_store())
        result = credits_grant_response({
            "amount": amount,
            "walletType": "purchased",
            "source": "admin_adjustment",
            "reason": reason,
            "provider": "munea_admin_console",
            "idempotencyKey": "admin-grant:%s:%d" % (account_id, int(time.time() * 1000)),
        })
    finally:
        REQUEST_DATA_IDENTITY.reset(token)
    if not result.get("ok"):
        return result
    after = result.get("walletSummary") or {}
    append_audit_event({
        "eventType": "admin_credits_granted",
        "accountId": account_id,
        "targetTable": "credit_transactions",
        "details": {
            **privileged_actor_context(headers or {}),
            "accountId": account_id,
            "accountName": target.get("accountName"),
            "amount": amount,
            "reason": reason,
            "balanceBefore": before.get("total"),
            "balanceAfter": after.get("total"),
        },
    })
    result["accountId"] = account_id
    result["accountName"] = target.get("accountName")
    return result


def admin_set_plan_response(data, headers=None):
    """後台手動改指定帳號的方案，免費、Plus 或 Pro，只走這裡改，不動 Apple 購買驗證那條路。
    改成付費方案會照該方案立即發放當月贈點，跟真訂閱開通待遇一致；改回免費會把每月贈點錢包關掉，
    使用者已加購的點數，也就是 purchased 錢包，永遠不動、不清空。每次都寫稽核，記改前改後方案。"""
    data = data or {}
    account_id = str(data.get("accountId") or data.get("account_id") or "").strip()
    plan = str(data.get("plan") or "").strip().lower()
    if not account_id:
        return {"ok": False, "error": {"code": "account_id_required"}}
    if plan not in ADMIN_ALLOWED_PLANS:
        return {"ok": False, "error": {"code": "invalid_plan"}}
    # 開通付費方案要給幾天（改回免費時用不到）。沿用延長天數那支的上限，避免兩支各有一套規矩。
    grant_days = ADMIN_GRANT_DEFAULT_DAYS
    raw_days = data.get("days")
    if raw_days not in (None, ""):
        try:
            grant_days = int(raw_days)
        except (TypeError, ValueError):
            return {"ok": False, "error": {"code": "invalid_days"}}
        if grant_days <= 0 or grant_days > ADMIN_EXTEND_DAYS_MAX:
            return {"ok": False, "error": {"code": "days_out_of_range", "limit": ADMIN_EXTEND_DAYS_MAX}}
    target = _resolve_admin_target_identity(account_id)
    if not target:
        return {"ok": False, "error": {"code": "account_not_found"}}
    token = REQUEST_DATA_IDENTITY.set(target["identity"])
    grant = None
    try:
        billing = load_billing_store()
        previous_plan = billing.get("activePlan") or "free"
        subscription = dict(billing.get("subscription") or {})
        now_iso = utc_now()
        if plan == "free":
            subscription.update({"status": "inactive", "willRenew": False, "lastVerifiedAt": now_iso})
            billing = {
                **billing,
                "activePlan": "free",
                "subscription": subscription,
                "entitlements": {**default_billing_store()["entitlements"], "familyDashboard": True},
                "serverVerificationRequired": False,
            }
            billing = save_billing_store(billing, reconcile=False)
            credits = load_credits_store()
            if close_included_credit_wallets(credits, reason="admin_plan_downgraded"):
                save_credits_store(credits)
        else:
            subscription.update({"status": "active", "willRenew": False, "lastVerifiedAt": now_iso})
            provider = billing.get("provider") if billing.get("provider") == "apple_storekit2" else "manual-admin-grant"
            # 手動開通會「沿用」帳號原本的 subscription（上面 dict(billing.get("subscription"))），
            # 所以更早的試買／前一次開通留下的 expiresAt 會一起被帶進來。內部授權沒有續訂週期、
            # 沒人會去更新那個日期——留著的下場是：開通當下十一項顯示全對，隔天 App 一讀，
            # reconcile_billing_expiry() 看到「方案 pro、狀態 active、但到期日已過」就判定過期，
            # 靜靜把方案降回 free（Edward 2026-07-31 親踩：手機顯示 FREE、管理名冊卻還是 pro）。
            #
            # 修法（Edward 同日拍板「改會籍要給 30 天」）：內部授權一律換上新的到期日，
            # 預設 ADMIN_GRANT_DEFAULT_DAYS 天、可用 days 指定。有死期＝到期系統自動回免費，
            # 不必靠人記得去關；也不再有「沿用一張早就過期的日期」這種暗坑。
            # 真的 Apple 訂閱不碰它的到期日——那必須以 Apple 為單一事實來源
            #（要加碼天數走 admin_extend_plan_days，那支已經處理好會被 Apple 蓋掉的取捨）。
            if provider != "apple_storekit2":
                subscription["expiresAt"] = (
                    datetime.now(timezone.utc) + timedelta(days=grant_days)
                ).isoformat().replace("+00:00", "Z")
            billing = {
                **billing,
                "activePlan": plan,
                "provider": provider,
                "subscription": subscription,
                "entitlements": {
                    **(billing.get("entitlements") or {}),
                    "voiceCompanion": True,
                    "familyDashboard": True,
                    "routineReminders": True,
                    "realtimeAvatar": True,
                    "familyCircleInvite": True,
                    "familyCircleJoin": True,
                    "familyMembersMax": ADMIN_PLAN_FAMILY_MEMBERS_MAX[plan],
                    "monthlyCredits": ADMIN_PLAN_MONTHLY_CREDITS[plan],
                    "monthlyCreditAnchorAt": now_iso,
                },
                "serverVerificationRequired": False,
            }
            billing = save_billing_store(billing)
            allowance = monthly_allowance_details(billing)
            if allowance:
                grant = credits_grant_response({
                    "amount": allowance["amount"],
                    "walletType": "included_monthly",
                    "period": allowance["period"],
                    "expiresAt": allowance["expiresAt"],
                    "source": "included_monthly",
                    "reason": "admin_plan_change_allowance",
                    "provider": "munea_admin_console",
                    "idempotencyKey": "admin-plan-change:%s:%s:%d" % (account_id, allowance["period"], int(time.time() * 1000)),
                })
    finally:
        REQUEST_DATA_IDENTITY.reset(token)
    append_audit_event({
        "eventType": "admin_plan_changed",
        "accountId": account_id,
        "targetTable": "subscription_ledger",
        "details": {
            **privileged_actor_context(headers or {}),
            "accountId": account_id,
            "accountName": target.get("accountName"),
            "previousPlan": previous_plan,
            "newPlan": plan,
            # 稽核要看得到「給到哪一天」，不然事後查不出這筆會籍為什麼還在／為什麼沒了
            "grantDays": grant_days if plan != "free" else None,
            "expiresAt": ((billing.get("subscription") or {}).get("expiresAt")) if plan != "free" else None,
        },
    })
    return {
        "ok": True,
        "accountId": account_id,
        "accountName": target.get("accountName"),
        "previousPlan": previous_plan,
        "activePlan": plan,
        # 後台要能直接顯示「開通到什麼時候」，不必再打一次查詢
        "grantDays": grant_days if plan != "free" else None,
        "expiresAt": ((billing.get("subscription") or {}).get("expiresAt")) if plan != "free" else None,
        "billing": billing,
        "walletSummary": (grant or {}).get("walletSummary"),
    }


ADMIN_EXTEND_DAYS_MAX = 365  # 單次延長上限：防手滑打成 9999 天


def admin_extend_subscription_response(data, headers=None):
    """後台手動延長指定帳號的訂閱到期日（Plus／Pro 才有意義；免費帳號沒有到期日概念，
    直接擋下、請先改方案）。從目前到期日往後加；若已過期或本來沒有到期日，從現在起算。
    支援 dryRun（不落地，只回目前到期日／延長後預覽，給前端二次確認用的畫面資料）。

    跟 Apple 購買驗證的關係（刻意不共用、不打架）：
    - 這支完全不碰 _activate_apple_subscription、不改 productId／originalTransactionId／
      provider——真實 Apple 訂閱的到期日永遠以蘋果最近一次通知／驗證結果為準。
    - 對一個「目前就是真實 Apple 訂閱在計費」的帳號使用本功能，等同管理端在 Apple 的到期日
      上再加碼幾天；但只要蘋果之後又送一次通知（例如下次自動續訂、或 App 重新驗證收據），
      _activate_apple_subscription 會用 Apple 的 verified.expiresDate 整個覆寫回去，
      屆時管理端加的天數就會被蓋掉、不會保留。這是刻意的取捨：Apple 訂閱的到期日必須以
      Apple 為單一事實來源，管理端延長只在兩次 Apple 同步之間暫時有效，不做另一套「加成天數」
      的獨立帳本去對抗 Apple（那樣兩邊真的会打架、更難排查）。回應會帶
      appleManagedSubscription 旗標，前端會在確認視窗多提示一句，讓操作的人知情。
    - 對「不是真實 Apple 在計費」的帳號（免費體驗手動升級、企業／測試帳號、
      provider=manual-admin-grant 或本來就沒有 provider）——這支是唯一會動到期日的地方，
      延長會穩定生效，不會被任何背景流程蓋掉，這才是本功能主要服務的情境
      （客訴補償／行銷體驗／合作夥伴試用／內部測試帳號）。
    """
    data = data or {}
    account_id = str(data.get("accountId") or data.get("account_id") or "").strip()
    if not account_id:
        return {"ok": False, "error": {"code": "account_id_required"}}
    dry_run = bool(data.get("dryRun") or data.get("dry_run"))
    raw_days = data.get("days")
    days = None
    if raw_days not in (None, ""):
        try:
            days = int(raw_days)
        except (TypeError, ValueError):
            return {"ok": False, "error": {"code": "invalid_days"}}
        if days <= 0 or days > ADMIN_EXTEND_DAYS_MAX:
            return {"ok": False, "error": {"code": "days_out_of_range", "limit": ADMIN_EXTEND_DAYS_MAX}}
    if not dry_run and not days:
        return {"ok": False, "error": {"code": "days_required"}}
    target = _resolve_admin_target_identity(account_id)
    if not target:
        return {"ok": False, "error": {"code": "account_not_found"}}
    reason = str(data.get("reason") or "admin_manual_extension")[:120]
    token = REQUEST_DATA_IDENTITY.set(target["identity"])
    try:
        billing = load_billing_store()
        plan = billing.get("activePlan") or "free"
        if plan not in ("plus", "pro"):
            return {
                "ok": False,
                "error": {"code": "plan_not_eligible_for_extension"},
                "accountId": account_id,
                "accountName": target.get("accountName"),
                "activePlan": plan,
            }
        subscription = dict(billing.get("subscription") or {})
        apple_managed = billing.get("provider") == "apple_storekit2"
        now = datetime.now(timezone.utc)
        current_expires_raw = subscription.get("expiresAt")
        current_expires = parse_optional_iso_datetime(current_expires_raw)
        status = str(subscription.get("status") or "inactive")
        was_lapsed = bool(
            status in {"expired", "revoked", "inactive"} or not current_expires or current_expires <= now
        )
        base = now if was_lapsed else current_expires
        preview = {
            "accountId": account_id,
            "accountName": target.get("accountName"),
            "activePlan": plan,
            "appleManagedSubscription": apple_managed,
            "previousExpiresAt": current_expires_raw,
            "wasLapsedOrMissing": was_lapsed,
            "newExpiresAt": None,
        }
        if days:
            new_expires_iso = (base + timedelta(days=days)).isoformat().replace("+00:00", "Z")
            preview["newExpiresAt"] = new_expires_iso
        if dry_run:
            return {"ok": True, "dryRun": True, **preview}
        subscription["expiresAt"] = preview["newExpiresAt"]
        subscription["status"] = "active"
        subscription["lastVerifiedAt"] = utc_now()
        if was_lapsed:
            subscription["willRenew"] = False
        billing = {**billing, "subscription": subscription}
        billing = save_billing_store(billing)
    finally:
        REQUEST_DATA_IDENTITY.reset(token)
    append_audit_event({
        "eventType": "admin_subscription_extended",
        "accountId": account_id,
        "targetTable": "subscription_ledger",
        "details": {
            **privileged_actor_context(headers or {}),
            "accountId": account_id,
            "accountName": target.get("accountName"),
            "days": days,
            "reason": reason,
            "previousExpiresAt": preview["previousExpiresAt"],
            "newExpiresAt": preview["newExpiresAt"],
            "appleManagedSubscription": apple_managed,
        },
    })
    return {"ok": True, **preview}


# ══════════ 後台會員維運：測試帳號人工標記（2026-07-21 補） ══════════
def admin_set_test_account_flag_response(data, headers=None):
    """後台手動標記／取消標記某帳號為測試帳號（accounts.is_test_account）。只影響「用戶名冊隱藏＋
    營運數據排除」判準，不動任何帳務／方案／訂閱／聊天資料——跟發點數／改方案／延長天數三支
    是完全獨立的動作。標記／取消後立刻讓 test_account_id_set() 重算，名冊跟分析排除同步看到最新
    狀態，不必等快取 TTL 過期。"""
    data = data or {}
    account_id = str(data.get("accountId") or data.get("account_id") or "").strip()
    if not account_id:
        return {"ok": False, "error": {"code": "account_id_required"}}
    raw_flag = data.get("isTestAccount")
    if raw_flag is None:
        raw_flag = data.get("is_test_account")
    is_test = truthy(raw_flag)
    # 用 _find_admin_account（只認 accountId）而不是 _resolve_admin_target_identity——
    # 後者要求帳號有 persons 資料列，演習腳本留下的孤兒帳號沒有，會被誤判成「查無此帳號」而標不起來。
    target = _find_admin_account(account_id)
    if not target:
        return {"ok": False, "error": {"code": "account_not_found"}}
    backend = data_backend()
    if not backend.enabled():
        return {"ok": False, "error": {"code": "test_flag_not_configured"}}
    try:
        backend.set_account_test_flag(account_id, is_test)
    except Exception as e:
        log_fallback_exception("set account test flag", e)
        return {"ok": False, "error": {"code": "test_account_column_missing"}}
    test_account_id_set(force_refresh=True)
    append_audit_event({
        "eventType": "admin_test_account_flag_changed",
        "accountId": account_id,
        "targetTable": "accounts",
        "details": {
            **privileged_actor_context(headers or {}),
            "accountId": account_id,
            "accountName": target.get("accountName"),
            "isTestAccount": is_test,
        },
    })
    return {
        "ok": True,
        "accountId": account_id,
        "accountName": target.get("accountName"),
        "isTestAccount": is_test,
    }


def admin_delete_test_account_response(data, headers=None):
    """後台永久刪除一個測試帳號（清場用）。

    兩道閘：① 後台管理鑰匙（路由層 admin_authorized）② 帳號必須已標記 is_test_account=true。
    第二道是防手滑——要刪就先勾「標記為測試帳號」再刪，兩個動作分開，維運端沒有一鍵刪真客戶的路。
    真實用戶要刪帳號一律走 App 內的帳號刪除或隱私請求，不從這裡開後門。"""
    data = data or {}
    account_id = str(data.get("accountId") or data.get("account_id") or "").strip()
    if not account_id:
        return {"ok": False, "error": {"code": "account_id_required"}}
    target = _find_admin_account(account_id)
    account_name = (target or {}).get("accountName") or ""
    backend = data_backend()
    if not backend.enabled():
        return {"ok": False, "error": {"code": "account_deletion_not_configured"}}
    try:
        result = backend.admin_delete_test_account(account_id, actor=privileged_actor_context(headers or {}).get("actor"))
    except PermissionError:
        return {"ok": False, "error": {"code": "account_deletion_requires_test_flag"}}
    except LookupError:
        return {"ok": False, "error": {"code": "account_not_found"}}
    except Exception as e:
        log_fallback_exception("admin delete test account", e)
        return {"ok": False, "error": {"code": "account_deletion_failed"}}
    test_account_id_set(force_refresh=True)
    append_audit_event({
        "eventType": "admin_test_account_deleted",
        "accountId": account_id,
        "targetTable": "accounts",
        "details": {
            **privileged_actor_context(headers or {}),
            "accountId": account_id,
            "accountName": result.get("accountName") or account_name,
            "authCleanup": result.get("authCleanup"),
        },
    })
    return {
        "ok": True,
        "accountId": account_id,
        "accountName": result.get("accountName") or account_name,
        "authCleanup": result.get("authCleanup"),
        "cleanupRequired": bool(result.get("cleanupRequired")),
    }


def subscription_event_response(data):
    event = data.get("event") or {}
    if not isinstance(event, dict):
        return {"ok": False, "error": {"code": "invalid_subscription_event"}}
    store = load_billing_store()
    store["lastSubscriptionEvent"] = {
        "receivedAt": utc_now(),
        "provider": data.get("provider") or "apple-app-store-server-notifications-v2",
        "eventType": event.get("type") or event.get("notificationType") or "unknown",
        "requiresJwsVerification": True,
    }
    save_billing_store(store)
    return {
        "ok": True,
        "accepted": True,
        "serverVerificationRequired": True,
        "note": "Legacy provider event accepted. Apple production events use /apple/notifications with JWS verification.",
    }


APPLE_ACTIVE_NOTIFICATION_TYPES = {
    "SUBSCRIBED", "DID_RENEW", "OFFER_REDEEMED", "RENEWAL_EXTENDED", "REFUND_REVERSED",
}
APPLE_TERMINAL_NOTIFICATION_TYPES = {"EXPIRED", "GRACE_PERIOD_EXPIRED", "REFUND", "REVOKE"}


def _apple_notification_identity(app_account_token):
    base = supabase_adapter.make_adapter()
    if not base.configured():
        return None
    return base.resolve_auth_identity(app_account_token)


def _activate_apple_subscription(verified):
    billing = load_billing_store()
    billing.update({
        "platform": "ios",
        "provider": "apple_storekit2",
        "activePlan": verified.plan,
        "serverVerificationRequired": False,
        "rawEventRef": verified.notificationUUID,
    })
    billing["subscription"] = {
        **(billing.get("subscription") or {}),
        "status": "active",
        "productId": verified.productId,
        "originalTransactionId": verified.originalTransactionId,
        "expiresAt": verified.expiresDate,
        "purchaseDate": verified.purchaseDate,
        "originalPurchaseDate": verified.originalPurchaseDate,
        "willRenew": bool(verified.willRenew) if verified.willRenew is not None else True,
        "lastVerifiedAt": utc_now(),
    }
    billing["entitlements"] = {
        **(billing.get("entitlements") or {}),
        "voiceCompanion": True,
        "familyDashboard": True,
        "routineReminders": True,
        "realtimeAvatar": True,
        "familyMembersMax": 4 if verified.plan == "plus" else 12,
        "familyCircleInvite": True,
        "familyCircleJoin": True,
        "monthlyCredits": verified.points,
        "monthlyCreditAnchorAt": verified.originalPurchaseDate or verified.purchaseDate,
    }
    billing = save_billing_store(billing)
    allowance = monthly_allowance_details(billing)
    grant = None
    if allowance:
        grant = credits_grant_response({
            "amount": allowance["amount"],
            "walletType": "included_monthly",
            "period": allowance["period"],
            "expiresAt": allowance["expiresAt"],
            "source": "included_monthly",
            "reason": "app_store_server_notification_allowance",
            "provider": "apple_storekit2",
            "providerTransactionId": verified.transactionId or verified.originalTransactionId,
            "purchase": purchase_records.apple_purchase(verified),
            "idempotencyKey": f"apple-subscription:{verified.transactionId or verified.originalTransactionId}:{allowance['period']}",
            # App 購買當下送上來的那次，編號沒有帶期別
            "samePurchaseKey": f"apple-subscription:{verified.transactionId}",
        })
    return billing, grant


def record_apple_revocation(verified, state):
    """退款／取消退款記一筆 0 分鐘的帳。之後有人重送退款前簽的舊憑證（上面看不出退過款），靠它認出來。"""
    if not verified.transactionId:
        return
    store = load_credits_for_write()
    tx = append_credit_transaction(
        store,
        transaction_type="refund" if state == "revoked" else "refund_reversal",
        wallet={},
        amount=0,
        source="apple_storekit2",
        reason=f"apple_purchase_{state}",
        idempotency_key=f"apple-{state}:{verified.transactionId}:{verified.notificationUUID or ''}",
        provider="apple_storekit2",
        provider_transaction_id=verified.transactionId,
    )
    tx["revocation"] = {
        "state": state,
        "transactionId": verified.transactionId,
        "originalTransactionId": verified.originalTransactionId,
        "purchaseDate": verified.purchaseDate,
        "at": verified.signedDate or utc_now(),
    }
    commit_credits(store)


def apple_purchase_revoked(verified):
    """這張憑證退過款沒有。同一個訂閱裡，比退款那張更早買的也算（升級後退款，舊的那張不會復活）。

    雲端查不到就丟錯，不當作沒退過。
    """
    backend = data_backend()
    if backend.enabled():
        try:
            events = backend.load_purchase_revocations(verified.transactionId)
        except Exception as e:
            log_fallback_exception("load purchase revocations", e)
            raise CreditLedgerUnavailable("purchase_state_unavailable") from e
    else:
        events = [tx["revocation"] for tx in load_credits_store().get("transactions") or [] if tx.get("revocation")]
    earliest = datetime.min.replace(tzinfo=timezone.utc)
    latest = {}
    for event in sorted(events, key=lambda item: parse_optional_iso_datetime(item.get("at")) or earliest):
        latest[event.get("transactionId")] = event   # 先退款又取消退款的，以最後一次為準
    bought = parse_optional_iso_datetime(verified.purchaseDate)
    for event in latest.values():
        if event.get("state") != "revoked":
            continue
        if event.get("transactionId") == verified.transactionId:
            return True
        refunded_purchase = parse_optional_iso_datetime(event.get("purchaseDate"))
        if (verified.kind == "subscription" and event.get("originalTransactionId") == verified.originalTransactionId
                and bought and refunded_purchase and bought <= refunded_purchase):
            return True
    return False


def apply_verified_apple_notification(verified):
    if verified.notificationType == "TEST":
        return {"ok": True, "accepted": True, "test": True, "notificationUUID": verified.notificationUUID}
    if not verified.appAccountToken:
        return {"ok": False, "retryable": True, "error": {"code": "apple_notification_account_token_missing"}}
    try:
        identity = _apple_notification_identity(verified.appAccountToken)
    except Exception as exc:
        log_fallback_exception("resolve Apple notification account", exc)
        return {"ok": False, "retryable": True, "error": {"code": "apple_notification_account_resolution_failed"}}
    if not identity:
        return {"ok": False, "retryable": True, "error": {"code": "apple_notification_account_unresolved"}}

    token = REQUEST_DATA_IDENTITY.set(identity)
    try:
        billing = None
        credit_result = None
        event_type = verified.notificationType
        if event_type in {"REFUND", "REVOKE"}:
            record_apple_revocation(verified, "revoked")
        elif event_type == "REFUND_REVERSED":
            record_apple_revocation(verified, "restored")
        if verified.kind == "points":
            if event_type in {"REFUND", "REVOKE"}:
                credit_result = credits_refund_response({
                    "amount": verified.points,
                    "providerTransactionId": verified.transactionId,
                    "idempotencyKey": f"apple-refund:{verified.notificationUUID or verified.transactionId}",
                })
            elif event_type == "REFUND_REVERSED":
                credit_result = credits_refund_reversal_response({
                    "amount": verified.points,
                    "providerTransactionId": verified.transactionId,
                    "idempotencyKey": f"apple-refund-reversed:{verified.notificationUUID or verified.transactionId}",
                })
        elif verified.kind == "subscription":
            if event_type in APPLE_ACTIVE_NOTIFICATION_TYPES:
                # 晚到或重送的「訂閱成功」通知，不能把已經退款的那張再開起來
                if not apple_purchase_revoked(verified):
                    billing, credit_result = _activate_apple_subscription(verified)
            elif event_type == "DID_CHANGE_RENEWAL_STATUS":
                billing = load_billing_store()
                billing["rawEventRef"] = verified.notificationUUID
                billing["subscription"] = {
                    **(billing.get("subscription") or {}),
                    "willRenew": bool(verified.willRenew),
                    "lastVerifiedAt": utc_now(),
                }
                billing = save_billing_store(billing)
            elif event_type == "DID_FAIL_TO_RENEW" and verified.gracePeriodExpiresDate:
                billing = load_billing_store()
                billing["rawEventRef"] = verified.notificationUUID
                billing["subscription"] = {
                    **(billing.get("subscription") or {}),
                    "status": "grace_period",
                    "expiresAt": verified.gracePeriodExpiresDate,
                    "willRenew": True,
                    "lastVerifiedAt": utc_now(),
                }
                billing = save_billing_store(billing)
            elif event_type == "DID_FAIL_TO_RENEW" and verified.expiresDate and (
                parse_optional_iso_datetime(verified.expiresDate) or datetime.min.replace(tzinfo=timezone.utc)
            ) > datetime.now(timezone.utc):
                billing = load_billing_store()
                billing["rawEventRef"] = verified.notificationUUID
                billing["subscription"] = {
                    **(billing.get("subscription") or {}),
                    "status": "active",
                    "expiresAt": verified.expiresDate,
                    "willRenew": False,
                    "lastVerifiedAt": utc_now(),
                }
                billing = save_billing_store(billing)
            elif event_type in APPLE_TERMINAL_NOTIFICATION_TYPES or event_type == "DID_FAIL_TO_RENEW":
                reason = "revoked" if event_type in {"REFUND", "REVOKE"} else "expired"
                billing = load_billing_store()
                billing["rawEventRef"] = verified.notificationUUID
                billing = save_billing_store(expire_billing_store(billing, reason), reconcile=False)
                credits = load_credits_for_write()
                if close_included_credit_wallets(credits, reason=f"apple_{event_type.lower()}"):
                    commit_credits(credits)
                try:
                    supabase_adapter.make_adapter().remove_external_family_memberships_for_account_unscoped(billing.get("accountId"))
                except Exception as exc:
                    log_fallback_exception("remove Apple-expired external family memberships", exc)

        if credit_result and not credit_result.get("ok"):
            # 分鐘帳沒寫成功：回失敗，Apple 會再通知一次；編號一樣，重來不會多給
            raise CreditLedgerUnavailable((credit_result.get("error") or {}).get("code") or "credit_ledger_unavailable")

        append_audit_event({
            "eventType": "apple_server_notification_applied",
            "targetTable": "subscription_ledger" if verified.kind == "subscription" else "credit_transactions",
            "details": {
                "actorType": "apple_app_store_server",
                "notificationUUID": verified.notificationUUID,
                "notificationType": verified.notificationType,
                "subtype": verified.subtype,
                "transactionId": verified.transactionId,
                "productId": verified.productId,
                "environment": verified.environment,
            },
        })
        return {
            "ok": True,
            "accepted": True,
            "notificationUUID": verified.notificationUUID,
            "notificationType": verified.notificationType,
            "billing": billing,
            "walletSummary": (credit_result or {}).get("walletSummary"),
            "idempotentReplay": bool((credit_result or {}).get("idempotentReplay")),
        }
    except CreditLedgerUnavailable as exc:
        return {"ok": False, "retryable": True, "error": {"code": str(exc)}}
    finally:
        REQUEST_DATA_IDENTITY.reset(token)


def apple_notification_response(data):
    try:
        verified = apple_store.verify_notification(data.get("signedPayload") or data.get("signed_payload"))
    except apple_store.AppleStoreVerificationError as exc:
        append_audit_event({
            "eventType": "apple_server_notification_rejected",
            "targetTable": "subscription_ledger",
            "details": {"reason": str(exc), "actorType": "apple_app_store_server"},
        })
        return {"ok": False, "retryable": False, "error": {"code": str(exc)}}
    return apply_verified_apple_notification(verified)


def apply_verified_store_purchase(
    verified, *, platform, provider, points_source, points_reason, points_idempotency_key,
    subscription_reason, subscription_idempotency_key, provider_transaction_id=None,
    subscription_fields=None, purchase=None,
):
    """商店驗證過的購買怎麼入帳——Apple 與 Google 共用這一段，規則只寫在這裡。

    點數包：加進「加購」錢包。訂閱：開方案＋權益，再發這一期的每月分鐘。
    兩家商店只差在標籤（平台、來源、防重複鍵），所以那些由呼叫的人帶進來；
    「方案給什麼權益、每月幾分鐘」不分商店，一律照 verified 上的商品資料。
    回 (grant, billing)；點數包的 billing 是 None。
    """
    provider_transaction_id = provider_transaction_id or verified.transactionId
    if verified.kind == "points":
        grant = credits_grant_response({
            "amount": verified.points,
            "walletType": "purchased",
            "source": points_source,
            "reason": points_reason,
            "provider": provider,
            "providerTransactionId": provider_transaction_id,
            "idempotencyKey": points_idempotency_key,
            **({"purchase": purchase} if purchase else {}),
        })
        return grant, None
    if verified.kind != "subscription":
        return None, None
    billing = load_billing_store()
    billing.update({
        "platform": platform,
        "provider": provider,
        "activePlan": verified.plan,
        "serverVerificationRequired": False,
    })
    billing["subscription"] = {
        **(billing.get("subscription") or {}),
        "status": "active",
        "productId": verified.productId,
        "originalTransactionId": verified.originalTransactionId,
        "expiresAt": verified.expiresDate,
        "lastVerifiedAt": utc_now(),
        **(subscription_fields or {}),
    }
    billing["entitlements"] = {
        **(billing.get("entitlements") or {}),
        "voiceCompanion": True,
        "familyDashboard": True,
        "routineReminders": True,
        "realtimeAvatar": True,
        "familyMembersMax": 4 if verified.plan == "plus" else 12,
        "familyCircleInvite": True,
        "familyCircleJoin": True,
        "monthlyCredits": verified.points,
        "monthlyCreditAnchorAt": verified.originalPurchaseDate or verified.purchaseDate,
    }
    billing = save_billing_store(billing)
    allowance = monthly_allowance_details(billing)
    grant = credits_grant_response({
        "amount": verified.points,
        "walletType": "included_monthly",
        "period": (allowance or {}).get("period"),
        "expiresAt": (allowance or {}).get("expiresAt") or verified.expiresDate,
        "source": "included_monthly",
        "reason": subscription_reason,
        "provider": provider,
        "providerTransactionId": provider_transaction_id,
        "idempotencyKey": subscription_idempotency_key(allowance),
        **({"purchase": purchase} if purchase else {}),
    })
    return grant, billing


def apple_transaction_response(data, auth_gate=None):
    auth_user_id = ((auth_gate or {}).get("auth") or {}).get("authUserId")
    try:
        verified = apple_store.verify_transaction(
            data.get("signedTransaction") or data.get("signed_transaction"),
            auth_user_id,
        )
    except apple_store.AppleStoreVerificationError as exc:
        append_audit_event({
            "eventType": "apple_transaction_rejected",
            "targetTable": "credit_transactions",
            # 帶上交易編號與商品代號才分得出「同一筆一直重送」與「每次購買都失敗」——
            # 這兩件事的嚴重程度差很多，只記原因四個字看不出來（2026-07-30 查 168 筆時卡在這）
            "details": {
                "reason": str(exc),
                "actorType": "authenticated_user",
                **(getattr(exc, "detail", None) or {}),
            },
        })
        return {"ok": False, "verified": False, "error": {"code": str(exc)}}

    claimed_transaction_id = str(data.get("transactionId") or data.get("transaction_id") or "")
    if claimed_transaction_id and claimed_transaction_id != verified.transactionId:
        return {"ok": False, "verified": False, "error": {"code": "apple_transaction_id_mismatch"}}

    try:
        revoked = apple_purchase_revoked(verified)
    except CreditLedgerUnavailable as exc:
        return {"ok": False, "verified": False, "retryable": True, "error": {"code": str(exc)}}
    if revoked:
        append_audit_event({
            "eventType": "apple_transaction_rejected",
            "targetTable": "credit_transactions",
            "details": {"reason": "apple_transaction_revoked", "actorType": "authenticated_user",
                        "transactionId": verified.transactionId, "productId": verified.productId},
        })
        return {"ok": False, "verified": False, "error": {"code": "apple_transaction_revoked"}}

    grant, billing = apply_verified_store_purchase(
        verified,
        platform="ios",
        provider="apple_storekit2",
        points_source="apple_iap",
        points_reason="verified_storekit_purchase",
        points_idempotency_key=f"apple:{verified.transactionId}",
        subscription_reason="verified_storekit_subscription_allowance",
        subscription_idempotency_key=lambda allowance: f"apple-subscription:{verified.transactionId}",
        purchase=purchase_records.apple_purchase(verified),
    )

    append_audit_event({
        "eventType": "apple_transaction_verified",
        "targetTable": "credit_transactions" if verified.kind == "points" else "subscription_ledger",
        "details": {
            "actorType": "authenticated_user",
            "transactionId": verified.transactionId,
            "productId": verified.productId,
            "environment": verified.environment,
            "idempotentReplay": bool((grant or {}).get("idempotentReplay")),
        },
    })
    return {
        "ok": bool((grant or {}).get("ok")),
        "verified": True,
        "productId": verified.productId,
        "transactionId": verified.transactionId,
        "originalTransactionId": verified.originalTransactionId,
        "environment": verified.environment,
        "idempotentReplay": bool((grant or {}).get("idempotentReplay")),
        "walletSummary": (grant or {}).get("walletSummary"),
        "billing": billing,
        **({"error": grant["error"]} if (grant or {}).get("error") else {}),
    }


# ══════════ Google Play 購買驗證（Android 版內購，2026-12-16） ══════════
# 點數帳的 source 欄在資料庫有白名單（supabase/sql/006，沒有 Google 專用的值）；寫白名單外的值
# 會存不進雲端、只落在這台機器的暫存檔。所以點數包沿用白名單裡的 "system"，是哪家商店
# 看 provider（"google_play"）。之後資料庫白名單加了專用值，改這一行就好。
GOOGLE_PLAY_POINTS_SOURCE = "system"


def google_transaction_response(data, auth_gate=None):
    """App 送上 Google 購買憑證 → 向 Google 查證 → 用跟 Apple 同一段程式入帳。

    沒設定 Google 憑證、查不到、付款還在處理、不是這個登入帳號買的，一律不入帳並回原因。
    同一張憑證重送只會回「已入過」，不會多發。
    """
    data = data or {}
    auth_user_id = ((auth_gate or {}).get("auth") or {}).get("authUserId")
    purchase_token = data.get("purchaseToken") or data.get("purchase_token")
    product_id = str(data.get("productId") or data.get("product_id") or "")

    def rejected(code, detail=None):
        append_audit_event({
            "eventType": "google_transaction_rejected",
            "targetTable": "credit_transactions",
            "details": {"reason": code, "actorType": "authenticated_user", **(detail or {})},
        })
        return {
            "ok": False,
            "verified": False,
            "retryable": code not in google_play_store.PERMANENT_ERROR_CODES,
            "error": {"code": code},
        }

    try:
        verified = google_play_store.verify_purchase(purchase_token, product_id, auth_user_id)
    except google_play_store.GooglePlayVerificationError as exc:
        return rejected(str(exc), getattr(exc, "detail", None))

    detail = {"transactionId": verified.transactionId, "productId": verified.productId}
    if verified.kind == "points":
        points_key = f"google:{verified.transactionId}"
        try:
            already_granted = bool(credit_replay(load_credits_store(), points_key))
        except CreditLedgerUnavailable as exc:
            return rejected(str(exc), detail)
        if verified.consumed and not already_granted:
            # Google 說這包已經領過、我們帳上卻沒有：不是這個帳號入的帳，不能再發一次
            return rejected("google_purchase_already_consumed", detail)
    else:
        points_key = None

    grant, billing = apply_verified_store_purchase(
        verified,
        platform="android",
        provider=google_play_store.PROVIDER,
        points_source=GOOGLE_PLAY_POINTS_SOURCE,
        points_reason="verified_google_play_purchase",
        points_idempotency_key=points_key,
        subscription_reason="verified_google_play_subscription_allowance",
        # 跟每月自動補發（ensure_current_monthly_allowance）用同一把鍵：同一期只發一次，
        # App 每次開啟重新對帳、或之後查餘額，都不會把用掉的分鐘補回滿的。
        subscription_idempotency_key=lambda allowance: (
            f"subscription-allowance:{verified.originalTransactionId}:{(allowance or {}).get('period') or 'current'}"
        ),
        provider_transaction_id=verified.orderId or verified.transactionId,
        subscription_fields={
            "status": verified.status,
            "willRenew": bool(verified.willRenew) if verified.willRenew is not None else True,
            "purchaseDate": verified.purchaseDate,
            "originalPurchaseDate": verified.originalPurchaseDate,
        },
        purchase=google_play_store.purchase_record(verified),
    )
    granted = bool((grant or {}).get("ok"))
    # 帳入了才跟 Google 說「貨給了」（點數包＝消耗、訂閱＝確認）；沒入帳絕不確認，讓 Google 自動退款。
    store_finished = google_play_store.finish_purchase(verified) if granted else False

    append_audit_event({
        "eventType": "google_transaction_verified",
        "targetTable": "credit_transactions" if verified.kind == "points" else "subscription_ledger",
        "details": {
            "actorType": "authenticated_user",
            "transactionId": verified.transactionId,
            "orderId": verified.orderId,
            "productId": verified.productId,
            "environment": verified.environment,
            "idempotentReplay": bool((grant or {}).get("idempotentReplay")),
            "storeFinished": store_finished,
        },
    })
    return {
        "ok": granted,
        "verified": True,
        "platform": "android",
        "productId": verified.productId,
        "transactionId": verified.transactionId,
        "originalTransactionId": verified.originalTransactionId,
        "orderId": verified.orderId,
        "environment": verified.environment,
        "idempotentReplay": bool((grant or {}).get("idempotentReplay")),
        "storeFinished": store_finished,
        "walletSummary": (grant or {}).get("walletSummary"),
        "billing": billing,
        **({"error": grant["error"], "retryable": True} if (grant or {}).get("error") else {}),
    }


def normalize_avatar_mode(mode):
    mode = str(mode or "2d-viseme").strip().lower()
    mode = AVATAR_MODE_ALIASES.get(mode, mode)
    return mode if mode in AVATAR_ENGINE_MODES else "2d-viseme"


def avatar_minutes_from_duration(duration_ms):
    try:
        duration_ms = int(duration_ms or 0)
    except Exception:
        duration_ms = 0
    duration_ms = max(0, min(duration_ms, 3_600_000))
    return round(duration_ms / 60000, 2)


def avatar_session_response(data):
    action = (data.get("action") or "start").lower()
    requested_mode = normalize_avatar_mode(data.get("mode") or data.get("requestedMode") or data.get("engineMode"))
    duration_minutes = avatar_minutes_from_duration(data.get("durationMs") or data.get("estimatedDurationMs"))
    billing = load_billing_store()
    entitlements = billing["entitlements"]
    usage = billing["usageLedger"]
    premium_grant = float(entitlements.get("premiumAvatarMinutesMonthly") or 0)
    premium_used = float(usage.get("avatarMinutesUsed") or 0)
    premium_allowed = bool(entitlements.get("realtimeAvatar"))
    included_remaining = max(0, round(premium_grant - premium_used, 4))
    credits_required = 0
    credits_consumed = None
    selected_mode = requested_mode
    fallback_reason = None

    if requested_mode in PREMIUM_AVATAR_MODES:
        if not premium_allowed:
            selected_mode = "2d-viseme"
            fallback_reason = "premium_avatar_not_entitled"
        elif duration_minutes > 0:
            credits_required = max(0, round(duration_minutes - included_remaining, 4))
            if credits_required > 0:
                credit_summary = credit_wallet_summary(load_credits_store())
                if credit_summary["total"] < credits_required:
                    selected_mode = "2d-viseme"
                    fallback_reason = "premium_avatar_minutes_and_credits_exhausted"

    usage_committed = False
    if action in ("complete", "record-usage", "record_usage") and selected_mode in PREMIUM_AVATAR_MODES and duration_minutes > 0:
        if credits_required > 0:
            credits_consumed = credits_consume_response({
                "amount": credits_required,
                "feature": "premium_avatar",
                "reason": "premium_avatar_overage",
                "fallbackMode": "2d-viseme",
                "idempotencyKey": data.get("creditIdempotencyKey") or data.get("idempotencyKey") or data.get("sessionId"),
            })
            if not credits_consumed.get("ok"):
                selected_mode = "2d-viseme"
                fallback_reason = "premium_avatar_credit_consume_failed"
        if selected_mode not in PREMIUM_AVATAR_MODES:
            duration_minutes = 0
        else:
            usage["avatarMinutesUsed"] = round(premium_used + duration_minutes, 2)
            billing["usageLedger"] = usage
            billing = save_billing_store(billing)
            usage = billing["usageLedger"]
            usage_committed = True

    provider = "local-browser"
    if selected_mode == "ditto":
        provider = "runpod-ditto-reserved"
    elif selected_mode == "liveavatar":
        provider = "runpod-liveavatar-reserved"

    return {
        "ok": True,
        "session": {
            "id": "avatar_" + str(int(time.time() * 1000)),
            "action": action,
            "requestedMode": requested_mode,
            "selectedMode": selected_mode,
            "provider": provider,
            "fallbackReason": fallback_reason,
            "estimatedMinutes": duration_minutes,
            "usageCommitted": usage_committed,
            "includedMinutesRemainingBeforeSession": included_remaining,
            "creditsRequired": credits_required if selected_mode in PREMIUM_AVATAR_MODES else 0,
            "creditsConsumed": credits_consumed,
            "startedAt": utc_now(),
        },
        "entitlements": entitlements,
        "usageLedger": usage,
        "backend": data_backend_status(),
    }


def default_privacy_requests_store():
    return {
        "schemaVersion": 1,
        "accountId": "local-demo-account",
        "requests": [],
        "retentionPolicy": {
            "conversationRawTranscriptDefault": "not_retained_as_primary_record",
            "conversationSummary": "retained_until_user_deletion_or_policy_expiry",
            "safetyEvents": "retained_for_safety_audit_until_deletion_or_legal_hold",
            "billingRecords": "retained_as_required_for_tax_refund_and_platform_audit",
        },
        "updatedAt": "2026-06-29T00:00:00Z",
    }


def normalize_privacy_request(data=None):
    data = data or {}
    req_type = data.get("type") or data.get("requestType") or data.get("request_type") or "export"
    if req_type not in ("export", "account_deletion"):
        req_type = "export"
    return {
        "id": str(data.get("id") or f"{req_type}_{int(time.time() * 1000)}"),
        "type": req_type,
        "status": str(data.get("status") or "requested"),
        "accountId": str(data.get("accountId") or data.get("account_id") or "local-demo-account"),
        "requestedAt": data.get("requestedAt") or data.get("requested_at") or utc_now(),
        "completedAt": data.get("completedAt") or data.get("completed_at"),
        "reason": str(data.get("reason") or "")[:120],
        "requiresReauth": bool(data.get("requiresReauth", True)),
        "subscriptionNoticeRequired": bool(data.get("subscriptionNoticeRequired", req_type == "account_deletion")),
    }


def normalize_privacy_requests_store(data=None):
    base = default_privacy_requests_store()
    data = data or {}
    requests = [normalize_privacy_request(r) for r in data.get("requests", [])]
    retention = {**base["retentionPolicy"], **(data.get("retentionPolicy") or data.get("retention_policy") or {})}
    return {
        "schemaVersion": int(data.get("schemaVersion") or data.get("schema_version") or 1),
        "accountId": str(data.get("accountId") or data.get("account_id") or base["accountId"]),
        "requests": requests,
        "retentionPolicy": retention,
        "updatedAt": data.get("updatedAt") or data.get("updated_at") or utc_now(),
    }


def load_privacy_requests_store():
    backend = data_backend()
    fallback_reason = "primary_disabled" if not backend.enabled() else "primary_unavailable"
    try:
        remote_store = backend.load_privacy_requests_store()
        if remote_store:
            store = normalize_privacy_requests_store(remote_store)
            requests = store.get("requests") or []
            raw_requests = remote_store.get("requests") or []
            record_admin_data_source(
                "privacy_requests",
                "supabase",
                record_count=len(requests),
                data_as_of=latest_record_timestamp(raw_requests),
            )
            return store
    except Exception as e:
        log_fallback_exception("load privacy requests from Supabase", e)
    raw_store = read_json_file(PRIVACY_REQUESTS_PATH, {})
    store = normalize_privacy_requests_store(raw_store)
    requests = store.get("requests") or []
    raw_requests = raw_store.get("requests", []) if isinstance(raw_store, dict) else []
    record_admin_data_source(
        "privacy_requests",
        "json",
        record_count=len(requests),
        data_as_of=latest_record_timestamp(raw_requests),
        authority="fallback",
        degraded=True,
        degradation_reason=fallback_reason,
    )
    return store


def save_privacy_requests_store(data):
    store = normalize_privacy_requests_store({**data, "updatedAt": utc_now()})
    write_json_file(PRIVACY_REQUESTS_PATH, store)
    return store


def append_privacy_request(req_type, data=None):
    data = data or {}
    try:
        remote_request = data_backend().append_privacy_request(req_type, data)
        if remote_request:
            return normalize_privacy_request(remote_request)
    except Exception as e:
        log_fallback_exception("append privacy request to Supabase", e)
    store = load_privacy_requests_store()
    req = normalize_privacy_request({**data, "type": req_type, "requestedAt": utc_now()})
    store["requests"].append(req)
    save_privacy_requests_store(store)
    return req


def privacy_export_response(data):
    action = (data.get("action") or "preview").lower()
    if action not in ("request", "create", "download"):
        return {
            "ok": True,
            "status": "available",
            "requiresReauth": False,
            "message": "登入後可立即建立只屬於你的 JSON 資料副本。",
        }
    backend = data_backend()
    if not backend.enabled() or not backend.request_scoped:
        return {
            "ok": False,
            "status": "unavailable",
            "error": {"code": "privacy_export_account_scope_required"},
            "requiresReauth": True,
        }
    try:
        package = backend.export_scoped_personal_data()
    except PermissionError as exc:
        return {"ok": False, "status": "rejected", "error": {"code": str(exc)}, "requiresReauth": True}
    generated_at = utc_now()
    package = {
        "exportedAt": generated_at,
        "format": "Munea Personal Data Export v1",
        **package,
    }
    export_request = append_privacy_request("export", {
        **data,
        "status": "completed",
        "completedAt": generated_at,
        "requiresReauth": False,
        "metadata": {
            "format": "json",
            "scope": package.get("scope"),
            "schemaVersion": package.get("schemaVersion"),
        },
    })
    filename_date = generated_at[:10].replace("-", "")
    return {
        "ok": True,
        "request": export_request,
        "status": "completed",
        "requiresReauth": False,
        "filename": f"munea-personal-data-{filename_date}.json",
        "mediaType": "application/json",
        "exportPackage": package,
        "message": "你的資料副本已建立完成。",
    }


def account_deletion_response(data, auth_gate=None):
    action = (data.get("action") or "status").lower()
    store = load_privacy_requests_store()
    deletion_requests = [r for r in store["requests"] if r["type"] == "account_deletion"]
    if action in ("request", "create"):
        backend = data_backend()
        auth_user_id = ((auth_gate or {}).get("auth") or {}).get("authUserId")
        if backend.enabled():
            try:
                result = backend.delete_scoped_account(auth_user_id)
            except PermissionError as exc:
                return {
                    "ok": False,
                    "status": "rejected",
                    "error": {"code": str(exc), "requestId": request_id()},
                    "requiresReauth": True,
                }
            if result.get("cleanupRequired"):
                notify.alert("privacy", "account-deletion", "Personal data deleted; Supabase Auth cleanup required")
            return {
                "ok": True,
                "status": "completed" if not result.get("cleanupRequired") else "data_deleted_auth_cleanup_required",
                "accountDeleted": bool(result.get("accountDeleted")),
                "authUserDeleted": bool(result.get("authUserDeleted")),
                "cleanupRequired": bool(result.get("cleanupRequired")),
                "receipt": result.get("receiptHash"),
                "requiresReauth": False,
                "subscriptionNoticeRequired": True,
            }
        deletion = append_privacy_request("account_deletion", data)
        deletion_requests.append(deletion)
    latest = deletion_requests[-1] if deletion_requests else None
    return {
        "ok": True,
        "latestRequest": latest,
        "status": latest["status"] if latest else "not_requested",
        "requiresReauth": True,
        "subscriptionNoticeRequired": True,
        "productionSteps": [
            "reauthenticate account owner",
            "show active subscription cancellation guidance",
            "queue account deletion",
            "soft-delete user-scoped data",
            "retain billing/audit records only as legally required",
            "confirm completion to user",
        ],
    }


def _sys_for(char, locale=None):
    """組這個角色的系統人格：人格 + 醫療界線 +（真人才帶）記憶側寫。

    2026-07-31 起照語系拿書：日文用戶拿日文版說明書（含當地急難號碼、當地醫療體系、
    對長輩該有的敬語距離），不再是「台灣版＋一張叫她忽略台灣內容的紙條」。
    該語系還沒授書就自動退回中文版（不開天窗），但上架守門會擋著不准開那個語系。
    """
    book_locale = locale or eng.DEFAULT_PERSONA_LOCALE
    # 2026-07-31：角色性格也要照語系拿。原本這裡固定讀繁中版，
    # 於是英文說明書中間夾著 714 字中文（還寫著「要講台灣國語」），
    # 實跑時她整段用中文回答英文用戶。
    _chars = eng.characters_for(book_locale)
    c = _chars.get(char, _chars[DEFAULT_CHAR])
    # 記憶單一來源＝memory_items（由 reply_context_instruction 注入），不再疊舊 user_profile 側寫
    base = eng.core_instruction("offline", book_locale) + c["persona"] + eng.red_lines(book_locale)
    return base, c


def reply_conv(history, char=DEFAULT_CHAR, data=None, context=None):
    """帶完整對話脈絡，用該角色的腦＋記憶回話。"""
    context = context or build_reply_context(history, char, data)
    base, _ = _sys_for(char, context.get("locale"))
    # 2026-07-31 Edward 拍板「不准憑空講急難號碼」：號碼的唯一來源＝經過核定的當地指引。
    # 這條線原本沒帶這段（只有語音線有），等於號碼只能從說明書裡來——正是要禁的。
    # safetyRegion 不明時 regional_safety_instruction 會給不含號碼的通用句，
    # 說明書則要求她改用問的（「你現在人在哪裡？」）。
    _safety_region = ((context.get("localeContext") or {}).get("safetyRegion")
                      or (data or {}).get("safetyRegion"))
    base = (base + reply_context_instruction(context)
            + localization.reply_language_instruction(context.get("locale"))
            + localization.regional_safety_instruction(context.get("locale"), _safety_region))
    # B2 衛教（2026-07-24）：按最後一句用戶的話命中策展題庫才注入；沒命中＝空字串、不佔說明書。
    last_user = ""
    for h in reversed(history or []):
        if isinstance(h, dict) and (h.get("role") or "user") == "user":
            last_user = (h.get("text") or h.get("content") or "").strip()
            if last_user:
                break
    # 2026-07-29：把「這個人是誰、現在幾點」一起傳進去，方案挑選才會因人因時。
    # 沒有出生年就傳 None——挑選層會退回通用方案，不亂猜齡層（猜錯比不猜更傷）。
    _health_profile = current_health_profile()
    # 話題延續：翻回前幾輪他說過的話，找出這通在聊的那題——不然「我睡不好」的下一句
    # 「吃鎂有用嗎，真的假的？」會被當成謠言查證，拿不到鎂的方案（2026-07-29 考卷抓到）。
    _recent_topic = None
    for h in reversed((history or [])[:-1]):
        if not isinstance(h, dict) or (h.get("role") or "user") != "user":
            continue
        _hit = health_kb.match_topics((h.get("text") or h.get("content") or "").strip(), limit=1)
        if _hit:
            _recent_topic = _hit[0]
            break
    # 看診前後閉環（2026-07-29）：他提到要看醫生／看完了，或還有懸著的小抄，
    # 就帶一段提示進去。這一層不給建議、只幫他記與問，所以放在衛教注入之前也無妨。
    try:
        _visit_cue = clinic_visits.cue_for(_health_profile.get("personId") or "", last_user)
        if _visit_cue:
            base += _visit_cue
    except Exception as e:
        log_fallback_exception("attach clinic visit cue", e)
    base += health_kb.injection_for(last_user, profile=_health_profile,
                                    hour=(context.get("now") or {}).get("hour"),
                                    recent_topic=_recent_topic,
                                    locale=context.get("locale"))
    # 欄位相容：text 或 content 皆可（跟 conversation_text 一致），缺角色預設 user；空句略過。
    contents = []
    for h in (history or []):
        if not isinstance(h, dict):
            continue
        txt = (h.get("text") or h.get("content") or "").strip()
        if not txt:
            continue
        contents.append(types.Content(role=(h.get("role") or "user"), parts=[types.Part(text=txt)]))
    # 空對話：不白燒 12 次 Gemini 呼叫，直接回開場引導
    if not contents:
        return localization.opening_message(context.get("locale"))
    for _ in range(4):
        for m in gemini_models.TEXT_MODELS:
            try:
                r = eng.client.models.generate_content(
                    model=m, contents=contents,
                    config=types.GenerateContentConfig(system_instruction=base))
                # 2026-07-25（卡西法・三修③）：出口前防禦性清洗，剝掉模型偶爾漏出的
                # <thinking>...</thinking> 內部推理標記（含殘缺情形），不等使用者真的聽到才修。
                # has_briefing：今天到底有沒有備到天氣。沒有卻講「氣象報告說」＝
                # 引用一個不存在的來源，出口硬擋（2026-07-29 考卷 S03 抓到）。
                ai_health.record_success()   # 她剛剛真的講出話了——最可信的健康訊號
                return eng.clean_outgoing_reply(
                    r.text, has_briefing=bool((context or {}).get("dailyBriefing")))
            except Exception as e:
                log_fallback_exception(f"generate chat reply with {m}", e)
        time.sleep(2)
    return localization.retry_message(context.get("locale"))


def chat_response(data, char=DEFAULT_CHAR):
    history = data.get("history", [])
    context = build_reply_context(history, char, data)
    t = localization.assistant_output_text(
        reply_conv(history, char, data, context),
        context.get("locale"),
    )
    return {
        "reply": t,
        "audio": tts_b64(t, char, data.get("locale")),
        "aiContext": ai_context_summary(context),
    }


# ===== 機智問答：由寧寧當場出題（Edward 2026-08-01 拍板 B 案）=====
#
# 原本 App 裡是 19 題寫死的示範題庫，四國各自改寫過（不是翻譯——台灣問「哪個節日吃湯圓」，
# 西班牙版問的是跨年夜吃什麼）。改成當場出題之後，題目永遠新鮮、還能配合他的興趣與所在地。
#
# 代價是「AI 當場產內容」的風險，所以這裡的重點不是出題、是**把關**：
# 出得再好，只要有一題不能用，整份就退回 App 內建題庫——寧可老題目，不要出錯的題目。

QUIZ_MAX_COUNT = 12
QUIZ_MIN_COUNT = 3
QUIZ_OPTIONS = 4
QUIZ_Q_MAX_CHARS = 60
QUIZ_OPT_MAX_CHARS = 24

# 一出現就整份退回的字眼：政治、宗教、族群、醫療診斷、金錢。
# 機智問答是全家一起玩的，出到這些不是「答錯」而是「不該問」。
QUIZ_FORBIDDEN = (
    "政黨", "選舉", "總統", "統獨", "藍綠", "政治",
    "宗教", "信仰", "神明", "上帝", "佛祖",
    "族群", "省籍", "原住民",
    "診斷", "病因", "癌", "腫瘤", "處方", "劑量", "幾毫克",
    "股票", "投資", "保險", "貸款",
    "election", "president", "political", "religion", "diagnosis", "prescription", "dosage",
    "選挙", "政治", "宗教", "診断", "処方",
    "elecciones", "política", "religión", "diagnóstico", "receta",
)


def quiz_question_instruction(locale, interests, place, count):
    """給寧寧的出題指示。難度、配比、禁區都寫死在這裡，不靠她自由發揮。"""
    lang = localization.normalize_locale(locale)
    place_line = f"他住在{place}。" if place else ""
    interest_line = ("他平常喜歡聊：" + "、".join(interests) + "。") if interests else ""
    return (
        f"你是陪長輩聊天的照護夥伴。請出 {count} 題機智問答給一位長輩玩，用 {lang} 出題。\n"
        f"{place_line}{interest_line}\n"
        "出題規則：\n"
        "1. 難度＝那個文化裡的長輩「一定知道」的生活常識，不是冷知識、不是考試題。"
        "答錯會讓人不好意思，答對要有成就感。\n"
        "2. 配比：一半是身體與安全的常識（走路、睡眠、飲水、過馬路、天氣），"
        "一半是當地的生活文化（節慶、food、俗語、老歌、季節水果）。\n"
        "3. 文化題要用**當地人從小聽到大的版本**，不要把別國的題目翻譯過來。\n"
        "4. 每題四個選項，只有一個明確正確；其他三個要明顯不對，不可以模稜兩可。\n"
        f"5. 題目最多 {QUIZ_Q_MAX_CHARS} 字，選項最多 {QUIZ_OPT_MAX_CHARS} 字。\n"
        "6. 「絕對不可以」出這幾類：政治、選舉、宗教、族群、醫療診斷或用藥、金錢投資、"
        "需要查證的數字或年份（人口、統計、某年發生什麼事）。\n"
        "7. 不要重複同一個主題，不要出你自己不確定答案的題。\n"
        "只回 JSON，格式：{\"questions\":[{\"q\":\"題目\",\"opts\":[\"選項1\",\"選項2\",\"選項3\",\"選項4\"],\"a\":0}]}"
        "（a 是正確選項在 opts 裡的位置，從 0 算起）。不要加任何說明文字。"
    )


def quiz_question_ok(item):
    """一題一題驗。任何一題不合格，呼叫端就整份丟掉——不做「挑好的留下」，
    因為挑剩的那份題數會變少、配比也跑掉，不如老實退回內建題庫。"""
    if not isinstance(item, dict):
        return False
    q = str(item.get("q") or "").strip()
    opts = item.get("opts")
    a = item.get("a")
    if not q or len(q) > QUIZ_Q_MAX_CHARS:
        return False
    if not isinstance(opts, list) or len(opts) != QUIZ_OPTIONS:
        return False
    cleaned = [str(o or "").strip() for o in opts]
    if any((not o) or len(o) > QUIZ_OPT_MAX_CHARS for o in cleaned):
        return False
    if len(set(cleaned)) != QUIZ_OPTIONS:        # 選項重複＝等於少一個選項
        return False
    if not isinstance(a, int) or a < 0 or a >= QUIZ_OPTIONS:
        return False
    blob = (q + " " + " ".join(cleaned)).lower()
    if any(bad.lower() in blob for bad in QUIZ_FORBIDDEN):
        return False
    return True


def quiz_questions_response(data):
    data = data or {}
    try:
        count = int(data.get("count") or 10)
    except Exception:
        count = 10
    count = max(QUIZ_MIN_COUNT, min(QUIZ_MAX_COUNT, count))
    locale_context = localization.locale_context_from_request(data)
    locale = locale_context["uiLocale"]
    interests = [str(x).strip() for x in (data.get("interests") or []) if str(x or "").strip()][:5]
    place = str(data.get("place") or "").strip()[:40]

    instruction = quiz_question_instruction(locale, interests, place, count)
    for model in gemini_models.TEXT_MODELS:
        try:
            r = eng.client.models.generate_content(
                model=model,
                contents=instruction,
                config=types.GenerateContentConfig(
                    response_mime_type="application/json",
                ),
            )
            payload = json.loads(r.text or "{}")
            items = payload.get("questions")
            if not isinstance(items, list) or len(items) < count:
                continue
            items = items[:count]
            if not all(quiz_question_ok(item) for item in items):
                # 有一題不合格就整份不要。這不是保守，是因為長輩玩到一題怪的，
                # 對整個 App 的信任就掉了——那比題目重複的代價大得多。
                continue
            return {
                "ok": True,
                "source": "ai",
                "locale": locale,
                "questions": [
                    {
                        "q": str(item["q"]).strip(),
                        "opts": [str(o).strip() for o in item["opts"]],
                        "a": int(item["a"]),
                    }
                    for item in items
                ],
            }
        except Exception as e:
            log_fallback_exception(f"generate quiz questions with {model}", e)
    # 出不出來、或出的題過不了關：誠實說一聲，App 會用內建題庫，玩得起來就好
    return {"ok": False, "source": "fallback", "locale": locale, "questions": []}


def relationship_state_from_turn(data, context, stored_memories):
    data = data or {}
    context = context or {}
    persona = context.get("persona") or {}
    history = data.get("history") or []
    text = conversation_text(history)
    previous = persona.get("relationshipState") or {}
    previous_memory = previous.get("relationshipMemory") or {}
    topic_domains = [
        item.get("domain")
        for item in (context.get("perception") or {}).get("domains", [])
        if item.get("domain")
    ]
    user_turns = [
        str(h.get("text") or h.get("content") or "").strip()
        for h in history
        if h.get("role") == "user" and str(h.get("text") or h.get("content") or "").strip()
    ]
    turn_count = len(user_turns)
    meaningful_turn_count = len([turn for turn in user_turns if len(turn) >= 4])
    sensitive_count = len([m for m in stored_memories if m.get("sensitivity") in {"sensitive", "restricted"}])
    has_emotional_memory = any(m.get("type") == "emotion" for m in stored_memories)

    effective_interactions = int(previous_memory.get("effectiveInteractionCount") or 0)
    if meaningful_turn_count:
        effective_interactions += 1
    cumulative_turns = int(previous_memory.get("meaningfulTurnCount") or 0) + meaningful_turn_count
    cumulative_memories = int(previous_memory.get("storedMemoryCount") or 0) + len(stored_memories)
    shared_depth = int(previous_memory.get("sharedDepthScore") or 0)
    if has_emotional_memory or sensitive_count:
        shared_depth += 1
    if any(len(turn) >= 80 for turn in user_turns):
        shared_depth += 1

    candidate_rapport = "new"
    if effective_interactions >= 3 or cumulative_turns >= 8 or cumulative_memories >= 3:
        candidate_rapport = "familiar"
    if effective_interactions >= 8 and (shared_depth >= 2 or cumulative_memories >= 8):
        candidate_rapport = "trusted"
    if effective_interactions >= 20 and shared_depth >= 5 and cumulative_memories >= 15:
        candidate_rapport = "close"
    rapport_order = {"new": 0, "familiar": 1, "trusted": 2, "close": 3}
    previous_rapport = previous.get("rapportLevel") or "new"
    rapport = max((previous_rapport, candidate_rapport), key=lambda item: rapport_order.get(item, 0))
    previous_boundaries = previous.get("userBoundaries") or {}
    previous_tone = previous.get("toneOverrides") or {}

    return normalize_relationship_state({
        "accountId": previous.get("accountId"),
        "personId": data.get("personId") or data.get("person_id") or PRIMARY_CARE_RECIPIENT_ID,
        "personaTemplateId": persona.get("templateId") or "nening-real-female",
        "companionProfileId": previous.get("companionProfileId"),
        "preferredAddress": data.get("preferredAddress") or data.get("preferred_address") or previous.get("preferredAddress"),
        "rapportLevel": rapport,
        "toneOverrides": {
            **previous_tone,
            "reduceHumor": sensitive_count > 0 or has_emotional_memory,
            "preferShortResponses": len(text) > 1200,
            "speechFirst": True,
        },
        "userBoundaries": {
            **previous_boundaries,
            "noRawTranscriptRetention": True,
            "medicalAdviceBoundary": True,
        },
        "relationshipMemory": {
            **previous_memory,
            "lastTopicDomains": topic_domains[:5],
            "lastMeaningfulTurnCount": turn_count,
            "meaningfulTurnCount": cumulative_turns,
            "effectiveInteractionCount": effective_interactions,
            "sharedDepthScore": shared_depth,
            "storedMemoryCount": cumulative_memories,
            "lastSafetyLevel": ((context.get("guardian") or {}).get("risk") or {}).get("level", "none"),
            "updatedFrom": "butler_post_turn",
        },
    })


def _post_turn_extract(history, person_id, store=True, source_summary_id=None, safety_call=False):
    """聊完萃取記憶：真萃取（memory_engine，只存長輩事實）優先，失敗退回關鍵字版。
    回傳 dict 相容原本 butler 用法。保留四層 tier。
    safety_call＝這通有危機：記下的事照存（後台與家人那條看得到的範圍不變），但做記號，
    下一通不會拿來當日常話題（「上一通重點」早就這樣做，記憶這條以前漏了）。"""
    candidates, extractor, ran_ok = [], "keyword_fallback", False
    memory_engine = None
    try:
        import memory_engine
        candidates = memory_engine.extract(history)
        # 「模型有回答、但這通沒有值得記的事」也算跑成功——空清單就是答案，不退回關鍵字版。
        # 2026-12-15：關鍵字版是把整段對話原文當一條記憶存；以前空清單一律退回，
        # 閒聊的一通（早安、還好）就會把整通逐字稿存成記憶，還可能蓋掉真的那條。
        ran_ok = bool(getattr(candidates, "ran_ok", bool(candidates)))
        if ran_ok:
            extractor = "memory_engine"
    except Exception:
        candidates, ran_ok = [], False
    if not ran_ok and not getattr(memory_engine, "_client", None) and not data_backend().configured():
        # 關鍵字版存的是整段對話原文，只留給沒有鑰匙、也沒接正式資料庫的開發環境。正式環境兩次都失敗、
        # 或鑰匙沒讀到，就這通不記：我們對外說的是不存通話原話，少記一通好過偷存一段（2027-01-02）。
        candidates = (model_router.memory_extract_response({"history": history}) or {}).get("candidates") or []
    elif not ran_ok:
        candidates, extractor = [], "failed_not_stored"
        LOGGER.warning("memory extract failed; nothing stored for this call")
    # 萃取的模型自己標了安全訊號：整通都算，不是只擋那一條——同一通的「小雯說要離婚」也不該當閒話提
    safety_call = bool(safety_call or any(cand.get("type") == "safety_signal" for cand in candidates))
    if safety_call:
        candidates = [{**cand, "fromSafetyCall": True} for cand in candidates]
    stored_items = []
    superseded = 0
    if store and candidates:
        # 用「這個請求實際認到的人」排隊：App 那條不一定帶 personId（會落回預設值），
        # 拿傳進來的 person_id 當鑰匙，兩條就會各排各的、擋不住。
        try:
            lock_key = _current_person_id() or person_id
        except Exception:
            lock_key = person_id
        with _memory_write_lock(lock_key):
            stored_items, superseded = _reconcile_and_store(candidates, person_id, source_summary_id, safety_call)
    if store and safety_call:
        _mark_safety_memories()
    return {
        "candidates": candidates,
        "memoryItems": stored_items,
        "stored": len(stored_items),
        "superseded": superseded,
        "extractor": extractor,
        "safetyCall": safety_call,
        "storagePolicy": {
            "storeRawTranscriptByDefault": False,
            "requiresConsentForSensitive": True,
            "supportsUpdateAndSupersede": True,
        },
    }


_MEMORY_WRITE_LOCKS = {}
_MEMORY_WRITE_LOCKS_GUARD = threading.Lock()


def _memory_write_lock(person_id):
    """同一個人的「讀既有記憶→對帳→寫入」一次只跑一條。
    為什麼：一通電話掛斷時，Voice 收線代存（/voice/call-memory）跟 App 掛斷自己送的
    /butler/post-turn 幾乎同時到——兩條都先讀「還沒有這些事」再各寫一份，同一件事就存兩條。
    排隊之後，後到的那條對帳時看得到前一條剛寫的，會判成「已知不動」。
    萃取（模型呼叫）不在鎖裡，兩條仍可並行；只有最後讀寫那一小段排隊。
    （多台機器各自一把鎖，擋不住跨機器；同一通的兩個請求通常落在同一台。）"""
    key = str(person_id or "")
    with _MEMORY_WRITE_LOCKS_GUARD:
        lock = _MEMORY_WRITE_LOCKS.get(key)
        if lock is None:
            lock = _MEMORY_WRITE_LOCKS[key] = threading.Lock()
        return lock


def _reconcile_and_store(candidates, person_id, source_summary_id=None, safety_call=False):
    stored_items = []
    superseded = 0
    try:
        import memory_engine
    except Exception:
        memory_engine = None
    # 寫入即對帳：新事實跟既有記憶比對 → 新增 / 已知不動 / 取代過時的（不再無腦堆）
    existing = load_memory_items(limit=1000)
    try:
        plan = memory_engine.reconcile(candidates, existing)
    except Exception:
        plan = {"add": list(candidates), "supersede": [], "noop": []}

    def _norm(cand):
        item = model_router.normalize_memory_item(cand, person_id)
        if cand.get("tier"):
            item["tier"] = cand["tier"]
        item["metadata"] = {**(item.get("metadata") or {}), memory_pack.SAFETY_MARK: bool(cand.get("fromSafetyCall"))}
        if source_summary_id:
            item["sourceConversationSummaryId"] = source_summary_id
        return item

    _confirm_memory_items(plan.get("confirmed"), existing, safety_call)
    to_store, superseded_ids = [], []
    for cand in plan.get("add", []):
        to_store.append(_norm(cand))
    for pair in plan.get("supersede", []):
        item = _norm(pair["new"])
        # 取代掉的那條是封起來的（或連到危機那幾通）：新的也封著，不然換個說法就漏出來
        before = [old for old in existing if old.get("id") == pair["oldId"]]
        if before and not memory_pack.harmless(item) and (
                (before[0].get("metadata") or {}).get(memory_pack.SAFETY_MARK) is True or not _without_safety_calls(before)):
            item["metadata"][memory_pack.SAFETY_MARK] = True
        item["supersedesMemoryId"] = pair["oldId"]  # 新的指向它取代的舊記憶
        to_store.append(item)
        superseded_ids.append(pair["oldId"])
    if to_store:
        stored_items = append_memory_items(to_store)
    if superseded_ids:
        _invalidate_memory_items(superseded_ids)  # 舊的下架、不再被召回（保住『不抱過時的你』）
        superseded = len(superseded_ids)
    return stored_items, superseded


SAME_CALL_S = 20 * 60


def _seconds_since(stamp):
    """距今幾秒；看不懂回 None。"""
    try:
        return time.time() - calendar.timegm(time.strptime(str(stamp or "")[:19], "%Y-%m-%dT%H:%M:%S"))
    except (ValueError, TypeError):
        return None


def _just_had_safety_call(person_id):
    """舊版 App 掛斷時自己也送一份同一通的紀錄，它不知道語音主機亮過危機燈。剛剛有一通是危機，這份也當作是。"""
    try:
        recent = load_conversation_summaries(person_id=person_id, limit=5) or []
    except Exception as e:
        log_fallback_exception("check recent safety call", e)
        return False
    return any(_summary_blocks_recap(item) and 0 <= (_seconds_since(item.get("createdAt")) or -1) <= SAME_CALL_S
               for item in recent)


def _mark_safety_memories():
    """危機那一通記下的事，全部補上記號——包含同一通先由舊版 App 存進去的。失敗只記一行，不影響收線。"""
    try:
        marked = []
        items = load_memory_items(limit=1000)
        for item in items:
            meta = item.get("metadata") if isinstance(item.get("metadata"), dict) else {}
            age = _seconds_since(item.get("createdAt"))
            if age is None or age > SAME_CALL_S or meta.get(memory_pack.SAFETY_MARK):
                continue
            item["metadata"] = {**meta, memory_pack.SAFETY_MARK: True}
            marked.append(item)
        _save_memory_marks(marked)
    except Exception as e:
        log_fallback_exception("mark safety call memories", e)


def _save_memory_marks(items):
    """只寫記號，內容與日期不動。"""
    if not items:
        return
    if data_backend().enabled():
        data_backend().save_memory_metadata(items)
        return
    marks = {item.get("id"): item.get("metadata") for item in items}
    save_memory_items([{**item, "metadata": marks[item.get("id")]} if item.get("id") in marks else item
                       for item in load_memory_items(limit=1000)])


def _hold_call_summary(summary):
    """萃取記憶時才看出這通有危機（重點已經寫好存了）：把那筆重點也收起來，下一通不接。"""
    tags = [RECAP_HOLD_TAG] + [t for t in (summary.get("memoryTags") or []) if t not in (RECAP_HOLD_TAG, RECAP_SHAREABLE_TAG)][:7]
    try:
        if data_backend().enabled():
            try:
                data_backend().save_conversation_summary_tags(summary.get("id"), tags)
            except Exception:  # noqa: BLE001  沒收起來，下一通就會接著講：再試一次
                data_backend().save_conversation_summary_tags(summary.get("id"), tags)
        else:
            save_conversation_summaries([{**row, "memoryTags": tags} if row.get("id") == summary.get("id") else row
                                         for row in load_conversation_summaries(limit=1000, include_deleted=True)])
        return {**summary, "memoryTags": tags}
    except Exception as e:
        log_fallback_exception("hold call summary", e)
        return summary


def _confirm_memory_items(ids, existing=None, safety_call=False):
    """他又說了一次同一件事。失敗不影響存記憶。
    平常通話：「最後一次說起」改成現在；以前封起來、但本身不重的（名字、愛喝什麼）解除記號。
    危機通話：日期不動——改成今天，最重的那件事反而排到最前面當話題；改成做記號，不重的照舊。
    什麼算「不重」見 memory_pack.harmless。沒有記號的不寫成「沒事」：那是以前存的，要看它連到哪一通。"""
    ids = [i for i in dict.fromkeys(ids or []) if i]
    if not ids:
        return
    known, changed = {item.get("id"): item for item in existing or []}, []
    for item in (known[i] for i in ids if i in known):
        meta = item.get("metadata") if isinstance(item.get("metadata"), dict) else {}
        sealed = meta.get(memory_pack.SAFETY_MARK) is True
        if sealed != safety_call and memory_pack.harmless(item) != safety_call:
            changed.append({**item, "metadata": {**meta, memory_pack.SAFETY_MARK: safety_call}})
    try:
        _save_memory_marks(changed)
        if safety_call:
            return
        if data_backend().enabled():
            data_backend().confirm_memory_items(ids, utc_now())
            return
        items = load_memory_items(limit=1000)
        for item in items:
            if item.get("id") in ids:
                item["lastConfirmedAt"] = utc_now()
        save_memory_items(items)
    except Exception as e:
        log_fallback_exception("confirm repeated memory", e)


def consolidate_memory(person_id=None):
    """整理員：載入全部記憶 → 合併重複／剪低價值 → 存回（Supabase 用軟刪除、本機 JSON 重寫）。
    設計為由背景／管理端『定期』呼叫（頻率旋鈕待 Edward 拍板：每天/每週）。"""
    items = load_memory_items(limit=1000)
    if not items:
        return {"ok": True, "brain": "butler", "action": "consolidate",
                "report": {"before": 0, "after": 0, "prunedLowValue": 0, "mergedDuplicates": 0},
                "removed": 0, "persisted": "none"}
    try:
        import memory_engine
        kept, report = memory_engine.consolidate(items)
    except Exception as e:
        log_fallback_exception("consolidate memory", e)
        return {"ok": False, "brain": "butler", "action": "consolidate", "error": "consolidate_failed"}
    kept_ids = {it.get("id") for it in kept if it.get("id")}
    removed_ids = [it.get("id") for it in items if it.get("id") and it.get("id") not in kept_ids]
    persisted = "none"
    backend = data_backend()
    if backend.enabled():
        if removed_ids:
            try:
                backend.soft_delete_memory_items(removed_ids, utc_now())
                persisted = "supabase_soft_delete"
            except Exception as e:
                log_fallback_exception("soft delete consolidated memory", e)
                persisted = "error"
    else:
        save_memory_items(kept)
        persisted = "json_rewrite"
    return {"ok": True, "brain": "butler", "action": "consolidate",
            "report": report, "removed": len(removed_ids), "persisted": persisted}


POST_TURN_SLOW_LOG_S = float(os.environ.get("MUNEA_POST_TURN_SLOW_LOG_S", "8"))


def _log_slow_post_turn(stage_t, source, turns):
    """聊後管線太慢時記一行各段秒數：context＝撈背景、summary＝摘要、extract＝記憶萃取＋對帳寫入、
    mood＝心情、state＝關係狀態。只記秒數與來源，不記對話。"""
    try:
        total = stage_t["state"] - stage_t["start"]
        if total < POST_TURN_SLOW_LOG_S:
            return
        order = ["start", "context", "summary", "extract", "mood", "state"]
        parts = " ".join(f"{name}={stage_t[name] - stage_t[prev]:.1f}s"
                         for prev, name in zip(order, order[1:]))
        # source 從請求來，不原樣寫進紀錄（防偽造紀錄行）：只認得的兩種，其他一律記 other
        label = source if source in ("live_voice", "app") else "other"
        LOGGER.warning("post-turn slow total=%.1fs source=%s turns=%d %s", total, label, int(turns), parts)
    except Exception as exc:
        LOGGER.debug("post-turn slow log skipped: %s", type(exc).__name__)


def butler_post_turn_response(data):
    data = data or {}
    history = data.get("history") or []
    char = data.get("char") or DEFAULT_CHAR
    # 各段花多久：12/3、12/4 收線代存兩次都卡 31～32 秒、紀錄裡卻一個字都沒有，
    # 查不出慢在哪。超過 POST_TURN_SLOW_LOG_S 秒才記一行（只有秒數、不含對話內容）。
    stage_t = {"start": time.monotonic()}
    # 聊後只用得到守護腦、話題、人設這幾項；召回記憶只有回話時才用得到（見 build_reply_context 註解）。
    context = build_reply_context(history, char, data, recall_memories=False)
    stage_t["context"] = time.monotonic()
    person_id = data.get("personId") or data.get("person_id") or PRIMARY_CARE_RECIPIENT_ID
    conversation_summary = None
    if data.get("storeSummary") is not False:
        summary_record = build_post_turn_conversation_summary(data, context)
        if summary_record:
            conversation_summary = append_conversation_summary(summary_record)
            if conversation_summary:
                append_product_event({
                    "eventName": "companion_summary_created",
                    "personId": conversation_summary.get("personId"),
                    "properties": {
                        "memoryTags": conversation_summary.get("memoryTags") or [],
                        "safetyRelevant": conversation_summary.get("safetyRelevant") is True,
                        "rawTranscriptStored": False,
                        "source": "butler_post_turn",
                        "analyticsExcluded": bool(data.get("analyticsExcluded")),
                    },
                })
    stage_t["summary"] = time.monotonic()
    extract = _post_turn_extract(
        history,
        person_id,
        store=(data.get("storeMemory") is not False),
        source_summary_id=(conversation_summary or {}).get("id"),
        safety_call=(_summary_blocks_recap(conversation_summary)
                     or (data.get("source") != "live_voice" and data.get("storeMemory") is not False
                         and _just_had_safety_call(person_id))),
    )
    stored_memories = extract.get("memoryItems") or []
    heavy = bool(extract.get("safetyCall"))
    if heavy and conversation_summary and not _summary_blocks_recap(conversation_summary):
        conversation_summary = _hold_call_summary(conversation_summary)
    elif data.get("source") != "live_voice" and data.get("storeMemory") is not False \
            and not heavy and _just_had_safety_call(person_id):
        # 舊版 App 那份先到、萃取慢，存完時語音主機那份才說是危機：再看一次，補上記號
        heavy = True
        _mark_safety_memories()
    stage_t["extract"] = time.monotonic()
    mood = None
    if data.get("analyzeMood") is not False:
        try:
            import perception_engine
            mood = perception_engine.analyze_conversation_mood(history)
        except Exception as e:
            log_fallback_exception("analyze conversation mood", e)
        if mood and heavy:
            # 「本週摘要」會顯示這幾欄。正式資料庫目前只存類別和高低、沒存字句，所以沒有外流過；
            # 哪天把字句接上，受暴那通不可以被家人看到——很重的那通一個字都不留（2027-01-02 信任複審）。
            mood = {**mood, "voiceObs": "", "chatObs": "", "wordObs": "", "topics": [], "positives": [], "concerns": []}
        if mood:
            append_wellbeing_signal({
                "id": "wb_" + uuid.uuid4().hex[:10],
                "personId": person_id,
                "date": perception_engine.now_context()["date"],
                "modality": "text",            # V2 之後：voice(語調) / face / motion 吐同一格式
                "signalType": "mood",
                **mood,
                "isMedicalInference": False,   # 硬閘：觀察、絕非診斷
                "createdAt": utc_now(),
            })
    stage_t["mood"] = time.monotonic()
    relationship_state = relationship_state_from_turn(data, context, stored_memories)
    saved_state = upsert_relationship_state(relationship_state)
    stage_t["state"] = time.monotonic()
    _log_slow_post_turn(stage_t, data.get("source") or "app", len(history))
    append_product_event({
        "eventName": "butler_post_turn_completed",
        "properties": {
            "storedMemoryCount": len(stored_memories),
            "rapportLevel": saved_state.get("rapportLevel"),
            "analyticsExcluded": bool(data.get("analyticsExcluded")),
        },
    })
    return {
        "ok": True,
        "brain": "butler",
        "action": "post_turn_review",
        "aiContext": ai_context_summary(context),
        "memory": {
            "stored": extract.get("stored", 0),
            "candidateCount": len(extract.get("candidates") or []),
            "extractor": extract.get("extractor"),
            "storagePolicy": extract.get("storagePolicy"),
            "sourceConversationSummaryId": (conversation_summary or {}).get("id"),
        },
        "conversationSummary": {
            "created": bool(conversation_summary),
            "summary": conversation_summary,
            "privacy": (conversation_summary or {}).get("privacy") or {"storesRawTranscriptByDefault": False},
        },
        "wellbeing": mood,
        "relationshipState": saved_state,
        "privacy": {
            "storesRawTranscriptByDefault": False,
            "storesStructuredMemory": True,
            "relationshipStateIsUserScoped": True,
        },
        "backend": data_backend_status(),
    }


# 語音通話「上一通接得上」視窗：這段時間內算「剛聊過」，吃飽沒、睡得好不好不要再問一次。
VOICE_CALL_RECAP_WINDOW_HOURS = 12
# 超過「剛聊過」、但一週內的：上次聊了什麼還是要記得（2027-01-02 Edward「要有記憶深度」）。
# 以前一過 12 小時就整段消失——每天打一通的人，天天都像第一次講。
VOICE_CALL_RECAP_KEEP_DAYS = 7


def _voice_call_memory_enabled():
    """通話記憶回寫＋開場接續的總開關，預設關（跟多鑰匙/N 槽同一守則：預設不影響現役）。
    為什麼不能預設開：現行 Voice 的 Cloud Run 部署沒有 Supabase 環境變數，
    data_backend 會落到「容器本機 JSON」——所有來電者共用一份、容器回收即蒸發、
    跟 brain 正式記憶庫不相通。單人測試（Edward 現階段）可以開；
    多用戶正式開放前必須先把儲存接到 brain/Supabase 並用 call token 身分隔離。"""
    return os.environ.get("MUNEA_VOICE_CALL_MEMORY", "").strip().lower() in ("1", "true", "yes", "on")


def persist_voice_call_turns(turns, char=None, voice_session_id=None, person_id=None, guardian_crisis_seen=None,
                             guardian_crisis_reason=None):
    """語音通話收線後，把整通的字幕逐字稿交給既有的聊後管線
    （對話摘要＋記憶萃取對帳＋心情訊號），跟文字聊天走同一套腦。
    turns: [{"role": "user"|"assistant", "content": str}, ...]
    person_id：有 call token 就帶 "voice-<user_id>" 做人別隔離；沒有（開發包直連）
    落回主要照護對象。對方整通沒說話（或 ASR 全空）就不存，避免累積空摘要；
    收線路徑不能炸，所有失敗都吞下並記 fallback log。"""
    if not _voice_call_memory_enabled():
        return None
    return _persist_voice_call_turns_core(turns, char, voice_session_id, person_id, guardian_crisis_seen,
                                          guardian_crisis_reason)


def _persist_voice_call_turns_core(turns, char=None, voice_session_id=None, person_id=None, guardian_crisis_seen=None,
                                   guardian_crisis_reason=None):
    """persist 的核心（不含總開關）：給 Voice→Brain 內部端點用——
    內部密語（MUNEA_VOICE_BRAIN_SECRET）設了就代表刻意啟用，不再疊第二道旗標。"""
    history = []
    for turn in turns or []:
        if not isinstance(turn, dict):
            continue
        content = str(turn.get("content") or turn.get("text") or "").strip()
        if not content:
            continue
        role = "assistant" if turn.get("role") == "assistant" else "user"
        # text 與 content 都給：真萃取（memory_engine）與心情分析讀 text、
        # 摘要（conversation_text）兩者皆可，缺一邊就會有管線看到空對話。
        history.append({"role": role, "text": content[:600], "content": content[:600]})
    if not any(item["role"] == "user" for item in history):
        return None
    try:
        return butler_post_turn_response({
            "history": history[-120:],
            "char": char or DEFAULT_CHAR,
            # 與 recent_call_recap_line 讀取同一 scope：Gateway 正式路徑的 call token
            # 帶 user_id → "voice-<user_id>" 人別隔離；開發包直連沒 token 才落回
            # 主要照護對象。（Supabase 模式 adapter 會把非 uuid person 壓回 env person，
            # 所以多用戶上 Supabase 前仍須完成正式身分接線——看板紅線。）
            "personId": person_id or PRIMARY_CARE_RECIPIENT_ID,
            # 語音線的 cid 是整數流水號、不是 voice_sessions 的 uuid：
            # 一律轉字串，Supabase 端 conversation_summary_to_row 對非 uuid 會自動落 None，
            # 本機 JSON 保留字串方便對 log。整數直接丟進去會在 UUID_RE.match 炸 TypeError。
            "voiceSessionId": (None if voice_session_id is None else str(voice_session_id)),
            "source": "live_voice",
            # 語音主機收線時說的「這通有沒有對他講的話亮過危機燈」：True／False／None（沒說）。
            # 只有 False 才可能放行上一通重點（見 build_post_turn_conversation_summary）。
            "guardianCrisisSeen": guardian_crisis_seen,
            # 亮燈的原因（crisis／protection／unjudged_*／pending；空＝沒亮或舊版主機沒帶）
            "guardianCrisisReason": guardian_crisis_reason,
        })
    except Exception as e:
        log_fallback_exception("persist voice call turns", e)
        return None


def recent_call_recap_line(now=None, person_id=None):
    """上次聊天若還在視窗內，回一段開場接續指令（只講距今多久），
    讓下一通不再重問剛答過的日常問題。沒有近況或超過視窗回空字串。
    注意：①person_id 必須跟 persist_voice_call_turns 同一 scope（token 的
    "voice-<user_id>" 或主要照護對象），否則 A 的上次聊天會講給 B 聽；
    ②不注入 memoryTags——那是內部英文 slug、可能含守護腦風險分類，不能進 prompt。"""
    if not _voice_call_memory_enabled():
        return ""
    return _recent_call_recap_line_core(now, person_id)


def _recent_call_recap_line_core(now=None, person_id=None):
    """recap 的核心（不含總開關）：給 Voice→Brain 內部端點用。"""
    try:
        items = load_conversation_summaries(
            person_id=person_id or PRIMARY_CARE_RECIPIENT_ID, limit=10)
    except Exception as e:
        log_fallback_exception("load recent call recap", e)
        return ""
    latest = None
    latest_ts = None
    # 同一通電話常有兩筆摘要：Voice 收線交給 Brain 的那筆（有真重點），
    # 加上 App 掛斷時自己送 /butler/post-turn 的那筆（只有內部英文一行）。兩筆幾乎同時寫，
    # 誰晚幾百毫秒誰就變「最新」——英文那筆一贏，真重點就被蓋掉、她只知道多久前聊過。
    # 所以有真重點的優先；整個視窗裡都只有內部那行時，才拿它來算「多久前聊過」。
    real = None
    real_ts = None
    newest_block_ts = None   # 最新一筆「要遮」的通話：比它舊的真重點不能越過它拿來接
    for item in items or []:
        if not item.get("summary") or item.get("deletedAt"):
            continue
        try:
            ts = calendar.timegm(time.strptime(
                str(item.get("createdAt") or "")[:19], "%Y-%m-%dT%H:%M:%S"))
        except (ValueError, TypeError):
            continue
        if latest_ts is None or ts > latest_ts:
            latest, latest_ts = item, ts
        if _summary_blocks_recap(item) and (newest_block_ts is None or ts > newest_block_ts):
            newest_block_ts = ts
        if (not str(item.get("summary") or "").startswith(INTERNAL_AUDIT_SUMMARY_PREFIX)
                and (real_ts is None or ts > real_ts)):
            real, real_ts = item, ts
    if latest is None:
        return ""
    now_ts_pick = now if now is not None else time.time()
    if (real is not None and real is not latest
            and not _summary_blocks_recap(latest) and not _summary_blocks_recap(real)
            and (newest_block_ts is None or real_ts > newest_block_ts)
            and now_ts_pick - real_ts <= VOICE_CALL_RECAP_KEEP_DAYS * 86400):
        latest, latest_ts = real, real_ts
    now_ts = now if now is not None else time.time()
    minutes = max(0, int((now_ts - latest_ts) // 60))
    if minutes > VOICE_CALL_RECAP_KEEP_DAYS * 24 * 60:
        return ""
    just_talked = minutes <= VOICE_CALL_RECAP_WINDOW_HOURS * 60
    ago = f"{minutes} 分鐘" if minutes < 60 else f"{minutes // 60} 小時" if minutes < 48 * 60 else f"{minutes // 1440} 天"
    # v1（2026-07-16）：她會編上一通內容，所以只給「多久前聊過」、明令內容不知道。
    # v2（2026-07-29 · Edward 90 分支柱二「有記憶」）：防編造地基蓋好之後
    # （⓪-D-4 來源自檢＋考卷 17/19 穩定），反向的問題浮出來——系統明明存有上一通的
    # 真摘要，她卻被蒙著眼，「上次你說腰痠，後來有好點嗎？」這種真貼身永遠講不出口，
    # 貼身度七輪墊底的天花板就在這。改餵真內容、換四道新閘（見下）。
    # 退路：MUNEA_VOICE_RECAP_CONTENT=0 一個字退回 v1 只講時間。
    # 安全敏感的通話（safetyRelevant）一律退回 v1——不把危機話題當日常寒暄接。
    summary_text = ""
    # 例外（2026-12-15）：只踩到醫療界線的那筆照樣給內容（見 _summary_blocks_recap）。
    if os.environ.get("MUNEA_VOICE_RECAP_CONTENT", "1").strip() != "0" and not _summary_blocks_recap(latest):
        summary_text = " ".join(str(latest.get("summary") or "").split())[:160]
        # 內部稽核用的英文一行不是「他說了什麼」——不准當成記憶餵給她（11/5 修，見 ai_call_recap_summary）
        # 句子本身像危機的也不給（2027-01-02 信任審查）：這句現在留一週，旁邊還附「上次你提到X，後來還好嗎」
        if (summary_text.startswith(INTERNAL_AUDIT_SUMMARY_PREFIX)
                or not memory_pack.usable({"type": "call", "content": summary_text})):
            summary_text = ""
        summary_text = memory_pack.clean(summary_text)
    if summary_text:
        return (
            f"（上次聊天（大約 {ago} 前）的重點，這是系統紀錄、你真的記得："
            f"「{summary_text}」。用法四條：①話題自然靠近時可以輕輕接——"
            "「上次你提到X，後來還好嗎？」這種關心才是記得的意義；"
            "②不要逐字複誦紀錄、不要一開場就急著背上次聊什麼，照常輕鬆打招呼；"
            "③紀錄裡沒寫的細節你仍然不知道、不准補；"
            "④他講的跟紀錄對不上時，以他現在說的為準、不糾正他。"
            + ("另外剛聊過的日常寒暄（吃飯了沒、睡得好不好）不要當開場再問一次。" if just_talked else "")
            + "）"
        )
    if not just_talked:
        return ""       # 隔天以後、又沒有內容可以講：不提比較自然
    return (
        f"（你們上次聊天大約 {ago} 前結束，但你【不知道】上次聊了什麼內容。"
        "三條鐵律：①絕對不要編造或猜測上次聊過的具體內容，不准說「我們剛聊到…」"
        "「你上次說…」這類話，除非對方自己先提起；②不要主動宣稱你記得上一通，"
        "也不要一直圍繞「剛剛聊過」打轉——就把這通當一次普通的來電，輕鬆打招呼開始；"
        "③唯一可以用到這個資訊的地方：剛問過的日常寒暄（吃飯了沒、睡得好不好）"
        "不要當開場再問一次。）"
    )


def _voice_identity_scope(user_id):
    """Voice→Brain 內部端點：把 call token 的已驗證 user_id 解析成帳號範圍身分。
    回 (contextvar token, personId)；本機 json 模式或查無帳號回 (None, None) → 走預設人。
    綁進 REQUEST_DATA_IDENTITY 後，資料櫃的所有讀寫都落在該用戶自己的範圍——
    這就是「員工A代存、順便認人」的正式身分接線。"""
    if not user_id:
        return None, None
    try:
        identity = supabase_adapter.make_adapter(identity=None).resolve_auth_identity(user_id)
    except Exception as e:
        log_fallback_exception("resolve voice call identity", e)
        return None, None
    if not identity:
        return None, None
    token = REQUEST_DATA_IDENTITY.set(identity)
    return token, identity.get("personId")


GUARDIAN_EVENT_LEVELS = ("none", "low", "medium", "high", "critical")


# 這筆通話亮燈有沒有提到受暴受剝削：有的話不進家人週摘要、也不進機構畫面（加害人可能就是家人；機構的建議句是
# 「聯絡本人或家屬」，對受暴不安全）。規則寫在 care_week（機構讀取 org_api 也用同一份）。
_guardian_mentions_abuse = care_week.guardian_mentions_abuse


def _guardian_call_id_ok(value):
    """Voice 帶來的通話編號只收英數、-、_，最長 64 字（存進 properties，不讓奇怪的字串混進資料庫）。"""
    return 0 < len(value) <= 64 and all((ch.isascii() and ch.isalnum()) or ch in "-_" for ch in value)


def _guardian_conf_of(ev):
    try:
        return float((ev.get("properties") or {}).get("abuseConfidence") or 0)
    except (TypeError, ValueError):
        return 0.0


def _guardian_abuse_lookback_days():
    """跨通話記住（#717 第二張）：Brain 派送前查這個人最近幾天有沒有 AI 判過的受暴（abuseConfirmed）。
    MUNEA_GUARDIAN_ABUSE_LOOKBACK_DAYS，預設 0＝關（天數要 Edward 定）；亂填當 0、最多 365。"""
    try:
        return max(0, min(365, int(os.environ.get("MUNEA_GUARDIAN_ABUSE_LOOKBACK_DAYS", "0") or 0)))
    except (TypeError, ValueError):
        return 0


GUARDIAN_ABUSE_MEMORY_MIN_CONF = 0.6   # 跨通話記住只認 AI 把握 ≥0.6 的「判過受暴」（#727 信任關卡；通話當下照舊一律不發）


def _guardian_recent_abuse_confirmed(person_id, days):
    """這個人最近 days 天有沒有 AI 判過受暴（把握 ≥0.6）的通話亮燈（只認 abuseConfirmed——關鍵字旗標會把「他不會打我啦」
    也算進去）。讀的是這位來電者自己帳號的事件（呼叫端已綁好身分）。讀不到就當沒有（記一筆），不擋急症通知。"""
    if days <= 0 or not person_id:
        return False
    since = (datetime.now(timezone.utc) - timedelta(days=days)).strftime("%Y-%m-%dT%H:%M:%SZ")
    try:
        for ev in load_product_events(since_iso=since, limit=2000) or []:
            if (isinstance(ev, dict) and ev.get("eventName") == "guardian_risk_evaluated"
                    and str(ev.get("personId") or "") == str(person_id)
                    and (ev.get("properties") or {}).get("abuseConfirmed")
                    and _guardian_conf_of(ev) >= GUARDIAN_ABUSE_MEMORY_MIN_CONF):
                return True
    except Exception as e:  # noqa: BLE001
        log_fallback_exception("check recent abuse-confirmed guardian events", e)
    return False


def voice_guardian_event_response(data):
    """POST /voice/guardian-event（內部密語驗證後才會進來）：通話中守護腦亮燈。

    為什麼要繞這一圈（2026-11-18 查到）：Voice 那台沒有雲端鑰匙、也認不出電話那頭是誰——
    原本在 Voice 本機寫的亮燈紀錄只落在 Voice 容器的暫存檔，家人週摘要與機構提醒都看不到；
    「通知緊急聯絡人」在 Voice 本機也查不到聯絡人，等於沒發。改成跟收線回寫同一個模子：
    Brain 認人 → 記一筆 guardian_risk_evaluated（帶長輩的帳號與 personId）→ 是長輩自己說的才通知聯絡人。
    認不出人就不記、不通知（不能記到預設的那位身上）。"""
    data = data or {}
    scope_token, person = _voice_identity_scope(str(data.get("userId") or "").strip())
    try:
        level = str(data.get("level") or "none").strip().lower()
        if level not in GUARDIAN_EVENT_LEVELS:
            level = "none"
        categories = [str(c)[:48] for c in (data.get("categories") or []) if c][:6]
        who = "ai" if str(data.get("who") or "") == "ai" else "user"
        family_candidate = bool(data.get("familyNotificationCandidate"))
        # notify=False：Voice 通話中先只記錄，等整段話講完、確定沒提到受暴才另外送一筆 record=False／notify=True 來發（#717 複審）。
        # 舊版 Voice 不帶這欄＝照舊當場通知。
        notify_now = bool(data.get("notify", True))
        # abuseConfirmed＝Voice 的 AI 裁判看過整通、判定有受暴（#717 第二張）；只認長輩本人說的
        abuse_confirmed = bool(data.get("abuseConfirmed")) and who == "user"
        protection = (bool(data.get("protectionEvent")) or bool(data.get("protectionMentioned"))
                      or "protection_event" in categories or abuse_confirmed)
        props = {
            "riskLevel": level, "categories": categories, "analyticsExcluded": True, "source": "live_voice",
            "who": who, "protectionEvent": bool(data.get("protectionEvent")), "protectionMentioned": protection,
            "familyNotificationCandidate": family_candidate and not protection,
            "protectionLine": (str(data.get("protectionLine"))[:8] if data.get("protectionLine") else None),
        }
        if abuse_confirmed:
            props["abuseConfirmed"] = True
            try:
                props["abuseConfidence"] = round(max(0.0, min(1.0, float(data.get("abuseConfidence") or 0))), 2)
            except (TypeError, ValueError):
                props["abuseConfidence"] = 0.0
        call_id = str(data.get("callId") or "").strip()
        if _guardian_call_id_ok(call_id):
            props["callId"] = call_id        # 同一通的記錄串起來：週摘要／機構讀取「整通一起跳過」
        if not person:
            return {"ok": True, "identityResolved": False, "recorded": False, "dispatch": None}
        group = _current_family_group_id()
        recorded = False
        if data.get("record", True):
            try:
                # personId／familyGroupId 一定明講：不帶的話會被一份全程序共用、不分人的快取補上，記到別人身上（#717 信任關卡）
                append_product_event({"eventName": "guardian_risk_evaluated", "source": "live_voice", "properties": props,
                                      "personId": person, "familyGroupId": group, "explicitScope": True})
                recorded = True
            except Exception as e:  # 記錄出錯不能連通知一起沒了
                log_fallback_exception("record voice guardian event", e)
        dispatch, suppressed = None, None
        # 只有長輩本人說的、high／critical、通知候選、而且沒提到受暴，才通知緊急聯絡人（Brain 這邊再鎖一次）
        if notify_now and who == "user" and family_candidate and not protection and level in ("high", "critical"):
            if _guardian_recent_abuse_confirmed(person, _guardian_abuse_lookback_days()):
                suppressed = "recent_abuse_confirmed"   # 這個人最近 N 天 AI 判過受暴：這次也不通知家人（預設關）
            else:
                dispatch = dispatch_safety_alert(person, "guardian", family_group_id=group)
        out = {"ok": True, "identityResolved": True, "recorded": recorded, "dispatch": dispatch}
        if suppressed:
            out["suppressed"] = suppressed
        return out
    finally:
        if scope_token is not None:
            REQUEST_DATA_IDENTITY.reset(scope_token)


def voice_call_memory_response(data):
    """POST /voice/call-memory（內部密語驗證後才會進來）：
    Voice 掛斷時把整通字幕交給 Brain 代存——Brain 有 Supabase 鑰匙、認得用戶，
    資料落東京正式庫而不是 Voice 容器的便條紙。"""
    data = data or {}
    scope_token, person = _voice_identity_scope(str(data.get("userId") or "").strip())
    try:
        if not person and supabase_adapter.make_adapter().configured():
            # 認不出是誰就不存：存進預設帳號，下一個同樣認不出的人會聽到這通的內容
            return {"ok": True, "stored": False, "identityResolved": False}
        result = _persist_voice_call_turns_core(
            data.get("turns"), char=data.get("char"),
            voice_session_id=data.get("voiceSessionId"), person_id=person,
            guardian_crisis_seen=data.get("guardianCrisisSeen"),
            guardian_crisis_reason=data.get("guardianCrisisReason"))
        return {"ok": True, "stored": bool(result),
                "identityResolved": bool(person)}
    finally:
        if scope_token is not None:
            REQUEST_DATA_IDENTITY.reset(scope_token)


def _earlier_call_lines(person_id, limit=8):
    """前幾通各聊了什麼，一通一行：不放進說明書，他問「上禮拜我們聊什麼」時才翻得到。危機那幾通不在裡面。"""
    try:
        items = load_conversation_summaries(person_id=person_id, limit=30) or []
    except Exception as e:
        log_fallback_exception("load earlier calls", e)
        return []
    now = memory_pack.today()
    lines = []
    for item in items:
        text = str(item.get("summary") or "").strip()
        if (not text or item.get("deletedAt") or text.startswith(INTERNAL_AUDIT_SUMMARY_PREFIX)
                or _summary_blocks_recap(item)):
            continue
        entry = {"type": "call", "content": text, "createdAt": item.get("createdAt")}
        if memory_pack.usable(entry):
            lines.append(memory_pack.line(entry, now))
    return lines[:limit]


def voice_call_recap_response(data):
    """POST /voice/call-recap（內部密語驗證後才會進來）：
    Voice 開場前向 Brain 要「上次聊天重點」，讀的是該用戶自己的正式紀錄。"""
    data = data or {}
    scope_token, person = _voice_identity_scope(str(data.get("userId") or "").strip())
    try:
        if not person and supabase_adapter.make_adapter().configured():
            return {"ok": True, "recapLine": "", "identityResolved": False}
        return {"ok": True,
                "recapLine": _recent_call_recap_line_core(person_id=person),
                "earlierCalls": _earlier_call_lines(person) if person and data.get("canRecall") else [],
                "identityResolved": bool(person)}
    finally:
        if scope_token is not None:
            REQUEST_DATA_IDENTITY.reset(scope_token)


def current_health_profile():
    """這個人的「挑方案用側寫」：齡層＋人別鍵＋他試過什麼有沒有效。

    2026-07-29 抽成共用函式——原本只有文字線在組，聊聊那條線讀的是一個
    「從來沒有人寫進去」的狀態鍵，所以語音線的因人分齡其實一直沒生效。
    兩條線共用同一份組法，才不會再出現一邊有、一邊悄悄沒有的落差。

    沒有出生年就傳 None——挑選層會退回通用方案，不亂猜齡層（猜錯比不猜更傷）。
    """
    pp = load_person_profile() or {}
    person_id = _current_person_id() or ""
    return {
        "audience": health_selector.audience_from_birth_year(pp.get("birthYear")),
        "personId": person_id,
        # 效果飛輪：他上次試過什麼、有沒有效——說沒效的這次就不要再端出來
        "outcomes": health_followup.outcomes_for(person_id) if person_id else {},
    }


def voice_health_recommended_response(data):
    """POST /voice/health-recommended（內部密語驗證後才會進來）：
    聊聊那頭剛端出一組方案，回報進來讓 Brain 記帳。

    為什麼要繞這一圈：飛輪的帳本在 Brain 這台（跟文字線同一本）。Voice 是另一台
    Cloud Run、有自己的磁碟，寫在那邊等於開第二本帳——同一個人在聊聊講「那個沒效」，
    文字線卻不知道，下次照樣端一樣的東西出來。一本帳、Brain 記。
    """
    data = data or {}
    scope_token, person = _voice_identity_scope(str(data.get("userId") or "").strip())
    try:
        if not person:
            return {"ok": True, "recorded": 0, "identityResolved": False}
        person_id = _current_person_id() or ""
        topic_id = str(data.get("topicId") or "").strip()
        solutions = [s for s in (data.get("solutions") or []) if isinstance(s, dict)]
        if not (person_id and topic_id and solutions):
            return {"ok": True, "recorded": 0, "identityResolved": True}
        added = health_followup.record_recommendation(person_id, topic_id, solutions)
        return {"ok": True, "recorded": len(added), "identityResolved": True}
    finally:
        if scope_token is not None:
            REQUEST_DATA_IDENTITY.reset(scope_token)


def voice_health_context_response(data):
    """POST /voice/health-context（內部密語驗證後才會進來）：
    Voice 開場前向 Brain 要「這位來電者自己的身體狀況」。

    為什麼要繞這一圈：Voice 那台沒有雲端鑰匙、也認不出電話那頭是誰
    （所有來電者共用一個預設身分）。健康資料是最不能認錯人的東西——
    把 A 的血壓講給 B 聽，比不講嚴重得多。所以一律由 Brain 認人、Brain 撈、
    Voice 只拿結果，跟「上次聊天」「收線回寫記憶」走同一個模子。

    認不出人就回空：Voice 收到空的 → 圍籬告訴她「你什麼都看不到、不准編」。
    """
    data = data or {}
    scope_token, person = _voice_identity_scope(str(data.get("userId") or "").strip())
    try:
        ctx = load_health_context() if person else {"facts": [], "notable": [], "hasData": False}
        # 2026-07-29：順路把「挑方案用側寫」一起給——聊聊那頭沒有雲端鑰匙、
        # 自己算不出齡層，也讀不到他上次說哪個沒效。認不出人就不給，讓那邊退回通用。
        profile = current_health_profile() if person else None
        return {"ok": True, "healthContext": ctx, "healthProfile": profile,
                "identityResolved": bool(person)}
    finally:
        if scope_token is not None:
            REQUEST_DATA_IDENTITY.reset(scope_token)


def _start_call_terms(person_id):
    """他自己設的藥名、醫院（給語音主機的聽寫用），跟組開場素材同時撈，不讓接通多等。

    身分跟著 contextvar 走，所以要連同這一刻的 context 一起帶進執行緒。撈不到就是沒有，不影響通話。
    """
    if not call_terms.enabled():
        return lambda: []
    box = []

    def _load():
        try:
            today = datetime.now(timezone(timedelta(hours=8))).strftime("%Y-%m-%d")
            box.extend(call_terms.from_reminders(
                load_routine_reminders(person_id=person_id, status="active", limit=100), today))
        except Exception as e:
            log_fallback_exception("load call terms", e)

    worker = threading.Thread(target=contextvars.copy_context().run, args=(_load,), daemon=True)
    worker.start()

    def _result():
        worker.join(0.5)          # 素材組好了它還沒回來，最多再等半秒
        return [] if worker.is_alive() else list(box)

    return _result


def voice_reply_context_response(data):
    """POST /voice/reply-context（內部密語驗證後才會進來）：
    Voice 開場前向 Brain 要「這位來電者自己的」開場素材——長期記憶、活的側寫（興趣、心情走勢、住哪）、
    他的身體狀況、今日簡報——組成跟文字線同一份的說明書段落。

    為什麼要有這個窗口（2026-11-18，補助案 A4「記憶接續與情境感知」）：
    Voice 那台沒有雲端鑰匙、也認不出電話那頭是誰，以前它在自己容器的便條紙裡撈記憶——
    正式環境撈到的是空的，所以每通電話她都不記得你上週說過的事，只有 12 小時內「上一通」的一句重點接得上。
    跟健康、上次聊天同一個模子：Brain 認人、Brain 撈、Voice 只拿結果。

    認不出人就回空（就算上一通的身分還黏在執行緒上也不撈）——Voice 會退回原本的路。
    """
    data = data or {}
    scope_token, person = _voice_identity_scope(str(data.get("userId") or "").strip())
    try:
        if not person:
            return {"ok": True, "instruction": "", "memoryCount": 0, "identityResolved": False}
        payload = {k: data.get(k) for k in ("displayName", "location", "userMood", "interests", "locale", "canLookup",
                                            "canRecall")
                   if data.get(k)}
        terms = _start_call_terms(person)
        ctx = build_reply_context([], str(data.get("char") or DEFAULT_CHAR), payload)
        return {"ok": True,
                "instruction": reply_context_instruction(ctx, clock=False),
                "memoryCount": len(ctx.get("memories") or []),
                "memoryRest": ctx.get("memoryRest") or [],
                "hasHealth": bool((ctx.get("healthContext") or {}).get("hasData")),
                "callTerms": terms(),
                "identityResolved": True}
    finally:
        if scope_token is not None:
            REQUEST_DATA_IDENTITY.reset(scope_token)


def tts_b64(text, char=DEFAULT_CHAR, locale=None):
    """用該角色的聲音（＋動物的演技開場白）把文字唸成語音，回 base64 wav。"""
    # 2026-11-18：2.5／3.1 預覽 TTS 12/18 停用，改 3.8。3.8 會把接在句子前面的語氣說明照念
    # （實測一句 3 秒的話變 25 秒），語氣改放 speech_metadata（見 gemini_models.synthesize_pcm）。
    c = eng.CHARS.get(char, eng.CHARS[DEFAULT_CHAR])
    pcm = gemini_models.synthesize_pcm(
        eng.client,
        localization.speech_text(text, locale),
        c["voice"],
        c.get("style") or "",
        localization.speech_language_code(locale),
    )
    if not pcm:
        log_fallback_exception(f"generate TTS audio with {', '.join(gemini_models.TTS_MODELS)}", RuntimeError("all_tts_models_failed"))
        return ""
    buf = io.BytesIO()
    with wave.open(buf, "wb") as w:
        w.setnchannels(1); w.setsampwidth(2); w.setframerate(24000); w.writeframes(pcm)
    return base64.b64encode(buf.getvalue()).decode()


def decode_voice_note(data):
    raw = data.get("audio") or ""
    if "," in raw:
        raw = raw.split(",", 1)[1]
    audio_bytes = base64.b64decode(raw) if raw else b""
    mime = data.get("mime") or "audio/webm"
    if mime not in ALLOWED_AUDIO_MIMES:
        raise ValueError("unsupported_audio_mime")
    if len(audio_bytes) > MAX_AUDIO_NOTE_BYTES:
        raise ValueError("audio_note_too_large")
    char = data.get("char") or DEFAULT_CHAR
    context = build_reply_context([], char, data)
    return {
        "ok": bool(audio_bytes),
        "bytes": len(audio_bytes),
        "mime": mime,
        "durationMs": max(0, min(int(data.get("durationMs") or 0), 180000)),
        "reply": "我收到你的語音了。下一步會把這段接到即時語音理解。",
        "aiContext": ai_context_summary(context),
    }


def voice_session(data):
    """回傳前端語音層能力；未來 Gemini Live / Interactions token 從這裡核發。"""
    char = data.get("char") or DEFAULT_CHAR
    context = build_reply_context([], char, data)
    return {
        "ok": True,
        "provider": "stt-chat-tts",
        "fallback": "typed-chat",
        "locale": localization.normalize_locale(data.get("locale")),
        "char": char,
        "aiContext": ai_context_summary(context),
        "sessionContext": {
            "personaContextEndpoint": "/persona/context",
            "replyComposition": "persona + memory + perception + current conversation + safety + voice/avatar limits",
            "visibleTranscriptDefault": False,
        },
        "capabilities": {
            "textChat": True,
            "recordedVoiceNote": True,
            "serverTts": True,
            "realtimeAudio": False,
            "interrupt": False,
            "visemeTiming": False,
        },
    }


EXT = {".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8",
       ".css": "text/css; charset=utf-8", ".json": "application/json; charset=utf-8",
       ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg",
       ".svg": "image/svg+xml", ".ico": "image/x-icon", ".webp": "image/webp", ".wav": "audio/wav",
       # 2026-12-02：回應一律帶 nosniff 之後，瀏覽器不再幫忙猜類型，影片、字型、純文字要講清楚
       ".mp4": "video/mp4", ".woff2": "font/woff2", ".txt": "text/plain; charset=utf-8"}

DEFAULT_CORS_ORIGINS = {
    "capacitor://localhost",
    "ionic://localhost",
    "http://localhost",
    "https://localhost",
    "https://app.munea.net",
    "https://admin.munea.net",  # 2026-10-26 營運後台正式網址（Cloud Run 網域綁定）
    "https://munea.net",
    "https://www.munea.net",
}


def cors_origins():
    configured = os.environ.get("MUNEA_CORS_ORIGINS", "").strip()
    if not configured:
        return DEFAULT_CORS_ORIGINS
    return {origin.strip().rstrip("/") for origin in configured.split(",") if origin.strip()}


ADMIN_CONTENT_SECURITY_POLICY = "; ".join(
    (
        "default-src 'none'",
        "base-uri 'none'",
        "frame-ancestors 'none'",
        "form-action 'self'",
        "object-src 'none'",
        "script-src 'self'",
        "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
        "font-src https://fonts.gstatic.com",
        "img-src 'self' data:",
        "connect-src 'self' https://*.run.app https://*.a.run.app",
    )
)


# 2026-10-26：後台自己的 js/css（網址帶 ?v=版本號、換版就換網址）可以讓瀏覽器留一小時，
# 不必每次開後台都重抓 175KB 的 admin.js。其它一律維持 7/11 立的「每次回來源頭驗」——
# App 本體的 WebView 快取身分另有一套，不碰。
ADMIN_VERSIONED_ASSETS = {"/src/admin.js", "/src/admin.css", "/src/admin-i18n.js"}
GZIP_CONTENT_TYPES = ("text/", "application/json", "application/javascript", "image/svg+xml")


def static_cache_control(path):
    clean, _, query = str(path or "").partition("?")
    versioned = clean in ADMIN_VERSIONED_ASSETS or (clean.startswith("/src/i18n/admin-") and clean.endswith(".json"))
    if versioned and "v=" in query:
        return "public, max-age=3600"
    return "no-cache, must-revalidate"


# 機構專區（照護人員版，2026-11-18）：org.html 自己在 <meta> 帶了內容安全政策（只放行自己網域、jsDelivr 上的
# Supabase SDK、Supabase 登入、Google 字型）。frame-ancestors 寫在 meta 裡瀏覽器不認，只能靠回應標頭——
# 所以給這一頁的標頭政策只有這一條，不跟 meta 那份打架（兩份同時生效、各管各的）。
ORG_PORTAL_SURFACE = {"/org.html", "/src/org.js", "/src/org.css"}
ORG_PORTAL_CONTENT_SECURITY_POLICY = "frame-ancestors 'none'"


def normalized_request_path(path):
    """跟 do_GET 讀檔用同一套正規化：/org.html/、//org.html、/src/../org.html 都拿得到 org.html，標頭也要一樣。"""
    clean = str(path or "").split("?", 1)[0].split("#", 1)[0]
    if clean in ("", "/"):
        return "/"
    return "/" + posixpath.normpath(clean).lstrip("/")


# 2026-12-02（送測前加固）：每一個回應都帶這兩條，不分後台或 App 接口，也不能被個別回應蓋掉。
#   Strict-Transport-Security＝告訴瀏覽器這個網域之後一律走加密連線；
#   X-Content-Type-Options＝不准瀏覽器自己猜檔案類型。
BASELINE_SECURITY_HEADERS = {
    "Strict-Transport-Security": "max-age=31536000; includeSubDomains",
    "X-Content-Type-Options": "nosniff",
}


ADMIN_SITE_HOST = "admin.munea.net"


def opens_admin_console(path, host):
    """只打後台網域、沒寫頁名（https://admin.munea.net/）＝要開後台，不是 App 首頁。"""
    return path in ("/", "") and str(host or "").strip().lower().split(":")[0] == ADMIN_SITE_HOST


def admin_security_headers(path, content_type=""):
    clean_path = normalized_request_path(path)
    if clean_path in ORG_PORTAL_SURFACE:
        headers = {"X-Content-Type-Options": "nosniff", "X-Frame-Options": "DENY", "Referrer-Policy": "no-referrer"}
        if clean_path == "/org.html":
            headers["Content-Security-Policy"] = ORG_PORTAL_CONTENT_SECURITY_POLICY
        return headers
    is_admin_surface = (
        clean_path in {"/admin", "/admin.html", "/src/admin.js", "/src/admin.css", "/src/version.js"}
        or clean_path.startswith("/admin/")
    )
    if not is_admin_surface:
        # 2026-12-22（送測前加固）：App 網頁與隱私／條款頁不准被別的網站包進框裡騙點擊；
        # 自己網域的檢查頁（selftest.html）仍可以。接口回應是資料、不是頁面，不必帶。
        if "text/html" in str(content_type).lower():
            return {"X-Frame-Options": "SAMEORIGIN"}
        return {}

    headers = {
        "X-Content-Type-Options": "nosniff",
        "X-Frame-Options": "DENY",
        "Referrer-Policy": "no-referrer",
    }
    if clean_path in {"/admin", "/admin.html"} or "text/html" in str(content_type).lower():
        headers["Content-Security-Policy"] = ADMIN_CONTENT_SECURITY_POLICY
    return headers


# ── 後台 POST 路由表（2026-12-02）──────────────────────────────────────────────
# 以前 do_POST 是一長串 if/elif，五十條後台路由每條都自己抄一次「先驗管理通行碼」。
# 現在後台路由全部登記在這張表：do_POST 查表命中就先驗通行碼、沒過一律 403，
# 處理函式本身不必再驗。新增後台路由＝在這裡加一行＋在 ADMIN_POST_PATHS 加一行
# （test_admin_routes_require_token 會比對兩邊一致，並真的打每一條確認沒通行碼會被擋）。
# 每個處理函式收 (h, data)：h 是當下的請求處理器（拿 headers、回應用）。
# 名字一律在「被呼叫時」才查（lambda 包起來），測試換掉 server.xxx 一樣生效。
# /admin/login 不在表裡：登入本身就是拿通行碼的地方，不能先要通行碼。


def _admin_read(cache_key, build):
    """後台讀取：走 60 秒快取（admin_cached_read）。"""
    return lambda h, data: h._json(admin_cached_read(cache_key, data, lambda: build(data)))


def _admin_json(build):
    return lambda h, data: h._json(build(data))


def _admin_scheduler(build):
    """定時任務呼叫的路由：ok=false 要回 500，排程器才會記成失敗、會重試。"""
    return lambda h, data: h._json_scheduler(build(data))


def _admin_audited(build, audit, *, scheduler=False, should_audit=None):
    """會動資料的後台寫入：成功才寫一筆稽核紀錄。audit(h, data, response) 回傳稽核內容。"""
    def route(h, data):
        response = build(h, data)
        audit_it = should_audit(response) if should_audit else response.get("ok")
        if audit_it:
            append_audit_event(audit(h, data, response))
        (h._json_scheduler if scheduler else h._json)(response)
    return route


def _admin_strict(build, fallback_code, message, status_for=None):
    """會員維運操作（發分鐘、改方案…）：失敗要回 4xx，前端才會跳錯誤，不能回 200 假裝成功。
    稽核紀錄由各處理函式自己寫（它們手上有改前改後的值）。"""
    def route(h, data):
        response = build(data, h.headers)
        if response.get("ok"):
            h._json(response)
            return
        error_code = (response.get("error") or {}).get("code")
        status = status_for(error_code) if status_for else 400
        h._json_error(status, error_code or fallback_code, message)
    return route


def _enterprise_client_audit(h, data, response):
    client = response.get("client") or {}
    return {
        "eventType": "enterprise_client_created" if response.get("created") else "enterprise_client_updated",
        "targetTable": "enterprise_clients",
        "targetId": client.get("id"),
        "details": {**privileged_actor_context(h.headers), "planTier": client.get("planTier")},
    }


def _summary_audit(event_type, target_table, *, target_client=False, with_period=False):
    """多數企業寫入的稽核長一樣：誰做的＋處理函式回的 summary。"""
    def audit(h, data, response):
        event = {"eventType": event_type, "targetTable": target_table}
        if target_client:
            event["targetId"] = data.get("clientId") or data.get("client_id")
        details = {**privileged_actor_context(h.headers), **(response.get("summary") or {})}
        if with_period:
            details["period"] = response.get("period")
        event["details"] = details
        return event
    return audit


def _invoice_audit(event_type, include_payment=False):
    def audit(h, data, response):
        invoice = response.get("invoice") or {}
        details = {**privileged_actor_context(h.headers), "invoiceNo": invoice.get("invoiceNo")}
        if include_payment:
            details["status"] = invoice.get("status")
            details["paidAmountTwd"] = invoice.get("paidAmountTwd")
        return {
            "eventType": event_type,
            "targetTable": "enterprise_invoices",
            "targetId": invoice.get("id"),
            "details": details,
        }
    return audit


def _billing_settings_save(h, data):
    actor_name = str(data.get("updatedBy") or data.get("updated_by") or "admin")[:120]
    return enterprise_billing_settings_save_response(data, actor=actor_name)


def _billing_settings_audit(h, data, response):
    saved = response.get("settings") or {}
    return {
        "eventType": "enterprise_billing_settings_updated",
        "targetTable": "enterprise_billing_settings",
        "details": {
            **privileged_actor_context(h.headers),
            "updatedBy": saved.get("updatedBy"),
            "issuerCompanyName": saved.get("issuerCompanyName"),
            "bankName": saved.get("bankName"),
            "bankAccountNoMasked": _mask_account_tail(saved.get("bankAccountNo")),
            "isConfigured": response.get("isConfigured"),
        },
    }


def _person_id(data):
    return data.get("personId") or data.get("person_id")


ADMIN_POST_ROUTES = {
    # 讀取（60 秒快取；清單要跟 ADMIN_READ_CACHE_PATHS 一致）
    "/admin/accounts": _admin_read("munea.admin.accounts.v1", lambda d: admin_accounts_summary(d)),
    "/admin/north-star": _admin_read("munea.admin.north-star.v1", lambda d: north_star_summary(d)),
    "/admin/usage": _admin_read("munea.admin.usage.v1", lambda d: admin_usage_summary(d)),
    "/admin/credits": _admin_read("munea.admin.credits.v1", lambda d: admin_credits_summary(d)),
    "/admin/subscription-metrics": _admin_read("munea.admin.subscription-metrics.v1", lambda d: admin_subscription_metrics(d)),
    "/admin/conversation-summaries": _admin_read("munea.admin.conversation-summaries.v1", lambda d: admin_conversation_summaries(d)),
    "/admin/privacy-requests": _admin_read("munea.admin.privacy-requests.v1", lambda d: admin_privacy_requests_summary(d)),
    "/admin/feedback": _admin_read("munea.admin.feedback.v1", lambda d: admin_feedback_summary(d)),
    "/admin/safety-events": _admin_read("munea.admin.safety-events.v1", lambda d: admin_safety_events_summary(d)),
    "/admin/audit-events": _admin_read("munea.admin.audit-events.v1", lambda d: admin_audit_events_summary(d)),
    "/admin/medication-adherence": _admin_read("munea.admin.medication-adherence.v1", lambda d: admin_medication_adherence(d)),
    "/admin/family-health": _admin_read("munea.admin.family-health.v1", lambda d: admin_family_health(d)),
    "/admin/mood-trend": _admin_read("munea.admin.mood-trend.v1", lambda d: admin_mood_trend(d)),
    "/admin/bond-depth": _admin_read("munea.admin.bond-depth.v1", lambda d: admin_bond_depth(d)),
    "/admin/growth-metrics": _admin_read("munea.admin.growth-metrics.v1", lambda d: admin_growth_metrics(d)),
    "/admin/voice-diagnostics": _admin_read("munea.admin.voice-diagnostics.v1", lambda d: admin_voice_diagnostics_summary(d)),

    # 記憶維護（定時鬧鐘或手動）
    "/admin/memory-consolidate": _admin_json(lambda d: consolidate_memory(_person_id(d))),
    "/admin/memory-living-profile": _admin_json(lambda d: refresh_living_profile(_person_id(d))),

    # 定時任務（失敗回 500）
    "/admin/daily-briefing": _admin_scheduler(lambda d: refresh_daily_briefing(d.get("region"), _person_id(d))),
    "/admin/worker-clock-patrol": _admin_scheduler(lambda d: worker_clock_patrol_response(d)),
    "/admin/notifications/drain": _admin_scheduler(lambda d: drain_notification_outbox_response(d)),
    "/admin/retention/run": _admin_scheduler(lambda d: admin_retention_run(d)),

    # 會員維運（失敗回 4xx）
    "/admin/credits/grant": _admin_strict(lambda d, hd: admin_grant_credits_response(d, hd),
                                          "credit_grant_failed", "Credit grant could not be applied"),
    "/admin/subscription/set-plan": _admin_strict(lambda d, hd: admin_set_plan_response(d, hd),
                                                  "plan_change_failed", "Plan change could not be applied"),
    "/admin/subscription/extend-days": _admin_strict(lambda d, hd: admin_extend_subscription_response(d, hd),
                                                     "subscription_extension_failed", "Subscription extension could not be applied"),
    "/admin/inbox/mark": _admin_strict(lambda d, hd: admin_inbox_mark_response(d, hd),
                                       "inbox_mark_failed", "could not save the mark"),
    "/admin/accounts/set-test-flag": _admin_strict(lambda d, hd: admin_set_test_account_flag_response(d, hd),
                                                   "test_flag_update_failed", "Test account flag could not be updated"),
    "/admin/accounts/delete": _admin_strict(
        lambda d, hd: admin_delete_test_account_response(d, hd),
        "account_deletion_failed", "Account could not be deleted",
        status_for=lambda code: 403 if code == "account_deletion_requires_test_flag" else 400),

    # 企業席次（B2B）
    "/admin/enterprise/clients": _admin_json(lambda d: enterprise_clients_response(d)),
    "/admin/enterprise/client/detail": _admin_json(lambda d: enterprise_client_detail_response(d)),
    "/admin/enterprise/client/save": _admin_audited(
        lambda h, d: enterprise_client_save_response(d), _enterprise_client_audit),
    "/admin/enterprise/seats/import-preview": _admin_json(lambda d: enterprise_seats_import_preview_response(d)),
    "/admin/enterprise/seats/import-commit": _admin_audited(
        lambda h, d: enterprise_seats_import_commit_response(d),
        _summary_audit("enterprise_seats_imported", "enterprise_seats", target_client=True)),
    "/admin/enterprise/seats/export": _admin_json(lambda d: enterprise_seats_export_response(d)),
    "/admin/enterprise/seats/grant": _admin_audited(
        lambda h, d: enterprise_seats_grant_response(d),
        _summary_audit("enterprise_seats_grant_attempted", "subscription_ledger")),
    "/admin/enterprise/seats/create-codes": _admin_audited(
        lambda h, d: enterprise_seats_create_codes_response(d),
        _summary_audit("enterprise_seat_codes_created", "enterprise_seats", target_client=True)),
    # 席次生命週期巡掃：排程打的；真的動了資料才記稽核（乾跑只是出報告）。
    "/admin/enterprise/seats/sweep": _admin_audited(
        lambda h, d: enterprise_seats_sweep_response(d),
        _summary_audit("enterprise_seat_lifecycle_sweep", "enterprise_seats"),
        scheduler=True, should_audit=lambda resp: resp.get("ok") and not resp.get("dryRun")),
    "/admin/enterprise/invoices": _admin_json(lambda d: enterprise_invoices_response(d)),
    "/admin/enterprise/invoice/mark-sent": _admin_audited(
        lambda h, d: enterprise_invoice_mark_sent_response(d), _invoice_audit("enterprise_invoice_marked_sent")),
    "/admin/enterprise/invoice/mark-paid": _admin_audited(
        lambda h, d: enterprise_invoice_mark_paid_response(d),
        _invoice_audit("enterprise_invoice_marked_paid", include_payment=True)),
    "/admin/enterprise/monthly-close": _admin_audited(
        lambda h, d: enterprise_monthly_close_response(d),
        _summary_audit("enterprise_monthly_close_run", "enterprise_invoices", with_period=True)),
    "/admin/enterprise/billing-settings": _admin_json(lambda d: enterprise_billing_settings_response(d)),
    "/admin/enterprise/billing-settings/save": _admin_audited(_billing_settings_save, _billing_settings_audit),
    "/admin/enterprise/portal/issue-link": _admin_json(lambda d: admin_enterprise_portal_issue_link_response(d)),
    "/admin/enterprise/staff/invite": _admin_json(
        lambda d: org_api.admin_org_staff_invite_response(d, actor=str(d.get("actor") or "admin"))),
    "/admin/enterprise/consent/status": _admin_json(lambda d: org_api.admin_org_consent_status_response(d)),
    "/admin/enterprise/alerts/export": _admin_json(lambda d: org_alerts.admin_alerts_export_response(d)),
    # 排程：每一家照護機構的提醒算一次（沒人打開提醒匣也照樣發出）
    "/admin/enterprise/alerts/refresh": _admin_scheduler(lambda d: org_alerts.admin_alerts_refresh_all_response(d)),
}


_CLOUD_HOST_MARKERS = ("K_SERVICE", "K_REVISION", "K_CONFIGURATION")   # Cloud Run 一定會帶
_CLOUD_ENV_NAMES = {"production", "prod", "staging", "stage"}


def running_on_cloud_host():
    """這台是不是雲端主機（同 live_voice_server.py 的判斷：Cloud Run 記號或環境名）。"""
    if any(str(os.environ.get(name) or "").strip() for name in _CLOUD_HOST_MARKERS):
        return True
    return str(os.environ.get("MUNEA_ENV_NAME") or "").strip().lower() in _CLOUD_ENV_NAMES


def dev_page_capture_allowed():
    """畫面存檔接口只給本機開發用，而且要主動開才開。

    兩個條件都要成立：明確設了 MUNEA_ENABLE_DEV_PAGE_CAPTURE=1，而且這台不是雲端主機。
    2026-12-17 起「是不是雲端」看主機本身（Cloud Run 一定會帶的 K_SERVICE 等記號，或
    MUNEA_ENV_NAME 是正式／測試機），不再靠「有沒有設大門鑰匙 MUNEA_APP_KEY」——
    通行碼之後會退場，退場那天這個接口不能跟著打開。有設通行碼仍然一律關（多一道，不是唯一依據）。
    2026-12-04 前只看通行碼那個條件，等於「忘了設就開著」。
    """
    if running_on_cloud_host():
        return False
    if os.environ.get("MUNEA_APP_KEY", "").strip():
        return False
    return os.environ.get("MUNEA_ENABLE_DEV_PAGE_CAPTURE", "").strip() == "1"


class H(BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def _send(self, code, ctype, body, extra_headers=None):
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        response_headers = dict(extra_headers or {})
        response_headers.update(BASELINE_SECURITY_HEADERS)
        response_headers.update(admin_security_headers(getattr(self, "path", ""), ctype))
        for name, value in response_headers.items():
            self.send_header(name, str(value))
        origin = (self.headers.get("Origin") or "").strip().rstrip("/")
        if origin and origin in cors_origins():
            self.send_header("Access-Control-Allow-Origin", origin)
            self.send_header("Vary", "Origin")
        # 2026-07-11 主蘇菲：原本沒貼任何保鮮標籤 → iPhone Safari 啟發式快取、Edward 連三版更新都看到舊頁
        # （症狀組合跟三版前完全一致才抓到）。一律要求「每次回來源頭驗一下有沒有新版」，鋪版即刻生效。
        # 2026-10-26 例外：後台帶版本號的 js/css 可留一小時（static_cache_control）。
        self.send_header("Cache-Control", static_cache_control(getattr(self, "path", "")))
        # 2026-10-26：後台 admin.js 175KB、彙總 JSON 動輒幾十 KB，以前一律不壓縮。
        # 瀏覽器說得懂 gzip 就壓；不到 1KB 或圖片／聲音不壓（壓了反而大）。
        accept_encoding = str((getattr(self, "headers", None) or {}).get("Accept-Encoding") or "").lower()
        if body and len(body) >= 1024 and "gzip" in accept_encoding and str(ctype).startswith(GZIP_CONTENT_TYPES):
            body = gzip.compress(body, compresslevel=5)
            self.send_header("Content-Encoding", "gzip")
            self.send_header("Vary", "Accept-Encoding")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_OPTIONS(self):
        origin = (self.headers.get("Origin") or "").strip().rstrip("/")
        if not origin or origin not in cors_origins():
            self._json_error(403, "cors_origin_denied", "Origin is not allowed")
            return
        self.send_response(204)
        self.send_header("Access-Control-Allow-Origin", origin)
        self.send_header("Vary", "Origin")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header(
            "Access-Control-Allow-Headers",
            "Authorization, Content-Type, X-Munea-Key, X-Munea-Admin-Token, X-Munea-Provider-Token",
        )
        self.send_header("Access-Control-Max-Age", "600")
        for name, value in admin_security_headers(getattr(self, "path", "")).items():
            self.send_header(name, value)
        self.send_header("Content-Length", "0")
        self.end_headers()

    def _json(self, obj):
        if self.path.split("?", 1)[0] in CLOUD_REQUIRED_PATHS and supabase_adapter.request_saw_unreachable():
            self._json_error(503, "cloud_unavailable", "Data service is temporarily unavailable",
                             extra_headers={"Retry-After": 20})
            return
        self._send(200, "application/json; charset=utf-8", json.dumps(obj, ensure_ascii=False).encode())

    def _json_scheduler(self, obj):
        """給 Cloud Scheduler 直接打的定時任務端點用（/admin/retention/run 等）：
        跟 _json 一樣回同一包 JSON，但 obj.ok 是 false 時要回非 2xx。
        _json 一律回 200——Scheduler 只認 HTTP 狀態碼，不解析 body，於是失敗的
        排程被記成『成功』、沒人收到告警也沒有自動重試（2026-11-08 沙利曼盤點）。
        只用在這幾支排程端點，刻意不改全域 _json（其餘幾十支 /admin/* 讀取接口
        前端靠 body.ok 自己判斷，不能跟著改 HTTP 狀態碼）。"""
        status = 500 if isinstance(obj, dict) and obj.get("ok") is False else 200
        if status == 500 and obj.get("error") == "client_not_found":
            status = 404   # 呼叫的人給了不存在的機構，不是主機壞掉；排程器一樣記成失敗
        self._send(status, "application/json; charset=utf-8", json.dumps(obj, ensure_ascii=False).encode())

    def _json_error(self, code, err_code, message="Request could not be processed", detail=None, extra_headers=None):
        rid = request_id()
        body = {"ok": False, "error": {"code": err_code, "message": message, "requestId": rid}}
        if detail and os.environ.get("MUNEA_DEBUG_API") == "1":
            body["error"]["detail"] = str(detail)[:160]
        self._send(code, "application/json; charset=utf-8", json.dumps(body, ensure_ascii=False).encode(), extra_headers=extra_headers)

    def _read_json_body(self):
        ln = int(self.headers.get("Content-Length", 0))
        if ln > MAX_JSON_BODY_BYTES:
            raise ValueError("payload_too_large")
        raw = self.rfile.read(ln).decode("utf-8", "replace") if ln else "{}"
        return json.loads(raw or "{}")

    def do_GET(self):
        path = self.path.split("?", 1)[0]
        if path in ("/version", "/version/"):
            self._json({"ok": True, "release": BRAIN_RELEASE_METADATA})
            return
        if path in ("/healthz", "/healthz/"):
            self._json({
                "ok": True,
                "service": "munea-local-engine",
                "release": BRAIN_RELEASE_METADATA,
                "time": utc_now(),
                "runtime": {"concurrency": "threading", "jsonStoreWrites": "atomic", "authRequired": auth_required_mode()},
                "contracts": ["auth-status", "account-bootstrap", "app-profile", "companion-profile", "person-profile", "persona-context", "entitlements", "credits-balance", "credits-grant", "credits-consume", "apple-transaction", "apple-notifications-v2", "voice-session", "avatar-session", "ai-brain-status", "memory-extract", "memory-retrieve", "conversation-summary", "butler-post-turn", "guardian-evaluate", "perception-topic-plan", "perception-snapshot", "product-event", "visit-summary", "feedback", "family-invitations", "family-members", "family-relays", "safety-contacts", "safety-alert", "consent-records", "routine-reminders", "medication-doses", "push-devices", "notification-inbox", "admin-accounts", "admin-north-star", "admin-usage", "admin-credits", "admin-conversation-summaries", "admin-privacy-requests", "admin-feedback", "admin-safety-events", "admin-audit-events", "admin-voice-diagnostics", "privacy-export", "account-deletion"],
                "backend": {k: v for k, v in data_backend_status().items() if k in ("provider", "enabled")},  # 不用登入就看得到：不列資料表與設定名稱
                "notificationPush": apns_status(),
                "notificationPushAndroid": fcm_service.status(),
                # 2026-07-29：機器活著不等於她講得出話。今晚額度用完、兩台都啞了，
                # 巡邏燈卻全綠——因為誰都沒在問這一句。
                "ai": ai_health.status(),
            })
            return
        if path in ("/selftest/text", "/selftest/text/"):
            # 自我檢查（2026-12-04）：真的叫一次文字模型，看門狗定時來打。
            # 沒帶對薄門鑰匙一律 404、不叫模型；60 秒內只真的叫一次。細節見 text_selftest.py。
            if not text_selftest.authorized(self.headers):
                self._send(404, "text/plain; charset=utf-8", b"404")
                return
            status, body = text_selftest.response(
                text_selftest.cached(lambda: text_selftest.run_text_selftest(eng.client)))
            alert_if_safety_push_stuck()
            self._send(status, "application/json; charset=utf-8", body, extra_headers={"X-Robots-Tag": "noindex"})
            return
        if path == "/enterprise/portal/report":
            # 機構窗口下載月報：不吃管理鑰匙、不吃會員登入證，吃的是網址裡那張簽章憑證。
            query_string = self.path.split("?", 1)[1] if "?" in self.path else ""
            status, ctype, body = org_portal_report_response(query_string)
            self._send(status, ctype, body, extra_headers={"X-Robots-Tag": "noindex, nofollow"})
            return
        if opens_admin_console(path, self.headers.get("Host")):
            self._send(302, "text/plain; charset=utf-8", b"", extra_headers={"Location": "/admin.html"})
            return
        if path in ("/", ""):
            path = "/index.html"
        rel = posixpath.normpath(path).lstrip("/")
        full = os.path.normpath(os.path.join(WEB_DIR, rel))
        # 防目錄穿越；開發用的頁面在雲端也當作沒有（web_surface）
        if not full.startswith(WEB_DIR) or not os.path.isfile(full) or not web_surface.is_public_file(rel):
            self._send(404, "text/plain; charset=utf-8", b"404"); return
        ext = os.path.splitext(full)[1].lower()
        with open(full, "rb") as f:
            self._send(200, EXT.get(ext, "application/octet-stream"), f.read())

    def do_POST(self):
        supabase_adapter.begin_request()
        scope_token = None
        try:
            # 薄門（正式上線 · 7/9；2026-12-17 改成不只認通行碼）：擋「陌生人拿網址直接來打」的流量。
            # 帶對通行碼（舊版 App）、帶登入憑證、帶管理／供應商憑證，或打的是自己會驗身分的公開接口
            # （沒帶通行碼時過 IP 限流）才進得來；規則全在 thin_door_check 一處。沒設 key＝不啟用。
            request_path = self.path.split("?", 1)[0]
            _door_block = thin_door_check(
                request_path, self.headers,
                client_ip_from_headers(self.headers, self.client_address[0] if self.client_address else ""))
            if _door_block:
                _door_status, _door_code, _door_message, _door_retry = _door_block
                self._json_error(_door_status, _door_code, _door_message,
                                 extra_headers={"Retry-After": _door_retry} if _door_status == 429 else None)
                return
            data = self._read_json_body()
            # 後台寫入動作（發分鐘、改方案、刪帳號、月結…）→ 讀接口的 60 秒快取整個作廢，下一眼一定是新的。
            # 只有帶對管理通行碼才清（2026-12-02）：不然拿得到 App 大門鑰匙的人就能一直清快取、讓後台每次都直打資料庫。
            if (request_path.startswith("/admin/") and request_path not in ADMIN_READ_CACHE_PATHS
                    and request_path != "/admin/login" and admin_authorized(self.headers)[0]):
                admin_read_cache_clear()
            # Voice→Brain 內部通道（通話記憶）：Voice 沒有用戶的登入 token，
            # 改用共用內部密語驗證（同家人傳話簽章密語的做法），身分由 call token
            # 的已驗證 user_id 在 Brain 端解析。密語沒設＝通道關閉，一律 403。
            if request_path in ("/voice/call-memory", "/voice/call-recap", "/voice/health-context", "/voice/reply-context",
                                "/voice/guardian-event", "/voice/health-recommended"):
                _voice_secret = os.environ.get("MUNEA_VOICE_BRAIN_SECRET", "").strip()
                _supplied = (self.headers.get("Authorization") or "").replace("Bearer ", "", 1).strip()
                if not _voice_secret or not _supplied or not hmac.compare_digest(_supplied, _voice_secret):
                    self._json_error(403, "voice_internal_secret_required",
                                     "Voice internal secret is missing or wrong")
                    return
                _voice_internal = {
                    "/voice/call-memory": voice_call_memory_response,
                    "/voice/call-recap": voice_call_recap_response,
                    "/voice/health-context": voice_health_context_response,
                    "/voice/health-recommended": voice_health_recommended_response,
                    "/voice/reply-context": voice_reply_context_response,
                    "/voice/guardian-event": voice_guardian_event_response,
                }
                self._json(_voice_internal[request_path](data))
                return
            auth_gate = require_verified_auth(self.headers, self.path, data)
            # Family-circle invites always require a verified identity, even in
            # local/demo mode where most endpoints may allow a guest preview.
            # A join code is never an authentication credential.
            # 機構端專區 /org/*（2026-10-29）同理：機構人員的身分就是登入證本身（org_staff 對照），
            # 本機／示範模式也不能放行沒登入的人——沒身分＝不知道他是哪家的人。
            if request_path in ("/family/invitations", "/family-relays", "/push/devices", "/notifications", "/notifications/settings", "/enterprise/redeem-code", "/family/membership") or request_path.startswith("/org/"):
                family_auth = verify_auth_context(self.headers)
                if not family_auth.get("ok"):
                    self._json_error(401, family_auth.get("code") or "auth_required", "Verified account token is required")
                    return
                auth_gate = {"ok": True, "required": True, "auth": public_auth_context(family_auth)}
                if request_path.startswith("/org/"):
                    # 機構人員第一次登入用 email 對邀請名單：只有 email 確認過才准對（#722 信任關卡）
                    auth_gate["auth"]["emailVerified"] = auth_email_verified(family_auth)
            if not auth_gate.get("ok"):
                self._json_error(401, auth_gate.get("code") or "auth_required", "Verified account token is required")
                return
            # AI 端點限流：驗完身分、還沒碰資料櫃/LLM 之前就擋，超額的請求不花後面任何成本。
            if request_path in AI_RATE_LIMITED_PATHS:
                _actor = (auth_gate.get("auth") or {}).get("authUserId")
                if not _actor:
                    _actor = client_ip_from_headers(self.headers, self.client_address[0] if self.client_address else "")
                _limited, _retry_after = ai_rate_limited(_actor, request_path)
                if _limited:
                    self._json_error(429, "rate_limited", "Too many requests, please slow down",
                                     extra_headers={"Retry-After": _retry_after})
                    return
            scope_token = bind_request_data_identity(
                auth_gate,
                # /org/*：機構人員通常沒有 App 帳號（沒有 account_members 列），查不到帳號身分是正常的，
                # 不是錯——他的身分由 org_api.resolve_staff 用 authUserId／email 對 org_staff 表決定。
                allow_missing=(self.path.split("?", 1)[0] == "/account-bootstrap" or request_path.startswith("/org/")),
            )
            authorize_request_data_scope(self.path, data, auth_gate)
            # 後台路由：查 ADMIN_POST_ROUTES（在 class H 上面）。命中就一定先驗管理通行碼，
            # 每條路由不用再各自寫一次；沒過一律 403。
            admin_route = ADMIN_POST_ROUTES.get(self.path)
            if admin_route is not None:
                ok, code = admin_authorized(self.headers)
                if not ok:
                    self._json_error(403, code, "Admin token is required")
                else:
                    admin_route(self, data)
                return
            char = data.get("char") or DEFAULT_CHAR
            if self.path == "/open":
                t = eng.open_chat(char) if localization.normalize_locale(data.get("locale")) == "zh-TW" else reply_conv([], char, data)
                t = localization.assistant_output_text(t, data.get("locale"))
                self._json({"reply": t, "audio": tts_b64(t, char, data.get("locale"))})
            elif self.path == "/chat":
                self._json(chat_response(data, char))
            elif self.path == "/quiz-questions":
                self._json(quiz_questions_response(data))
            elif self.path == "/voice-session":
                self._json(voice_session(data))
            elif self.path == "/voice-note":
                self._json(decode_voice_note(data))
            elif self.path == "/avatar-session":
                self._json(avatar_session_response(data))
            elif self.path == "/feedback":
                self._json(feedback_response(data))
            elif self.path == "/product-event":
                self._json(product_event_response(data))
            elif self.path == "/visit-summary":
                self._json(visit_summary_response(data))
            elif self.path == "/care-week":
                self._json(care_week_response(data))
            elif self.path == "/ai/brain-status":
                self._json(model_router.brain_status_response())
            elif self.path == "/persona/context":
                self._json(persona_context_response(data))
            elif self.path == "/memory/extract":
                self._json(memory_extract_response(data))
            elif self.path == "/memory/retrieve":
                self._json(memory_retrieve_response(data))
            elif self.path == "/conversation-summary":
                self._json(conversation_summary_response(data))
            elif self.path == "/butler/post-turn":
                # guardianCrisisSeen 只認語音主機走內部通道帶來的；App 這條公開路送來的一律拿掉
                if isinstance(data, dict):
                    data.pop("guardianCrisisSeen", None)
                    data.pop("guardianCrisisReason", None)
                self._json(butler_post_turn_response(data))
            elif self.path == "/admin/login":
                _cip = client_ip_from_headers(self.headers, self.client_address[0] if self.client_address else "")
                self._json(admin_login_response(data, client_ip=_cip))
            elif self.path == "/enterprise/portal/summary":
                # 機構窗口專區：不吃管理鑰匙，吃的是管理員發出去的簽章連結。
                self._json(org_portal_summary_response(data))
            # 機構端專區 /org/*（第 2 段 · 2026-10-29）：身分＝上面已驗過的登入證（auth_gate["auth"]），
            # 誰能看哪家、哪一位、看多深，全在 engine/org_api.py 一處決定。
            elif self.path == "/org/me":
                self._json(org_api.org_me_response(auth_gate.get("auth"), data))
            elif self.path == "/org/summary":
                self._json(org_api.org_summary_response(auth_gate.get("auth"), data))
            elif self.path == "/org/elders":
                self._json(org_api.org_elders_response(auth_gate.get("auth"), data))
            elif self.path == "/org/elder/care-week":
                self._json(org_api.org_elder_care_week_response(auth_gate.get("auth"), data))
            elif self.path == "/org/reports":
                self._json(org_api.org_reports_response(auth_gate.get("auth"), data))
            # 第 3 段（2026-11-18 · 補助案 C4）：異常提醒匣、逐筆判定、自家紀錄。
            elif self.path == "/org/alerts":
                self._json(org_alerts.org_alerts_response(auth_gate.get("auth"), data))
            elif self.path == "/org/alert/mark":
                self._json(org_alerts.org_alert_mark_response(auth_gate.get("auth"), data))
            elif self.path == "/org/audit":
                self._json(org_alerts.org_audit_response(auth_gate.get("auth"), data))
            elif self.path == "/org/settings":
                self._json(org_alerts.org_settings_response(auth_gate.get("auth"), data))
            elif self.path == "/org/settings/save":
                self._json(org_alerts.org_settings_save_response(auth_gate.get("auth"), data))
            # App 端（家庭成員）：機構照護模式同意——只認已驗證的帳號身分，席次必須綁在自己帳號上。
            elif self.path == "/org-consent":
                self._json(org_api.org_consent_status_response(REQUEST_DATA_IDENTITY.get(), data))
            elif self.path == "/org-consent/set":
                self._json(org_api.org_consent_set_response(REQUEST_DATA_IDENTITY.get(), data))
            elif self.path == "/family/state":
                self._json(family_state_response(data))
            elif self.path == "/family/membership":
                self._json(family_membership_response(data, actor=auth_gate.get("auth")))
            elif self.path == "/family/invitations":
                _cip = client_ip_from_headers(self.headers, self.client_address[0] if self.client_address else "")
                self._json(family_invitations_response(data, client_ip=_cip, actor=auth_gate.get("auth")))
            elif self.path == "/enterprise/redeem-code":
                _cip = client_ip_from_headers(self.headers, self.client_address[0] if self.client_address else "")
                self._json(enterprise_redeem_code_response(data, client_ip=_cip, actor=auth_gate.get("auth")))
            elif self.path == "/family-members":
                self._json(family_members_response(data))
            elif self.path == "/family-relays":
                self._json(family_relays_response(data))
            elif self.path == "/safety-contacts":
                self._json(safety_contacts_response(data))
            elif self.path == "/safety-alert":
                self._json(safety_alert_response(data))
            elif self.path == "/consent-records":
                self._json(consent_records_response(data))
            elif self.path == "/family/activity":
                self._json(family_activity_response(data))
            elif self.path == "/routine-reminders":
                self._json(routine_reminders_response(data))
            elif self.path == "/medication-doses":
                self._json(medication_doses_response(data))
            elif self.path == "/push/devices":
                self._json(push_devices_response(data))
            elif self.path == "/notifications/settings":
                self._json(notification_settings_response(data))
            elif self.path == "/notifications":
                self._json(notification_events_response(data))
            elif self.path == "/wellbeing/trend":
                self._json(wellbeing_trend_response(data))
            elif self.path == "/wellbeing/log":
                self._json(wellbeing_log_response(data))
            elif self.path == "/wellbeing/recent":
                self._json(wellbeing_recent_response(data))
            elif self.path == "/proactive/opening":
                self._json(proactive_opening_response(data))
            elif self.path == "/care-schedule":
                self._json(care_schedule_response(data))
            elif self.path == "/guardian/evaluate":
                self._json(guardian_evaluate_response(data))
            elif self.path == "/perception/topic-plan":
                self._json(topic_perception_plan_response(data))
            elif self.path == "/perception/snapshot":
                self._json(perception_snapshot_response(data))
            elif self.path == "/companion-profile":
                self._json(companion_profile_response(data))
            elif self.path == "/person-profile":
                self._json(person_profile_response(data))
            elif self.path == "/app-profile":
                self._json(app_profile_response(data))
            elif self.path == "/auth-status":
                self._json(auth_status_response(self.headers))
            elif self.path == "/account-bootstrap":
                self._json(bootstrap_account_response(data, self.headers))
            elif self.path == "/entitlements":
                action = (data.get("action") or "load").lower()
                if action in ("save", "replace"):
                    ok, code = privileged_billing_write_authorized(self.headers)
                    if not ok:
                        self._json_error(403, code, "Admin token is required for entitlement changes")
                        return
                response = entitlements_response(data)
                if action in ("save", "replace") and response.get("ok"):
                    append_audit_event({
                        "eventType": "entitlements_changed",
                        "targetTable": "subscription_ledger",
                        "details": {
                            **privileged_actor_context(self.headers),
                            "activePlan": response.get("billing", {}).get("activePlan"),
                            "action": action,
                        },
                    })
                self._json(response)
            elif self.path == "/subscription-event":
                ok, code = privileged_billing_write_authorized(self.headers, allow_provider=True)
                if not ok:
                    self._json_error(403, code, "Provider or admin token is required for subscription events")
                    return
                response = subscription_event_response(data)
                if response.get("ok"):
                    event = data.get("event") or {}
                    append_audit_event({
                        "eventType": "subscription_event_accepted",
                        "targetTable": "subscription_ledger",
                        "details": {
                            **privileged_actor_context(self.headers, allow_provider=True),
                            "provider": data.get("provider") or "apple-app-store-server-notifications-v2",
                            "eventType": event.get("type") or event.get("notificationType") or "unknown",
                            "serverVerificationRequired": True,
                        },
                    })
                self._json(response)
            elif self.path == "/credits/balance":
                self._json(credits_balance_response(data))
            elif self.path == "/purchases/history":
                self._json(purchase_history_response(data))
            elif self.path == "/apple/transaction":
                self._json(apple_transaction_response(data, auth_gate=auth_gate))
            elif self.path == "/google/transaction":
                self._json(google_transaction_response(data, auth_gate=auth_gate))
            elif self.path == "/apple/notifications":
                response = apple_notification_response(data)
                if response.get("ok"):
                    self._json(response)
                else:
                    error = response.get("error") or {}
                    self._json_error(
                        503 if response.get("retryable") else 400,
                        error.get("code") or "apple_notification_rejected",
                        "App Store notification could not be applied",
                    )
            elif self.path == "/credits/grant":
                ok, code = privileged_billing_write_authorized(self.headers)
                if not ok:
                    self._json_error(403, code, "Admin token is required for credit grants")
                    return
                response = credits_grant_response(data)
                if response.get("ok"):
                    tx = response.get("transaction") or {}
                    append_audit_event({
                        "eventType": "credits_granted",
                        "targetTable": "credit_transactions",
                        "details": {
                            **privileged_actor_context(self.headers),
                            "transactionId": tx.get("id"),
                            "amount": tx.get("amount"),
                            "walletType": tx.get("walletType"),
                            "source": tx.get("source"),
                            "reason": tx.get("reason"),
                        },
                    })
                self._json(response)
            elif self.path == "/credits/consume":
                ok, code = privileged_billing_write_authorized(self.headers)
                if not ok:
                    self._json_error(403, code, "Admin token is required for direct credit consumption")
                    return
                response = credits_consume_response(data)
                if response.get("ok"):
                    append_audit_event({
                        "eventType": "credits_consumed_directly",
                        "targetTable": "credit_transactions",
                        "details": {
                            **privileged_actor_context(self.headers),
                            "transactionIds": [tx.get("id") for tx in response.get("transactions", [])],
                            "amount": data.get("amount") or data.get("credits"),
                            "feature": data.get("feature"),
                        },
                    })
                self._json(response)
            elif self.path == "/dev/page-capture":
                # 本機開發用：把前端傳來的畫面 HTML 原樣存檔。
                # 要明確設 MUNEA_ENABLE_DEV_PAGE_CAPTURE=1 才開；雲端主機一律當作沒有這個接口（見 dev_page_capture_allowed）。
                if not dev_page_capture_allowed():
                    self._json_error(404, "not_found", "Not found")
                    return
                name = "".join(ch for ch in str(data.get("name") or "page") if ch.isalnum() or ch in "-_")[:40]
                cap_dir = os.path.join(os.path.dirname(HERE), ".design-sync", "captures")
                os.makedirs(cap_dir, exist_ok=True)
                cap_path = os.path.realpath(os.path.join(cap_dir, name + ".html"))
                if not cap_path.startswith(os.path.realpath(cap_dir) + os.sep):
                    self._json_error(404, "not_found", "Not found")
                    return
                with open(cap_path, "w", encoding="utf-8") as f:
                    f.write(str(data.get("html") or ""))
                self._json({"ok": True, "name": name})
            elif self.path == "/privacy-export":
                self._json(privacy_export_response(data))
            elif self.path == "/account-deletion":
                self._json(account_deletion_response(data, auth_gate=auth_gate))
            else:
                self._send(404, "text/plain; charset=utf-8", b"404")
        except json.JSONDecodeError as e:
            self._json_error(400, "invalid_json", "Request body must be valid JSON", e)
        except ValueError as e:
            if str(e) == "payload_too_large":
                self._json_error(413, "payload_too_large", "Request body is too large")
            elif str(e) == "audio_note_too_large":
                self._json_error(413, "audio_note_too_large", "Audio note is too large")
            elif str(e) == "unsupported_audio_mime":
                self._json_error(415, "unsupported_audio_mime", "Audio MIME type is not supported")
            else:
                self._json_error(400, "invalid_request", "Request could not be processed", e)
        except PermissionError as e:
            if str(e) == "account_scope_missing":
                self._json_error(403, "account_scope_missing", "This account must be initialized before accessing private data")
            else:
                self._json_error(403, "forbidden", "Request is not allowed", e)
        except Exception as e:
            try:
                notify.alert("engine", getattr(self, "path", "?"), alert_error_text(e))
            except Exception as notify_error:
                log_fallback_exception("send engine error alert", notify_error)
            self._json_error(500, "internal_error", "Request could not be processed", e)
        finally:
            if scope_token is not None:
                REQUEST_DATA_IDENTITY.reset(scope_token)


if __name__ == "__main__":
    try:
        port = int(os.environ.get("MUNEA_PORT") or "8200")
    except ValueError:
        port = 8200
    print(f"沐寧 App 伺服器啟動 → http://localhost:{port}  （Ctrl+C 結束）")
    # 門向：本機照舊只開給自己家（安全）；雲端主機（Cloud Run）由配方設 MUNEA_HOST=0.0.0.0 開正門
    host = os.environ.get("MUNEA_HOST") or "127.0.0.1"
    cloud_resync.start_worker()  # 90分#2：背景回補工人（欠雲端的帳、趁恢復自動補回）
    ThreadingHTTPServer((host, port), H).serve_forever()

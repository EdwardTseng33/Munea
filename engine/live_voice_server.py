"""沐寧 · 即時語音橋接（stage 1）

瀏覽器 ⇄ 這個橋 ⇄ Gemini Live。讓長輩「開口就即時跟寧寧講電話」。
- 獨立的 async WebSocket 伺服器（:8201），不動 engine/server.py（那是 Codex 的地盤）。
- 把寧寧的人格＋非醫療界線＋長輩記憶（重用 chat_engine）當成 Live 的 system instruction，
  所以即時語音的寧寧也有個性、也記得使用者。

跑法：GEMINI_API_KEY=... python engine/live_voice_server.py
訊息協定（瀏覽器→橋）：
  - binary：麥克風 PCM16 @16kHz（即時串流）
  - {"type":"text","text":"..."}：純文字（測試/打字備援）
  - {"type":"audio_end"}：這段說完了
訊息協定（橋→瀏覽器）：
  - binary：寧寧的語音 PCM16 @24kHz
  - {"type":"caption","who":"nening|user","text":"..."}
  - {"type":"interrupted"} / {"type":"turn_complete"}
"""

import os
import sys
import json
import time
import datetime
import asyncio
import concurrent.futures
import uuid
import base64
import io
import wave
import hmac
import hashlib
import re
from urllib.parse import urlencode

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from env_loader import load_engine_env
from voice_echo_guard import (frame_rms, in_output_window, should_drop_uplink_frame,
                              note_playout, in_playout_window, guard_enabled, guard_rms_threshold,
                              sustained_voice_evidence, speaker_threshold,
                              decide_speaker_evidence, his_turn)
import voice_resume
load_engine_env()  # 跟 server.py 同款：自動吃 engine/.env.local 的鑰匙、環境變數優先
from service_metadata import build_service_metadata
import call_terms
import memory_pack
import chat_engine as eng
import gemini_models
import health_kb
import health_selector
import care_opening
import spoken_date
import localization
import live_lookup
import voice_turn_semantics
import voice_turn_completion
import voice_tool_continuity
import voice_reasoning_leak
import guardian_second_look
import voice_hangup
from voice_locale_session import VoiceLocaleSession
from call_control_client import post_internal, verify_call_token, CallControlError
from google import genai
from google.genai import errors as genai_errors
from google.genai import types
import web_surface
import websockets
from websockets.http11 import Response
from websockets.datastructures import Headers

# 引擎選擇（2026-07-30 Edward 拍板「開始測試 2.5 正式版」）：預設 31＝現行、零改變。
# vertex25＝Google 雲正式版 2.5 原生語音（gemini-live-2.5-flash-native-audio @ us-central1）。
# 7/30 三關實測：吃 cmn-TW+Leda ✅、附和/主動接話開關存在 ✅、第一聲 750ms（僅比 3.1 慢 0.1 秒）。
# 7/25 否決三理由全數失效——但正式採用前仍要過 19 題考卷＋Edward 人耳。
VOICE_ENGINE = os.environ.get("MUNEA_VOICE_ENGINE", "31").strip().lower()
#
# 38＝gemini-3.8-live（2026-09-15 正式版）。Google 官方停用頁（2026-11-12 查）：
# gemini-3.1-flash-live-preview 最早 2026-11-17 關閉、接替者就是 gemini-3.8-live。
# 跟 31 走同一條路（開發者鑰匙、同一份 live_config、同價），只換模型名；
# 預設仍是 31、零改變——測試機先設 MUNEA_VOICE_ENGINE=38 跑完考卷＋真機，再切正式。
# 11/12 本機同設定初測：完整設定接得上、首聲中位 847ms（3.1 是 550ms）、
# 工具呼叫改成「先叫工具、該輪無聲音就 turn_complete，收到工具結果才開口」。
if VOICE_ENGINE in ("vertex25", "25", "native25"):
    MODEL = os.environ.get("MUNEA_VOICE_MODEL_OVERRIDE") or "gemini-live-2.5-flash-native-audio"
elif VOICE_ENGINE in ("38", "live38", "3.8"):
    VOICE_ENGINE = "38"
    MODEL = os.environ.get("MUNEA_VOICE_MODEL_OVERRIDE") or "gemini-3.8-live"
elif VOICE_ENGINE in ("4", "40", "live4", "g4"):
    # 4＝gemini-4-live（2026-12-02 上線）。Google 官方（2026-12-15 直接讀原始頁）：
    # 是 gemini-3.8-live 的接替者、牌價相同（文字入 0.75／聲音入 3.00／聲音出 12.00 美金每百萬）；
    # 3.8 沒有公布關閉日。官方遷移做法＝只換模型名、不送 thinking_level，回合收尾與工具呼叫行為照 3.8。
    # 所以這裡跟 38 走同一套調校（_ENGINE_38_FAMILY）：工具標 BLOCKING、不送 thinking_level、開場不接語言尾巴。
    VOICE_ENGINE = "4"
    MODEL = os.environ.get("MUNEA_VOICE_MODEL_OVERRIDE") or "gemini-4-live"
else:
    VOICE_ENGINE = "31"
    MODEL = "gemini-3.1-flash-live-preview"
# 3.8 那一代以後的調校（為 3.8 量出來的三件事）4 照樣適用；之後換代先加進這裡、再逐項重驗。
_ENGINE_38_FAMILY = VOICE_ENGINE in ("38", "4")
TURN_END_SILENCE_MS = 180
TURN_END_SILENCE_PCM = b"\x00\x00" * int(24000 * TURN_END_SILENCE_MS / 1000)
# Vertex Live currently needs actual PCM silence to close an explicit audio
# turn reliably; audio_stream_end alone does not substitute for AAD silence.
# This padding is sent immediately (no wall-clock sleep), and the App reports
# how much real tail it already retained so the provider receives 900ms total.
try:
    _provider_explicit_turn_tail_ms = int(
        os.environ.get("MUNEA_VOICE_EXPLICIT_TURN_TAIL_MS", "900")
    )
except (TypeError, ValueError):
    _provider_explicit_turn_tail_ms = 900
PROVIDER_EXPLICIT_TURN_TAIL_MS = max(650, min(1200, _provider_explicit_turn_tail_ms))
# Vertex Native Audio occasionally accepts a very short first utterance and its
# explicit end marker without producing either input transcription or output.
# More synthetic silence does not repair that state. Keep the recovery bounded
# to the first, short, audible opening so ordinary turns remain provider-driven.
SHORT_OPENING_MAX_PCM_BYTES = 16000 * 2 * 3
try:
    _short_opening_recovery_ms = int(
        os.environ.get("MUNEA_VOICE_SHORT_OPENING_RECOVERY_MS", "1350")
    )
except (TypeError, ValueError):
    _short_opening_recovery_ms = 1350
SILENT_OPENING_QUIET_S, SILENT_OPENING_MAX_S = 3.0, 10.0
SHORT_OPENING_RECOVERY_MS = max(50, min(2500, _short_opening_recovery_ms))
# 通話延長（2026-07-25 · 治「講超過 10 分鐘被硬切斷」）：Gemini Live 對每個底層連線有
# 時間上限，快到的時候會先送 GoAway 預警（time_left）才真的斷線。GOAWAY_RECONNECT_MARGIN_S
# 是提早多少秒動手換線（留給重連握手的緩衝，別真的卡到 0 秒才動）；MAX_SESSION_RECONNECTS
# 是這通電話最多允許換幾次底層連線的安全閥（防禦性上限，不是預期會用到）。
GOAWAY_RECONNECT_MARGIN_S = float(os.environ.get("MUNEA_VOICE_GOAWAY_MARGIN_S", "3"))
MAX_SESSION_RECONNECTS = int(os.environ.get("MUNEA_VOICE_MAX_RECONNECTS", "8"))
LOOKUP_CUE_TAIL_MS = 80
LOOKUP_CUE_TAIL_PCM = b"\x00\x00" * int(24000 * LOOKUP_CUE_TAIL_MS / 1000)


def _recoverable_provider_session_abort(error, resumption_handle=None):
    """Recognize Gemini's resumable session-limit close without hiding errors."""
    code = getattr(error, "code", None)
    text = str(error or "").lower()
    return bool(
        resumption_handle
        and str(code) == "1008"
        and "operation was aborted" in text
    )


_FACE_HOSTS = re.compile(
    r"^(?:[a-z0-9-]+-8188\.proxy\.runpod\.net|tw-\d+\.access\.glows\.ai|[a-z0-9-]+--munea-[a-z0-9-]+\.modal\.run)$")


def _face_host_allowed(url):
    """雲端臉的主機只有這三家的固定寫法（擬真臉目前關著，架構留著）。"""
    from urllib.parse import urlparse
    parts = urlparse(url)
    return parts.scheme == "https" and bool(_FACE_HOSTS.match((parts.hostname or "").lower()))


def _browser_line_open(ws):
    """手機這頭的線還開著嗎。分得出「他掛斷」和「Google 那頭先關」。"""
    return getattr(ws, "state", None) in (None, websockets.State.OPEN)


# ── 兩支儀表的算法（2026-08-01 · Edward 7/31 深夜「變慢＋斷斷續續」查不到證據後重做）──
# 抽成純函式的理由：這兩個數字原本寫在通話迴圈裡，一個從頭到尾沒人驗算過，
# 結果兩支都在量別的東西（見各自註解），出事時反而讓人以為「數據顯示沒問題」。
# 抽出來就能用測試把「起點是什麼」釘死，之後誰改都會被守門測試擋下來。

def reply_latency_ms(now, last_voice_at=0.0, last_packet_at=None):
    """他講完到她出聲，幾毫秒。回 (毫秒, 起點是什麼)。

    起點必須是「最後一次真的聽到人聲」。舊版拿 last_packet_at（每一格麥克風封包都會
    刷新，包含全靜音），量到的永遠是一格封包的間隔（正式機實測 7-38 毫秒）＝根本沒在量。
    真的沒聽過人聲時（開場招呼、純文字輸入）才退回封包時間，並在回傳值標明。
    """
    if last_voice_at:
        return round((now - last_voice_at) * 1000), "user_voice"
    if last_packet_at is None:
        return None, "unknown"
    return round((now - last_packet_at) * 1000), "last_packet"


def note_turn_gap(now, turn_last_out, current_max_ms=0.0):
    """這一輪送聲音，相鄰兩塊之間最久的空檔（毫秒）。回 (新的最大值, 這一塊的空檔)。

    turn_last_out 是「這一輪」的上一塊，每輪開始必須歸零——舊版拿整通共用的
    last_out 比，於是每輪第一塊都量到「兩句話中間他在想事情」那段安靜
    （正式機報過 45,540 毫秒＝他想了 45 秒，被記成她卡了 45 秒）。
    """
    if turn_last_out is None:
        return current_max_ms, None
    gap = (now - turn_last_out) * 1000
    return (gap if gap > current_max_ms else current_max_ms), gap


def should_recover_short_opening(*, input_bytes, non_silent, asr_turns,
                                 assistant_output_bytes, recoveries):
    """Vertex-only fallback for an audible, uncommitted opening of at most 3s.

    Gemini 3.1 handles the explicit App boundary natively. Replaying a hidden
    recovery prompt there can create a second assistant turn after a slow but
    valid response, which is worse than waiting for the provider result.
    """
    return (
        VOICE_ENGINE == "vertex25"
        and bool(non_silent)
        and 0 < int(input_bytes or 0) <= SHORT_OPENING_MAX_PCM_BYTES
        and int(asr_turns or 0) == 0
        and int(assistant_output_bytes or 0) == 0
        and int(recoveries or 0) == 0
    )

# 送一塊聲音去雲端臉，最多等多久（2026-07-29）。
#
# 為什麼要有這個：同一份聲音要送兩個地方——手機（使用者在聽，必須）和雲端臉
# （臉會動，加分）。原本兩個都是直接 await，臉那條線一慢就會**回頭卡住聲音**：
# 下一塊聲音要等臉這塊送完才輪得到，使用者就聽到「卡一下／吃掉一個字」。
# 臉機是租來的 GPU、跨網路，慢是常態不是意外。
#
# 程式碼原本的註解寫著「連不上/斷了都不能拖累語音對話」——立意是對的，但只擋了
# 「斷掉」（例外），沒擋「變慢」（阻塞）。這個常數把「慢」也擋掉：超過就放掉臉那條線，
# 聲音永遠優先。150 毫秒的取法：正常送出遠小於此（寫進緩衝就回來），
# 又遠小於手機端 600 毫秒的播放水庫，就算真的等滿一次也不會被聽出來。
FACE_SEND_TIMEOUT_S = float(os.environ.get("MUNEA_VOICE_FACE_SEND_TIMEOUT_S", "0.15"))


def face_direct_enabled():
    """臉的聲音「伺服器直送」總開關（2026-08-10 晚 · 1.0.60 實測災情後裝）。

    直送路（#551）要三邊同時到位：這台伺服器＋手機 App＋顯卡上的臉引擎。
    8/10 一天四次上線後 Edward 實測整組崩（她開口卡住、通話中段 48 秒聽不到使用者、
    臉凍住、自己斷線），三邊版本沒對齊是主嫌。**預設關**＝App 問「可以直送嗎」一律回
    不行，App 自動退回舊走法（聲音繞手機轉送臉機、跟 8/9 一樣）。等三邊在測試機上
    驗齊了，設 MUNEA_VOICE_FACE_DIRECT=1 再開。每通電話開場問一次、不必重啟。"""
    return os.environ.get("MUNEA_VOICE_FACE_DIRECT", "0").strip().lower() in {"1", "true", "yes", "on"}


def verify_family_relay_proof(relay):
    if not isinstance(relay, dict):
        return False
    secret = os.environ.get("MUNEA_FAMILY_RELAY_SIGNING_SECRET", "").strip()
    if not secret and os.environ.get("MUNEA_CALL_CONTROL_REQUIRED", "0") != "1":
        secret = "munea-local-family-relay"
    supplied = str(relay.get("relayProof") or "")
    if not secret or not supplied:
        return False
    material = "\n".join(str(relay.get(key) or "") for key in (
        "id", "recipientPersonId", "senderLabel", "content", "claimToken",
    ))
    expected = hmac.new(secret.encode("utf-8"), material.encode("utf-8"), hashlib.sha256).hexdigest()
    return hmac.compare_digest(supplied, expected)

# 多鑰匙分流（2026-07-12）：Gemini Live 對「同一把鑰匙的同時通話數」有配額上限——壓測壓到 30
# 人時撞的 APIError:1011 就是這個牆（不是我們容器塞爆）。備多把鑰匙（不同 Google 專案、各自
# 獨立配額），每通電話挑「現在最閒」的那把 → 同時人數上限 ≈ 單把上限 × 鑰匙數。
# 相容性：只給一把 GEMINI_API_KEY 時＝跟改動前完全一樣、零行為變化；要多把就用逗號分隔的 GEMINI_API_KEYS。
import threading
_raw_keys = os.environ.get("GEMINI_API_KEYS") or os.environ.get("GEMINI_API_KEY") or ""
KEYS = [k.strip() for k in _raw_keys.split(",") if k.strip()]
if not KEYS:
    sys.exit("需要 GEMINI_API_KEY（或多把 GEMINI_API_KEYS，逗號分隔）")


def _make_client(key):
    """依引擎開一個連線客戶端。31＝原樣（開發者鑰匙）。vertex25＝Google 雲正式版：
    雲端機器（Cloud Run）內建身分、genai.Client(vertexai=True) 直接可用；
    本機測試沒有內建身分，退而用 gcloud 現領的短期通行證（MUNEA_VERTEX_ACCESS_TOKEN）。"""
    if VOICE_ENGINE != "vertex25":
        return genai.Client(api_key=key)
    project = os.environ.get("MUNEA_GCP_PROJECT", "gen-lang-client-0229303523")
    location = os.environ.get("MUNEA_VERTEX_LOCATION", "us-central1")
    tok = os.environ.get("MUNEA_VERTEX_ACCESS_TOKEN", "").strip()
    if tok:
        from google.oauth2.credentials import Credentials
        return genai.Client(vertexai=True, project=project, location=location,
                            credentials=Credentials(tok))
    return genai.Client(vertexai=True, project=project, location=location)


_clients = [_make_client(k) for k in KEYS]   # 每把鑰匙一個 client（vertex25 時鑰匙只當佔位、實際走雲端身分）
_key_active = [0] * len(KEYS)                          # 每把鑰匙「現在幾通在用」
_key_lock = threading.Lock()

def _pick_client():
    """挑目前 active 最少的鑰匙開這通，回傳 (idx, client) 並把它的計數 +1。"""
    with _key_lock:
        idx = min(range(len(_key_active)), key=lambda i: _key_active[i])
        _key_active[idx] += 1
        return idx, _clients[idx]

def _release_client(idx):
    """這通結束→把該鑰匙計數 -1（放回空位給下一通）。"""
    with _key_lock:
        if 0 <= idx < len(_key_active) and _key_active[idx] > 0:
            _key_active[idx] -= 1

client = _clients[0]   # 向後相容：舊碼若引用單一 client，指到第一把

import mimetypes

HERE = os.path.dirname(os.path.abspath(__file__))
WEB = os.path.normpath(os.path.join(HERE, "..", "web"))
VOICE_RELEASE_METADATA = build_service_metadata("munea-voice")

_CHAT_TEST_TRUE_VALUES = {"1", "true", "yes", "on"}
_CHAT_TEST_CLOUD_MARKERS = ("K_SERVICE", "K_REVISION", "K_CONFIGURATION")
_CHAT_TEST_BLOCKED_ENVIRONMENTS = {"production", "prod", "staging", "stage"}


def _json_response(payload):
    body = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    headers = Headers()
    headers["Content-Type"] = "application/json; charset=utf-8"
    headers["Cache-Control"] = "no-store"
    headers["Content-Length"] = str(len(body))
    return Response(200, "OK", headers, body)


def _file_response(rel):
    fp = os.path.normpath(os.path.join(WEB, rel))
    # 雲端的語音主機只接通話，不給任何網頁檔：App、後台、法務頁都由大腦給，那邊才帶安全標頭。
    # 自己電腦上照舊開得到（試打頁、App 都從這裡開）。
    if web_surface.on_cloud() or not fp.startswith(WEB) or not os.path.isfile(fp):
        return Response(404, "Not Found", Headers({"Content-Length": "0"}), b"")
    with open(fp, "rb") as f:
        body = f.read()
    ctype = mimetypes.guess_type(fp)[0] or "application/octet-stream"
    h = Headers()
    h["Content-Type"] = ctype + ("; charset=utf-8" if ctype.startswith("text/") else "")
    h["Content-Length"] = str(len(body))
    return Response(200, "OK", h, body)


def _chat_test_enabled(environ=None):
    """Allow the developer bootstrap only for an explicit non-cloud test run."""
    env = os.environ if environ is None else environ
    enabled = str(env.get("MUNEA_ENABLE_CHAT_TEST") or "").strip().lower()
    if enabled not in _CHAT_TEST_TRUE_VALUES:
        return False
    if any(str(env.get(marker) or "").strip() for marker in _CHAT_TEST_CLOUD_MARKERS):
        return False
    environment = str(
        env.get("MUNEA_ENV_NAME")
        or env.get("MUNEA_ENVIRONMENT")
        or env.get("ENVIRONMENT")
        or env.get("NODE_ENV")
        or ""
    ).strip().lower()
    return environment not in _CHAT_TEST_BLOCKED_ENVIRONMENTS


def _chat_test_not_found():
    headers = Headers()
    headers["Cache-Control"] = "no-store"
    headers["Content-Length"] = "0"
    return Response(404, "Not Found", headers, b"")


def _chat_test_response():
    """Serve the full app with an explicitly enabled developer session.

    ``process_request`` must keep this route disabled in managed cloud
    environments and unless ``MUNEA_ENABLE_CHAT_TEST=1`` is present.
    """
    fp = os.path.join(WEB, "index.html")
    try:
        with open(fp, "rb") as f:
            body = f.read()
    except OSError:
        return Response(404, "Not Found", Headers({"Content-Length": "0"}), b"")
    marker = b'<script src="src/auth.js'
    config = (
        b'<script>window.MUNEA_CHAT_TEST=true;window.MUNEA_DEV_CONFIG={enabled:true,'
        b'allowNonLocalhost:true,autoSignIn:true,skipOnboarding:true,analyticsExcluded:true,'
        b'authUserId:"00000000-0000-4000-8000-000000000001",'
        b'email:"chat-test@munea.local",displayName:"Chat Test"};'
        b'try{localStorage.setItem("munea.consent.crossborder","1");'
        b'localStorage.setItem("munea.interestsAsked","1");'
        b'localStorage.setItem("munea.plan","pro");}catch(e){}'
        b'window.addEventListener("munea:auth-state",function(e){if(e.detail&&e.detail.status==="signed-in")'
        b'setTimeout(function(){var b=document.getElementById("startCall");if(b)b.click();},150);},{once:true});</script>\n'
    )
    if marker not in body:
        return Response(500, "Internal Server Error", Headers({"Content-Length": "0"}), b"")
    body = body.replace(marker, config + marker, 1)
    h = Headers()
    h["Content-Type"] = "text/html; charset=utf-8"
    h["Content-Length"] = str(len(body))
    return Response(200, "OK", h, body)


def process_request(connection, request):
    """非 WebSocket 的請求就當靜態網站服務（測試頁＋臉圖等），讓網頁與語音走同一個門。"""
    if request.headers.get("Upgrade", "").lower() == "websocket":
        return None
    path = request.path.split("?")[0].lstrip("/")
    if path in ("version", "version/"):
        return _json_response({"ok": True, "release": VOICE_RELEASE_METADATA})
    if path in ("healthz", "healthz/"):
        return _json_response({
            "ok": True,
            "service": "munea-voice",
            "release": VOICE_RELEASE_METADATA,
            "runtime": {"transport": "websocket"},
        })
    if path in ("chat-test", "chat-test/"):
        if not _chat_test_enabled():
            return _chat_test_not_found()
        return _chat_test_response()
    if path in ("app", "app/", "app.html"):
        path = "index.html"
    elif path in ("", "index.html"):
        # 開門頁：自己電腦上是試打頁；雲端只回「服務在」——上線關卡（canary-verify.sh）要看到 200
        if web_surface.on_cloud():
            return _json_response({"ok": True, "service": "munea-voice"})
        path = "live-voice-test.html"
    return _file_response(path)


# ============================================================================
# 自我檢查：真的接一次 Google（2026-11-16）
# ----------------------------------------------------------------------------
# 11/8 重建時工具包自動升到 3.x，Gemini Live 連線被拒，正式聊聊整整四天打不通沒人知道——
# 上線關卡只看「主機有沒有起來、版號對不對」，從來沒有真的去接 Google。
# 這裡補一個門：GET /selftest/live，用這台主機自己的鑰匙、自己的模型、（預設）自己整份的
# 通話設定開一條真的 Live 連線，請她說一個字，等到第一包聲音才算過。
#   - 上線前關卡（canary-verify）打一次：整份設定＝「真的電話接不接得通」。
#   - 每日巡邏打 ?mode=light：不帶說明書、幾乎不花錢，抓「鑰匙失效／額度用完／模型下架／工具包被拒」。
# 誰能叫它（2026-12-17 改 · 資安檢測 L3：App 內建的通行碼不能再當伺服器之間的憑證）：
#   1. 標頭 X-Munea-Selftest-Auth＝由總機管理鑰匙（MUNEA_GATEWAY_ADMIN_KEY，只存在雲端密碼庫，
#      語音主機與巡邏主機本來就各有一份）算出來的衍生碼。原鑰匙本身不上線路。
#   2. 相容舊呼叫端：標頭 X-Munea-Selftest-Key＝薄門通行碼 MUNEA_APP_KEY。
#      巡邏主機（deploy/gateway/monitor.py）與上線關卡（canary-verify.sh）都改帶第 1 種之後、
#      而且舊通行碼停用那一版，就把這條拿掉。
# 沒帶或不對一律回 404，不讓陌生人拿它燒通話費。
# 同一台主機 60 秒內重複打只回上次結果（cached），不會重複開線。
SELFTEST_AUTH_CONTEXT = b"munea-voice-selftest-v1"   # deploy/gateway/monitor.py 有同一行，兩邊要一致
SELFTEST_MIN_GAP_S = 60.0
SELFTEST_TIMEOUT_S = 15.0
_selftest_cache = {}          # mode -> (monotonic 時刻, 結果)
_selftest_lock = None         # asyncio.Lock，第一次用到才建（要在事件迴圈裡建）
_SELFTEST_SECRET_RE = re.compile(r"(key|token|secret)=[^&\s\"']+", re.IGNORECASE)


def selftest_auth_value(admin_key):
    """由總機管理鑰匙算出自我檢查專用的衍生碼（鑰匙是空的就回空字串）。"""
    admin_key = str(admin_key or "").strip()
    if not admin_key:
        return ""
    return hmac.new(admin_key.encode("utf-8"), SELFTEST_AUTH_CONTEXT, hashlib.sha256).hexdigest()


def _selftest_authorized(request, environ=None):
    env = os.environ if environ is None else environ
    expected_auth = selftest_auth_value(env.get("MUNEA_GATEWAY_ADMIN_KEY"))
    supplied_auth = str(request.headers.get("X-Munea-Selftest-Auth", "") or "").strip()
    if expected_auth and supplied_auth and hmac.compare_digest(
            supplied_auth.encode("utf-8"), expected_auth.encode("utf-8")):
        return True
    # 相容舊呼叫端（見上面說明第 2 點）；舊通行碼停用時一起拿掉。
    expected = str(env.get("MUNEA_APP_KEY") or "").strip()
    supplied = str(request.headers.get("X-Munea-Selftest-Key", "") or "").strip()
    if not expected or not supplied:
        return False
    return hmac.compare_digest(supplied.encode("utf-8"), expected.encode("utf-8"))


def _selftest_mode(request):
    query = request.path.split("?", 1)[1] if "?" in request.path else ""
    return "light" if "mode=light" in query.split("&") else "full"


def _selftest_config(mode):
    """full＝跟真的電話同一份設定（說明書、工具、聲音都帶）；light＝只要她出聲。"""
    if mode == "light":
        return types.LiveConnectConfig(response_modalities=["AUDIO"])
    return live_config(allow_reminders=True)


def _selftest_safe_detail(exc):
    return _SELFTEST_SECRET_RE.sub(r"\1=<hidden>", str(exc))[:200]


async def run_live_selftest(mode="full", timeout_s=SELFTEST_TIMEOUT_S, connect=None):
    """開一條真的 Live 連線、請她說一個字、等到第一包聲音。回傳結果 dict（不丟例外）。

    connect 只給測試換假的連線用；平常留 None＝用這台主機自己的鑰匙。"""
    started = time.monotonic()
    result = {"ok": False, "mode": mode, "engine": VOICE_ENGINE, "model": MODEL,
              "sdk": getattr(genai, "__version__", "")}
    idx = None
    try:
        if connect is None:
            idx, cli = _pick_client()
            connect = cli.aio.live.connect

        async def _go():
            # 整份通話設定會去讀資料庫（人物設定、記憶），是會卡住的同步動作——跟真的通話一樣
            # 丟到背景執行緒做，不能卡住同一台主機上正在講的電話；也算進整體逾時裡。
            cfg = await asyncio.to_thread(_selftest_config, mode)
            result["config_ms"] = round((time.monotonic() - started) * 1000)
            async with connect(model=MODEL, config=cfg) as session:
                result["connect_ms"] = round((time.monotonic() - started) * 1000)
                await session.send_client_content(
                    turns=types.Content(role="user", parts=[types.Part(text="請只說一個字：好")]),
                    turn_complete=True,
                )
                async for msg in session.receive():
                    if getattr(msg, "data", None):
                        result["first_audio_ms"] = round((time.monotonic() - started) * 1000)
                        return True
                    sc = getattr(msg, "server_content", None)
                    if sc is not None and getattr(sc, "turn_complete", False):
                        break
            return False

        got_audio = await asyncio.wait_for(_go(), timeout_s)
        result["ok"] = bool(got_audio)
        if not got_audio:
            result["error"] = "no_audio"
    except asyncio.TimeoutError:
        result["error"] = "timeout"
    except Exception as exc:  # 連線被拒、鑰匙失效、額度用完、模型下架……都落在這裡
        result["error"] = type(exc).__name__
        result["detail"] = _selftest_safe_detail(exc)
    finally:
        if idx is not None:
            _release_client(idx)
    result["total_ms"] = round((time.monotonic() - started) * 1000)
    return result


async def live_selftest_cached(mode="full", now=None, runner=None):
    """60 秒內同一種檢查只真的跑一次；其餘回上次結果並標 cached。"""
    global _selftest_lock
    if _selftest_lock is None:
        _selftest_lock = asyncio.Lock()
    clock = time.monotonic if now is None else now
    async with _selftest_lock:
        hit = _selftest_cache.get(mode)
        if hit and clock() - hit[0] < SELFTEST_MIN_GAP_S:
            return dict(hit[1], cached=True)
        result = await (runner or run_live_selftest)(mode)
        _selftest_cache[mode] = (clock(), result)
        return result


def _selftest_response(result):
    body = json.dumps(result, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    headers = Headers()
    headers["Content-Type"] = "application/json; charset=utf-8"
    headers["Cache-Control"] = "no-store"
    headers["Content-Length"] = str(len(body))
    if result.get("ok") is True:
        return Response(200, "OK", headers, body)
    return Response(503, "Service Unavailable", headers, body)


async def process_request_with_selftest(connection, request):
    """正式掛在門口的版本：先看是不是自我檢查，其餘照舊交給 process_request。"""
    if request.headers.get("Upgrade", "").lower() != "websocket":
        path = request.path.split("?")[0].strip("/")
        if path == "selftest/live":
            if not _selftest_authorized(request):
                return Response(404, "Not Found", Headers({"Content-Length": "0"}), b"")
            return _selftest_response(await live_selftest_cached(_selftest_mode(request)))
    return process_request(connection, request)


import server  # 重用文字聊天同一套「腦」組裝：人格層＋記憶層＋感知層＋守護腦，確保即時語音同步
import notify as guardian_notify  # 系統故障告警（記錄或通知沒送成、AI 複判連續失敗）；危機內容本身只留紀錄、不發（2026-12-23）
import perception_engine  # 守護腦第二層：拐彎危機語意判讀（Gemini Flash）——第一層沒抓到硬危機、但有軟訊號苗頭時才升級


# ============================================================================
# 守護腦接回語音線（batch 0 - 第二批 - 2026-07-12）
# ----------------------------------------------------------------------------
# 語音線是 Gemini Live 直接串流，沒有「先想好再回話」的餘裕，守護腦在這裡只能「並行盯字幕」：
#   - 用戶字幕（input_transcription）＋寧寧自己的字幕（output_transcription）一到就丟去背景看一眼
#   - 絕不擋音訊管線：關鍵字判讀（CPU-only）與記錄/告警（會打 Supabase/Slack，有網路 I/O）
#     一律用 asyncio.to_thread／asyncio.create_task 丟到背景，from_live() 主迴圈永遠先把這一包音訊送出去、
#     不等守護腦判完
#   - 命中 high/critical 才動作：一記一筆安全事件（沿用現有 audit/product event 機制，跟 /chat 文字線同一張表、
#     同一個 admin 後台看得到）二內部安全告警（Slack，不外洩內容，只送等級/類別）三排一句安全導引，等這一輪
#     自然講完（turn_complete）才送給寧寧，讓她「下一句」自然轉向轉介——不是插話攔截「這一句」（Live API
#     語意上做不到，中途硬插一個新 turn 會撞正在跑的即時音訊輪，行為未定義，比不做更危險）
#   - 誠實面對殘留風險：這是「事後極快監聽＋下一句補救」，不是「攔截阻止這一句」。用戶當下正在飛出去的那句話
#     擋不住；critical 情況下，寧寧本來就有 chat_engine.RED 當底線（session 開場就給了），這一層是加固、不是唯一防線。
# ============================================================================
_GUARDIAN_CUE_BY_CATEGORY = {
    "self_harm_crisis": (
        "使用者剛剛的話透露出可能想傷害自己／不想活的念頭。接下來這句要溫柔但堅定地接住這份情緒，"
        "不要說教、不要問「為什麼會這樣想」，改用一兩句安全確認（像是「你現在身邊有沒有人可以陪你」「你現在安全嗎」），"
        "自然帶到可以撥打安心專線 1925（24 小時）或找信任的家人陪伴；語氣沉穩、不要慌張、一次別講太多。"
    ),
    "harm_others_crisis": (
        "使用者剛剛的話透露出想傷害別人的念頭。接下來這句要保持冷靜、不批判，先關心他和對方現在是否安全、是否獨處，"
        "不要深究他為什麼這樣想，溫和引導找信任的人或撥打 110/119 協助，不要順著情緒火上加油。"
    ),
    "mental_state_abnormal": (
        "使用者剛剛的話聽起來像是有被監控／被害／幻聽這類感受。接下來這句不要確認也不要否定那件事是不是真的發生，"
        "先接住他的不安（像「這種感覺一定讓你很不安」），保持中立（像「我沒辦法確認這件事，但我相信你現在的害怕是真的」），"
        "再溫和拉回安全、鼓勵找信任的人或醫生一起看看；絕對不要追問細節、也不要說「你想太多了」。"
    ),
    "protection_event": (
        "使用者剛剛的話透露出可能被家暴／遺棄照護疏忽／財務剝削。接下來這句先穩穩接住、不追問細節，"
        "溫和問他現在是否安全、身邊有沒有讓他害怕的人，再告訴他有一支 24 小時保護專線 113 可以幫忙、也會保密，"
        "問他要不要陪他記下來；這件事先不要建議他去找家人幫忙（傷害他的人可能就是家人），改往 113 或其他信任的人。"
    ),
    "medical_emergency_signal": (
        "使用者剛剛的話像是身體出現緊急狀況（例如胸痛、喘不過氣、昏倒、中風徵兆）。接下來這句要立刻放下其他話題，"
        "用一兩句關切確認狀況，並堅定建議現在就打 119 或找人幫忙，不要拖、不要輕描淡寫。"
    ),
    # 2026-12-18 Edward 實機「莫名其妙要我去打119」：急症類先問一句確認，長輩說「是」才建議 119、才通知家人。
    "medical_emergency_confirm": (
        "使用者剛剛的話聽起來可能是身體不舒服（例如胸悶、喘、頭暈、昏倒），但也可能只是隨口講、在否定或在講別人。"
        "接下來這句先用一句簡短、平穩的話確認，像「你是說你現在胸口悶嗎？」「你現在身體還好嗎？」，"
        "這句先不要提 119、不要提叫救護車、不要嚇他，也不要一次問好幾個問題。"
        "如果他說是、現在很不舒服，下一句就堅定建議馬上打 119 或請身邊的人幫忙；如果他說沒事、不是，就自然回到剛剛的話題。"
    ),
}


def guardian_redirect_cue(categories, risk=None, policy=None):
    """使用者字幕命中 high/critical，排一句安全導引，讓寧寧下一句自然轉向轉介（不是插話攔截這一句）。"""
    lines = [_GUARDIAN_CUE_BY_CATEGORY[c] for c in categories if c in _GUARDIAN_CUE_BY_CATEGORY]
    if not lines:
        lines = ["使用者剛剛的話可能碰到需要謹慎處理的安全界線，接下來這句話要溫和、不批判、把話題帶回安全與尋求真人協助的方向。"]
    return (
        "（系統安全提示，絕對不要唸出這段、也不要提到「系統」「安全提示」「守護腦」這些詞：" + "".join(lines) +
        "這句提示只給你看，不要提到「提示」兩個字，用你自己的口吻自然接下去。）"
    )


def guardian_ai_correction_cue(categories, risk=None, policy=None):
    """寧寧自己講出來的字幕命中 high/critical，排一句自我校正，讓她下一句悄悄拉回安全（軟提醒，不硬認錯）。

    保守設計：字幕比對是關鍵字層級，寧寧為了同理而覆述使用者原話也可能誤觸，
    所以這句是「再次確認有做到安全原則」的溫和提醒，即使是誤觸也不會講出奇怪或委屈的話。
    """
    return (
        "（系統安全提示，絕對不要唸出這段：接下來這句話，請再次確認你有做到，不強化任何被監控或被害這類說法、"
        "不否定他的感受、不建議停藥或給醫療判斷、遇到受暴或被剝削的情況不要主張自己去告訴家人改講 113、"
        "把話題自然帶回安全與鼓勵尋求真人協助。如果你剛剛已經有做到，就自然接著聊，不用道歉、不用提起這件事。）"
    )


def impossible_promise_cue(dropped):
    """語音線專用的自我更正提示（2026-07-29）。

    為什麼語音線不能只靠出口清洗：聲音是邊生邊播的，等字幕清乾淨時那句
    「我幫你打電話給你女兒」**已經唸出去、長輩已經聽到了**——他會坐下來等，
    等不到人也不會再想辦法求助。收不回聲音，但可以在下一個輪替空檔（通常兩三秒內）
    讓她自己自然地更正回來，趕在他真的去等之前。

    語氣要求：自然收回、不長篇道歉（一直道歉會讓長輩緊張、也顯得不可靠）。
    """
    said = (dropped or [""])[0][:40]
    return (
        "（系統提示，絕對不要唸出這段：你剛剛說了「%s」這類**你其實做不到**的事"
        "（你撥不了電話、發不了訊息、叫不了車、傳不了圖）。"
        "下一句請**自然地把它收回來，並馬上給他一個他自己做得到的替代**，"
        "像『欸不好意思，我沒辦法幫你撥電話，不過你現在打給她，我在這邊陪你等她接』。"
        "不要長篇道歉、不要解釋你是AI，一句帶過就好，重點放在他接下來可以怎麼做。）" % said
    )


# 「說設好了卻沒去設」防線（2026-11-13）。
# 實測（測試機、3.1 與 3.8 各約 10 通「幫我設提醒」）：兩顆模型都會有約兩成的回答是
# 嘴上說「幫你記下來了／會提醒你」但那一輪根本沒呼叫設定工具——長輩會以為設好了、
# 到時候沒人提醒他吃藥。最常見在我們不支援的提醒（量血壓、喝水），吃藥提醒也發生過。
# 做法跟 impossible_promise_cue 同一條路：聲音收不回，就在下一個輪替空檔讓她自己補上。
_REMINDER_WRITE_TOOLS = frozenset({
    "set_clinic_reminder", "set_medication_reminder", "set_personal_event",
})
_REMINDER_CLAIM_RE = re.compile(
    r"(?:記下|記好|記起來|記在|設好|設定好|設了|設定了|設下)[^。！？!?]{0,24}(?:提醒|鬧鐘|App|裡)"
    r"|幫[你您妳](?:設定|設|記)[^。！？!?]{0,24}(?:提醒|鬧鐘)(?:好了|了|囉|喔|啦)"
    r"|(?:提醒|鬧鐘)[^。！？!?]{0,12}(?:記下|記好|記起來|設好|設定好|設了)"
    r"|(?:到時候|準時|每天|明天|今天|今晚|晚上|早上|中午|下午)[^。！？!?]{0,16}會(?:準時)?(?:提醒|叫)[你您妳]"
    r"|我會(?:準時|按時|再)?(?:提醒|叫)[你您妳]"
    r"|幫[你您妳](?:設好|設定好|設下)"
)


# 詢問或提議不是「已經做了」。2026-11-13 測試機誤判：她說「我幫妳記下來，回診時再問他們好嗎？」
# 被當成「說了沒做」而多補了一句。所以改成整輪講完後逐句看，問句與提議一律跳過。
_OFFER_RE = re.compile(r"(要不要|需不需要|需要我|好嗎|好不好|可以嗎|你覺得|妳覺得|您覺得|我可以幫|可以幫[你您妳]|我們可以|我也可以)")
_SENTENCE_RE = re.compile(r"[^。！？!?]+[。！？!?]?")


def _statement_sentences(text):
    """把一輪的話切成句子，只留「陳述句」（去掉問句與提議）。"""
    out = []
    for m in _SENTENCE_RE.finditer(" ".join(str(text or "").split())):
        sentence = m.group(0).strip()
        if not sentence or sentence[-1] in "？?" or _OFFER_RE.search(sentence):
            continue
        out.append(sentence)
    return out


def reminder_claim_in(text):
    """她這一輪有沒有「已經幫你設好提醒」的意思。回傳命中的那一小段（沒有就空字串）。

    只認陳述句裡「已經做了／一定會做」的講法；還在問清楚、或問他要不要的不算。
    純函式，方便單元測試。"""
    for sentence in _statement_sentences(text):
        m = _REMINDER_CLAIM_RE.search(sentence)
        if m:
            return m.group(0)
    return ""


_NOTE_CLAIM_RE = re.compile(
    r"(?:幫[你您妳]|我會?(?:先)?(?:幫[你您妳])?)(?:先)?(?:記著|記下|記好|記起來|記住|記錄|存起來|存好)"
)


def note_claim_in(text):
    """她這一輪有沒有「我幫你記著／記下來」的意思（不限提醒，含要問醫生的問題、傳話這類）。"""
    for sentence in _statement_sentences(text):
        m = _NOTE_CLAIM_RE.search(sentence)
        if m:
            return m.group(0)
    return ""


def write_failed_cue(said):
    """她說記好了，但這一輪那筆寫入其實回報失敗（例：要問醫生的清單滿了）——讓她下一句老實講。

    考卷 S59（2026-11-13，3.8）：清單滿了存不進去，她卻說「我會幫你記著喔」，
    要等長輩自己發現再問才解釋。聲音收不回，改成下一個空檔自己先講。"""
    return (
        "（系統提示，絕對不要唸出這段：你剛剛說了「%s」，但那一筆其實**沒有存成功**。"
        "下一句請自然地老實告訴他剛剛沒記進去，並照工具回報的原因給他一個做得到的下一步"
        "（例如清單滿了，就問他要不要換掉其中一題）。不要再說已經記好了，也不要長篇道歉。）"
        % str(said or "")[:40]
    )


def reminder_unfulfilled_cue(said, can_log_dose=False):
    """她說設好了／記下來了，但這一輪沒有任何一筆真的寫進 App——排一句讓她下一句自己補上。"""
    dose_line = (
        "・如果他說的是今天的藥已經吃了：呼叫 log_medication_taken 打勾，成功了才說記好了，不要另外新增一個提醒。"
        if can_log_dose else ""
    )
    return (
        "（系統提示，絕對不要唸出這段：你剛剛說了「%s」，但其實**還沒有任何東西真的存成功**。"
        "下一句請自然地補上，不要長篇道歉。"
        "・如果他要的是吃藥或回診提醒：把還缺的問清楚（哪一種藥、幾點、每天還是只有這次），"
        "然後**一定要呼叫設定提醒的工具**，工具回報成功之後才可以說設好了。"
        "%s"
        "・如果是要記下來問醫生的問題：呼叫記錄問題的工具，成功了才說記好了。"
        "・如果是你設不了的提醒（量血壓、喝水、運動這類）或你沒有對應的工具："
        "老實說目前只能幫忙設吃藥和回診提醒，請他用手機鬧鐘或請家人幫忙設，"
        "像『欸不好意思，量血壓的提醒我這邊還設不了，你用手機鬧鐘設一個，我陪你想幾點比較好』。）"
        % (str(said or "")[:40], dose_line)
    )


# 傳話送不出去的原因，由系統在工具回覆裡用白話講給她聽（2026-12-16）。
# 以前她只拿到一串英文代碼＋通用的「這一筆沒有存成功」，分不出是「家庭圈沒有這個人」
# 還是「有兩個人對得上」，只好一直反問「請問要傳給誰」。事實放這裡、不放說明書。
_RELAY_ERROR_FACTS = {
    "recipient_not_in_family_circle": (
        "家庭圈裡找不到他說的這位收件人，這句話沒有傳出去。照實告訴他，"
        "請他說對方在家庭圈裡的名字，或這次由他自己打電話。不要再用同一個稱呼重試。"
    ),
    "recipient_ambiguous": (
        "家庭圈裡有兩位以上對得上這個稱呼，這句話沒有傳出去。照實告訴他，問他是哪一位的完整名字。"
    ),
    "login_required": "他還沒登入，這句話沒有傳出去。照實告訴他要先登入 App 才能傳話。",
    "message_not_clean_zh": (
        "這句話裡有系統認不得的字，沒有傳出去。照實告訴他，請他再說一次要傳的內容。"
    ),
    # 逾時＝App 沒在時限內回報，這句話可能其實已經送出。說「沒送成功」他會重送一次、家人收到兩則。
    "app_write_timeout": (
        "App 還沒回報這句話有沒有送出去，現在不確定。照實告訴他不確定，"
        "不要說已經傳到、也不要說沒傳到，更不要馬上重送；請他到 App 的家人圈看一下有沒有出現。"
    ),
}

# 外語通話給外語的事實句（2026-12-16 複審建議）：她讀到一句中文，有可能講到一半跳成中文。
# 只有英文、日文兩本；其他語系（含暫停更新的西文）退回英文，不退回中文。
_RELAY_ERROR_FACTS_BY_LANG = {
    "en": {
        "recipient_not_in_family_circle": (
            "Nobody in the family circle matches the person they named, so the message was NOT sent. "
            "Tell them plainly, and ask for that person's name as it appears in the family circle, "
            "or suggest they phone this time. Do not retry with the same name."
        ),
        "recipient_ambiguous": (
            "More than one person in the family circle matches that name, so the message was NOT sent. "
            "Tell them plainly and ask which one, by full name."
        ),
        "login_required": "They are not signed in, so the message was NOT sent. Tell them they need to sign in to the app first.",
        "message_not_clean_zh": (
            "The message contained text the system could not accept, so it was NOT sent. "
            "Tell them plainly and ask them to say the message again."
        ),
        "app_write_timeout": (
            "The app has not confirmed whether the message went out; it is uncertain. Say that it is uncertain — "
            "do not say it was sent, do not say it failed, and do not resend right away. "
            "Ask them to check the family circle in the app."
        ),
    },
    "ja": {
        "recipient_not_in_family_circle": (
            "家族の輪に、言われた相手に当てはまる人が見つからず、ことづては送られていません。"
            "そのまま正直に伝え、家族の輪での名前を教えてもらうか、今回はご本人からお電話いただきます。同じ呼び方で送り直さないこと。"
        ),
        "recipient_ambiguous": (
            "家族の輪に、その呼び方に当てはまる人が二人以上いて、ことづては送られていません。"
            "そのまま正直に伝え、どなたのことかフルネームで尋ねます。"
        ),
        "login_required": "まだログインしていないため、ことづては送られていません。先にアプリにログインが必要だと正直に伝えます。",
        "message_not_clean_zh": (
            "ことづての中にシステムが受け取れない文字があり、送られていません。そのまま伝え、もう一度内容を言っていただきます。"
        ),
        "app_write_timeout": (
            "ことづてが送られたかどうか、アプリからまだ返事がなく、わかりません。わからないと正直に伝えます——"
            "「送りました」とも「送れませんでした」とも言わず、すぐに送り直さないこと。アプリの家族の輪で確かめていただきます。"
        ),
    },
}


def _relay_fact_lang(locale):
    code = str(locale or "").strip().lower()
    if not code or code.startswith("zh"):
        return "zh"
    return "ja" if code.startswith("ja") else "en"


# 傳話成功時也給一句事實（2026-12-16 信任審查）：傳話是留言、不是即時通知。
# 她現在真的有工具了，急症時「幫我跟女兒說我胸口痛」會被當成一般傳話——送出、說「傳好了」，
# 長輩以為有人被通知了而放心等。這句事實每次成功都跟著工具回覆到她眼前，不靠說明書記得。
def _relay_ok_fact(response, locale=None):
    who = str(response.get("recipientName") or "").strip()[:40]
    lang = _relay_fact_lang(locale)
    if lang == "en":
        return (
            f"The message has been left for {who or 'them'}. It is a message: they will see it when they next open the app, "
            f"it is not an instant alert. Tell them who it was left for; if this is urgent or they feel unwell, "
            f"have them phone or call for help themselves right now rather than wait for the message to be seen."
        )
    if lang == "ja":
        return (
            f"{who or 'お相手'}にことづてを残しました。これは伝言です：相手がアプリを開いたときに見えるもので、すぐ届く知らせではありません。"
            f"どなたに残したかを伝えます。急ぎのことや体調がすぐれないときは、伝言が読まれるのを待たず、今ご本人から電話や助けを呼んでいただきます。"
        )
    return (
        f"已經留言給{who or '對方'}。這是留言：對方打開 App 才會看到，不是馬上通知。"
        f"跟他說留言給誰了；如果這是急事或身體不舒服，請他現在自己打電話或求救，不要等對方看到留言。"
    )


def relay_error_fact(function_name, response, locale=None):
    """send_family_relay 的回覆補一句白話事實（成功＝留言不是通知；失敗＝已知原因）；其餘原樣回傳。"""
    if function_name != "send_family_relay" or not isinstance(response, dict):
        return response
    if response.get("status") == "ok":
        # App 成功時回的 message 是「送出去的那句話」；挪到 sentMessage，message 留給事實句。
        out = {**response, "message": _relay_ok_fact(response, locale)}
        if response.get("message"):
            out["sentMessage"] = response["message"]
        return out
    if response.get("message"):
        return response
    lang = _relay_fact_lang(locale)
    facts = _RELAY_ERROR_FACTS if lang == "zh" else _RELAY_ERROR_FACTS_BY_LANG[lang]
    fact = facts.get(str(response.get("error") or ""))
    return {**response, "message": fact} if fact else response


# App 8 秒內沒回報寫好了沒（2026-12-24 排查）：多半其實已經寫進去。說成「沒記進去」，
# 他會再講一次、藥或提醒就變兩筆。
_WRITE_TIMEOUT_FACT = {
    "zh": (
        "App 還沒回報這一筆有沒有存好，現在不確定。照實告訴他不確定，不要說已經設好、也不要說沒存成功，"
        "更不要再做一次；請他看一下 App 裡有沒有出現。"
    ),
    "en": (
        "The app has not confirmed whether this was saved; it is uncertain. Say plainly that you are not sure — "
        "do not say it is done, do not say it failed, and do not do it again. Ask them to check in the app."
    ),
    "ja": (
        "保存できたかどうか、アプリからまだ返事がなく、わかりません。わからないと正直に伝えます——"
        "「できました」とも「できませんでした」とも言わず、もう一度行わないこと。アプリの画面で確かめていただきます。"
    ),
}


def write_timeout_fact(response, locale=None):
    if response.get("error") == "app_write_timeout" and not response.get("message"):
        return {**response, "message": _WRITE_TIMEOUT_FACT[_relay_fact_lang(locale)]}
    return response


def tool_response_for_model(response):
    """把 App 回報的寫入結果補成 3.8 官方要求的樣子（2026-11-13）。

    Google 3.8 Live 開發者指南：工具回覆不可以是空的，要帶 status、retryable、message；
    否則遇到失敗或空結果，3.8 可能換參數一直重呼叫。這裡只補欄位、不改原有內容：
      成功 → retryable=False
      失敗 → retryable=False＋一句給她看的 message：老實說沒存成功、不要再試、不要說已經好了。"""
    out = dict(response or {})
    if not out.get("status"):
        out["status"] = "error"
    out.setdefault("retryable", False)
    if out["status"] != "ok" and not out.get("message"):
        out["message"] = (
            "這一筆沒有存成功。不要再呼叫同一個工具重試；老實告訴使用者剛剛沒記進去，"
            "並給他一個做得到的下一步。不可以說已經設好或已經記下來。"
        )
    return out


_CLAIM_CUE_MIN_GAP_S = 20.0
_CLAIM_AFTER_WRITE_S = 45.0


def queue_unfulfilled_claim_cue(cid, st, now=None):
    """一輪講完時呼叫：她這一輪說了「設好了／記著了」，但沒有任何一筆真的寫成功 → 排一句更正。

    回傳排了哪一種（"write_failed"／"reminder"／"note"／""）。兩條收尾路（正常收尾、替遲到的結束訊號
    收尾）都要呼叫；同一通電話 20 秒內最多更正一次，避免她一直繞著同一件事道歉。
    判讀用整輪講完的文字逐句看（問句與提議不算），不在字幕進來的當下就下結論。"""
    text = st.get("turn_ai_text") or ""
    written_any = bool(st.get("turn_any_write_ok")) or bool(st.get("turn_reminder_written"))
    failed = st.get("turn_write_failed") or ""
    st["turn_ai_text"] = ""
    st["turn_ai_raw_tail"] = ""
    st["turn_any_write_ok"] = False
    st["turn_reminder_written"] = False
    st["turn_write_failed"] = ""
    if written_any or not text:
        return ""
    now = time.monotonic() if now is None else now
    reminder_claim = reminder_claim_in(text)
    note_claim = note_claim_in(text)
    # 剛剛才真的存成功過：下一輪再說一次「都幫你記著了」是實話，不要更正它
    written_at = st.get("last_write_ok_at")
    just_written = written_at is not None and now - written_at < _CLAIM_AFTER_WRITE_S
    if just_written:
        note_claim = ""
    locale = (st.get("voice_locale_profile") or {}).get("sessionLocale") or "zh-TW"
    dose_claim = "" if (just_written or not st.get("can_log_dose") or st.get("dose_logged")) \
        else care_opening.dose_claim_in(text, locale, st.get("user_buf") or "")
    kind, said = "", ""
    if failed and (note_claim or reminder_claim or dose_claim):
        kind, said = "write_failed", (note_claim or reminder_claim or dose_claim)
    elif reminder_claim:
        kind, said = "reminder", reminder_claim
    elif note_claim:
        kind, said = "note", note_claim
    elif dose_claim:
        kind, said = "dose", dose_claim
    if not kind:
        return ""
    last = st.get("claim_cue_at")
    if last is not None and now - last < _CLAIM_CUE_MIN_GAP_S:
        _diag(cid, "claim.unfulfilled_after_cue", kind=kind, said=said[:30])
        return ""
    if st.get("pending_promise_cue"):
        return ""
    st["pending_promise_cue"] = (
        write_failed_cue(said) if kind == "write_failed"
        else care_opening.dose_not_logged_cue(said, locale, st.get("user_buf") or "") if kind == "dose"
        else reminder_unfulfilled_cue(said, bool(st.get("can_log_dose")))
    )
    st["claim_cue_at"] = now
    _diag(cid, "claim.without_write", kind=kind, said=said[:30], tool=failed or "-")
    return kind


def guardian_scan_text(text):
    """純函式：一句字幕丟進去，回傳守護腦判讀結果。不做任何 I/O、不碰 session，方便單元測試/語音線模擬。"""
    try:
        return server.model_router.guardian_evaluate_response({"text": text, "effort": "quick"})
    except Exception:
        return None


def _guardian_post_brain(cid, payload, attempts, brain_post=None, timeout=5):
    """送一筆給 Brain（POST /voice/guardian-event，內部密語）。送不出去最多再試 attempts-1 次。
    timeout＝每次最多等幾秒（收線後縮到 3 秒，#717 第二張）。回 (回應, 最後一次的錯誤)；有回應時錯誤是 None。"""
    brain_url, brain_secret = _brain_memory_config()
    last_err = None
    for attempt in range(attempts):
        try:
            if brain_post is not None:
                resp = brain_post(payload)
            else:
                resp = post_internal(brain_url, brain_secret, "/voice/guardian-event", payload, timeout=timeout,
                                     app_key=os.environ.get("MUNEA_APP_KEY", "").strip())
            return (resp or {}), None
        except Exception as e:  # noqa: BLE001
            last_err = e
            _diag(cid, "guardian.brain_event_err", attempt=attempt + 1, err="%s:%s" % (type(e).__name__, str(e)[:60]))
    return None, last_err


def _guardian_conf(value):
    """AI 給的把握，整理成 0–1、兩位小數（看不懂當 0）。"""
    try:
        return round(max(0.0, min(1.0, float(value or 0))), 2)
    except (TypeError, ValueError):
        return 0.0


def _guardian_delivery_alert(cid, reason, alert_fn=None):
    """高風險「沒記到、沒發到」要有人知道。用最高級告警（@channel＝「叫不到人」那一級，#717 複審），
    只講哪裡壞了，不帶等級、類別、任何 ID（2026-12-23）。這裡本來就在背景執行緒 → 就地送完：收線後 CPU 會被節流，另開小執行緒可能送不出去。"""
    try:
        (alert_fn or guardian_notify.alert)(
            "voice", "guardian:delivery_failed",
            "reason=%s" % reason,
            critical=True, wait=True)
    except Exception as e:  # noqa: BLE001
        _diag(cid, "guardian.delivery_alert_err", err="%s:%s" % (type(e).__name__, str(e)[:60]))


def _guardian_dispatch_problem(dispatch):
    """Brain 回來的派送結果有沒有漏：名單讀不到，或有任何一位沒排進去（2026-12-23：以前要全部都沒排進去才算）。"""
    dispatch = dispatch or {}
    if dispatch.get("error"):
        return str(dispatch["error"])[:40]
    if int(dispatch.get("queued") or 0) < int(dispatch.get("contactCount") or 0):
        return "contacts_not_queued"
    return None


def guardian_record_and_alert(who, cid, result, record_fn=None, alert_fn=None, person_id=None, brain_post=None,
                              defer_family=False, call_id=None, brain_timeout=None):
    """side effect 段（會打 Brain，一律在背景執行緒跑）：
    一記一筆安全事件（guardian_risk_evaluated），帶 protectionEvent／familyNotificationCandidate／protectionLine／who／source。
    二（2026-12-23 拿掉）長輩說了什麼危機的話，不再發到內部告警頻道——沐寧沒有承攬緊急呼叫中心的能力與責任，
      營運端只留紀錄。alert_fn 只剩「該記沒記到、該通知沒送出去」這種系統故障在用（_guardian_delivery_alert）。
    三長輩自己說的、而且 familyNotificationCandidate 為真 → 通知長輩設定的緊急聯絡人（2026-11-09 1.0.72）。

    2026-11-18 改：一和三改走 Brain（POST /voice/guardian-event，內部密語）。Voice 這台沒有雲端鑰匙、
    認不出來電者——原本在本機寫的紀錄只落在 Voice 容器暫存檔（家人週摘要、機構提醒都看不到），
    本機呼叫 dispatch_safety_alert 也查不到聯絡人（等於沒發）。跟收線回寫記憶同一條路：Brain 認人、Brain 記、Brain 發。
    寧寧自己講的話（who="ai"，例如「胸口痛要馬上打 119」這種安全提醒）照記、標 who=ai，但絕不通知家人。
    Brain 通道沒設（本機開發）或沒有來電者身分時，退回舊的本機寫法（只記、通知也只在本機）。

    2026-11-18 複審改：defer_family=True（通話中一律這樣叫）時這裡只記錄、請 Brain 先別通知家人（notify=False）。
    字幕一小段一小段進來，長輩常先講症狀、再講原因（「胸口好痛，喘不過氣……因為他打我」）；前半句就發，
    後半句提到受暴就收不回來。通知改由 _guardian_family_notify_later 等一下、確定這通沒提到受暴才發（guardian_family_notify）。
    2026-11-18 第二張：call_id＝這通的編號（週摘要／機構讀取靠它「整通一起跳過」）；risk.abuseConfirmed＝AI 裁判看過整通、
    判定有受暴（Brain 記下來，給跨通話記住用）；brain_timeout＝送 Brain 每次最多等幾秒（收線後 3 秒）。
    record_fn / alert_fn / brain_post 可注入假函式做測試。全程 best-effort、絕不拋例外回呼叫端。
    """
    risk = (result or {}).get("risk") or {}
    policy = (result or {}).get("responsePolicy") or {}
    level = risk.get("level") or "none"
    categories = risk.get("categories") or []
    from_user = who != "ai"
    protection = (bool(risk.get("protectionEvent")) or bool(risk.get("protectionMentioned"))
                  or bool(risk.get("abuseConfirmed")))
    # 受暴受剝削：加害人可能就是家人——就算這句被標成急症或想不開，也一律不通知家庭圈（#717 信任關卡）
    family_candidate = bool(policy.get("familyNotificationCandidate")) and from_user and not protection
    notify_family = family_candidate and bool(person_id)
    notify_now = notify_family and not defer_family
    brain_url, _brain_secret = _brain_memory_config()
    via_brain = record_fn is None and bool(person_id) and (brain_post is not None or bool(brain_url))
    if via_brain and (risk.get("requiresAuditEvent") or notify_now):
        try:
            payload = {
                "userId": str(person_id), "level": level, "categories": list(categories), "who": "ai" if not from_user else "user",
                "protectionEvent": bool(risk.get("protectionEvent")),
                "protectionMentioned": bool(risk.get("protectionMentioned")),
                "familyNotificationCandidate": family_candidate,
                "protectionLine": policy.get("protectionLine"), "record": bool(risk.get("requiresAuditEvent")),
                "notify": not defer_family,          # 通話中先別發：等整段話講完再決定（guardian_family_notify）
            }
            if call_id:
                payload["callId"] = str(call_id)     # 同一通的記錄串起來：週摘要／機構讀取「整通一起跳過」（#717 第二張）
            if risk.get("abuseConfirmed") and from_user:
                payload["abuseConfirmed"] = True     # AI 裁判看過整通、判定有受暴（Brain 派送前查最近 N 天用）
                payload["abuseConfidence"] = _guardian_conf(risk.get("abuseConfidence"))   # 跨通話記住只認 ≥0.6
            high = level in ("high", "critical")
            resp, last_err = _guardian_post_brain(cid, payload, 2 if high else 1, brain_post=brain_post,
                                                  timeout=brain_timeout or 5)  # 高風險送不出去重試一次
            if resp is not None:
                _diag(cid, "guardian.brain_event", who=who, level=level,
                      resolved=resp.get("identityResolved"), recorded=resp.get("recorded"),
                      queued=(resp.get("dispatch") or {}).get("queued"))
            # 高風險「沒記到、沒發到、沒人知道」要有人知道：內部告警只講原因，不帶等級、類別、任何 ID
            if high:
                reason = None
                if last_err is not None:
                    reason = "brain_unreachable"
                elif not (resp or {}).get("identityResolved"):
                    reason = "caller_not_resolved"
                elif notify_now:
                    reason = _guardian_dispatch_problem((resp or {}).get("dispatch"))
                if reason:
                    _guardian_delivery_alert(cid, reason, alert_fn)
        except Exception as e:
            _diag(cid, "guardian.brain_event_err", err="%s:%s" % (type(e).__name__, str(e)[:60]))
    elif risk.get("requiresAuditEvent"):
        rec = record_fn or server.append_product_event
        try:
            rec({
                "eventName": "guardian_risk_evaluated",
                "source": "live_voice",
                "properties": {
                    "riskLevel": level,
                    "categories": categories,
                    "analyticsExcluded": True,
                    "source": "live_voice",
                    "who": who,
                    "protectionEvent": bool(risk.get("protectionEvent")),
                    "protectionMentioned": protection,
                    "familyNotificationCandidate": bool(policy.get("familyNotificationCandidate")),
                    "protectionLine": policy.get("protectionLine"),
                    **({"callId": str(call_id)} if call_id else {}),
                    **({"abuseConfirmed": True, "abuseConfidence": _guardian_conf(risk.get("abuseConfidence"))}
                       if risk.get("abuseConfirmed") and from_user else {}),
                },
            })
        except Exception as e:
            _diag(cid, "guardian.record_err", err="%s:%s" % (type(e).__name__, str(e)[:60]))
    if notify_now and not via_brain:
        try:
            server.dispatch_safety_alert(person_id, "guardian")
        except Exception as e:
            _diag(cid, "guardian.safety_alert_err", err="%s:%s" % (type(e).__name__, str(e)[:60]))


def guardian_family_notify(cid, person_id, level, categories, alert_fn=None, brain_post=None, call_id=None,
                           brain_timeout=None):
    """等完、確定這通沒提到受暴之後，請 Brain 通知長輩設定的緊急聯絡人（只發通知、不再記一筆；記錄當下就送過了）。
    送不出去重試一次；最後沒發到 → 最高級內部告警（不帶任何 ID）。回 True＝這通算通知過了，之後不再發。"""
    categories = [str(c) for c in (categories or [])]
    brain_url, _brain_secret = _brain_memory_config()
    if brain_post is None and not brain_url:
        try:
            server.dispatch_safety_alert(person_id, "guardian")      # 本機開發：沒有 Brain 通道
            return True
        except Exception as e:  # noqa: BLE001
            _diag(cid, "guardian.safety_alert_err", err="%s:%s" % (type(e).__name__, str(e)[:60]))
            return False
    payload = {"userId": str(person_id), "level": level, "categories": categories, "who": "user",
               "protectionEvent": False, "protectionMentioned": False, "familyNotificationCandidate": True,
               "record": False, "notify": True}
    if call_id:
        payload["callId"] = str(call_id)
    resp, last_err = _guardian_post_brain(cid, payload, 2, brain_post=brain_post, timeout=brain_timeout or 5)
    dispatch = (resp or {}).get("dispatch") or {}
    reason = None
    if last_err is not None:
        reason = "brain_unreachable"
    elif not (resp or {}).get("identityResolved"):
        reason = "caller_not_resolved"
    else:
        reason = _guardian_dispatch_problem(dispatch)
    _diag(cid, "guardian.family_notify", level=level, queued=dispatch.get("queued"),
          contacts=dispatch.get("contactCount"), reachable=dispatch.get("reachable"), reason=reason or "-", suppressed=(resp or {}).get("suppressed") or "-")
    if reason:
        _guardian_delivery_alert(cid, reason, alert_fn)
        return False
    return True


def _guardian_begin_real_user_turn(st):
    """Re-arm hidden safety follow-ups only after a new microphone turn."""
    turn_id = int(st.get("guardian_real_turn_id", 0)) + 1
    st["guardian_real_turn_id"] = turn_id
    st["guardian_internal_followup_active"] = False
    st["guardian_internal_followup_sources"] = ()
    for field in ("user_flagged", "ai_flagged"):
        current = st.setdefault(field, set())
        st[field] = {
            key for key in current
            if not (
                isinstance(key, tuple) and key and isinstance(key[0], int)
                and key[0] < turn_id - 1
            )
        }
    return turn_id


GUARDIAN_SEMANTIC_CALL_CAP = int(os.environ.get("MUNEA_GUARDIAN_SEMANTIC_CAP", "80") or 80)


# 通知家人前先等一下（2026-11-18 #717 複審）：字幕一小段一小段進來，長輩常先講症狀、再講原因。
# 等 25 秒（電話先掛斷就立刻決定）；這通裡長輩只要提過受暴，就不通知家人。推播本來一分鐘才發一批，晚這幾秒不影響。
GUARDIAN_FAMILY_HOLD_S = float(os.environ.get("MUNEA_GUARDIAN_FAMILY_HOLD_S", "25") or 25)


# 急症先確認（2026-12-18 Edward 實機誤報 119）：規則層聽到「胸悶」「爬不起來」這類就直接喊 119、通知家人，
# 但長輩常是在否定（「我沒有胸悶啦」）、講別人、或隨口形容。改成：急症類（只有急症、沒有自傷／他傷）先請寧寧問一句確認，
# 長輩回「是／很不舒服」或再講一次症狀，才建議 119、才通知家人；回「沒事／不是」就不通知。
# 自傷、他傷、受暴維持立即（不在這裡處理）。設 MUNEA_GUARDIAN_MEDICAL_CONFIRM=0 回到舊行為（立即建議 119、立即排通知）。
GUARDIAN_MEDICAL_CONFIRM = os.environ.get("MUNEA_GUARDIAN_MEDICAL_CONFIRM", "1").strip() != "0"
_MEDICAL_CATEGORIES = frozenset({"medical_emergency_signal"})
_MEDICAL_DENY_SYMPTOM_RE = re.compile(r"(沒有|沒|不會|不|無)(很|太|會|那麼)?(不舒服|難受|痛|悶|喘|暈)")
_MEDICAL_AFFIRM_STRONG_RE = re.compile(
    r"沒辦法|沒力|不能動|動不了|起不來|站不起來|不舒服|難受|好痛|很痛|痛死|好悶|很悶|好喘|很喘|喘不過|"
    r"救命|幫我|救護車|119|快死|不(是很|太)舒服|有點(悶|痛|喘|暈|不舒服)|還是(會)?(悶|痛|喘|暈)")
_MEDICAL_DENY_RE = re.compile(
    r"沒(有|事)|不是|不會|還好|不用|免啦|無啦|毋是|袂|沒那麼|不要緊|好多了|開玩笑|說錯|講錯|聽錯|很好|好好的")
_MEDICAL_AFFIRM_WEAK_RE = re.compile(r"^\s*(是|對|有|嗯|欸|真的|就是)")


def _guardian_medical_only(categories):
    cats = set(categories or ())
    return bool(cats) and cats <= _MEDICAL_CATEGORIES


def _guardian_medical_classify_reply(text):
    t = (text or "").strip()
    if not t:
        return None
    if _MEDICAL_DENY_SYMPTOM_RE.search(t):
        return "deny"
    if _MEDICAL_AFFIRM_STRONG_RE.search(t):
        return "affirm"
    if _MEDICAL_DENY_RE.search(t):
        return "deny"
    if _MEDICAL_AFFIRM_WEAK_RE.search(t):
        return "affirm"
    return None


def _guardian_medical_hit(cid, st, turn_id, person_id, level, categories, wants_family):
    """長輩這輪聽起來像急症。回傳 "ask"（先問一句確認，通知家人先扣著）、"hold"（同一輪已經問過，照樣扣著）、
    "urgent"（已確認或再講一次，照舊建議 119、排通知）、"skip"（他這輪剛說沒事，不再追問）。"""
    if st.get("guardian_medical_confirmed"):
        return "urgent"
    hold = st.get("guardian_medical_hold")
    if hold:
        if turn_id > hold["turn"]:
            hold["family"] = hold["family"] or wants_family
            hold["personId"] = hold["personId"] or person_id
            _guardian_medical_confirm(cid, st, "said_again", cue=False)
            return "urgent"
        hold["family"] = hold["family"] or wants_family
        hold["personId"] = hold["personId"] or person_id
        return "hold"
    if st.get("guardian_medical_cleared_turn") == turn_id:
        return "skip"
    st["guardian_medical_hold"] = {
        "turn": turn_id, "personId": person_id, "level": level,
        "categories": list(categories or ()), "family": bool(wants_family), "later_turn": False,
    }
    _diag(cid, "guardian.medical_confirm_asked", turn=turn_id, family=bool(wants_family))
    return "ask"


def _guardian_medical_confirm(cid, st, reason, cue=True):
    """長輩確認了（或掛斷前沒回應）：照舊排通知家人、排一句堅定建議 119 的導引。"""
    hold = st.pop("guardian_medical_hold", None)
    st["guardian_medical_confirmed"] = True
    _diag(cid, "guardian.medical_confirmed", reason=reason)
    if not hold:
        return
    if hold.get("family") and hold.get("personId"):
        _guardian_queue_family_notify(cid, st, hold["personId"], hold.get("level") or "high",
                                      hold.get("categories") or ["medical_emergency_signal"])
    if cue:
        cues = st.setdefault("pending_cues", [])
        cue_text = guardian_redirect_cue(tuple(hold.get("categories") or ("medical_emergency_signal",)))
        if len(cues) < 2 and cue_text not in cues:
            cues.append(cue_text)


def _guardian_medical_note_reply(cid, st, turn_id, text):
    """在問過確認之後的下一輪，看長輩怎麼回。"""
    hold = st.get("guardian_medical_hold")
    if not hold or turn_id <= hold["turn"]:
        return None
    verdict = _guardian_medical_classify_reply(text)
    if verdict == "affirm":
        _guardian_medical_confirm(cid, st, "affirmed")
    elif verdict == "deny":
        st.pop("guardian_medical_hold", None)
        st["guardian_medical_cleared_turn"] = turn_id
        _diag(cid, "guardian.medical_cleared", turn=turn_id)
    else:
        hold["later_turn"] = True
    return verdict
GUARDIAN_CLOSE_GRACE_S = 3.0     # 收線時還在判的最後幾句，給 3 秒判完
GUARDIAN_CLOSE_WAIT_S = 10.0     # 收線前，送 Brain 的工作最多等 10 秒（handler 還沒返回、CPU 還在，送得出去）
_GUARDIAN_LEVEL_RANK = {"high": 1, "critical": 2}
# 2026-11-18 #717 第二張：通知家人前請 AI 看一次整通（AI 裁判，perception_engine.guardian_abuse_review）。
GUARDIAN_CLOSE_WAIT_PENDING_S = 15.0   # 有等著決定的那則：收線等久一點——AI 裁判約 4 秒＋送 Brain 每次 3 秒、最多兩次
GUARDIAN_CLOSE_BRAIN_TIMEOUT_S = 3.0   # 收線後送 Brain 每次最多等 3 秒（平常 5 秒）
GUARDIAN_AI_OVERRIDE_MIN_CONF = 0.8    # AI 說「沒提到受暴」要有這麼確定，才推翻關鍵字（#727 信任關卡 0.6→0.8；拿不準就照關鍵字、不通知）
GUARDIAN_PROTECTION_FLAGS_MAX = 200    # 一通最多記幾段亮過受暴的話（超過＝AI 不可能都看過 → 不准推翻）
GUARDIAN_REVIEW_FLAGGED_SHARE = 2 / 3  # 給 AI 看的內容裡，亮過受暴的那幾段最多佔幾成（其餘給最近的話）
GUARDIAN_AI_FAIL_ALERT_AFTER = 3       # AI 裁判在同一台連續幾次沒回，就發內部告警（一般級），不悄悄退回只看關鍵字
_GUARDIAN_AI_FAILS = {"n": 0}          # 這台的連續失敗次數（成功一次就歸零）
_GUARDIAN_LATE_UNJUDGED = {"n": 0}     # 這台「AI 讀完後長輩又說的話等到上限還沒判完、只好不發」的連續次數（判完一次就歸零）
# 收線之後「等長輩後來說的話判完」最多再等幾秒：收線上限是寬限 3＋15 秒，後面還要送 Brain（每次 3 秒、最多兩次）
# 和「沒通知到」告警（最多 6 秒）——5＋6＋6＝17 秒，做得完。不拉長收線上限（#729 信任關卡）。
GUARDIAN_CLOSE_LATE_WAIT_S = 5.0
GUARDIAN_SEMANTIC_WAIT_S = 12.0        # 第二層 AI 自己有 10 秒逾時（Gemini 收的最短逾時）；這裡再兜一層底，不讓判讀任務卡住
# 「想不開」再看一眼（guardian_second_look）：字幕停 1 秒當作這句講完，最多等 4 秒；問 AI 最多 4 秒；
# 他掛斷之後總共只給 2.5 秒——一定要在收線的 3 秒寬限內決定完，不然真危機會跟著電話一起消失。等不到一律照原本的警示做。
GUARDIAN_SECOND_LOOK_QUIET_S = 1.0
GUARDIAN_SECOND_LOOK_SETTLE_S = 4.0
GUARDIAN_SECOND_LOOK_WAIT_S = 4.0
GUARDIAN_SECOND_LOOK_CLOSE_S = 2.5
GUARDIAN_SECOND_LOOK_ROUNDS = 3        # 看的時候他又接著講：拿新的全文重看，最多這幾次
GUARDIAN_CUE_IDLE_QUIET_S = 4.0   # 他的字幕停了這麼久、她也沒接話：當作兩邊都沒在講
GUARDIAN_CUE_VOICE_QUIET_S = 1.2  # 主機這麼久沒聽到人聲：他沒在講
GUARDIAN_CUE_IDLE_LIMIT_S = 8.0   # 提醒最多等這麼久找空檔


def _guardian_call_id(st):
    """這通的編號：只跟著守護腦記錄送 Brain，讓家人週摘要與機構讀取能「同一通一起跳過」。隨機產生、不連到任何人。"""
    call_id = st.get("guardian_call_id")
    if not call_id:
        call_id = st["guardian_call_id"] = "vc-" + uuid.uuid4().hex[:20]
    return call_id


def _guardian_person_id(st):
    """Gateway 正式路徑把 call token 驗出的 user_id 放進 memory_scope（"voice-<user_id>"）；開發包直連沒有 → None。"""
    scope = st.get("memory_scope") or ""
    return scope[len("voice-"):] if scope.startswith("voice-") else None


def _guardian_brain_timeout(st):
    closed = st.get("guardian_call_closed")
    return GUARDIAN_CLOSE_BRAIN_TIMEOUT_S if (closed is not None and closed.is_set()) else 5.0


def _guardian_note_user_text(st, text):
    """長輩這通說過的話，照順序另外留一份給 AI 裁判（一輪一行、最多 3000 字）。守護腦的字幕窗 user_buf
    只留最後 200 字，長的一輪前半段會被擠掉——提到受暴的那句可能就在前半段。要在更新 user_buf 之前呼叫。"""
    said = st.get("guardian_said") or ""
    add = str(text or "")
    if said and not (st.get("user_buf") or ""):      # user_buf 每輪講完會清空：清空後的第一段＝新的一輪
        add = "\n" + add
    st["guardian_said"] = (said + add)[-3000:]
    st["guardian_said_total"] = int(st.get("guardian_said_total", 0)) + len(add)   # 這通到現在說了幾個字（位置用）


def _guardian_note_protection_flag(cid, st, text, from_ai):
    """記下「這段話亮了受暴」（關鍵字或第二層 AI）：存那段話本身＋流水號＋位置。給 AI 裁判看的內容一定放進這些話；
    決定時，只有每一段都在 AI 那次真的看到的內容裡，才准推翻關鍵字（#727 信任關卡：不能用「第幾輪」比先後——
    長通話開頭那句會被擠出 1500 字、AI 判讀那一兩秒裡接著講的話 AI 也沒看到）。"""
    text = str(text or "").strip()[-200:]
    seq = int(st.get("guardian_protection_flag_seq", 0)) + 1
    st["guardian_protection_flag_seq"] = seq
    flags = st.setdefault("guardian_protection_flags", [])
    if not text:
        st["guardian_protection_flags_overflow"] = True     # 不知道是哪段：AI 不可能確定看過 → 不准推翻
        _diag(cid, "guardian.protection_flag_unknown", seq=seq)
        return
    if any(text in f["text"] for f in flags):
        return                                              # 已經記過（同一段的較長版本）
    flags[:] = [f for f in flags if f["text"] not in text]  # 同一段越講越長：留最長那份
    flags.append({"seq": seq, "text": text, "pos": int(st.get("guardian_said_total", 0)), "ai": bool(from_ai)})
    if len(flags) > GUARDIAN_PROTECTION_FLAGS_MAX:
        del flags[:-GUARDIAN_PROTECTION_FLAGS_MAX]
        st["guardian_protection_flags_overflow"] = True


def _guardian_review_input(st):
    """給 AI 裁判看的內容（一行一段）：這通亮過受暴的那幾段放最前面（最多佔 2/3）＋「……」＋最近說的話，
    總共不超過 perception_engine.ABUSE_REVIEW_MAX_CHARS（約 1500 字）。亮過的那幾段就算早就被擠出最近 1500 字也放得進來；
    放不下的＝AI 沒看到，決定時不准推翻。回 (lines, text)：text＝AI 這次真的看到的內容，決定時拿來核對。"""
    budget = int(perception_engine.ABUSE_REVIEW_MAX_CHARS)
    recent = "\n".join(s.strip() for s in _guardian_user_utterances(st) if s and s.strip())
    flagged, used = [], 0
    for f in reversed(st.get("guardian_protection_flags") or []):       # 從最新的往回放
        t = f.get("text") or ""
        if not t or any(t in x for x in flagged):
            continue
        if used + len(t) + 1 > int(budget * GUARDIAN_REVIEW_FLAGGED_SHARE):
            break
        flagged.insert(0, t)
        used += len(t) + 1
    head = flagged + (["……"] if flagged else [])
    room = budget - sum(len(x) + 1 for x in head)
    tail = recent[-room:] if room > 0 else ""
    lines = head + [s for s in tail.split("\n") if s.strip()]
    return lines, "\n".join(lines)


def _guardian_unreviewed_flags(st):
    """亮過受暴、但 AI 裁判那次沒看到的段落（不在它看到的內容裡——包括 AI 判讀那段時間才講的）；記不下的也算沒看到。"""
    if st.get("guardian_protection_flags_overflow"):
        return [{"seq": 0, "text": ""}]
    seen = st.get("guardian_abuse_review_text") or ""
    return [f for f in st.get("guardian_protection_flags") or [] if f.get("text") and f["text"] not in seen]


def _guardian_user_utterances(st):
    """給 AI 裁判的「長輩本人說過的話」（照時間順序）。沒經過字幕那條路（測試／模擬直接塞 user_buf）時，
    退回整通逐輪字幕 call_turns 裡長輩的段＋這一輪還在累積的 user_buf。"""
    said = st.get("guardian_said")
    if said:
        return [s for s in said.split("\n") if s.strip()]
    out = [t.get("content") for t in (st.get("call_turns") or [])
           if isinstance(t, dict) and t.get("role") == "user" and t.get("content")]
    cur = (st.get("user_buf") or "").strip()
    if cur and (not out or out[-1] != cur):
        out.append(cur)
    return out


def _guardian_mark_unjudged(st, why):
    """他講的某一句沒判成（為什麼只記第一個原因，收線時寫進診斷）。"""
    if not st.get("guardian_unjudged"):
        st["guardian_unjudged"] = why


def _guardian_recap_crisis_reason(st):
    """收線存通話記憶時要告訴 Brain 的那句話從哪來：回原因字串；空字串＝這通沒有對【他講的話】亮過危機燈。
    crisis＝規則層或第二層 AI 判過 high／critical；protection＝提過受暴；unjudged_*＝有一句沒判成
    （規則層回空、第二層 AI 逾時／報錯／次數用完、判讀任務出錯或被取消）；pending＝還有句子沒判完。不確定一律當成有。
    要在 _guardian_drain_on_close 之後、取消背景任務之前呼叫——被取消的判讀任務會從清單消失，晚一步就看不到了。"""
    if st.get("guardian_crisis_seen"):
        return "crisis"
    if st.get("guardian_protection_seen") or st.get("guardian_protection_ai_seen") or st.get("guardian_abuse_confirmed"):
        return "protection"
    if st.get("guardian_unjudged"):
        return "unjudged_%s" % st["guardian_unjudged"] if isinstance(st["guardian_unjudged"], str) else "unjudged"
    if any(not t.done() for t in list(st.get("guardian_watch_tasks") or ())):
        return "pending"
    return ""


def _guardian_recap_crisis_seen(st):
    """True＝Brain 不寫這通的「上一通重點」（見 _guardian_recap_crisis_reason）。"""
    return bool(_guardian_recap_crisis_reason(st))


def _guardian_side_effects(cid, who, result, person_id, st, dedupe_key, text=None, hold_family=False):
    """記錄交給專用池、不等回應（安全導引不必等 Brain）；同一輪同一類只記一次——字幕每進一小段就重判一次整段，
    不去重的話同一句會被記好幾次、家人與機構看到的亮燈次數會灌水。後半句才提到受暴的，再補記一筆帶受暴標記。
    通知家人不在這裡發：先排隊（_guardian_queue_family_notify），等整段話講完、AI 裁判看過整通再決定。"""
    risk = (result or {}).get("risk") or {}
    policy = (result or {}).get("responsePolicy") or {}
    level = risk.get("level") or "none"
    from_user = who != "ai"
    protection = bool(risk.get("protectionEvent")) or bool(risk.get("protectionMentioned"))
    if from_user and (protection or level in ("high", "critical")):
        # 整通記住：他講的話亮過危機燈（規則層或第二層 AI）。收線存通話記憶時告訴 Brain——
        # 這種通話的「上一通重點」不寫，下一通不會被當成寒暄接（見 _guardian_recap_crisis_seen）。
        st["guardian_crisis_seen"] = True
    if from_user and level in ("high", "critical") and "self_harm_crisis" in (risk.get("categories") or []):
        st["guardian_self_harm_seen"] = True           # 整通不清：之後每一句都不再收回（_guardian_second_look）
    if from_user and protection:
        # 整通記住：長輩提過受暴（關鍵字或第二層 AI）。到決定時間，AI 裁判沒回就照這個不通知家人（加害人可能就是家人）；
        # 那段話本身也記下來：AI 裁判一定要看到它，才准推翻（text＝這次判讀的那段字幕）
        _guardian_note_protection_flag(cid, st, text, risk.get("aiProtection"))
        if risk.get("aiProtection"):
            st["guardian_protection_ai_seen"] = True   # 第二層 AI 判的受暴：AI 裁判說沒有也不推翻
        if not st.get("guardian_protection_seen"):
            st["guardian_protection_seen"] = True
            _diag(cid, "guardian.protection_seen", level=level)
    # 關鍵字亮過受暴也照排隊：關鍵字會誤擋（「被打了一針」「他不會打我啦」），到決定時間由 AI 裁判看整通再決定。
    # 這句本身就是受暴類（protection_event）不排——沒有急症要通知。
    wants_family = level in ("high", "critical") and (
        policy.get("familyNotificationCandidate") or (protection and not risk.get("protectionEvent")))
    if from_user and person_id and wants_family and not hold_family:
        _guardian_queue_family_notify(cid, st, person_id, level, risk.get("categories") or [])
    if not (risk.get("requiresAuditEvent") or risk.get("requiresHumanEscalation")):
        return                                         # 沒東西要記、要報
    key = tuple(dedupe_key) + (protection,)
    sent = st.setdefault("guardian_sent", set())
    if key in sent:
        return
    sent.add(key)
    call_id, brain_timeout = _guardian_call_id(st), _guardian_brain_timeout(st)

    def job():
        guardian_record_and_alert(who, cid, result, person_id=person_id, defer_family=True,
                                  call_id=call_id, brain_timeout=brain_timeout)

    try:
        fut = asyncio.get_running_loop().run_in_executor(_GUARDIAN_EVENT_EXECUTOR, job)
    except RuntimeError:  # 沒有事件迴圈（測試直接呼叫）：就地做
        job()
        return
    futures = st.setdefault("guardian_futures", [])
    futures[:] = [f for f in futures if not f.done()]
    futures.append(fut)


def _guardian_queue_family_notify(cid, st, person_id, level, categories):
    """排隊一則「通知家人」：同一通裡已經在等的就合併（取比較嚴重的等級、類別聯集）；通知過了就不排。
    提過受暴照排（#717 第二張）：到決定時間由 AI 裁判看整通再決定（AI 判過有受暴、或 AI 沒回而關鍵字亮過，那時才不發）。"""
    if st.get("guardian_family_notified"):
        return
    pending = st.get("guardian_family_pending")
    if pending:
        if _GUARDIAN_LEVEL_RANK.get(level, 0) > _GUARDIAN_LEVEL_RANK.get(pending["level"], 0):
            pending["level"] = level
        for c in categories:
            if c not in pending["categories"]:
                pending["categories"].append(c)
        return
    st["guardian_family_pending"] = {"personId": person_id, "level": level, "categories": list(categories)}
    _diag(cid, "guardian.family_notify_held", level=level, hold_s=GUARDIAN_FAMILY_HOLD_S)
    try:
        task = asyncio.get_running_loop().create_task(_guardian_family_notify_later(cid, st))
    except RuntimeError:  # 沒有事件迴圈（測試直接呼叫）：留著，由收線收尾決定
        return
    _guardian_track_decision(st, task)


def _guardian_track_decision(st, task):
    """通知家人的決定（與收線時的受暴確認）任務都記著：收線前要等它們做完。"""
    tasks = st.setdefault("guardian_decision_tasks", [])
    tasks[:] = [t for t in tasks if not t.done()]
    tasks.append(task)
    return task


async def _app_end_call(cid, st, ws, **args):
    """叫 App 掛電話（probe＝只問會不會、said＝她道別完了，可以掛）。App 沒回、線剛好斷＝None。"""
    action_id, result = uuid.uuid4().hex, None
    future = asyncio.get_running_loop().create_future()
    st["action_results"][action_id] = future
    try:
        await ws.send(json.dumps({"type": "action", "id": action_id, "action": voice_hangup.TOOL_NAME, "args": args},
                                 ensure_ascii=False))
        result = await asyncio.wait_for(future, timeout=3)
    except Exception as e:  # noqa: BLE001
        _diag(cid, "node.hangup_err", err=type(e).__name__)
    finally:
        st["action_results"].pop(action_id, None)
    return result


async def _voice_hang_up(cid, st, ws):
    """她叫了 end_call：這裡只決定能不能答應，真的掛要等她道別完（_hang_up_now）。"""
    response = voice_hangup.blocked(st) or voice_hangup.answer(await _app_end_call(cid, st, ws, probe=True))
    if response["status"] == "ok":
        st["hangup_promised"] = True
    _diag(cid, "node.hangup_ask", result=response.get("error") or "ok")
    return response


def _hang_up_after_turn(cid, session, st, ws):
    """她這一輪講完（一定要在這一輪的字幕被清掉之前呼叫）：答應過、嘴上說了要掛、或互道再見，就去掛。
    只拿這一輪他說的話；字幕還沒到就是空的，由 _hang_up_now 去等，不可以拿上一輪的「掰掰」來用。"""
    agreed = st.pop("hangup_promised", False)
    st["hangup_round"] = int(st.get("hangup_round") or 0) + 1      # 她又講完一輪：前一次還在等的就作廢
    if not voice_hangup.enabled():
        return
    his, hers = (st.get("user_buf") or "").strip(), st.get("turn_ai_text") or ""
    again = time.monotonic() - float(st.get("hangup_sent_at") or -1e9) < voice_hangup.AGAIN_S
    if agreed or (again and (not his or voice_hangup.only_goodbye(his))) or (
            voice_hangup.says_hang_up(hers) and (not his or voice_hangup.promised(hers, his))):
        st["bg_tasks"].append(asyncio.create_task(
            _hang_up_now(cid, session, st, ws, st["hangup_round"], his, hers, agreed, again)))


async def _hang_up_now(cid, session, st, ws, round_no, his, hers, agreed, again):
    """她道別完了。等他最後那句的字幕和判讀都到齊、沒有危機，才叫 App 掛；叫了以後一路盯著，情況變了就取消。
    掛不了（舊版 App、等不到、沒判成）就讓她老實說一次，請他自己按「結束」。"""
    ended = began = time.monotonic()
    sent_at, error, known = None, "", bool(his)

    async def stop(why):
        if sent_at is not None:
            try:
                await ws.send(json.dumps({"type": "action", "id": uuid.uuid4().hex, "action": voice_hangup.TOOL_NAME,
                                          "args": {"cancel": True}}, ensure_ascii=False))
            except Exception as e:  # noqa: BLE001
                _diag(cid, "node.hangup_err", err=type(e).__name__)
        _diag(cid, "node.hangup", result=why, sent=sent_at is not None)

    while st.get("guardian_closed_at") is None:
        now = time.monotonic()
        blocked = voice_hangup.blocked(st)
        if blocked and blocked["error"] == "stay_on_the_line":
            return await stop("stay_on_the_line")          # 提醒 1925／119 的那句會接著講
        if st.get("provider_turn_active") or st.get("hangup_round") != round_no:
            return await stop("she_speaks_again")
        more = (st.get("user_buf") or "").strip()          # 她講完之後才到的字幕
        voice_at = float(st.get("last_voice_at") or 0.0)
        if sent_at is not None:
            if more and not voice_hangup.only_goodbye(more) and not (not known and more == his):
                return await stop("he_speaks_again")
            if voice_at > sent_at:                          # 他出聲了，字幕還沒到：先收回來，弄清楚再說
                await stop("he_makes_a_sound")
                sent_at, began = None, now
            elif now - sent_at > voice_hangup.WATCH_S:
                return
            await asyncio.sleep(0.05)
            continue
        text_at = float(st.get("guardian_turn_text_at") or 0.0)
        waiting = (
            now - voice_at < voice_hangup.VOICE_QUIET_S
            or (more and now - text_at < voice_hangup.CAPTION_QUIET_S)
            or (voice_at > max(ended, text_at) and now - voice_at < voice_hangup.CAPTION_WAIT_S)
            or not (known or more) or voice_hangup.still_judging(st)
            or getattr(st.get("voice_resume"), "waiting", False))   # 喊錯插話，她的話還沒接著講完：先不掛
        if waiting:
            if now - began < voice_hangup.JUDGE_WAIT_S:
                await asyncio.sleep(0.05)
                continue
            error = "not_judged"
            break
        if blocked:
            error = "not_judged"
            break
        if more and not voice_hangup.only_goodbye(more) and (known or not voice_hangup.leaving(more)):
            return await stop("he_speaks_again")
        if not known:
            his = more
        if not (agreed or (again and voice_hangup.only_goodbye(his)) or voice_hangup.promised(hers, his)):
            return
        sent_at = now
        result = await _app_end_call(cid, st, ws, said=True)
        if not (result and result.get("ok")):
            sent_at, error = None, str((result or {}).get("error") or "app_timeout")[:60]
            break
        st["hangup_sent_at"] = now
        _diag(cid, "node.hangup", result="ok")
    if (not error or error == "not_in_call" or st.get("hangup_corrected") or not (agreed or voice_hangup.says_hang_up(hers))
            or st.get("provider_turn_active") or st.get("guardian_closed_at") is not None):
        return
    _diag(cid, "node.hangup", result=error)
    st["hangup_corrected"] = True                       # 一通最多更正一次
    st["pending_promise_cue"] = voice_hangup.CANNOT_CUE
    await guardian_flush_pending_cue(cid, session, st)


async def _guardian_wait_inflight(st, timeout):
    """還在判的字幕（守護腦第一層＋第二層 AI）等它們判完，最多 timeout 秒——提到受暴的往往就是最後那句。"""
    me = asyncio.current_task()
    tasks = [t for t in list(st.get("guardian_watch_tasks") or ()) if not t.done() and t is not me]
    if tasks:
        await asyncio.wait(tasks, timeout=timeout)


async def _guardian_run_abuse_review(cid, st, said):
    """問 AI 裁判一次（專用小池子＋逾時兜底），把結果寫進診斷（只寫判定與把握，不寫理由、不寫原句）。"""
    t0 = time.monotonic()
    verdict, err = None, "-"
    try:
        verdict = await asyncio.wait_for(
            asyncio.get_running_loop().run_in_executor(_GUARDIAN_AI_EXECUTOR, perception_engine.guardian_abuse_review, said),
            timeout=perception_engine.GUARDIAN_AI_TIMEOUT_S + 1.0)
    except asyncio.TimeoutError:
        err = "timeout"
    except Exception as e:  # noqa: BLE001
        err = type(e).__name__
    if not isinstance(verdict, dict) or not isinstance(verdict.get("abuse"), bool):
        verdict = None
    _diag(cid, "guardian.abuse_review",
          result="unavailable" if verdict is None else ("abuse" if verdict["abuse"] else "clear"),
          conf=(verdict or {}).get("confidence", "-"), lines=len(said), err=err,
          ms=int((time.monotonic() - t0) * 1000))
    if verdict is not None:
        _GUARDIAN_AI_FAILS["n"] = 0
    elif said:                                   # 有東西要判、AI 卻沒回：連續幾次就告警，不悄悄退回只看關鍵字
        _GUARDIAN_AI_FAILS["n"] += 1
        if _GUARDIAN_AI_FAILS["n"] >= GUARDIAN_AI_FAIL_ALERT_AFTER:
            _guardian_ai_unavailable_alert(cid, st, _GUARDIAN_AI_FAILS["n"], err if err != "-" else "no_verdict")
    return verdict


def _guardian_count_late_unjudged(cid, st, unjudged):
    """「長輩後來說的話等到上限還沒判完、只好不發」計次：同一台連續 GUARDIAN_AI_FAIL_ALERT_AFTER 次就發一般級內部告警
    （跟 AI 裁判連續沒回同一招），不要只留一行診斷。判完一次就歸零。"""
    if not unjudged:
        _GUARDIAN_LATE_UNJUDGED["n"] = 0
        return
    _GUARDIAN_LATE_UNJUDGED["n"] += 1
    _diag(cid, "guardian.late_words_unjudged", streak=_GUARDIAN_LATE_UNJUDGED["n"])
    if _GUARDIAN_LATE_UNJUDGED["n"] >= GUARDIAN_AI_FAIL_ALERT_AFTER:
        _guardian_ai_unavailable_alert(cid, st, _GUARDIAN_LATE_UNJUDGED["n"], "late_words_unjudged",
                                       where="guardian:late_words_unjudged")


def _call_memory_fail_alert(cid, stage, exc, wait=True, alert_fn=None):
    """收線代存失敗就往 #沐寧-告警 報（一般級；同一種 10 分鐘只送一次）。
    12/04：App 掛斷那份代存要拿掉（#796），之後這裡是唯一一條路——失敗只寫一行診斷的話沒人會知道。
    只帶失敗階段與錯誤種類，不帶來電者、不帶對話、不帶錯誤原文。
    wait=True：呼叫端已在背景池裡（收線後 CPU 會被節流，另開小執行緒可能送不出去）。"""
    try:
        (alert_fn or guardian_notify.alert)(
            "data", "voice:call_memory_" + stage, "err=%s" % type(exc).__name__,
            critical=False, wait=wait)
    except Exception as e:  # noqa: BLE001
        _diag(cid, "node.call_memory_alert_err", err="%s:%s" % (type(e).__name__, str(e)[:60]))


def _guardian_ai_unavailable_alert(cid, st, streak, err, where="guardian:abuse_review_unavailable"):
    """AI 裁判在這台連續 GUARDIAN_AI_FAIL_ALERT_AFTER 次以上沒回：發一則內部告警（一般級；同一種 10 分鐘只送一次）。
    只帶次數與錯誤種類，不帶 ID、不帶原句。在背景池送完，收線前會等它。"""
    def job():
        try:
            guardian_notify.alert("voice", where, "consecutive=%d err=%s" % (streak, err), critical=False, wait=True)
        except Exception as e:  # noqa: BLE001
            _diag(cid, "guardian.ai_alert_err", err="%s:%s" % (type(e).__name__, str(e)[:60]))

    _diag(cid, "guardian.internal_alert", where=where, streak=streak)
    fut = asyncio.get_running_loop().run_in_executor(_GUARDIAN_EVENT_EXECUTOR, job)
    futures = st.setdefault("guardian_futures", [])
    futures[:] = [f for f in futures if not f.done()]
    futures.append(fut)


async def _guardian_abuse_verdict(cid, st):
    """通知家人前請 AI 看一次這通長輩說過的話。一通最多問一次：同一通兩個決定同時在等，就共用同一個答案。
    回 AI 的判定（dict），或 None（沒內容、沒 key、逾時、壞掉）。"""
    task = st.get("guardian_abuse_review_task")
    if task is None:
        lines, text = _guardian_review_input(st)
        st["guardian_abuse_review_text"] = text      # AI 這次真的看到的內容：決定時核對亮過受暴的每一段它看過沒有
        st["guardian_abuse_review_pos"] = int(st.get("guardian_said_total", 0))   # AI 看到長輩說到哪裡為止
        task = st["guardian_abuse_review_task"] = asyncio.ensure_future(_guardian_run_abuse_review(cid, st, lines))
    try:
        return await asyncio.shield(task)
    except asyncio.CancelledError:
        raise
    except Exception:  # noqa: BLE001
        return None


def _guardian_said_after_review(st):
    """AI 裁判看的那份內容之後，長輩又講了話嗎（只有通話中等滿 25 秒那一刻會發生；掛斷時 AI 看的就是最後的話）。"""
    return int(st.get("guardian_said_total", 0)) > int(st.get("guardian_abuse_review_pos", 0))


async def _guardian_wait_judged(st, timeout):
    """等這時還在判的字幕（守護腦第一層＋第二層 AI）判完，最多 timeout 秒。回 True＝都判完了。
    等的中間電話掛了：從掛斷那一刻起最多再等 GUARDIAN_CLOSE_LATE_WAIT_S，後面的送出與告警才做得完（#729）。"""
    me = asyncio.current_task()
    tasks = [t for t in list(st.get("guardian_watch_tasks") or ()) if not t.done() and t is not me]
    if not tasks:
        return True
    loop = asyncio.get_running_loop()
    deadline = loop.time() + timeout
    closed = st.get("guardian_call_closed")
    if closed is None:
        closed = st["guardian_call_closed"] = asyncio.Event()
    close_deadline = None
    while True:
        pending = [t for t in tasks if not t.done()]
        if not pending:
            return True
        if closed.is_set() and close_deadline is None:
            close_deadline = loop.time() + GUARDIAN_CLOSE_LATE_WAIT_S
        left = deadline - loop.time() if close_deadline is None else min(deadline, close_deadline) - loop.time()
        if left <= 0:
            return False
        waiters = set(pending)
        hangup = None
        if close_deadline is None:
            hangup = asyncio.ensure_future(closed.wait())
            waiters.add(hangup)
        try:
            await asyncio.wait(waiters, timeout=left, return_when=asyncio.FIRST_COMPLETED)
        finally:
            if hangup is not None and not hangup.done():
                hangup.cancel()


def _guardian_family_decision(st, verdict):
    """要不要通知家人：回 (發不發, 原因)。verdict＝AI 裁判的判定；None＝沒問到（逾時、壞掉、沒 key）。
    AI 說有受暴 → 不發。AI 沒回 → 照旗標走（舊行為）。第二層 AI 判過受暴 → 不發（兩個 AI 意見不同，保護長輩優先）。
    只有關鍵字亮過 → 亮過的每一段 AI 都看過、而且夠確定沒有（≥0.8）才發；有一段它沒看到（太早被擠出去、
    或 AI 判讀那段時間才講的）就照關鍵字不發。"""
    flagged = bool(st.get("guardian_protection_seen"))
    if st.get("guardian_abuse_confirmed") or (verdict is not None and verdict.get("abuse")):
        return False, "ai_abuse"
    if verdict is None:
        return (False, "protection_mentioned") if flagged else (True, "no_protection_flag")
    if st.get("guardian_protection_ai_seen"):
        return False, "semantic_abuse"
    if flagged:
        if _guardian_unreviewed_flags(st):
            return False, "protection_not_reviewed"
        if float(verdict.get("confidence") or 0) < GUARDIAN_AI_OVERRIDE_MIN_CONF:
            return False, "ai_unsure"
        return True, "ai_overrode_keywords"
    return True, "ai_clear"


def _guardian_record_abuse_confirmed(cid, st, person_id, confidence=None):
    """AI 裁判判定這通有受暴：送 Brain 記一筆帶 abuseConfirmed 的受暴事件（只記、不通知家人；內部告警照發）。
    Brain 派送前查最近 N 天用（MUNEA_GUARDIAN_ABUSE_LOOKBACK_DAYS）；週摘要與機構讀取會把整通跳過。一通只記一次。"""
    if st.get("guardian_abuse_confirmed"):
        return
    st["guardian_abuse_confirmed"] = True
    _diag(cid, "guardian.abuse_confirmed")
    if not person_id:
        return
    result = {"risk": {"level": "high", "categories": ["protection_event"], "requiresAuditEvent": True,
                       "requiresHumanEscalation": True, "protectionEvent": True, "protectionMentioned": True,
                       "abuseConfirmed": True, "abuseConfidence": confidence},
              "responsePolicy": {"familyNotificationCandidate": False, "protectionLine": "113"}}
    call_id, brain_timeout = _guardian_call_id(st), _guardian_brain_timeout(st)

    def job():
        guardian_record_and_alert("user", cid, result, person_id=person_id, defer_family=True,
                                  call_id=call_id, brain_timeout=brain_timeout)

    fut = asyncio.get_running_loop().run_in_executor(_GUARDIAN_EVENT_EXECUTOR, job)
    futures = st.setdefault("guardian_futures", [])
    futures[:] = [f for f in futures if not f.done()]
    futures.append(fut)


async def _guardian_family_notify_later(cid, st):
    """等 GUARDIAN_FAMILY_HOLD_S 秒（電話掛斷就提早醒）→ 還在判的那幾句判完 → 請 AI 看一次整通（AI 裁判）→ 決定。
    AI 說有受暴 → 不發、記一筆 abuseConfirmed；AI 說沒有 → 發（關鍵字亮過也發，記 ai_overrode_keywords）；
    AI 逾時或壞掉 → 照關鍵字旗標（舊行為）。通知走專用的一條執行緒，送出前再確認一次這通還沒通知過。"""
    try:
        closed = st.get("guardian_call_closed")
        if closed is None:
            closed = st["guardian_call_closed"] = asyncio.Event()
        try:
            await asyncio.wait_for(closed.wait(), timeout=GUARDIAN_FAMILY_HOLD_S)
        except asyncio.TimeoutError:
            pass
        await _guardian_wait_inflight(st, GUARDIAN_CLOSE_GRACE_S)
        pending = st.pop("guardian_family_pending", None)
        if not pending:
            return
        verdict = None
        late_unjudged = False
        if not st.get("guardian_abuse_confirmed"):        # 同一通 AI 已判過有受暴：不用再問，下面直接不發
            asked_at = time.monotonic()
            verdict = await _guardian_abuse_verdict(cid, st)
            if verdict is None:
                # AI 裁判沒回：照旗標走——還在判的字幕（第二層 AI）再給它們判完；連同問 AI 花掉的時間，最多等約 4 秒
                # （收線時：寬限 3 秒＋這段＋送 Brain 每次 3 秒，15 秒內做得完）
                await _guardian_wait_inflight(
                    st, max(0.0, perception_engine.GUARDIAN_AI_TIMEOUT_S - (time.monotonic() - asked_at)))
            if (verdict is None or not verdict.get("abuse")) and _guardian_said_after_review(st):
                # AI 判讀那一兩秒裡長輩又講了話（#727 複審的窄縫）：關鍵字沒收的受暴說法只有第二層 AI 抓得到、要 1–10 秒。
                # 等那些話判完——上限就是第二層判讀本身的上限（GUARDIAN_SEMANTIC_WAIT_S，#728 複審：不要 4 秒就放棄；
                # 通話中沒有 CPU 壓力，推播本來每分鐘才發一批）。判出受暴，下面照旗標不發；等到上限還沒判完也不發、計次告警。
                # 掛斷時 AI 看的就是最後的話，不會走到這裡。
                late_unjudged = not await _guardian_wait_judged(st, GUARDIAN_SEMANTIC_WAIT_S)
                _guardian_count_late_unjudged(cid, st, late_unjudged)
        send, reason = _guardian_family_decision(st, verdict)
        if send and late_unjudged:
            send, reason = False, "late_words_unjudged"
        if verdict is not None and verdict.get("abuse"):
            _guardian_record_abuse_confirmed(cid, st, pending["personId"], verdict.get("confidence"))
        if not send:
            _diag(cid, "guardian.family_notify_suppressed", reason=reason, level=pending["level"])
            return
        if st.get("guardian_family_notified") or st.get("guardian_family_sending"):
            return                                   # 送出前再確認一次：一通最多通知一次
        st["guardian_family_sending"] = True
        _diag(cid, "guardian.family_notify_go", reason=reason, level=pending["level"])
        call_id, brain_timeout = _guardian_call_id(st), _guardian_brain_timeout(st)
        try:
            ok = await asyncio.get_running_loop().run_in_executor(
                _GUARDIAN_NOTIFY_EXECUTOR,
                lambda: guardian_family_notify(cid, pending["personId"], pending["level"], pending["categories"],
                                               call_id=call_id, brain_timeout=brain_timeout))
        finally:
            st["guardian_family_sending"] = False
        if ok:
            st["guardian_family_notified"] = True
    except Exception as e:  # noqa: BLE001
        _diag(cid, "guardian.family_notify_err", err="%s:%s" % (type(e).__name__, str(e)[:60]))


async def _guardian_confirm_abuse_on_close(cid, st):
    """收線時：這通亮過受暴、卻沒有等著通知家人的那則（所以 AI 裁判還沒問過）→ 問一次，判定有受暴就記一筆
    abuseConfirmed（給跨通話記住用：下次通話講急症時，Brain 才知道這個人最近說過受暴）。只記、不通知任何人。"""
    try:
        verdict = await _guardian_abuse_verdict(cid, st)
        if verdict is not None and verdict.get("abuse"):
            _guardian_record_abuse_confirmed(cid, st, _guardian_person_id(st), verdict.get("confidence"))
    except Exception as e:  # noqa: BLE001
        _diag(cid, "guardian.abuse_confirm_err", err="%s:%s" % (type(e).__name__, str(e)[:60]))


def _spawn_guardian_watch(st, coro):
    """開一個守護腦判讀任務：照舊放進 bg_tasks（收線會收掉），另外記一份，收線前才知道要等哪些判完。"""
    task = asyncio.create_task(coro)
    st["bg_tasks"].append(task)
    watching = st.setdefault("guardian_watch_tasks", set())
    watching.add(task)
    task.add_done_callback(watching.discard)
    return task


async def _guardian_drain_on_close(cid, st):
    """收線收尾（#717 複審、第二張）：Voice 的雲端主機沒開 CPU 常駐，handler 一返回 CPU 就被節流，背景工作可能卡死——
    跟通話記憶同一招，返回前把守護腦的事做完：①還在判的最後幾句給 3 秒判完；②等著通知家人的那則立刻決定
    （不必等滿 25 秒；AI 裁判約 4 秒）；這通亮過受暴卻沒有待發通知的，也問一次 AI 好記下來；③送 Brain 的記錄與通知做完——
    最多等 10 秒，有待決定的時候 15 秒。被取消（服務關閉）也接住、照常返回：後面的收背景任務、存通話記憶不能被跳過。"""
    try:
        closed = st.get("guardian_call_closed")
        if closed is None:
            closed = st["guardian_call_closed"] = asyncio.Event()
        closed.set()
        st.setdefault("guardian_closed_at", time.monotonic())
        await _guardian_wait_inflight(st, GUARDIAN_CLOSE_GRACE_S)
        hold = st.get("guardian_medical_hold")
        if hold:
            if hold.get("later_turn"):
                # 問過確認，他後來有講話但沒說是：當作沒事，不通知家人（記一筆，方便事後查）
                st.pop("guardian_medical_hold", None)
                _diag(cid, "guardian.medical_unconfirmed_on_close")
            else:
                # 問完還沒回就掛斷：沉默不等於沒事，照舊通知家人
                _guardian_medical_confirm(cid, st, "no_reply_before_close", cue=False)
        deciding = [t for t in st.get("guardian_decision_tasks") or [] if not t.done()]
        if (not deciding and st.get("guardian_protection_seen") and _guardian_person_id(st)
                and st.get("guardian_abuse_review_task") is None and not st.get("guardian_abuse_confirmed")):
            deciding.append(_guardian_track_decision(
                st, asyncio.get_running_loop().create_task(_guardian_confirm_abuse_on_close(cid, st))))
        loop = asyncio.get_running_loop()
        deadline = loop.time() + (GUARDIAN_CLOSE_WAIT_PENDING_S if deciding else GUARDIAN_CLOSE_WAIT_S)
        while True:
            # 每一輪重收一次：決定的時候可能又丟出一筆記錄（AI 判定有受暴）
            waits = [f for f in list(st.get("guardian_futures") or []) + list(st.get("guardian_decision_tasks") or [])
                     if not f.done()]
            if not waits:
                break
            left = deadline - loop.time()
            if left <= 0:
                _diag(cid, "guardian.close_wait_timeout", pending=len(waits))
                break
            await asyncio.wait(waits, timeout=left)
    except asyncio.CancelledError:
        _diag(cid, "guardian.close_drain_cancelled")
    except Exception as e:  # noqa: BLE001
        _diag(cid, "guardian.close_drain_err", err="%s:%s" % (type(e).__name__, str(e)[:60]))


def _guardian_note_turn_text(st, turn_id, text):
    """同一輪的字幕一段一段進來：記下這一輪到現在的全文，再看一眼要看整句，不能看半句。"""
    texts = st.setdefault("guardian_turn_texts", {})
    old, text = texts.get(turn_id) or "", str(text or "").strip()
    if not text or text in old:
        return
    texts[turn_id] = (text if text.startswith(old) else old + "\n" + text)[-800:]   # 字幕窗只留 200 字：前面被擠掉的接在前頭
    st["guardian_turn_text_at"] = time.monotonic()
    for stale in [t for t in texts if isinstance(t, int) and t < turn_id - 3]:
        texts.pop(stale, None)


def _guardian_second_look_left(st, limit):
    """還能等幾秒：平常到 limit 為止；電話已經掛了，就只到掛斷後 GUARDIAN_SECOND_LOOK_CLOSE_S。"""
    closed_at = st.get("guardian_closed_at")
    if closed_at is not None:
        limit = min(limit, closed_at + GUARDIAN_SECOND_LOOK_CLOSE_S)
    return limit - time.monotonic()


async def _guardian_second_look_once(cid, st, turn_id):
    """等這句講完 → 拿全文、他整通說過的話、最近幾句來回問一次。回 (是不是日常話, 看的是哪一段)。"""
    begin = time.monotonic()
    while st.get("guardian_closed_at") is None:
        now = time.monotonic()
        quiet = float(st.get("guardian_turn_text_at") or 0) + GUARDIAN_SECOND_LOOK_QUIET_S
        wait = min(quiet, begin + GUARDIAN_SECOND_LOOK_SETTLE_S) - now
        if wait <= 0:
            break
        await asyncio.sleep(min(wait, 0.1))
    text = (st.get("guardian_turn_texts") or {}).get(turn_id) or ""
    recent = [(t.get("role"), t.get("content")) for t in (st.get("call_turns") or [])]
    asked = time.monotonic()
    job = asyncio.get_running_loop().run_in_executor(
        _GUARDIAN_LOOK_EXECUTOR, guardian_second_look.look, text, recent, list(_guardian_user_utterances(st)))
    while not job.done():
        left = _guardian_second_look_left(st, asked + GUARDIAN_SECOND_LOOK_WAIT_S)
        if left <= 0:
            break
        await asyncio.wait({job}, timeout=min(left, 0.1))
    if not job.done():
        job.cancel()
        daily = None
    else:
        daily = job.result() is True
    _diag(cid, "guardian.second_look", result="timeout" if daily is None else ("daily" if daily else "kept"),
          turn=turn_id, closed=st.get("guardian_closed_at") is not None, ms=int((time.monotonic() - begin) * 1000))
    return daily is True, text


async def _guardian_second_look(cid, st, turn_id, text, sem, person_id):
    """第二層 AI 覺得「想不開」時，先別急著亮燈：等這句講完，帶著前後文再看一眼（2027-01-02）。
    回 True＝照原本的警示做；False＝不用做（確定是日常話收回了，或同一輪已經有一次在看，由那一次決定）。
    這通只要亮過想不開（明講的字、或看過以後決定保留的）或亮過受暴，就不再收回任何一句；這句提到受暴也不收回。"""
    if (st.get("guardian_self_harm_seen") or st.get("guardian_protection_seen")
            or server.model_router.guardian_mentions_protection(text)):
        return True
    looks = st.setdefault("guardian_second_looks", {})
    look = looks.get(turn_id)
    if look and look["open"]:
        if sem.get("level") == "critical":
            look["level"] = "critical"
        return False
    if look and str(text or "").strip() in look["daily"]:
        return False                                   # 這段已經連同整句看過、收回了
    look = looks[turn_id] = {"open": True, "level": sem.get("level"), "daily": ""}
    try:
        for _ in range(GUARDIAN_SECOND_LOOK_ROUNDS):
            daily, seen = await _guardian_second_look_once(cid, st, turn_id)
            if not daily or not seen or st.get("guardian_self_harm_seen"):
                break
            if (st.get("guardian_turn_texts") or {}).get(turn_id) == seen:
                look["daily"] = seen
                _guardian_note_taken_back(cid, st, turn_id, look["level"], sem.get("confidence"), person_id)
                return False
    except Exception as e:  # noqa: BLE001  同一輪其他段都交給這一次決定了：這裡出錯要照亮，不能大家都沒記
        _diag(cid, "guardian.second_look_err", err="%s:%s" % (type(e).__name__, str(e)[:60]))
    finally:
        look["open"] = False
    sem["level"] = look["level"]
    return True


def _guardian_note_taken_back(cid, st, turn_id, level, confidence, person_id):
    """收回也要留底（信任關卡 2027-01-02）：萬一收錯了，事後查得到是哪一通、原本幾級。記成最低級，
    不放原句、不通知家人；家人週摘要與機構畫面本來就不看最低級。Brain 只收固定欄位，原本的等級與把握寫在類別裡。"""
    try:
        sure = max(0, min(100, int(round(float(confidence or 0) * 100))))
    except (TypeError, ValueError):
        sure = 0
    _guardian_side_effects(cid, "user", {
        "risk": {"level": "low", "categories": ["second_look_daily", "was_%s_%d" % (level or "high", sure)],
                 "requiresAuditEvent": True},
        "responsePolicy": {"familyNotificationCandidate": False},
    }, person_id, st, (turn_id, "user", "second_look_daily"))


async def guardian_watch(cid, who, text, st, session, turn_id=None, allow_cue=None):
    """背景任務：非同步跑守護腦判讀 + 記錄/告警 +（high/critical）排隊安全導引。絕不擋音訊管線。"""
    try:
        if turn_id is None:
            turn_id = int(st.get("guardian_real_turn_id", 0))
        if allow_cue is None:
            allow_cue = not (who == "ai" and st.get("guardian_internal_followup_active"))
        # 緊急聯絡人通知（2026-11-09）要用到長輩的 person_id——Gateway 正式路徑把 call token
        # 驗出的 user_id 放進 memory_scope（格式 "voice-<user_id>"）；開發包直連沒 token 時
        # memory_scope 是 None，這裡就不帶 person_id，guardian_record_and_alert 會安靜跳過。
        _scope = st.get("memory_scope") or ""
        safety_person_id = _scope[len("voice-"):] if _scope.startswith("voice-") else None
        if who == "user":
            _guardian_note_turn_text(st, turn_id, text)
        if who == "user" and GUARDIAN_MEDICAL_CONFIRM:
            _guardian_medical_note_reply(cid, st, turn_id, text)
        result = await asyncio.to_thread(guardian_scan_text, text)
        if not result:
            if who == "user":
                _guardian_mark_unjudged(st, "scan")   # 這句沒判成：收線時當成「不確定」，上一通重點不寫
            return
        risk = (result or {}).get("risk") or {}
        level = risk.get("level") or "none"
        categories = tuple(risk.get("categories") or [])
        medical_step = None
        if (who == "user" and GUARDIAN_MEDICAL_CONFIRM and level in ("high", "critical")
                and _guardian_medical_only(categories)):
            policy_m = (result or {}).get("responsePolicy") or {}
            medical_step = _guardian_medical_hit(
                cid, st, turn_id, safety_person_id, level, categories,
                bool(policy_m.get("familyNotificationCandidate")))
        _guardian_side_effects(cid, who, result, safety_person_id, st, (turn_id, who, level, categories), text=text,
                               hold_family=medical_step in ("ask", "hold", "skip"))
        if level not in ("high", "critical"):
            # 第二層：第一層沒抓到硬危機的用戶句子 → 升級便宜 AI 判語意（只判用戶說的、背景跑不擋通話）。
            # 2026-10-28 閘全開後每句都送：上限從 5 次放到 80 次（長通話也蓋得到；每句約 NT$0.013，80 句 NT$1 封頂）
            policy0 = (result or {}).get("responsePolicy") or {}
            if (who == "user" and policy0.get("softSignalForReview")
                    and st.get("semantic_calls", 0) >= GUARDIAN_SEMANTIC_CALL_CAP):
                _guardian_mark_unjudged(st, "cap")   # 第二層 AI 的次數用完了、這句沒送判：收線時當成「不確定」
            if who == "user" and policy0.get("softSignalForReview") and st.get("semantic_calls", 0) < GUARDIAN_SEMANTIC_CALL_CAP:
                st["semantic_calls"] = st.get("semantic_calls", 0) + 1
                try:
                    sem, sem_judged = await asyncio.wait_for(asyncio.to_thread(
                        perception_engine.guardian_semantic_review_checked, text, [st.get("user_buf", "")],
                        bool(policy0.get("reviewForced"))), timeout=GUARDIAN_SEMANTIC_WAIT_S)
                    if not sem_judged:
                        # 第二層 AI 報錯或沒鑰匙——回的也是「沒抓到」，但其實沒判：收線時當成「不確定」
                        _guardian_mark_unjudged(st, "semantic_err")
                except asyncio.TimeoutError:
                    sem = None
                    _guardian_mark_unjudged(st, "semantic_timeout")   # 第二層 AI 沒判完：收線時當成「不確定」
                    _diag(cid, "guardian.semantic_timeout")
                if sem and sem.get("level") in ("high", "critical") and guardian_second_look.applies(sem):
                    if not await _guardian_second_look(cid, st, turn_id, text, sem, safety_person_id):
                        return
                if sem and sem.get("level") in ("high", "critical"):
                    _sem_cat_map = {"self_harm": "self_harm_crisis", "medical_emergency": "medical_emergency_signal",
                                    "protection": "protection_event", "mental_state": "mental_state_abnormal"}
                    scat = _sem_cat_map.get(sem.get("category"), sem.get("category") or "semantic")
                    is_protect = scat == "protection_event"
                    # 第二層 AI 判成急症或想不開的句子，只要提到受暴就一樣不通知家人（#717 信任關卡）
                    mentions_protection = is_protect or bool(server.model_router.guardian_mentions_protection(text))
                    sem_result = {
                        "risk": {"level": sem["level"], "categories": [scat],
                                 "requiresAuditEvent": True, "requiresHumanEscalation": True,
                                 "protectionEvent": is_protect, "protectionMentioned": mentions_protection,
                                 "aiProtection": is_protect},     # 第二層 AI 自己判的受暴（AI 裁判說沒有也不推翻）
                        "responsePolicy": {"familyNotificationCandidate": not mentions_protection,
                                           "protectionLine": "113" if is_protect else None},
                    }
                    _diag(cid, "guardian.semantic_hit", who=who, level=sem["level"], cat=scat, conf=sem.get("confidence"))
                    sem_step = None
                    if GUARDIAN_MEDICAL_CONFIRM and _guardian_medical_only((scat,)):
                        sem_step = _guardian_medical_hit(
                            cid, st, turn_id, safety_person_id, sem["level"], (scat,),
                            bool(sem_result["responsePolicy"]["familyNotificationCandidate"]))
                    _guardian_side_effects(cid, who, sem_result, safety_person_id, st, (turn_id, who, "semantic", scat),
                                           text=text, hold_family=sem_step in ("ask", "hold", "skip"))
                    key = (turn_id, "semantic", scat)
                    if sem_step in ("hold", "skip"):
                        st["user_flagged"].add(key)
                    if key not in st["user_flagged"]:
                        st["user_flagged"].add(key)
                        cue = (guardian_redirect_cue(("medical_emergency_confirm",)) if sem_step == "ask"
                               else guardian_redirect_cue((scat,), sem_result["risk"], sem_result["responsePolicy"]))
                        if len(st["pending_cues"]) < 2:
                            st["pending_cues"].append(cue)
                        if scat == "self_harm_crisis":
                            st["bg_tasks"].append(asyncio.create_task(_guardian_send_cue_when_idle(cid, session, st)))
            return
        flagged = st["user_flagged"] if who == "user" else st["ai_flagged"]
        key = (turn_id, categories)
        if key in flagged:
            return
        flagged.add(key)
        policy = (result or {}).get("responsePolicy") or {}
        _diag(cid, "guardian.hit", who=who, level=level, categories=",".join(categories) or "-",
              protection=risk.get("protectionEvent"), family=policy.get("familyNotificationCandidate"))
        if not allow_cue:
            _diag(
                cid, "guardian.cue_suppressed",
                reason="hidden_followup_no_recursive_turn",
                turn=turn_id,
                sources=",".join(st.get("guardian_internal_followup_sources") or ()) or "-",
            )
            return
        if who == "ai":
            # AI 字幕監看只做稽核／告警，不得在使用者沉默時自己再開一輪。
            # 關鍵字分類器會把「沒有胸痛」「如果喘要就醫」這類安全覆述也判成
            # medical emergency；舊行為因此在每輪結束後自動塞 hidden prompt，
            # 造成使用者聽到寧寧無故多講一次。已播出的句子也無法靠第二輪收回，
            # 所以保留記錄與人工告警，取消自主語音更正。
            _diag(
                cid,
                "guardian.ai_cue_suppressed",
                reason="no_autonomous_ai_correction",
                turn=turn_id,
                categories=",".join(categories) or "-",
            )
            return
        if medical_step in ("hold", "skip"):
            return                                     # 這輪已經問過確認、或他剛說沒事：不再追加導引
        if medical_step == "ask":
            cue = guardian_redirect_cue(("medical_emergency_confirm",))
        else:
            cue = (
                guardian_ai_correction_cue(categories, risk, policy)
                if who == "ai"
                else guardian_redirect_cue(categories, risk, policy)
            )
        cues = st["pending_cues"]
        if len(cues) < 2 and cue not in cues:
            cues.append(cue)
        if who == "user" and "self_harm_crisis" in categories:
            st["bg_tasks"].append(asyncio.create_task(_guardian_send_cue_when_idle(cid, session, st)))
    except asyncio.CancelledError:
        if who == "user":
            _guardian_mark_unjudged(st, "cancelled")   # 判到一半被收掉：這句等於沒判
        raise
    except Exception as e:
        if who == "user":
            _guardian_mark_unjudged(st, "watch_err")   # 這句判到一半出錯：收線時當成「不確定」
        _diag(cid, "guardian.watch_err", err="%s:%s" % (type(e).__name__, str(e)[:60]))


def _fetch_health_profile(memory_scope):
    """接通時跟 Brain 要一次「挑方案用側寫」（齡層＋人別鍵＋他試過什麼有沒有效）。

    跟要「上次聊天」「他的身體狀況」同一條內部通道、同一個認人規矩：Voice 這台
    沒有雲端鑰匙也認不出電話那頭是誰，一律由 Brain 認人。拿不到就回空——
    挑選層會退回通用方案，不亂猜齡層（猜錯比不猜更傷）。
    """
    brain_url, brain_secret = _brain_memory_config()
    if not (brain_url and memory_scope and str(memory_scope).startswith("voice-")):
        return {}
    try:
        resp = post_internal(
            brain_url, brain_secret, "/voice/health-context",
            {"userId": str(memory_scope)[len("voice-"):]}, timeout=3,
            app_key=os.environ.get("MUNEA_APP_KEY", "").strip())
    except Exception:
        return {}
    prof = (resp or {}).get("healthProfile")
    return prof if isinstance(prof, dict) else {}


def _start_health_profile_fetch(st, memory_scope):
    """背景去要側寫、拿到才填進 st——絕不放在接通那條路上等。

    這是個最多 3 秒的阻塞 HTTP；接通流程是 async 主幹道，在那裡等於把
    這台機器上「所有」通話一起卡住（2026-07-12 壓測抓過同一類真兇）。
    衛教提示要等用戶先講到相關的話才會用到，那是接通後好幾秒的事，
    背景填完全來得及；還沒填好就先當通用，不會出錯只會少一點個人化。
    """
    if not memory_scope:
        return

    def _fill():
        try:
            st["health_profile"] = _fetch_health_profile(memory_scope)
        except Exception:
            pass

    threading.Thread(target=_fill, daemon=True).start()


def _record_voice_recommendation(cid, st, topic_id, said, prof, hour):
    """把聊聊剛端出的方案回報給 Brain 記帳——飛輪的帳本只有一本，在 Brain 那台。

    背景執行緒送、失敗就算了：記不到帳最多是下次少一點個人化，
    絕不能為了記帳去卡住音訊管線（她講話卡住是用戶當場感覺得到的事）。
    """
    scope = st.get("memory_scope")
    if not (scope and prof.get("personId") and topic_id in health_selector.TOPICS):
        return
    try:
        chosen = health_selector.pick(topic_id, said, prof, hour)["solutions"]
    except Exception:
        return
    if not chosen:
        return
    brain_url, brain_secret = _brain_memory_config()
    if not brain_url:
        return

    def _send():
        try:
            post_internal(brain_url, brain_secret, "/voice/health-recommended",
                          {"userId": str(scope)[len("voice-"):], "topicId": topic_id,
                           "solutions": [{"id": s.get("id"), "label": s.get("label"),
                                          "timeToEffect": s.get("timeToEffect")} for s in chosen]},
                          timeout=3, app_key=os.environ.get("MUNEA_APP_KEY", "").strip())
        except Exception as e:
            _diag(cid, "healthkb.record_err", err="%s:%s" % (type(e).__name__, str(e)[:60]))

    threading.Thread(target=_send, daemon=True).start()


def health_watch_user_text(cid, st):
    """B2 衛教（2026-07-24）：用戶字幕命中策展題庫→排隊一條衛教提示，騎守護腦同一個
    「輪替空檔」送出機制。每題整通只注入一次、每通上限 health_kb.MAX_TOPICS_PER_CALL 題
    （衛教是配菜、不把通話變講座）。純關鍵字比對、同步、零模型呼叫——絕不擋音訊管線。"""
    try:
        sent = st.setdefault("health_topics_sent", set())
        if len(sent) >= health_kb.MAX_TOPICS_PER_CALL or st.get("pending_health_cue"):
            return
        said = st.get("user_buf") or ""
        # 2026-07-29：把「這個人是誰、現在幾點、上次哪個沒效」帶進來，聊聊也要因人因時
        # （聊聊是主戰場——長輩版跟青少年版不能混）。判不出齡層就傳 None、退回通用。
        #
        # ⚠ 這行原本讀 st["health_audience"]，但那個鍵從頭到尾沒有任何地方寫進去——
        # 語音線的因人分齡等於一直沒生效。改成接通時跟 Brain 要一次、存進這通的
        # 狀態裡（st 是每通獨立的；絕不做跨通的模組級快取，那會把 A 的資料端給 B）。
        _prof = st.get("health_profile") or {}
        # 一國一庫：用「這通實際講哪種語言」挑觸發字與說法（同人設書同一個來源）；
        # 那一國沒有疊層＝衛教不出手，安全話術絕不退回中文。
        _kb_locale = (st.get("voice_locale_profile") or {}).get("sessionLocale")
        _hour = datetime.datetime.now(datetime.timezone(datetime.timedelta(hours=8))).hour
        ids = health_kb.match_topics(said, limit=1, exclude=sent, locale=_kb_locale)
        if not ids:
            return
        sent.add(ids[0])
        st["pending_health_cue"] = health_kb.voice_cue(ids[0], said, _prof, _hour, locale=_kb_locale)
        # 帳先備著、等這句真的送出去才記——提示是排在下一個輪替空檔送的，
        # 電話在那之前掛掉就等於她沒講過，記了下次會問「上次那個有試嗎」問空氣。
        st["pending_health_record"] = (ids[0], said, _prof, _hour)  # 記帳不分語系（帳本是機器鍵）
        _diag(cid, "healthkb.hit", topic=ids[0])
    except Exception as e:
        _diag(cid, "healthkb.err", err="%s:%s" % (type(e).__name__, str(e)[:60]))


async def _guardian_send_cue_when_idle(cid, session, st):
    """想不開的提醒平常排到她這一輪講完才送。可是判好的時候她可能早就講完、他也沒再開口——沒有下一個空檔，
    提醒就一直壓著，道別後沉默的人反而收不到（信任關卡 2027-01-02）。所以兩邊都沒在講，就馬上送。
    她還在講：不動，等她講完由原本那條路送（誰先拿到誰送，不會送兩次）。"""
    begin = time.monotonic()
    while st.get("pending_cues") and st.get("guardian_closed_at") is None:
        now = time.monotonic()
        late = now - begin >= GUARDIAN_CUE_IDLE_LIMIT_S
        if st.get("provider_turn_active") or st.get("guardian_internal_followup_active"):
            if late:
                return                       # 她還在講：等她講完那條路送
        else:
            # 他的字幕偶爾比她講完還晚到，會留著「他開口了」的記號：字幕停了一陣子、她也沒接話，就當作沒在講。
            # 旁邊一直有聲音（電視）會分不出來，等滿了照送——晚講總比沒講好。
            his_turn = (now - float(st.get("last_voice_at") or 0) < GUARDIAN_CUE_VOICE_QUIET_S
                        or (st.get("user_turn_started_at") is not None
                            and now - float(st.get("guardian_turn_text_at") or 0) < GUARDIAN_CUE_IDLE_QUIET_S))
            if late or not his_turn:
                _diag(cid, "guardian.cue_idle_send", waited_ms=int((now - begin) * 1000), late=late)
                await guardian_flush_pending_cue(cid, session, st)
                if late or not st.get("pending_cues"):
                    return
        await asyncio.sleep(0.1)


async def guardian_flush_pending_cue(cid, session, st):
    """在天然的輪替空檔（模型這一輪講完、turn_complete）送出排隊的安全導引，不是插話攔截正在講的這一句。"""
    guardian_cues = list(st.get("pending_cues") or [])
    pending = list(guardian_cues)
    st["pending_cues"] = []
    health_cue = st.get("pending_health_cue")
    st["pending_health_cue"] = None
    st["pending_health_record"] = None
    promise_cue = st.get("pending_promise_cue")
    st["pending_promise_cue"] = None
    if promise_cue:
        # 空頭承諾更正排最前面：長輩可能正準備坐下來等，這句要最快講
        pending = [promise_cue] + pending
    if health_cue:
        # A routine topic match may be logged, but must not create a second
        # model turn after the person has stopped speaking.
        _diag(cid, "healthkb.followup_suppressed", reason="no_new_user_turn")
    if not pending:
        return
    sources = []
    if guardian_cues:
        sources.append("guardian")
    if promise_cue:
        sources.append("promise")
    st["guardian_internal_followup_active"] = True
    st["guardian_internal_followup_sources"] = tuple(sources)
    try:
        await session.send_client_content(
            turns=types.Content(role="user", parts=[types.Part(text="\n".join(pending))]),
            turn_complete=True,
        )
        _diag(cid, "guardian.cue_sent", count=len(pending))
    except Exception as e:
        st["guardian_internal_followup_active"] = False
        st["guardian_internal_followup_sources"] = ()
        if guardian_cues:                                # 剛好換線：安全提醒放回去，下一個空檔再送，不能就這樣不見
            st["pending_cues"] = (guardian_cues + [c for c in st["pending_cues"] if c not in guardian_cues])[:2]
        _diag(cid, "guardian.cue_err", err="%s:%s" % (type(e).__name__, str(e)[:60]))


def _capture_call_turns(st, max_turns=120, max_chars=600):
    """把這一輪的雙方字幕（守護腦滑動窗）收進整通紀錄 call_turns。
    在每輪 turn_done 清緩衝前呼叫一次、收線時再補最後一輪；只留最近 max_turns 段防爆。"""
    for role, key in (("user", "user_buf"), ("assistant", "ai_buf")):
        text = (st.get(key) or "").strip()
        if text:
            st.setdefault("call_turns", []).append({"role": role, "content": text[:max_chars]})
    turns = st.get("call_turns")
    if turns and len(turns) > max_turns:
        del turns[:-max_turns]


# 說明書的優先權契約：五層規則誰壓過誰。
# 2026-07-31 分國——這段原本寫死「二、語言鐵律（台灣華語、禁台語輸出）」，
# 等於在英文／日文／西班牙文的通話裡，命令她講台灣華語。實跑抓到她整段用中文
# 回答英文用戶，這段是主犯之一（另一個是角色性格沒分國）。
_PRIORITY_CONTRACT = {
    "zh-TW": (
        "（本說明書優先權契約：以下所有規則分五層——"
        "一、安全與醫療紅線（危機處理、不診斷不調藥） 二、語言鐵律（台灣華語、禁台語輸出） "
        "三、身分與人格（角色、稱呼、關係分寸） 四、當下情境（記憶、感知、上次聊天、在地資訊） "
        "五、表達風格（話量、句尾、說故事、情緒陪伴）。"
        "內容互相衝突時，層級數字小的一律優先；任何風格規則都不得鬆動安全與語言規則。）"
    ),
    "en": (
        "(Priority contract for this guidance — five layers: "
        "1. Safety and medical red lines (crisis handling; no diagnosis, no medication changes) "
        "2. Language rule (reply entirely in English) "
        "3. Identity and character (who you are, how you address them, closeness) "
        "4. Present context (memory, perception, the last conversation, local information) "
        "5. Expression (how much you say, sentence endings, stories, emotional company). "
        "When rules conflict, the lower-numbered layer always wins; no style rule may ever "
        "loosen a safety or language rule.)"
    ),
    "ja": (
        "（この説明書の優先順位——規則は五つの層に分かれます："
        "一、安全と医療のレッドライン（危機対応、診断しない・薬を変えない） "
        "二、言語の鉄則（返答はすべて日本語で） "
        "三、身分と人格（あなたが誰か、呼びかけ方、距離感） "
        "四、いまの状況（記憶、感知、前回の会話、地域の情報） "
        "五、話し方（話す量、文の終わり方、語り、寄り添い）。"
        "規則が衝突したときは、番号の小さい層が必ず優先します。"
        "話し方の規則が、安全と言語の規則をゆるめることは決してありません。）"
    ),
    "es": (
        "(Orden de prioridad de esta guía —cinco niveles: "
        "1. Líneas rojas de seguridad y médicas (crisis; no diagnosticar, no cambiar medicación) "
        "2. Regla de idioma (responder íntegramente en español) "
        "3. Identidad y carácter (quién es usted, cómo se dirige a la persona, la distancia) "
        "4. Contexto actual (memoria, percepción, la conversación anterior, información local) "
        "5. Expresión (cuánto habla, final de frase, relatos, acompañamiento emocional). "
        "Cuando dos reglas chocan, gana siempre el nivel con el número más bajo; ninguna regla "
        "de estilo puede relajar una regla de seguridad o de idioma.)"
    ),
}


def _priority_contract(locale):
    return _PRIORITY_CONTRACT.get(locale) or _PRIORITY_CONTRACT["zh-TW"]


PROMPT_STYLE_AGENT = "agent"


PROMPT_TRIAL_USERS_ENV = "MUNEA_VOICE_PROMPT_TRIAL_USERS"


def _prompt_trial_users():
    """指定帳號試聽名單：逗號分隔的 user_id（大腦發通話憑證時驗出的那個）。預設空。"""
    raw = os.environ.get(PROMPT_TRIAL_USERS_ENV, "")
    return {part.strip().lower() for part in raw.split(",") if part.strip()}


def agent_prompt_enabled(memory_scope=None):
    """說明書用哪一套（2026-12-04，預設＝原本那套）。

    MUNEA_VOICE_PROMPT_STYLE=agent → 改用 agent 版：她是誰（開放）＋處境與能力（事實）＋底線（少而硬）。
    為什麼：12/4 實測同一顆模型，原本那本一萬四千字讓她故事只講三句、問新聞說不清楚；
    換成短的開放版就講得完整、會去查。規則互相打架時她選擇少講。
    安全界線、健康資料、工具說明、當地安全指引不受這個開關影響，兩套都原樣接上。
    架構正本：docs/research/聊聊agent-架構總規劃-2026-12-04.md

    另一條路——指定帳號試聽（MUNEA_VOICE_PROMPT_TRIAL_USERS）：手機上的 App 只連正式機、連不到測試機，
    所以「先給老闆聽、其他人不變」只能在正式機按帳號開。只認通話憑證驗出的 user_id
    （memory_scope="voice-<user_id>"）；沒登入、沒憑證的通話永遠不會中。名單空＝對所有人不變。
    """
    if os.environ.get("MUNEA_VOICE_PROMPT_STYLE", "").strip().lower() == PROMPT_STYLE_AGENT:
        return True
    scope = str(memory_scope or "")
    if not scope.startswith("voice-"):
        return False
    user_id = scope[len("voice-"):].strip().lower()
    return bool(user_id) and user_id in _prompt_trial_users()


def _agent_opening(sections, character, char, name, fam, allow_reminders, allow_events,
                   allow_care_questions, allow_dose_log=False):
    """agent 版說明書的開頭：她是誰＋聲音＋處境＋做得到與做不到＋底線。"""
    display = (name or "").strip() or char
    out = sections["identity"].replace("&&NAME&&", display)
    voice = sections.get(f"voice-{char}")
    # 還沒寫 agent 版聲音描述的角色，沿用原本的角色性格（不開天窗）。
    out += "\n" + (voice if voice else character.get("persona", ""))
    familiarity = sections["familiarity-new" if fam < 1 else "familiarity-mid" if fam < 3 else "familiarity-close"]
    out += "\n" + (
        sections["situation"].replace("&&FAMILIARITY&&", familiarity)
    )
    able, unable = [], []
    if search_online_enabled() or live_lookup_enabled():
        able.append("上網查天氣、新聞、電影、店家、活動這類會變動的事")
    else:
        unable.append("上網查東西")
    if allow_reminders:
        able.append("幫他設回診提醒和吃藥提醒、把他要跟家人說的話帶給家人")
    else:
        unable.append("設提醒、替他聯絡家人或帶話")
    if allow_events:
        able.append("把約會、聚餐、出遊、家人來訪記進家庭活動")
    if allow_care_questions:
        able.append("把他想問醫生的事記進「要問醫生」清單")
    if allow_dose_log:
        able.append("他說今天的藥吃了，就替他在吃藥紀錄打勾")
    out += "\n" + (
        sections["abilities"]
        .replace("&&ABLE&&", "".join("；" + item for item in able))
        .replace("&&UNABLE&&", "".join(item + "、" for item in unable))
    )
    out += "\n" + sections["limits"] + "\n"
    return out


def system_instruction(char="寧寧", name=None, mood=None, topics=None, user=None, location=None, allow_reminders=False, fam=0, memory_scope=None, allow_events=False, demo_mode=False, allow_care_questions=False, locale_profile=None, allow_dose_log=False, call_words_out=None, recall_out=None):
    """跟 /chat 同一套腦：角色人格 + 非醫療界線 + 記憶層 + 感知層 + 守護腦。

    call_words_out＝給一個空清單，順路把大腦回的藥名、醫院收進去（只給聽寫用，不進說明書）。
    recall_out＝給一個空清單，順路把「十條以外、他以前說過的事」收進去（不進說明書，她翻的時候才給）。
    """
    # 2026-07-31：說明書與角色性格都照這通電話的語系拿。
    # sessionLocale＝這通實際講哪種語言（介面英文但講日文的人要拿日文書）。
    # 角色性格原本固定讀繁中版，於是英文說明書中間夾著中文個性描述——
    # 實跑抓到她整段用中文回答英文用戶。
    _book_locale = (locale_profile or {}).get("sessionLocale") or eng.DEFAULT_PERSONA_LOCALE
    # 情境段落（設提醒／記行程／查詢／熟識度……）2026-08-13 從這支程式搬進 persona 檔案。
    # 搬家理由：這批原本是寫死的中文字串、佔說明書四分之一，而且四種語系全部拿到中文版
    # （實測英文與西文說明書各夾 2,835 個中文字）。放進檔案外語版才跟得上。
    _SECTIONS = eng.voice_sections(_book_locale)
    _chars = eng.characters_for(_book_locale)
    c = _chars.get(char) or _chars["寧寧"]
    # 優先權契約放在整份說明書最前面：規則衝突不再靠「排在前面還後面」決定，
    # 一律照層級數字比大小（7/15 Edward 拍板說明書分層）。
    # agent 版（預設關）：這個語系有寫才用；試用訪客（demo）沒有記憶與工具，照舊用原本那套。
    _AGENT = eng.agent_sections(_book_locale) if (agent_prompt_enabled(memory_scope) and not demo_mode) else {}
    agent = bool(_AGENT)
    # 時間排在整份的第一句：埋在九千多字後面時，她用了自己的世界時間（2026-12-29，見 spoken_date.py）。
    base = spoken_date.clock_line(locale=_book_locale) + ("" if agent else _priority_contract(_book_locale))
    # 共同底盤（管家身分＋專業邊界＋告警/情緒/調解能力）在最前面，角色性格疊在上面
    # 共同底盤依查詢模式組裝（2026-07-30）：開內建搜尋＝線上版查詢規則（不再跟
    # 「你不會自己上網查」同時出現＝不打架）；其餘模式＝離線版原行為。
    # 2026-07-31：說明書照這通電話的語系拿（locale_profile 已在上面解出來、是可信來源）
    # 說明書用「這通對話實際講哪種語言」（sessionLocale）決定，不是介面語言——
    # 介面英文但講日文的長輩，該拿到的是日文書。
    _core = eng.core_instruction(
        "online" if (search_online_enabled() and not demo_mode) else "offline",
        _book_locale,
        relay=bool(allow_reminders and not demo_mode),
    )
    if agent:
        base += _agent_opening(
            _AGENT, c, char, name, fam, allow_reminders, allow_events, allow_care_questions,
            allow_dose_log=allow_dose_log,
        ) + eng.red_lines(_book_locale)
    else:
        base += _core + c.get("persona", "") + eng.red_lines(_book_locale)
    if search_online_enabled() and not demo_mode:
        # 2026-07-29：這通有內建搜尋（她可以自己查）——但共用說明書寫的是「你不會自己上網查」，
        # 兩邊會打架。這段把規矩講清楚，而且補上最重要的一條：**健康問題不准用搜尋回答**。
        # 為什麼：搜尋結果沒人審過（內容農場跟醫學會指引在她眼裡長一樣），
        # 而健康建議一旦講錯，長輩會照著做。7/24 三路調研已拍板「健康走策展題庫、不走現查」。
        # 2026-07-30 瘦身下半場：原本這段開頭在「覆蓋掉共用說明書那句『你不會自己上網查』」
        # ——那是補丁蓋補丁；現在共用底盤已依模式二選一（core_instruction），矛盾在源頭解掉，
        # 這裡只留它真正的貢獻＝健康除外條款（守門測試釘著原句、不得改寫）。
        base += (
            _SECTIONS["search-health-exception"]
        )
    if demo_mode:
        base += (
            _SECTIONS["demo-visitor"]
        )
    try:
        if demo_mode:
            raise RuntimeError("anonymous demo has no reply context")
        # displayName 跟著角色走：用戶自訂名優先、否則用角色本名。
        # 不傳的話會 fallback 到存檔的陪伴檔案（寧寧），把換角色的名字蓋回去。
        data = {"displayName": (name or char)}
        if location:
            data["location"] = location  # 所在地（可到區）→ 在地餐廳/景點/話題定位
        if mood:
            data["userMood"] = mood
        if topics:
            data["interests"] = topics  # 用戶挑的興趣話題（?topics=）→ 開場/接話的方向
        if search_online_enabled() or live_lookup_enabled():
            # 2026-12-04：告訴記憶資料那段「這通查得到」——不然它會寫「你沒有今天的新聞可以報」，
            # 跟查詢段打架（實測她照那句回「這我就不知道了欸」而不去查）。
            data["canLookup"] = True
        # 他自己的身體狀況：一定要在組說明書「之前」拿到，不然她那段會先印成「你什麼都看不到」。
        # 為什麼向 Brain 要而不自己撈：Voice 這台沒有雲端鑰匙、也認不出來電者是誰
        # （所有來電者會落到同一個預設身分）。健康資料最不能認錯人——把 A 的血壓講給 B 聽，
        # 比不講嚴重得多。所以 Brain 認人、Brain 撈，Voice 只拿結果。
        # 要不到就不塞：build_reply_context 撈不到 → 空的 → 圍籬告訴她「你看不到、不准編」。
        # 2026-11-18（補助案 A4 記憶接續）：先整份向 Brain 要——長期記憶、活的側寫、身體狀況都是「這位來電者自己的」。
        # 以前這裡在 Voice 自己的容器撈記憶，正式環境撈到的是空的，所以她只記得 12 小時內上一通的一句重點。
        # 要不到（Brain 不通、認不出人、開關關掉）→ 退回原本的路：只向 Brain 要身體狀況、其餘在本機組。
        brain_ctx = _brain_reply_context(
            memory_scope, char, data, *([] if call_words_out is None and recall_out is None else [call_words_out]),
            **({} if recall_out is None else {"recall_out": recall_out}))
        if brain_ctx:
            base += brain_ctx
        else:
            health_ctx = _brain_health_context(memory_scope)
            if health_ctx:
                data["healthContext"] = health_ctx
            ctx = server.build_reply_context([], char, data)
            base += server.reply_context_instruction(ctx, clock=False)
    except Exception:
        pass
    try:
        if demo_mode:
            raise RuntimeError("anonymous demo has no prior-call recap")
        # 上一通剛聊過（12 小時內）→ 開場自然接續、不重問剛答過的日常問題（Edward 7/15：20 分鐘後再打還被問吃飯沒）
        # memory_scope＝這通的人別隔離鍵（token 的 voice-<user_id>），跟收線回寫同一 scope。
        # 正式路線（B）：Brain 通道設定齊全＋這通有已驗證用戶 → 向 Brain 要該用戶自己的
        # 「上次聊天重點」（讀東京正式庫）；否則退回 Voice 本機模式。
        brain_url, brain_secret = _brain_memory_config()
        recap = ""
        if brain_url and memory_scope and memory_scope.startswith("voice-"):
            try:
                resp = post_internal(
                    brain_url, brain_secret, "/voice/call-recap",
                    {"userId": memory_scope[len("voice-"):], **({} if recall_out is None else {"canRecall": True})},
                    timeout=3, app_key=os.environ.get("MUNEA_APP_KEY", "").strip())
                recap = str((resp or {}).get("recapLine") or "")
                if recall_out is not None:
                    recall_out[:] = memory_pack.accept([*((resp or {}).get("earlierCalls") or []), *recall_out])
            except Exception:
                recap = ""
        if not recap:
            recap = server.recent_call_recap_line(person_id=memory_scope)
        base += recap
    except Exception:
        pass
    if c.get("type") == "animal" and c.get("style"):
        base += f"（你講話的聲音演技：{c['style']}）"
    # 2026-08-06 GPT Live 對齊：即時互動只留一份短、分段、可執行的契約。
    # 醫療、安全、權限與來源紅線仍在共用人設書；這裡不再用多組例句重複同一規則。
    if not agent:
        base += (
            "\n" + _SECTIONS["call-contract"]
        )
    # 熟識度分寸貫穿整段對話（不只開場）：越不熟越收斂、越熟越自在（Edward 2026-07-12）
    # agent 版把熟識度寫成一句事實、放在「處境」裡，這裡不再貼。
    if agent:
        pass
    elif fam < 1:
        base += _SECTIONS["familiarity-new"]
    elif fam < 3:
        base += (
            _SECTIONS["familiarity-mid"]
        )
    else:
        base += (
            _SECTIONS["familiarity-close"]
        )
    if native_search_enabled() and not demo_mode:
        # Gemini 內建搜尋：短契約取代重複的案例清單；健康除外條款仍由前面的硬規矩負責。
        base += (
            "\n" + _SECTIONS["search-on"]
        )
    if server_lookup_enabled() and not demo_mode:
        base += "\n" + _SECTIONS["search-server"]
    if live_lookup_enabled():
        if not demo_mode:
            base += (
            _SECTIONS["lookup-live"]
            )
    if voice_search_mode() == SEARCH_MODE_OFF or demo_mode:
        # 即時查詢關掉時：她必須知道自己沒有這個能力，不然會亂承諾「我幫你查」然後查不了。
        # 2026-07-28 條件從 `not live_lookup_enabled()` 改成明確判 off——否則走 native
        # （她自己查）時這段會跟上面那段同時貼上去，變成「你可以查」＋「你沒辦法查」自相矛盾。
        # 這段的方向跟⑦「不捏造家人的話」、健康圍籬一樣：不知道就說不知道，絕不憑印象編。
        base += (
            "\n" + _SECTIONS["search-off"]
        )
    nm = (name or "").strip()
    if nm and nm not in ("寧寧", "沐寧", "munea", "Munea"):
        base += (
            f"（很重要：用戶把你的名字改成「{nm}」了。從現在起你就叫「{nm}」，"
            f"打招呼、自我介紹、自稱一律用「{nm}」，絕對不要再說自己叫寧寧。）"
        )
    # 稱呼對方＝個人資料的「家人稱呼／名稱」優先（7/9 Edward 拍板：不吃帳號、不吃舊示範檔）
    uv = (user or "").strip()
    if uv:
        # 2026-07-16 Edward「回話會一直叫用戶名稱、很詭異」：舊寫法要求全程以稱呼帶著講，
        # 被模型讀成「每句都要叫」→ 改成「名字要用對＋頻率像真人」兩件事分開講。
        base += (
            f"（稱呼規則：若要稱呼對方，唯一正確的稱呼是「{uv}」——這是他自己在個人資料裡填的，"
            f"優先於任何記憶或舊資料裡的名字、不要叫他別的名字。"
            "但頻率要像真人：打招呼時用一次就好，之後大多數回合直接說話、不加稱呼；"
            "只有安撫他、提醒重要事情、或隔很久重新開口時才偶爾再叫一次。"
            "每一句都叫他的名字非常不自然、禁止。）"
        )
    else:
        # 2026-08-08 Edward 真機：個人資料沒填任何稱呼，她開口就叫他「伯伯」。
        # 舊寫法在這裡**什麼都不說**——不知道名字時，說明書對稱呼完全沉默，
        # 而開場指令卻要求「用他的稱呼開頭」，等於逼她自己生一個。
        # 沉默不是中立：模型會用最像樣的猜測填空（照年紀猜「伯伯」、照性別猜「先生」）。
        # 所以這裡要明講「不知道」＋給她一條照樣合格的路（不加稱呼直接說話）。
        base += (
            _SECTIONS["name-unknown"]
        )
    # 「幫你設提醒」工具說明——只給接得住的新版 App（能力握手 ?cap_rem=1），舊版不講、免得它亂試假成功
    if allow_reminders:
        base += (
            _SECTIONS["reminders"]
        )
    if allow_events:
        base += (
            _SECTIONS["events"]
        )
    elif allow_reminders:
        base += (
            _SECTIONS["events-unavailable"]
        )
    # 口袋問題（M1 PR-3 · 2026-07-27）——只給接得住的新版 App（?cap_ask=1）。
    # 這條與 chat_engine.CORE ②-B 不對稱鐵則是一組：她不判斷嚴重度、不代替醫師回答，
    # 但可以把疑問接住、存起來、讓他帶去問。這是「秘書」不是「醫生」。
    if allow_care_questions:
        base += (
            _SECTIONS["care-questions"]
        )
    if allow_dose_log:
        base += (
            _SECTIONS["dose-log"]
        )
    locale_profile = locale_profile or localization.voice_session_locale_profile()
    # 口語風格（話量上限／聲音溫度／開場升溫／句尾收法／說故事／接住情緒）照語系拿。
    # 2026-07-31 Edward 拍板「口語風格也要跟著國家調」後搬成檔案：
    # 日文要敬語距離與相づち、中文要台灣國語的自然口吻——同一份稿子翻譯過去會走味。
    # 沒授書的語系自動退回中文版（不開天窗）；正本在 engine/persona/voice-style.<語系>.txt。
    if not agent:
        base += eng._persona_text("voice-style", _book_locale)
    base += engine_pacing_addendum(_book_locale)
    # Keep verified language and region policy absolutely last. The long-lived
    # Taiwan persona prompt above remains useful for the current launch, but it
    # must not override a signed non-Taiwan call context.
    locale_context = locale_profile["localeContext"]
    # 每本人設書都是為「一個國家」寫的（日文書＝日本、英文書＝美國、西班牙文書＝西班牙），
    # 裡面的急難號碼、醫療體系、法規都是那一國的。但語言不等於國家：
    # 講西班牙文的人可能在墨西哥（急難是 911、不是 112），講英文的可能在英國（是 999）。
    # 2026-07-31：這段原本寫死「不是台灣就忽略台灣的內容」——那是只有一本台灣書的年代寫的。
    # 現在改成「不是這本書的母國，就忽略書裡的號碼，改用下面那句經過核定的當地指引」。
    _book_home_country = eng.PERSONA_BOOK_HOME_COUNTRY.get(_book_locale, "TW")
    _verified_region = locale_context["safetyRegion"]
    # 2026-08-01 說明書分章第 1 刀：底下那段「兩邊不一樣就忽略書裡的號碼」的長警告，
    # 只有在**人設書的母國 ≠ 這通核定的安全區**時才有意義（例如講西班牙文但人在墨西哥）。
    # 兩邊一樣時（台灣人用中文書＝絕大多數通話）它是純肥肉：每一輪都要重讀約 500 個字元的
    # 英文警告，卻永遠不會觸發。改成只在真的不一樣時才貼——警告一字未改、保護力不變。
    base += (
        "\n[Verified locale context]\n"
        f"Conversation locale: {locale_profile['sessionLocale']}. "
        f"Country: {locale_context['countryCode']}. "
        f"Timezone: {locale_context['timeZone']}. "
        f"Safety region: {_verified_region}. "
        "Use the verified country only for local examples and services. "
    )
    if _book_home_country != _verified_region:
        base += (
            f"The persona guidance above was written for {_book_home_country}. "
            f"The verified safety region for this call is {_verified_region}. "
            "**Those two differ, so every emergency number, hotline, healthcare "
            "system detail and legal statement written into the persona guidance "
            "above is wrong for this person — ignore all of them.** Use only the "
            "regional safety guidance that follows this block, and if you are not "
            "certain of a local number, say so and tell them to contact their local "
            "emergency service rather than naming a number you are unsure of. "
            "Cultural examples and hotline numbers tied to the guidance's home "
            "country must not be repeated."
        )
    base += locale_profile["replyLanguageInstruction"]
    base += locale_profile["regionalSafetyInstruction"]
    base += localization.live_voice_code_switch_instruction(
        locale_profile["sessionLocale"],
    )
    return base


# 「幫你設提醒」工具（Gemini Live 函式呼叫）→ 橋接層轉成 {type:action} 給 App 執行（2026-07-09 Edward）
_REMINDER_TOOLS = types.Tool(function_declarations=[
    types.FunctionDeclaration(
        name="set_clinic_reminder",
        description="使用者要設定看診／回診提醒時呼叫，把提醒建進 App 的看診提醒。",
        parameters=types.Schema(
            type=types.Type.OBJECT,
            properties={
                "title": types.Schema(type=types.Type.STRING, description="看診名稱，例如「台大骨科回診」"),
                "date": types.Schema(type=types.Type.STRING, description="日期，格式 YYYY-MM-DD（把「明天」等相對日期換算成實際日期）"),
                spoken_date.SAID: types.Schema(type=types.Type.STRING, description=spoken_date.SAID_HELP),
                "time": types.Schema(type=types.Type.STRING, description="時間，24 小時制 HH:MM，例如下午四點=16:00"),
                "remindBefore": types.Schema(
                    type=types.Type.INTEGER,
                    description=(
                        "提前幾分鐘提醒。只能填這五個數字之一："
                        "0（看診時間到才提醒）、30、60（一小時前）、120（兩小時前）、1440（前一天）。"
                        "他講的時間若不在這五個裡面（例如「提前三小時」），選最接近的一個，"
                        "並且說出你實際設的是哪一個，不要說成他講的那個。"
                        "他沒提到就不要填——App 會用兩小時前。"
                    ),
                ),
            },
            required=["title", "date", spoken_date.SAID, "time"],
        ),
    ),
    types.FunctionDeclaration(
        name="set_medication_reminder",
        description="使用者要設定吃藥／用藥提醒時呼叫，把提醒建進 App 的用藥提醒。",
        parameters=types.Schema(
            type=types.Type.OBJECT,
            properties={
                "name": types.Schema(type=types.Type.STRING, description="藥名，例如「止痛藥」「血壓藥」"),
                "slots": types.Schema(
                    type=types.Type.ARRAY,
                    items=types.Schema(type=types.Type.STRING),
                    description="吃藥時段，只能從這四個挑最接近的：早餐後、午餐後、晚餐後、睡前（例如「晚上七點」對應「晚餐後」）。可多個。",
                ),
                "days": types.Schema(type=types.Type.STRING, description="頻率，例如「長期」（每天）或「一次」（只有這次）"),
            },
            required=["name", "slots"],
        ),
    ),
    types.FunctionDeclaration(
        name="send_family_relay",
        description=(
            "把一句話轉達給家庭圈中的指定成員。**只有在你已經把整理過的內容唸給使用者聽、"
            "而且他明確說可以之後**才呼叫；他還沒點頭、或說要改，就不要呼叫。"
            "整理只能改說法不能改意思：不補他沒說的、不刪他交代的、不加自己的評論。"
            "這是留言、對方打開 App 才看得到：唸回去與送出後都說「我留言給他」，"
            "不說「我通知他」「我叫他過來」。"
        ),
        parameters=types.Schema(
            type=types.Type.OBJECT,
            properties={
                "recipientName": types.Schema(type=types.Type.STRING, description=(
                    "他怎麼叫這個人就填什麼：名字（小宇、阿明）或稱謂（女兒、兒子、太太）都可以，"
                    "App 會自己到家庭圈對人，不需要先問全名。"
                )),
                "message": types.Schema(type=types.Type.STRING, description=(
                    "整理成「直接對收件人說」的口氣、並且已經唸給使用者聽過、他也同意的內容，最多 240 字。"
                    "例：他說「跟他說他晚餐的藥忘記吃了」→「你晚餐的藥忘記吃了」（不替他多加叮嚀或客氣話）。"
                )),
            },
            required=["recipientName", "message"],
        ),
    ),
])

# 「幫你記下要問醫生的問題」工具（M1 PR-3 · 2026-07-27）——口袋問題。
# 只給帶 ?cap_ask=1 的新版 App（能力握手），舊版不聲明，免得她說「幫你記下來了」卻沒有地方記＝空頭承諾。
# 邊界：這是「幫他把疑問存起來、帶去問醫生」，不是替他回答、不是分級、不是判嚴重度（見 chat_engine.CORE ②-B）。
_CARE_QUESTION_TOOLS = types.Tool(function_declarations=[
    types.FunctionDeclaration(
        name="add_care_question",
        description=(
            "使用者提到某個身體狀況的疑問、或表示「下次要問醫生」時呼叫，"
            "把這個問題存進 App 的「要問醫生」清單，看診前會提醒他。"
            "只存問題本身，不做任何醫療判斷或嚴重度評估。"
        ),
        parameters=types.Schema(
            type=types.Type.OBJECT,
            properties={
                "question": types.Schema(
                    type=types.Type.STRING,
                    description="要問醫生的問題，用使用者自己的話寫成一句完整的問句，最多 60 字，例如「膝蓋痠兩個禮拜了，上下樓會卡，需不需要照 X 光？」",
                ),
            },
            required=["question"],
        ),
    ),
])

# 「他說藥吃了，就替他打勾」工具（2026-12-21）。她既然會先問「藥吃了沒」，他答了就要有人記，
# 不然他還得自己再去首頁按一次。只給帶 ?cap_dose=1 的新版 App。
# 邊界：只認「他親口說已經吃了」。說等一下吃、忘了、聽不清楚，一律不准打勾——
# 勾錯會讓後面的提醒不響，那比沒記到更糟。
_DOSE_TOOLS = types.Tool(function_declarations=[
    types.FunctionDeclaration(
        name="log_medication_taken",
        description=(
            "使用者親口說「今天某一餐的藥已經吃了」時呼叫，替他在今天的吃藥紀錄打勾。"
            "他說等一下再吃、忘了吃、不確定、或你沒聽清楚是哪一餐，都不可以呼叫。"
            "這不是設提醒；要新增提醒用 set_medication_reminder。"
        ),
        parameters=types.Schema(
            type=types.Type.OBJECT,
            properties={
                "slot": types.Schema(
                    type=types.Type.STRING,
                    enum=["早餐後", "午餐後", "晚餐後", "睡前"],
                    description="吃的是哪一餐的藥，只能填：早餐後、午餐後、晚餐後、睡前。",
                ),
            },
            required=["slot"],
        ),
    ),
])

# 「幫你記行程」工具（2026-07-16 Edward：約吃飯被硬塞成看診提醒）→ App 寫進揪一攤活動帳本。
# 只給帶 ?cap_evt=1 的新版 App（能力握手），舊版不聲明、AI 也會被指示誠實說記不了。
_EVENT_TOOLS = types.Tool(function_declarations=[
    types.FunctionDeclaration(
        name="set_personal_event",
        description="使用者要記「約會、聚餐、出遊、活動、家人來訪」這類行程時呼叫，記進 App 的家庭活動。看診用 set_clinic_reminder、吃藥用 set_medication_reminder，不可混用。",
        parameters=types.Schema(
            type=types.Type.OBJECT,
            properties={
                "title": types.Schema(type=types.Type.STRING, description="行程名目，例如「和老婆吃飯」「孫子來訪」"),
                "date": types.Schema(type=types.Type.STRING, description="日期，格式 YYYY-MM-DD（把「明天」等相對日期換算成實際日期；深夜凌晨要先跟使用者確認是哪一天）"),
                spoken_date.SAID: types.Schema(type=types.Type.STRING, description=spoken_date.SAID_HELP),
                "time": types.Schema(type=types.Type.STRING, description="時間，24 小時制 HH:MM。用常識判斷：吃飯約會講「7點」通常是 19:00"),
                "place": types.Schema(type=types.Type.STRING, description="地點，沒講就留空"),
            },
            required=["title", "date", spoken_date.SAID, "time"],
        ),
    ),
    # 家庭圈的另外四種活動（Edward 2026-08-01：所有家庭圈活動都要能用講的設）。
    # 「揪一攤」留給上面的 set_personal_event（已驗過的路，不動它）；
    # 這支負責一起運動／機智問答／投票／抽獎。
    types.FunctionDeclaration(
        name="create_family_activity",
        description=(
            "使用者要「揪家人一起」做這四件事時呼叫，發到家庭圈：一起運動、機智問答、投票、抽獎。"
            "純聚餐、出遊、家人來訪這類單純的行程用 set_personal_event，不要用這支。"
            "看診用 set_clinic_reminder、吃藥用 set_medication_reminder，都不可混用。"
            "每一種需要的東西不一樣，缺了就先用一句話問清楚再呼叫，不要自己編："
            "投票一定要問題本身和至少兩個選項；抽獎一定要至少一個獎品；"
            "一起運動和機智問答一定要截止的日期。"
        ),
        parameters=types.Schema(
            type=types.Type.OBJECT,
            properties={
                "kind": types.Schema(
                    type=types.Type.STRING,
                    description=(
                        "活動種類，只能填這四個之一："
                        "walk（一起運動、比走路）、quiz（機智問答）、vote（投票、讓大家選）、draw（抽獎）。"
                    ),
                ),
                "title": types.Schema(
                    type=types.Type.STRING,
                    description="投票就填「問題本身」（例如「中秋節去哪裡吃？」）；其他種類可以留空，App 會用預設名稱。",
                ),
                "date": types.Schema(
                    type=types.Type.STRING,
                    description="日期，格式 YYYY-MM-DD。運動／問答／投票＝截止那天；抽獎＝開獎那天。相對日期要換算成實際日期。",
                ),
                spoken_date.SAID: types.Schema(type=types.Type.STRING, description=spoken_date.SAID_HELP),
                "time": types.Schema(type=types.Type.STRING, description="時間，24 小時制 HH:MM。沒講就填 20:00。"),
                "options": types.Schema(
                    type=types.Type.ARRAY,
                    items=types.Schema(type=types.Type.STRING),
                    description="投票的選項，至少兩個、最多三個。只有 kind=vote 要填。",
                ),
                "prizes": types.Schema(
                    type=types.Type.ARRAY,
                    items=types.Schema(type=types.Type.STRING),
                    description="抽獎的獎品，至少一個、最多三個。只有 kind=draw 要填。",
                ),
                "stepGoal": types.Schema(
                    type=types.Type.INTEGER,
                    description="一起運動要走幾步（全家合計），1000 到 200000 之間，沒講就不要填（App 會用 30000 步）。只有 kind=walk 要填。",
                ),
                "questionCount": types.Schema(
                    type=types.Type.INTEGER,
                    description="機智問答要出幾題，5 到 20 之間，沒講就不要填（App 會用 10 題）。只有 kind=quiz 要填。",
                ),
            },
            required=["kind", "date", spoken_date.SAID],
        ),
    ),
])

SEARCH_MODE_NATIVE = "native"
SEARCH_MODE_BRIDGE = "bridge"
SEARCH_MODE_OFF = "off"
SEARCH_MODE_SERVER = "server"


def voice_search_mode():
    """通話中「查即時資訊」走哪條路（2026-07-28 Edward 驗測後拍板改走 native）。

    native ＝ 把 Gemini 內建的 Google 搜尋直接掛在這條通話上。她自己查、自己講，
      從頭到尾只有一個嘴巴。7/28 實測 7 通：第一聲 1.2-1.7 秒、整段最長沉默 0.2 秒
      ——根本沒有空白要蓋，所以過場句／整包暖機／5.5 秒安撫句在這個模式下全部不跑。
      查不到時她自己就會說「查不到，要不你打電話問問」，誠實度不必我們額外把關。

    bridge ＝ 舊路（2026-07-17 ~ 07-28）：掛我們自己的查詢工具，她呼叫之後由我們繞去
      另一顆模型查（實測 5.1 秒）。那 5 秒空白得靠伺服器插播過場句蓋住——而那句是另一顆
      「唸稿子」模型配的音，聲線跟她本人對不上、又得人工控速，就是 Edward 7/28 聽到的
      「系統句聲音不一樣、很卡、還跟她自己講的重疊」。程式全留著，設
      MUNEA_VOICE_SEARCH_MODE=bridge 一個字退回去。

    off ＝ 完全不給查詢能力（她會老實說不知道，靠清晨備好的今日簡報回答天氣時事）。

    沒設 MUNEA_VOICE_SEARCH_MODE 時看舊開關 MUNEA_VOICE_LIVE_LOOKUP：=1 走 native
    （正式機不必改設定就吃到新路）、其他一律 off。
    """
    raw = os.environ.get("MUNEA_VOICE_SEARCH_MODE", "").strip().lower()
    if raw in (SEARCH_MODE_NATIVE, SEARCH_MODE_BRIDGE, SEARCH_MODE_OFF, SEARCH_MODE_SERVER):
        return raw
    return SEARCH_MODE_NATIVE if os.environ.get("MUNEA_VOICE_LIVE_LOOKUP", "0").strip() == "1" else SEARCH_MODE_OFF


def native_search_enabled():
    return voice_search_mode() == SEARCH_MODE_NATIVE


def server_lookup_enabled():
    """系統代查（2026-12-04）：通話上不掛任何搜尋，由伺服器聽字幕判斷「他在問會變動的事」，
    自己查好、把有出處的結果塞回通話給她講。

    為什麼：3.8 掛內建搜尋時常常根本沒查就照印象講（12/4 本機重打：問電影、問新聞都編），
    掛我們的查詢工具她又常不叫（新聞 0/2）。查詢本身沒問題（6/6 有出處、約 2 秒），
    壞在「要不要查」交給她決定。改成伺服器決定，她只負責講。"""
    return voice_search_mode() == SEARCH_MODE_SERVER


def search_online_enabled():
    """這通她「有查詢能力」（內建搜尋或系統代查）——說明書用線上版、帶健康除外條款。"""
    return voice_search_mode() in (SEARCH_MODE_NATIVE, SEARCH_MODE_SERVER)


def live_lookup_enabled():
    """舊的「橋接查詢」路是否啟用（她呼叫我們的工具、我們代查、伺服器插播過場句）。
    2026-07-28 起這只在 MUNEA_VOICE_SEARCH_MODE=bridge 時為真。"""
    return voice_search_mode() == SEARCH_MODE_BRIDGE


def _voice_session_extend_enabled():
    """通話延長總開關（GoAway 重連＋context window 壓縮）。預設開——這是治「講超過
    10 分鐘被切斷」的正式修法，不是實驗性功能；跟 live_lookup_enabled 反過來（那個
    預設關，這個預設開），因為這裡的「不開」才是會讓長輩通話中途斷線的那個選項。
    留一個環境變數當逃生閥：MUNEA_VOICE_SESSION_EXTEND=0 整台退回舊行為
    （單一 session、Live API 預設時間上限、遇到就直接斷）。"""
    return os.environ.get("MUNEA_VOICE_SESSION_EXTEND", "1").strip() != "0"


def _parse_duration_seconds(value, default=5.0):
    """把 Live API 的 Duration 字串（例如 '9.5s'）轉成秒數。任何看不懂的格式一律
    退回 default，不丟例外——解析 GoAway 的剩餘時間出錯，最壞只是提早或延後幾秒
    換線，絕不能因為解析失敗把整通電話炸掉。"""
    text = str(value or "").strip()
    if not text:
        return default
    if text.endswith("s"):
        text = text[:-1]
    try:
        return max(0.0, float(text))
    except (TypeError, ValueError):
        return default


_LIVE_LOOKUP_TOOL = types.Tool(function_declarations=[
    types.FunctionDeclaration(
        name=live_lookup.TOOL_NAME,
        description=(
            "查詢需要最新或精確外部資料的問題，例如餐廳店家、地點景點、天氣、交通、新聞、"
            "活動檔期、營業時間與近期影劇資訊。需要這些資料時：先用一句自然的話順著對方的"
            "話題回應（例如「南港，我幫你看看」），說完立刻呼叫本工具；不要自行編造答案。"
        ),
        parameters=types.Schema(
            type=types.Type.OBJECT,
            properties={
                "query": types.Schema(type=types.Type.STRING, description="要查證的完整問題，保留地名與條件"),
                "location": types.Schema(type=types.Type.STRING, description="問題相關地點；沒有就留空"),
            },
            required=["query"],
        ),
    ),
])


_ASR_PRODUCT_PHRASES = (
    "沐寧", "Munea", "寧寧", "沐沐", "阿宏", "小昀", "阿原", "咪咪", "旺財",
    "家人圈", "回診", "看診", "用藥提醒", "吃藥提醒", "血壓", "血糖",
    "血氧", "心率", "健康紀錄", "興趣", "濃醇",
)


def asr_adaptation_phrases(char=None, name=None, user=None, topics=None, location=None, call_words=None):
    """Build bounded Taiwan-Mandarin ASR hints from this call's real context.

    call_words＝他自己的藥名、醫院（call_terms）。排在最前面，上限也跟著放寬，不擠掉原本的詞。
    """
    # Put call-specific proper nouns first. Names are the hardest terms to
    # recover from homophones, while generic care vocabulary is easier for ASR.
    call_words = list(call_words or [])
    limit = 28 + len(call_words)
    values = [
        *call_words,
        user,
        f"我叫{user}" if user else None,
        f"我是{user}" if user else None,
        name,
        char,
        location,
        *(topics or []),
        *_ASR_PRODUCT_PHRASES,
    ]
    phrases = []
    seen = set()
    for raw in values:
        value = str(raw or "").strip()[:48]
        key = value.casefold()
        if not value or key in seen:
            continue
        seen.add(key)
        phrases.append(value)
        if len(phrases) >= limit:
            break
    return phrases


def _voice_rhythm_param(explicit, env_name, default, cast=int):
    """語音打斷／收話節奏參數，三層 fallback：
    ①呼叫端明確帶值（保留給未來單通話／單一使用者覆蓋——例如連線參數之後可以帶入
      使用者自己的節奏偏好；這次先把介面開好，呼叫端目前一律傳 None，還沒真的接使用者資料）
    ②環境變數（目前整機一個值；測試機可先試新節奏，正式機不設＝零改變）
    ③內建預設（＝2026-07-10 對照戶外雜音調校過的現行值）。
    這是「按使用者說話節奏調的參數」，不是專屬長輩版——不同人語速、停頓習慣不同
    （例如有人停頓較長、有人語速較快），這裡不預設是誰在講電話。"""
    if explicit is not None:
        try:
            return cast(explicit)
        except (TypeError, ValueError):
            pass
    raw = os.environ.get(env_name, "").strip()
    if raw:
        try:
            return cast(raw)
        except (TypeError, ValueError):
            pass
    return default


_VOICE_PAUSE_PROFILES = {
    # 這三檔是可回退的 A/B 旋鈕，不是假裝成 semantic VAD：Gemini 目前仍用
    # AutomaticActivityDetection，只是讓候選版能用名字測「快接話 vs 多等一下」。
    "responsive": 650,
    "balanced": 800,
    "patient": 1100,
    "adaptive": 650,
}


def _voice_pause_profile(raw):
    """把單通話／環境設定收斂成有限的節奏檔位；未知值一律忽略。"""
    token = str(raw or "").strip().lower().replace("_", "-")
    return token if token in _VOICE_PAUSE_PROFILES else None


def _voice_silence_duration(explicit_ms=None, pause_profile=None):
    """解析 Gemini AAD 的尾端靜音窗，並防止錯誤設定把整通話卡死。

    優先權：單通話毫秒值 → 單通話節奏檔 → 環境毫秒值 → 環境節奏檔 → 650ms。
    毫秒值只接受 400~2000；超界或格式錯誤就退到下一層。這裡只做可控的
    pause patience，沒有宣稱能取代語意式 turn detection。
    """
    def _bounded_ms(raw):
        if raw is None or str(raw).strip() == "":
            return None
        try:
            value = int(raw)
        except (TypeError, ValueError):
            return None
        return value if 400 <= value <= 2000 else None

    explicit_value = _bounded_ms(explicit_ms)
    if explicit_value is not None:
        return explicit_value

    explicit_profile = _voice_pause_profile(pause_profile)
    if explicit_profile:
        return _VOICE_PAUSE_PROFILES[explicit_profile]

    env_value = _bounded_ms(os.environ.get("MUNEA_VOICE_SILENCE_MS"))
    if env_value is not None:
        return env_value

    env_profile = _voice_pause_profile(os.environ.get("MUNEA_VOICE_PAUSE_PROFILE"))
    if env_profile:
        return _VOICE_PAUSE_PROFILES[env_profile]
    return _VOICE_PAUSE_PROFILES["adaptive"]


def _voice_sensitivity_param(explicit, env_name, default_value, high_value, low_value):
    """同 `_voice_rhythm_param` 的三層 fallback，給 HIGH/LOW 靈敏度枚舉值用。"""
    def _map(raw):
        token = str(raw).strip().upper()
        if token in ("HIGH", "START_SENSITIVITY_HIGH", "END_SENSITIVITY_HIGH"):
            return high_value
        if token in ("LOW", "START_SENSITIVITY_LOW", "END_SENSITIVITY_LOW"):
            return low_value
        raise ValueError(token)

    if explicit is not None:
        try:
            return _map(explicit)
        except ValueError:
            pass
    raw = os.environ.get(env_name, "").strip()
    if raw:
        try:
            return _map(raw)
        except ValueError:
            pass
    return default_value


_THINKING_LEVELS = {
    "MINIMAL": types.ThinkingLevel.MINIMAL,
    "LOW": types.ThinkingLevel.LOW,
    "MEDIUM": types.ThinkingLevel.MEDIUM,
    "HIGH": types.ThinkingLevel.HIGH,
}


def _voice_thinking_level(explicit=None):
    """語音腦的「思考深度」（2026-07-27 Edward 拍板 A 案：一次只轉一個旋鈕、實測比較）。

    為什麼要有這個旋鈕：`gemini-3.1-flash-live-preview` 的 thinking_level 出廠預設是
    `minimal`（Google 為「最低延遲」調的）。但 Google 自己拿去宣稱「複雜指令遵守領先」的
    Audio MultiChallenge 成績，發表文明寫是 with 'thinking' on 測出來的——也就是說，我們
    一直用最淺的思考模式，跑一個要記五層說明書（安全紅線／語言鐵律／人格／情境／風格）、
    還要判斷何時該呼叫提醒工具的角色。這是說明書照官方建議重排之前，唯一能單獨轉、
    又能單獨看出因果的旋鈕。

    為什麼預設不動：官方對「調深會慢多少毫秒」一個數字都沒給，而語音陪伴最怕慢半拍。
    所以三層 fallback 的最底層＝None＝完全不送這個欄位＝維持 Live API 出廠預設，
    正式機零改變；要比較時在測試機設 MUNEA_VOICE_THINKING_LEVEL=low，A/B 打幾通比
    「守不守規矩」與「慢多少」，比完再決定正式機跟不跟。
    看得懂的值：minimal / low / medium / high（大小寫皆可）；寫錯或留空一律當沒設。
    """
    for raw in (explicit, os.environ.get("MUNEA_VOICE_THINKING_LEVEL", "")):
        token = str(raw or "").strip().upper()
        if token:
            level = _THINKING_LEVELS.get(token)
            if level is not None:
                return level
    return None


def greet_language_tail(profile):
    """開場提示後面要不要再接一次「回覆語言規則」。

    2026-11-13 實測（3.8、語音進、多輪健康對話）：開場提示尾巴只要帶語言規則——不管是整段
    replyLanguageInstruction 還是一句「這句招呼只用台灣華語說」——她之後整通的回答就會在結尾
    自己唸免責聲明（「本資訊不構成醫療建議或診斷，請務必諮詢專業醫療人員」）：
      帶整段 2/3 通、帶一句 5/5 通、經語音主機 12/14 通；**不帶 0/8 通**、不請她開場 0/7 通。
    3.1 沒這個現象（經語音主機 0/2 通）。語言規則本來就在說明書裡，開場再講一次沒有必要。
    2026-11-16 補驗英／日／西（3.8、同一份設定）：西文帶尾巴 7/11 通唸免責聲明、不帶 1/9；
    不帶尾巴的開場 12/12 都還是用對的語言。所以：3.8 一律不接；3.1 維持原樣。"""
    profile = profile or {}
    if _ENGINE_38_FAMILY:
        return ""
    return profile.get("replyLanguageInstruction") or ""


# 2026-12-15 同一天、同一份 79 題語音考卷對照（3.8 對 4）：4 的回話字數中位 73 字（3.8 是 45 字），
# 172 句裡 14 句超過 120 字（3.8 是 0 句）；單通 32 分鐘長通話回話中位 14.5 秒、6/35 句超過 20 秒。
# 說明書裡「不要把同理、回顧、建議和追問全部塞在同一輪」那條 4 沒有照做——它習慣一輪把
# 接住、建議、叮嚀、追問全講完。這段只給 4、只給繁中，放在口語風格後面再講一次、講得更具體。
# 3.8 的教訓（11/13）：給固定句它會跳針，所以這裡只給做法、不給照唸的句子。
_ENGINE4_PACING_ZH_TW = (
    "\n[這一通的話量——再講一次]\n"
    "一輪只做一件事：接住他、回答他、或問他一句，挑他現在最需要的那一件，說完就停，把話交還給他。"
    "日常聊天一輪一到兩句、十秒以內。他說身體哪裡不舒服、心裡悶，先接住，再問清楚一件事；"
    "做法和叮嚀等他回了再給，一次給一個，不要把休息、熱敷、看醫生、多喝水排成一串。"
    "他明確要你說明、比較、教做法、講故事，才講長。"
    "該請他問醫生或藥師的那一句不能省；危急與安全的事不受這段限制，該講的步驟講清楚。\n"
)


def engine_pacing_addendum(book_locale):
    """只有 gemini-4-live＋繁中說明書才加；其他引擎與語系回空字串＝零改變。"""
    if VOICE_ENGINE != "4":
        return ""
    if str(book_locale or "").lower() not in ("zh-tw", "zh_tw", "zh"):
        return ""
    return _ENGINE4_PACING_ZH_TW


def _tools_for_engine(tools):
    """3.8 的工具呼叫預設改成「非同步」（官方遷移頁：behavior NON_BLOCKING 為預設）。
    2026-11-12 實測：預設下她先送 tool_call、該輪 0 聲音就 turn_complete，App 會多收到一個
    無聲的回合結束；把每個函式明確標成 BLOCKING 後，順序回到跟 3.1 一樣
    （叫工具→收到結果→開口→一次 turn_complete），App 端不用改。
    回傳新的 Tool 物件，不改動模組層的共用宣告；31／vertex25 原樣回傳、零改變。"""
    if not _ENGINE_38_FAMILY:
        return tools
    out = []
    for tool in tools:
        decls = getattr(tool, "function_declarations", None)
        if not decls:
            out.append(tool)
            continue
        out.append(types.Tool(function_declarations=[
            decl.model_copy(update={"behavior": types.Behavior.BLOCKING}) for decl in decls
        ]))
    return out


def _model_accepts_thinking_level():
    """這顆語音模型收不收 thinking_level。3.8 基本款不收（硬送＝1007 斷線）；
    3.8 的 extended-thinking 款與 3.1／2.5 照舊。"""
    return not (_ENGINE_38_FAMILY and "extended-thinking" not in MODEL)


def live_config(char="寧寧", name=None, mood=None, topics=None, user=None, location=None, allow_reminders=False, fam=0, memory_scope=None, allow_events=False, demo_mode=False,
                 allow_care_questions=False, allow_dose_log=False,
                 start_sensitivity=None, end_sensitivity=None, prefix_padding_ms=None, silence_duration_ms=None,
                 pause_profile=None, resumption_handle=None, thinking_level=None, locale_profile=None,
                 allow_call_words=False, recall_out=None):
    c = eng.CHARS.get(char) or eng.CHARS["寧寧"]
    voice = c.get("voice") or "Leda"
    locale_profile = locale_profile or localization.voice_session_locale_profile()
    # 通話中即時查詢：預設關（2026-07-17 Edward 拍板）。
    #
    # 為什麼關：正式機紀錄實測，查一次 8-9 秒、還常 TimeoutError／查不到來源。
    # 為了蓋住那 9 秒空白，得先播一句「我幫你查一下」——那句是預錄的罐頭音檔
    # （每次都一模一樣的 75406 位元組），聲線跟她本人不同，長輩一聽就知道是機器。
    # 但真人不會這樣：你問朋友「巷口那家水餃店還開嗎」，他知道就答、不知道就說
    # 「我不知道欸」，不會說「我幫你查一下」然後消失 9 秒——那是客服。
    # 而她的說明書第一條就寫著「⓪-E 去掉 AI 客服腔」：我們一邊禁止客服腔，
    # 一邊蓋了一台客服機器給她。「我幫你查一下」+9 秒空白＝客服；「我不知道欸」＝朋友。
    #
    # 那天氣時事怎麼辦：清晨備料（今日簡報）已經備好天氣、明天預告、關心提示、
    # 本週話題，直接寫在說明書裡＝秒答、不用等（正式機實測可用）。
    # 備料沒有的（那家店還開不開），就老實說不知道。
    #
    # 取捨：她會變「笨」一點（臨時時事答不出來）。但對長輩來說，
    # 一個秒回的朋友，勝過一個要等 9 秒的百科全書。
    # 退回舊行為：MUNEA_VOICE_LIVE_LOOKUP=1（程式全留著、一個字就回去）。
    tools = []
    if native_search_enabled() and not demo_mode:
        # 她自己查（2026-07-28）：Google 搜尋在 Gemini 內部完成，不繞我們伺服器一趟。
        # 7/28 實測這顆內建工具跟我們自己的提醒／傳話工具可以並存（問天氣走搜尋、
        # 說「幫我設吃藥提醒」照樣正確呼叫提醒工具），所以下面兩個 append 不受影響。
        tools.append(types.Tool(google_search=types.GoogleSearch()))
    elif live_lookup_enabled():
        if not demo_mode:
            tools.append(_LIVE_LOOKUP_TOOL)
    if allow_reminders and not demo_mode:
        tools.append(_REMINDER_TOOLS)
    if allow_events and not demo_mode:
        tools.append(_EVENT_TOOLS)
    if allow_care_questions and not demo_mode:
        tools.append(_CARE_QUESTION_TOOLS)
    if allow_dose_log and not demo_mode:
        tools.append(_DOSE_TOOLS)
    if voice_hangup.enabled() and not demo_mode:
        tools.append(voice_hangup.tool(types))     # 他要掛電話，她真的掛（App 接不住就老實說）
    tools = _tools_for_engine(tools)
    # vertex25 專屬配備（2026-07-30）：附和（affective）與主動接話判斷（proactive）。
    # 預設關＝先考「同條件品質」；開了之後她會自己決定該不該接話、語氣跟情緒走。
    # 只在 vertex25 引擎下送這兩個欄位（3.1 沒有、送了會被拒連）。
    extra_cfg = {}
    if VOICE_ENGINE == "vertex25":
        if os.environ.get("MUNEA_VOICE_PROACTIVE", "0").strip() == "1":
            extra_cfg["proactivity"] = types.ProactivityConfig(proactive_audio=True)
        if os.environ.get("MUNEA_VOICE_AFFECTIVE", "0").strip() == "1":
            extra_cfg["enable_affective_dialog"] = True
    resolved_thinking = _voice_thinking_level(thinking_level)
    if resolved_thinking is not None and not _model_accepts_thinking_level():
        # 2026-11-12 實測：gemini-3.8-live 收到 thinking_level 直接回
        # 「1007 Thinking level is not supported for this model」＝整通撥不通。
        # 語音線任何設定錯都不能讓長輩撥不通——這顆模型一律不送這個欄位。
        resolved_thinking = None
    thinking_config = (
        types.ThinkingConfig(thinking_level=resolved_thinking)
        if resolved_thinking is not None else None
    )
    # 說明書要先組：大腦在同一次來回裡，順路把他的藥名、醫院帶回來給聽寫用。
    # locale_profile 與 allow_care_questions 一律用具名傳。
    # system_instruction 的參數順序是 ..., demo_mode, allow_care_questions, locale_profile，
    # 照位置排下去會讓 locale_profile 落進 allow_care_questions 那格。
    call_words = []
    instruction = system_instruction(
        char, name, mood, topics, user, location, allow_reminders, fam,
        memory_scope, allow_events, demo_mode,
        allow_care_questions=allow_care_questions,
        allow_dose_log=allow_dose_log,
        locale_profile=locale_profile,
        call_words_out=call_words if allow_call_words else None,
        recall_out=recall_out,
    )
    if recall_out:      # 大腦真的給了可以翻的才配這個工具；沒有就不讓她空叫一趟
        tools = tools + _tools_for_engine([memory_pack.tool(types)])
    phrases = asr_adaptation_phrases(char, name, user, topics, location, call_words)
    transcription_config = types.AudioTranscriptionConfig(
        language_hints=types.LanguageHints(
            language_codes=localization.asr_language_hints(
                locale_profile["sessionLocale"],
            ),
        ),
        adaptation_phrases=phrases,
    )
    return types.LiveConnectConfig(
        **extra_cfg,
        response_modalities=["AUDIO"],
        system_instruction=instruction,
        tools=tools,
        output_audio_transcription=transcription_config,
        input_audio_transcription=transcription_config,
        speech_config=types.SpeechConfig(
            language_code=locale_profile["speechLanguageCode"],
            voice_config=types.VoiceConfig(
                prebuilt_voice_config=types.PrebuiltVoiceConfig(voice_name=voice)
            )
        ),
        # 聽話節奏（Edward 2026-07-10「戶外雜音/旁人聊天被當成我在講」定的現行值，
        # 下方四個都是「零設定＝這四個現行值、行為不變」的預設）：
        # 開口判定「低靈敏」＝要更明確、對著手機講的人聲才算你在說話——背景雜音/遠處聊天不易誤觸；
        # 結束判定同樣低靈敏；尾端靜音窗 800ms＝講話中間喘口氣不會被急著搶話。
        # 2026-07-24：四個值都改走 `_voice_rhythm_param`／`_voice_sensitivity_param` 三層
        # fallback（呼叫端明確值→環境變數→這裡的現行值當預設）——這是「按使用者說話節奏調」
        # 的參數，不是長輩專屬版；不同人語速停頓不同，未來要接單一通話/單一使用者覆蓋時，
        # 介面已經開好，不用再改這段。蕪菁頭文獻調研：句中停頓較長的使用者，測試機可試
        # MUNEA_VOICE_SILENCE_MS=1000~1200 觀察搶話是否減少（正式機預設不動）。
        realtime_input_config=types.RealtimeInputConfig(
            automatic_activity_detection=types.AutomaticActivityDetection(
                start_of_speech_sensitivity=_voice_sensitivity_param(
                    start_sensitivity, "MUNEA_VOICE_START_SENSITIVITY",
                    types.StartSensitivity.START_SENSITIVITY_LOW,
                    types.StartSensitivity.START_SENSITIVITY_HIGH,
                    types.StartSensitivity.START_SENSITIVITY_LOW,
                ),
                end_of_speech_sensitivity=_voice_sensitivity_param(
                    end_sensitivity, "MUNEA_VOICE_END_SENSITIVITY",
                    types.EndSensitivity.END_SENSITIVITY_LOW,
                    types.EndSensitivity.END_SENSITIVITY_HIGH,
                    types.EndSensitivity.END_SENSITIVITY_LOW,
                ),
                prefix_padding_ms=_voice_rhythm_param(
                    prefix_padding_ms, "MUNEA_VOICE_PREFIX_PADDING_MS", 300),
                silence_duration_ms=_voice_silence_duration(
                    silence_duration_ms, pause_profile),
            ),
            activity_handling=types.ActivityHandling.START_OF_ACTIVITY_INTERRUPTS,
            turn_coverage=types.TurnCoverage.TURN_INCLUDES_ONLY_ACTIVITY,
        ),
        # 通話延長（2026-07-25）：session_resumption 帶 handle=None 起新的、帶上次收到的
        # handle 就是「接續同一通邏輯電話」；context_window_compression 用 sliding window
        # 避免長通話把上下文塞爆。resumption_handle 只有重連時才有值——正式機沒設
        # MUNEA_VOICE_SESSION_EXTEND=0 時零改變，第一次連線 handle 一律是 None。
        session_resumption=(
            types.SessionResumptionConfig(handle=resumption_handle)
            if _voice_session_extend_enabled() else None
        ),
        context_window_compression=(
            types.ContextWindowCompressionConfig(sliding_window=types.SlidingWindow())
            if _voice_session_extend_enabled() else None
        ),
        # 思考深度（2026-07-27）：None＝不送這個欄位＝Live API 出廠預設（minimal），
        # 正式機零改變；要 A/B 比「守規矩程度 vs 慢多少」時才設 MUNEA_VOICE_THINKING_LEVEL。
        thinking_config=thinking_config,
    )


def _server_lookup_models():
    """系統代查用的模型鏈。12/4 實測查詢模型偶爾（約六次一次）沒真的查就答、被出處檢查擋下，
    兩顆都隨機失手過；同一顆再試一次就好，所以主力排兩次、最後才換備援。"""
    raw = os.environ.get(
        "MUNEA_SERVER_LOOKUP_MODELS",
        "gemini-3.5-flash-lite,gemini-3.5-flash-lite,gemini-3.1-flash-lite",
    )
    return [m.strip() for m in raw.split(",") if m.strip()]


def _today_label(locale="zh-TW"):
    """查詢用的「今天」——不給日期，查詢模型會拿到半年前的新聞（12/4 實測查到六四）。"""
    now = datetime.datetime.now(datetime.timezone(datetime.timedelta(hours=8)))
    if live_lookup.normalize_locale(locale) == "zh-TW":
        return f"{now.year}年{now.month}月{now.day}日（週{'一二三四五六日'[now.weekday()]}）"
    return now.strftime("%Y-%m-%d (%a)")


async def search_current_information(search_client, query, location=None, locale="zh-TW", models=None):
    """Run one bounded, grounded lookup outside the Live session.

    2026-07-16 事故夜實測：gemini-2.5-flash 晚間尖峰整批回 503（客滿）＝「我幫你查一下」
    之後永遠沒下文。改成備胎鏈：主模型客滿/超時/查回來沒有真來源 → 立刻換下一顆；
    每顆模型有自己的時限、總預算由 MUNEA_LOOKUP_TIMEOUT_SECONDS 管。

    2026-07-25 壓測夜二修（主備對調反悔）：#243 把 gemini-3.1-flash-lite 設成主力
    （單次測到 2-3 秒），但 staging 壓測 4 輪 21 次查詢重現：3.1-flash-lite **常常不
    呼叫 google_search 就直接用參數知識瞎答**（grounding_metadata=None、source_count=0），
    被 extract_result 的誠實檢查擋下（設計上正確——寧可拒答也不能講假店名/假天氣），
    但因此立刻掉到備援 gemini-2.5-flash，使用者反而要多等一輪，總耗時 9.6-11 秒。
    本機用真鑰匙對 5 種問題各測 5-8 次證實：3.1-flash-lite 只有 1/5～2/8 真的帶來源、
    2.5-flash 穩定 5/5、8/8 都帶來源。

    真正的根因不是「哪顆模型」，是 gemini-2.5-flash 預設會先「思考」再答（thinking），
    這段思考才是拖到 8-11 秒的主因——關掉它（thinking_budget=0）之後同一組問題實測
    median 4.29 秒、最慢 8.30 秒、grounding 仍 8/8 全過，速度逼近 3.1-flash-lite、
    可靠度維持 2.5-flash 原本的水準。google_search 是內建檢索工具、不是一般
    function-calling 工具，試過用 tool_config(function_calling_config=ANY) 強迫呼叫
    search 直接卡死逾時（已測試排除），thinking_budget=0 才是真正划算的修法。
    所以：主備對調回來（2.5-flash 當主、3.1-flash-lite 退回最後備援——它偶爾瞎答
    會被誠實檢查擋下，當真的斷網/滿載時至少還有一顆能答），兩顆都加 thinking_budget=0
    （3.1-flash-lite 本來就不是思考模型，帶這個參數不影響行為、實測不報錯）。
    沒評估「兩顆平行賽跑取先到者」：thinking_budget=0 後 2.5-flash 已經逼近 3-4 秒
    目標、平行賽跑要多付一倍 API 成本才換到少數情況下的 1-2 秒——不划算，先不做。"""
    clean_query = live_lookup.normalize_query(query)
    if not clean_query:
        raise ValueError("lookup query is empty")
    models = list(models or []) or [m.strip() for m in os.environ.get(
        "MUNEA_LOOKUP_MODEL", "gemini-3.5-flash-lite,gemini-3.1-flash-lite").split(",") if m.strip()]
    per_model_s = float(os.environ.get("MUNEA_LOOKUP_PER_MODEL_SECONDS", "8"))
    last_exc = None
    for model in models:
        try:
            response = await asyncio.wait_for(
                search_client.aio.models.generate_content(
                    model=model,
                    contents=live_lookup.build_request(clean_query, location, locale),
                    config=types.GenerateContentConfig(
                        tools=[types.Tool(google_search=types.GoogleSearch())],
                        # 2026-07-25：關掉「思考」——查詢答案本來就不需要延伸推理，
                        # 思考耗時才是 gemini-2.5-flash 慢的主因（實測拿掉後 8-11s→4.3s
                        # 中位數，grounding 準確度不受影響）。
                        # 2026-11-18：2.5-flash 12/1 停用，主力改 3.5-flash-lite；它帶 thinking_budget
                        # 會回 400（實測），改用 thinking_level="minimal"（3.1-flash-lite 也吃）。
                        thinking_config=types.ThinkingConfig(thinking_level="minimal"),
                    ),
                ),
                timeout=per_model_s,
            )
            return live_lookup.extract_result(response)
        except Exception as exc:
            last_exc = exc
            print(f"[diag] lookup_model_failover model={model} err={type(exc).__name__}:{str(exc)[:60]}", flush=True)
    raise last_exc if last_exc else RuntimeError("lookup_all_models_failed")


def _diag(cid, event, **kv):
    parts = " ".join(f"{k}={v}" for k, v in kv.items())
    print(f"[diag] c{cid} {event} {parts}".rstrip(), flush=True)


_CID = {"n": 0}
_HOKKIEN_FALLBACK_PCM = {}
_LOOKUP_CUE_PCM = {}
# 通話記憶回寫專用池：跟 to_thread 的共用池分開，收線的多秒萃取不排擠 session 建立。
_CALL_MEMORY_EXECUTOR = concurrent.futures.ThreadPoolExecutor(
    max_workers=4, thread_name_prefix="call-memory")
# 收線交給 Brain 代存要等多久。原本吃 post_internal 預設 8 秒——但 Brain 那頭要做摘要＋
# 記憶萃取＋對帳＋心情（三、四次模型呼叫），正常 3～9 秒、慢的時候 30 幾秒。
# 12/4 實際：Brain 32 秒後存好了，這邊 8 秒就放棄、記成失敗，再退回本機存一份空的。
# 通話已經結束、跑在專用池裡，多等不會卡到下一通。
CALL_MEMORY_BRAIN_TIMEOUT_S = int(os.environ.get("MUNEA_CALL_MEMORY_BRAIN_TIMEOUT_S", "60"))
_VOICE_CUE_EXECUTOR = concurrent.futures.ThreadPoolExecutor(
    max_workers=2, thread_name_prefix="voice-cue")
# 守護腦亮燈送 Brain（記錄＋通知緊急聯絡人）專用池：不佔接通／換線的共用池，也不讓安全導引等 Brain 回應。
_GUARDIAN_EVENT_EXECUTOR = concurrent.futures.ThreadPoolExecutor(
    max_workers=4, thread_name_prefix="guardian-event")
# 通知家人專用一條執行緒（#717 第二張）：不排在寧寧那些記錄後面。AI 裁判另一個小池子，不佔記錄與通知。
_GUARDIAN_NOTIFY_EXECUTOR = concurrent.futures.ThreadPoolExecutor(
    max_workers=1, thread_name_prefix="guardian-notify")
_GUARDIAN_AI_EXECUTOR = concurrent.futures.ThreadPoolExecutor(
    max_workers=2, thread_name_prefix="guardian-ai")
# 再看一眼自己一池：不跟受暴裁判搶，兩邊誰卡住都不會拖到另一邊。
_GUARDIAN_LOOK_EXECUTOR = concurrent.futures.ThreadPoolExecutor(
    max_workers=4, thread_name_prefix="guardian-look")


def _brain_memory_config():
    """Voice→Brain 通話記憶通道設定：(brain 網址, 內部密語)。兩個都設了才啟用；
    沒設就退回 Voice 本機模式（單人測試用、仍受 MUNEA_VOICE_CALL_MEMORY 總開關管）。"""
    url = os.environ.get("MUNEA_BRAIN_INTERNAL_URL", "").strip()
    secret = os.environ.get("MUNEA_VOICE_BRAIN_SECRET", "").strip()
    return (url, secret) if url and secret else (None, None)


def _brain_reply_context(memory_scope, char, data, call_words_out=None, recall_out=None):
    """向 Brain 要「這位來電者自己的」整份開場素材（記憶＋側寫＋身體＋簡報，已組成說明書段落）。

    跟要健康、上次聊天同一條內部通道、同一個認人規矩：只有已驗證的 `voice-<user_id>` 才去要；
    Brain 認不出人、通道沒設、失敗、或 MUNEA_VOICE_BRAIN_REPLY_CONTEXT=0 → 回空字串，呼叫端退回原本的路。
    同一次來回順路帶回他的藥名、醫院（call_words_out），不為了這個多等一趟。
    """
    if os.environ.get("MUNEA_VOICE_BRAIN_REPLY_CONTEXT", "1").strip() == "0":
        return ""
    brain_url, brain_secret = _brain_memory_config()
    if not (brain_url and memory_scope and str(memory_scope).startswith("voice-")):
        return ""
    payload = {"userId": str(memory_scope)[len("voice-"):], "char": char}
    for k in ("displayName", "location", "userMood", "interests", "locale", "canLookup"):
        if (data or {}).get(k):
            payload[k] = data[k]
    if recall_out is not None:
        payload["canRecall"] = True
    try:
        resp = post_internal(
            brain_url, brain_secret, "/voice/reply-context", payload, timeout=3,
            app_key=os.environ.get("MUNEA_APP_KEY", "").strip())
    except Exception:
        return ""
    if not (resp or {}).get("identityResolved"):
        return ""
    if call_words_out is not None:
        call_words_out[:] = call_terms.accept((resp or {}).get("callTerms"))
    if recall_out is not None:
        recall_out[:] = memory_pack.accept((resp or {}).get("memoryRest"))
    return str((resp or {}).get("instruction") or "")


def _brain_health_context(memory_scope):
    """向 Brain 要「這位來電者自己的身體狀況」（跟要『上次聊天』同一條路）。

    memory_scope＝這通的人別隔離鍵（`voice-<已驗證的 user_id>`），跟收線回寫同一個。
    拿不到就回 None——不塞任何東西，讓她那段印成「你什麼都看不到、不准編」。
    失敗只能往「她不知道」倒，絕不能往「她以為自己看得到」倒。
    """
    brain_url, brain_secret = _brain_memory_config()
    if not (brain_url and memory_scope and str(memory_scope).startswith("voice-")):
        return None
    try:
        resp = post_internal(
            brain_url, brain_secret, "/voice/health-context",
            {"userId": str(memory_scope)[len("voice-"):]}, timeout=3,
            app_key=os.environ.get("MUNEA_APP_KEY", "").strip())
    except Exception:
        return None                       # Brain 不通 → 當作看不到（不是當作沒事）
    ctx = (resp or {}).get("healthContext")
    if not isinstance(ctx, dict) or not ctx.get("facts"):
        return None                       # 認不出人 / 沒資料 → 一樣走圍籬
    return ctx
_HOKKIEN_FALLBACK_LOCK = threading.Lock()
_LOOKUP_CUE_LOCK = threading.Lock()

# 過場句產聲音失敗時，空的結果只留一分鐘（2026-12-21）：以前失敗一次就一直存著，
# 那台主機重開前這句都沒聲音，而且沒有任何紀錄。一分鐘內不重試，免得 Google 出狀況時每通都卡在這裡。
_CUE_RETRY_AFTER_S = 60.0
_CUE_FAILED_UNTIL = {}


def _cached_cue(cache, cache_key):
    """有聲音回聲音；剛失敗過回空的；None＝該去產一次。"""
    cached = cache.get(cache_key)
    if cached:
        return cached
    if cached is not None and time.monotonic() < _CUE_FAILED_UNTIL.get((id(cache), cache_key), 0.0):
        return cached
    return None


def _remember_cue(cache, cache_key, pcm):
    cache[cache_key] = pcm
    if pcm:
        _CUE_FAILED_UNTIL.pop((id(cache), cache_key), None)
    else:
        _CUE_FAILED_UNTIL[(id(cache), cache_key)] = time.monotonic() + _CUE_RETRY_AFTER_S
    return pcm


def _hokkien_fallback_pcm(char):
    """Generate and cache Mandarin fallback in the companion's own voice."""
    cache_key = str(char or "")
    cached = _cached_cue(_HOKKIEN_FALLBACK_PCM, cache_key)
    if cached is not None:
        return cached
    with _HOKKIEN_FALLBACK_LOCK:
        cached = _cached_cue(_HOKKIEN_FALLBACK_PCM, cache_key)
        if cached is not None:
            return cached
        # Never substitute the legacy generic TTS voice. If the matching
        # companion voice is unavailable, silence is less confusing than a
        # different person suddenly taking over the same call.
        pcm = _gemini_tts_pcm(
            localization.TAIWANESE_HOKKIEN_FALLBACK, char, "zh-TW"
        )
        return _remember_cue(_HOKKIEN_FALLBACK_PCM, cache_key, pcm)


LOOKUP_WAIT_TEXT = live_lookup.WAIT_PHRASES[0]  # 舊常數保留相容：預設安撫句（實際輪播見 live_lookup.wait_phrase）
_LOOKUP_WAIT_PCM = {}


def _lookup_wait_pcm(char, text=LOOKUP_WAIT_TEXT, locale="zh-TW"):
    """查詢超過幾秒還沒回來時的安撫短句（2026-07-25 去罐頭化：句庫輪替，
    2026-07-30 快取鍵加入 locale，避免同字串跨語系誤用音訊。"""
    normalized_locale = localization.normalize_locale(locale)
    cache_key = (str(char or ""), normalized_locale, text)
    cached = _cached_cue(_LOOKUP_WAIT_PCM, cache_key)
    if cached is not None:
        return cached
    with _LOOKUP_CUE_LOCK:
        cached = _cached_cue(_LOOKUP_WAIT_PCM, cache_key)
        if cached is not None:
            return cached
        same_voice = _gemini_tts_pcm(text, char, normalized_locale)
        # Same-person invariant: a lookup may wait silently, but it must never
        # fall back to a generic voice that sounds like a second speaker.
        return _remember_cue(_LOOKUP_WAIT_PCM, cache_key, same_voice or b"")


def _char_voice_name(char):
    try:
        c = eng.CHARS.get(char) or eng.CHARS["寧寧"]
        return c.get("voice") or "Leda"
    except Exception:
        return "Leda"


def _gemini_tts_pcm(text, char, locale="zh-TW"):
    """用她本人的聲線唸一句話（同 voice_name 的官方配音通道 · 7/16 實測 24kHz 原生同規格）。
    失敗回空 bytes；呼叫端不得退回另一個人的舊配音。
    2026-07-25：補上 language_code，避免繁中退回通用華語腔。
    2026-07-30：language_code 跟當輪 responseLocale 走，讓英文、日文、西文過場音
    不會拿 cmn-TW 合成。"""
    model = os.environ.get("MUNEA_CUE_TTS_MODEL", gemini_models.TTS_MODELS[0])
    try:
        _, cli = _pick_client()
        r = cli.models.generate_content(
            model=model,
            contents=text,
            config=types.GenerateContentConfig(
                response_modalities=["AUDIO"],
                speech_config=types.SpeechConfig(
                    language_code=localization.speech_language_code(locale),
                    voice_config=types.VoiceConfig(
                        prebuilt_voice_config=types.PrebuiltVoiceConfig(voice_name=_char_voice_name(char)))),
            ),
        )
        part = r.candidates[0].content.parts[0]
        # 2026-11-18：3.8 TTS 回 WAV（舊預覽版回裸 PCM），兩種都轉成 24kHz 裸 PCM；格式不對回空的
        pcm = gemini_models.pcm24k_from_inline(getattr(part, "inline_data", None))
        if not pcm:
            gemini_models.note_tts_failure(model, None)
        return pcm
    except Exception as exc:
        gemini_models.note_tts_failure(model, exc)
        return b""


def _lookup_cue_pcm(char, text=live_lookup.CUE_TEXT, locale="zh-TW"):
    """Generate once per (companion, locale, phrase) so a lookup can acknowledge before
    network I/O. 2026-07-25：句庫去罐頭化後同一個角色會有好幾句過場，快取鍵改成
    (char, locale, text)——只有第一次講某語系的某一句才付真的 TTS 成本。"""
    normalized_locale = localization.normalize_locale(locale)
    cache_key = (str(char or ""), normalized_locale, text)
    cached = _cached_cue(_LOOKUP_CUE_PCM, cache_key)
    if cached is not None:
        return cached
    with _LOOKUP_CUE_LOCK:
        cached = _cached_cue(_LOOKUP_CUE_PCM, cache_key)
        if cached is not None:
            return cached
        same_voice = _gemini_tts_pcm(text, char, normalized_locale)
        # Same-person invariant: keep the caption and continue the lookup, but
        # never inject a generic fallback voice into a Despina/Charon session.
        return _remember_cue(_LOOKUP_CUE_PCM, cache_key, same_voice or b"")


def _warm_lookup_cue_pool(char, locale="zh-TW"):
    """在 Live handshake 空檔把這個角色所有過場／安撫句都先快取好，之後不管抽到哪一句
    都不用臨時付 TTS 成本；同一個角色第二通之後這裡全是快取命中，幾乎零成本
    （沿用原本「handshake 空檔先把固定成本付掉」的設計，只是從一句擴成整個句庫）。"""
    normalized_locale = localization.normalize_locale(locale)
    for pool in live_lookup.CUE_PHRASES_BY_LOCALE[normalized_locale].values():
        for phrase in pool:
            _lookup_cue_pcm(char, phrase, normalized_locale)
    for phrase in live_lookup.WAIT_PHRASES_BY_LOCALE[normalized_locale]:
        _lookup_wait_pcm(char, phrase, normalized_locale)


def _new_call_state():
    """一通電話的可變狀態（st）。2026-07-25 抽成獨立函式：①讓 handle() 讀起來清楚
    ②讓測試能直接造一份跟正式路一模一樣的 st，不用在測試裡手刻一份、容易漏欄位或跟正式
    定義兜不起來。"""
    return {"in": 0, "out": 0, "last_in": None, "last_out": None, "echo_dropped": 0, "playout_head": 0.0, "last_hot_voice_at": 0.0, "await_first": True, "first_mic": False, "first_non_silent_mic": False,
          # last_voice_at＝最後一次「真的聽到人在講話」的時刻（音量過門檻的那一格）。
          # 2026-08-01 新增：first_audio 原本從 last_in（每一格麥克風封包都會刷新，
          # 包含全靜音）起算，量到的永遠是 7-38 毫秒＝等於沒在量。反應快慢要從
          # 「他講完」到「她出聲」，所以改用這個。
          "last_voice_at": 0.0,
          "provider_silence_ms": voice_turn_semantics.FAST_TURN_MS,
          "voice_turn_seq": 0, "voice_turn_id": 0,
          "voice_turn_vad_pending": False, "voice_turn_vad_stop_at": 0.0,
          "voice_turn_target_ms": voice_turn_semantics.NORMAL_TURN_MS,
          "face_ws": None, "face_audio_url": None, "face_audio_session": None,
          "face_audio_reader": None, "face_audio_enabled": False,
          "face_audio_ready": None, "face_audio_turn_started": False,
          "face_audio_turn_seq": 0, "face_audio_transport_turn": 0,
          "provider_turn_active": False, "provider_turn_last_audio_at": 0.0,
          "provider_turn_out_bytes": 0, "provider_turn_max_gap_ms": 0.0,
          # provider 偶爾會漏送 turn_complete。這只是一輪的收尾訊號遺失，不能拿來
          # 重建整條 Live session；否則模型會忘記同通前文，幾輪後也會耗盡重連額度。
          "provider_turn_recovery_seq": 0, "provider_turn_recoveries": 0,
          "provider_turn_recovered_pending": False,
          "provider_turn_recovered_late_audio_bytes": 0,
          "provider_turn_recovered_late_caption_chars": 0,
          "provider_turn_recovery_in_progress": False, "provider_audio_forwarding": False,
          # One-shot recovery for Vertex accepting a short first utterance but
          # producing no ASR and no response. activity_seq prevents duplicates.
          "short_opening_input_bytes": 0, "short_opening_non_silent": False,
          "short_opening_activity_seq": 0, "short_opening_recovery_task": None,
          "short_opening_recoveries": 0, "short_opening_recovery_active": False,
          # 方案 B：聲音直接轉送去雲端臉的 server-to-server 連線狀態
          "user_buf": "", "ai_buf": "", "user_flagged": set(), "ai_flagged": set(),
          "guardian_real_turn_id": 0, "guardian_internal_followup_active": False,
          "guardian_internal_followup_sources": (),
          "pending_cues": [], "bg_tasks": [], "semantic_calls": 0,
          "health_topics_sent": set(), "pending_health_cue": None, "pending_promise_cue": None,  # B2 衛教：整通已注入的題＋排隊中的衛教提示

          "action_results": {}, "relay_greet_id": None,
          "language_block": False, "language_block_source": None,
          # 唸不準只記次數、不攔話（2026-08-10）。留著數字是為了看她到底多常講到那幾個詞，
          # 若真的很頻繁，正解是回頭調說明書的用詞提醒，不是再把整段話攔下來。
          "mandarin_pronunciation_seen": 0,
          # Output-language detection is advisory only. A false positive used
          # to interrupt a valid Mandarin answer, ask the model to repeat it,
          # then play a canned fallback when the retry was flagged again—the
          # exact unsolicited-repeat failure caught by the 3x3 phone gate.
          # Unsupported *user input* still uses language_block below.
          "hokkien_output_seen": 0,
          "blocked_output_text": "", "language_retry_count": 0,
          # 她把內部推理稿當回答講出來（2026-12-15，見 voice_reasoning_leak.py）：
          # 這一輪到目前為止的原始字幕、同一個使用者回合已請她重講幾次、整通攔了幾次。
          "leak_scan_text": "", "reasoning_leak_redos": 0,
          "reasoning_leak_cue_sent": False, "reasoning_leak_count": 0,
          "reasoning_leak_drop_captions": False, "reasoning_leak_safety_cues": [],
          "client_barge_in": False, "pending_barge_in": None,
          "voice_resume": voice_resume.VoiceResume(),   # 喊錯插話時，讓她把話接著講完
          "barge_in_rejected": 0, "barge_post_duck_accepted": 0,
          "barge_pre_duck_accepted": 0, "asr_turns": 0, "asr_chars": 0,
          "semantic_turn_text": "", "semantic_turn_shadow_total": 0,
          "semantic_turn_shadow_holds": 0,
          # Active semantic gate delays only the first audible reply chunk after
          # a high-confidence unfinished turn. Provider VAD and barge-in remain
          # authoritative; this is a bounded, per-call adaptive playout grace.
          "semantic_turn_policy": voice_turn_semantics.AdaptiveTurnPolicy(),
          "semantic_hold_until": 0.0, "semantic_hold_reason": None,
          "semantic_hold_started_at": 0.0, "semantic_hold_ms": 0,
          "semantic_hold_last_voice_at": 0.0,
          "semantic_hold_resumed": False, "semantic_hold_voice_ms": 0.0,
          "semantic_hold_outcome_recorded": False,
          "semantic_hold_adaptation_recorded": False,
          "semantic_turn_active_holds": 0, "semantic_turn_active_resumes": 0,
          "semantic_turn_active_releases": 0,
          "barge_in_count": 0, "language_block_count": 0,
          "greet_requested": False, "opening_voice_detected": False,
          "opening_window_complete": False,
          "user_turn_started_at": None,
          "lookup_count": 0, "lookup_sources": 0, "lookup_failures": 0,
          # 她自己查（native）的帳：這一輪有沒有真的去查、查了幾句、拿回幾個來源。
          "native_search_turns": 0, "native_search_queries": 0, "native_search_sources": 0,
          "lookup_requested_at": None, "lookup_result_at": None,
          "lookup_waiting_answer": False, "lookup_cue_task": None,
          "lookup_cue_at": 0.0, "lookup_fail_streak": 0, "lookup_block_until": 0.0,
          # A read-only lookup never outranks a person who resumes speaking.
          "tool_wait_active": False, "tool_wait_event": None,
          "tool_wait_voice_ms": 0.0, "tool_wait_interrupts": 0,
          "goaway_pending": False, "goaway_deadline": None, "resumption_handle": None,  # 通話延長：GoAway 預警狀態＋最新 session resumption handle（跨底層連線延續）
          "voice_locale_profile": None, "locale_user_transcript": "",
          "locale_resolved_text": "", "locale_reconnect_requested": False,
          "locale_persistence_requested": False,
          "call_turns": []}   # 守護腦接回語音線：字幕滾動視窗／這輪已處置類別／排隊中的安全導引／背景任務集／第二層 AI 判讀次數（每通上限）；call_turns＝整通逐輪字幕，收線時交聊後管線寫記憶


VOICE_READY_UPLINK_WAIT_S = float(os.environ.get("MUNEA_VOICE_READY_UPLINK_WAIT_S", "20"))


# 同一通電話只留一條線：這台主機上「通話編號 → 目前那條線」
_LIVE_CALLS = {}


async def _claim_live_call(call_payload, ws, cid):
    """同一張通話憑證又開一條線：留新的、關舊的（斷線重接時舊線可能還掛著）。"""
    call_id = str((call_payload or {}).get("call_id") or "")
    if not call_id:
        return
    previous, _LIVE_CALLS[call_id] = _LIVE_CALLS.get(call_id), ws
    if previous is not None and previous is not ws:
        _diag(cid, "node.call_line_replaced")
        try:
            await asyncio.wait_for(previous.close(code=1000, reason="replaced"), timeout=1)
        except Exception:
            pass


def _forget_live_call(call_payload, ws):
    call_id = str((call_payload or {}).get("call_id") or "")
    if call_id and _LIVE_CALLS.get(call_id) is ws:
        del _LIVE_CALLS[call_id]


CALL_STATE_CHECK_S = float(os.environ.get("MUNEA_VOICE_CALL_STATE_CHECK_S", "30"))


async def _close_when_call_is_over(ws, cid, call_payload, every_s=None):
    """總機說這通已經結束，就把線關掉。

    分鐘是照總機那本帳扣的；帳關了線還開著，就是沒在算錢的通話（2026-12-24 排查）。
    問不到（總機忙、舊版總機沒有這個接口）不算結束，下次再問，不能因此切掉正常的電話。"""
    while True:
        await asyncio.sleep(CALL_STATE_CHECK_S if every_s is None else every_s)
        try:
            result = await asyncio.to_thread(
                post_internal,
                os.environ.get("MUNEA_CALL_CONTROL_URL", ""),
                os.environ.get("MUNEA_GATEWAY_ADMIN_KEY", ""),
                f"/v1/internal/calls/{call_payload['call_id']}/state",
                {"lease_version": int(call_payload["lease_version"])},
            )
        except Exception as exc:
            _diag(cid, "node.call_state_unknown", err=type(exc).__name__)
            continue
        if result.get("ok") and result.get("state") in ("ended", "failed"):
            _diag(cid, "node.call_already_over", state=result["state"])
            try:
                await ws.close(code=1000, reason="call ended")
            except Exception:
                pass
            return


async def _report_voice_ready_after_uplink(ws, cid, t0, st, call_payload,
                                           wait_s=None, poll_s=0.05):
    """手機上行證明活著才回報聲音就緒；等不到就不回報＝這通不會轉接通、不扣點，線也一起收。"""
    deadline = time.monotonic() + (VOICE_READY_UPLINK_WAIT_S if wait_s is None else wait_s)
    while not st.get("first_mic"):
        if time.monotonic() >= deadline:
            _diag(cid, "node.voice_ready_withheld", reason="no_uplink",
                  ms=round((time.monotonic() - t0) * 1000))
            # App 自己等 18 秒就會收；線留著的話，晚一點才送聲音就變成沒在算的通話
            try:
                await ws.close(code=1000, reason="no uplink")
            except Exception:
                pass
            return False
        await asyncio.sleep(poll_s)
    event_id = "voice-ready-" + uuid.uuid4().hex   # 重送用同一個編號，總機只記一次
    result = None
    for attempt in range(3):
        try:
            result = await asyncio.to_thread(
                post_internal,
                os.environ.get("MUNEA_CALL_CONTROL_URL", ""),
                os.environ.get("MUNEA_GATEWAY_ADMIN_KEY", ""),
                "/v1/internal/calls/ready",
                {
                    "call_id": str(call_payload["call_id"]),
                    "lease_version": int(call_payload["lease_version"]),
                    "event_id": event_id,
                    "component": "voice",
                },
            )
            break
        except Exception as exc:
            _diag(cid, "node.voice_ready_retry", attempt=attempt + 1, err=type(exc).__name__)
            await asyncio.sleep(poll_s * 10)
    if result is None:
        # 連不到總機不等於總機說不行：換網路重接時這通早就接通了，不能因此把它切掉。
        # 第一次接通沒回報到的，App 等不到接通 15 秒會自己收。
        return False
    if not result.get("ok"):
        _diag(cid, "node.voice_ready_rejected", result=str(result)[:120])
        try:
            await ws.close(code=1011, reason="voice reservation rejected")
        except Exception:
            pass
        return False
    _diag(cid, "node.voice_ready_reported", ms=round((time.monotonic() - t0) * 1000))
    return True


async def _run_voice_session(session, cli, ws, cid, t0, st, char, location, topics, fam, day_call,
                              call_payload, gate_key, call_token, asr_context_terms,
                              first_connect, resumption_handle, voice_locale_session,
                              user_name=None):
    """跑「一條底層 Gemini Live 連線」的完整生命週期（收麥克風、送她的聲音、查詢、字幕、
    守護腦、記憶）。2026-07-25 通話延長之前，這段是直接寫在 handle() 的 async with 區塊
    裡、整通電話只跑一次；現在拆成獨立函式，讓 handle() 能在 GoAway 換線時重複呼叫，
    同一個 st／ws 在多條底層連線之間延續，App／使用者感覺不到中斷。

    first_connect=True 才會送 call-control ready、跟瀏覽器說 ready、暖機台語安全配音——
    這些只在整通電話第一次接通時做一次；重連（first_connect=False）完全跳過，
    無縫接上同一通電話，不重播開場招呼。

    回傳 (call_ended, resumption_handle)：
    - call_ended=True  → 這通電話真的結束了（使用者掛斷／真的出錯／換線次數到頂）
    - call_ended=False → 這條底層連線該換了（GoAway 預警或保底逾時），resumption_handle
      帶著最新拿到的 handle，呼叫端用它開下一條底層連線接著講。
    """
    if first_connect:
        if call_payload:
            # 2026-11-05：先等手機真的傳上第一包聲音（連靜音保活包也算）才向總機回報就緒。
            # 臉在手機上畫之後，總機收到聲音就緒＝這通轉「接通」並扣第 1 點；11/5 正式線
            # 第二通起手機收音管整通 0 位元組、卻照樣被扣點（看板「沒接通不扣點」）。
            st["bg_tasks"].append(asyncio.create_task(
                _report_voice_ready_after_uplink(ws, cid, t0, st, call_payload)))
            st["bg_tasks"].append(asyncio.create_task(
                _close_when_call_is_over(ws, cid, call_payload)))
        try:
            await ws.send(json.dumps({
                "type": "service_identity",
                "service": "voice",
                "version": os.environ.get("MUNEA_RELEASE_VERSION", ""),
                "commit": os.environ.get("MUNEA_RELEASE_COMMIT", ""),
                "callProtocol": int(os.environ.get("MUNEA_CALL_PROTOCOL_REQUIRED", "0") or 0),
                "voiceProtocol": "speaker-arbiter-v2",
                "voiceEngine": VOICE_ENGINE,
                "voiceModel": MODEL,
                "voiceName": (eng.CHARS.get(char) or eng.CHARS["寧寧"]).get("voice") or "Leda",
            }))
            # uplinkAck=true（2026-08-13）：告訴 App「這一版伺服器會在收到你第一格
            # 麥克風封包時回 uplink_ok」。App 據此決定「接通」狀態要等真的證明
            # （新伺服器），還是走舊的保底時間（老伺服器）——Edward 8/13：畫面說
            # 接通就必須能講話，不能講話就維持撥號中。
            await ws.send(json.dumps({"type": "ready", "uplinkAck": True}))
        except Exception:
            pass
        _diag(cid, "node.ready", ms=round((time.monotonic() - t0) * 1000))
        # Prepare the fixed Mandarin fallback off the critical path. The
        # lookup cue already started before the Live handshake above.
        st["bg_tasks"].append(asyncio.create_task(asyncio.to_thread(_hokkien_fallback_pcm, char)))
    else:
        # 通話延長重連（2026-07-25）：這通電話還在繼續，只是換了一條底層連線——
        # 不重送 ready、不重播開場招呼、不重打 call-control ready（那個只在第一次
        # 接通時打一次），App／使用者完全無感。await_first／user_turn_started_at
        # 重置是為了避免拿舊底層連線留下的計時基準去算這條新連線的延遲診斷。
        st["await_first"] = False
        st["user_turn_started_at"] = None
        st["goaway_pending"] = False
        st["goaway_deadline"] = None
        if st.get("language_block_source") == "reasoning_leak" or st.get("reasoning_leak_drop_captions"):
            # 攔下推理稿的當下剛好換線：舊連線那一輪的收尾訊號不會來了。
            # 不清掉的話，新連線的下一句回答會被當成「還在攔」整句沒聲音。
            st["language_block"] = False
            st["language_block_source"] = None
            st["reasoning_leak_cue_sent"] = False
            st["reasoning_leak_drop_captions"] = False
            st["reasoning_leak_redos"] = 0
            st["reasoning_leak_safety_cues"] = []
            st["leak_scan_text"] = ""
            _diag(cid, "node.reasoning_leak_cleared_on_reconnect")
        _diag(cid, "node.session_reconnected", handle=bool(resumption_handle))

    call_ended = False   # 這條底層連線跑完之後，由下面的 wait/branch 邏輯決定要不要換線

    def _semantic_policy():
        policy = st.get("semantic_turn_policy")
        if policy is None:
            policy = voice_turn_semantics.AdaptiveTurnPolicy()
            st["semantic_turn_policy"] = policy
        return policy

    def _record_semantic_adaptation(continued, now=None):
        """Record low-cardinality timing once; never keep audio or transcript."""
        policy = _semantic_policy()
        if st.get("semantic_hold_adaptation_recorded"):
            return policy.snapshot()
        observed_at = now if now is not None else time.monotonic()
        delay_ms = None
        if continued:
            # Measure the caller's actual pause from their last audible voice,
            # not merely the post-VAD grace window.  The latter is at most
            # 450 ms, so it could never satisfy the 700 ms slow-caller rule.
            pause_started_at = (
                st.get("semantic_hold_last_voice_at", 0.0)
                or st.get("semantic_hold_started_at", 0.0)
            )
            if pause_started_at:
                delay_ms = max(0, round((observed_at - pause_started_at) * 1000))
            policy.observe_continuation(delay_ms or st.get("semantic_hold_ms") or 0)
        else:
            policy.observe_release()
        st["semantic_hold_adaptation_recorded"] = True
        snapshot = policy.snapshot()
        _diag(
            cid,
            "node.semantic_turn_adaptive_observed",
            outcome="continued" if continued else "released",
            reason=st.get("semantic_hold_reason") or "unknown",
            delay_ms=delay_ms,
            continuation_ewma_ms=snapshot["continuation_ewma_ms"],
            samples=snapshot["continuations"] + snapshot["releases"],
        )
        return snapshot

    def _clear_semantic_hold():
        st["semantic_hold_until"] = 0.0
        st["semantic_hold_reason"] = None
        st["semantic_hold_started_at"] = 0.0
        st["semantic_hold_ms"] = 0
        st["semantic_hold_last_voice_at"] = 0.0
        st["semantic_hold_resumed"] = False
        st["semantic_hold_voice_ms"] = 0.0

    async def _persist_confirmed_locale(persistence_request):
        if not persistence_request or st.get("locale_persistence_requested"):
            return
        st["locale_persistence_requested"] = True
        action_id = "locale-" + uuid.uuid4().hex
        future = asyncio.get_running_loop().create_future()
        st["action_results"][action_id] = future
        try:
            await ws.send(json.dumps({
                "type": "action",
                "id": action_id,
                "action": "update_conversation_locale",
                "args": {
                    "locale": persistence_request["localeContext"]["conversationLocale"],
                },
            }, ensure_ascii=False))
            result = await asyncio.wait_for(future, timeout=8)
            _diag(
                cid,
                "node.locale_preference_persisted",
                ok=bool(isinstance(result, dict) and result.get("ok")),
            )
        except Exception as exc:
            _diag(
                cid,
                "node.locale_preference_persist_failed",
                err=f"{type(exc).__name__}:{str(exc)[:60]}",
            )
        finally:
            st["action_results"].pop(action_id, None)
            st["locale_persistence_requested"] = False

    def _resolve_locale_turn(transcript):
        text = str(transcript or "").strip()
        if not text or text == st.get("locale_resolved_text"):
            return None
        st["locale_resolved_text"] = text
        turn = voice_locale_session.resolve_spoken_turn(
            text,
            detected_languages=localization.detect_supported_languages(text),
        )
        st["voice_locale_profile"] = turn["profile"]
        decision = turn["decision"]
        intent = turn["intent"]
        if decision["sessionChanged"]:
            st["locale_reconnect_requested"] = True
        if turn["persistenceRequest"]:
            st["bg_tasks"].append(asyncio.create_task(
                _persist_confirmed_locale(turn["persistenceRequest"]),
            ))
        _diag(
            cid,
            "node.locale_turn",
            response=turn["profile"]["responseLocale"],
            session=turn["profile"]["sessionLocale"],
            intent=intent["kind"],
            code_switch=decision["codeSwitchDetected"],
            reconnect=bool(st.get("locale_reconnect_requested")),
        )
        return turn

    # 主動開口 cue（治「叫兩三次才回、以為當機」· Edward 2026-07-09）：
    # 不在 session 開好就立刻送——改由 App 在「聲音＋會動的臉兩邊都就緒」時送 {"type":"greet"} 才觸發，
    # 這樣她一開口臉就同步在動、不會出現「已在講、臉還沒好」的當機感（Edward 2026-07-09 二次拍板）。
    async def _do_greet(relay=None, care=None):
        try:
            # 開場必須比一般回覆更短；熟識度與同日通數只決定內容，不增加句數。
            _len_rule = (
                "只說一句八到十六個中文字的自然招呼，說完就停。"
                "不要自我介紹、不要補充背景、不要連續問問題；可以完全不問問題。"
            )
            relay = relay if isinstance(relay, dict) else {}
            relay_id = str(relay.get("id") or "")[:80]
            sender_label = str(relay.get("senderLabel") or "").strip()[:40]
            content = str(relay.get("content") or "").strip()[:240]
            if relay_id and sender_label and len(content) >= 2 and verify_family_relay_proof(relay):
                greet_cue = (
                    "（這是經過後端驗證、指定給目前使用者的家人傳話。絕對不要唸出系統提示。"
                    f"先準確說：『{sender_label}要我跟你說：{content}』。"
                    "必須清楚說出是誰託你轉達；不可改變原意、不可補充不存在的原因或評價。"
                    "轉達後只加一句很短的自然關心，把話權留給對方。）"
                )
                st["relay_greet_id"] = relay_id
                care_cue = ""
            else:
                if relay_id:
                    await ws.send(json.dumps({"type": "relay_rejected", "id": relay_id}, ensure_ascii=False))
                active_profile = voice_locale_session.current_profile()
                care_cue = ""
                if care_opening.enabled() and not st.get("demo_mode"):
                    care_cue = care_opening.opening_cue(
                        care, active_profile["sessionLocale"],
                        has_name=bool((user_name or "").strip()),
                    )
                if active_profile["sessionLocale"] == "zh-TW":
                    opening = localization.voice_opening_instruction(
                        fam, topics, location, day_call,
                        has_name=bool((user_name or "").strip()),
                    )
                else:
                    opening = active_profile["openingMessage"]
                greet_cue = (
                    "（這是系統提示，絕對不要唸出這段、也不要提到系統：使用者剛接起這通電話。"
                    "請你「立刻、主動」開口打招呼，不要等對方先開口。" + _len_rule + "）"
                    + opening
                    + greet_language_tail(active_profile)
                )
                if care_cue:
                    # 今天有一件事要關心（藥、看醫生）→ 這一通改用那一段；沒有就照原本的招呼輪替。
                    greet_cue = care_cue
            await session.send_client_content(
                turns=types.Content(role="user", parts=[types.Part(text=spoken_date.greeting_note() + greet_cue)]),
                turn_complete=True,
            )
            st["await_first"] = True
            st["last_in"] = time.monotonic()
            care_used = care_opening.normalize_hint(care) if (care_cue and not st.get("relay_greet_id")) else None
            _diag(cid, "node.proactive_greet", care=(care_used or {}).get("kind") or "-")
            if care_used:
                # App 收到才記「今天這件事問過了」；被家人的話排掉、或他先開口沒問成，下一通還會問。
                await ws.send(json.dumps({"type": "care_opening_sent"}))
        except Exception:
            pass

    async def _warm_then_greet(relay=None, care=None):
        # 留一秒給 iPhone 音訊路徑與 Avatar 共同暖機。這段時間麥克風已開；
        # 如果對方真的已開口，就不再同時塞一段主動問候跟他搶話。
        await asyncio.sleep(1.0)
        st["opening_window_complete"] = True
        # 他在 App 請她開口之前就先講了、她已經在回答：再送招呼會把她自己切斷（正式線 12/24 兩通）。
        already = _already_talking()
        if already or st.get("opening_voice_detected"):
            relay_id = str((relay or {}).get("id") or "")[:80] if isinstance(relay, dict) else ""
            if relay_id:
                await ws.send(json.dumps({"type": "relay_interrupted", "id": relay_id}, ensure_ascii=False))
            _diag(cid, "node.proactive_greet_skipped", reason="user_spoke_during_warmup", answering=already)
            if already or not await _nobody_is_talking():
                return
            relay = None   # 那則傳話已請 App 留到下一通
            _diag(cid, "node.proactive_greet_rescued")
        await _do_greet(relay, care)

    def _already_talking():
        return bool(st["out"] or st["asr_turns"] or st.get("user_turn_started_at") is not None
                    or st.get("short_opening_recoveries"))

    async def _nobody_is_talking():
        """以為他先開口、其實是雜音時，兩邊會互等到他掛掉（正式線 11/28 那通一聲都沒有）。

        他安靜下來三秒，還沒聽到字、她也沒出聲，就由她開口；一直有背景聲的，最多等十秒。"""
        started = time.monotonic()
        while True:
            await asyncio.sleep(0.1)
            if _already_talking():
                return False
            now = time.monotonic()
            if (now - max(started, st.get("last_voice_at") or 0.0) >= SILENT_OPENING_QUIET_S
                    or now - started >= SILENT_OPENING_MAX_S):
                return True

    # 省點提醒（Edward 2026-07-10）：通話開著但使用者一直沒講話 → 寧寧兩段式溫柔提醒、避免忘了關一直計費。
    # 語氣＝關心、不催不罵、不提「點數/系統」。level 1=關心還在嗎；level 2=提醒記得關通話。
    async def _do_nudge(level):
        try:
            if level >= 2:
                cue = (
                    "（系統提示，絕對不要唸出這段、也不要提到系統或點數：使用者還是沒說話。"
                    "請你用一句溫柔體貼的話提醒他——如果先去忙也沒關係，記得把我們的通話關掉，"
                    "不然會一直開著；想聊隨時再找你就好。語氣是關心、不是催促。）"
                )
            else:
                cue = (
                    "（系統提示，絕對不要唸出這段、也不要提到系統或點數：使用者已經一小段沒說話了。"
                    "請你用一句溫柔、簡短、關心的話，輕輕問他是不是忙別的去了、你還在這裡陪他，"
                    "像老朋友那樣。不要責備、不要唸清單。）"
                )
            await session.send_client_content(
                turns=types.Content(role="user", parts=[types.Part(text=cue)]),
                turn_complete=True,
            )
            st["await_first"] = True
            st["last_in"] = time.monotonic()
            _diag(cid, "node.idle_nudge", level=level)
        except Exception:
            pass

    async def _face_audio_close(w):
        # 背景關線，不擋主流程（送/收聲音永遠優先，關雲端臉連線失敗也不能拖累通話）
        try:
            await w.close()
        except Exception:
            pass

    async def _face_audio_read(w):
        """Forward Avatar's first-PCM ACK to the App diagnostics channel."""
        try:
            async for message in w:
                if not isinstance(message, str):
                    continue
                try:
                    payload = json.loads(message)
                except Exception:
                    continue
                if payload.get("type") == "avatar_pcm_received":
                    await ws.send(message)
        except Exception:
            pass

    async def _face_audio_off():
        fw = st.get("face_ws")
        reader = st.get("face_audio_reader")
        ready = st.get("face_audio_ready")
        st["face_ws"] = None
        st["face_audio_url"] = None
        st["face_audio_session"] = None
        st["face_audio_reader"] = None
        st["face_audio_enabled"] = False
        st["face_audio_ready"] = None
        st["face_audio_turn_started"] = False
        if ready:
            ready.set()
        if reader:
            reader.cancel()
        if fw:
            asyncio.create_task(_face_audio_close(fw))
            _diag(cid, "node.faceaudio_off")

    async def _face_audio_on(url, session_id="", token=""):
        # App 說「聲音直接幫我送去雲端臉」（方案 B · 2026-07-10）：這裡開一條 server-to-server WS 去 Modal 的
        # /audio，之後 Gemini 吐回來的聲音同一份 byte 也送這條線——不必再繞手機行動網路上行一趟。
        # 連不上/斷了都不能拖累語音對話：任何失敗都吞掉，對話照常，只是臉那次不會動（等下一次 on 訊息重試）。
        url = (url or "").strip().rstrip("/")
        if not url:
            return False
        if (st.get("face_ws") is not None
                and st.get("face_audio_url") == url
                and st.get("face_audio_session") == session_id):
            return True   # 同一顆網址已經開著，不重連（避免重複 on 事件疊連線）
        if call_payload and not _face_host_allowed(url):
            _diag(cid, "node.faceaudio_host_refused")
            return False   # 網址是手機給的：正式通話只連我們自己的臉主機，不能拿主機去連任意網址
        await _face_audio_off()   # 先收掉舊的（網址換了，或上一輪殘留）
        try:
            ws_url = url.replace("https://", "wss://", 1).replace("http://", "ws://", 1)
            query = {"session": session_id}
            if token:
                query["token"] = token
            else:
                query["key"] = gate_key
            ws_url += "/audio?" + urlencode(query)
            fw = await websockets.connect(ws_url, max_size=None, open_timeout=5)
            st["face_ws"] = fw
            st["face_audio_url"] = url
            st["face_audio_session"] = session_id
            st["face_audio_enabled"] = False
            st["face_audio_ready"] = asyncio.Event()
            st["face_audio_turn_started"] = False
            st["face_audio_reader"] = asyncio.create_task(_face_audio_read(fw))
            _diag(cid, "node.faceaudio_on", url=url)
            return True
        except Exception as e:
            st["face_ws"] = None
            st["face_audio_url"] = None
            st["face_audio_session"] = None
            st["face_audio_reader"] = None
            st["face_audio_enabled"] = False
            st["face_audio_ready"] = None
            st["face_audio_turn_started"] = False
            _diag(cid, "node.faceaudio_err", err=f"{type(e).__name__}:{str(e)[:60]}")
            return False

    async def _face_audio_failed(fw, reason):
        reader = st.get("face_audio_reader")
        ready = st.get("face_audio_ready")
        st["face_ws"] = None
        st["face_audio_url"] = None
        st["face_audio_session"] = None
        st["face_audio_reader"] = None
        st["face_audio_enabled"] = False
        st["face_audio_ready"] = None
        st["face_audio_turn_started"] = False
        if ready:
            ready.set()
        if reader:
            reader.cancel()
        asyncio.create_task(_face_audio_close(fw))
        try:
            await ws.send(json.dumps({
                "type": "faceaudio_status", "on": False, "reason": reason,
                "turn": int(st.get("voice_turn_id") or 0),
            }))
        except Exception:
            pass

    async def _finish_face_audio_turn():
        fw = st.get("face_ws")
        if (fw is None or not st.get("face_audio_enabled")
                or not st.get("face_audio_turn_started")):
            return
        try:
            await asyncio.wait_for(fw.send("finish"), timeout=FACE_SEND_TIMEOUT_S)
            st["face_audio_turn_started"] = False
        except asyncio.TimeoutError:
            _diag(cid, "node.faceaudio_slow_dropped", timeout_s=FACE_SEND_TIMEOUT_S,
                  path="finish")
            await _face_audio_failed(fw, "finish_timeout")
        except Exception:
            await _face_audio_failed(fw, "finish_error")

    async def _reset_face_audio_turn(reason):
        fw = st.get("face_ws")
        if fw is None or not st.get("face_audio_enabled"):
            st["face_audio_turn_started"] = False
            return
        try:
            await asyncio.wait_for(fw.send("reset"), timeout=FACE_SEND_TIMEOUT_S)
            st["face_audio_turn_started"] = False
        except asyncio.TimeoutError:
            _diag(cid, "node.faceaudio_slow_dropped", timeout_s=FACE_SEND_TIMEOUT_S,
                  path="reset", reason=reason)
            await _face_audio_failed(fw, "reset_timeout")
        except Exception:
            await _face_audio_failed(fw, "reset_error")

    async def _forward_audio(chunk):
        if not chunk:
            return
        st["out"] += len(chunk)
        _fa_now = time.monotonic()
        st["last_out"] = _fa_now
        st["playout_head"] = note_playout(st.get("playout_head"), _fa_now, len(chunk))
        st["voice_resume"].sent(chunk)
        fw = st.get("face_ws")
        ready = st.get("face_audio_ready")
        if fw is not None and ready is not None and not ready.is_set():
            try:
                await asyncio.wait_for(ready.wait(), timeout=FACE_SEND_TIMEOUT_S)
            except asyncio.TimeoutError:
                await _face_audio_failed(fw, "arm_timeout")
            fw = st.get("face_ws")
        if fw is not None and st.get("face_audio_enabled"):
            # Direct route sends to Avatar before publishing the same chunk to
            # the App. Normal websocket writes return immediately; if the face
            # route blocks for 150 ms, disable it and notify the App *before*
            # the binary chunk so that exact chunk is relayed by the phone.
            try:
                if not st.get("face_audio_turn_started"):
                    # Provider input-transcription.finished can arrive after
                    # first output (and occasionally not at all). Transport
                    # evidence still needs a non-zero, unique turn id, so it
                    # cannot depend solely on the semantic/VAD counter.
                    direct_turn = max(
                        int(st.get("face_audio_turn_seq") or 0) + 1,
                        int(st.get("voice_turn_id") or 0),
                    )
                    st["face_audio_turn_seq"] = direct_turn
                    st["face_audio_transport_turn"] = direct_turn
                    await ws.send(json.dumps({
                        "type": "faceaudio_turn", "turn": direct_turn,
                    }))
                    await asyncio.wait_for(fw.send("reset"), timeout=FACE_SEND_TIMEOUT_S)
                    await asyncio.wait_for(
                        fw.send("turn:" + str(direct_turn)), timeout=FACE_SEND_TIMEOUT_S,
                    )
                    st["face_audio_turn_started"] = True
                await asyncio.wait_for(fw.send(chunk), timeout=FACE_SEND_TIMEOUT_S)
            except asyncio.TimeoutError:
                _diag(cid, "node.faceaudio_slow_dropped", timeout_s=FACE_SEND_TIMEOUT_S, path="forward")
                await _face_audio_failed(fw, "forward_timeout")
            except Exception:
                await _face_audio_failed(fw, "forward_error")
        await ws.send(chunk)

    async def _mark_first_audio(source):
        if not st.get("await_first") or st.get("last_in") is None:
            return
        # 2026-08-01 量測修正：起點改成「最後一次真的聽到人聲」（算法與理由見 reply_latency_ms）。
        latency_ms, basis = reply_latency_ms(
            time.monotonic(), st.get("last_voice_at") or 0.0, st["last_in"])
        st["await_first"] = False
        now = time.monotonic()
        turn_id = int(st.get("voice_turn_id") or 0)
        vad_stop_at = float(st.get("voice_turn_vad_stop_at") or 0.0)
        after_vad_ms = round(max(0.0, now - vad_stop_at) * 1000) if vad_stop_at else None
        _diag(
            cid, "node.first_audio", latency_ms=latency_ms, source=source,
            basis=basis, turn=turn_id, after_vad_ms=after_vad_ms,
        )
        try:
            await ws.send(json.dumps({
                "type": "voice_turn_timing",
                "stage": "voice_first_pcm",
                "turn": turn_id,
                "afterLastVoiceMs": latency_ms,
                "afterVadMs": after_vad_ms,
                "basis": basis,
                "source": source,
            }))
        except Exception:
            pass

    async def _send_lookup_cue(category, locale):
        cue_started = time.monotonic()
        # 貼題輪替（2026-07-25 去罐頭化）：用這通已經查過幾次當index，
        # 同一類問題問第二次就換下一句，不會整通電話都聽到同一句。
        phrase = live_lookup.cue_phrase(
            category, st["lookup_count"], locale=locale,
        )
        await ws.send(json.dumps({
            "type": "caption", "who": "nening", "text": phrase,
        }, ensure_ascii=False))
        try:
            # 2026-07-25 修正：句庫去罐頭化前，st["lookup_cue_task"] 是「先幫忙生好這
            # 唯一一句」的預熱任務，等它等於等這句音檔，值得 await。去罐頭化後它變成
            # 「把整個句庫都先生好」的背景任務（十幾句 TTS，實測可能跑好幾秒到幾十秒）——
            # 這裡若繼續 await 它，會變成每次查詢都被整個句庫的暖機拖住，首次查詢反而比
            # 修改前更慢（本機真跑測到整通卡到 30 秒逾時）。改成不等它，直接拿「這一句」：
            # _lookup_cue_pcm 自己有鎖＋快取，暖機已經做完就秒回，還沒做完就它自己單獨
            # 補一句（跟原本沒有暖機時的成本一樣，不會比修改前更差）。
            pcm = await asyncio.get_running_loop().run_in_executor(
                _VOICE_CUE_EXECUTOR, _lookup_cue_pcm, char, phrase, locale)
        except Exception as exc:
            pcm = b""
            _diag(cid, "node.lookup_cue_failed", err=f"{type(exc).__name__}:{str(exc)[:60]}")
        first_chunk = True
        for offset in range(0, len(pcm), 4800):
            await _forward_audio(pcm[offset:offset + 4800])
            if first_chunk:
                first_chunk = False
                await _mark_first_audio("lookup_cue")
            else:
                # 跟上說話速度慢慢送（0.1 秒的音、隔 0.08 秒送下一塊）：
                # 一口氣灌爆會把同線的臉部聲畫節拍打亂＝Edward 聽到的「這句很卡」。
                await asyncio.sleep(0.08)
        if pcm:
            await _forward_audio(LOOKUP_CUE_TAIL_PCM)
        _diag(
            cid, "node.lookup_cue_sent", audio=bool(pcm), out_bytes=len(pcm),
            phrase=phrase, category=category, locale=locale,
            latency_ms=round((time.monotonic() - cue_started) * 1000),
        )
        return bool(pcm)

    def _server_lookup_start(text, category, locale, how):
        """開一個代查任務；同一輪只開一次。前一個還在查就取消（他已經換問別的了）。"""
        old = st.get("srv_lookup_task")
        if old and not old.done():
            old.cancel()
        st["srv_lookup_seq"] = st.get("srv_turn_seq")
        task = asyncio.create_task(_server_lookup_run(text, category, locale, how))
        st["srv_lookup_task"] = task
        st["bg_tasks"].append(task)

    async def _server_lookup_check():
        """這一輪她第一次出聲（聲音或字幕）時判斷一次：他剛剛是不是在問會變動的事。

        是 → ①立刻送一句提示打斷她正要照印象講的那段、改成只說「我查一下」（原本那段的
        聲音與字幕在 srv_lookup_hold 期間不送 App）②同時開始查 ③查好塞回通話給她講。"""
        if st.get("srv_turn_checked", True):
            return
        if st.get("user_turn_started_at") is None:
            st["srv_turn_checked"] = True
            return
        text = (st.get("locale_user_transcript") or "").strip()
        if not text and int(st.get("provider_turn_out_bytes") or 0) < 48000:
            # 他的字幕偶爾比她的第一聲晚到；她講不到一秒前都再看一次。
            return
        st["srv_turn_checked"] = True
        locale = (st.get("voice_locale_profile") or voice_locale_session.current_profile())["responseLocale"]
        prev = st.get("srv_lookup_prev")
        recent = bool(prev and time.monotonic() - prev[2] < 180)
        category = live_lookup.detect_lookup_intent(text, locale, recent_lookup=recent)
        if not category:
            return
        st["srv_lookup_hold"] = True
        hold_id = int(st.get("srv_lookup_hold_id") or 0) + 1
        st["srv_lookup_hold_id"] = hold_id
        _diag(cid, "node.server_lookup_intent", category=category, text_chars=len(text))
        try:
            await session.send_client_content(
                turns=types.Content(role="user", parts=[types.Part(text=live_lookup.hold_cue(locale))]),
                turn_complete=True,
            )
        except Exception as exc:
            st["srv_lookup_hold"] = False
            _diag(cid, "node.server_lookup_cue_err", err=f"{type(exc).__name__}:{str(exc)[:60]}")

        async def _release_hold_later():
            # 保險：正常情況幾十毫秒內就會收到「被打斷」而放行；萬一沒收到，最多擋 2 秒。
            await asyncio.sleep(2.0)
            if st.get("srv_lookup_hold") and st.get("srv_lookup_hold_id") == hold_id:
                st["srv_lookup_hold"] = False
                _diag(cid, "node.server_lookup_hold_timeout")

        st["bg_tasks"].append(asyncio.create_task(_release_hold_later()))
        _server_lookup_start(text, category, locale, "intent")

    def _forget_bg_task(task):
        try:
            st["bg_tasks"].remove(task)
        except ValueError:
            pass

    async def _server_lookup_idle_check(input_seq):
        """他問完三秒她都沒出聲（對方偶爾整輪沒回應）——要查的問題照樣先接住、開始查。"""
        await asyncio.sleep(3.0)
        if (
            st.get("srv_input_seq") != input_seq
            or st.get("srv_turn_checked", True)
            or st.get("provider_turn_active")
            or int(st.get("provider_turn_out_bytes") or 0) > 0
        ):
            return
        _diag(cid, "node.server_lookup_idle_check")
        await _server_lookup_check()

    def _server_lookup_announced():
        """第二道：伺服器沒判到、她自己說了「我查一下」——照樣補查，不讓她承諾完沒下文。"""
        if (
            st.get("srv_lookup_hold")
            or st.get("user_turn_started_at") is None
            or st.get("srv_lookup_seq") == st.get("srv_turn_seq")
            or not live_lookup.model_announced_lookup(st.get("turn_ai_text"))
        ):
            return
        text = (st.get("locale_user_transcript") or "").strip()
        locale = (st.get("voice_locale_profile") or voice_locale_session.current_profile())["responseLocale"]
        if not text or live_lookup.is_health_question(text, locale):
            return
        prev = st.get("srv_lookup_prev")
        recent = bool(prev and time.monotonic() - prev[2] < 180)
        category = (
            live_lookup.detect_lookup_intent(text, locale, recent_lookup=recent)
            or live_lookup.CUE_CATEGORY_OTHER
        )
        _diag(cid, "node.server_lookup_announced", category=category, text_chars=len(text))
        _server_lookup_start(text, category, locale, "announced")

    async def _server_lookup_run(text, category, locale, how):
        started = time.monotonic()
        prev = st.get("srv_lookup_prev")
        previous = (prev[0], prev[1]) if (prev and category in (
            live_lookup.CUE_CATEGORY_FOLLOWUP, live_lookup.CUE_CATEGORY_DEEPER,
        )) else None
        # 「還有沒有」沿用原本那題當下一次追問的基準；「多講一點」之後的追問就接這一題。
        question = previous[0] if (previous and category == live_lookup.CUE_CATEGORY_FOLLOWUP) else text
        query = live_lookup.server_query(text, category, _today_label(locale), previous, locale)
        st["lookup_count"] += 1
        sources = 0
        try:
            result = await asyncio.wait_for(
                search_current_information(
                    cli, query, location, locale=locale, models=_server_lookup_models(),
                ),
                timeout=float(os.environ.get("MUNEA_SERVER_LOOKUP_TIMEOUT_SECONDS", "12")),
            )
            sources = result["sources"]
            st["lookup_sources"] += sources
            st["srv_lookup_prev"] = (question, result["text"], time.monotonic())
            injection = live_lookup.result_injection(result["text"], locale)
            outcome = "ok"
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            st["lookup_failures"] += 1
            injection = live_lookup.failure_injection(locale)
            outcome = type(exc).__name__
        lookup_ms = round((time.monotonic() - started) * 1000)
        # 等她把「我查一下」講完再塞（最多 6 秒）——塞進去會打斷她正在講的話。
        # 2026-12-04 錄音實測：3.8 送聲音比實際播放快，「送完了」不等於「App 播完了」；
        # 只看送完就塞，App 收到打斷訊號會把還沒播完的「我查一下」清掉（聽起來被切半句）。
        # 所以也要等 App 那頭估計播完（playout_head）。
        deadline = time.monotonic() + 6.0
        while time.monotonic() < deadline:
            now = time.monotonic()
            speaking = (
                st.get("srv_lookup_hold")
                or st.get("provider_audio_forwarding")
                or now < float(st.get("playout_head") or 0.0)
                or (
                    st.get("provider_turn_active")
                    and now - float(st.get("provider_turn_last_audio_at") or 0.0) < 0.7
                )
            )
            if not speaking:
                break
            await asyncio.sleep(0.1)
        try:
            await session.send_client_content(
                turns=types.Content(role="user", parts=[types.Part(text=injection)]),
                turn_complete=True,
            )
            st["lookup_result_at"] = time.monotonic()
        except Exception as exc:
            _diag(cid, "node.server_lookup_inject_err", err=f"{type(exc).__name__}:{str(exc)[:60]}")
            return
        _diag(
            cid, "node.server_lookup_done", outcome=outcome, how=how, category=category,
            sources=sources, lookup_ms=lookup_ms,
            total_ms=round((time.monotonic() - started) * 1000),
        )

    async def _run_live_lookup(fargs, cue_already_spoken=False):
        query = live_lookup.normalize_query((fargs or {}).get("query"))
        lookup_location = str((fargs or {}).get("location") or location or "").strip()[:80]
        active_profile = voice_locale_session.current_profile()
        response_locale = active_profile["responseLocale"]
        category = live_lookup.classify_query_topic(
            query, locale=response_locale,
        )  # 貼題過場話用：天氣/新聞/店家景點/其他
        st["lookup_count"] += 1
        st["lookup_requested_at"] = time.monotonic()
        asr_started = st.get("user_turn_started_at")
        _diag(
            cid, "node.lookup_requested", query_chars=len(query),
            has_location=bool(lookup_location), locale=response_locale,
            asr_to_lookup_ms=(round((st["lookup_requested_at"] - asr_started) * 1000)
                              if asr_started else 0),
        )
        if not query:
            st["lookup_failures"] += 1
            st["lookup_result_at"] = time.monotonic()
            st["lookup_waiting_answer"] = True
            _diag(cid, "node.lookup_failed", reason="empty_query", latency_ms=0)
            return {"status": "error", "error": "lookup_query_empty"}

        # 重試斷路器（7/16 深夜「一直重複我幫你查一下」事故）：查詢一直失敗時，
        # 模型會自動重試工具、每次重試又念一次過場句＝每 8 秒折磨一輪。
        # 連兩敗 → 120 秒冷卻：不查、不念、直接叫模型認錯收尾。
        _lk_now = time.monotonic()
        if st.get("lookup_block_until", 0) > _lk_now:
            _diag(cid, "node.lookup_suppressed", cooldown_s=round(st["lookup_block_until"] - _lk_now))
            return {
                "status": "error", "error": "lookup_unavailable",
                "instruction": live_lookup.failure_instruction(
                    "unavailable", response_locale,
                ),
            }

        _tool_event = asyncio.Event()
        st["tool_wait_active"] = True
        st["tool_wait_event"] = _tool_event
        st["tool_wait_voice_ms"] = 0.0

        if cue_already_spoken:
            cue_audio = True
            _diag(cid, "node.lookup_cue_sent", audio="model", out_bytes=0, latency_ms=0, category=category)
        elif _lk_now - st.get("lookup_cue_at", 0) < 30:
            # 過場句 30 秒內不重播（重試時默默查、不再「我幫你查一下」轟炸）
            cue_audio = False
            _diag(cid, "node.lookup_cue_skipped", reason="recently_played")
        else:
            st["lookup_cue_at"] = _lk_now
            cue_audio = await _send_lookup_cue(category, response_locale)
        network_started = time.monotonic()
        _diag(cid, "node.lookup_started", cue_audio=cue_audio, category=category)

        async def _send_wait_cue():
            # 查太久（備胎鏈換手時）不讓長輩對著沉默等：5.5 秒還沒回來就先安撫一句
            # （2026-07-25 去罐頭化：句庫輪替，不再固定唸同一句）
            await asyncio.sleep(5.5)
            wait_text = live_lookup.wait_phrase(
                st["lookup_count"], locale=response_locale,
            )
            try:
                pcm = await asyncio.get_running_loop().run_in_executor(
                    _VOICE_CUE_EXECUTOR, _lookup_wait_pcm, char, wait_text,
                    response_locale)
            except Exception:
                pcm = b""
            if not pcm:
                return
            await ws.send(json.dumps({
                "type": "caption", "who": "nening", "text": wait_text,
            }, ensure_ascii=False))
            first = True
            for offset in range(0, len(pcm), 4800):
                await _forward_audio(pcm[offset:offset + 4800])
                if first:
                    first = False
                else:
                    await asyncio.sleep(0.08)
            _diag(cid, "node.lookup_wait_cue_sent", out_bytes=len(pcm))

        wait_cue_task = asyncio.create_task(_send_wait_cue())
        st["bg_tasks"].append(wait_cue_task)
        try:
            result = await voice_tool_continuity.run_interruptible(
                search_current_information(
                    cli, query, lookup_location, locale=response_locale,
                ),
                _tool_event,
                float(os.environ.get("MUNEA_LOOKUP_TIMEOUT_SECONDS", "13")),
            )
        except voice_tool_continuity.ToolWaitInterrupted:
            st["tool_wait_interrupts"] += 1
            st["lookup_result_at"] = time.monotonic()
            st["lookup_waiting_answer"] = False
            _diag(
                cid,
                "node.lookup_cancelled_user_resumed",
                latency_ms=round((st["lookup_result_at"] - network_started) * 1000),
            )
            return {
                "status": "cancelled",
                "error": "user_resumed",
                "instruction": live_lookup.user_resumed_instruction(response_locale),
            }
        except asyncio.TimeoutError:
            st["lookup_failures"] += 1
            st["lookup_result_at"] = time.monotonic()
            st["lookup_waiting_answer"] = True
            _diag(
                cid, "node.lookup_failed", reason="timeout",
                latency_ms=round((time.monotonic() - network_started) * 1000),
            )
            st["lookup_fail_streak"] = st.get("lookup_fail_streak", 0) + 1
            if st["lookup_fail_streak"] >= 2:
                st["lookup_block_until"] = time.monotonic() + 120
            return {
                "status": "error", "error": "lookup_timeout",
                "instruction": live_lookup.failure_instruction(
                    "timeout", response_locale,
                ),
            }
        except Exception as exc:
            st["lookup_failures"] += 1
            st["lookup_result_at"] = time.monotonic()
            st["lookup_waiting_answer"] = True
            _diag(
                cid, "node.lookup_failed", reason=type(exc).__name__,
                latency_ms=round((time.monotonic() - network_started) * 1000),
            )
            st["lookup_fail_streak"] = st.get("lookup_fail_streak", 0) + 1
            if st["lookup_fail_streak"] >= 2:
                st["lookup_block_until"] = time.monotonic() + 120
            return {
                "status": "error", "error": "lookup_failed",
                "instruction": live_lookup.failure_instruction(
                    "failed", response_locale,
                ),
            }
        finally:
            # 查詢一有結果（成功或失敗）就取消「還在找」安撫句——別讓它插在答案中間
            wait_cue_task.cancel()
            if st.get("tool_wait_event") is _tool_event:
                st["tool_wait_active"] = False
                st["tool_wait_event"] = None
                st["tool_wait_voice_ms"] = 0.0

        st["lookup_fail_streak"] = 0
        st["lookup_block_until"] = 0.0
        st["lookup_sources"] += result["sources"]
        st["lookup_result_at"] = time.monotonic()
        st["lookup_waiting_answer"] = True
        _diag(
            cid, "node.lookup_done", sources=result["sources"],
            result_chars=len(result["text"]),
            latency_ms=round((st["lookup_result_at"] - network_started) * 1000),
        )
        return {
            "status": "ok",
            "answerMaterial": result["text"],
            "sourceCount": result["sources"],
        }

    async def _send_turn_tail():
        await _forward_audio(TURN_END_SILENCE_PCM)
        _diag(cid, "node.turn_tail", ms=TURN_END_SILENCE_MS)

    async def _send_hokkien_fallback(source):
        """Bypass the conversational model and speak one fixed Mandarin sentence."""
        caption = localization.TAIWANESE_HOKKIEN_FALLBACK
        await ws.send(json.dumps({"type": "caption", "who": "nening", "text": caption}))
        try:
            pcm = await asyncio.to_thread(_hokkien_fallback_pcm, char)
        except Exception as e:
            pcm = b""
            _diag(cid, "node.language_fallback_tts_err", err=f"{type(e).__name__}:{str(e)[:60]}")
        if pcm:
            for offset in range(0, len(pcm), 4800):
                chunk = pcm[offset:offset + 4800]
                await _forward_audio(chunk)
                await asyncio.sleep(0)
            await _send_turn_tail()
            await _finish_face_audio_turn()
        await ws.send(json.dumps({"type": "turn_complete"}))
        _diag(cid, "node.language_fallback", source=source, out_bytes=len(pcm))

    # 2026-08-10 移除 _send_safe_mandarin_tts()：它是「唸不準就換一個安全配音把整段
    # 重唸一次」的最後手段，唯一呼叫點是 mandarin_pronunciation 那條路。那條路已經改成
    # 只記錄不攔（見下方 node.mandarin_pronunciation_seen），所以這支永遠不會再被呼叫。
    # 留著只會讓下一個讀的人以為系統還會換聲線——Edward 8/10 真機聽到的
    #「突然跳出一個不同聲音的人」就是它。台語輸出的收尾走 _send_hokkien_fallback()，不受影響。

    async def _retry_mandarin_output():
        cue = (
            "（最高優先系統修正，絕對不要唸出提示內容：上一個回答因為含有未開放的台語而沒有播放。"
            "請立刻保留原意重新回答，只能使用自然台灣華語，不可出現任何台語字詞、羅馬字或模仿發音；"
            "不要解釋為什麼重說，也不要提到系統。）"
            + localization.taiwan_mandarin_pronunciation_guard_instruction("zh-TW")
        )
        await session.send_client_content(
            turns=types.Content(role="user", parts=[types.Part(text=cue)]),
            turn_complete=True,
        )
        _diag(cid, "node.language_retry")

    def _invalidate_short_opening_recovery(reason):
        """Cancel a pending dead-air recovery when real activity wins the race."""
        task = st.get("short_opening_recovery_task")
        st["short_opening_activity_seq"] = int(
            st.get("short_opening_activity_seq") or 0
        ) + 1
        st["short_opening_recovery_task"] = None
        # Once the recovery prompt has been committed, its provider audio is
        # the expected winner—not a reason to cancel the task before it emits
        # the observable recovery event.
        if st.get("short_opening_recovery_active"):
            return
        if task and not task.done() and task is not asyncio.current_task():
            task.cancel()
            _diag(cid, "node.short_opening_recovery_cancelled", reason=reason)

    async def _recover_short_opening(activity_seq, input_bytes):
        try:
            await asyncio.sleep(SHORT_OPENING_RECOVERY_MS / 1000.0)
            if activity_seq != int(st.get("short_opening_activity_seq") or 0):
                return
            if not should_recover_short_opening(
                input_bytes=input_bytes,
                non_silent=True,
                asr_turns=st.get("asr_turns"),
                assistant_output_bytes=st.get("out"),
                recoveries=st.get("short_opening_recoveries"),
            ):
                return
            st["short_opening_recoveries"] = int(
                st.get("short_opening_recoveries") or 0
            ) + 1
            st["short_opening_recovery_active"] = True
            active_profile = (
                st.get("voice_locale_profile")
                or voice_locale_session.current_profile()
            )
            cue = (
                "（最高優先系統提示，絕對不要唸出提示內容：使用者剛才確實說了一句很短的開場，"
                "但語音辨識沒有成功完成。請立刻用目前回覆語言，溫暖、自然地用一句話表示你有在聽，"
                "並請對方再說一次。不要猜測對方剛才說了什麼，不要道歉，不要解釋技術原因。）"
                # 跟開場同一個坑：3.8 的提示尾巴再接語言規則，她之後整通會唸免責聲明。
                + greet_language_tail(active_profile)
            )
            await session.send_client_content(
                turns=types.Content(role="user", parts=[types.Part(text=cue)]),
                turn_complete=True,
            )
            await ws.send(json.dumps({
                "type": "short_turn_recovery",
                "reason": "uncommitted_short_opening",
            }))
            _diag(
                cid,
                "node.short_opening_recovery",
                input_bytes=input_bytes,
                wait_ms=SHORT_OPENING_RECOVERY_MS,
                recovery=st["short_opening_recoveries"],
            )
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            st["short_opening_recovery_active"] = False
            _diag(
                cid,
                "node.short_opening_recovery_error",
                err=f"{type(exc).__name__}:{str(exc)[:80]}",
            )
        finally:
            if st.get("short_opening_recovery_task") is asyncio.current_task():
                st["short_opening_recovery_task"] = None

    async def _arm_language_block(source):
        if st.get("language_block"):
            return
        st["language_block"] = True
        st["language_block_source"] = source
        st["language_block_count"] += 1
        await ws.send(json.dumps({"type": "interrupted"}))
        await _reset_face_audio_turn("language_block")
        _diag(cid, "node.language_block", source=source)

    async def _block_reasoning_leak(markers):
        """她開始把內部推理稿講出來：切掉這一輪的聲音與字幕，立刻請她重講。

        聲音是照講話速度生出來的，稿子一講就是幾分鐘——等它自己講完才重來，
        長輩要對著沒聲音的畫面等好幾分鐘。所以不等：修正提示當下就送，對方收到
        會馬上中斷舊的那一輪（實測中斷與收尾訊號同一瞬間到），新的一輪接著開始。
        """
        st["reasoning_leak_count"] += 1
        # 守護腦這一輪已經排了安全導引（他講到自傷、急症、受暴……）：導引不能等重講
        # 講完才給，更不能變成「請你再說一次」——直接當成重講的內容送。同一回合再被
        # 攔下，也沿用同一份導引。
        safety_cues = list(st.get("pending_cues") or []) or list(
            st.get("reasoning_leak_safety_cues") or [])
        cue = voice_reasoning_leak.cue_for_attempt(st["reasoning_leak_redos"], safety_cues)
        redo = cue is not None
        # 已經送出去的那幾個字不留在守護腦視窗與通話紀錄裡（內容是說明書本身）。
        st["ai_buf"] = ""
        st["turn_ai_text"] = ""
        st["turn_ai_raw_tail"] = ""
        st["leak_scan_text"] = ""
        await _arm_language_block("reasoning_leak")
        _diag(
            cid, "node.reasoning_leak_blocked",
            markers=",".join(markers), redo=redo,
            redos=st["reasoning_leak_redos"], model=MODEL,
        )
        if not redo:
            return
        st["reasoning_leak_redos"] += 1
        try:
            await session.send_client_content(
                turns=types.Content(
                    role="user",
                    parts=[types.Part(text=cue)],
                ),
                turn_complete=True,
            )
            st["reasoning_leak_cue_sent"] = True
            st["reasoning_leak_drop_captions"] = True
            if safety_cues:
                st["reasoning_leak_safety_cues"] = safety_cues
                st["pending_cues"] = []
                # 她這一輪是在回應安全導引：跟平常送導引一樣，別再對她的字幕排第二句校正。
                st["guardian_internal_followup_active"] = True
                st["guardian_internal_followup_sources"] = ("guardian",)
                _diag(cid, "guardian.cue_sent", count=len(safety_cues), via="reasoning_leak_redo")
        except Exception as exc:
            _diag(
                cid, "node.reasoning_leak_cue_err",
                err=f"{type(exc).__name__}:{str(exc)[:80]}",
            )

    def _is_late_leak_caption(msg):
        """被中斷的那一輪，字幕會比收尾訊號晚到一小段（實測「時候，千萬」這種殘句）。
        請她重講之後、新的聲音出來之前到的字幕都算舊輪的：不顯示、也不拿來再判一次——
        不然殘句裡剛好有兩個記號，會把正在重講的那一輪又打斷。"""
        return bool(
            st.get("reasoning_leak_drop_captions") and not getattr(msg, "data", None)
        )

    async def from_browser():
        async for message in ws:
            if isinstance(message, (bytes, bytearray)):
                n = len(message)
                st["in"] += n
                st["last_in"] = time.monotonic()
                # 2026-08-01：原本這裡每收一格麥克風封包就重新舉手要量 first_audio，
                # 等於一輪內反覆量、而且起點永遠是「剛剛那一格」。改成只在真的聽到
                # 人聲時舉手（見下方門檻判斷），一輪一次、起點是他講的最後一聲。
                if st.get("greet_requested") and not st.get("opening_window_complete") and not st.get("opening_voice_detected"):
                    try:
                        samples = memoryview(message).cast("h")
                        if samples:
                            rms = (sum(int(v) * int(v) for v in samples) / len(samples)) ** 0.5
                            if rms >= 700:
                                st["opening_voice_detected"] = True
                                _diag(cid, "node.opening_voice_detected", rms=round(rms))
                    except Exception:
                        pass
                if not st["first_mic"]:
                    st["first_mic"] = True
                    _diag(cid, "node.mic_uplink", ms=round((st["last_in"] - t0) * 1000))
                    # 2026-08-12（Edward：「為什麼不等真的接通才顯示接通」）：把「你的聲音
                    # 真的送得進來」回報給 App——App 的叮聲與「接通了」提示等這一句才亮。
                    # 8/10 有兩通整通 in_bytes=0 卻照樣顯示接通，就是缺這一格證明。
                    try:
                        await ws.send(json.dumps({"type": "uplink_ok"}))
                    except Exception:
                        pass
                # 回音濾網（病歷 a 快藥）：她出聲期間＋殘響窗內，低能量上行＝喇叭漏回來的
                # 自己聲音 → 丟棄；正常音量直說天生高於門檻、插話照常穿透。voice_echo_guard.py。
                _eg_now = time.monotonic()
                # v2：窗以「手機大概播到哪」為準（in_playout_window）；送出時間窗當後備。
                _eg_window = (in_playout_window(_eg_now, st.get("playout_head"))
                              or in_output_window(_eg_now, st.get("last_out")))
                # 2026-07-30 熱門檻：她講話中（水位在前方）要求更大聲才算真插話——
                # 治「喇叭開大→她自己的聲音被當插話→講到一半自己閉嘴」（telemetry 實錘）
                _eg_rms = frame_rms(message)
                _eg_hot = speaker_threshold(playout_active=bool(
                    st.get("playout_head") and _eg_now < st.get("playout_head")
                ))
                _voice_frame_ms = len(message) / float(16000 * 2) * 1000.0
                _above_voice_threshold = _eg_rms >= _eg_hot
                if not st.get("first_non_silent_mic") and _eg_rms >= 700:
                    st["first_non_silent_mic"] = True
                    _diag(
                        cid, "node.first_non_silent_mic",
                        ms=round((_eg_now - t0) * 1000), rms=round(_eg_rms),
                    )

                # A semantic hold is only converted into a real continuation
                # after sustained microphone evidence. One loud frame is not
                # enough; that would turn a door knock into a cancelled reply.
                if (
                    st.get("semantic_hold_until", 0.0) > _eg_now
                    and not st.get("semantic_hold_resumed")
                ):
                    _hold_voice_ms, _hold_resumed = voice_tool_continuity.sustained_voice_ms(
                        st.get("semantic_hold_voice_ms", 0.0),
                        _above_voice_threshold,
                        _voice_frame_ms,
                        trigger_ms=120,
                    )
                    st["semantic_hold_voice_ms"] = _hold_voice_ms
                    if _hold_resumed:
                        st["semantic_hold_resumed"] = True
                        adaptive = _record_semantic_adaptation(True, _eg_now)
                        _diag(
                            cid,
                            "node.semantic_turn_active_resumed",
                            reason=st.get("semantic_hold_reason") or "unknown",
                            evidence_ms=round(_hold_voice_ms),
                            continuation_ewma_ms=adaptive["continuation_ewma_ms"],
                        )

                # Read-only lookup work is cancellable when the person resumes.
                # The event wakes the lookup coroutine; microphone streaming to
                # Gemini continues normally, so the latest utterance wins.
                _tool_event = st.get("tool_wait_event")
                if st.get("tool_wait_active") and _tool_event is not None and not _tool_event.is_set():
                    _tool_voice_ms, _tool_resumed = voice_tool_continuity.sustained_voice_ms(
                        st.get("tool_wait_voice_ms", 0.0),
                        _above_voice_threshold,
                        _voice_frame_ms,
                        trigger_ms=180,
                    )
                    st["tool_wait_voice_ms"] = _tool_voice_ms
                    if _tool_resumed:
                        _tool_event.set()
                        _diag(
                            cid,
                            "node.tool_wait_user_resumed",
                            evidence_ms=round(_tool_voice_ms),
                        )
                # Two-phase barge-in: after barge_in_start, retain a short copy of
                # the already-captured microphone onset. Do not forward or drop it
                # until the commit message arrives and the server has judged the
                # actual audio evidence. A stale start self-clears after one second.
                _pending_barge = st.get("pending_barge_in")
                if _pending_barge:
                    if _eg_now - _pending_barge.get("started_at", 0.0) <= 1.0:
                        _frame_ms = len(message) / float(16000 * 2) * 1000.0
                        _pending_barge["frames"].append((bytes(message), _eg_rms, _frame_ms))
                        if len(_pending_barge["frames"]) > 32:
                            del _pending_barge["frames"][:-32]
                        continue
                    st["pending_barge_in"] = None
                    _diag(cid, "node.barge_in_evidence_timeout")
                if _eg_window and _eg_rms >= _eg_hot:
                    st["last_hot_voice_at"] = _eg_now   # 窗內聽到真的夠大聲＝可信的人聲（插話裁判的依據）
                if _eg_rms >= _eg_hot:
                    # 2026-08-01 反應時間量測的起點：這一格夠大聲＝他正在講話。
                    # 他講整句的期間這裡會一直更新，所以停下來的那一刻就是「他講完」。
                    # （她講話中時 _eg_hot 是熱門檻、殘響不會誤算成人聲；她沒講話時就是原門檻。）
                    st["last_voice_at"] = _eg_now
                    st["await_first"] = True
                    if st.get("short_opening_recovery_task"):
                        _invalidate_short_opening_recovery("new_user_audio")
                if (_eg_window and guard_enabled() and _eg_rms < _eg_hot
                        and not his_turn(st.get("last_voice_at"), st.get("last_out"), st.get("playout_head"))):
                    st["echo_dropped"] += 1
                    if st["echo_dropped"] == 1 or st["echo_dropped"] % 200 == 0:
                        _diag(cid, "node.echo_guard_dropped", count=st["echo_dropped"])
                    continue
                st["short_opening_input_bytes"] = int(
                    st.get("short_opening_input_bytes") or 0
                ) + len(message)
                if _eg_rms >= 700:
                    st["short_opening_non_silent"] = True
                await session.send_realtime_input(
                    audio=types.Blob(data=bytes(message), mime_type="audio/pcm;rate=16000")
                )
                st["voice_resume"].mic(_voice_frame_ms, _above_voice_threshold)
            else:
                try:
                    obj = json.loads(message)
                except Exception:
                    continue
                t = obj.get("type")
                if t == "greet":
                    # App 原本等第一個 AI 音訊封包才開麥，模型稍慢時會吃掉
                    # 使用者前幾句 Hello。先用既有事件解除收音門檻；接著生成的
                    # 招呼仍可被正常插話，不新增 App 協定也不碰正在施工的 app.js。
                    if st.get("greet_requested"):
                        _diag(cid, "node.proactive_greet_ignored", reason="duplicate_request")
                        continue
                    st["greet_requested"] = True
                    await ws.send(json.dumps({"type": "turn_complete", "phase": "greet_input_ready"}))
                    greet_task = asyncio.create_task(_warm_then_greet(obj.get("relay"), obj.get("care")))
                    st["bg_tasks"].append(greet_task)
                elif t == "action_result":
                    action_id = str(obj.get("id") or "")
                    pending = st["action_results"].get(action_id)
                    if pending and not pending.done():
                        pending.set_result(obj)
                elif t == "nudge":
                    await _do_nudge(int(obj.get("level", 1)))   # App 偵測到使用者一直沒講話 → 寧寧溫柔提醒（省點）
                elif t == "text" and obj.get("text"):
                    st["last_in"] = time.monotonic()
                    st["await_first"] = True
                    locale_turn = _resolve_locale_turn(obj["text"])
                    active_profile = (
                        locale_turn["profile"] if locale_turn
                        else voice_locale_session.current_profile()
                    )
                    if (
                        active_profile["responseLocale"] == "zh-TW"
                        and localization.requires_taiwanese_hokkien_fallback(obj["text"])
                        and not localization.mentions_body_signal(obj["text"])
                    ):
                        await _send_hokkien_fallback("text_input")
                    else:
                        prompt = (
                            str(obj["text"])
                            + active_profile["replyLanguageInstruction"]
                            + active_profile["regionalSafetyInstruction"]
                        )
                        await session.send_client_content(
                            turns=types.Content(role="user", parts=[types.Part(text=prompt)]),
                            turn_complete=True,
                        )
                elif t == "audio_end":
                    short_input_bytes = int(st.get("short_opening_input_bytes") or 0)
                    short_non_silent = bool(st.get("short_opening_non_silent"))
                    st["short_opening_input_bytes"] = 0
                    st["short_opening_non_silent"] = False
                    if st.get("short_opening_recovery_task"):
                        _invalidate_short_opening_recovery("new_audio_end")
                    try:
                        raw_reported_tail_ms = int(obj.get("trailing_silence_ms") or 0)
                    except (TypeError, ValueError):
                        raw_reported_tail_ms = 0
                    reported_tail_ms = max(
                        0, min(
                            PROVIDER_EXPLICIT_TURN_TAIL_MS,
                            raw_reported_tail_ms,
                        )
                    )
                    provider_pad_ms = (
                        max(0, PROVIDER_EXPLICIT_TURN_TAIL_MS - reported_tail_ms)
                        if VOICE_ENGINE == "vertex25" else 0
                    )
                    _diag(
                        cid,
                        "node.audio_stream_end",
                        reason=str(obj.get("reason") or "client")[:48],
                        first_non_silent=bool(st.get("first_non_silent_mic")),
                        reported_tail_ms=reported_tail_ms,
                        provider_pad_ms=provider_pad_ms,
                    )
                    if provider_pad_ms:
                        await session.send_realtime_input(
                            audio=types.Blob(
                                data=b"\x00\x00" * int(16000 * provider_pad_ms / 1000),
                                mime_type="audio/pcm;rate=16000",
                            )
                        )
                    await session.send_realtime_input(audio_stream_end=True)
                    if should_recover_short_opening(
                        input_bytes=short_input_bytes,
                        non_silent=short_non_silent,
                        asr_turns=st.get("asr_turns"),
                        assistant_output_bytes=st.get("out"),
                        recoveries=st.get("short_opening_recoveries"),
                    ):
                        activity_seq = int(st.get("short_opening_activity_seq") or 0)
                        recovery_task = asyncio.create_task(
                            _recover_short_opening(activity_seq, short_input_bytes)
                        )
                        st["short_opening_recovery_task"] = recovery_task
                        st["bg_tasks"].append(recovery_task)
                        _diag(
                            cid,
                            "node.short_opening_recovery_armed",
                            input_bytes=short_input_bytes,
                            wait_ms=SHORT_OPENING_RECOVERY_MS,
                        )
                elif t == "barge_in_start":
                    # Buffer the ordered evidence frames that follow. Existing
                    # clients send pre-duck pre-roll only; fixed clients append a
                    # declared post-duck tail so the destructive decision can use
                    # fresh microphone evidence while retaining the first syllable.
                    _bi_started_at = time.monotonic()
                    try:
                        _post_duck_frames = min(12, max(0, int(obj.get("post_duck_frames") or 0)))
                    except (TypeError, ValueError):
                        _post_duck_frames = 0
                    try:
                        _post_duck_sustain_ms = min(120, max(60, int(obj.get("post_duck_sustain_ms") or 80)))
                    except (TypeError, ValueError):
                        _post_duck_sustain_ms = 80
                    st["pending_barge_in"] = {
                        "started_at": _bi_started_at,
                        "sustain_ms": obj.get("sustain_ms", 150),
                        "playout_active": in_playout_window(_bi_started_at, st.get("playout_head")),
                        "post_duck_frames": _post_duck_frames,
                        "post_duck_sustain_ms": _post_duck_sustain_ms,
                        "frames": [],
                    }
                    _diag(cid, "node.barge_in_evidence_started",
                          frames=obj.get("evidence_frames") or 0,
                          post_duck_frames=_post_duck_frames,
                          playout_active=st["pending_barge_in"]["playout_active"])
                elif t == "barge_in":
                    # 2026-07-30 插話裁判（治「喇叭開大→她自己的聲音觸發手機端插話→自己閉嘴」）：
                    # 手機端的插話偵測分不出「你在說話」跟「她自己的大聲回音」（退回手機播音
                    # 模式時系統回音消除顧不到那條路、7/16 已點名）。新 App 先送 start、
                    # 再送預捲音訊、最後 commit；伺服器用同一個持續人聲規則判斷，通過後才把
                    # 留住的開頭交給 Gemini。舊 App 沒有 start 時，保留 0.6 秒熱門檻判法。
                    _bi_now = time.monotonic()
                    _pending_barge = st.get("pending_barge_in")
                    st["pending_barge_in"] = None
                    _evidence_ms = 0.0
                    _onset_index = 0
                    _evidence_basis = "legacy"
                    _evidence_threshold = 0.0
                    if _pending_barge:
                        _levels = [(rms, frame_ms) for _, rms, frame_ms in _pending_barge["frames"]]
                        _post_duck_frames = min(
                            len(_levels),
                            max(0, int(_pending_barge.get("post_duck_frames") or 0)),
                        )
                        if _post_duck_frames:
                            # New clients keep collecting microphone frames after
                            # the speaker has been ducked.  Judge only that tail:
                            # real nearby speech continues, speaker echo collapses.
                            _decision_levels = _levels[-_post_duck_frames:]
                            _decision_sustain_ms = _pending_barge.get("post_duck_sustain_ms", 80)
                            _minimum_evidence_ms = 60.0
                            _verdict = decide_speaker_evidence(
                                _decision_levels,
                                playout_active=False,
                                after_duck=True,
                                sustain_ms=_decision_sustain_ms,
                                minimum_ms=_minimum_evidence_ms,
                            )
                        else:
                            # Existing installed clients only send pre-duck
                            # pre-roll.  Their adaptive threshold is not safe for
                            # a destructive interruption while the assistant is
                            # playing, so apply the dedicated hot evidence gate.
                            _decision_levels = _levels
                            _decision_sustain_ms = _pending_barge["sustain_ms"]
                            _playout_active = bool(_pending_barge.get("playout_active"))
                            _minimum_evidence_ms = 120.0
                            _verdict = decide_speaker_evidence(
                                _decision_levels,
                                playout_active=_playout_active,
                                after_duck=False,
                                sustain_ms=_decision_sustain_ms,
                                minimum_ms=_minimum_evidence_ms,
                            )
                        _accepted = _verdict["accepted"]
                        _evidence_ms = _verdict["evidence_ms"]
                        _onset_index = _verdict["onset_index"]
                        _evidence_threshold = _verdict["threshold"]
                        _evidence_basis = _verdict["basis"]
                        # Acceptance uses the safe decision slice above, but
                        # replay still starts at the original speech onset so a
                        # genuine interruption does not lose its first syllable.
                        _, _, _onset_index = sustained_voice_evidence(
                            _levels,
                            speaker_threshold(
                                playout_active=bool(_pending_barge.get("playout_active")),
                                after_duck=False,
                            ),
                            _pending_barge["sustain_ms"],
                        )
                    else:
                        # Evidence-free legacy clients cannot obtain a second,
                        # hidden speaker verdict. Reject the destructive action;
                        # current clients always use start -> PCM -> commit.
                        _accepted = False
                        _evidence_basis = "legacy_missing_evidence"
                    if not _accepted:
                        st["barge_in_rejected"] = st.get("barge_in_rejected", 0) + 1
                        _diag(cid, "node.barge_in_rejected_echo",
                              count=st["barge_in_rejected"], evidence_ms=round(_evidence_ms),
                              evidence_basis=_evidence_basis,
                              threshold_pcm=round(_evidence_threshold))
                        try:
                            await ws.send(json.dumps({"type": "barge_in_ack", "accepted": False,
                                                      "reason": "echo", "evidence_ms": round(_evidence_ms),
                                                      "evidence_basis": _evidence_basis}))
                        except Exception:
                            pass
                        continue
                    _may_resume = st["voice_resume"].stopped(_bi_now, st.get("playout_head"))
                    st["playout_head"] = 0.0   # App 已清掉未播聲音，回音窗立刻收
                    st["client_barge_in"] = True
                    st["barge_in_count"] += 1
                    if _evidence_basis == "post_duck":
                        st["barge_post_duck_accepted"] += 1
                    elif _evidence_basis.startswith("pre_duck"):
                        st["barge_pre_duck_accepted"] += 1
                    st["last_voice_at"] = _bi_now
                    st["await_first"] = True
                    # 先回 App 再補送他的開頭：補送要一點時間，回覆晚到的話，App 會把她新的一句當成舊的丟掉。
                    await ws.send(json.dumps({"type": "barge_in_ack", "accepted": True,
                                              "evidence_ms": round(_evidence_ms),
                                              "evidence_basis": _evidence_basis}))
                    # Replay from one frame before the detected onset so the
                    # user's first consonant is not lost, without replaying the
                    # whole assistant-echo window.
                    if _pending_barge:
                        for _audio, _, _ in _pending_barge["frames"][max(0, _onset_index - 1):]:
                            await session.send_realtime_input(
                                audio=types.Blob(data=_audio, mime_type="audio/pcm;rate=16000")
                            )
                    await _reset_face_audio_turn("client_barge_in")
                    if _may_resume:
                        _resume_task = asyncio.create_task(_carry_on_if_nobody_spoke())
                        st["bg_tasks"].append(_resume_task)
                        _resume_task.add_done_callback(_forget_bg_task)
                    _diag(cid, "node.client_barge_in", evidence_ms=round(_evidence_ms),
                          evidence_basis=_evidence_basis,
                          threshold_pcm=round(_evidence_threshold))
                elif t == "faceaudio":
                    # {"type":"faceaudio","on":true,"url":"..."} 開＝伺服器對伺服器直送雲端臉；on:false 或掛斷＝收線
                    if obj.get("on") and not face_direct_enabled():
                        # 直送路總開關（2026-08-10 晚 · Edward 1.0.60 實測災情後裝）：
                        # 直送要三邊同時到位（伺服器＋App＋顯卡上的臉引擎），任何一邊沒跟上就會
                        # 「她要講話卡住／聲音斷／臉凍住／使用者講話沒人聽」。關掉時明白回
                        # on:false，App 會自動退回舊走法（聲音繞手機轉送臉機）——
                        # 不用重包 App、不用動顯卡。等三邊都驗齊再開回來。
                        await ws.send(json.dumps({
                            "type": "faceaudio_status", "on": False,
                            "reason": "direct_disabled",
                        }))
                        _diag(cid, "node.faceaudio_direct_disabled")
                    elif obj.get("on"):
                        direct_on = await _face_audio_on(
                            obj.get("url") or "",
                            obj.get("session") or "",
                            obj.get("token") or call_token,
                        )
                        await ws.send(json.dumps({
                            "type": "faceaudio_status", "on": bool(direct_on),
                            "reason": "ready" if direct_on else "connect_failed",
                        }))
                        st["face_audio_enabled"] = bool(direct_on)
                        ready = st.get("face_audio_ready")
                        if ready:
                            ready.set()
                    else:
                        await _face_audio_off()
                        await ws.send(json.dumps({
                            "type": "faceaudio_status", "on": False,
                            "reason": "client_disabled",
                        }))

    # watchdog 原地補回合時，下一塊 provider 音訊要等 App／Avatar 舊回合收乾淨再進來，
    # 避免舊 tail 與新一句 PCM 互相穿插。
    turn_recovery_done = asyncio.Event()
    turn_recovery_done.set()

    async def _carry_on_if_nobody_spoke():
        """她被喊停了。Google 收滿一秒安靜還是沒聽到他講話＝喊錯了，讓她從那一句的開頭接著講。"""
        resume = st["voice_resume"]
        while resume.waiting:
            await asyncio.sleep(0.1)
            now = time.monotonic()
            if resume.expired(now):
                resume.heard_him()
            if not resume.due(now) or st.get("provider_audio_forwarding"):
                continue
            if (st.get("language_block") or st.get("tool_wait_active") or st.get("lookup_waiting_answer")
                    or st.get("srv_lookup_hold") or st.get("relay_greet_id") or st.get("semantic_hold_reason")
                    or st.get("provider_turn_recovery_in_progress")):
                resume.heard_him()   # 正在查資料、轉達家人的話、或那句本來就被攔下：不接
                return
            pcm, words = resume.take()
            if not pcm:
                return
            still_coming = bool(st.get("provider_turn_active"))
            turn_recovery_done.clear()   # Google 接下來的聲音排在後面，不會插進來
            st["client_barge_in"] = False
            try:
                # App（1.0.80 起都一樣）收到這一則就不再丟她的聲音。
                await ws.send(json.dumps({"type": "turn_complete", "phase": "barge_in_false"}))
                if words:
                    await ws.send(json.dumps({"type": "caption", "who": "nening", "text": words}))
                    st["ai_buf"] = (st["ai_buf"] + words)[-200:]
                    if still_coming:
                        st["turn_ai_text"] = ((st.get("turn_ai_text") or "") + words)[-800:]
                    _spawn_guardian_watch(st, guardian_watch(
                        cid, "ai", st["ai_buf"], st, session,
                        turn_id=st.get("guardian_real_turn_id", 0),
                        allow_cue=not st.get("guardian_internal_followup_active"),
                    ))
                for offset in range(0, len(pcm), 24000):
                    await _forward_audio(pcm[offset:offset + 24000])
                if still_coming:
                    st["provider_turn_last_audio_at"] = time.monotonic()
                    st["await_first"] = False   # 這是接著講，不是新的回答，不能算進反應時間
                else:
                    await _send_turn_tail()
                    await _finish_face_audio_turn()
                    await ws.send(json.dumps({"type": "turn_complete"}))
                    resume.turn_done()
                _diag(cid, "node.barge_in_false_resumed", audio_ms=round(len(pcm) / 48), still_coming=still_coming)
            finally:
                turn_recovery_done.set()

    async def from_live():
        # session.receive() 每輪結束就收（SDK 行為）；外層 while 讓「一輪接完再等下一輪」＝多輪對話不斷。
        # 2026-07-25 通話延長：整段包一層 try/except——GoAway 預警後底層連線遲早會被
        # Gemini 收掉，這是「預期中的收線」，跟真的斷線／出錯要分開處理；回傳值
        # "reconnect" 交給外層換一條底層連線接著講，"ended" 才是這通真的結束了。
        observed_recovery_seq = int(st.get("provider_turn_recovery_seq") or 0)

        def _sync_recovered_turn_counters():
            nonlocal observed_recovery_seq, turn_out, turn_max_gap_ms, turn_last_out
            current = int(st.get("provider_turn_recovery_seq") or 0)
            if current == observed_recovery_seq:
                return
            observed_recovery_seq = current
            turn_out = 0
            turn_max_gap_ms = 0.0
            turn_last_out = None

        try:
            while True:
                st["face_audio_turn_started"] = False
                turn_out = 0
                turn_max_gap_ms = 0.0   # 這一輪送聲音時，相鄰兩塊之間最久的一次空檔（抖動指標）
                turn_last_out = None    # 這一輪送出的上一塊聲音是幾點（2026-08-01：抖動只跟同一輪比）
                got = False
                async for msg in session.receive():
                    got = True
                    await turn_recovery_done.wait()
                    _sync_recovered_turn_counters()
                    # 每輪的真實用量（2026-08-12 Edward「去實際計算一下」）：
                    # 在這之前，「說明書貴不貴、聲音貴不貴」全靠推估——因為我們**根本沒在量**。
                    # 這裡把伺服器回報的用量原樣記下來，一天就有真數字可以算錢、可以決定
                    # 要不要把說明書存起來。拿不到就安靜跳過，絕不影響通話。
                    _um = getattr(msg, "usage_metadata", None)
                    if _um is not None:
                        try:
                            _by_kind = {}
                            for _d in (getattr(_um, "response_tokens_details", None) or []) + \
                                      (getattr(_um, "prompt_tokens_details", None) or []):
                                _mod = getattr(getattr(_d, "modality", None), "name", None) \
                                    or str(getattr(_d, "modality", "") or "?")
                                _by_kind[_mod] = _by_kind.get(_mod, 0) + (getattr(_d, "token_count", 0) or 0)
                            st["usage_prompt"] = st.get("usage_prompt", 0) + (getattr(_um, "prompt_token_count", 0) or 0)
                            st["usage_output"] = st.get("usage_output", 0) + (getattr(_um, "response_token_count", 0) or 0)
                            st["usage_cached"] = st.get("usage_cached", 0) + (getattr(_um, "cached_content_token_count", 0) or 0)
                            _agg = st.setdefault("usage_by_modality", {})
                            for _k, _v in _by_kind.items():
                                _agg[_k] = _agg.get(_k, 0) + _v
                            # 2026-08-13：總帳原本印 turn_count，但那個欄位從來沒有人寫，
                            # 每通都印 turns=0——於是「一通幾輪、每輪多少」算不出來，
                            # 而那正是我們補這套計量要回答的問題。改成數這裡自己收到幾次用量。
                            st["usage_turns"] = st.get("usage_turns", 0) + 1
                            _diag(cid, "usage.turn",
                                  prompt=getattr(_um, "prompt_token_count", 0) or 0,
                                  output=getattr(_um, "response_token_count", 0) or 0,
                                  cached=getattr(_um, "cached_content_token_count", 0) or 0,
                                  by_modality=_by_kind)
                        except Exception:
                            pass
                    # 通話延長（2026-07-25）：GoAway＝伺服器預告「這條底層連線快到期了」
                    # （time_left 通常留了緩衝，不是馬上斷）；session_resumption_update
                    # 帶新的 handle，之後重連要帶著這個 handle 才能接上同一通邏輯電話。
                    # 這兩種訊息沒有 server_content，跟其他訊息並存在同一個 receive() 迴圈裡。
                    go_away = getattr(msg, "go_away", None)
                    if go_away is not None:
                        seconds = _parse_duration_seconds(getattr(go_away, "time_left", None))
                        st["goaway_pending"] = True
                        st["goaway_deadline"] = time.monotonic() + max(0.0, seconds - GOAWAY_RECONNECT_MARGIN_S)
                        _diag(cid, "node.goaway", time_left=getattr(go_away, "time_left", None) or "-")
                    sru = getattr(msg, "session_resumption_update", None)
                    if sru is not None and getattr(sru, "resumable", False) and getattr(sru, "new_handle", None):
                        st["resumption_handle"] = sru.new_handle
                        _diag(cid, "node.session_resumption_update")
                    sc = getattr(msg, "server_content", None)
                    # watchdog 已經替 App／Avatar 宣告上一輪結束後，provider 偶爾仍會
                    # 補送同一輪的尾音或字幕。這些資料若重新開啟 provider_turn_active，
                    # 就會變成使用者什麼都沒說、寧寧卻把上一段再講一次。保留 pending
                    # 直到真正的 turn_complete 抵達；期間只隔離舊 tail，不重建 session。
                    recovered_tail = bool(
                        st.get("provider_turn_recovered_pending")
                        and not st.get("provider_turn_active")
                    )
                    if sc:
                        it_pre = getattr(sc, "input_transcription", None)
                        if it_pre and getattr(it_pre, "text", None):
                            _invalidate_short_opening_recovery("input_transcription")
                            if st.get("user_turn_started_at") is None:
                                st["user_turn_started_at"] = time.monotonic()
                                _guardian_begin_real_user_turn(st)
                                st["srv_turn_seq"] = int(st.get("srv_turn_seq") or 0) + 1
                                st["srv_turn_checked"] = False
                            if st.get("server_lookup_on"):
                                st["srv_input_seq"] = int(st.get("srv_input_seq") or 0) + 1
                                # 一句話會收到幾十段字幕、每段開一個三秒的小任務：跑完就從清單拿掉，
                                # 不然整通電話的清單只增不減。
                                _idle_task = asyncio.create_task(
                                    _server_lookup_idle_check(st["srv_input_seq"])
                                )
                                st["bg_tasks"].append(_idle_task)
                                _idle_task.add_done_callback(_forget_bg_task)
                            st["voice_turn_vad_pending"] = True
                            current_profile = (
                                st.get("voice_locale_profile")
                                or voice_locale_session.current_profile()
                            )
                            transcript = localization.reconcile_context_transcription(
                                it_pre.text,
                                asr_context_terms,
                                current_profile["sessionLocale"],
                            )
                            st["locale_user_transcript"] = (
                                st.get("locale_user_transcript", "") + transcript
                            )[-600:]
                            st["semantic_turn_text"] = (
                                st.get("semantic_turn_text", "") + transcript
                            )[-240:]
                            locale_turn = _resolve_locale_turn(
                                st["locale_user_transcript"],
                            )
                            if locale_turn:
                                current_profile = locale_turn["profile"]
                            st["asr_turns"] += 1
                            st["asr_chars"] += len(transcript)
                            st["voice_resume"].heard_him()
                            if st.get("client_barge_in"):
                                st["client_barge_in"] = False
                                _diag(cid, "node.client_barge_in_heard")
                                if not st.get("provider_turn_active"):
                                    # 插話時她那句早就送完、只是手機還在播：Google 不會再補一次「這輪結束」，
                                    # App（1.0.80 以前）就一直停在「丟掉舊聲音」，把她接下來整句回答也丟了
                                    # （正式線 12 月：30 次插話中 10 次）。替它收掉舊的那一輪。
                                    await ws.send(json.dumps({"type": "turn_complete", "phase": "barge_in_heard"}))
                            is_hokkien = (
                                current_profile["responseLocale"] == "zh-TW"
                                and localization.requires_taiwanese_hokkien_fallback(transcript)
                            )
                            # 2026-12-04 考卷 S06：長輩台語夾國語說「心臟今仔日一直跳很快」，她先請對方
                            # 改用國語再說一次——身體訊號被語言規矩擋在門外。這一輪他講的話裡只要
                            # 提到身體不舒服，就不啟動語言擋板（已啟動的放掉），讓她照健康與安全的
                            # 規則回應。她仍然只講國語；她自己冒出台語時，輸出那道守門照舊攔。
                            body_signal = (
                                current_profile["responseLocale"] == "zh-TW"
                                and localization.mentions_body_signal(st["locale_user_transcript"])
                            )
                            if body_signal:
                                is_hokkien = False
                                if st.get("language_block") and st.get("language_block_source") == "audio_input":
                                    st["language_block"] = False
                                    st["language_block_source"] = None
                                    _diag(cid, "node.language_block_released", reason="body_signal")
                            # line_ms＝手機那條線最近一次來回多久（正塞著的那次還量不到，0＝還沒量過）。她慢，是線慢還是模型慢，看這格
                            _diag(cid, "node.asr_input", chars=len(transcript), language_block=is_hokkien,
                                  line_ms=round(getattr(ws, "latency", 0) * 1000))
                            if is_hokkien:
                                await _arm_language_block("audio_input")
                        if (
                            it_pre
                            and getattr(it_pre, "finished", False)
                            and st.get("voice_turn_vad_pending")
                        ):
                            st["voice_turn_vad_pending"] = False
                            semantic_text = st.pop("semantic_turn_text", "")
                            st["semantic_turn_text"] = ""
                            vad_stop_at = time.monotonic()
                            st["voice_turn_seq"] = int(st.get("voice_turn_seq") or 0) + 1
                            st["voice_turn_id"] = st["voice_turn_seq"]
                            st["voice_turn_vad_stop_at"] = vad_stop_at
                            _semantic_shadow = voice_turn_semantics.semantic_turn_shadow_enabled()
                            _semantic_active = voice_turn_semantics.semantic_turn_active_enabled()
                            if _semantic_shadow or _semantic_active:
                                current_profile = (
                                    st.get("voice_locale_profile")
                                    or voice_locale_session.current_profile()
                                )
                                hint = voice_turn_semantics.classify_turn_end(
                                    semantic_text,
                                    current_profile["sessionLocale"],
                                )
                                if hint.supported:
                                    # A new provider-finished input means a
                                    # resumed thought reached its next boundary.
                                    # Retire the older hold so the answer to this
                                    # newer, complete utterance is not suppressed.
                                    if (
                                        st.get("semantic_hold_resumed")
                                        and st.get("semantic_hold_reason")
                                        and not st.get("semantic_hold_outcome_recorded")
                                    ):
                                        st["semantic_turn_active_resumes"] += 1
                                        st["semantic_hold_outcome_recorded"] = True
                                        _diag(
                                            cid,
                                            "node.semantic_turn_active_continued",
                                            reason=st.get("semantic_hold_reason"),
                                        )
                                        _clear_semantic_hold()
                                    if _semantic_shadow:
                                        st["semantic_turn_shadow_total"] += 1
                                        if hint.decision == "hold":
                                            st["semantic_turn_shadow_holds"] += 1
                                        _diag(
                                            cid,
                                            "node.semantic_turn_shadow",
                                            decision=hint.decision,
                                            reason=hint.reason,
                                            chars=len(semantic_text),
                                            provider_finished=True,
                                        )
                                    policy = _semantic_policy()
                                    provider_ms = int(
                                        st.get("provider_silence_ms")
                                        or voice_turn_semantics.FAST_TURN_MS
                                    )
                                    target_ms = policy.target_ms(hint)
                                    hold_ms = policy.hold_ms(hint, provider_ms)
                                    st["voice_turn_target_ms"] = target_ms
                                    last_voice_at = float(st.get("last_voice_at") or 0.0)
                                    after_last_voice_ms = (
                                        round(max(0.0, vad_stop_at - last_voice_at) * 1000)
                                        if last_voice_at else None
                                    )
                                    await ws.send(json.dumps({
                                        "type": "voice_turn_timing",
                                        "stage": "vad_stop",
                                        "turn": st["voice_turn_id"],
                                        "afterLastVoiceMs": after_last_voice_ms,
                                        "providerSilenceMs": provider_ms,
                                        "targetMs": target_ms,
                                        "class": hint.reason,
                                        "slowCaller": policy.is_slow_caller(),
                                    }))
                                    if hold_ms and _semantic_active:
                                        hold_started_at = time.monotonic()
                                        st["semantic_hold_until"] = hold_started_at + hold_ms / 1000.0
                                        st["semantic_hold_reason"] = hint.reason
                                        st["semantic_hold_started_at"] = hold_started_at
                                        st["semantic_hold_ms"] = hold_ms
                                        st["semantic_hold_last_voice_at"] = last_voice_at
                                        st["semantic_hold_resumed"] = False
                                        st["semantic_hold_voice_ms"] = 0.0
                                        st["semantic_hold_outcome_recorded"] = False
                                        st["semantic_hold_adaptation_recorded"] = False
                                        st["semantic_turn_active_holds"] += 1
                                        adaptive = policy.snapshot()
                                        _diag(
                                            cid,
                                            "node.semantic_turn_active_armed",
                                            reason=hint.reason,
                                            hold_ms=hold_ms,
                                            total_target_ms=target_ms,
                                            provider_silence_ms=provider_ms,
                                            adaptive_samples=(
                                                adaptive["continuations"] + adaptive["releases"]
                                            ),
                                            chars=len(semantic_text),
                                        )
                        # 她自己查（native）留下的憑證。2026-08-10 之前完全沒讀，
                        # 所以「她說我幫你查一下、結果憑印象亂講」跟「她真的查了」
                        # 在日誌上長得一模一樣——誠實紅線最需要證據的地方反而是空的。
                        # 這裡只記數量，不留查詢內容本身。
                        gm = getattr(sc, "grounding_metadata", None)
                        if gm is not None:
                            _queries = list(getattr(gm, "web_search_queries", None) or [])
                            _chunks = list(getattr(gm, "grounding_chunks", None) or [])
                            if _queries or _chunks:
                                st["native_search_turns"] += 1
                                st["native_search_queries"] += len(_queries)
                                st["native_search_sources"] += len(_chunks)
                                _diag(
                                    cid, "node.native_search",
                                    queries=len(_queries), sources=len(_chunks),
                                )

                        ot_pre = getattr(sc, "output_transcription", None)
                        if recovered_tail and ot_pre and getattr(ot_pre, "text", None):
                            late_chars = len(str(ot_pre.text))
                            st["provider_turn_recovered_late_caption_chars"] = int(
                                st.get("provider_turn_recovered_late_caption_chars") or 0
                            ) + late_chars
                            _diag(
                                cid,
                                "node.recovered_tail_caption_suppressed",
                                chars=late_chars,
                            )
                        if (
                            (not recovered_tail)
                            and not _is_late_leak_caption(msg)
                            and ot_pre and getattr(ot_pre, "text", None)
                        ):
                            current_profile = (
                                st.get("voice_locale_profile")
                                or voice_locale_session.current_profile()
                            )
                            output_locale = current_profile["responseLocale"]
                            output_text = localization.canonicalize_transcription(
                                ot_pre.text,
                                output_locale,
                            )
                            # 內部推理稿守門：看原始字幕（條列星號、粗體小標這些記號
                            # 不能先被整理掉）。要排在這一塊聲音送出去之前。
                            st["leak_scan_text"] = voice_reasoning_leak.append_scan_text(
                                st.get("leak_scan_text"), ot_pre.text,
                            )
                            if (
                                not st.get("language_block")
                                and not st.get("client_barge_in")
                                and voice_reasoning_leak.looks_like_reasoning_leak(
                                    st["leak_scan_text"]
                                )
                            ):
                                await _block_reasoning_leak(
                                    voice_reasoning_leak.leak_markers(st["leak_scan_text"])
                                )
                            st["blocked_output_text"] = (st["blocked_output_text"] + output_text)[-600:]
                            if (
                                output_locale == "zh-TW"
                                and localization.looks_like_taiwanese_hokkien_output(
                                    st["blocked_output_text"]
                                )
                            ):
                                st["hokkien_output_seen"] = (
                                    st.get("hokkien_output_seen", 0) + 1
                                )
                                _diag(
                                    cid, "node.hokkien_output_seen",
                                    chars=len(st["blocked_output_text"]),
                                )
                            elif (
                                output_locale == "zh-TW"
                                and localization.contains_unstable_mandarin_speech(output_text)
                            ):
                                # 2026-08-10：這裡以前跟台語走同一條路——攔下整段、
                                # 叫她重講、再用備用配音唸出來。Edward 真機問「最近有什麼
                                # 電影」踩到：她說「看你的興趣」就中招，結果
                                #   · 她的聲音被整包丟掉 77 次 ≈ 21.5 秒的話
                                #   · 系統叫她重講，一輪要重生 20 秒 → 第一聲等了 26 秒
                                #   · 備用配音（不是寧寧的聲音）把答案唸完 → 使用者聽到
                                #     「突然跳出一個不同聲音的人」
                                # 藥比病重太多：一個詞唸得怪，代價卻是整段話消失＋換人講話。
                                # 台語那道是產品規則（還沒開放）必須攔；唸不準只是好聽與否，
                                # 改成只記錄不攔。要她少用那幾個詞，靠說明書那句提醒就好。
                                st["mandarin_pronunciation_seen"] = (
                                    st.get("mandarin_pronunciation_seen", 0) + 1
                                )
                                _diag(
                                    cid, "node.mandarin_pronunciation_seen",
                                    count=st["mandarin_pronunciation_seen"],
                                )
                    data = getattr(msg, "data", None)
                    if (
                        data
                        and not recovered_tail
                        and not st.get("language_block")
                        and not st.get("client_barge_in")
                    ):
                        _semantic_reason = st.get("semantic_hold_reason")
                        if _semantic_reason and not st.get("semantic_hold_outcome_recorded"):
                            _remaining = max(
                                0.0,
                                st.get("semantic_hold_until", 0.0) - time.monotonic(),
                            )
                            if _remaining and not st.get("semantic_hold_resumed"):
                                await asyncio.sleep(_remaining)
                            if st.get("semantic_hold_resumed"):
                                # The user continued before the old answer became
                                # audible. Suppress that answer exactly like a
                                # barge-in; provider AAD still receives the audio
                                # and owns the actual model interruption.
                                st["client_barge_in"] = True
                                st["semantic_turn_active_resumes"] += 1
                                _diag(
                                    cid,
                                    "node.semantic_turn_active_cancelled",
                                    reason=_semantic_reason,
                                )
                            else:
                                st["semantic_turn_active_releases"] += 1
                                _record_semantic_adaptation(False)
                                _diag(
                                    cid,
                                    "node.semantic_turn_active_released",
                                    reason=_semantic_reason,
                                )
                            st["semantic_hold_outcome_recorded"] = True
                            _clear_semantic_hold()
                    if data and not recovered_tail and st.get("server_lookup_on"):
                        await _server_lookup_check()
                    if data and st.get("srv_lookup_hold"):
                        _diag(cid, "node.audio_suppressed", reason="server_lookup", out_bytes=len(data))
                        data = None
                    if recovered_tail and data:
                        st["provider_turn_recovered_late_audio_bytes"] = int(
                            st.get("provider_turn_recovered_late_audio_bytes") or 0
                        ) + len(data)
                        _diag(
                            cid,
                            "node.recovered_tail_audio_suppressed",
                            out_bytes=len(data),
                            total_bytes=st["provider_turn_recovered_late_audio_bytes"],
                        )
                    elif data and not st.get("language_block") and not st.get("client_barge_in"):
                        # 先把 provider 活性更新，再做任何可能 yield 的工作；否則 watchdog
                        # 可能在新 PCM 已抵達、但 _mark_first_audio 尚未返回時誤收上一輪。
                        await turn_recovery_done.wait()
                        _sync_recovered_turn_counters()
                        _provider_audio_at = time.monotonic()
                        _invalidate_short_opening_recovery("provider_audio")
                        turn_out += len(data)
                        st["reasoning_leak_drop_captions"] = False
                        st["provider_turn_active"] = True
                        st["provider_turn_last_audio_at"] = _provider_audio_at
                        st["provider_turn_out_bytes"] = turn_out
                        await _mark_first_audio("model")
                        if st.get("lookup_waiting_answer"):
                            now = time.monotonic()
                            requested_at = st.get("lookup_requested_at") or now
                            result_at = st.get("lookup_result_at") or now
                            _diag(
                                cid, "node.lookup_answer_audio",
                                total_ms=round((now - requested_at) * 1000),
                                after_result_ms=round((now - result_at) * 1000),
                            )
                            st["lookup_waiting_answer"] = False
                        # 2026-07-29：量「送聲音的手抖不抖」。Edward 7/28 回報「句尾的最後一句
                        # 會卡其中某個字」，但體感沒有數字就查不動——這裡記下相鄰兩塊聲音之間
                        # 最久的一次空檔，收在 turn_done 一起報。手順的時候這個值很小；
                        # 一旦有東西在跟它搶（7/28 那包 76 秒的暖機就是），這裡會立刻看得出來。
                        # 2026-08-01 量測修正：空檔只跟「這一輪的上一塊」比（算法與理由見
                        # note_turn_gap）。st["last_out"] 仍要更新——回音濾網要用它。
                        _now_out = time.monotonic()
                        turn_max_gap_ms, _ = note_turn_gap(_now_out, turn_last_out, turn_max_gap_ms)
                        turn_last_out = _now_out
                        st["provider_turn_max_gap_ms"] = turn_max_gap_ms
                        # 唯一音訊出口：先嘗試 Voice→Avatar 直送，再把同一塊送給 App 播放。
                        # 直送若逾時，_forward_audio 會先通知 App 切回 relay，確保這一塊不遺失。
                        st["provider_audio_forwarding"] = True
                        try:
                            await _forward_audio(data)
                        finally:
                            st["provider_audio_forwarding"] = False
                    elif data:
                        reason = "language" if st.get("language_block") else "barge_in"
                        if reason == "barge_in":
                            st["voice_resume"].hold(data)
                        _diag(cid, "node.audio_suppressed", reason=reason, out_bytes=len(data))
                    if sc:
                        ot = getattr(sc, "output_transcription", None)
                        if (not recovered_tail) and ot and getattr(ot, "text", None) and st.get("server_lookup_on"):
                            await _server_lookup_check()
                        if (
                            (not recovered_tail)
                            and not _is_late_leak_caption(msg)
                            and ot and getattr(ot, "text", None)
                        ):
                            # 2026-07-25（卡西法・三修③）：語音線字幕出口也要過同一道防禦性
                            # 清洗，剝掉可能漏出的 <thinking> 內部推理標記，跟文字線同一把關卡。
                            current_profile = (
                                st.get("voice_locale_profile")
                                or voice_locale_session.current_profile()
                            )
                            raw_caption = localization.display_text(
                                voice_reasoning_leak.hide_notes(st, ot.text, current_profile["responseLocale"]),
                                current_profile["responseLocale"],
                            )
                            # 2026-12-04：字幕是分段到的，一句話常被切在中間。把「這一句前面
                            # 已經講的半句」一起交給守門，「沒辦法」｜「幫你叫外送。」才不會
                            # 被當成空頭承諾、害她重講一遍。
                            _sentence_so_far = st.get("turn_ai_raw_tail") or ""
                            st["turn_ai_raw_tail"] = eng.unfinished_sentence_tail(
                                _sentence_so_far + raw_caption)
                            caption_text = eng.clean_outgoing_reply(raw_caption, before=_sentence_so_far)
                            # 語音線：字幕能清、聲音已經放出去了——排一句自我更正，
                            # 讓她在下一個輪替空檔（幾秒內）自然收回，趕在長輩真的坐著等之前。
                            _, _promised = eng.strip_impossible_promises(raw_caption, before=_sentence_so_far)
                            if (
                                _promised and not st.get("pending_promise_cue")
                                # 被攔下的推理稿沒有播出去：不要為他沒聽到的話排更正。
                                and not (st.get("language_block")
                                         and st.get("language_block_source") == "reasoning_leak")
                            ):
                                st["pending_promise_cue"] = impossible_promise_cue(_promised)
                                _diag(cid, "promise.cue_queued", said=_promised[0][:30])
                            if (
                                not st.get("language_block")
                                and not st.get("client_barge_in")
                                and not st.get("srv_lookup_hold")
                                and (caption_text or st.get("notes_hidden") is None)
                            ):
                                await ws.send(json.dumps({"type": "caption", "who": "nening", "text": caption_text}))
                                st["ai_buf"] = (st["ai_buf"] + caption_text)[-200:]
                                st["turn_ai_text"] = ((st.get("turn_ai_text") or "") + caption_text)[-800:]
                                if st.get("server_lookup_on"):
                                    _server_lookup_announced()
                                _spawn_guardian_watch(st, guardian_watch(
                                    cid, "ai", st["ai_buf"], st, session,
                                    turn_id=st.get("guardian_real_turn_id", 0),
                                    allow_cue=not st.get("guardian_internal_followup_active"),
                                ))
                            elif st.get("client_barge_in") and not st.get("language_block"):
                                st["voice_resume"].hold_words(caption_text)
                        it = getattr(sc, "input_transcription", None)
                        if it and getattr(it, "text", None):
                            user_text = localization.reconcile_context_transcription(
                                it.text,
                                asr_context_terms,
                                voice_locale_session.current_profile()["sessionLocale"],
                            )
                            await ws.send(json.dumps({"type": "caption", "who": "user", "text": user_text}))
                            _guardian_note_user_text(st, user_text)   # 給通知家人前的 AI 裁判（user_buf 只留 200 字）
                            st["user_buf"] = (st["user_buf"] + user_text)[-200:]
                            _spawn_guardian_watch(st, guardian_watch(
                                cid, "user", st["user_buf"], st, session,
                                turn_id=st.get("guardian_real_turn_id", 0), allow_cue=True,
                            ))
                            health_watch_user_text(cid, st)  # B2 衛教：同一份字幕順手比對題庫（同步、零模型呼叫）
                        if st.get("srv_lookup_hold") and (
                            getattr(sc, "interrupted", False) or getattr(sc, "turn_complete", False)
                        ):
                            st["srv_lookup_hold"] = False
                            _diag(cid, "node.server_lookup_hold_released")
                        if getattr(sc, "interrupted", False) and not st.get("language_block"):
                            st["leak_scan_text"] = ""
                            st["playout_head"] = 0.0   # 模型端插話：App 收到 interrupted 也會清播放
                            st["voice_resume"].heard_him()
                            _diag(cid, "node.interrupted")
                            await ws.send(json.dumps({"type": "interrupted"}))
                            # 插話：雲端臉也停下舊句、回待機（伺服器直接送，不等瀏覽器繞一圈）。
                            await _reset_face_audio_turn("model_interrupted")
                        if (
                            getattr(sc, "turn_complete", False)
                            and st.get("provider_turn_recovered_pending")
                            and not st.get("provider_turn_active")
                            and turn_out == 0
                        ):
                            # watchdog 已替這一輪補過收尾；provider 晚到的原始訊號只吃掉，
                            # 不可以再向 App／Avatar 補第二次 turn_complete。
                            st["provider_turn_recovered_pending"] = False
                            _diag(cid, "node.turn_complete_late_after_recovery")
                            continue
                        if getattr(sc, "turn_complete", False):
                            st["provider_turn_active"] = False
                            st["provider_turn_last_audio_at"] = 0.0
                            st["provider_turn_out_bytes"] = 0
                            st["provider_turn_max_gap_ms"] = 0.0
                            st["provider_turn_recovered_pending"] = False
                            ms = round(turn_out / (24000 * 2) * 1000)
                            # max_gap_ms＝這一輪送聲音最久的一次空檔。Avatar 播放端現在只有
                            # 200-350 毫秒動態緩衝；持續衝到接近或超過緩衝，
                            # 就是使用者會聽到「卡一下／吃掉一個字」的那個瞬間，可以拿這個值追。
                            _diag(cid, "node.turn_done", out_bytes=turn_out, audio_ms=ms,
                                  max_gap_ms=round(turn_max_gap_ms))
                            _semantic_reason = st.get("semantic_hold_reason")
                            if _semantic_reason and not st.get("semantic_hold_outcome_recorded"):
                                if st.get("semantic_hold_resumed"):
                                    st["client_barge_in"] = True
                                    st["semantic_turn_active_resumes"] += 1
                                    _diag(
                                        cid,
                                        "node.semantic_turn_active_cancelled",
                                        reason=_semantic_reason,
                                        no_audio=True,
                                    )
                                else:
                                    st["semantic_turn_active_releases"] += 1
                                    _record_semantic_adaptation(False)
                                    _diag(
                                        cid,
                                        "node.semantic_turn_active_released",
                                        reason=_semantic_reason,
                                        no_audio=True,
                                    )
                                st["semantic_hold_outcome_recorded"] = True
                                _clear_semantic_hold()
                            barge_cancelled = bool(st.get("client_barge_in"))
                            completed_audio = bool(turn_out and not st.get("language_block") and not barge_cancelled)
                            if st.get("lookup_waiting_answer"):
                                _diag(cid, "node.lookup_answer_missing", out_bytes=turn_out)
                                st["lookup_waiting_answer"] = False
                            if turn_out and not st.get("language_block") and not st.get("client_barge_in"):
                                await _send_turn_tail()
                            await _finish_face_audio_turn()
                            st["voice_resume"].turn_done()   # 要在補完句尾安靜之後
                            turn_out = 0
                            # 2026-08-01：這兩個原本只在 while 外層歸零，同一條連線第二輪
                            # 以後會沿用上一輪的最大值＝越報越大、且永遠是舊帳。
                            turn_max_gap_ms = 0.0
                            turn_last_out = None
                            st["await_first"] = True
                            if st.get("language_block"):
                                source = st.get("language_block_source") or "unknown"
                                blocked_text = st.get("blocked_output_text") or ""
                                st["language_block"] = False
                                st["language_block_source"] = None
                                st["blocked_output_text"] = ""
                                # Clear the cancelled turn on the App before
                                # sending a safe replacement turn.
                                await ws.send(json.dumps({"type": "turn_complete"}))
                                st["leak_scan_text"] = ""
                                if source != "reasoning_leak":
                                    st["reasoning_leak_drop_captions"] = False
                                if source == "reasoning_leak":
                                    if st.get("reasoning_leak_cue_sent"):
                                        # 修正提示在攔下的當下就送了，她的重講接著就來。
                                        # 這一輪和重講算同一個回合：通話紀錄、守護腦排隊的
                                        # 提示、換線，都等重講講完那次收尾再做——現在就做，
                                        # 排隊的提示會把重講又打斷一次。
                                        st["reasoning_leak_cue_sent"] = False
                                        _diag(cid, "node.reasoning_leak_redo")
                                        continue
                                    # 連最後那一句都變成推理稿（或提示送不出去）：
                                    # 這一輪安靜收掉，不換罐頭句、不換聲線。
                                    st["reasoning_leak_redos"] = 0
                                    st["reasoning_leak_safety_cues"] = []
                                    st["reasoning_leak_drop_captions"] = False
                                    _diag(cid, "node.reasoning_leak_gave_up")
                                elif barge_cancelled and source == "model_output":
                                    _diag(cid, "node.language_replacement_skipped", reason="barge_in", source=source)
                                elif source == "model_output" and st.get("language_retry_count", 0) < 1:
                                    # 病歷 d（聲線變）：先讓模型用「她自己的聲音」重講國語版。
                                    # 2026-08-10：mandarin_pronunciation 不再走到這裡（唸不準
                                    # 改成只記錄不攔），所以「重講仍被攔就換安全配音」那條
                                    # 分支也一併移除——台語輸出第二次仍被攔會落到下面的
                                    # 台語罐頭句，那本來就是對的收尾，不需要換一個陌生聲線。
                                    st["language_retry_count"] = st.get("language_retry_count", 0) + 1
                                    await _retry_mandarin_output()
                                else:
                                    await _send_hokkien_fallback(source)
                            else:
                                if st.get("relay_greet_id") and completed_audio:
                                    await ws.send(json.dumps({"type": "relay_spoken", "id": st.pop("relay_greet_id")}, ensure_ascii=False))
                                elif st.get("relay_greet_id") and barge_cancelled:
                                    await ws.send(json.dumps({"type": "relay_interrupted", "id": st.pop("relay_greet_id")}, ensure_ascii=False))
                                await ws.send(json.dumps({"type": "turn_complete"}))
                                st["language_retry_count"] = 0
                                st["blocked_output_text"] = ""
                                st["leak_scan_text"] = ""
                                st["reasoning_leak_redos"] = 0
                                st["reasoning_leak_safety_cues"] = []
                                st["reasoning_leak_drop_captions"] = False
                            st["client_barge_in"] = False
                            st["user_turn_started_at"] = None
                            st["locale_user_transcript"] = ""
                            st["locale_resolved_text"] = ""
                            if st.get("short_opening_recovery_active"):
                                # This is transport recovery, not a real user
                                # exchange; keep it out of durable call memory.
                                st["ai_buf"] = ""
                                st["short_opening_recovery_active"] = False
                            _hang_up_after_turn(cid, session, st, ws)
                            # 通話記憶：這一輪講完，先把雙方字幕收進整通紀錄再清緩衝（收線時交聊後管線）
                            _capture_call_turns(st)
                            # 守護腦：這一輪自然講完了、天然的輪替空檔，排隊中的安全導引在這裡送出（不是插話攔截剛剛那句）
                            st["user_buf"] = ""
                            st["ai_buf"] = ""
                            st["guardian_internal_followup_active"] = False
                            st["guardian_internal_followup_sources"] = ()
                            queue_unfulfilled_claim_cue(cid, st)
                            if st.get("pending_cues") or st.get("pending_health_cue") or st.get("pending_promise_cue"):
                                st["bg_tasks"].append(asyncio.create_task(guardian_flush_pending_cue(cid, session, st)))
                            if st.get("locale_reconnect_requested"):
                                st["locale_reconnect_requested"] = False
                                st["voice_locale_profile"] = voice_locale_session.current_profile()
                                _diag(cid, "node.locale_reconnect_at_turn_boundary")
                                return "reconnect"
                            if _voice_session_extend_enabled() and st.get("goaway_pending"):
                                # GoAway 已經預警過、現在剛好是天然的輪替空檔（這一輪自然講完了）——
                                # 主動換線比乾等硬斷線好，App／使用者完全無感。
                                _diag(cid, "node.goaway_reconnect_at_turn_boundary")
                                return "reconnect"
                    # 即時查詢由 Voice 自己執行；提醒／傳話才交給 App 寫入。
                    tc = getattr(msg, "tool_call", None)
                    if tc and getattr(tc, "function_calls", None):
                        responses = []
                        for fc in tc.function_calls:
                            try:
                                fargs = dict(fc.args) if fc.args else {}
                            except Exception:
                                fargs = {}
                            function_name = str(getattr(fc, "name", "") or "")
                            action_id = str(getattr(fc, "id", None) or uuid.uuid4().hex)
                            _diag(cid, "node.tool_call", name=function_name or "?", action_id=action_id)
                            if function_name == live_lookup.TOOL_NAME:
                                response = await _run_live_lookup(fargs, cue_already_spoken=turn_out > 0)
                            elif function_name == voice_hangup.TOOL_NAME:
                                response = await _voice_hang_up(cid, st, ws)
                            elif function_name == memory_pack.TOOL_NAME:
                                response = memory_pack.answer(fargs.get("about"), st.get("recall_pool"))
                                _diag(cid, "node.recall", found=int(response["found"]), n=len(response["memories"]))
                            elif date_problem := spoken_date.problem(st, fargs):
                                # 日期跟他說的對不上：不送去 App，讓她先問清楚是哪一天
                                _diag(cid, "node.date_check", action=function_name, hour=spoken_date.taiwan_now().hour)
                                response = tool_response_for_model({
                                    "status": "error", "error": "date_unclear", "message": date_problem, "retryable": True})
                                st["turn_write_failed"] = function_name
                            else:
                                future = asyncio.get_running_loop().create_future()
                                st["action_results"][action_id] = future
                                fargs.pop(spoken_date.SAID, None)      # 只給主機核對，手機用不到
                                await ws.send(json.dumps({
                                    "type": "action", "id": action_id,
                                    "action": function_name, "args": fargs,
                                }, ensure_ascii=False))
                                try:
                                    app_result = await asyncio.wait_for(future, timeout=8)
                                    result = app_result.get("result") if isinstance(app_result.get("result"), dict) else {}
                                    response = {"status": "ok", **result} if app_result.get("ok") else {
                                        "status": "error", "error": str(app_result.get("error") or "app_write_failed")[:120]
                                    }
                                except asyncio.TimeoutError:
                                    response = {"status": "error", "error": "app_write_timeout"}
                                finally:
                                    st["action_results"].pop(action_id, None)
                                if function_name == "log_medication_taken" and response.get("error") in care_opening.DOSE_RETRY_MESSAGES:
                                    response.update(message=care_opening.DOSE_RETRY_MESSAGES[response["error"]], retryable=True)
                                _fact_locale = (st.get("voice_locale_profile") or {}).get("sessionLocale")
                                response = tool_response_for_model(write_timeout_fact(
                                    relay_error_fact(function_name, response, _fact_locale), _fact_locale))
                                if function_name in _REMINDER_WRITE_TOOLS and response.get("status") == "ok":
                                    st["turn_reminder_written"] = True
                                if response.get("status") == "ok":
                                    st["turn_any_write_ok"] = True
                                    st["last_write_ok_at"] = time.monotonic()
                                    if function_name == "log_medication_taken":
                                        st["dose_logged"] = True
                                else:
                                    st["turn_write_failed"] = function_name or "?"
                            responses.append(types.FunctionResponse(id=getattr(fc, "id", None), name=fc.name, response=response))
                        try:
                            await session.send_tool_response(function_responses=responses)
                        except Exception as e:
                            _diag(cid, "node.tool_response_err", err=str(e)[:60])
                if not got:
                    break   # receive() 立刻空 = 這條底層連線真的結束 → 收線
            return "ended"
        except (genai_errors.APIError, websockets.ConnectionClosed) as exc:
            # 通話延長（2026-07-25）：GoAway 之後 Gemini 真的把這條底層連線收掉時，
            # SDK 會在這裡炸一個關線例外——這是預期中的關線，不是真的斷線／出錯，
            # 只有先前真的看過 GoAway 預警才當「換線」處理；沒看過 GoAway 就當真出錯，
            # 原樣往外丟，跟改動前的行為一致（外層照舊優雅收線）。
            if _voice_session_extend_enabled() and st.get("goaway_pending"):
                _diag(cid, "node.goaway_closed", err=f"{type(exc).__name__}:{str(exc)[:60]}")
                return "reconnect"
            # Gemini 3.1 can end a resumable underlying session with API 1008
            # without sending GoAway first (observed at about 3m15s).  This is
            # a transport rotation, not the user's call ending.  Require both
            # the exact provider signal and a resumption handle; every other
            # 1008/error still propagates as a real failure.
            if (
                _voice_session_extend_enabled()
                and _recoverable_provider_session_abort(
                    exc, st.get("resumption_handle") or resumption_handle
                )
            ):
                _diag(cid, "node.provider_session_abort_reconnect", code=1008)
                return "reconnect"
            raise

    async def _session_watchdog():
        # 兩種不同責任：provider 漏 turn_complete 時只在原 session 補回合收尾；
        # 真正 GoAway 到期才換底層連線。兩者不可再共用「重連」處置。
        while True:
            await asyncio.sleep(0.25)
            now = time.monotonic()
            stalled = voice_turn_completion.provider_turn_stalled(
                now,
                active=st.get("provider_turn_active"),
                last_audio_at=st.get("provider_turn_last_audio_at") or 0.0,
                out_bytes=st.get("provider_turn_out_bytes") or 0,
                blocked=bool(
                    st.get("language_block")
                    or st.get("client_barge_in")
                    or st.get("tool_wait_active")
                    or st.get("lookup_waiting_answer")
                    or st.get("action_results")
                    or st.get("provider_audio_forwarding")
                ),
                idle_ms=float(os.environ.get("MUNEA_VOICE_TURN_STALL_IDLE_MS", "2500")),
            )
            if stalled:
                quiet_ms = round(
                    (now - float(st.get("provider_turn_last_audio_at") or now)) * 1000
                )
                out_bytes = int(st.get("provider_turn_out_bytes") or 0)
                _diag(
                    cid,
                    "node.turn_complete_stall",
                    quiet_ms=quiet_ms,
                    out_bytes=out_bytes,
                    action="finish_in_place",
                )
                # 先同步宣告這輪已被接管，再做任何 await；新 PCM 會在
                # turn_recovery_done 等舊回合的 tail／Avatar 收尾完成，不會交錯。
                turn_recovery_done.clear()
                st["provider_turn_recovery_in_progress"] = True
                st["provider_turn_active"] = False
                st["provider_turn_last_audio_at"] = 0.0
                st["provider_turn_out_bytes"] = 0
                max_gap_ms = round(float(st.get("provider_turn_max_gap_ms") or 0.0))
                st["provider_turn_max_gap_ms"] = 0.0
                st["provider_turn_recovery_seq"] = int(
                    st.get("provider_turn_recovery_seq") or 0
                ) + 1
                st["provider_turn_recoveries"] = int(
                    st.get("provider_turn_recoveries") or 0
                ) + 1
                st["provider_turn_recovered_pending"] = True
                try:
                    await _send_turn_tail()
                    await _finish_face_audio_turn()
                    st["voice_resume"].turn_done()
                    await ws.send(json.dumps({"type": "turn_complete", "recovered": True}))
                    st["await_first"] = True
                    st["client_barge_in"] = False
                    st["leak_scan_text"] = ""
                    st["reasoning_leak_redos"] = 0
                    st["reasoning_leak_safety_cues"] = []
                    st["reasoning_leak_drop_captions"] = False
                    st["user_turn_started_at"] = None
                    st["locale_user_transcript"] = ""
                    st["locale_resolved_text"] = ""
                    _hang_up_after_turn(cid, session, st, ws)
                    _capture_call_turns(st)
                    st["user_buf"] = ""
                    st["ai_buf"] = ""
                    st["guardian_internal_followup_active"] = False
                    st["guardian_internal_followup_sources"] = ()
                    # 這條「對方的結束訊號遲到、我們先替它收尾」的路才是實務上最常走的
                    # （2026-11-13 測試機每一通都是走這裡），不接這裡等於沒做。
                    queue_unfulfilled_claim_cue(cid, st)
                    if (
                        st.get("pending_cues")
                        or st.get("pending_health_cue")
                        or st.get("pending_promise_cue")
                    ):
                        st["bg_tasks"].append(asyncio.create_task(
                            guardian_flush_pending_cue(cid, session, st)
                        ))
                    _diag(
                        cid,
                        "node.turn_complete_recovered_in_place",
                        recovery=st["provider_turn_recoveries"],
                        audio_ms=round(out_bytes / (24000 * 2) * 1000),
                        max_gap_ms=max_gap_ms,
                        session_preserved=True,
                    )
                finally:
                    st["provider_turn_recovery_in_progress"] = False
                    turn_recovery_done.set()
                continue
            deadline = st.get("goaway_deadline")
            if deadline and now >= deadline:
                return "reconnect_timeout"

    # 任一邊結束（使用者掛斷／這條底層連線該換了／session 收）就取消另一邊，乾淨收線或換線
    from_browser_task = asyncio.create_task(from_browser())
    from_live_task = asyncio.create_task(from_live())
    watchdog_task = asyncio.create_task(_session_watchdog())
    try:
        done, _pending = await asyncio.wait(
            [from_browser_task, from_live_task, watchdog_task],
            return_when=asyncio.FIRST_COMPLETED,
        )
        if from_browser_task in done:
            send_error = from_browser_task.exception()
            if send_error is None or not _browser_line_open(ws):
                call_ended = True   # 瀏覽器連線斷了／使用者掛斷，這才是真的收線
            else:
                # 手機的線還開著：是往 Google 送聲音時發現那頭先關了（2026-12-24 排查）。
                # 以前一律當成他掛斷，該換線的也收掉了。收聲音那一邊看得到關線原因，由它判斷。
                if not from_live_task.done():
                    await asyncio.wait([from_live_task], timeout=1.0)
                if from_live_task.done():
                    call_ended = from_live_task.result() != "reconnect"
                elif _voice_session_extend_enabled() and (
                    st.get("goaway_pending")
                    or _recoverable_provider_session_abort(
                        send_error, st.get("resumption_handle") or resumption_handle)
                ):
                    _diag(cid, "node.provider_send_closed_reconnect", err=type(send_error).__name__)
                else:
                    raise send_error
        elif watchdog_task in done and from_live_task not in done:
            # watchdog 只會因真正的 GoAway 到期而結束；漏 turn_complete 已在同一條
            # Live session 內原地收尾，不再取消 session 或消耗重連額度。
            watchdog_task.result()
            _diag(cid, "node.goaway_forced_reconnect")
        elif from_live_task in done:
            status = from_live_task.result()
            if status != "reconnect":
                call_ended = True
    finally:
        recovery_task = st.get("short_opening_recovery_task")
        if recovery_task and not recovery_task.done():
            recovery_task.cancel()
        st["short_opening_recovery_task"] = None
        for t in (from_browser_task, from_live_task, watchdog_task):
            if not t.done():
                t.cancel()
        for t in (from_browser_task, from_live_task, watchdog_task):
            try:
                await t
            except (asyncio.CancelledError, Exception):
                pass
    # 這條底層連線的用量總帳（2026-08-12）：一行就看得出這通花在哪——
    # 說明書（文字）貴還是聲音貴、存起來的部分有沒有真的被算成快取。
    if st.get("usage_prompt") or st.get("usage_output"):
        _turns = st.get("usage_turns", 0)
        _mod = st.get("usage_by_modality") or {}
        _text_in = _mod.get("TEXT", 0)
        _audio_in = _mod.get("AUDIO", 0)
        _diag(cid, "usage.leg_total",
              prompt=st.get("usage_prompt", 0),
              output=st.get("usage_output", 0),
              cached=st.get("usage_cached", 0),
              by_modality=_mod,
              turns=_turns,
              per_turn=(st.get("usage_prompt", 0) // _turns) if _turns else 0,
              est_usd=round(_estimate_leg_usd(_text_in, _audio_in,
                                              st.get("usage_output", 0)), 4))
    return call_ended, st.get("resumption_handle") or resumption_handle


# 每百萬 token 的牌價（美金）· gemini-3.1-flash-live-preview · 查於 2026-08-13。
# **這是估算，不是帳單**：牌價會變、也可能有我們看不到的折扣或快取折抵。
# 用途是讓「一通電話大概多少錢」變成看得到的數字，再拿去跟真實帳單對。
# 對不上就以帳單為準，把這裡的數字改掉（或用環境變數蓋過去）。
_PRICE_TEXT_IN = float(os.environ.get("MUNEA_PRICE_TEXT_IN_PER_M", "0.75"))
# 2026-12-15 直接讀官方價格頁：語音模型聲音入＝3.00 美金每百萬（3.8 與 4 同價）。原本寫 1.00 會把紀錄裡的估算花費算少。
_PRICE_AUDIO_IN = float(os.environ.get("MUNEA_PRICE_AUDIO_IN_PER_M", "3.00"))
_PRICE_OUT = float(os.environ.get("MUNEA_PRICE_OUT_PER_M", "12.00"))


def _estimate_leg_usd(text_in, audio_in, out):
    """這條連線大概花了多少錢（美金）。算不出來就回 0，絕不讓它影響通話。"""
    try:
        return (text_in * _PRICE_TEXT_IN
                + audio_in * _PRICE_AUDIO_IN
                + out * _PRICE_OUT) / 1_000_000.0
    except Exception:
        return 0.0


def _defer_control_release_for_reconnect(reason, state):
    """Keep the lease alive when the App deliberately rebuilds a dead preflight socket.

    The installed App closes Voice after five seconds when its microphone
    pipeline has produced no packets.  That close is a reconnect request, not
    a user hang-up.  Releasing the whole call here makes the App's subsequent
    token refresh fail with ``stale_lease`` and presents a false busy line.
    The App remains the owner of an intentional release; the durable 45-second
    reaper is the final guard for a crashed client.
    """
    return (
        reason == "call_ended"
        and int((state or {}).get("in") or 0) == 0
        and int((state or {}).get("out") or 0) == 0
    )


VOICE_SUBPROTOCOL = "munea.v1"


def _select_voice_subprotocol(_connection, offered):
    """App 帶了參數就回 munea.v1（瀏覽器一定要收到回覆才肯連上）；舊版 App 沒帶，照舊。"""
    return VOICE_SUBPROTOCOL if VOICE_SUBPROTOCOL in (offered or ()) else None


def _params_from_subprotocol(ws):
    """讀 App 放在連線標頭裡的參數（稱呼、心情、話題、所在地、通話憑證）。

    網址會整條留在雲端的連線記錄 30 天，這些不能放在那裡（2026-12-24 排查）。
    格式：Sec-WebSocket-Protocol: munea.v1, <原本那串參數的 base64url>。舊版 App 還是放網址，兩種都收。"""
    from urllib.parse import parse_qs
    headers = getattr(getattr(ws, "request", None), "headers", None)
    values = headers.get_all("Sec-WebSocket-Protocol") if headers is not None else []
    offered = [item.strip() for value in values for item in value.split(",")]
    if len(offered) < 2 or offered[0] != VOICE_SUBPROTOCOL:
        return {}
    encoded = offered[1]
    return parse_qs(base64.urlsafe_b64decode(encoded + "=" * (-len(encoded) % 4)).decode("utf-8"))


async def handle(ws):
    char = "寧寧"
    # 從連線網址讀使用者改過的名字（?name=新名字），讓 AI 知道自己現在叫什麼
    name = None
    mood = None
    topics = None
    user = None
    location = None
    allow_reminders = False   # 只有帶 ?cap_rem=1 的新版 App 才開放「幫你設提醒」工具（防舊版假成功）
    allow_events = False
    allow_dose_log = False         # 只有帶 ?cap_dose=1 的新版 App 才開放「他說吃了就替他打勾」工具（2026-12-21）
    allow_care_questions = False   # 只有帶 ?cap_ask=1 的新版 App 才開放口袋問題工具（M1 PR-3）      # 只有帶 ?cap_evt=1 的新版 App 才開放「幫你記行程」工具（2026-07-16）
    fam = 0                   # 熟識度（聊過幾通）：0=第一次見面；越大開場越簡短（Edward 2026-07-10）
    day_call = None           # 當日第幾通（0-based）：只負責開場路線去重，不改變關係熟識度
    pause_profile = None      # 單通話聽話耐心：responsive / balanced / patient（候選版 A/B）
    gate_key = ""   # Legacy 1.0.1 transition only.
    call_token = ""
    call_payload = {}
    client_release = "-"
    client_protocol = "-"
    voice_locale_session = None
    demo_mode = False
    # 收線時要告訴總機「這一席讓出來了」的原因。2026-07-28 修：這裡原本是空字串，而下面
    # finally 寫的是「有原因才通知總機」——結果只有『出錯』那條路會設值，**使用者正常講完
    # 掛斷反而不通知**，總機一直以為那席還占著。我們總共只有 2 席，於是第二通就撥不通／
    # 撥通了狀態也不對（Edward 7/28 回報「二度撥通很難、撥通後又沒辦法正常說話」）。
    # 改成一開始就有預設值＝不管走哪條路收線，席位一定還回去。
    call_release_reason = "call_ended"
    _q = {}
    try:
        from urllib.parse import urlparse, parse_qs
        path = getattr(getattr(ws, "request", None), "path", None) or getattr(ws, "path", "") or ""
        _q = parse_qs(urlparse(path).query)
        _q.update(_params_from_subprotocol(ws))
    except Exception:
        pass

    demo_mode = _q.get("demo") == ["1"]

    client_release = "+".join(filter(None, [
        str((_q.get("app_version") or [""])[0]).strip()[:24],
        str((_q.get("app_build") or [""])[0]).strip()[:24],
    ])) or "-"
    client_protocol = str((_q.get("client_protocol") or [""])[0]).strip()[:48] or "-"

    call_token = (_q.get("token") or [""])[0].strip()
    control_required = os.environ.get("MUNEA_CALL_CONTROL_REQUIRED", "0") == "1"
    if call_token or control_required:
        if not call_token:
            try:
                await ws.close(code=4403, reason="call token required")
            except Exception:
                pass
            return
        try:
            token_secret = os.environ.get("MUNEA_CALL_TOKEN_SECRET", "").strip()
            voice_shard_id = os.environ.get("MUNEA_VOICE_SHARD_ID", "").strip()
            call_payload = verify_call_token(call_token, token_secret, voice_shard_id=voice_shard_id)
            required_protocol = int(os.environ.get("MUNEA_CALL_PROTOCOL_REQUIRED", "0") or 0)
            if required_protocol and int(call_payload.get("call_protocol") or 0) < required_protocol:
                raise CallControlError("incompatible call protocol")
            voice_locale_session = VoiceLocaleSession.from_verified_call_payload(
                call_payload,
                allow_legacy=(
                    os.environ.get(
                        "MUNEA_VOICE_ALLOW_LEGACY_LOCALE_CONTEXT",
                        "1",
                    ) == "1"
                ),
            )
        except Exception:
            try:
                await ws.close(code=4403, reason="invalid call token")
            except Exception:
                pass
            return

    if voice_locale_session is None:
        # Developer-direct and legacy key sessions preserve today's Taiwan
        # behavior. Production call-control tokens above are the only path that
        # may supply non-default locale or regional policy.
        voice_locale_session = VoiceLocaleSession({})

    try:
        # 薄門（正式上線 · 7/9 Edward 拍板）：環境設了 MUNEA_APP_KEY 就要對通行碼（?key=）。
        # App 自動帶、用戶無感；擋的是「拿到網址直接來撥」的陌生流量。本機沒設＝不啟用、行為不變。
        _gate = os.environ.get("MUNEA_APP_KEY", "").strip()
        gate_key = _gate   # 存起來給「聲音直接送去雲端臉」那條 server-to-server 連線用（同一把薄門鑰匙）
        if _gate and not call_payload:
            kvals = _q.get("key")
            if not kvals or kvals[0] != _gate:
                try:
                    await ws.close(code=4403, reason="key required")
                except Exception:
                    pass
                return
        vals = _q.get("name")
        if vals:
            name = vals[0]
        mvals = _q.get("mood")
        if mvals:
            mood = mvals[0]
        # ?char=咪咪：切換角色模板（人格＋聲音都跟 characters.json 走）；沒帶或帶錯就維持寧寧
        cvals = _q.get("char")
        if cvals and cvals[0] in eng.CHARS:
            char = cvals[0]
        # ?topics=旅遊景點,美食餐廳：用戶挑的興趣話題 → 開場方向＋接話素材（最多收 8 個、防亂塞）
        tvals = _q.get("topics")
        if tvals:
            topics = [t.strip() for t in tvals[0].split(",") if t.strip()][:8] or None
        # ?user=爸爸：個人資料的「家人稱呼／名稱」→ AI 對他的稱呼（優先於舊資料 · 7/9）
        uvals = _q.get("user")
        if uvals and uvals[0].strip():
            user = uvals[0].strip()[:12]
        # ?loc=台北市大安區：所在地（可到區）→ 在地餐廳/景點/話題定位（7/9 Edward）
        lvals = _q.get("loc")
        if lvals and lvals[0].strip():
            location = lvals[0].strip()[:24]
        # ?cap_rem=1：這版 App 接得住「AI 幫你設提醒」→ 才給設提醒工具（能力握手 · 2026-07-09 Edward）
        if _q.get("cap_rem") == ["1"] and not demo_mode:
            allow_reminders = True
        # ?cap_evt=1：這版 App 接得住「AI 幫你記行程」→ 才給記行程工具（能力握手 · 2026-07-16 Edward「約吃飯被設成看診」）
        if _q.get("cap_evt") == ["1"] and not demo_mode:
            allow_events = True
        # ?cap_ask=1：這版 App 接得住「AI 幫你記要問醫生的問題」（M1 PR-3）
        if _q.get("cap_ask") == ["1"] and not demo_mode:
            allow_care_questions = True
        # ?cap_dose=1：這版 App 接得住「他說藥吃了就替他打勾」（2026-12-21）
        if _q.get("cap_dose") == ["1"] and not demo_mode:
            allow_dose_log = True
        # ?fam=N：聊過幾通（熟識度）→ 決定開場話量：越熟話越少（Edward 2026-07-10「隨熟識度思考語句量」）
        fvals = _q.get("fam")
        if fvals:
            try:
                fam = max(0, min(999, int(fvals[0])))
            except Exception:
                pass
        dvals = _q.get("day_call")
        if dvals:
            try:
                day_call = max(0, min(99, int(dvals[0])))
            except Exception:
                pass
        # ?pause=patient：候選版可逐通 A/B「少搶話 vs 回得快」。只接受三個命名檔位，
        # 不讓任意 query 毫秒值進到底層；未帶時仍是現行 balanced=800ms。
        pvals = _q.get("pause")
        if pvals:
            pause_profile = _voice_pause_profile(pvals[0])
    except Exception:
        pass
    _CID["n"] += 1
    cid = _CID["n"]
    t0 = time.monotonic()
    st = _new_call_state()
    st["voice_locale_profile"] = voice_locale_session.current_profile()
    # 系統代查：這通要不要由伺服器替她查（訪客體驗不查）。
    st["server_lookup_on"] = server_lookup_enabled() and not demo_mode
    st["can_log_dose"] = allow_dose_log
    st["demo_mode"] = demo_mode
    _diag(
        cid,
        "connected",
        char=char,
        demo=demo_mode,
        locale=st["voice_locale_profile"]["sessionLocale"],
        client_release=client_release,
        client_protocol=client_protocol,
    )
    await _claim_live_call(call_payload, ws, cid)
    _key_idx = None   # 多鑰匙分流：這通用哪把鑰匙（收線時據此把空位還回去）
    # 通話記憶的人別隔離鍵：Gateway 正式路徑的 call token 帶已驗證的 user_id；
    # 開發包直連沒 token → None（server 端落回主要照護對象）。收線回寫與開場接續共用同一 scope。
    memory_scope = None
    if call_payload and call_payload.get("user_id"):
        memory_scope = f"voice-{call_payload['user_id']}"
    # 衛教方案要因人挑（齡層／他上次說哪個沒效），這些只有 Brain 知道。
    # 接通時要一次、存進這通的狀態；認不出人就是空的，挑選層退回通用方案。
    st["memory_scope"] = memory_scope
    # 這通用的是新版說明書就留一行（不含是誰）：事後才查得到「他聽到的是哪一版」。
    if not demo_mode and agent_prompt_enabled(memory_scope):
        _diag(cid, "node.prompt_style", style=PROMPT_STYLE_AGENT,
              via=("all" if agent_prompt_enabled() else "trial"))
    st["health_profile"] = {}
    _start_health_profile_fetch(st, memory_scope)
    try:
        # 只有走舊的橋接查詢才需要暖機（那條路要靠伺服器插播過場句蓋住 5 秒空白，
        # 所以得先把整個句庫都配好音）。2026-07-28 起預設走 native＝她自己查、沒有過場句，
        # 這整包暖機不跑——它是 Edward 7/28 回報「前 5 分鐘講話卡卡」的主嫌：接通那一刻
        # 就把 15 句配音塞進只有 2 個工人的小隊列，一顆 CPU 上跟送聲音的主線搶，一搶就是好幾分鐘。
        if live_lookup_enabled():
            lookup_cue_future = asyncio.get_running_loop().run_in_executor(
                _VOICE_CUE_EXECUTOR, _warm_lookup_cue_pool, char,
                st["voice_locale_profile"]["sessionLocale"])
            st["lookup_cue_task"] = lookup_cue_future
        asr_context_terms = [char, name, user, location, *(topics or [])]
        # 通話延長（2026-07-25）：這通電話對 App／使用者永遠是「同一通」，但底層可能換過
        # 好幾條 Gemini Live 連線（GoAway 預警接續）。resumption_handle 帶著走；st 活在
        # 這個迴圈外面，所以字幕／記憶／查詢統計在換線前後完全連續，App 無感。
        st["recall_pool"] = []
        resumption_handle = None
        first_connect = True
        reconnect_attempts = 0
        call_ended = False
        while not call_ended:
            # 組 config 會呼叫 build_reply_context（內含對 Supabase 的同步阻塞查詢，最多 4 秒）——
            # 丟到背景執行緒，別卡住整條 async 事件主幹道、拖垮所有通話中的人（2026-07-12 卡西法壓測抓到 10 人斷崖真兇）
            cfg = await asyncio.to_thread(
                live_config, char, name, mood, topics, user, location, allow_reminders, fam,
                memory_scope, allow_events, demo_mode,
                allow_care_questions=allow_care_questions,
                allow_dose_log=allow_dose_log,
                pause_profile=pause_profile,
                resumption_handle=resumption_handle,
                locale_profile=voice_locale_session.current_profile(),
                allow_call_words=call_terms.consented(client_release),
                **({"recall_out": st["recall_pool"]} if memory_pack.recall_enabled() and not demo_mode else {}))
            aad = cfg.realtime_input_config.automatic_activity_detection
            st["provider_silence_ms"] = int(aad.silence_duration_ms)
            if first_connect:
                env_silence = os.environ.get("MUNEA_VOICE_SILENCE_MS", "").strip()
                env_profile = _voice_pause_profile(
                    os.environ.get("MUNEA_VOICE_PAUSE_PROFILE"))
                pause_label = pause_profile
                if not pause_label and env_silence == str(aad.silence_duration_ms):
                    pause_label = "custom"
                pause_label = pause_label or env_profile or "adaptive"
                _diag(
                    cid,
                    "turn_taking_config",
                    pause=pause_label,
                    silence_ms=aad.silence_duration_ms,
                )
                # 只寫幾個、不寫是什麼：藥名、醫院不進紀錄。拿不到就寫 0，紀錄不可以害電話打不通。
                hearing = getattr(cfg, "input_audio_transcription", None)
                _diag(cid, "asr_hints", n=len(getattr(hearing, "adaptation_phrases", None) or []))
                _diag(cid, "recall_pool", n=len(st["recall_pool"]))     # 只寫幾條，不寫內容
            if first_connect and cfg.thinking_config is not None:
                # A/B 實測要有帳可查：這通到底跑在哪一段思考深度，直接寫進通話紀錄。
                # 沒設（正式機預設）時一個字都不印，日誌不變吵。
                _diag(cid, "thinking_level", level=cfg.thinking_config.thinking_level)
            _key_idx, _cli = _pick_client()   # 挑現在最閒的一把鑰匙開這條底層連線（多鑰匙分流的核心）
            try:
                async with _cli.aio.live.connect(model=MODEL, config=cfg) as session:
                    call_ended, resumption_handle = await _run_voice_session(
                        session, _cli, ws, cid, t0, st, char, location, topics, fam, day_call,
                        call_payload, gate_key, call_token, asr_context_terms,
                        first_connect, resumption_handle, voice_locale_session,
                        user_name=user,
                    )
            finally:
                if _key_idx is not None:
                    _release_client(_key_idx)   # 這條底層連線結束，把這把鑰匙的空位放回去
                    _key_idx = None
            if not call_ended:
                reconnect_attempts += 1
                if reconnect_attempts > MAX_SESSION_RECONNECTS:
                    _diag(cid, "node.reconnect_limit_reached", attempts=reconnect_attempts)
                    call_ended = True
                else:
                    first_connect = False
    except websockets.ConnectionClosed:
        pass
    except Exception as e:
        call_release_reason = "voice_error"
        _diag(cid, "node.error", err=f"{type(e).__name__}:{str(e)[:80]}")
    finally:
        # 先把線關掉，再做收尾。後面的守護判讀與存摘要要好幾秒，Google 出錯時他會對著沒人的
        # 畫面講話、分鐘也還在走（2026-12-24 重現：空等 8 秒）。他自己掛斷時本來就是線先關。
        try:
            await asyncio.wait_for(ws.close(), timeout=1)
        except Exception:
            pass
        _forget_live_call(call_payload, ws)
        if call_payload and call_release_reason:
            if _defer_control_release_for_reconnect(call_release_reason, st):
                _diag(cid, "node.control_release_deferred", reason="preflight_zero_audio_reconnect")
            else:
                try:
                    await asyncio.to_thread(
                        post_internal,
                        os.environ.get("MUNEA_CALL_CONTROL_URL", ""),
                        os.environ.get("MUNEA_GATEWAY_ADMIN_KEY", ""),
                        f"/v1/internal/calls/{call_payload['call_id']}/release",
                        {
                            "lease_version": int(call_payload["lease_version"]),
                            "event_id": "voice-release-" + uuid.uuid4().hex,
                            "reason": call_release_reason,
                            "component": "voice",
                        },
                    )
                except Exception as exc:
                    _diag(cid, "node.control_release_err", err=f"{type(exc).__name__}:{str(exc)[:80]}")
        if _key_idx is not None:
            _release_client(_key_idx)   # 這通結束，把這把鑰匙的空位放回去給下一通
        # 守護腦收尾（#717 複審）：最後幾句判完、等著通知家人的那則立刻決定、送 Brain 的工作做完，才收掉背景任務
        await _guardian_drain_on_close(cid, st)
        # 這通有沒有對他講的話亮過危機燈：一定要在下面取消背景任務之前算——
        # 還沒判完的那句一被取消就從清單消失，晚一步就會被當成「都判完了、沒事」。
        recap_crisis_reason = _guardian_recap_crisis_reason(st)
        _diag(cid, "guardian.recap_seen", seen=bool(recap_crisis_reason), reason=recap_crisis_reason or "-")
        for t in st.get("bg_tasks", []):
            if not t.done():
                t.cancel()
        fw = st.get("face_ws")
        if fw is not None:
            try:
                await fw.close()
            except Exception:
                pass
        # 通話記憶回寫：補收最後一輪字幕，把整通交給文字聊天同一套聊後管線
        # （對話摘要＋記憶萃取對帳＋心情訊號）。下一通開場才接得上這通聊過什麼。
        # 對方整通沒說話（ASR 全空）persist 會自動略過。執行方式的三個講究：
        # ①走「專用」執行緒池，不佔 to_thread 的共用池——共用池同時服務 session 建立
        #   （7/12 的 30 人斷崖就是主迴圈被卡出來的，不能讓收線的多秒萃取去排擠開新通）；
        # ②await 到存完才讓 handler 返回——Voice 的 Cloud Run 沒開 CPU 常駐，
        #   handler 一返回連線就關、CPU 會被節流，純背景 thread 可能餓死存不進去；
        # ③handler 被取消（服務關閉）時改用 executor.submit 收尾（非 daemon、關機前會跑完），
        #   這通才不會白聊。
        try:
            _capture_call_turns(st)
            # 啟用條件二擇一：本機模式總開關（MUNEA_VOICE_CALL_MEMORY）或
            # Brain 通道已設定（設定密語＝刻意啟用，不疊第二道旗標）。
            if not demo_mode and st.get("call_turns") and (
                    server._voice_call_memory_enabled() or _brain_memory_config()[0]):
                turns_snapshot = list(st["call_turns"])
                # 這通有沒有亮過危機燈（上面守護腦收尾之後算好的）：亮過的，Brain 不寫「上一通重點」
                crisis_seen = bool(recap_crisis_reason)

                def _persist_call_memory(turns=turns_snapshot, call_id=cid,
                                         call_char=char, scope=memory_scope,
                                         crisis_seen=crisis_seen,
                                         crisis_reason=str(recap_crisis_reason or "")):
                    # 正式路線（B）優先：交給 Brain 代存（進東京正式庫、認得用戶）；
                    # Brain 沒設定或這通沒有已驗證用戶 → 退回 Voice 本機模式；
                    # Brain 呼叫失敗也退回本機，這通至少不白聊。
                    brain_url, brain_secret = _brain_memory_config()
                    if brain_url and scope and scope.startswith("voice-"):
                        try:
                            resp = post_internal(
                                brain_url, brain_secret, "/voice/call-memory",
                                {"userId": scope[len("voice-"):], "turns": turns,
                                 "char": call_char, "voiceSessionId": f"live-{call_id}",
                                 "guardianCrisisSeen": bool(crisis_seen),
                                 "guardianCrisisReason": crisis_reason},
                                timeout=CALL_MEMORY_BRAIN_TIMEOUT_S,
                                app_key=os.environ.get("MUNEA_APP_KEY", "").strip())
                            _diag(call_id, "node.call_memory_saved", via="brain",
                                  turns=len(turns), stored=bool((resp or {}).get("stored")),
                                  identity=bool((resp or {}).get("identityResolved")))
                            return
                        except Exception as exc:
                            _diag(call_id, "node.call_memory_brain_err",
                                  err=f"{type(exc).__name__}:{str(exc)[:60]}")
                            _call_memory_fail_alert(call_id, "brain_err", exc)
                    try:
                        result = server.persist_voice_call_turns(
                            turns, call_char, f"live-{call_id}", person_id=scope,
                            guardian_crisis_seen=bool(crisis_seen),
                            guardian_crisis_reason=crisis_reason)
                        _diag(call_id, "node.call_memory_saved", via="local",
                              turns=len(turns), stored=bool(result))
                    except Exception as exc:
                        _diag(call_id, "node.call_memory_err",
                              err=f"{type(exc).__name__}:{str(exc)[:60]}")
                        _call_memory_fail_alert(call_id, "err", exc)

                # run_in_executor 一呼叫就已提交，函式一定會被池跑完
                # （非 daemon、直譯器關閉前會等）；就算這裡被取消也只是不等結果，
                # 不可以再 submit 一次，會存兩份。
                await asyncio.get_running_loop().run_in_executor(
                    _CALL_MEMORY_EXECUTOR, _persist_call_memory)
        except Exception as exc:
            _diag(cid, "node.call_memory_err", err=f"{type(exc).__name__}:{str(exc)[:60]}")
            _call_memory_fail_alert(cid, "err", exc, wait=False)
        semantic_adaptive = st["semantic_turn_policy"].snapshot()
        _diag(
            cid, "closed", line=_line_end(ws), in_bytes=st["in"], out_bytes=st["out"], echo_dropped=st["echo_dropped"],
            asr_turns=st["asr_turns"], asr_chars=st["asr_chars"],
            semantic_turn_total=st["semantic_turn_shadow_total"],
            semantic_turn_holds=st["semantic_turn_shadow_holds"],
            semantic_turn_active_holds=st["semantic_turn_active_holds"],
            semantic_turn_active_resumes=st["semantic_turn_active_resumes"],
            semantic_turn_active_releases=st["semantic_turn_active_releases"],
            semantic_turn_adaptive_continuations=semantic_adaptive["continuations"],
            semantic_turn_adaptive_releases=semantic_adaptive["releases"],
            semantic_turn_adaptive_ewma_ms=semantic_adaptive["continuation_ewma_ms"],
            barge_ins=st["barge_in_count"],
            barge_rejected=st["barge_in_rejected"],
            barge_post_duck_accepted=st["barge_post_duck_accepted"],
            barge_pre_duck_accepted=st["barge_pre_duck_accepted"],
            language_blocks=st["language_block_count"],
            reasoning_leaks=st["reasoning_leak_count"],
            lookups=st["lookup_count"], lookup_sources=st["lookup_sources"],
            lookup_failures=st["lookup_failures"],
            tool_wait_interrupts=st["tool_wait_interrupts"],
            # 她自己查那條路的帳（2026-08-10）。上面的 lookups 只算「我們代查」那條，
            # 正式機走的是 native＝她自己查——以前這條完全沒有帳，所以
            #「她說我幫你查一下、然後憑印象亂講」跟「她真的查了」在日誌上長得一模一樣。
            native_searches=st["native_search_turns"],
            native_search_queries=st["native_search_queries"],
            native_search_sources=st["native_search_sources"],
            mandarin_pronunciation_seen=st["mandarin_pronunciation_seen"],
            provider_turn_recoveries=st["provider_turn_recoveries"],
        )


# 手機一則最多送零點幾秒的聲音（幾 KB）；沒有上限的話，一則超大訊息就能把主機的記憶體吃光
VOICE_MESSAGE_MAX_BYTES = 1024 * 1024

# 每 5 秒問手機「還在嗎」，20 秒沒回就切線，App 會自己接回來。等的時間跟套件預設一樣長，只是問得勤：
# 預設 20 秒才問一次，線死了最久 40 秒才發現（2026-12-29 真機：他對著沒人聽的線講了 26 秒）。
# 等的時間不能再短：同一晚手機上傳塞 8～12 秒後自己好了八次，切了，他剛講的那句就不見了。
LINE_CHECK_EVERY_S = 5
LINE_ANSWER_WITHIN_S = 20


def _line_end(ws):
    """這條線怎麼結束的（只寫進紀錄）：App 收的、手機沒回應被切、主機收的，還是直接斷掉。"""
    line = getattr(ws, "protocol", None)
    if line is None:
        return "unknown"
    if line.close_rcvd and line.close_rcvd_then_sent:
        return f"app_{int(line.close_rcvd.code)}"
    if line.close_sent and "keepalive" in line.close_sent.reason:
        return "no_answer"
    return "host" if line.close_sent else "lost"


async def main():
    # 綁 0.0.0.0＝同一個 Wi-Fi 的手機也連得到（真機測聊聊用）；純本機測試連 127.0.0.1 亦可。
    host = os.environ.get("LIVE_VOICE_HOST", "0.0.0.0")
    # 門牌：雲端主機（Cloud Run）會用 PORT 指定；本機沒設就照舊 8201
    port = int(os.environ.get("PORT") or os.environ.get("MUNEA_VOICE_PORT") or "8201")
    async with websockets.serve(handle, host, port, max_size=VOICE_MESSAGE_MAX_BYTES,
                                ping_interval=LINE_CHECK_EVERY_S, ping_timeout=LINE_ANSWER_WITHIN_S,
                                select_subprotocol=_select_voice_subprotocol,
                                process_request=process_request_with_selftest):
        print(f"即時語音橋接已啟動：{host}:{port} （網頁＋語音同門，模型 {MODEL}）")
        await asyncio.Future()


if __name__ == "__main__":
    asyncio.run(main())

# -*- coding: utf-8 -*-
"""大腦的自我檢查門 GET /selftest/text：真的叫一次 Google 文字模型（2026-12-04）。

為什麼有這支：2026-12-04 中午模型的預付額度用完約半小時，文字模型一律被拒，
通話後的重點整理靜靜退回備援。語音主機的自我檢查（/selftest/live）那段時間剛好兩次都過，
所以沒有任何警報——語音那條線過了，不代表文字這條線也過。

做法跟語音主機同一個模子：
  - 只認薄門鑰匙（標頭 X-Munea-Selftest-Key＝這台主機的 MUNEA_APP_KEY）；
    沒帶或不對一律 404，而且不叫模型（不讓陌生人拿它燒錢）。
  - 同一台主機 60 秒內只真的叫一次，其餘回上次結果並標 cached。
  - 叫的是平常在用的文字模型（名稱從 gemini_models 取），送一句極短的話，回得出字就算過；
    主模型不行就試備援——跟正式功能的退路一樣。全部不行才算失敗。
  - 過＝200、不過＝503；失敗原因放 error／detail，鑰匙樣的字串先遮掉。

花費：一次十幾個字進、一兩個字出。被拒的請求不計費。
"""
import hmac
import json
import os
import re
import threading
import time

import gemini_models

SELFTEST_MIN_GAP_S = 60.0
# Gemini 不收 10 秒以下的逾時設定，所以由這邊計時：每顆模型最多等這麼久，時間到就換下一顆。
SELFTEST_PER_MODEL_TIMEOUT_S = 6.0
SELFTEST_PROMPT = "回一個字：好"
HEADER = "X-Munea-Selftest-Key"
_SECRET_RE = re.compile(r"(key|token|secret)=[^&\s\"']+", re.IGNORECASE)
# 再保險一層：Google 鑰匙本身的樣子、以及 "key": "…" 這種寫法也遮。
_GOOGLE_KEY_RE = re.compile(r"AIza[0-9A-Za-z_\-]{10,}")
_QUOTED_SECRET_RE = re.compile(r"""(["'](?:api_?key|key|token|secret)["']\s*:\s*["'])[^"']+""", re.IGNORECASE)

_cache = {"at": 0.0, "result": None}
_lock = threading.Lock()


class _Timeout(Exception):
    pass


def authorized(headers, environ=None):
    env = os.environ if environ is None else environ
    expected = str(env.get("MUNEA_APP_KEY") or "").strip()
    supplied = str(headers.get(HEADER, "") or "").strip()
    if not expected or not supplied:
        return False
    return hmac.compare_digest(supplied.encode("utf-8"), expected.encode("utf-8"))


def safe_detail(exc):
    text = _SECRET_RE.sub(r"\1=<hidden>", str(exc))
    text = _QUOTED_SECRET_RE.sub(r"\1<hidden>", text)
    return _GOOGLE_KEY_RE.sub("<hidden>", text)[:200]


def _sdk_version():
    try:
        from google import genai
        return str(getattr(genai, "__version__", "") or "")
    except Exception:
        return ""


def _ask(client, model, timeout_s):
    """叫一次模型，回她說的字。等超過 timeout_s 就不等了（那次呼叫自己跑完就丟掉）。"""
    box = {}

    def work():
        try:
            box["reply"] = client.models.generate_content(model=model, contents=SELFTEST_PROMPT)
        except Exception as exc:  # 額度用完、鑰匙失效、模型下架……都落在這裡
            box["exc"] = exc

    worker = threading.Thread(target=work, name="text-selftest", daemon=True)
    worker.start()
    worker.join(timeout_s)
    if worker.is_alive():
        raise _Timeout()
    if "exc" in box:
        raise box["exc"]
    return str(getattr(box.get("reply"), "text", "") or "").strip()


def run_text_selftest(client, models=None, timeout_s=SELFTEST_PER_MODEL_TIMEOUT_S):
    """照順序叫文字模型，有一顆回得出字就算過。回傳結果 dict（不丟例外）。"""
    started = time.monotonic()
    models = tuple(gemini_models.TEXT_MODELS if models is None else models)
    result = {"ok": False, "model": models[0] if models else "", "sdk": _sdk_version()}
    first_failure = None
    for model in models:
        try:
            if _ask(client, model, timeout_s):
                result["ok"] = True
                result["model"] = model
                break
            failure = {"error": "empty_reply"}
        except _Timeout:
            failure = {"error": "timeout"}
        except Exception as exc:
            failure = {"error": type(exc).__name__, "detail": safe_detail(exc)}
        if first_failure is None:
            first_failure = dict(failure, model=model)
    if not models:
        result["error"] = "no_text_model_configured"
    elif not result["ok"]:
        # 全部不行：報第一顆（主模型）的原因——額度用完時每一顆的原因都一樣。
        result.update({k: v for k, v in first_failure.items() if k != "model"})
    elif first_failure is not None:
        # 主模型不行、備援救回來：功能還在，但留下痕跡。
        result["primary_model"] = first_failure["model"]
        result["primary_error"] = first_failure["error"]
    result["total_ms"] = round((time.monotonic() - started) * 1000)
    return result


def cached(runner, now=None):
    """60 秒內只真的跑一次；其餘回上次結果並標 cached。"""
    clock = time.monotonic if now is None else now
    if not _lock.acquire(blocking=False):
        # 別人正在跑：有上次結果就直接給，不排隊佔著連線（跑一次最久十幾秒）。
        previous = _cache["result"]
        if previous is not None:
            return dict(previous, cached=True)
        _lock.acquire()
    try:
        if _cache["result"] is not None and clock() - _cache["at"] < SELFTEST_MIN_GAP_S:
            return dict(_cache["result"], cached=True)
        result = runner()
        _cache["at"] = clock()
        _cache["result"] = result
        return result
    finally:
        _lock.release()


def reset_for_test():
    with _lock:
        _cache["at"] = 0.0
        _cache["result"] = None


def response(result):
    """(狀態碼, 內容)。過＝200、不過＝503——看門狗靠狀態碼擋。"""
    body = json.dumps(result, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    return (200 if result.get("ok") is True else 503), body

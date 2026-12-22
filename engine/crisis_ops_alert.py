# -*- coding: utf-8 -*-
"""沐寧 · 危機級守護訊號 → 通知營運方（內部告警線）

為什麼要有這支（2026-12-22）：通話中出現危機級訊號時，程式只通知長輩自己設定的緊急聯絡人；
沒設聯絡人，就沒有任何人會收到通知。這支補上「營運方一定會知道」這一段。

守的線：
  一、只處理長輩本人說的危機級（critical）。寧寧自己說的不算；測試帳號不送。
  二、內容只有：類別白話名、時間、緊急聯絡人的狀況、後台網址。
      不放姓名、信箱、帳號編號、逐字稿、健康數值。文字寫「請先確認是不是測試」，不寫成已確定的事故。
  三、只送內部告警線。不寄信、不主動聯絡用戶；通知緊急聯絡人的既有做法完全不動。
  四、同一人同一類 30 分鐘內只送一次，而且跨機器都算數：先在 audit_events 佔位（編號固定、重複寫不進去），
      佔到的人才送。
  五、送沒送成都留紀錄；沒送成的由巡邏（掛在每分鐘的推播排程上、每 5 分鐘看一次）補送，最多試 5 次。
  六、超過 24 小時還沒人按「處理好了」，再提醒一次；一次整理成一則，只在台灣時間 9–21 點送。

這支不認識資料庫也不認識伺服器：要讀寫什麼都由呼叫端（server.py）用 Deps 傳進來，測試也好換。
"""
import contextvars
import os
import threading
import uuid
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from typing import Callable

import notify

LEVEL = "critical"
WINDOW_S = 30 * 60                # 同一人同一類，這段時間只送一次（跟通知緊急聯絡人的窗一致）
REREAD_WINDOW_S = 2 * 3600        # 收線後整通重看一次：講的是同一通裡的舊話，往回認久一點
CLAIM_STALE_S = 120               # 佔了位卻沒有下文，過這麼久就當那台機器死了、可以重送
MAX_ATTEMPTS = 5
REMIND_AFTER_S = 24 * 3600
SWEEP_LOOKBACK_DAYS = 90          # 跟後台「待處理」看的範圍一樣
SWEEP_GRACE_S = 120               # 剛發生的先讓通話那條路自己送
SWEEP_MAX_FIRST = 5
REMIND_MAX_EVENTS = 50
REMIND_LIST = 5
REMIND_HOURS = (9, 21)            # 台灣時間，含頭不含尾

CLAIMED = "guardian_ops_alert_claimed"
SENT = "guardian_ops_alert_sent"
FAILED = "guardian_ops_alert_failed"
LOG_TYPES = (CLAIMED, SENT, FAILED)

# 白話名跟後台（web/src/admin.js 的 RISK_CATEGORY_ZH）同一套說法
LABELS = {"self_harm_crisis": "自傷訊號", "harm_others_crisis": "可能傷人"}
DEFAULT_LABEL = "危機訊號"
CONTACT_UNKNOWN = "查不到設定，請先當作沒有人收到通知"

_TAIPEI = timezone(timedelta(hours=8))
_NS = uuid.UUID("5f0c1f0e-7f5b-5a52-9d0a-6d756e656121")
_local_sent = {}                  # 資料庫寫不進去時的最後一道去重（只有這台機器知道）
_local_lock = threading.Lock()


@dataclass
class Deps:
    load_log: Callable            # (since: datetime) -> [{eventType, details, createdAt}]；讀不到就丟錯
    claim: Callable               # (row_id, details) -> bool；False＝別人已經佔了；寫不進就丟錯
    record: Callable              # (event_type, details) -> None
    is_test: Callable             # (account_id, person_id) -> bool
    contact_line: Callable        # (event) -> str；巡邏補送時用
    load_events: Callable = None  # (since: datetime) -> [event]，只要危機級
    handled_ids: Callable = None  # () -> set(event id)；讀不到就丟錯（不能把處理過的當成沒處理）


def admin_url():
    return (os.environ.get("MUNEA_ADMIN_URL") or "https://admin.munea.net/admin.html").rstrip("/") + "#todo"


def main_category(categories):
    cats = [str(c) for c in (categories or []) if c]
    return next((c for c in cats if c in LABELS), cats[0] if cats else "crisis")


def label(category):
    return LABELS.get(category, DEFAULT_LABEL)


def alert_key(person_id, category):
    """紀錄裡只放這個代號，不放人的編號。"""
    return uuid.uuid5(_NS, f"{person_id}|{category}").hex


def is_user_crisis(event):
    props = (event or {}).get("properties") or {}
    return str(props.get("riskLevel") or "").lower() == LEVEL and props.get("who") != "ai"


def _when(moment):
    return moment.astimezone(_TAIPEI).strftime("%m/%d %H:%M")


def first_text(category, occurred_at, contact_line):
    return (f"🆘 [{notify._ENV}] 危機級守護訊號：{label(category)}\n"
            f"時間：{_when(occurred_at)}（台灣時間）\n"
            f"緊急聯絡人：{contact_line or CONTACT_UNKNOWN}\n"
            f"請先確認是不是測試，再到後台處理：{admin_url()}")


def reminder_text(items):
    """items：[(category, occurred_at)]，舊的在前。"""
    lines = [f"⏰ [{notify._ENV}] 有 {len(items)} 件危機級守護訊號超過 24 小時還沒按「處理好了」"]
    lines += [f"・{label(category)}｜{_when(at)}" for category, at in items[:REMIND_LIST]]
    if len(items) > REMIND_LIST:
        lines.append(f"・另外還有 {len(items) - REMIND_LIST} 件")
    lines.append(f"請先確認是不是測試，再到後台處理：{admin_url()}")
    return "\n".join(lines)


def _parse(value):
    try:
        moment = datetime.fromisoformat(str(value or "").replace("Z", "+00:00"))
    except ValueError:
        return None
    return moment if moment.tzinfo else moment.replace(tzinfo=timezone.utc)


def _state(rows, key, since, now):
    """這個代號在 since 之後送過沒有、試了幾次、是不是有人正在送。"""
    claims, done, sent, last_claim = 0, 0, False, None
    for row in rows or []:
        details = row.get("details") or {}
        at = _parse(row.get("createdAt"))
        if details.get("key") != key or at is None or at < since:
            continue
        kind = row.get("eventType")
        if kind == SENT:
            sent, done = True, done + 1
        elif kind == FAILED:
            done += 1
        elif kind == CLAIMED:
            claims += 1
            last_claim = max(last_claim, at) if last_claim else at
    busy = claims > done and last_claim is not None and (now - last_claim).total_seconds() < CLAIM_STALE_S
    return sent, claims, busy


def _locally_sent(key, window_s, now):
    with _local_lock:
        at = _local_sent.get(key)
    return at is not None and (now - at).total_seconds() < window_s


def _deliver(deps, key, claim_seed, details, text, window_s, rows, since, now):
    """佔位 → 送 → 記結果。text 是函式：確定要送才去組內容。回 sent｜duplicate｜in_progress｜gave_up｜failed。"""
    if _locally_sent(key, window_s, now):
        return "duplicate"
    sent, attempts, busy = _state(rows, key, since, now)
    if sent:
        return "duplicate"
    if busy:
        return "in_progress"
    if attempts >= MAX_ATTEMPTS:
        return "gave_up"
    details = {**details, "key": key, "attempt": attempts + 1}
    try:
        if not deps.claim(str(uuid.uuid5(_NS, f"{claim_seed}|{attempts}")), details):
            return "duplicate"
    except Exception as e:  # noqa: BLE001
        # 佔不了位（資料庫寫不進去）還是要送：寧可多送一則，不能沒人知道
        print(f"[crisis-ops] 佔位寫不進去，照送: {type(e).__name__}", flush=True)
    ok, reason = notify.crisis(text())
    if ok:
        with _local_lock:
            _local_sent[key] = now
            for old in [k for k, at in _local_sent.items() if (now - at).total_seconds() > 86400]:
                _local_sent.pop(old, None)
    else:
        print(f"[crisis-ops] 沒送成: {reason}", flush=True)
    try:
        deps.record(SENT if ok else FAILED, details if ok else {**details, "reason": reason})
    except Exception as e:  # noqa: BLE001
        print(f"[crisis-ops] 結果沒記到: {type(e).__name__}", flush=True)
    return "sent" if ok else "failed"


def raise_alert(deps, person_id, account_id, category, contact_line, occurred_at=None, event_id=None,
                window_s=WINDOW_S, now=None, rows=None):
    """送第一則。絕不拋例外。rows＝已經讀好的送出紀錄（巡邏用），不給就自己讀。contact_line 可以是字串或函式。
    回狀態字串（見 _deliver，另有 not_configured｜unidentified｜test_account）。"""
    try:
        now = now or datetime.now(timezone.utc)
        occurred_at = occurred_at or now
        if not notify.alert_configured():
            return "not_configured"
        if not person_id:
            return "unidentified"
        if deps.is_test(account_id, person_id):
            return "test_account"
        since = occurred_at - timedelta(seconds=window_s)
        try:
            rows = deps.load_log(since) if rows is None else rows
        except Exception as e:  # noqa: BLE001
            print(f"[crisis-ops] 讀不到送過的紀錄，照送: {type(e).__name__}", flush=True)
            rows = []
        key = alert_key(person_id, category)
        bucket = int(occurred_at.timestamp() // WINDOW_S)
        return _deliver(deps, key, f"first|{key}|{bucket}",
                        {"kind": "first", "category": category, "eventId": event_id},
                        lambda: first_text(category, occurred_at,
                                           contact_line() if callable(contact_line) else contact_line),
                        window_s, rows, since, now)
    except Exception as e:  # noqa: BLE001
        print(f"[crisis-ops] 通知出錯（不影響通話）: {type(e).__name__}: {str(e)[:120]}", flush=True)
        return "failed"


def sweep(deps, now=None):
    """巡邏：補送沒送成的第一則、超過 24 小時沒處理的再提醒一次。
    讀不到資料就丟錯讓呼叫端記下來——不能把「讀不到」當成「沒事」。"""
    now = now or datetime.now(timezone.utc)
    report = {"open": 0, "first": {}, "reminded": 0}
    if not notify.alert_configured():
        return {**report, "skipped": "not_configured"}
    since = now - timedelta(days=SWEEP_LOOKBACK_DAYS)
    events = [e for e in deps.load_events(since) or [] if is_user_crisis(e)]
    if not events:
        return report
    handled = deps.handled_ids()
    testers = {}

    def tester(event):
        who = (event.get("accountId"), event.get("personId"))
        if who not in testers:
            testers[who] = bool(deps.is_test(*who))
        return testers[who]

    waiting = []
    for event in events:
        at = _parse(event.get("eventTime"))
        if at is None or str(event.get("id") or "") in handled or tester(event):
            continue
        waiting.append((at, event))
    waiting.sort(key=lambda pair: pair[0])
    report["open"] = len(waiting)
    if not waiting:
        return report

    # 一、24 小時內、通話那條路沒送成的：補送。送過的會回 duplicate，不會重送
    rows, sends = deps.load_log(since), 0
    for at, event in waiting:
        age = (now - at).total_seconds()
        if not SWEEP_GRACE_S <= age < REMIND_AFTER_S or not event.get("personId") or sends >= SWEEP_MAX_FIRST:
            continue
        props = event.get("properties") or {}
        # 收線後整通重看才寫的那種，講的是通話中已經報過的舊話，往回認久一點
        window_s = WINDOW_S if props.get("source") == "live_voice" else REREAD_WINDOW_S
        status = raise_alert(deps, event["personId"], event.get("accountId"), main_category(props.get("categories")),
                             lambda event=event: deps.contact_line(event), occurred_at=at, event_id=event.get("id"),
                             window_s=window_s, now=now, rows=rows)
        sends += status in ("sent", "failed")
        report["first"][status] = report["first"].get(status, 0) + 1

    # 二、超過 24 小時還沒處理的：整理成一則再提醒一次
    if REMIND_HOURS[0] <= now.astimezone(_TAIPEI).hour < REMIND_HOURS[1]:
        old = [(at, event) for at, event in waiting if (now - at).total_seconds() >= REMIND_AFTER_S]
        if old:
            reminded = {str(i) for row in rows if row.get("eventType") == SENT
                        for i in ((row.get("details") or {}).get("eventIds") or [])}
            due = [(at, event) for at, event in old if str(event.get("id")) not in reminded][:REMIND_MAX_EVENTS]
            if due:
                ids = sorted(str(event.get("id")) for _at, event in due)
                key = uuid.uuid5(_NS, "reminder|" + ",".join(ids)).hex
                status = _deliver(
                    deps, key, f"reminder|{key}", {"kind": "reminder", "eventIds": ids},
                    lambda: reminder_text([(main_category((event.get("properties") or {}).get("categories")), at)
                                           for at, event in due]),
                    SWEEP_LOOKBACK_DAYS * 86400, rows, since, now)
                report["reminder"] = status
                report["reminded"] = len(due) if status == "sent" else 0
    return report


def run_in_background(fn, wait_s=1.5):
    """在背景送、最多等 wait_s 秒就先回應：通話那頭只等幾秒，不能被這裡拖住。
    等這一下是因為回應送出後這台機器的處理器會被收走；真的沒做完，巡邏會補。回 fn 的結果，還沒做完回 "running"。"""
    box = {}
    context = contextvars.copy_context()

    def job():
        try:
            box["status"] = context.run(fn)
        except Exception as e:  # noqa: BLE001
            print(f"[crisis-ops] 背景通知出錯（不影響通話）: {type(e).__name__}", flush=True)
            box["status"] = "failed"

    thread = threading.Thread(target=job, daemon=True)
    thread.start()
    thread.join(max(0.0, wait_s))
    return box.get("status", "running")

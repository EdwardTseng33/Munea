# -*- coding: utf-8 -*-
"""
Munea 企業席次 · 資料存取 + 狀態機（需求單 2.1-2.5、3.2、3.3）。

只放資料層與業務邏輯，不放 HTTP 路由——engine/server.py 的 /admin/enterprise/*
端點呼叫這裡的 xxx_response() 函式（同 server.py 既有 admin 端點「_response 函式」的
命名慣例）。Supabase 可用時走雲端四張表；連不上、缺表、或未設定 provider 時退本地
JSON 檔（跟 billing_store.json 那套本地備援同一個節奏，見 server.py 的 load_billing_store
/ save_billing_store）。

鐵律（需求單 2.5）：任何一筆非 Apple 來源的會員資格，subscription_ledger.grant_ref 必填；
沒有來源的授予一律拒絕——這是防止「改了 Pro 但沒人記得為什麼」的唯一手段。
見 validate_subscription_grant_ref()；資料庫另有 check constraint 當最後防線
（supabase/sql/020_enterprise_seats.sql）。

不碰的東西：enterprise_billing.py（月結／請款單／ESG 月報產出邏輯）——那是另一支檔案的責任，
本檔只提供 enterprise_seats / enterprise_clients / enterprise_seat_events 的資料與狀態機，
enterprise_invoices 只在 SQL 建表，CRUD 留給 billing 那支檔案自己加。
"""
import csv
import io
import json
import logging
import os
import secrets
import threading
import time
import uuid
from datetime import datetime, timedelta, timezone

import supabase_adapter

LOGGER = logging.getLogger("munea.enterprise_seats")
_JSON_STORE_LOCK = threading.RLock()

HERE = os.path.dirname(os.path.abspath(__file__))
CLIENTS_PATH = os.environ.get("MUNEA_ENTERPRISE_CLIENTS_PATH") or os.path.join(HERE, "enterprise_clients_store.json")
SEATS_PATH = os.environ.get("MUNEA_ENTERPRISE_SEATS_PATH") or os.path.join(HERE, "enterprise_seats_store.json")
SEAT_EVENTS_PATH = os.environ.get("MUNEA_ENTERPRISE_SEAT_EVENTS_PATH") or os.path.join(HERE, "enterprise_seat_events_store.json")
LOCAL_GRANTS_PATH = os.environ.get("MUNEA_ENTERPRISE_LOCAL_GRANTS_PATH") or os.path.join(HERE, "enterprise_local_grants_store.json")
# 跟 engine/enterprise_billing.py 用同一個環境變數／同一個預設檔名（不 import 那支檔案，
# 避免循環 import；只是讀同一份本機備援檔）——Supabase 未啟用時，
# assert_client_has_paid_invoice() 才能看到 mark-paid 端點剛寫進本地檔的請款單狀態，
# 不然本機／測試模式下永遠查不到、鐵律 2 會一路誤擋（安全但沒用）。
INVOICES_PATH = os.environ.get("MUNEA_ENTERPRISE_INVOICES_PATH") or os.path.join(HERE, "enterprise_invoices_store.json")

CLIENT_PLAN_TIERS = ("plus", "pro")
CLIENT_KINDS = ("care", "esg")
CLIENT_STATUSES = ("active", "expiring", "ended")
SEAT_STATUSES = ("pending", "waiting", "active", "grace", "released")
VALID_RELEASE_REASONS = ("contract_end", "removed_by_client", "converted_to_personal")
GRACE_PERIOD_DAYS = 30

# 033 開通碼（2026-11-17）：8 位純數字。選純數字是因為輸入的人是長輩——手機會跳數字鍵盤，
# 不用切英文、不會把 0 看成 O。空間 1 億組；猜中的風險靠「要先登入＋猜錯幾次就鎖」擋
#（見 server.py 的 seat_code_rate_limited），不靠把碼做長。
REDEEM_CODE_LENGTH = 8
MEMBER_NAME_MAX = 40
MEMBER_PHONE_MAX = 20
CODE_SEATS_MAX_PER_CALL = 500
# 這些狀態的席次算「這個帳號手上已經有一席」：同一個帳號不能同時佔兩席（不然一個人輸兩組碼
# 就吃掉機構兩個名額）。released 是歷史，不算。
SEAT_HOLDING_STATUSES = ("pending", "waiting", "active", "grace")

# 需求單 5A：waiting＝已比對到帳號、但該帳號個人已購買的等級 > 企業方案等級，暫不授予。
# active <-> waiting 雙向：綁定時可能一開始就判定 waiting；授予時若發現個人已到期，
# grant_enterprise_membership() 會呼叫 transition_seat 把 waiting 轉正成 active。
# active -> waiting 這條是為了涵蓋『先綁定成 active、稍後批次授予才發現個人等級較高』的情境
#（3.2 匯入時只比對『是否已註冊』，沒有比對個人訂閱等級——那是授予當下才查的）。
ALLOWED_SEAT_TRANSITIONS = {
    "pending": {"active", "waiting", "released"},
    "waiting": {"active", "released"},
    "active": {"grace", "waiting"},
    "grace": {"released"},
    "released": set(),
}


def _utc_now():
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())


def _iso_plus_days(iso_str, days):
    try:
        base = datetime.strptime(str(iso_str), "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=timezone.utc)
    except (TypeError, ValueError):
        base = datetime.now(timezone.utc)
    return (base + timedelta(days=days)).strftime("%Y-%m-%dT%H:%M:%SZ")


def _parse_when(value):
    """把資料庫各種時間寫法解析成可比較的時間。席次的時間欄是帶時區的完整時間
    （2026-07-30T12:00:00+00:00 或 ...Z），合約起訖只有日期（2026-07-30）。
    解析不出來一律回 None——判到期時「看不懂就當沒到期」，寧可晚收回也不要誤收。"""
    text = str(value or "").strip()
    if not text:
        return None
    if text.endswith("Z"):
        text = text[:-1] + "+00:00"
    try:
        parsed = datetime.fromisoformat(text)
    except ValueError:
        try:
            parsed = datetime.strptime(text, "%Y-%m-%d")
        except ValueError:
            return None
    return parsed if parsed.tzinfo else parsed.replace(tzinfo=timezone.utc)


def _safe_number(value):
    try:
        return float(value)
    except (TypeError, ValueError):
        return 0.0


def _is_uuid(value):
    try:
        uuid.UUID(str(value or ""))
        return True
    except (ValueError, AttributeError, TypeError):
        return False


def _is_missing_table_error(exc):
    msg = str(exc)
    return (
        "PGRST205" in msg
        or "Could not find the table" in msg
        or "circuit open" in msg
        or "unreachable" in msg
    )


def _log_fallback(context, exc):
    LOGGER.warning("%s failed; using local fallback: %s", context, exc)


def _backend():
    return supabase_adapter.make_adapter()


def _read_json_file(path, fallback=None):
    try:
        with open(path, encoding="utf-8") as f:
            return json.load(f)
    except FileNotFoundError:
        return fallback
    except Exception as exc:
        _log_fallback(f"read_json_file({os.path.basename(path)})", exc)
        return fallback


def _write_json_file(path, data):
    with _JSON_STORE_LOCK:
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
                except OSError:
                    pass


def normalize_client(item=None):
    item = item or {}
    plan_tier = item.get("planTier") or item.get("plan_tier") or "plus"
    status = item.get("status") or "active"
    return {
        "id": item.get("id") or "",
        "name": str(item.get("name") or "").strip()[:200],
        # 選填、非強制（2026-07-20 二次需求）：給請款單號一個比 id 前 8 碼好認的代碼；
        # 沒填就是 None，enterprise_billing.py 的 derive_client_code() 目前仍走
        # id 前 8 碼那條路，兩邊本次不強制耦合。
        "clientCode": item.get("clientCode") or item.get("client_code"),
        "taxId": item.get("taxId") or item.get("tax_id"),
        "billingAddress": item.get("billingAddress") or item.get("billing_address"),
        "contactName": item.get("contactName") or item.get("contact_name"),
        "contactEmail": item.get("contactEmail") or item.get("contact_email"),
        "contactPhone": item.get("contactPhone") or item.get("contact_phone"),
        "planTier": plan_tier if plan_tier in CLIENT_PLAN_TIERS else "plus",
        "unitPriceTwd": _safe_number(
            item.get("unitPriceTwd") if item.get("unitPriceTwd") is not None else item.get("unit_price_twd")
        ),
        "contractStart": item.get("contractStart") or item.get("contract_start"),
        "contractEnd": item.get("contractEnd") or item.get("contract_end"),
        "seatQuota": int(item.get("seatQuota") or item.get("seat_quota") or 0),
        "status": status if status in CLIENT_STATUSES else "active",
        "reportRecipients": item.get("reportRecipients") or item.get("report_recipients") or [],
        # 030（2026-10-29）：客戶類型 care（照護機構）／esg（企業福利、機構端永遠只有彙總）。
        "clientKind": (item.get("clientKind") or item.get("client_kind") or "care") if (item.get("clientKind") or item.get("client_kind") or "care") in CLIENT_KINDS else "care",
        "notes": item.get("notes"),
        "createdAt": item.get("createdAt") or item.get("created_at"),
        "updatedAt": item.get("updatedAt") or item.get("updated_at"),
    }


def normalize_seat(item=None):
    item = item or {}
    status = item.get("status") or "pending"
    return {
        "id": item.get("id") or "",
        "enterpriseClientId": item.get("enterpriseClientId") or item.get("enterprise_client_id") or "",
        "inviteEmail": str(item.get("inviteEmail") or item.get("invite_email") or "").strip().lower(),
        "accountId": item.get("accountId") or item.get("account_id"),
        "status": status if status in SEAT_STATUSES else "pending",
        "activatedAt": item.get("activatedAt") or item.get("activated_at"),
        "waitingUntil": item.get("waitingUntil") or item.get("waiting_until"),
        "graceStartedAt": item.get("graceStartedAt") or item.get("grace_started_at"),
        "graceUntil": item.get("graceUntil") or item.get("grace_until"),
        "releasedAt": item.get("releasedAt") or item.get("released_at"),
        "releasedReason": item.get("releasedReason") or item.get("released_reason"),
        # 030（2026-10-29）：分點標籤（Q6 A）。空＝這家沒分分點。
        "siteLabel": (str(item.get("siteLabel") or item.get("site_label") or "").strip()[:80] or None),
        # 033（2026-11-17）：開通碼＋機構名冊上的稱呼／手機（認人用，不當登入識別）。
        "redeemCode": (str(item.get("redeemCode") or item.get("redeem_code") or "").strip() or None),
        "memberName": (str(item.get("memberName") or item.get("member_name") or "").strip()[:MEMBER_NAME_MAX] or None),
        "memberPhone": (str(item.get("memberPhone") or item.get("member_phone") or "").strip()[:MEMBER_PHONE_MAX] or None),
        "redeemedAt": item.get("redeemedAt") or item.get("redeemed_at"),
        "notes": item.get("notes"),
        "createdAt": item.get("createdAt") or item.get("created_at"),
        "updatedAt": item.get("updatedAt") or item.get("updated_at"),
    }


def normalize_seat_event(item=None):
    item = item or {}
    return {
        "id": item.get("id") or "",
        "seatId": item.get("seatId") or item.get("seat_id") or "",
        "fromStatus": item.get("fromStatus") or item.get("from_status"),
        "toStatus": item.get("toStatus") or item.get("to_status") or "",
        "actor": item.get("actor") or "admin",
        "reason": item.get("reason"),
        "metadata": item.get("metadata") or {},
        "createdAt": item.get("createdAt") or item.get("created_at"),
    }


# ---- 企業客戶 CRUD（2.1）----

def list_clients(query=None, status=None):
    backend = _backend()
    try:
        remote = backend.load_enterprise_clients(query=query, status=status)
        if remote is not None:
            return remote
    except Exception as exc:
        if backend.enabled() and not _is_missing_table_error(exc):
            raise
        _log_fallback("load enterprise clients from Supabase", exc)
    items = _read_json_file(CLIENTS_PATH, [])
    if not isinstance(items, list):
        items = []
    items = [normalize_client(item) for item in items]
    if status:
        items = [i for i in items if i["status"] == status]
    if query:
        q = str(query).strip().lower()
        items = [
            i for i in items
            if q in (i.get("name") or "").lower()
            or q in (i.get("taxId") or "").lower()
            or q in (i.get("contactEmail") or "").lower()
        ]
    items.sort(key=lambda i: i.get("createdAt") or "", reverse=True)
    return items


def get_client(client_id):
    if not client_id:
        return None
    backend = _backend()
    try:
        remote = backend.get_enterprise_client(client_id)
        if remote is not None:
            return remote
    except Exception as exc:
        if backend.enabled() and not _is_missing_table_error(exc):
            raise
        _log_fallback(f"get enterprise client {client_id} from Supabase", exc)
    items = _read_json_file(CLIENTS_PATH, [])
    if not isinstance(items, list):
        items = []
    for item in items:
        if item.get("id") == client_id:
            return normalize_client(item)
    return None


def upsert_client(payload):
    """整列覆寫語意（跟 supabase_adapter.save_enterprise_client 一致，不是局部 PATCH）。
    呼叫端若要做「部分更新」，要先把既有資料與 patch 合併好再傳進來——
    見 enterprise_clients_response() 的 update 分支。"""
    client = normalize_client(payload)
    backend = _backend()
    try:
        remote = backend.save_enterprise_client(client)
        if remote is not None:
            return remote
    except Exception as exc:
        if backend.enabled() and not _is_missing_table_error(exc):
            raise
        _log_fallback("save enterprise client to Supabase", exc)
    items = _read_json_file(CLIENTS_PATH, [])
    if not isinstance(items, list):
        items = []
    now = _utc_now()
    if not client.get("id"):
        client["id"] = str(uuid.uuid4())
        client["createdAt"] = now
    client["updatedAt"] = now
    replaced = False
    for idx, item in enumerate(items):
        if item.get("id") == client["id"]:
            client["createdAt"] = item.get("createdAt") or client.get("createdAt") or now
            items[idx] = client
            replaced = True
            break
    if not replaced:
        client.setdefault("createdAt", now)
        items.append(client)
    _write_json_file(CLIENTS_PATH, items)
    return client


# ---- 席次 CRUD（2.2）----

def list_seats(client_id=None, status=None, account_id=None, invite_email=None):
    backend = _backend()
    try:
        remote = backend.load_enterprise_seats(
            client_id=client_id, status=status, account_id=account_id, invite_email=invite_email,
        )
        if remote is not None:
            return remote
    except Exception as exc:
        if backend.enabled() and not _is_missing_table_error(exc):
            raise
        _log_fallback("load enterprise seats from Supabase", exc)
    items = _read_json_file(SEATS_PATH, [])
    if not isinstance(items, list):
        items = []
    items = [normalize_seat(item) for item in items]
    if client_id:
        items = [i for i in items if i["enterpriseClientId"] == client_id]
    if status:
        items = [i for i in items if i["status"] == status]
    if account_id:
        items = [i for i in items if i.get("accountId") == account_id]
    if invite_email:
        needle = str(invite_email).strip().lower()
        items = [i for i in items if needle in (i["inviteEmail"] or "")]
    items.sort(key=lambda i: i.get("createdAt") or "")
    return items


def get_seat(seat_id):
    if not seat_id:
        return None
    backend = _backend()
    try:
        remote = backend.get_enterprise_seat(seat_id)
        if remote is not None:
            return remote
    except Exception as exc:
        if backend.enabled() and not _is_missing_table_error(exc):
            raise
        _log_fallback(f"get enterprise seat {seat_id} from Supabase", exc)
    items = _read_json_file(SEATS_PATH, [])
    if not isinstance(items, list):
        items = []
    for item in items:
        if item.get("id") == seat_id:
            return normalize_seat(item)
    return None


def find_seats_by_email(email, exclude_client_id=None):
    """該 email 目前掛在哪些席次上（不限公司）。用於 3.2 預檢第 4 種情況：
    『幾筆已屬於其他公司』。exclude_client_id 用來排除自己這家公司（同公司內的
    重複交給 duplicate 分類處理，不算『其他公司』）。"""
    email = str(email or "").strip().lower()
    if not email:
        return []
    seats = [s for s in list_seats(invite_email=email) if s["inviteEmail"] == email]
    if exclude_client_id:
        seats = [s for s in seats if s["enterpriseClientId"] != exclude_client_id]
    return seats


def create_pending_seat(client_id, email, note=None):
    seat = normalize_seat({
        "enterpriseClientId": client_id,
        "inviteEmail": email,
        "status": "pending",
        "notes": note,
    })
    backend = _backend()
    try:
        remote = backend.create_enterprise_seat(seat)
        if remote is not None:
            write_seat_event(
                {"id": remote["id"], "status": None}, "pending",
                actor="system", reason="seat_created_from_import",
                metadata={"source": "csv_import"},
            )
            return remote
    except Exception as exc:
        if backend.enabled() and not _is_missing_table_error(exc):
            raise
        _log_fallback("create enterprise seat in Supabase", exc)
    items = _read_json_file(SEATS_PATH, [])
    if not isinstance(items, list):
        items = []
    now = _utc_now()
    record = {**seat, "id": str(uuid.uuid4()), "createdAt": now, "updatedAt": now}
    items.append(record)
    _write_json_file(SEATS_PATH, items)
    write_seat_event(
        {"id": record["id"], "status": None}, "pending",
        actor="system", reason="seat_created_from_import",
        metadata={"source": "csv_import"},
    )
    return record


# ---- 異動紀錄 + 狀態機（2.3、需求單施工順序階段一）----

_SEAT_PATCH_FIELD_MAP = {
    "status": "status",
    "accountId": "account_id",
    "activatedAt": "activated_at",
    "waitingUntil": "waiting_until",
    "graceStartedAt": "grace_started_at",
    "graceUntil": "grace_until",
    "releasedAt": "released_at",
    "releasedReason": "released_reason",
    "redeemedAt": "redeemed_at",
    "notes": "notes",
}


def _seat_patch_to_row(patch):
    return {_SEAT_PATCH_FIELD_MAP[k]: v for k, v in patch.items() if k in _SEAT_PATCH_FIELD_MAP}


def _patch_seat(seat_id, patch):
    backend = _backend()
    try:
        remote = backend.update_enterprise_seat(seat_id, _seat_patch_to_row(patch))
        if remote is not None:
            return remote
    except Exception as exc:
        if backend.enabled() and not _is_missing_table_error(exc):
            raise
        _log_fallback(f"update enterprise seat {seat_id} in Supabase", exc)
    items = _read_json_file(SEATS_PATH, [])
    if not isinstance(items, list):
        items = []
    updated = None
    for idx, item in enumerate(items):
        if item.get("id") == seat_id:
            item = {**item, **patch, "updatedAt": _utc_now()}
            items[idx] = item
            updated = normalize_seat(item)
            break
    if updated is None:
        raise ValueError("enterprise_seat_not_found")
    _write_json_file(SEATS_PATH, items)
    return updated


def write_seat_event(seat, to_status, actor, reason, metadata=None):
    """只負責落一筆異動紀錄，不檢查狀態機——給『狀態沒變但要留痕』的場景用（例如批次授予、
    剛建立的席次）。真的要轉狀態，用 transition_seat()，它會呼叫這個函式。
    seat 只需要 id 與 status（status=None 代表『這是這筆席次的第一筆事件』）。"""
    event = {
        "seatId": seat.get("id"),
        "fromStatus": seat.get("status"),
        "toStatus": to_status,
        "actor": actor or "admin",
        "reason": reason,
        "metadata": metadata or {},
    }
    backend = _backend()
    try:
        remote = backend.append_enterprise_seat_event(event)
        if remote is not None:
            return remote
    except Exception as exc:
        if backend.enabled() and not _is_missing_table_error(exc):
            raise
        _log_fallback("append enterprise seat event to Supabase", exc)
    items = _read_json_file(SEAT_EVENTS_PATH, [])
    if not isinstance(items, list):
        items = []
    record = normalize_seat_event({**event, "id": str(uuid.uuid4()), "createdAt": _utc_now()})
    items.append(record)
    _write_json_file(SEAT_EVENTS_PATH, items)
    return record


def load_seat_events(seat_id=None, limit=500):
    backend = _backend()
    try:
        remote = backend.load_enterprise_seat_events(seat_id=seat_id, limit=limit)
        if remote is not None:
            return remote
    except Exception as exc:
        if backend.enabled() and not _is_missing_table_error(exc):
            raise
        _log_fallback("load enterprise seat events from Supabase", exc)
    items = _read_json_file(SEAT_EVENTS_PATH, [])
    if not isinstance(items, list):
        items = []
    items = [normalize_seat_event(i) for i in items]
    if seat_id:
        items = [i for i in items if i["seatId"] == seat_id]
    items.sort(key=lambda i: i.get("createdAt") or "", reverse=True)
    return items[:limit]


def transition_seat(seat_id, to_status, actor="admin", reason=None, *, account_id=None,
                     released_reason=None, waiting_until=None):
    """需求單 2.2＋5A 狀態機：pending -> {active, waiting} -> grace -> released
    （另允許 pending -> released 撤銷還沒生效的邀請；active <-> waiting 雙向見
    ALLOWED_SEAT_TRANSITIONS 上方註解）。每次流轉都寫一筆 enterprise_seat_events——
    鐵律，不是可選項。

    account_id：轉 active／waiting 時要綁定的帳號；沒帶就沿用該席次現有的 accountId
   （給『同一顆席次在 waiting 與 active 間來回』時不必每次重傳）。
    waiting_until：轉 waiting 時，記下個人訂閱到期日（需求單 5A『記下個人訂閱到期日』）；
    轉 active 時一律清空（不管是不是從 waiting 轉過來，接手了就沒有等待這回事）。"""
    seat = get_seat(seat_id)
    if not seat:
        raise ValueError("enterprise_seat_not_found")
    current = seat.get("status") or "pending"
    allowed = ALLOWED_SEAT_TRANSITIONS.get(current, set())
    if to_status not in allowed:
        raise ValueError(f"invalid_seat_transition:{current}->{to_status}")

    patch = {"status": to_status}
    if to_status in ("active", "waiting"):
        resolved_account_id = account_id or seat.get("accountId")
        if not resolved_account_id or not _is_uuid(resolved_account_id):
            raise ValueError("valid_account_id_required_to_activate_seat")
        patch["accountId"] = resolved_account_id
        if to_status == "active":
            patch["activatedAt"] = _utc_now()
            patch["waitingUntil"] = None
        else:
            patch["waitingUntil"] = waiting_until
    elif to_status == "grace":
        now = _utc_now()
        patch["graceStartedAt"] = now
        patch["graceUntil"] = _iso_plus_days(now, GRACE_PERIOD_DAYS)
    elif to_status == "released":
        if released_reason not in VALID_RELEASE_REASONS:
            raise ValueError("invalid_released_reason")
        patch["releasedAt"] = _utc_now()
        patch["releasedReason"] = released_reason

    updated = _patch_seat(seat_id, patch)
    write_seat_event(
        seat, to_status, actor, reason,
        metadata={"patch": {k: v for k, v in patch.items() if k != "status"}},
    )
    return updated


# ---- 會員資格授予（2.5、5.1、5A 三條鐵律 + 3.3 批次授予）----
#
# 三條不可妥協的鐵律（違反任一條都要在 grant_enterprise_membership() 內被擋下，
# 不是靠呼叫端自律）：
#   1. provider=enterprise 的授予，grant_ref 必填——validate_subscription_grant_ref()
#   2. 未付款不得開通：授予前必查該公司「當期」請款單狀態為 paid（或已開發票的 invoiced）
#      ——assert_client_has_paid_invoice()。查不到任何一張已付款的請款單一律拒絕，
#      沒有任何自動開通的旁路。
#   3. 不得重複授予：先比對帳號現有的個人（非企業）有效訂閱等級——
#      企業等級大於等於個人等級才正常授予；企業等級低於個人等級時，
#      席次轉 waiting、不寫 subscription_ledger、記下個人訂閱到期日，
#      等到期當天由本函式自動接手（見 5A）。

PLAN_RANK = {"free": 0, "plus": 1, "pro": 2}


def _plan_rank(tier):
    return PLAN_RANK.get(str(tier or "free").strip().lower(), 0)


def validate_subscription_grant_ref(provider, grant_ref):
    """需求單 2.5 鐵律 1：任何一筆非 Apple 來源的會員資格，grant_ref 必填。
    沒有來源的授予一律拒絕——這是防止改了 Pro 但沒人記得為什麼的唯一手段。
    資料庫另有 subscription_ledger_enterprise_requires_grant_ref check constraint 做最後防線
    （見 supabase/sql/020_enterprise_seats.sql），這裡是 app 層先擋，給更快更明確的錯誤訊息。"""
    provider_key = str(provider or "").strip().lower()
    if provider_key != "apple" and not grant_ref:
        raise ValueError("grant_ref_required_for_non_apple_provider")


PAID_INVOICE_STATUSES = ("paid", "invoiced")


def _read_local_invoices(client_id=None):
    """讀 enterprise_billing.py 本地備援檔（同一個環境變數／預設路徑，不 import 該模組）。
    Supabase 未啟用時的最後一道查詢——沒有這層，本機模式下 mark-paid 之後
    grant_enterprise_membership 永遠查不到剛入帳的請款單，鐵律 2 會一路誤擋。"""
    items = _read_json_file(INVOICES_PATH, [])
    if not isinstance(items, list):
        items = []
    if client_id:
        items = [i for i in items if i.get("enterpriseClientId") == client_id]
    items.sort(key=lambda i: i.get("periodStart") or "", reverse=True)
    return items


def client_latest_invoice(client_id):
    """該公司「當期」請款單，即依 period_start 排序最新一張（見 supabase_adapter.py
    load_enterprise_invoices 的 order）。請款單的產生與收款登記屬 engine/enterprise_billing.py，
    這裡只唯讀。Supabase 啟用但查不到任何請款單時，安全預設視為未付款（鐵律 2 寧可
    誤擋、不可誤放）；Supabase 未啟用（本機／測試）才退到本地備援檔，讓 mark-paid
    寫進去的狀態真的能被看見。"""
    backend = _backend()
    try:
        invoices = backend.load_enterprise_invoices(client_id=client_id, limit=1)
        if invoices is not None:
            return invoices[0] if invoices else None
    except Exception as exc:
        if backend.enabled() and not _is_missing_table_error(exc):
            raise
        _log_fallback(f"load enterprise invoices for {client_id}", exc)
    local = _read_local_invoices(client_id=client_id)
    return local[0] if local else None


def assert_client_has_paid_invoice(client_id):
    """需求單 5.1 鐵律 2「未付款不得開通」：授予前必須有一張狀態為 paid（或已開發票的
    invoiced）的請款單，否則一律拒絕，不存在任何先開通、之後補款的例外路徑。
    連 Edward 個案核准的 3 到 5 席試辦，也是在 enterprise_invoices 手動記一筆 paid
    才能過這關，不是繞過程式碼另開後門（需求單 5.1 例外條款原文）。"""
    invoice = client_latest_invoice(client_id)
    if not invoice or invoice.get("status") not in PAID_INVOICE_STATUSES:
        raise ValueError("enterprise_invoice_not_paid")


INDIVIDUAL_ACTIVE_STATUSES = ("active", "trial", "grace_period")


def _individual_active_ledger(account_id):
    """讀該帳號目前非企業來源的有效訂閱（provider 不是 enterprise、且 status 仍在生效
    狀態）。用於需求單 5A：判斷長輩是不是已經自己在 App Store 買了 Plus 或 Pro。
    找不到、或目前有效訂閱本來就是企業授予的，一律回 None，代表沒有個人已購買要顧慮。
    本機 JSON 備援模式（Supabase 未設定）查不到個人訂閱資料——billing_store.json 是
    server.py 另一支檔案管理的，這裡不跨檔案讀取；回 None（視為個人無購買），
    這是已知限制，只在 Supabase 已配置時才有真正的比對能力，回報中會明確標註。"""
    backend = _backend()
    row = None
    try:
        row = backend.get_latest_subscription_ledger(account_id)
    except Exception as exc:
        if backend.enabled() and not _is_missing_table_error(exc):
            raise
        _log_fallback(f"get latest subscription ledger for {account_id}", exc)
        row = None
    if not row:
        return None
    provider = str(row.get("provider") or "").strip().lower()
    status = str(row.get("status") or "").strip().lower()
    if provider == "enterprise" or status not in INDIVIDUAL_ACTIVE_STATUSES:
        return None
    return row


def _find_active_ledger_by_grant_ref(grant_ref):
    """鐵律 3 的 idempotent 防線：同一顆席次已經授予過，就不要再插第二筆
    subscription_ledger（不得重複授予不只指個人跟企業，也包含同一筆企業授予被按兩次）。"""
    backend = _backend()
    try:
        row = backend.get_subscription_ledger_by_grant_ref(grant_ref)
        if row is not None:
            status = str(row.get("status") or "").strip().lower()
            return row if status == "active" else None
    except Exception as exc:
        if backend.enabled() and not _is_missing_table_error(exc):
            raise
        _log_fallback(f"get subscription ledger by grant_ref {grant_ref}", exc)
    grants = _read_json_file(LOCAL_GRANTS_PATH, [])
    if not isinstance(grants, list):
        return None
    for g in reversed(grants):
        if g.get("grantRef") == grant_ref:
            return g
    return None


def grant_enterprise_membership(seat_id, actor="admin", reason="batch_grant"):
    """需求單 3.3 批次授予：對一筆已綁定帳號的席次寫入 subscription_ledger
    （provider=enterprise、active_plan=公司的 plan_tier、grant_ref=這筆席次 id），
    並在 enterprise_seat_events 留一筆痕跡。

    三條鐵律依序檢查，任一條不過就整個函式失敗或轉 waiting，不會有部分執行：
      1. grant_ref 必填 —— validate_subscription_grant_ref()
      2. 未付款不得開通 —— assert_client_has_paid_invoice()，ValueError 直接中止，不授予
      3. 不得重複授予 —— 比對個人現有等級；個人等級較高就轉 waiting、不寫 ledger

    回傳：
      granted=True 時 → granted/waiting/ledger/seat
      waiting=True 時 → granted=False、waiting=True、seat、reason=individual_plan_higher
    """
    seat = get_seat(seat_id)
    if not seat:
        raise ValueError("enterprise_seat_not_found")
    if seat.get("status") not in ("active", "waiting", "grace"):
        raise ValueError("seat_must_be_active_or_waiting_to_grant_membership")
    account_id = seat.get("accountId")
    if not account_id:
        raise ValueError("seat_has_no_bound_account")
    client = get_client(seat["enterpriseClientId"])
    if not client:
        raise ValueError("enterprise_client_not_found")

    # 鐵律 2：未付款不得開通，不管席次現在是什麼狀態，這關永遠先過，沒有旁路。
    assert_client_has_paid_invoice(client["id"])

    # 鐵律 3：不得重複授予，先看帳號現有的個人（非企業）有效訂閱等級。
    individual = _individual_active_ledger(account_id)
    individual_plan = (individual or {}).get("active_plan") or (individual or {}).get("activePlan") or "free"
    if individual and _plan_rank(individual_plan) > _plan_rank(client["planTier"]):
        expires_at = individual.get("expires_at") or individual.get("expiresAt")
        if seat.get("status") == "waiting":
            updated_seat = seat
        else:
            updated_seat = transition_seat(
                seat_id, "waiting", actor=actor, reason="grant_blocked_individual_plan_higher",
                account_id=account_id, waiting_until=expires_at,
            )
        return {
            "granted": False, "waiting": True, "seat": updated_seat,
            "reason": "individual_plan_higher",
            "individualPlan": individual_plan, "individualExpiresAt": expires_at,
        }

    # 鐵律 1：grant_ref 必填（企業來源永遠有 grant_ref=seat id，這裡主要是防禦 seat.id 空字串）。
    grant_ref = seat["id"]
    validate_subscription_grant_ref("enterprise", grant_ref)

    # 鐵律 3 續：同一席次已經授予過，別再插第二筆（idempotent，不算錯誤）。
    existing_grant = _find_active_ledger_by_grant_ref(grant_ref)
    if existing_grant:
        return {"granted": True, "waiting": False, "ledger": existing_grant, "seat": seat, "idempotent": True}

    payload = {
        "account_id": account_id,
        "platform": "web",
        "provider": "enterprise",
        "product_id": f"enterprise:{client['planTier']}",
        "status": "active",
        "active_plan": client["planTier"],
        "entitlements": {},
        "grant_ref": grant_ref,
        "verified_at": _utc_now(),
        "raw_event_ref": f"enterprise_client:{client['id']}",
    }

    ledger_row = None
    backend = _backend()
    try:
        ledger_row = backend.insert_enterprise_subscription_grant(payload)
    except Exception as exc:
        if backend.enabled() and not _is_missing_table_error(exc):
            raise
        _log_fallback("insert enterprise subscription grant to Supabase", exc)
    if ledger_row is None:
        ledger_row = {
            "accountId": account_id,
            "provider": "enterprise",
            "activePlan": client["planTier"],
            "grantRef": grant_ref,
            "status": "active",
            "verifiedAt": _utc_now(),
        }
        grants = _read_json_file(LOCAL_GRANTS_PATH, [])
        if not isinstance(grants, list):
            grants = []
        grants.append(ledger_row)
        _write_json_file(LOCAL_GRANTS_PATH, grants)

    # 原本是 waiting（個人剛好到期、輪到企業接手）就順手把席次轉正成 active。
    seat_after = seat
    if seat.get("status") == "waiting":
        seat_after = transition_seat(
            seat_id, "active", actor=actor, reason="individual_plan_expired_handover",
            account_id=account_id,
        )

    write_seat_event(
        seat_after, seat_after.get("status"), actor, reason,
        metadata={
            "grantRef": grant_ref,
            "planTier": client["planTier"],
            "enterpriseClientId": client["id"],
            "accountId": account_id,
        },
    )
    return {"granted": True, "waiting": False, "ledger": ledger_row, "seat": seat_after}


# ---- 會員資格收回（2026-07-30 Edward：「到期自動會轉會員身分」）----
#
# 為什麼是「補一筆新紀錄」而不是「改掉舊那筆」：
#   · subscription_ledger 是流水帳，兩邊讀取（後台名冊 load_account_plans、
#     App 那條 load_billing_store）都取「最新一筆」。補一筆 free 進去，兩邊同時看到 free，
#     而當初那筆企業授予留著當歷史憑證（收費爭議時要拿得出來）。
#   · 直接改舊那筆會毀掉憑證，而且只要有一邊改用不同排序就會兩邊各說各話。
def revoke_enterprise_membership(seat_id, actor="admin", reason="seat_released"):
    """把某顆席次授予的會員資格收回：補一筆 free／expired 的訂閱紀錄，
    讓後台名冊與 App 兩邊都立刻看到「已經不是付費會員」。

    冪等：這顆席次目前沒有生效中的企業授予（沒授予過、或已經收回過）就直接回
    revoked=False，不會補第二筆 free。
    """
    seat = get_seat(seat_id)
    if not seat:
        raise ValueError("enterprise_seat_not_found")
    account_id = seat.get("accountId")
    if not account_id:
        return {"revoked": False, "reason": "seat_has_no_bound_account", "seat": seat}

    grant = _find_active_ledger_by_grant_ref(seat["id"])
    if not grant:
        return {"revoked": False, "reason": "no_active_enterprise_grant", "seat": seat}

    payload = {
        "account_id": account_id,
        "platform": "web",
        "provider": "enterprise",
        "product_id": "enterprise:revoked",
        "status": "expired",
        "active_plan": "free",
        "entitlements": {},
        # provider=enterprise 的紀錄一定要指出處（資料庫層有 check constraint 把關），
        # 所以收回這筆也掛在同一顆席次上——一眼看得出是哪顆席次到期造成的。
        "grant_ref": seat["id"],
        "verified_at": _utc_now(),
        "raw_event_ref": f"enterprise_seat_revoked:{seat['id']}",
    }

    ledger_row = None
    backend = _backend()
    try:
        ledger_row = backend.insert_enterprise_subscription_grant(payload)
    except Exception as exc:
        if backend.enabled() and not _is_missing_table_error(exc):
            raise
        _log_fallback("insert enterprise membership revocation", exc)
    if ledger_row is None:
        ledger_row = {
            "accountId": account_id, "provider": "enterprise", "activePlan": "free",
            "grantRef": seat["id"], "status": "expired", "verifiedAt": _utc_now(),
        }
        grants = _read_json_file(LOCAL_GRANTS_PATH, [])
        if not isinstance(grants, list):
            grants = []
        grants.append(ledger_row)
        _write_json_file(LOCAL_GRANTS_PATH, grants)

    write_seat_event(
        seat, seat.get("status"), actor, reason,
        metadata={"membershipRevoked": True, "grantRef": seat["id"], "accountId": account_id},
    )
    return {"revoked": True, "ledger": ledger_row, "seat": seat, "accountId": account_id}


# ---- 到期自動處理（2026-07-30）----
#
# 三件事，順序有意義：
#   ① 合約到期的公司 → 旗下 active 席次進 30 天緩衝期（不是立刻斷，長輩不該當天被切掉）
#   ② 緩衝期跑完的席次 → 正式釋出，並且收回會員資格（這一段以前完全沒做＝公司停付款後
#      那個人的 Pro 會一直留著）
#   ③ 等待中的席次到了個人訂閱到期日 → 由企業接手（原本就設計好、但沒有人來按）
#
# dry_run 預設 True：跟 60 天閒置清除同一個規矩——先出報告，看過才敢真的動。
def sweep_seat_lifecycle(dry_run=True, actor="scheduler", now=None):
    """巡一遍所有企業席次，把該進緩衝期／該釋出並收回／該接手的都處理掉。

    回傳每一類的清單與筆數；dry_run=True 時只列出「會做什麼」，不真的動資料。
    單筆出錯不影響其他筆——錯誤收在 errors 裡回報，不讓一顆壞席次擋住整輪巡檢。
    """
    moment = _parse_when(now) or datetime.now(timezone.utc)
    planned = {"toGrace": [], "toReleased": [], "handedOver": []}
    errors = []

    clients_by_id = {}
    for client in list_clients() or []:
        clients_by_id[client.get("id")] = client

    seats = list_seats() or []

    for seat in seats:
        seat_id = seat.get("id")
        status = seat.get("status")
        client = clients_by_id.get(seat.get("enterpriseClientId")) or {}
        try:
            # ① 合約到期 → 進緩衝期
            if status == "active":
                contract_end = _parse_when(client.get("contractEnd") or client.get("contract_end"))
                if contract_end and contract_end < moment:
                    planned["toGrace"].append({
                        "seatId": seat_id, "accountId": seat.get("accountId"),
                        "clientName": client.get("name"), "contractEnd": client.get("contractEnd"),
                    })
                    if not dry_run:
                        transition_seat(seat_id, "grace", actor=actor, reason="contract_ended")
                continue

            # ② 緩衝期跑完 → 釋出 + 收回會員資格
            if status == "grace":
                grace_until = _parse_when(seat.get("graceUntil") or seat.get("grace_until"))
                if grace_until and grace_until < moment:
                    entry = {
                        "seatId": seat_id, "accountId": seat.get("accountId"),
                        "clientName": client.get("name"), "graceUntil": seat.get("graceUntil"),
                        "membershipRevoked": None,
                    }
                    if not dry_run:
                        # 先收回會員資格、再把席次標成已釋出。順序反了的話，
                        # 收回那步若失敗，席次已經是 released（不能再轉狀態），
                        # 這顆席次就永遠卡在「已釋出但人還是付費會員」。
                        outcome = revoke_enterprise_membership(
                            seat_id, actor=actor, reason="grace_period_ended")
                        entry["membershipRevoked"] = bool(outcome.get("revoked"))
                        transition_seat(seat_id, "released", actor=actor,
                                        reason="grace_period_ended", released_reason="contract_end")
                    planned["toReleased"].append(entry)
                continue

            # ③ 等待中的席次：個人訂閱到期了，換企業接手
            if status == "waiting":
                waiting_until = _parse_when(seat.get("waitingUntil") or seat.get("waiting_until"))
                if waiting_until and waiting_until < moment:
                    entry = {
                        "seatId": seat_id, "accountId": seat.get("accountId"),
                        "clientName": client.get("name"), "waitingUntil": seat.get("waitingUntil"),
                        "granted": None,
                    }
                    if not dry_run:
                        outcome = grant_enterprise_membership(
                            seat_id, actor=actor, reason="individual_plan_expired_handover")
                        entry["granted"] = bool(outcome.get("granted"))
                    planned["handedOver"].append(entry)
                continue
        except Exception as exc:
            errors.append({"seatId": seat_id, "status": status, "error": str(exc)})

    return {
        "dryRun": bool(dry_run),
        "checkedSeats": len(seats),
        "toGrace": planned["toGrace"],
        "toReleased": planned["toReleased"],
        "handedOver": planned["handedOver"],
        "summary": {
            "toGrace": len(planned["toGrace"]),
            "toReleased": len(planned["toReleased"]),
            "handedOver": len(planned["handedOver"]),
            "errors": len(errors),
        },
        "errors": errors,
        "ranAt": _utc_now(),
    }


def batch_grant_enterprise_membership(seat_ids, actor="admin", reason="batch_grant"):
    """需求單 3.3、3.6 /admin/enterprise/seats/grant：對多筆席次批次授予，逐筆呼叫
    grant_enterprise_membership()，單筆失敗不影響其他筆，回傳逐筆結果，不是全部回滾。"""
    results = []
    for seat_id in seat_ids or []:
        try:
            outcome = grant_enterprise_membership(seat_id, actor=actor, reason=reason)
            results.append({"seatId": seat_id, "ok": True, **outcome})
        except Exception as exc:
            results.append({"seatId": seat_id, "ok": False, "error": str(exc)})
    granted = sum(1 for r in results if r.get("ok") and r.get("granted"))
    waiting = sum(1 for r in results if r.get("ok") and r.get("waiting"))
    blocked = sum(1 for r in results if not r.get("ok"))
    return {
        "results": results,
        "summary": {"granted": granted, "waiting": waiting, "blocked": blocked, "total": len(results)},
    }


# ---- 名單匯入（3.2 五種分類預檢 + 執行匯入）----

IMPORT_CSV_EMAIL_KEYS = ("email", "e-mail", "信箱", "電子郵件")
IMPORT_CSV_NOTE_KEYS = ("備註", "note", "notes", "remark")


def parse_seat_import_csv(csv_text):
    """需求單 3.2 範本欄位：email（必填）、備註（選填）。欄名中英皆收，不管大小寫。"""
    reader = csv.DictReader(io.StringIO(csv_text or ""))
    rows = []
    for row in reader:
        email, note = None, None
        for key, value in row.items():
            key_norm = str(key or "").strip().lower()
            if key_norm in IMPORT_CSV_EMAIL_KEYS:
                email = value
            elif key_norm in IMPORT_CSV_NOTE_KEYS:
                note = value
        rows.append({"email": email, "note": note})
    return rows


def build_seat_import_template_csv():
    """3.2 範本匯出：CSV，欄位 email(必填)、備註(選填)。"""
    buf = io.StringIO()
    writer = csv.writer(buf)
    writer.writerow(["email", "備註"])
    writer.writerow(["example@company.com", ""])
    return buf.getvalue()


def build_seat_export_csv(client_id=None, status=None):
    """3.6 /admin/enterprise/seats/export：匯出現有席次明細（不是範本，範本另呼叫
    build_seat_import_template_csv）。"""
    seats = list_seats(client_id=client_id, status=status)
    buf = io.StringIO()
    writer = csv.writer(buf)
    writer.writerow(["email", "status", "account_id", "activated_at", "waiting_until", "grace_until", "released_at", "note",
                     "member_name", "member_phone", "redeem_code", "redeemed_at"])
    for s in seats:
        writer.writerow([
            s.get("inviteEmail", ""), s.get("status", ""), s.get("accountId") or "",
            s.get("activatedAt") or "", s.get("waitingUntil") or "", s.get("graceUntil") or "",
            s.get("releasedAt") or "", s.get("notes") or "",
            s.get("memberName") or "", s.get("memberPhone") or "",
            format_redeem_code(s.get("redeemCode")), s.get("redeemedAt") or "",
        ])
    return buf.getvalue()


# ---- 開通碼（033 · 2026-11-17）----
#
# 為什麼不靠 email：正式庫 14 個帳號裡 6 個是蘋果隱藏信箱，機構名單上的真信箱對不上；
# 手機號碼一筆都沒有。開通碼讓「這席是誰的」由持碼的人登入後自己認領。
#
# 不變的鐵律：錢沒到、帳號不開。輸入開通碼只做「綁定」（席次 pending -> active、記下帳號），
# 會員資格仍然走 grant_enterprise_membership()——機構還沒入帳就只會是「已登記、等開通」。

_FULLWIDTH_DIGITS = {ord("０") + i: ord("0") + i for i in range(10)}
_CODE_SEAT_LOCK = threading.RLock()


def normalize_redeem_code(value):
    """把使用者輸入的開通碼整理成 8 位半形數字；整理不出來回空字串。
    收：半形／全形數字（長輩的輸入法常跳全形）、中間夾的空白與橫線（卡片上印 1234-5678）。
    不收：任何英文字母或其他符號混在裡面——那不是打錯分隔符號，是打錯碼，直接判格式不對，
    不要好心地把字母濾掉後拿剩下的數字去比對。"""
    text = str(value or "").translate(_FULLWIDTH_DIGITS)
    for sep in (" ", "　", "-", "－", "—", "–"):
        text = text.replace(sep, "")
    if len(text) != REDEEM_CODE_LENGTH or not text.isdigit() or not text.isascii():
        return ""
    return text


def format_redeem_code(code):
    """給人看的寫法：1234-5678。沒有碼回空字串。"""
    code = str(code or "")
    if len(code) != REDEEM_CODE_LENGTH:
        return code
    return code[:4] + "-" + code[4:]


def generate_redeem_code():
    return "".join(str(secrets.randbelow(10)) for _ in range(REDEEM_CODE_LENGTH))


def clean_member_phone(value):
    """機構名冊上的手機：只留數字與開頭的 +，其餘（空白、橫線、括號）拿掉。認人用、不驗證。"""
    text = str(value or "").strip()
    plus = text.startswith("+")
    digits = "".join(ch for ch in text if ch.isdigit())
    if not digits:
        return None
    return (("+" if plus else "") + digits)[:MEMBER_PHONE_MAX]


def find_seat_by_redeem_code(code):
    code = normalize_redeem_code(code)
    if not code:
        return None
    backend = _backend()
    try:
        remote = backend.get_enterprise_seat_by_redeem_code(code)
        if remote is not None:
            return remote
        if backend.enabled():
            return None
    except Exception as exc:
        if backend.enabled() and not _is_missing_table_error(exc):
            raise
        _log_fallback("find enterprise seat by redeem code", exc)
    items = _read_json_file(SEATS_PATH, [])
    if not isinstance(items, list):
        return None
    for item in items:
        if str(item.get("redeemCode") or "") == code:
            return normalize_seat(item)
    return None


def _create_code_seat(client_id, name=None, phone=None, note=None):
    """建一席帶開通碼的 pending 席次。碼撞到（唯一索引擋下或本機已存在）就換一組重試。"""
    last_error = None
    for _ in range(6):
        code = generate_redeem_code()
        if find_seat_by_redeem_code(code):
            continue
        seat = normalize_seat({
            "enterpriseClientId": client_id, "status": "pending", "redeemCode": code,
            "memberName": name, "memberPhone": phone, "notes": note,
        })
        backend = _backend()
        try:
            remote = backend.create_enterprise_seat(seat)
            if remote is not None:
                write_seat_event({"id": remote["id"], "status": None}, "pending", actor="system",
                                 reason="seat_created_with_redeem_code", metadata={"source": "redeem_code"})
                return remote
        except Exception as exc:
            if backend.enabled() and not _is_missing_table_error(exc):
                # 最可能是剛好撞到唯一索引；換一組再試，試完還不行才把錯誤丟出去
                #（例如 033 還沒套用：invite_email 仍是 not null，每一次都會失敗）。
                last_error = exc
                continue
            _log_fallback("create enterprise code seat in Supabase", exc)
        with _CODE_SEAT_LOCK:
            items = _read_json_file(SEATS_PATH, [])
            if not isinstance(items, list):
                items = []
            now = _utc_now()
            record = {**seat, "id": str(uuid.uuid4()), "createdAt": now, "updatedAt": now}
            items.append(record)
            _write_json_file(SEATS_PATH, items)
        write_seat_event({"id": record["id"], "status": None}, "pending", actor="system",
                         reason="seat_created_with_redeem_code", metadata={"source": "redeem_code"})
        return record
    if last_error is not None:
        raise last_error
    raise ValueError("redeem_code_generation_failed")


def create_code_seats(client_id, rows=None, count=None, confirm_over_quota=False):
    """後台「產生開通碼」：幫一家機構開一批帶開通碼的待開通席次。
    rows：機構給的名冊，每筆 {name, phone, note}（都選填，認人用）；
    count：不給名冊、只要 N 組空白的碼（之後發給誰由機構自己記）。兩個擇一，rows 優先。
    超過合約席次上限時預設整批不建（回 over_quota 讓畫面二次確認），confirm_over_quota=True 才照建。"""
    client = get_client(client_id)
    if not client:
        raise ValueError("enterprise_client_not_found")
    if str(client.get("status") or "") == "ended":
        raise ValueError("enterprise_client_ended")
    entries = []
    if isinstance(rows, list) and rows:
        for raw in rows:
            raw = raw or {}
            name = str(raw.get("name") or raw.get("姓名") or raw.get("稱呼") or "").strip()[:MEMBER_NAME_MAX] or None
            phone = clean_member_phone(raw.get("phone") or raw.get("手機") or raw.get("電話"))
            note = str(raw.get("note") or raw.get("備註") or "").strip()[:200] or None
            entries.append({"name": name, "phone": phone, "note": note})
    else:
        try:
            wanted = int(count or 0)
        except (TypeError, ValueError):
            wanted = 0
        entries = [{"name": None, "phone": None, "note": None} for _ in range(max(0, wanted))]
    if not entries:
        raise ValueError("code_seat_rows_required")
    if len(entries) > CODE_SEATS_MAX_PER_CALL:
        raise ValueError("code_seat_batch_too_large")

    existing = list_seats(client_id=client_id)
    occupied = len([s for s in existing if s["status"] != "released"])
    quota = int(client.get("seatQuota") or 0)
    over_by = max(0, occupied + len(entries) - quota) if quota else 0
    if over_by and not confirm_over_quota:
        return {"created": [], "overQuota": {"quota": quota, "occupied": occupied,
                                             "requested": len(entries), "overBy": over_by},
                "summary": {"createdCount": 0, "failedCount": 0}}

    created, failed = [], []
    for entry in entries:
        try:
            created.append(_create_code_seat(client_id, entry["name"], entry["phone"], entry["note"]))
        except Exception as exc:
            failed.append({**entry, "error": str(exc)})
    return {"created": created, "failed": failed,
            "summary": {"createdCount": len(created), "failedCount": len(failed)}}


def _claim_seat_for_account(seat, account_id):
    """把還沒人認領的席次綁到帳號。成功回更新後的席次；被別人搶先回 None。"""
    now = _utc_now()
    backend = _backend()
    try:
        claimed = backend.claim_enterprise_seat(seat["id"], account_id, now)
        if claimed is not False:
            return claimed
    except Exception as exc:
        if backend.enabled() and not _is_missing_table_error(exc):
            raise
        _log_fallback(f"claim enterprise seat {seat['id']} in Supabase", exc)
    with _CODE_SEAT_LOCK:
        items = _read_json_file(SEATS_PATH, [])
        if not isinstance(items, list):
            items = []
        for idx, item in enumerate(items):
            if item.get("id") != seat["id"]:
                continue
            if item.get("accountId") or (item.get("status") or "pending") != "pending":
                return None
            item = {**item, "accountId": account_id, "status": "active",
                    "activatedAt": now, "redeemedAt": now, "updatedAt": now}
            items[idx] = item
            _write_json_file(SEATS_PATH, items)
            return normalize_seat(item)
    return None


def _client_contract_over(client, today=None):
    if str(client.get("status") or "") == "ended":
        return True
    contract_end = client.get("contractEnd") or client.get("contract_end")
    if not contract_end:
        return False
    try:
        end_date = datetime.strptime(str(contract_end)[:10], "%Y-%m-%d").date()
    except ValueError:
        return False
    return end_date < (today or datetime.now(timezone.utc).date())


def _seat_grant_state(seat, client):
    """這席現在對使用者來說是什麼狀態（給 App 顯示用）。"""
    if seat.get("status") == "waiting":
        return "waiting"
    if seat.get("status") in ("active", "grace") and _find_active_ledger_by_grant_ref(seat["id"]):
        return "activated"
    return "registered"


def redeem_seat_code(code, account_id, actor="member"):
    """使用者登入後輸入開通碼。回 {result, seat, client}；result 四種：
      activated   席次綁好、會員資格也開了
      registered  席次綁好，但機構還沒入帳——入帳後由後台批次授予生效（錢沒到、帳號不開）
      waiting     席次綁好，但他自己買的方案比機構給的高，等個人訂閱到期自動接手（需求單 5A）
    同一個帳號重複輸入自己已經用過的碼＝回目前狀態，不算錯（alreadyYours=True）。

    擋下的情況丟 ValueError：
      invalid_code_format   不是 8 位數字
      code_not_found        沒有這組碼
      code_already_used     已經被別的帳號用掉
      code_expired          席次已釋出，或這家機構合約已結束
      already_has_seat      這個帳號手上已經有另一席
    """
    normalized = normalize_redeem_code(code)
    if not normalized:
        raise ValueError("invalid_code_format")
    if not account_id or not _is_uuid(account_id):
        raise ValueError("valid_account_id_required_to_activate_seat")
    seat = find_seat_by_redeem_code(normalized)
    if not seat:
        raise ValueError("code_not_found")
    client = get_client(seat["enterpriseClientId"])
    if not client:
        raise ValueError("code_not_found")

    if seat.get("accountId"):
        if seat["accountId"] != account_id:
            raise ValueError("code_already_used")
        if seat.get("status") == "released":
            raise ValueError("code_expired")
        return {"result": _seat_grant_state(seat, client), "seat": seat, "client": client, "alreadyYours": True}
    if seat.get("status") != "pending" or _client_contract_over(client):
        raise ValueError("code_expired")

    held = [s for s in list_seats(account_id=account_id)
            if s.get("accountId") == account_id and s["status"] in SEAT_HOLDING_STATUSES and s["id"] != seat["id"]]
    if held:
        raise ValueError("already_has_seat")

    claimed = _claim_seat_for_account(seat, account_id)
    if not claimed:
        raise ValueError("code_already_used")
    write_seat_event(seat, "active", actor, "redeem_code_claimed",
                     metadata={"patch": {"accountId": account_id}, "source": "redeem_code"})

    try:
        granted = grant_enterprise_membership(claimed["id"], actor=actor, reason="redeem_code_grant")
    except ValueError as exc:
        # enterprise_invoice_not_paid 是預期內：機構還沒入帳。其他 ValueError 一樣不讓綁定白做——
        # 席次已經是他的，會員資格留給後台之後補授予；原因記在紀錄裡給人查。
        if str(exc) != "enterprise_invoice_not_paid":
            LOGGER.warning("redeem code bound but grant failed for seat %s: %s", claimed["id"], exc)
        return {"result": "registered", "seat": claimed, "client": client, "grantBlockedBy": str(exc)}
    if granted.get("waiting"):
        return {"result": "waiting", "seat": granted.get("seat") or claimed, "client": client}
    return {"result": "activated", "seat": granted.get("seat") or claimed, "client": client}


def _categorize_import_rows(client, rows):
    """3.2 預檢核心：五種分類共用邏輯，import_preview（唯讀）與 import_commit（真的寫入）
    都呼叫這個函式，避免預檢結果跟實際匯入結果兜不起來。

    判斷順序（一封 email 只落在一個分類）：
      1. 空或格式不對，直接跳過，不計入任何分類，避免髒資料污染統計
      2. 這批次裡重複、或本公司已存在，歸 duplicates
      3. 屬於其他公司的既有席次，歸 ownedByOtherClient，一律擋下不自動搶
      4. 加進來後會超過 seat_quota，歸 overQuota（不論原本是新的還是已註冊）
      5. 其餘：該 email 已有對應的已註冊帳號，歸 alreadyRegistered；否則歸 newSeats
    """
    existing_client_seats = list_seats(client_id=client["id"])
    existing_emails = {s["inviteEmail"] for s in existing_client_seats}
    occupied = len([s for s in existing_client_seats if s["status"] != "released"])
    quota = int(client.get("seatQuota") or 0)

    buckets = {"newSeats": [], "alreadyRegistered": [], "duplicates": [], "ownedByOtherClient": [], "overQuota": []}
    seen_in_batch = set()
    projected = occupied
    backend = _backend()

    for raw in rows or []:
        email = str((raw or {}).get("email") or "").strip().lower()
        note = (raw or {}).get("note") or (raw or {}).get("備註") or (raw or {}).get("notes")
        if not email or "@" not in email:
            continue
        entry = {"email": email, "note": note}
        if email in seen_in_batch or email in existing_emails:
            buckets["duplicates"].append(entry)
            continue
        seen_in_batch.add(email)

        others = find_seats_by_email(email, exclude_client_id=client["id"])
        if others:
            buckets["ownedByOtherClient"].append({**entry, "ownedByClientId": others[0]["enterpriseClientId"]})
            continue

        account_id = None
        try:
            auth_user = backend.find_auth_user_by_email(email)
        except Exception as exc:
            if backend.enabled() and not _is_missing_table_error(exc):
                raise
            _log_fallback(f"find auth user by email {email}", exc)
            auth_user = None
        if auth_user and auth_user.get("id"):
            try:
                identity = backend.resolve_auth_identity(auth_user["id"])
                account_id = (identity or {}).get("accountId")
            except Exception as exc:
                if backend.enabled() and not _is_missing_table_error(exc):
                    raise
                _log_fallback(f"resolve auth identity for {email}", exc)

        projected += 1
        target_entry = {**entry, "accountId": account_id} if account_id else entry
        if quota and projected > quota:
            buckets["overQuota"].append({**target_entry, "wouldBe": "alreadyRegistered" if account_id else "newSeats"})
        elif account_id:
            buckets["alreadyRegistered"].append(target_entry)
        else:
            buckets["newSeats"].append(target_entry)

    return buckets


def import_preview(client_id, rows):
    """3.6 /admin/enterprise/seats/import-preview：唯讀，不寫入任何資料。"""
    client = get_client(client_id)
    if not client:
        raise ValueError("enterprise_client_not_found")
    return _categorize_import_rows(client, rows)


def import_commit(client_id, rows, actor="admin", confirm_over_quota=False):
    """3.6 /admin/enterprise/seats/import-commit：真的寫入。
    newSeats 建 pending；alreadyRegistered 建立後立刻轉 active（綁帳號，對齊 2.2
    狀態圖「該 email 註冊或比對成功轉 active」）——注意這裡只是綁定，不是授予會員資格，
    後者是分開的 3.3 批次授予，仍會走鐵律 2、3 的付款與個人等級檢查。duplicates 與
    ownedByOtherClient 一律跳過，不自動搶。overQuota 預設跳過，confirm_over_quota=True
    時才依原本分類（新增或已註冊）照常匯入，這是介面上「超過要二次確認」的伺服器端落地。"""
    client = get_client(client_id)
    if not client:
        raise ValueError("enterprise_client_not_found")
    buckets = _categorize_import_rows(client, rows)

    created, activated, skipped, failed = [], [], [], []
    to_process = list(buckets["newSeats"]) + list(buckets["alreadyRegistered"])
    if confirm_over_quota:
        to_process += list(buckets["overQuota"])
    else:
        skipped += [{**e, "skipReason": "over_quota"} for e in buckets["overQuota"]]
    skipped += [{**e, "skipReason": "duplicate"} for e in buckets["duplicates"]]
    skipped += [{**e, "skipReason": "owned_by_other_client"} for e in buckets["ownedByOtherClient"]]

    for entry in to_process:
        email = entry["email"]
        try:
            seat = create_pending_seat(client_id, email, note=entry.get("note"))
            if entry.get("accountId"):
                seat = transition_seat(
                    seat["id"], "active", actor=actor, reason="import_matched_registered_account",
                    account_id=entry["accountId"],
                )
                activated.append(seat)
            else:
                created.append(seat)
        except Exception as exc:
            failed.append({**entry, "error": str(exc)})

    return {
        "created": created,
        "activated": activated,
        "skipped": skipped,
        "failed": failed,
        "summary": {
            "createdCount": len(created),
            "activatedCount": len(activated),
            "skippedCount": len(skipped),
            "failedCount": len(failed),
        },
    }


# ---- 後台總覽（3.1 企業客戶列表 + 3.4 單一公司明細）----

def _seat_counts_for_client(client_id):
    return _seat_counts(list_seats(client_id=client_id))


def _seat_counts(seats):
    counts = {"pending": 0, "waiting": 0, "active": 0, "grace": 0, "released": 0}
    for s in seats:
        status = s.get("status") or "pending"
        counts[status] = counts.get(status, 0) + 1
    return counts


def _client_status_light(client, overdue_days):
    """statusLight：overdue（有逾期未付欠款）優先於 expiring（合約 30 天內到期），其餘 ok。"""
    if overdue_days and overdue_days > 0:
        return "overdue"
    contract_end = client.get("contractEnd") or client.get("contract_end")
    if contract_end:
        try:
            end_date = datetime.strptime(str(contract_end)[:10], "%Y-%m-%d").replace(tzinfo=timezone.utc)
            days_left = (end_date - datetime.now(timezone.utc)).days
            if days_left <= 30:
                return "expiring"
        except ValueError:
            pass
    return "ok"


def _client_billing_snapshot(client_id):
    """唯讀彙總：累計欠款（已寄出、還沒收到錢的請款單金額加總）、最大逾期天數。
    草稿還沒寄給對方、0 元的單沒有錢要收，都不算欠款（跟 enterprise_billing.compute_outstanding_total 同一個定義）。
    寫入（產出請款單、標已寄出或已入帳）屬 engine/enterprise_billing.py 的責任。
    Supabase 未啟用時退到本地備援檔（同 client_latest_invoice 的理由）。"""
    backend = _backend()
    invoices = None
    try:
        invoices = backend.load_enterprise_invoices(client_id=client_id, limit=200)
    except Exception as exc:
        if backend.enabled() and not _is_missing_table_error(exc):
            raise
        _log_fallback(f"load enterprise invoices for {client_id}", exc)
        invoices = None
    if invoices is None:
        invoices = _read_local_invoices(client_id=client_id)
    outstanding = 0.0
    overdue_days = 0
    today = datetime.now(timezone.utc).date()
    for inv in invoices:
        status = inv.get("status")
        amount = _safe_number(inv.get("totalTwd"))
        if status not in ("issued", "sent") or inv.get("paidAt") or amount <= 0:
            continue
        outstanding += amount
        due_date = inv.get("dueDate")
        if due_date:
            try:
                due = datetime.strptime(str(due_date)[:10], "%Y-%m-%d").date()
                overdue_days = max(overdue_days, (today - due).days)
            except ValueError:
                pass
    return {"outstandingTwd": outstanding, "overdueDays": max(0, overdue_days), "invoices": invoices}


def clients_overview(query=None, status=None):
    """3.6 /admin/enterprise/clients：每家含 id、name、合約期間、seatQuota、activeSeats、
    waitingSeats、graceSeats、statusLight、estimatedMonthlyTwd、overdueDays、outstandingTwd。"""
    clients = list_clients(query=query, status=status)
    overview = []
    for client in clients:
        seats = list_seats(client_id=client["id"])
        counts = _seat_counts(seats)
        codes = redeem_code_stats(seats)
        billing = _client_billing_snapshot(client["id"])
        estimated_monthly = counts["active"] * _safe_number(client.get("unitPriceTwd"))
        overview.append({
            **client,
            "activeSeats": counts["active"],
            "waitingSeats": counts["waiting"],
            "graceSeats": counts["grace"],
            "pendingSeats": counts["pending"],
            "releasedSeats": counts["released"],
            "statusLight": _client_status_light(client, billing["overdueDays"]),
            "estimatedMonthlyTwd": round(estimated_monthly, 2),
            "overdueDays": billing["overdueDays"],
            "outstandingTwd": round(billing["outstandingTwd"], 2),
            "codes": codes,
        })
    return overview


def redeem_code_stats(seats):
    """一家機構的開通碼用到哪（後台『開通碼總覽』，2026-12-02）：發了幾組、幾組已有人開通、
    幾組還沒人用、幾組已收回，最近一次開通是什麼時候。只算有開通碼的席次（Email 邀請的不算）。"""
    stats = {"issued": 0, "redeemed": 0, "unused": 0, "released": 0, "lastRedeemedAt": None}
    for seat in seats or []:
        if not seat.get("redeemCode"):
            continue
        stats["issued"] += 1
        status = seat.get("status") or "pending"
        if status == "released":
            stats["released"] += 1
        elif seat.get("redeemedAt") or seat.get("accountId"):
            stats["redeemed"] += 1
        else:
            stats["unused"] += 1
        when = seat.get("redeemedAt")
        if when and (stats["lastRedeemedAt"] is None or str(when) > str(stats["lastRedeemedAt"])):
            stats["lastRedeemedAt"] = when
    return stats


def recent_code_redemptions(clients_overview_rows, limit=8):
    """全平台最近幾次開通（給後台總覽）：只回公司名、據點、時間、碼的末兩碼——
    不回長輩姓名電話、不回完整開通碼（後台畫面截圖外流也不會被拿去用）。"""
    names = {c.get("id"): c.get("name") for c in clients_overview_rows or []}
    items = []
    for seat in list_seats():
        client_id = seat.get("enterpriseClientId")
        if client_id not in names or not seat.get("redeemCode") or not seat.get("redeemedAt"):
            continue
        code = str(seat.get("redeemCode") or "")
        items.append({
            "clientId": client_id,
            "clientName": names.get(client_id),
            "siteLabel": seat.get("siteLabel"),
            "redeemedAt": seat.get("redeemedAt"),
            "codeTail": code[-2:] if len(code) >= 2 else "",
            "status": seat.get("status"),
        })
    items.sort(key=lambda x: str(x.get("redeemedAt") or ""), reverse=True)
    return items[:max(1, int(limit or 8))]


def client_detail(client_id):
    """3.6 /admin/enterprise/client/detail：公司資料加席次明細加收款紀錄（請款單清單，
    含 reportRef 供下載月報或請款單）。"""
    client = get_client(client_id)
    if not client:
        return None
    seats = list_seats(client_id=client_id)
    counts = _seat_counts_for_client(client_id)
    billing = _client_billing_snapshot(client_id)
    return {
        "client": {
            **client,
            "activeSeats": counts["active"],
            "waitingSeats": counts["waiting"],
            "graceSeats": counts["grace"],
            "pendingSeats": counts["pending"],
            "releasedSeats": counts["released"],
            "statusLight": _client_status_light(client, billing["overdueDays"]),
            "outstandingTwd": round(billing["outstandingTwd"], 2),
            "overdueDays": billing["overdueDays"],
        },
        "seats": seats,
        "invoices": billing["invoices"],
    }


# ---- 開票／收款設定（單列表 · 2026-07-20 二次需求 · Edward 親提）----
# 背景：Edward 目前是一人公司，開發票要借用另一家公司的抬頭，開票方資訊
# （抬頭／統編／收款銀行）不能寫死、未來會換。原本 enterprise_billing.py 用環境變數
# MUNEA_ENTERPRISE_REMIT_INFO 頂著一個假字串，現在改成後台可填的一列設定。
#
# 給 enterprise_billing.py 用的入口（那支檔案的責任是把請款單上寫死的字串換成這份
# 設定，不在本檔範圍）：
#   enterprise_seats.get_billing_settings()              -> 讀目前設定（一定回 dict，不是 None）
#   enterprise_seats.is_billing_settings_configured(...)  -> 核心欄位是否都填了；
#     沒填時請款單／後台要顯示明顯提示，不能靜默印出空白（沒填不是錯誤，是還沒設定）

BILLING_SETTINGS_PATH = os.environ.get("MUNEA_ENTERPRISE_BILLING_SETTINGS_PATH") or os.path.join(HERE, "enterprise_billing_settings_store.json")
DEFAULT_PAYMENT_TERMS_DAYS = 15  # 對應需求單 4.2「次月 15 日前」既有邏輯的預設值，可調
# 核心欄位：任一沒填就視為「尚未設定開票資訊」——抬頭／收款銀行／戶名／帳號缺一不可，
# 沒有這些請款單印出來也沒意義（統編／電話／聯絡人／備註算選填，不影響 configured 判定）。
BILLING_SETTINGS_REQUIRED_FIELDS = ("issuerCompanyName", "bankName", "bankAccountName", "bankAccountNo")


def normalize_billing_settings(item=None):
    item = item or {}
    return {
        "issuerCompanyName": item.get("issuerCompanyName") or item.get("issuer_company_name"),
        "issuerTaxId": item.get("issuerTaxId") or item.get("issuer_tax_id"),
        "issuerAddress": item.get("issuerAddress") or item.get("issuer_address"),
        "issuerPhone": item.get("issuerPhone") or item.get("issuer_phone"),
        "issuerContactName": item.get("issuerContactName") or item.get("issuer_contact_name"),
        "bankName": item.get("bankName") or item.get("bank_name"),
        "bankBranch": item.get("bankBranch") or item.get("bank_branch"),
        "bankAccountName": item.get("bankAccountName") or item.get("bank_account_name"),
        "bankAccountNo": item.get("bankAccountNo") or item.get("bank_account_no"),
        "paymentTermsDays": int(
            item.get("paymentTermsDays") or item.get("payment_terms_days") or DEFAULT_PAYMENT_TERMS_DAYS
        ),
        "invoiceFooterNote": item.get("invoiceFooterNote") or item.get("invoice_footer_note"),
        "updatedAt": item.get("updatedAt") or item.get("updated_at"),
        "updatedBy": item.get("updatedBy") or item.get("updated_by"),
    }


def get_billing_settings():
    """唯一讀取入口。回傳一定是 normalize_billing_settings() 過的 dict，沒設定過就是
    核心欄位皆空——不是 None、呼叫端不必先判斷 None，直接用 is_billing_settings_configured()
    決定要不要顯示警示。"""
    backend = _backend()
    try:
        remote = backend.get_enterprise_billing_settings()
        if remote is not None:
            return normalize_billing_settings(remote)
    except Exception as exc:
        if backend.enabled() and not _is_missing_table_error(exc):
            raise
        _log_fallback("load enterprise billing settings from Supabase", exc)
    local = _read_json_file(BILLING_SETTINGS_PATH, None)
    return normalize_billing_settings(local)


def is_billing_settings_configured(settings=None):
    """需求單二次補充：沒設定完就不准靜默印空白，呼叫端（後台／請款單 HTML）用這個
    決定要不要顯示『尚未設定開票資訊』提示。不傳 settings 就自己查目前的；
    server.py 已經查過一次時可以把查到的傳進來，不必重複打一次。"""
    settings = settings if settings is not None else get_billing_settings()
    if not settings:
        return False
    return all((settings.get(field) or "").strip() for field in BILLING_SETTINGS_REQUIRED_FIELDS)


def save_billing_settings(payload, updated_by="admin"):
    settings = normalize_billing_settings(payload)
    settings["updatedAt"] = _utc_now()
    settings["updatedBy"] = updated_by or "admin"
    backend = _backend()
    try:
        remote = backend.save_enterprise_billing_settings(settings)
        if remote is not None:
            return normalize_billing_settings(remote)
    except Exception as exc:
        if backend.enabled() and not _is_missing_table_error(exc):
            raise
        _log_fallback("save enterprise billing settings to Supabase", exc)
    _write_json_file(BILLING_SETTINGS_PATH, settings)
    return settings

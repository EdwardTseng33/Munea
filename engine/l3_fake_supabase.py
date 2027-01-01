# -*- coding: utf-8 -*-
"""資安自我驗證用的「假雲端」：只在本機測試裡用，正式服務不會載入這個檔。

為什麼要這支：伺服器的「誰能碰哪筆資料」是在向雲端資料庫下查詢時決定的（每個查詢都帶
登入者自己的帳號條件）。只用假物件替掉資料層，就測不到這一段。這支在本機開一個小小的
HTTP 服務，照雲端資料庫（PostgREST）與登入服務（Supabase Auth）的介面回答，讓
engine/server.py 用**原本的程式**去連它——資料層、登入驗證都不用改一行、不用替身。

  - /auth/v1/user     ：憑證 → 使用者；被作廢的工作階段回 403 session_not_found
  - /rest/v1/<表>     ：GET／POST／PATCH／DELETE，支援本專案用到的篩選寫法
  - /rest/v1/rpc/<名> ：本專案用到的幾支資料庫函式（最小可用版）

另外附一個「只准連本機」的保險（block_external_network）：測試期間任何往外的連線一律拒絕，
保證不會碰到真的雲端。
"""
import glob
import json
import os
import re
import socket
import threading
import urllib.parse
import uuid
from datetime import datetime, timedelta, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

HERE = os.path.dirname(os.path.abspath(__file__))
SQL_DIR = os.path.join(os.path.dirname(HERE), "supabase", "sql")

RESERVED_PARAMS = {"select", "order", "limit", "offset", "on_conflict", "or", "and", "columns"}


def now_iso():
    return datetime.now(timezone.utc).isoformat()


# ── 從資料庫結構檔讀出每張表的欄位預設值，讓假雲端新增資料時跟真的一樣補欄位 ──────────

_DEFAULT_LITERAL = re.compile(r"default\s+(.+?)(?:\s+check\b|\s+references\b|\s+not\s+null\b|\s+unique\b|\s+primary\b|$)", re.I)


def _parse_default(expr):
    expr = expr.strip().rstrip(",").strip()
    low = expr.lower()
    if low.startswith("gen_random_uuid") or low.startswith("uuid_generate"):
        return lambda: str(uuid.uuid4())
    if low.startswith("now()") or low.startswith("timezone(") or low.startswith("current_timestamp"):
        return now_iso
    if low.startswith("true"):
        return lambda: True
    if low.startswith("false"):
        return lambda: False
    if low.startswith("null"):
        return lambda: None
    match = re.match(r"^'((?:[^']|'')*)'(::\w+(\[\])?)?", expr)
    if match:
        text = match.group(1).replace("''", "'")
        cast = (match.group(2) or "").lower()
        if cast.startswith("::json"):
            try:
                value = json.loads(text)
                return lambda: json.loads(json.dumps(value))
            except ValueError:
                return lambda: {}
        if text == "{}":
            return lambda: []          # text[] 的空陣列
        return lambda: text
    if low.startswith("array["):
        items = re.findall(r"'([^']*)'", expr)
        return lambda: list(items)
    match = re.match(r"^-?\d+(\.\d+)?", expr)
    if match:
        number = float(match.group(0)) if "." in match.group(0) else int(match.group(0))
        return lambda: number
    return None


def load_schema_defaults(sql_dir=SQL_DIR):
    """{表: {欄位: 產生預設值的函式}}。讀不懂的預設值就不補（等同該欄是空的）。"""
    tables = {}
    for path in sorted(glob.glob(os.path.join(sql_dir, "*.sql"))):
        with open(path, encoding="utf-8") as handle:
            sql = handle.read()
        for match in re.finditer(r"create table(?: if not exists)?\s+(?:public\.)?(\w+)\s*\((.*?)\n\);", sql, re.S | re.I):
            table, body = match.group(1), match.group(2)
            columns = tables.setdefault(table, {})
            for line in body.split("\n"):
                line = line.strip()
                col = re.match(r"^(\w+)\s+[\w\[\]\(\), ]+", line)
                if not col or col.group(1).lower() in ("unique", "primary", "constraint", "check", "foreign", "exclude"):
                    continue
                columns.setdefault(col.group(1), None)
                default = _DEFAULT_LITERAL.search(line)
                if default:
                    columns[col.group(1)] = _parse_default(default.group(1))
        for match in re.finditer(r"alter table(?: if exists)?\s+(?:public\.)?(\w+)(.*?);", sql, re.S | re.I):
            table, body = match.group(1), match.group(2)
            for add in re.finditer(r"add column(?: if not exists)?\s+(\w+)\s+([^,;]+)", body, re.I):
                columns = tables.setdefault(table, {})
                columns.setdefault(add.group(1), None)
                default = _DEFAULT_LITERAL.search(add.group(2))
                if default:
                    columns[add.group(1)] = _parse_default(default.group(1))
    return tables


# ── 分鐘帳的唯一鍵與白名單（照 supabase/sql/006、012、034）：真的資料庫會擋，假的也要擋 ──
# 每一條＝(欄位, 套用條件)。資料庫的唯一鍵碰到空值不算重複，這裡照做。

UNIQUE_KEYS = {
    "credit_transactions": [(("idempotency_key",), None)],
    "credit_wallets": [
        (("account_id", "person_id", "wallet_type", "period"), None),
        (("account_id", "wallet_type"), lambda row: row.get("wallet_type") == "purchased"
         and row.get("person_id") is None and row.get("period") is None),
        (("account_id", "period"), lambda row: row.get("wallet_type") == "free_allowance"),
    ],
}
ALLOWED_VALUES = {
    "credit_transactions": {
        "transaction_type": {"grant", "consume", "expire", "refund", "reversal", "adjustment"},
        "source": {"included_monthly", "apple_iap", "revenuecat", "promo", "admin_adjustment",
                   "refund_reversal", "b2b_contract", "system"},
    },
    "credit_wallets": {
        "wallet_type": {"included_monthly", "purchased", "free_allowance"},
        "status": {"active", "suspended", "closed"},
    },
    "credit_ledger": {
        "event_type": {"wallet_created", "included_allowance_granted", "credits_purchased", "credits_consumed",
                       "credits_expired", "credits_refunded", "credits_reversed", "admin_adjusted"},
    },
}
# 改一列就會自動換 updated_at 的表（資料庫的 set_updated_at 觸發器）；只列測試靠得到它的
TOUCH_UPDATED_AT = {"credit_wallets"}


def constraint_error(table, row, others):
    """這一列違反哪條規矩；沒有就回 None。格式照 PostgREST。"""
    for column, allowed in (ALLOWED_VALUES.get(table) or {}).items():
        if row.get(column) not in allowed:
            return 400, {"code": "23514", "message": "violates check constraint on %s.%s" % (table, column)}
    if table == "credit_wallets" and float(row.get("balance") or 0) < 0:
        return 400, {"code": "23514", "message": "violates check constraint on credit_wallets.balance"}
    keys = list(UNIQUE_KEYS.get(table) or [])
    if table in UNIQUE_KEYS:
        keys.append((("id",), None))
    for columns, applies in keys:
        if any(row.get(c) is None for c in columns) or (applies and not applies(row)):
            continue
        for other in others:
            if (not applies or applies(other)) and all(_as_text(other.get(c)) == _as_text(row.get(c)) for c in columns):
                return 409, {"code": "23505", "message": "duplicate key value violates unique constraint"}
    return None


# ── 篩選條件（PostgREST 寫法）───────────────────────────────────────────────

def _as_text(value):
    if value is True:
        return "true"
    if value is False:
        return "false"
    if value is None:
        return None
    if isinstance(value, (dict, list)):
        return json.dumps(value, ensure_ascii=False)
    return str(value)


def _field_value(row, field):
    if "->>" in field:
        base, key = field.split("->>", 1)
        container = row.get(base)
        return container.get(key) if isinstance(container, dict) else None
    return row.get(field)


def _split_top_level(text):
    parts, depth, current = [], 0, ""
    for ch in text:
        if ch == "(":
            depth += 1
        elif ch == ")":
            depth -= 1
        if ch == "," and depth == 0:
            parts.append(current)
            current = ""
        else:
            current += ch
    if current:
        parts.append(current)
    return parts


def _match_condition(row, field, expr):
    negate = False
    if expr.startswith("not."):
        negate, expr = True, expr[4:]
    op, _, operand = expr.partition(".")
    value = _field_value(row, field)
    text = _as_text(value)
    if op == "eq":
        result = text is not None and text == operand
    elif op == "neq":
        result = text is not None and text != operand
    elif op == "is":
        result = (value is None) if operand == "null" else (text == operand)
    elif op == "in":
        options = [item.strip().strip('"') for item in _split_top_level(operand.strip()[1:-1])]
        result = text is not None and text in options
    elif op in ("gt", "gte", "lt", "lte"):
        if text is None:
            result = False
        else:
            try:
                left, right = float(text), float(operand)
            except ValueError:
                left, right = text, operand
            result = {"gt": left > right, "gte": left >= right, "lt": left < right, "lte": left <= right}[op]
    elif op in ("like", "ilike"):
        # 跟正式資料庫一樣：* 與 % 是任意長度，底線是任意一個字
        pattern = re.escape(operand).replace(r"\*", ".*").replace("%", ".*").replace("_", ".")
        result = text is not None and re.fullmatch(pattern, text, re.S | (re.I if op == "ilike" else 0)) is not None
    else:
        raise ValueError("fake supabase: unsupported operator " + op)
    return (not result) if negate else result


def _match_logic(row, text, mode):
    inner = text.strip()
    if inner.startswith("(") and inner.endswith(")"):
        inner = inner[1:-1]
    results = []
    for part in _split_top_level(inner):
        part = part.strip()
        if part.startswith("or(") or part.startswith("and("):
            results.append(_match_logic(row, part[part.index("("):], part[:part.index("(")]))
            continue
        field, _, expr = part.partition(".")
        results.append(_match_condition(row, field, expr))
    return any(results) if mode == "or" else all(results)


def row_matches(row, query):
    for field, expr in query.items():
        if field in ("or", "and"):
            if not _match_logic(row, expr, field):
                return False
            continue
        if field in RESERVED_PARAMS:
            continue
        if not _match_condition(row, field, expr):
            return False
    return True


class FakeSupabase:
    """一個行程內的假雲端。用法：fake = FakeSupabase().start(); fake.url；結束 fake.stop()。"""

    def __init__(self):
        self.lock = threading.RLock()
        self.tables = {}
        self.defaults = load_schema_defaults()
        self.tokens = {}            # 憑證字串 → {"user": {...}, "session": 工作階段編號}
        self.revoked_sessions = set()
        self.requests = []          # (方法, 路徑, 查詢, 內容) 方便測試檢查
        self.auth_lookups = 0
        self.auth_outage = False    # True＝登入服務掛了（回 503），用來驗伺服器是不是「驗不了就不放行」
        self.httpd = None
        self.url = ""
        self._last_touch = ""

    def _touch(self):
        """每次都比上一次晚一點（Windows 的時鐘一格約 15 毫秒，連改兩次會撞成同一個時間）。"""
        stamp = max(now_iso(), self._last_touch)
        if stamp == self._last_touch:
            stamp = (datetime.fromisoformat(stamp) + timedelta(microseconds=1)).isoformat()
        self._last_touch = stamp
        return stamp

    # ── 登入服務 ──
    def issue_token(self, auth_user_id, email, provider="google", email_confirmed=True):
        """發一張存取憑證（真的雲端是簽章 JWT；這裡用 256 位元亂數字串代表，伺服器只把它原樣轉給登入服務驗）。"""
        token = "fake-access-" + uuid.uuid4().hex + uuid.uuid4().hex
        session_id = str(uuid.uuid4())
        with self.lock:
            self.tokens[token] = {
                "session": session_id,
                "user": {
                    "id": auth_user_id, "aud": "authenticated", "role": "authenticated", "email": email,
                    "email_confirmed_at": now_iso() if email_confirmed else None,
                    "app_metadata": {"provider": provider, "providers": [provider]},
                    "user_metadata": {}, "created_at": now_iso(),
                },
            }
        return token

    def sign_out(self, token):
        """等同 App 登出時登入服務做的事：把這張憑證所屬的工作階段刪掉。"""
        with self.lock:
            entry = self.tokens.get(token)
            if entry:
                self.revoked_sessions.add(entry["session"])

    def _auth_user(self, bearer):
        with self.lock:
            self.auth_lookups += 1
            if self.auth_outage:
                return 503, {"code": 503, "msg": "auth service unavailable"}
            entry = self.tokens.get(bearer)
            if not entry:
                return 401, {"code": 401, "error_code": "bad_jwt", "msg": "invalid JWT"}
            if entry["session"] in self.revoked_sessions:
                return 403, {"code": 403, "error_code": "session_not_found",
                             "msg": "Session from session_id claim in JWT does not exist"}
            return 200, entry["user"]

    # ── 資料表 ──
    def table(self, name):
        return self.tables.setdefault(name, [])

    def seed(self, table, row):
        with self.lock:
            stored = self._with_defaults(table, row)
            self.table(table).append(stored)
            return dict(stored)

    def _with_defaults(self, table, row):
        stored = dict(row)
        for column, factory in (self.defaults.get(table) or {}).items():
            if column not in stored:
                stored[column] = factory() if factory else None
        stored.setdefault("id", str(uuid.uuid4()))
        return stored

    def snapshot(self):
        with self.lock:
            return json.loads(json.dumps(self.tables, ensure_ascii=False, default=str))

    def _select(self, table, query):
        rows = [dict(row) for row in self.table(table) if row_matches(row, query)]
        for clause in reversed([c for c in (query.get("order") or "").split(",") if c]):
            field, _, direction = clause.partition(".")
            rows.sort(key=lambda r: (r.get(field) is None, _as_text(r.get(field)) or ""),
                      reverse=direction.startswith("desc"))
        offset = int(query.get("offset") or 0)
        limit = query.get("limit")
        rows = rows[offset:]
        if limit is not None:
            rows = rows[:int(limit)]
        return rows

    def _insert(self, table, payload, query, prefer):
        items = payload if isinstance(payload, list) else [payload]
        conflict = [c for c in (query.get("on_conflict") or "").split(",") if c]
        merge = "resolution=merge-duplicates" in (prefer or "")
        ignore = "resolution=ignore-duplicates" in (prefer or "")
        out = []
        for item in items:
            existing = None
            if conflict:
                for row in self.table(table):
                    if all(_as_text(row.get(c)) == _as_text(item.get(c)) for c in conflict):
                        existing = row
                        break
            if existing is not None:
                if merge:
                    existing.update(item)
                    if "updated_at" in existing:
                        existing["updated_at"] = now_iso()
                    out.append(dict(existing))
                    continue
                if ignore:
                    continue
                return 409, {"code": "23505", "message": "duplicate key value violates unique constraint"}
            stored = self._with_defaults(table, item)
            error = constraint_error(table, stored, self.table(table))
            if error:
                return error
            self.table(table).append(stored)
            out.append(dict(stored))
        return 201, out

    def _update(self, table, payload, query):
        out = []
        for row in self.table(table):
            if row_matches(row, query):
                changed = {**row, **(payload or {})}
                error = constraint_error(table, changed, [other for other in self.table(table) if other is not row])
                if error:
                    return error
                row.update(payload or {})
                if table in TOUCH_UPDATED_AT:
                    row["updated_at"] = self._touch()
                out.append(dict(row))
        return 200, out

    def _delete(self, table, query):
        keep, gone = [], []
        for row in self.table(table):
            (gone if row_matches(row, query) else keep).append(row)
        self.tables[table] = keep
        return 200, [dict(row) for row in gone]

    def _rpc(self, name, payload):
        payload = payload or {}
        if name in ("munea_ensure_free_allowance", "munea_grant_free_signup_trial"):
            return 200, {"ok": True, "mode": "free_once", "credits": 0, "balance": 0, "idempotentReplay": True}
        if name == "munea_credit_share_status":
            return 200, {"ok": True, "share": None, "free": None}
        if name == "enqueue_notification_event":
            row = {key[2:] if key.startswith("p_") else key: value for key, value in payload.items()}
            for existing in self.table("notification_events"):
                if (row.get("dedupe_key") and existing.get("dedupe_key") == row.get("dedupe_key")
                        and existing.get("recipient_person_id") == row.get("recipient_person_id")):
                    return 200, dict(existing)
            stored = self._with_defaults("notification_events", row)
            self.table("notification_events").append(stored)
            return 200, dict(stored)
        if name in ("claim_notification_deliveries", "complete_notification_delivery"):
            return 200, []
        return 404, {"code": "PGRST202", "message": "Could not find the function public." + name}

    def handle_rest(self, method, table, query, payload, prefer):
        with self.lock:
            self.requests.append((method, table, dict(query), payload))
            if table.startswith("rpc/"):
                return self._rpc(table[4:], payload)
            if method == "GET":
                return 200, self._select(table, query)
            if method == "POST":
                return self._insert(table, payload, query, prefer)
            if method == "PATCH":
                return self._update(table, payload, query)
            if method == "DELETE":
                return self._delete(table, query)
            return 405, {"message": "method not allowed"}

    # ── HTTP 外殼 ──
    def start(self):
        fake = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass

            def _reply(self, status, body):
                raw = json.dumps(body, ensure_ascii=False, default=str).encode("utf-8")
                self.send_response(status)
                self.send_header("Content-Type", "application/json; charset=utf-8")
                self.send_header("Content-Length", str(len(raw)))
                self.end_headers()
                self.wfile.write(raw)

            def _dispatch(self, method):
                parsed = urllib.parse.urlsplit(self.path)
                query = dict(urllib.parse.parse_qsl(parsed.query, keep_blank_values=True))
                length = int(self.headers.get("Content-Length") or 0)
                raw = self.rfile.read(length) if length else b""
                payload = json.loads(raw.decode("utf-8")) if raw else None
                if parsed.path == "/auth/v1/user":
                    bearer = (self.headers.get("Authorization") or "").replace("Bearer ", "", 1).strip()
                    status, body = fake._auth_user(bearer)
                    return self._reply(status, body)
                if parsed.path.startswith("/auth/v1/admin/users"):
                    with fake.lock:
                        fake.requests.append((method, parsed.path, query, payload))
                    return self._reply(200, {"users": []} if parsed.path.endswith("/users") else {})
                if parsed.path.startswith("/rest/v1/"):
                    try:
                        status, body = fake.handle_rest(method, parsed.path[len("/rest/v1/"):], query, payload,
                                                        self.headers.get("Prefer") or self.headers.get("prefer"))
                    except ValueError as error:
                        return self._reply(400, {"code": "PGRST100", "message": str(error)})
                    return self._reply(status, body)
                return self._reply(404, {"message": "not found"})

            def do_GET(self):
                self._dispatch("GET")

            def do_POST(self):
                self._dispatch("POST")

            def do_PATCH(self):
                self._dispatch("PATCH")

            def do_DELETE(self):
                self._dispatch("DELETE")

        class Server(ThreadingHTTPServer):
            # 預設只讓 5 個連線排隊；「同時送八次」的題目在電腦忙的時候會被拒絕連線，看起來像入帳失敗
            request_queue_size = 128

        self.httpd = Server(("127.0.0.1", 0), Handler)
        threading.Thread(target=self.httpd.serve_forever, daemon=True).start()
        self.url = "http://127.0.0.1:%d" % self.httpd.server_address[1]
        return self

    def stop(self):
        if self.httpd:
            self.httpd.shutdown()
            self.httpd.server_close()


# ── 只准連本機 ───────────────────────────────────────────────────────────────

BLOCKED_CONNECTIONS = []
_ORIGINAL_CONNECT = socket.socket.connect
_LOCAL_HOSTS = {"127.0.0.1", "::1", "localhost"}


def block_external_network():
    """測試期間任何往本機以外的連線一律拒絕並記下來（保證不碰真的雲端、不叫真的 AI）。"""
    def guarded(sock, address, *args, **kwargs):
        host = address[0] if isinstance(address, tuple) else address
        if isinstance(host, (bytes, bytearray)):
            host = host.decode("utf-8", "replace")
        if str(host) not in _LOCAL_HOSTS:
            BLOCKED_CONNECTIONS.append(str(host))
            raise ConnectionRefusedError("external network is blocked in the L3 self-verification tests")
        return _ORIGINAL_CONNECT(sock, address, *args, **kwargs)

    socket.socket.connect = guarded
    _original_getaddrinfo = socket.getaddrinfo

    def guarded_getaddrinfo(host, *args, **kwargs):
        if isinstance(host, bytes):
            host = host.decode("utf-8", "replace")
        if host is not None and str(host) not in _LOCAL_HOSTS:
            BLOCKED_CONNECTIONS.append(str(host))
            raise socket.gaierror("external name lookup is blocked in the L3 self-verification tests")
        return _original_getaddrinfo(host, *args, **kwargs)

    socket.getaddrinfo = guarded_getaddrinfo

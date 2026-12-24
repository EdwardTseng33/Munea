"""主動掃描用的密室（2026-12-22，資安檢測 4.2.2.1.2「注入類檢項」）。

三種用法，都只在雲端檢查機的封閉網路裡跑，不連正式機、測試機、也不連外網：
  openapi <輸出檔>   從接口清單＋主機程式，列出每個接口會讀哪些欄位，做成 ZAP 吃得下的說明檔
  serve             開一份跟送測版相同的管家腦，並把「每個接口被打了幾次、回什麼」記下來
  canary            開一個故意有洞的小站當對照組：掃描工具抓不到這兩個洞，就代表這次掃描不算數
  replay <報告> <輸出檔>  掃完、沒有別人在打的時候，把「SQL 注入」警示的真／假兩個條件各重放 10 次比對
"""
import ast
import collections
import json
import os
import re
import sys
import threading
import time

ROOT = os.path.abspath(os.environ.get("SCAN_ROOT") or os.getcwd())
FIELD_LIMIT = 60   # 一個接口最多測幾個欄位；超過的列在說明檔的 x-skipped-fields，不默默略過


def routes():
    with open(os.path.join(ROOT, "docs/API-CONTRACT-INVENTORY.json"), encoding="utf-8") as f:
        return [r for r in json.load(f)["routes"] if r["surface"] == "brain"]


# 每個欄位先送「格式對」的值，工具再逐一換成攻擊字串。全部送 "test" 的話，數字欄位第一步就被退回，後面都沒測到（第五～七輪就是這樣漏測）
ME = "00000000-0000-4000-8000-000000000001"
DAY = "2026-12-22"
ME2 = "00000000-0000-4000-8000-000000000002"     # 標成測試帳號的那一戶：刪帳號的接口只收這種
NUMBERS = {"limit": 20, "days": 7, "amount": 10, "credits": 10, "minutes": 10, "durationMs": 1000, "duration_ms": 1000, "schemaVersion": 1,
           "schema_version": 1, "periodDays": 7, "period_days": 7, "thresholdSeconds": 60, "expectedCount": 1, "expected_count": 1,
           "turnCount": 3, "turn_count": 3, "maxMembers": 5, "count": 1, "score": 3, "abuseConfidence": 0.5, "stuckDays": 3, "seats": 5,
           "balance": 10, "meaningfulTurnCount": 3, "effectiveInteractionCount": 3, "openedToday": 1, "year": 2026, "month": 11,
           "ttlDays": 7, "ttl_days": 7, "paidAmountTwd": 100, "paid_amount_twd": 100}
ITEM = {"id": ME, "personId": ME, "title": "test", "text": "test", "name": "test", "label": "test", "date": DAY, "scheduledDate": DAY,
        "time": "08:00", "scheduledTime": "08:00", "status": "active", "type": "test", "note": "test", "medicationName": "test",
        "doseKey": "test", "relationship": "test", "displayName": "test", "content": "test"}
OBJECTS = {"companionProfile", "companion_profile", "relationshipState", "relationship_state", "familyGroup", "family_group", "account",
           "metadata", "details", "properties", "settings", "context", "value", "patch", "purchase", "healthContext", "familyShare",
           "profile", "store", "profileStore", "billingStore", "event", "schedule"}
ITEMS = {"item", "member", "dose", "relay", "activity", "participant", "record", "reminder", "client", "staff"}
EXAMPLES = {**NUMBERS, **{k: {"name": "test", "note": "test"} for k in OBJECTS}, **{k: ITEM for k in ITEMS},
            "device": {"platform": "android", "token": "a" * 64, "deviceId": "test", "notificationsEnabled": "true", "personId": ME},
            "history": [{"role": "user", "text": "test"}], "messages": [{"role": "user", "text": "test"}], "interests": ["test"],
            "rows": [{"email": "room@example.test", "name": "test"}], "seatIds": [ME], "seat_ids": [ME],
            "csv": "test", "mime": "audio/webm", "audio": "dGVzdA==",
            "startDate": DAY, "endDate": DAY, "start_date": DAY, "end_date": DAY, "date": DAY, "paidAt": DAY, "paid_at": DAY, "sentAt": DAY,
            "sent_at": DAY, "invoiceIssuedAt": DAY, "invoice_issued_at": DAY, "now": DAY + "T00:00:00Z", "locale": "zh-TW", "plan": "plus",
            "period": "monthly", "email": "room@example.test", "dryRun": "", "dry_run": "", "redeemCode": "12345678", "granted": "true", "noContactDays": 3, "no_contact_days": 3,
            "uiLocale": "zh-TW", "ui_locale": "zh-TW", "conversationLocale": "zh-TW", "conversation_locale": "zh-TW",
            "preferredLanguages": ["zh-TW"], "preferred_languages": ["zh-TW"], "countryCode": "TW", "country_code": "TW", "timeZone": "Asia/Taipei",
            "time_zone": "Asia/Taipei", "timezone": "Asia/Taipei", "units": "metric", "currency": "TWD", "safetyRegion": "TW", "safety_region": "TW",
            "legalRegion": "TW", "legal_region": "TW", "dataRegion": "TW", "data_region": "TW",
            "localeContext": {"uiLocale": "zh-TW", "timeZone": "Asia/Taipei"}, "locale_context": {"uiLocale": "zh-TW", "timeZone": "Asia/Taipei"}}
PER_PATH = {"/feedback": {"type": "idea"}, "/safety-alert": {"category": "vitals"}, "/admin/inbox/mark": {"kind": "feedback"},
            "/family/state": {"key": "vitals"}, "/enterprise/redeem-code": {"code": "12345678"}, "/admin/enterprise/staff/invite": {"role": "case_manager", "email": "new@example.test"},
            "/org/alert/mark": {"result": "correct"}, "/family/membership": {"action": "remove", "targetPersonId": ME2, "target_person_id": ME2},
            "/admin/enterprise/invoice/mark-sent": {"invoiceId": ME2, "invoice_id": ME2},
            "/family-relays": {k: dict(ITEM, recipientPersonId=ME2) for k in ("relay", "item")},
            "/admin/accounts/delete": {"accountId": ME2, "account_id": ME2}}
WRITE_FIRST = ("save", "upsert", "create", "add", "update", "set", "mark", "record", "register", "log", "append", "confirm", "send", "issue")


def actions():
    """每個接口認得哪幾種 action：從處理函式裡 action == "…"／action in (…) 找出來。"""
    with open(os.path.join(ROOT, "engine/server.py"), encoding="utf-8") as f:
        tree = ast.parse(f.read())
    found = {}
    for fn in (n for n in tree.body if isinstance(n, ast.FunctionDef)):
        for c in (x for x in ast.walk(fn) if isinstance(x, ast.Compare) and isinstance(x.left, ast.Name) and x.left.id == "action"):
            for v in ast.walk(c.comparators[0]):
                if isinstance(v, ast.Constant) and isinstance(v.value, str) and v.value:
                    found.setdefault(fn.name, []).append(v.value)
    return found


def example(path, field, verbs):
    if field in PER_PATH.get(path, {}):
        return PER_PATH[path][field]
    if field == "action" and verbs:
        return next((v for w in WRITE_FIRST for v in verbs if v.startswith(w)), verbs[0])
    if field in EXAMPLES:
        return EXAMPLES[field]
    return ME if re.search(r"(^id|Id|_id)$", field) else "test"      # 編號一律填密室裡真的有的那一筆，才走得到「查到之後」的程式


def schema_of(value):
    if isinstance(value, dict):
        return {"type": "object", "properties": {k: schema_of(v) for k, v in value.items()}, "example": value}
    if isinstance(value, list):
        return {"type": "array", "items": schema_of(value[0]) if value else {"type": "string"}, "example": value}
    kind = "boolean" if isinstance(value, bool) else "integer" if isinstance(value, int) else "number" if isinstance(value, float) else "string"
    return {"type": kind, "example": value}


def handler_fields():
    """每個接口 → 它的處理函式（往下追兩層，寫在別的檔案裡的也追，例如機構端的 org_api.py）用 .get("欄位") 讀了哪些欄位。"""
    funcs = {}
    for name in sorted(os.listdir(os.path.join(ROOT, "engine"))):
        if name.endswith(".py") and not name.startswith(("test_", "l3_")):
            with open(os.path.join(ROOT, "engine", name), encoding="utf-8") as f:
                parsed = ast.parse(f.read())
            if name == "server.py":
                tree = parsed
            funcs.update({(name[:-3], n.name): n for n in parsed.body if isinstance(n, ast.FunctionDef)})

    def names(nodes, mod):
        out = set()
        for x in (x for n in nodes for x in ast.walk(n)):
            if isinstance(x, ast.Name) and (mod, x.id) in funcs:
                out.add((mod, x.id))
            elif isinstance(x, ast.Attribute) and isinstance(x.value, ast.Name) and (x.value.id, x.attr) in funcs:
                out.add((x.value.id, x.attr))
        return out

    def fields(nodes, depth, seen, mod="server"):
        out = []
        for n in nodes:
            for x in ast.walk(n):
                if (isinstance(x, ast.Call) and isinstance(x.func, ast.Attribute) and x.func.attr == "get"
                        and isinstance(x.func.value, ast.Name) and x.func.value.id in ("data", "body", "payload")
                        and x.args and isinstance(x.args[0], ast.Constant) and isinstance(x.args[0].value, str)):
                    if x.args[0].value not in out:
                        out.append(x.args[0].value)
        if depth:
            for name in sorted(names(nodes, mod) - seen):
                seen.add(name)
                for f in fields([funcs[name]], depth - 1, seen, name[0]):
                    if f not in out:
                        out.append(f)
        return out

    found = {}
    for node in ast.walk(tree):
        if isinstance(node, ast.If) and isinstance(node.test, ast.Compare) and len(node.test.comparators) == 1:
            c = node.test.comparators[0]
            left = node.test.left
            is_path = (isinstance(left, ast.Attribute) and left.attr == "path") or (
                isinstance(left, ast.Name) and left.id in ("path", "request_path"))
            if is_path and isinstance(node.test.ops[0], ast.Eq) and isinstance(c, ast.Constant):
                found.setdefault(c.value, fields(node.body, 2, set()))
        if isinstance(node, ast.Dict):   # ADMIN_POST_ROUTES 這種「接口: 處理函式」的表
            for k, v in zip(node.keys, node.values):
                if isinstance(k, ast.Constant) and isinstance(k.value, str) and k.value.startswith("/"):
                    got = fields([v], 2, set())
                    if got:
                        found.setdefault(k.value, got)
    return found


def path_verbs():
    with open(os.path.join(ROOT, "engine/server.py"), encoding="utf-8") as f:
        tree = ast.parse(f.read())
    by_fn, out = actions(), {}

    def take(path, node):
        for x in ast.walk(node):
            if isinstance(x, ast.Name) and x.id in by_fn:
                out.setdefault(path, []).extend(v for v in by_fn[x.id] if v not in out.get(path, []))

    for n in ast.walk(tree):
        if isinstance(n, ast.If) and isinstance(n.test, ast.Compare) and isinstance(n.test.comparators[0], ast.Constant) \
                and str(n.test.comparators[0].value).startswith("/"):
            for b in n.body:
                take(n.test.comparators[0].value, b)
        if isinstance(n, ast.Dict):
            for k, v in zip(n.keys, n.values):
                if isinstance(k, ast.Constant) and str(k.value).startswith("/"):
                    take(k.value, v)
    return out


def openapi(out_path):
    """SCAN_PART=0/2 這種寫法＝把接口分成兩份的第 1 份：兩份各開一台主機平行掃，才掃得完。"""
    known = handler_fields()
    verbs = path_verbs()
    paths = {}
    part, parts = (int(n) for n in os.environ.get("SCAN_PART", "0/1").split("/"))
    ordered = sorted({r["path"] for r in routes()})
    mine = {p for i, p in enumerate(ordered) if i % parts == part}
    for r in routes():
        if r["path"] not in mine:
            continue
        fs = known.get(r["path"], [])
        op = {"operationId": (r["method"] + r["path"]).replace("/", "_"), "x-skipped-fields": fs[FIELD_LIMIT:],
              "responses": {"200": {"description": "ok"}}}
        if r["method"] == "POST":
            use = fs[:FIELD_LIMIT] or ["text"]
            op["requestBody"] = {"required": True, "content": {"application/json": {"schema": {
                "type": "object", "properties": {f: schema_of(example(r["path"], f, verbs.get(r["path"], []))) for f in use}}}}}
        elif r["path"] == "/enterprise/portal/report":
            op["parameters"] = [{"name": n, "in": "query", "schema": {"type": "string"}, "example": ME if n in ("report", "id") else "test"}
                                for n in ("t", "token", "report", "id")]
        paths.setdefault(r["path"], {})[r["method"].lower()] = op
    doc = {"openapi": "3.0.0", "info": {"title": "munea-brain", "version": "scan"},
           "servers": [{"url": os.environ.get("SCAN_BASE_URL", "http://brain:8200")}], "paths": paths}
    with open(out_path, "w", encoding="utf-8") as f:
        json.dump(doc, f, ensure_ascii=False, indent=1)
    skipped = sum(len(o.get("x-skipped-fields", [])) for p in paths.values() for o in p.values())
    print(f"接口 {len(paths)} 個；找到欄位的 {sum(1 for p in paths if known.get(p))} 個；超過上限沒測的欄位 {skipped} 個")


def room_database():
    """密室裡的資料庫：沿用 engine/l3_fake_supabase.py（照正式資料庫的查詢寫法回答），每張表先放一列「這個人」的資料。
    管家腦照原本的程式組查詢網址，攻擊字串就會真的進到查詢條件裡；條件寫壞了這裡回 400，跟正式的一樣。
    寫入照樣算、但不留下來：每次問到的資料都一樣，工具才不會把「資料剛好變了」誤認成攻擊成功。"""
    import importlib.util
    import io
    import urllib.error
    import urllib.parse
    import urllib.request
    src = os.environ.get("SCAN_SRC", ROOT)
    spec = importlib.util.spec_from_file_location("l3_fake_supabase", os.path.join(src, "engine/l3_fake_supabase.py"))
    db = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(db)

    class Room(db.FakeSupabase):
        def _insert(self, table, payload, query, prefer):
            return 201, [self._with_defaults(table, i) for i in (payload if isinstance(payload, list) else [payload])]

        def _update(self, table, payload, query):
            return 200, [{**row, **(payload or {})} for row in self.table(table) if db.row_matches(row, query)]

        def _delete(self, table, query):
            return 200, [dict(row) for row in self.table(table) if db.row_matches(row, query)]

    room = Room()
    assert len(room.defaults) > 30, "讀不到資料表結構（supabase/sql 沒掛進來）"
    fixed = {"persons": {"display_name": "test", "is_primary_care_recipient": True}, "account_members": {"role": "owner", "status": "active"},
             "enterprise_clients": {"name": "test", "status": "active", "contract_start": "2026-01-01", "contract_end": "2027-12-31", "seat_quota": 50},
             "enterprise_seats": {"status": "active", "redeem_code": "12345678"}, "org_staff": {"role": "org_admin", "status": "active", "email": "room@example.test"},
             "subscription_ledger": {"active_plan": "plus", "status": "active", "verified_at": DAY}, "enterprise_invoices": {"status": "issued"}, "credit_wallets": {"balance": 1000}, "accounts": {"name": "test"},
             "audit_events": {"event_type": "org_alert_raised", "details": {"clientId": ME, "alertId": ME, "seatId": ME, "type": "mood_drop"}},
             "enterprise_reports": {"report_html": "<p>test</p>"}, "family_memberships": {"role": "primary_user"}}
    for who, only in ((ME, room.defaults), (ME2, ("accounts", "persons", "account_members", "family_groups", "family_memberships", "enterprise_invoices"))):
        for name in only:
            columns = room.defaults[name]
            row = {**{c: who for c in columns if c.endswith("_id")}, **fixed.get(name, {}), "id": who}
            if name == "accounts" and who == ME2:
                row["is_test_account"] = True
            if name == "enterprise_invoices" and who == ME2:
                row.update(status="draft", enterprise_client_id=ME)
            if name == "family_memberships":
                row["family_group_id"] = ME              # 第二個人在第一個人的家裡，移除家人才移得到
            room.seed(name, row)
    base = "http://room-db.invalid"

    class Answer(io.BytesIO):
        status = 200

    def urlopen(req, *a, **k):
        url = req.full_url if hasattr(req, "full_url") else str(req)
        if not url.startswith(base + "/rest/v1/"):
            raise urllib.error.URLError("密室不連外")
        part = urllib.parse.urlsplit(url)
        try:
            code, body = room.handle_rest(req.get_method(), part.path[len("/rest/v1/"):], dict(urllib.parse.parse_qsl(part.query, keep_blank_values=True)),
                                          json.loads(req.data) if req.data else None, req.get_header("Prefer"))
        except ValueError as e:
            code, body = 400, {"code": "PGRST100", "message": str(e)}
        room.requests.clear()
        raw = json.dumps(body, ensure_ascii=False, default=str).encode()
        if code >= 400:
            raise urllib.error.HTTPError(url, code, "room", {}, io.BytesIO(raw))
        return Answer(raw)

    real_rpc = room._rpc
    # 待送的推播：安卓、iPhone 各一筆，讓「送出通知」整段走完（密室連不到 Google 和蘋果，會記成稍後重送，不會真的送出去）。
    # 緊急聯絡人這一類不看個人的通知開關，才不會在半路被擋下。蘋果那把鑰匙是現場產生的，用完就丟。
    from cryptography.hazmat.primitives import serialization
    from cryptography.hazmat.primitives.asymmetric import ec
    os.environ.update(MUNEA_FCM_PROJECT_ID="room-only", MUNEA_APNS_KEY_ID="ROOMONLY01", MUNEA_APNS_TEAM_ID="ROOMONLY02",
                      MUNEA_APNS_PRIVATE_KEY=ec.generate_private_key(ec.SECP256R1()).private_bytes(
                          serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()).decode())
    waiting = {"delivery_id": ME, "event_id": ME, "device_id": ME, "channel": "fcm", "platform": "android", "token": "a" * 64, "event_type": "health_alert", "bundle_id": "net.munea.app",
               "recipient_person_id": ME, "title": "test", "body": "test", "public_title": "test", "public_body": "test", "sensitivity": "sensitive",
               "resource_id": ME, "deep_link": "munea://notifications", "attempt_count": 1, "expires_at": "2099-01-01T00:00:00Z"}
    rpc = {"munea_run_free_account_retention": {"ok": True}, "claim_notification_deliveries": [waiting, {**waiting, "delivery_id": ME2, "device_id": ME2, "channel": "apns", "platform": "ios"}]}
    room._rpc = lambda name, payload: (200, rpc[name]) if name in rpc else real_rpc(name, payload)
    urllib.request.urlopen = urlopen
    os.environ.update(MUNEA_DATABASE_PROVIDER="supabase", SUPABASE_URL=base, SUPABASE_SERVICE_ROLE_KEY="room", SUPABASE_PUBLISHABLE_KEY="room",
                      MUNEA_SUPABASE_ACCOUNT_ID=ME, MUNEA_SUPABASE_PERSON_ID=ME, MUNEA_SUPABASE_FAMILY_GROUP_ID=ME,
                      MUNEA_REQUIRE_AUTH="1", MUNEA_SKIP_ENV_LOCAL="1")


def serve():
    # 只在密室裡：把「打太快就擋」關掉，不然攻擊大多停在門口（第三輪 /open 1517 次有 1280 次被擋）；
    # 連不到外網的 AI 換成固定回覆，程式才會真的走到後半段，回應也不會每次換句話。
    os.environ["MUNEA_AI_RATE_LIMIT_ENABLED"] = "0"
    room_database()
    sys.path.insert(0, os.path.join(ROOT, "engine"))
    import types
    import server
    for name in ("invite_rate_limited", "seat_code_rate_limited", "login_rate_limited"):
        assert callable(getattr(server, name))
        setattr(server, name, lambda *a, **k: False)
    fixed = types.SimpleNamespace(text="密室固定回覆", candidates=[], usage_metadata=None)
    server.eng.client = types.SimpleNamespace(models=types.SimpleNamespace(generate_content=lambda **k: fixed))
    server.tts_b64 = lambda *a, **k: ""      # 念成語音也要連外網，密室裡不念
    server.eng.time = types.SimpleNamespace(**{**vars(time), "sleep": lambda s: None})   # 連不上時的重試不用真的等
    import socket
    real = socket.getaddrinfo

    def only_here(host, *a, **k):            # 對外查名字一律立刻失敗，不讓每個請求都等到逾時
        if host in (None, "", "127.0.0.1", "0.0.0.0", "localhost"):
            return real(host, *a, **k)
        raise socket.gaierror("密室不連外")

    socket.getaddrinfo = only_here
    # 會員登入與「語音主機打管家腦」的密語：一律當成已驗過，不然這些接口的攻擊全停在門口（第五～七輪就是這樣漏掉的）
    os.environ["MUNEA_VOICE_BRAIN_SECRET"] = "room-only-voice"
    server.verify_auth_context = lambda headers=None: {"ok": True, "provider": "room", "authUserId": ME, "email": "room@example.test",
                                                       "user": {"email_confirmed_at": "2026-01-01T00:00:00Z"}}
    # 後台登入與機構窗口連結：驗證的程式照跑（攻擊字串真的會進去），驗不過時密室裡仍放行，後面的程式才測得到
    os.environ.update(MUNEA_ADMIN_EMAIL="room@example.test", MUNEA_ADMIN_PASSWORD="test", MUNEA_ORG_PORTAL_SECRET="room-only-portal-secret-0123456789")
    check = server.org_portal.verify_portal_token

    def portal(token, now=None):
        try:
            return check(token, now)
        except server.org_portal.PortalTokenError:
            return {"clientId": ME, "expiresAt": 4102444800, "issuedAt": None}

    server.org_portal.verify_portal_token = portal
    count = counter()

    class Counted(server.H):
        refused = b""

        def parse_request(self):
            ok = super().parse_request()
            if ok and not self.headers.get("Authorization"):
                self.headers["Authorization"] = "Bearer room-only-voice"
            size = int(self.headers.get("Content-Length") or 0) if ok else 0
            if size and self.command == "POST":      # 主機一條連線只收一個請求，先讀出來再放回去不影響它
                import io
                raw = self.rfile.read(size)
                self.rfile = io.BytesIO(raw)
                count.fields(self.path.split("?", 1)[0], raw)
            return ok

        def _send(self, code, ctype, body, extra_headers=None):
            # 「進了門、但馬上說查無資料／格式不對」跟真的做完一件事不一樣，代碼後面加 x 分開記；程式自己出錯（internal_error）算進到裡面
            self.refused = "x" if body[:12] == b'{"ok": false' and b'"internal_error"' not in body[:200] else ""
            return super()._send(code, ctype, body, extra_headers)

        def _json_error(self, status, *a, **k):
            if os.environ.get("SCAN_DEBUG"):
                # 只印代碼與路徑（不含問號後面）：錯誤說明可能夾著送進來的欄位值，不寫進紀錄
                print("退回", int(status), self.command, self.path.split("?", 1)[0], flush=True)
            return super()._json_error(status, *a, **k)

        def log_request(self, code="-", size="-"):
            path = getattr(self, "path", "（看不懂的請求）").split("?", 1)[0]
            if os.environ.get("SCAN_WEB"):          # 專打網頁檔的那台：檔名每次都不同，歸成兩條來數
                path = "/src/{file}" if path.startswith("/src/") else "/{file}"
                count.file(getattr(self, "path", "/").split("?", 1)[0], getattr(code, "value", code))
            count(f"{self.command} {path}", f"{getattr(code, 'value', code)}{self.refused or ''}")

    server.ThreadingHTTPServer((os.environ.get("SCAN_BIND", "0.0.0.0"), 8200), Counted).serve_forever()


def counter():
    """每個接口被打了幾次、各回什麼代碼，每 5 秒存一次：判讀時用來確認「真的有打到」。"""
    out_dir = os.environ.get("SCAN_OUT", "/scan-out")
    hits, lock = collections.defaultdict(collections.Counter), threading.Lock()
    values = collections.defaultdict(lambda: collections.defaultdict(set))
    names, given = set(), collections.Counter()

    def dump():
        while True:
            time.sleep(5)
            with lock:
                snap = {"coverage": {k: dict(v) for k, v in hits.items()},
                        "fields": {k: {f: len(x) for f, x in v.items()} for k, v in values.items()},
                        "files": {"tried": len(names), "given": dict(given)}}
            for name, content in snap.items():
                tmp = f"{out_dir}/{name}.tmp"
                with open(tmp, "w", encoding="utf-8") as f:
                    json.dump(content, f, ensure_ascii=False, indent=1, sort_keys=True)
                os.replace(tmp, f"{out_dir}/{name}.json")

    def count(name, code):
        with lock:
            hits[name][str(code)] += 1

    def fields(path, raw):
        """每個欄位收到過幾種不同的值（最多記 50 種）：判讀時用來確認每個欄位都真的被塞過攻擊字串。"""
        def walk(name, v):
            if isinstance(v, dict) and v:
                for k, x in v.items():
                    walk(f"{name}.{k}" if name else k, x)
            elif isinstance(v, list) and v:
                walk(name + "[]", v[0])
            elif len(values[path][name]) < 50:
                values[path][name].add(hash(repr(v)))
        try:
            doc = json.loads(raw)
        except ValueError:
            return
        with lock:
            walk("", doc)

    def file(path, code):
        """要網頁檔的請求：問過幾種不同的檔名、真的給了哪些檔。給出去的檔逐一對照能不能公開。"""
        with lock:
            names.add(hash(path))
            if int(code) < 300:
                given[path[:200]] += 1

    count.fields, count.file = fields, file
    threading.Thread(target=dump, daemon=True).start()
    return count


def gateway():
    """通話總機：真的程式、真的路由。登入與鑰匙換成一律放行（不然全停在門口），
    資料庫那一層換成固定回覆，但網址照真的組、組壞了就跟正式機一樣出錯。"""
    import types
    import urllib.request
    sys.path[:0] = [ROOT, os.path.join(ROOT, "deploy/gateway")]
    os.environ.update(SUPABASE_URL="http://room.invalid", SUPABASE_SERVICE_ROLE_KEY="room", MUNEA_CALL_TOKEN_SECRET="room-only-secret")
    import gateway_server as gs
    uid = "00000000-0000-4000-8000-000000000001"
    row = {"id": uid, "account_id": uid, "person_id": uid, "locale": "zh-TW", "preferred_languages": ["zh-TW"], "timezone": "Asia/Taipei",
           "region_code": "TW", "attributes": {}, "worker_id": "phone", "url": "phone://on-device-face", "status": "ready"}
    call = {"ok": True, "status": "connect", "state": "connecting", "call_id": uid, "lease_version": 1, "slot_id": 1,
            "worker": {"worker_id": "phone", "url": "phone://on-device-face"}, "voice": {"shard_id": "voice-1"}}

    def answer(self, method, url, *, body=None, headers=None, timeout=15):
        urllib.request.Request(url, data=json.dumps(body).encode() if body is not None else None, method=method)
        if url.endswith("munea_call_reap_expired"):
            return 0
        return dict(call) if "/rpc/" in url else [dict(row)]

    gs.SupabaseCallStore._json = answer
    gs._authenticate_user = lambda store, authorization: types.SimpleNamespace(user_id=uid)
    gs._admin_bearer = lambda *a: None
    gs._client_ok = gs._admin_ok = lambda key: True
    return gs.app


def gateway_openapi(out_path):
    doc = gateway().openapi()
    doc["servers"] = [{"url": os.environ["SCAN_BASE_URL"]}]
    for ops in doc["paths"].values():
        for op in ops.values():       # 標頭由掃描工具另外帶
            op["parameters"] = [dict(p, example=True if p.get("schema", {}).get("type") == "boolean"
                                     else ME if p.get("schema", {}).get("format") == "uuid" else "test")   # 只收編號格式的，送 test 會在門口被退
                                for p in op.get("parameters", []) if p["in"] != "header"]
    for model in doc.get("components", {}).get("schemas", {}).values():
        for name, field in model.get("properties", {}).items():       # 有固定選項的欄位先送第一個選項，不然一律在門口被退
            options = field.get("enum") or (["ready"] if name in ("state", "status") else None)
            if options:
                field["example"] = options[0]
    with open(out_path, "w", encoding="utf-8") as f:
        json.dump(doc, f, ensure_ascii=False, indent=1)
    print(f"接口 {sum(len(o) for o in doc['paths'].values())} 個")


def serve_gateway():
    import uvicorn
    app, count = gateway(), counter()

    @app.middleware("http")
    async def counted(request, call_next):
        name = next((r.path for r in app.routes if request.method in (getattr(r, "methods", None) or ())
                     and r.path_regex.match(request.url.path)), request.url.path)
        code = 500
        count.fields(name, await request.body())
        try:
            response = await call_next(request)
            code = response.status_code
            return response
        finally:
            count(f"{request.method} {name}", code)

    uvicorn.run(app, host=os.environ.get("SCAN_BIND", "0.0.0.0"), port=8200, access_log=False, log_level="error")


VOICE_PAGES = {"/version": None, "/healthz": None, "/chat-test": None, "/app": None, "/selftest/live": "mode", "/src/version.js": "v", "/{file}": "v"}


def voice_openapi(out_path):
    """語音主機的一般網址只有這幾個（其餘都是靜態檔）；通話走 WebSocket，這個工具打不了，要在報告寫明。"""
    paths = {}
    for path, query in VOICE_PAGES.items():
        params = [{"name": query, "in": "query", "schema": {"type": "string"}, "example": "test"}] if query else []
        if "{file}" in path:
            params.append({"name": "file", "in": "path", "required": True, "schema": {"type": "string"}, "example": "icon.svg"})
        paths[path] = {"get": {"parameters": params, "responses": {"200": {"description": "ok"}}}}
    with open(out_path, "w", encoding="utf-8") as f:
        json.dump({"openapi": "3.0.0", "info": {"title": "munea-voice", "version": "scan"},
                   "servers": [{"url": os.environ["SCAN_BASE_URL"]}], "paths": paths}, f, ensure_ascii=False, indent=1)
    print(f"接口 {len(paths)} 個")


WEB_PAGES = {"/{file}": "index.html", "/src/{file}": "version.js"}


def web_openapi(out_path):
    """管家腦也負責把 App 與後台的網頁檔給出去（正式機只有它給）。這兩條不在它的接口清單裡，另外開一台專打「檔名」。"""
    paths = {path: {"get": {"parameters": [{"name": "file", "in": "path", "required": True, "schema": {"type": "string"}, "example": name},
                                           {"name": "v", "in": "query", "schema": {"type": "string"}, "example": "test"}],
                            "responses": {"200": {"description": "ok"}}}} for path, name in WEB_PAGES.items()}
    with open(out_path, "w", encoding="utf-8") as f:
        json.dump({"openapi": "3.0.0", "info": {"title": "munea-web", "version": "scan"},
                   "servers": [{"url": os.environ["SCAN_BASE_URL"]}], "paths": paths}, f, ensure_ascii=False, indent=1)
    print(f"接口 {len(paths)} 個")


def serve_voice():
    import asyncio
    sys.path.insert(0, os.path.join(ROOT, "engine"))
    # MUNEA_SKIP_ENV_LOCAL：在自己電腦試跑時不要吃到本機的真鑰匙。K_SERVICE：正式主機一定有這個記號，
    # 沒帶的話語音主機會當成自己電腦、把整包網頁都給出去，掃到的就不是正式機的樣子
    os.environ.update(PORT="8200", LIVE_VOICE_HOST=os.environ.get("SCAN_BIND", "0.0.0.0"), MUNEA_SKIP_ENV_LOCAL="1", K_SERVICE="munea-voice")
    import live_voice_server as lv
    count, real = counter(), lv.process_request_with_selftest

    async def counted(connection, request):
        path, code = "/" + request.path.split("?")[0].lstrip("/"), 500      # 主機自己也是先去掉開頭多的斜線
        try:
            response = await real(connection, request)
            code = getattr(response, "status_code", 101)
            return response
        finally:
            count("GET " + (path if path in VOICE_PAGES else "（開門與健康檢查）" if path in ("/", "/index.html", "/version/", "/healthz/") else "/{file}"), code)
            if path not in ("/", "/index.html", "/version/", "/healthz/"):
                count.file(path, code)

    lv.process_request_with_selftest = counted
    asyncio.run(lv.main())


def replay(report, out_path, openapi_path):
    """掃描時很多請求同時在改資料，前後兩次回應不同會被誤認成「條件成立／不成立」。
    這裡在安靜的主機上交錯重放：真、假、原值三種回應每次都一樣，才算誤報。
    有些接口會在回應裡寫「現在幾點」，每秒都不同、跟送什麼無關：先把時間遮掉再比，並把遮掉的樣子留在結果裡。
    把送進去的字原樣寫回來的接口（例如「誰改的」）也一樣：遮掉自己送的那段字與每次遞增的請求編號再比。
    只處理「真假條件」與最弱的「路徑穿越」，「算式」型（送 22-2 跟送 20 一樣）不重放。
    **這裡的結果只當參考，不准拿來消掉警示**：錯誤不外露、回應又固定時，真的洞看起來也會每次都一樣。
    2026-12-23～24 沙利曼三次找到會放掉真洞的情況，所以改成每一筆都由人讀過程式才結案（active_scan_summary.py 的 REVIEWED）。"""
    import re
    import urllib.error
    import urllib.request

    with open(openapi_path, encoding="utf-8") as f:
        doc = json.load(f)

    def whole_body(uri):
        """掃描時送的是「整包欄位、只換其中一個」；只送一個欄位會被當成缺欄位擋掉，看起來就像沒差別。
        回：整包內容（含選填的欄位）、網址裡的參數。"""
        path = re.sub(r"^https?://[^/]+", "", uri).split("?")[0]
        for template, ops in doc["paths"].items():
            if re.fullmatch(re.sub(r"\{[^}]+\}", "[^/]+", template), path) and "requestBody" in ops.get("post", {}):
                schema = ops["post"]["requestBody"]["content"]["application/json"]["schema"]
                if "$ref" in schema:
                    schema = doc["components"]["schemas"][schema["$ref"].rsplit("/", 1)[1]]
                fill = {"integer": 1, "number": 1, "boolean": True}
                kind = lambda v: v.get("type") or next((x["type"] for x in v.get("anyOf", []) if x.get("type") not in (None, "null")), "")
                return {k: v.get("example", fill.get(kind(v), "test")) for k, v in schema["properties"].items()}, re.findall(r"\{([^}]+)\}", template)
        return {}, []

    def place(uri, param, value):
        """把攻擊放回掃描時的位置。工具報的欄位名只有最裡面一層（item.id 報成 id、陣列報成 tags[0]），
        同名的有幾處就回幾包，一包只換一處：一起換的話，外層先被退掉、裡層的洞就沒打到。
        放不回去（例如在網址裡）就是空的：主機沒收到攻擊，比了也不算數。"""
        body, in_path = whole_body(uri)
        m = re.fullmatch(r"(.+)\[(\d+)\]", param)
        name, at, hits, only = (m[1], int(m[2]), [], 0) if m else (param, None, [], 0)

        def hit():
            hits.append(1)
            return len(hits) - 1 == only

        def walk(v):
            if isinstance(v, list):
                return [walk(x) for x in v]
            if not isinstance(v, dict):
                return v
            out = {}
            for k, x in v.items():
                if k == name and at is None and hit():
                    out[k] = value
                elif k == name and at is not None and isinstance(x, list) and at < len(x) and hit():
                    out[k] = x[:at] + [value] + x[at + 1:]
                else:
                    out[k] = walk(x)
            return out

        bodies = []
        while name not in in_path:
            hits.clear()
            changed = walk(body)
            if only >= len(hits):
                break
            bodies.append(changed)
            only += 1
        return bodies

    def send(uri, body):
        req = urllib.request.Request(uri, data=json.dumps(body).encode(), method="POST", headers={
            "Content-Type": "application/json", "X-Munea-Admin-Token": os.environ.get("ROOM_ADMIN", "")})
        try:
            with urllib.request.urlopen(req, timeout=20) as r:
                return r.status, r.read()
        except urllib.error.HTTPError as e:
            return e.code, e.read()
        except OSError as e:            # 逾時或斷線也是一種結果，記下來，不讓整輪中斷
            return 0, type(e).__name__.encode()

    results = []
    with open(report, encoding="utf-8") as f:
        found = [a for s in json.load(f)["site"] for a in s["alerts"] if a["pluginid"] in ("6", "40018")]
    for rule, i in ((a["pluginid"], i) for a in found for i in a["instances"]):
        # 只有「條件成立／不成立」那一型的說明，中括號裡才是要比的兩句話。「資料庫報錯」型的說明也有兩組中括號
        # （資料庫名稱、錯誤樣式），拿去重放一定一模一樣，真的洞會被判成誤報——所以其他型一律不重放、留下來人工看。
        info, word = i.get("otherinfo", ""), i.get("attack", "")
        pair = re.findall(r"\[(.*?)\]", info)[:2] if rule == "40018" and "boolean conditions" in info else []
        if rule == "6" and re.fullmatch(r"[\w-]+", word):
            # 「路徑穿越」裡最弱的一種：只是把網址最後一段塞進欄位、結果沒被退，就懷疑它是檔名。
            # 換成同樣長相、但不是任何檔名的字（倒過來寫），回應還是一樣，就代表這個欄位只看格式、沒有去開檔案。
            # 攻擊字串裡有斜線、點點這類真的在走路徑的，不走這條、一律留下來人工看。
            pair = [word, word[::-1]]
        row = {"rule": rule, "uri": i["uri"], "param": i.get("param", ""), "attack": i.get("attack", ""), "same": False}
        if i["method"] == "POST" and row["param"] and len(pair) == 2 and place(i["uri"], row["param"], word):
            def mask(v, code, body):
                # 自己送的那段字要最先遮：它裡面常常就包著一個編號，先遮編號的話這段字就認不出來了
                for sent in (v, v.strip()):
                    body = body.replace(json.dumps(sent, ensure_ascii=False)[1:-1].encode(), b"<sent>")
                body = re.sub(rb"\d{4}-\d\d-\d\dT[\d:.]+(?:Z|[+-]\d\d:?\d\d)?", b"<time>", body)
                body = re.sub(rb'"requestId": "req_\d+"', b'"requestId": "<n>"', body)
                # 簽章連結裡包著「幾點到期」，每秒都不同：到期時間（10 位數的秒數）與簽章憑證一起遮掉
                body = re.sub(rb"eyJ[\w-]+\.[\w-]{20,}", b"<signed>", body)
                body = re.sub(rb'(At": )1[789]\d{8}\b', rb"\1<epoch>", body)
                # 每次現生的隨機編號（例如新建帳號的 id），送什麼都不會一樣；只遮編號，筆數與其他內容照比。
                # 密室自己放的那兩個人不遮：回成別人的編號就是洞
                body = re.sub(rb"[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}",
                              lambda m: m[0] if m[0].decode() in (ME, ME2) else b"<uuid>", body)
                return code, body

            def ask(v, at):             # 連線斷掉（沒收到回應）不是主機的答案：同一句最多再問兩次，一直斷才照實記
                for _ in range(3):
                    got = send(i["uri"], place(i["uri"], row["param"], v)[at])
                    if got[0]:
                        break
                return got

            spots = range(len(place(i["uri"], row["param"], word)))
            rounds = [[(v, ask(v, at)) for _ in range(10) for v in (pair[0], pair[1], "zqplainz" if rule == "40018" else pair[1])] for at in spots]
            # 同名好幾處時，各處的回應本來就可能不同：每一處自己比自己，有差別的那一處拿出來記
            tried = max(rounds, key=lambda r: len({mask(v, c, b) for v, (c, b) in r}))
            seen = [r for _, r in tried]
            masked = {mask(v, c, b) for v, (c, b) in tried}
            # 什麼都不改、原樣送一次：這樣都進不去、或主機已經壞掉的話，後面「每次都一樣」不代表什麼；
            # 原樣進得去、攻擊卻全部被退或斷線，也是「有差別」。所以兩邊的代碼要一樣，而且要是成功的
            plain = send(i["uri"], whole_body(i["uri"])[0])[0]
            codes = {c for r in rounds for _, (c, _) in r}
            row.update(sent=sum(map(len, rounds)), untouched=plain, statuses=sorted(codes), same=len(masked) == 1 and 0 < plain < 400 and codes == {plain},
                       time_masked=len(set(seen)) != 1, responses=sorted(b.decode("utf-8", "replace")[:600] for _, b in masked)[:3])
            if len(masked) > 1:         # 不一樣就把差在哪一段、各是送什麼時出現的記下來，才判斷得了
                import difflib
                kinds = sorted({b for _, b in masked})
                row["seen_with"] = [sorted({v for v, (c, b) in tried if mask(v, c, b)[1] == k}) for k in kinds]
                row["differs"] = [
                    [kinds[0][max(0, a1 - 60):a2 + 30].decode("utf-8", "replace")[:300], k[max(0, b1 - 60):b2 + 30].decode("utf-8", "replace")[:300]]
                    for k in kinds[1:4] for t, a1, a2, b1, b2 in difflib.SequenceMatcher(None, kinds[0], k, autojunk=False).get_opcodes() if t != "equal"][:12]
        results.append(row)
    with open(out_path, "w", encoding="utf-8") as f:
        json.dump(results, f, ensure_ascii=False, indent=1)
    print("重放", results)


def replay_selftest():
    """重放這段會決定哪些警示算誤報，所以每一輪先拿真的洞考它：真的洞一個都不准被判成誤報，沒有洞的要消得掉。
    （2026-12-23、12-24 沙利曼各抓到過會放掉真洞的寫法，那幾種都在這裡。）"""
    import tempfile
    import time
    threading.Thread(target=canary, args=("127.0.0.1", 8299), daemon=True).start()
    time.sleep(1)
    yes, no, either = "test' AND '1'='1' -- ", "test' AND '1'='2' -- ", "test' OR '1'='1' -- "
    boolean = lambda a, b: f"The page results were successfully manipulated using the boolean conditions [{a}] and [{b}]"
    real = [("/lookup", "40018", "name", "test'", "RDBMS [SQLite] likely, given error message regular expression [\\Qsqlite3.OperationalError\\E] matched by the HTML results."),
            ("/lookup", "40018", "name", yes, boolean(yes, no)),
            ("/lookup", "6", "name", "../../etc/passwd", ""),
            ("/safe", "40018", "name", "3-2", "The original page results were successfully replicated using the expression [3-2] as the parameter value"),   # 算式型一律人工看
            ("/nested", "40018", "id", yes, boolean(yes, either)),                 # 洞在包在裡面的欄位
            ("/list", "40018", "tags[0]", yes, boolean(yes, either)),              # 洞在陣列裡
            ("/twice", "40018", "id", yes, boolean(yes, either)),                  # 同名兩處：外層先檢查格式，洞在裡層
            ("/other", "40018", "name", yes, boolean(yes, either)),                # 條件成立就回成別人的編號
            ("/optional", "40018", "name", yes, boolean(yes, either)),             # 帶了選填欄位才走得到洞
            ("/who/test", "40018", "who", yes, boolean(yes, either)),              # 洞在網址裡：放不回去，不准算誤報
            ("/safe", "40018", "nobody", yes, boolean(yes, either)),               # 找不到這個欄位
            ("/refuse", "40018", "name", yes, boolean(yes, either)),               # 原樣進得去、攻擊全被退
            ("/broken", "40018", "name", yes, boolean(yes, either))]               # 主機已經壞掉，送什麼都一樣
    safe = [("/safe", "40018", "name", yes, boolean(yes, either)),
            ("/echo", "40018", "name", ME + " OR 1=1 -- ", boolean(ME + " AND 1=1 -- ", ME + " OR 1=1 -- "))]    # 原樣寫回、裡面還包著編號
    body = lambda props, **more: {"post": {"requestBody": {"content": {"application/json": {"schema": {"type": "object", "properties": props, **more}}}}}}
    name = {"name": {"type": "string", "example": "test"}}
    doc = {"paths": {**{p: body(name) for p in ("/lookup", "/safe", "/refuse", "/broken", "/echo", "/other")}, "/who/{who}": body(name),
                     "/twice": body({"id": {"type": "string", "example": "test"}, "record": {"type": "object", "example": {"id": "test"}}}),
                     "/optional": body({**name, "version": {"anyOf": [{"type": "integer"}, {"type": "null"}]}}, required=["name"]),
                     "/nested": body({"item": {"type": "object", "example": {"id": "test"}}}), "/list": body({"tags": {"type": "array", "example": ["test"]}})}}
    alerts = [{"pluginid": rule, "instances": [{"uri": "http://127.0.0.1:8299" + path, "method": "POST", "param": param, "attack": attack, "otherinfo": info}]}
              for path, rule, param, attack, info in real + safe]
    with tempfile.TemporaryDirectory() as d:
        report, out, spec = (os.path.join(d, x) for x in ("report.json", "replay.json", "openapi.json"))
        for path, content in ((report, {"site": [{"alerts": alerts}]}), (spec, doc)):
            with open(path, "w", encoding="utf-8") as f:
                json.dump(content, f)
        replay(report, out, spec)
        with open(out, encoding="utf-8") as f:
            got = [r["same"] for r in json.load(f)]
    label = [f"{c[0]} {c[2]} {c[3]}" for c in real + safe]
    wrong = [x for x, same in zip(label[:len(real)], got) if same]
    stuck = [x for x, same in zip(label[len(real):], got[len(real):]) if not same]
    if wrong or stuck or len(got) != len(label):
        raise SystemExit(f"FAIL 重放把真的洞判成誤報：{wrong}；沒有洞卻消不掉：{stuck}")
    print(f"PASS 重放沒有把真的洞判成誤報（{len(real)} 種），沒有洞的消得掉（{len(safe)} 種）")


def canary(host="0.0.0.0", port=8200):
    import sqlite3
    import urllib.parse
    from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

    class C(BaseHTTPRequestHandler):
        def log_message(self, *a):
            pass

        def do_POST(self):
            raw = self.rfile.read(int(self.headers.get("Content-Length", 0))).decode("utf-8", "replace")
            try:
                name = str(json.loads(raw or "{}").get("name", ""))
            except ValueError:
                name = raw
            if self.path == "/echo":     # 洞一：原樣吐回網頁
                code, body = 200, f"<html><body><p>hello {name}</p></body></html>"
            elif self.path in ("/nested", "/list", "/safe", "/refuse", "/broken", "/twice", "/other", "/optional") or self.path.startswith("/who/"):  # 只給重放自測用：照「有洞的資料庫、錯誤被吞掉」的反應演，不真的拼查詢
                doc = json.loads(raw or "{}")
                word = {"/nested": (doc.get("item") or {}).get("id"), "/list": (doc.get("tags") or [""])[0], "/twice": (doc.get("record") or {}).get("id")}.get(self.path) or name
                if self.path.startswith("/who/"):
                    word = urllib.parse.unquote(self.path[5:])
                hole = self.path in ("/nested", "/list", "/other") or self.path.startswith("/who/") or \
                    self.path == "/twice" and doc.get("id") == "test" or self.path == "/optional" and isinstance(doc.get("version"), int)
                code = 500 if self.path == "/broken" else 422 if self.path == "/refuse" and word != "test" else 200
                body = f"<html><body>rows {2 if hole and ' OR ' in word else 1}</body></html>"
                if self.path == "/other":
                    body = f"<html><body>{ME2 if ' OR ' in word else ME}</body></html>"
            else:                         # 洞二：直接把字串拼進資料庫查詢
                db = sqlite3.connect(":memory:")
                db.execute("create table people(name text)")
                db.execute("insert into people values('test')")
                try:
                    rows = db.execute(f"select name from people where name = '{name}'").fetchall()
                    code, body = 200, f"<html><body>rows {len(rows)}</body></html>"
                except sqlite3.Error as e:
                    code, body = 500, f"<html><body>sqlite3.OperationalError: {e} SQL error near</body></html>"
            data = body.encode()
            self.send_response(code)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

    ThreadingHTTPServer((host, port), C).serve_forever()


def canary_openapi(out_path):
    body = {"required": True, "content": {"application/json": {"schema": {
        "type": "object", "properties": {"name": {"type": "string", "example": "test"}}}}}}
    doc = {"openapi": "3.0.0", "info": {"title": "canary", "version": "scan"},
           "servers": [{"url": "http://canary:8200"}],
           "paths": {p: {"post": {"requestBody": body, "responses": {"200": {"description": "ok"}}}}
                     for p in ("/echo", "/lookup")}}
    with open(out_path, "w", encoding="utf-8") as f:
        json.dump(doc, f)


if __name__ == "__main__":
    cmd = sys.argv[1]
    {"openapi": lambda: openapi(sys.argv[2]), "canary-openapi": lambda: canary_openapi(sys.argv[2]),
     "gateway-openapi": lambda: gateway_openapi(sys.argv[2]), "voice-openapi": lambda: voice_openapi(sys.argv[2]), "web-openapi": lambda: web_openapi(sys.argv[2]),
     "serve": serve, "serve-gateway": serve_gateway, "serve-voice": serve_voice,
     "replay": lambda: replay(*sys.argv[2:5]), "replay-selftest": replay_selftest, "canary": canary}[cmd]()

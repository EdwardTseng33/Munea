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
import sys
import threading
import time

ROOT = os.path.abspath(os.environ.get("SCAN_ROOT") or os.getcwd())
FIELD_LIMIT = 40   # 一個接口最多測幾個欄位；超過的列在說明檔的 x-skipped-fields，不默默略過


def routes():
    with open(os.path.join(ROOT, "docs/API-CONTRACT-INVENTORY.json"), encoding="utf-8") as f:
        return [r for r in json.load(f)["routes"] if r["surface"] == "brain"]


def handler_fields():
    """每個接口 → 它的處理函式（往下追兩層）用 .get("欄位") 讀了哪些欄位。"""
    with open(os.path.join(ROOT, "engine/server.py"), encoding="utf-8") as f:
        tree = ast.parse(f.read())
    funcs = {n.name: n for n in tree.body if isinstance(n, ast.FunctionDef)}

    def names(nodes):
        return {x.id for n in nodes for x in ast.walk(n) if isinstance(x, ast.Name) and x.id in funcs}

    def fields(nodes, depth, seen):
        out = []
        for n in nodes:
            for x in ast.walk(n):
                if (isinstance(x, ast.Call) and isinstance(x.func, ast.Attribute) and x.func.attr == "get"
                        and isinstance(x.func.value, ast.Name) and x.func.value.id in ("data", "body", "payload")
                        and x.args and isinstance(x.args[0], ast.Constant) and isinstance(x.args[0].value, str)):
                    if x.args[0].value not in out:
                        out.append(x.args[0].value)
        if depth:
            for name in sorted(names(nodes) - seen):
                seen.add(name)
                for f in fields([funcs[name]], depth - 1, seen):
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


def openapi(out_path):
    """SCAN_PART=0/2 這種寫法＝把接口分成兩份的第 1 份：兩份各開一台主機平行掃，才掃得完。"""
    known = handler_fields()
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
                "type": "object", "properties": {f: {"type": "string", "example": "test"} for f in use}}}}}
        elif r["path"] == "/enterprise/portal/report":
            op["parameters"] = [{"name": n, "in": "query", "schema": {"type": "string"}, "example": "test"}
                                for n in ("token", "report", "id")]
        paths.setdefault(r["path"], {})[r["method"].lower()] = op
    doc = {"openapi": "3.0.0", "info": {"title": "munea-brain", "version": "scan"},
           "servers": [{"url": os.environ.get("SCAN_BASE_URL", "http://brain:8200")}], "paths": paths}
    with open(out_path, "w", encoding="utf-8") as f:
        json.dump(doc, f, ensure_ascii=False, indent=1)
    skipped = sum(len(o.get("x-skipped-fields", [])) for p in paths.values() for o in p.values())
    print(f"接口 {len(paths)} 個；找到欄位的 {sum(1 for p in paths if known.get(p))} 個；超過上限沒測的欄位 {skipped} 個")


def serve():
    # 只在密室裡：把「打太快就擋」關掉，不然攻擊大多停在門口（第三輪 /open 1517 次有 1280 次被擋）；
    # 連不到外網的 AI 換成固定回覆，程式才會真的走到後半段，回應也不會每次換句話。
    os.environ["MUNEA_AI_RATE_LIMIT_ENABLED"] = "0"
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
    count = counter()

    class Counted(server.H):
        def log_request(self, code="-", size="-"):
            count(f"{self.command} {getattr(self, 'path', '（看不懂的請求）').split('?', 1)[0]}", getattr(code, "value", code))

    server.ThreadingHTTPServer((os.environ.get("SCAN_BIND", "0.0.0.0"), 8200), Counted).serve_forever()


def counter():
    """每個接口被打了幾次、各回什麼代碼，每 5 秒存一次：判讀時用來確認「真的有打到」。"""
    out_dir = os.environ.get("SCAN_OUT", "/scan-out")
    hits, lock = collections.defaultdict(collections.Counter), threading.Lock()

    def dump():
        while True:
            time.sleep(5)
            with lock:
                snap = {k: dict(v) for k, v in hits.items()}
            tmp = out_dir + "/coverage.tmp"
            with open(tmp, "w", encoding="utf-8") as f:
                json.dump(snap, f, ensure_ascii=False, indent=1, sort_keys=True)
            os.replace(tmp, out_dir + "/coverage.json")

    def count(name, code):
        with lock:
            hits[name][str(code)] += 1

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
            op["parameters"] = [dict(p, example="test") for p in op.get("parameters", []) if p["in"] != "header"]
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


def serve_voice():
    import asyncio
    sys.path.insert(0, os.path.join(ROOT, "engine"))
    os.environ.update(PORT="8200", LIVE_VOICE_HOST=os.environ.get("SCAN_BIND", "0.0.0.0"))
    import live_voice_server as lv
    count, real = counter(), lv.process_request_with_selftest

    async def counted(connection, request):
        path, code = request.path.split("?")[0], 500
        try:
            response = await real(connection, request)
            code = getattr(response, "status_code", 101)
            return response
        finally:
            count("GET " + (path if path in VOICE_PAGES else "/{file}"), code)

    lv.process_request_with_selftest = counted
    asyncio.run(lv.main())


def replay(report, out_path, openapi_path):
    """掃描時很多請求同時在改資料，前後兩次回應不同會被誤認成「條件成立／不成立」。
    這裡在安靜的主機上交錯重放：真、假、原值三種回應每次都一樣，才算誤報。
    有些接口會在回應裡寫「現在幾點」，每秒都不同、跟送什麼無關：先把時間遮掉再比，並把遮掉的樣子留在結果裡。
    把送進去的字原樣寫回來的接口（例如「誰改的」）也一樣：遮掉自己送的那段字與每次遞增的請求編號再比。"""
    import re
    import urllib.error
    import urllib.request

    with open(openapi_path, encoding="utf-8") as f:
        doc = json.load(f)

    def whole_body(uri):
        """掃描時送的是「整包欄位、只換其中一個」；只送一個欄位會被當成缺欄位擋掉，看起來就像沒差別。"""
        path = re.sub(r"^https?://[^/]+", "", uri).split("?")[0]
        for template, ops in doc["paths"].items():
            if re.fullmatch(re.sub(r"\{[^}]+\}", "[^/]+", template), path) and "requestBody" in ops.get("post", {}):
                schema = ops["post"]["requestBody"]["content"]["application/json"]["schema"]
                if "$ref" in schema:
                    schema = doc["components"]["schemas"][schema["$ref"].rsplit("/", 1)[1]]
                fill = {"integer": 1, "number": 1, "boolean": True}
                return {k: v.get("example", fill.get(v.get("type"), "test")) for k, v in schema["properties"].items()
                        if k in schema.get("required", schema["properties"])}
        return {}

    def send(uri, param, value):
        req = urllib.request.Request(uri, data=json.dumps({**whole_body(uri), param: value}).encode(), method="POST", headers={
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
        found = [a for s in json.load(f)["site"] for a in s["alerts"] if a["pluginid"] == "40018"]
    for i in (i for a in found for i in a["instances"]):
        pair = re.findall(r"\[(.*?)\]", i.get("otherinfo", ""))[:2]
        row = {"uri": i["uri"], "param": i.get("param", ""), "attack": i.get("attack", ""), "same": False}
        if i["method"] == "POST" and row["param"] and len(pair) == 2:
            def mask(v, code, body):
                body = re.sub(rb"\d{4}-\d\d-\d\dT[\d:.]+(?:Z|[+-]\d\d:?\d\d)?", b"<time>", body)
                body = re.sub(rb'"requestId": "req_\d+"', b'"requestId": "<n>"', body)
                # 每次現生的隨機編號（例如新建帳號的 id），送什麼都不會一樣；只遮編號，筆數與其他內容照比
                body = re.sub(rb"[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}", b"<uuid>", body)
                for sent in (v, v.strip()):
                    body = body.replace(json.dumps(sent, ensure_ascii=False)[1:-1].encode(), b"<sent>")
                return code, body

            def ask(v):                 # 連線斷掉（沒收到回應）不是主機的答案：同一句最多再問兩次，一直斷才照實記
                for _ in range(3):
                    got = send(i["uri"], row["param"], v)
                    if got[0]:
                        break
                return got

            tried = [(v, ask(v)) for _ in range(10) for v in (pair[0], pair[1], "zqplainz")]
            seen = [r for _, r in tried]
            masked = {mask(v, c, b) for v, (c, b) in tried}
            row.update(sent=len(seen), statuses=sorted({c for c, _ in seen}), same=len(masked) == 1,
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


def canary():
    import sqlite3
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

    ThreadingHTTPServer(("0.0.0.0", 8200), C).serve_forever()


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
     "gateway-openapi": lambda: gateway_openapi(sys.argv[2]), "voice-openapi": lambda: voice_openapi(sys.argv[2]),
     "serve": serve, "serve-gateway": serve_gateway, "serve-voice": serve_voice,
     "replay": lambda: replay(*sys.argv[2:5]), "canary": canary}[cmd]()

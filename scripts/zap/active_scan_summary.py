"""主動掃描的判讀：對照站的洞要抓得到、主機的接口要真的被打到、規則要真的跑完，注入類才准說「沒發現」。"""
import ast
import glob
import hashlib
import json
import os
import posixpath
import re
import sys
import urllib.parse

out = sys.argv[1]
INJECTION = re.compile(r"inject|cross site scripting|xss|traversal|file inclusion|xxe|xml external|"
                       r"template|code execution|log4shell|spring4shell|crlf|expression language|format string|"
                       r"buffer overflow|parameter tampering", re.I)
# 這幾條沒跑完就不能說「注入類通過」：路徑穿越、遠端檔案引入、反射型與儲存型跨站指令碼、SQL、CRLF、程式碼、系統指令
MUST_RUN = {"6", "7", "40012", "40014", "40018", "40003", "90019", "90020"}


def load(path):
    with open(os.path.join(out, path), encoding="utf-8") as f:
        return json.load(f)


def alerts(name):
    return [a for s in load(f"{name}/report.json")["site"] for a in s["alerts"]]


bad, stale = [], set()
control = {a["pluginid"] for a in alerts("control") if a["riskcode"] in ("2", "3")}
caught_sql, caught_xss = "40018" in control, "40012" in control
if not (caught_sql and caught_xss):
    bad.append("對照站的洞沒有全抓到，這次掃描不能當證據")

# brain0／brain1＝管家腦（接口分兩份）；gateway＝通話總機；voice＝語音主機
parts = sorted(os.path.basename(os.path.dirname(p)) for p in glob.glob(os.path.join(out, "*/openapi.json")) if "control" not in p)
LABEL = {"gateway": "通話總機", "voice": "語音主機", "web": "管家腦的網頁檔"}
tally = {}
if len({LABEL.get(p, "管家腦") for p in parts}) < 4:
    bad.append(f"App 會連的三種自家主機、加上網頁檔，沒有全部掃到：{parts}")
# 這幾個進不到裡面是有理由的，照實列在報告，不算失敗；不在這張表上的一律要進得去
REASON = {"/apple/transaction": "要蘋果的簽章", "/apple/notifications": "要蘋果的簽章", "/google/transaction": "要向 Google 查證購買",
          "/dev/page-capture": "雲端主機上是關的（回 404）", "/chat-test": "雲端主機上是關的（回 404）", "/selftest/live": "沒帶自測通行碼一律回 404",
          "/admin/login": "帳密不對就停；比對帳密的程式有收到攻擊字串",
          "/admin/worker-clock-patrol": "要連通話總機；密室不放總機鑰匙",
          "/quiz-questions": "程式有走完，但固定的 AI 回覆不是它要的格式，改用內建題目",
          "/admin/memory-living-profile": "程式有走完，但固定的 AI 回覆不是它要的格式",
          **dict.fromkeys(("voice /app", "voice /src/version.js", "voice /{file}"), "語音主機在雲端不給網頁檔（回 404）")}   # 只對語音主機成立，別台同名的不算


# 理由寫「回 404」的，就真的只能有 404（或送壞格式的 400）；給過別的東西就不准用這個理由帶過
ONLY_404 = {"/dev/page-capture", "/chat-test", "/selftest/live", "voice /app", "voice /src/version.js", "voice /{file}"}
# SQL 注入與路徑穿越的警示，工具一律不准自己消掉：每一筆都要有人讀過程式、寫在這裡才結案（2026-12-24 起）。
# （規則, 路徑）→（{欄位: 為什麼不成立}, 讀過的函式, 那些函式當時的指紋）。函式改過一個字指紋就不同，要重讀再更新。
NOT_READ = "程式沒有讀這個欄位；回應會不同是後台那 60 秒快取"
WHOLE_NUMBER = "先轉成整數、夾在固定範圍才用"
AS_VALUE = "整串當成一個值，轉碼後放在「等於」後面，改不了查詢的條件"
ADAPTER, SERVER, SEATS = "engine/supabase_adapter.py", "engine/server.py", "engine/enterprise_seats.py"
GATEWAY, STORE = "deploy/gateway/gateway_server.py", "deploy/gateway/call_control_store.py"
IS_UUID = [(ADAPTER, "_is_uuid"), (ADAPTER, "UUID_RE")]      # 理由是「不是編號格式就不查」的，這兩樣一定要一起讀
IN_PATH = "網址裡的那一段"        # 攻擊放在網址裡時，工具報的欄位名是那一段原本的內容，不是名字
REVIEWED = {
    ("40018", "/notifications"): (
        {"limit": "先轉成整數、夾在 1 到 500 才進查詢", **dict.fromkeys(("event_type", "eventType"), AS_VALUE + "；查詢固定只看本人的"),
         **dict.fromkeys(("eventId", "event_id", "id"), "不是編號格式就不查；看清單時不讀它"),
         **dict.fromkeys(("include_archived", "includeArchived", "unread_only", "unreadOnly"), "只當是或否，決定要不要加一個固定的條件")},
        [(SERVER, "notification_events_response"), (SERVER, "load_notification_events"), (SERVER, "update_notification_event"), *IS_UUID, (ADAPTER, "load_notification_events"), (ADAPTER, "mark_notification_event"), (ADAPTER, "_request")], "0b4c32370706"),
    ("40018", "/admin/accounts"): (
        {**dict.fromkeys(("accountId", "account_id"), "只在記憶體裡比對是否相同，不進查詢"), "ok": NOT_READ}, [(SERVER, "admin_accounts_summary")], "c8ab12b37584"),
    ("40018", "/admin/privacy-requests"): (
        {**dict.fromkeys(("accountId", "account_id"), "只在記憶體裡比對是否相同，不進查詢"), "ok": NOT_READ}, [(SERVER, "admin_privacy_requests_summary")], "db469eaec43d"),
    ("40018", "/admin/enterprise/client/detail"): (
        dict.fromkeys(("client_id", "clientId", "id"), "不是編號格式就不查，直接回查無此公司"),
        [(SERVER, "enterprise_client_detail_response"), (SEATS, "client_detail"), (SEATS, "get_client"), (ADAPTER, "get_enterprise_client"), *IS_UUID], "3c9f0166dca2"),
    ("40018", "/admin/enterprise/portal/issue-link"): (
        {"exp": "程式沒有讀這個欄位；回應會不同是連結裡的到期時間"}, [(SERVER, "admin_enterprise_portal_issue_link_response")], "ff3426c7023d"),
    ("40018", "/admin/enterprise/seats/sweep"): (
        {**dict.fromkeys(("client_id", "clientId"), "程式沒有讀這個欄位"), **dict.fromkeys(("dry_run", "dryRun"), "只當是或否"),
         "actor": "只當成「誰做的」寫進紀錄的內容，不進查詢"},
        [(SERVER, "enterprise_seats_sweep_response"), *((SEATS, x) for x in ("sweep_seat_lifecycle", "transition_seat", "grant_enterprise_membership",
                                                                             "revoke_enterprise_membership", "write_seat_event")), (ADAPTER, "enterprise_seat_event_to_row")], "5f7c95ac4f96"),
    ("40018", "/v1/calls"): (
        {"person_id": "放在內容裡當參數交給資料庫函式，那個參數只收編號格式",
         **dict.fromkeys(("character_id", "idempotency_key"), "放在內容裡當文字參數交給資料庫函式，函式裡沒有拼指令"),
         **dict.fromkeys(("app_version", "app_build"), "只寫進紀錄檔，換行去掉、最多 24 個字，不進查詢")},
        [(GATEWAY, "calls_v2"), (GATEWAY, "_one_line"), (STORE, "request_call"), (STORE, "rpc")], "ddb3e70fd341"),
    **{("40018", "/admin/" + end): ({"ok": NOT_READ, "days": WHOLE_NUMBER, "limit": WHOLE_NUMBER}, [(SERVER, name)], mark) for end, name, mark in (
        ("north-star", "north_star_summary", "b554b62d37a7"),
        ("usage", "admin_usage_summary", "e37d691b9404"),
        ("credits", "admin_credits_summary", "335d8b96126d"),
        ("subscription-metrics", "admin_subscription_metrics", "c57ed192b565"),
        ("feedback", "admin_feedback_summary", "671797c12007"),
        ("medication-adherence", "admin_medication_adherence", "405938231325"),
        ("family-health", "admin_family_health", "0a836aad77a9"),
        ("mood-trend", "admin_mood_trend", "7b5de106f8fb"),
        ("bond-depth", "admin_bond_depth", "eb72f36d17fb"),
        ("growth-metrics", "admin_growth_metrics", "c6975b86ed44"),
        ("voice-diagnostics", "admin_voice_diagnostics_summary", "6cac409402e6"),
        ("conversation-summaries", "admin_conversation_summaries", "1fd1bb342dae"),
    )},
    ("40018", "/admin/safety-events"): (
        {"ok": NOT_READ, "days": WHOLE_NUMBER, "limit": WHOLE_NUMBER,
         **dict.fromkeys(("level", "riskLevel", "risk_level", "category"), "先用固定條件撈出事件，再在記憶體裡比對是否相同，不進查詢")},
        [(SERVER, "admin_safety_events_summary"), (SERVER, "load_all_accounts_product_events")], "d44b9fc732bd"),
    ("40018", "/admin/audit-events"): (
        dict.fromkeys(("event_type", "eventType", "target_table", "targetTable", "actor_type", "actorType"), "先固定撈最近 500 筆，再在記憶體裡比對是否相同，不進查詢"),
        [(SERVER, "admin_audit_events_summary"), (SERVER, "load_audit_events"), (ADAPTER, "load_audit_events")], "d8325e4b8d26"),
    **{("40018", "/v1/calls/{call_id}/" + end): (
        {IN_PATH: "通話編號放在內容裡當參數交給資料庫函式，那個參數只收編號格式，不是就退回"},
        [(GATEWAY, handler), (STORE, method), (STORE, "rpc"), *more], mark)
       for end, handler, method, more, mark in (
           ("token", "call_token_v2", "claim", [(GATEWAY, "_decorate_connect"), (STORE, "load_call_locale_records"), (STORE, "_first_rest_row")], "c54ddf52b7bd"),
           ("heartbeat", "call_heartbeat_v2", "heartbeat", [], "2e98b07fd141"),
           ("release", "call_release_v2", "release", [], "59cc816460e3"),
           ("cancel", "call_cancel_v2", "cancel", [], "094ab530813d"))},
    ("6", "/quiz-questions"): (
        {"dataRegion": "只核對格式，之後沒有人用；這個接口不開檔案"},
        [(SERVER, "quiz_questions_response"), *(("engine/localization.py", x) for x in (
            "locale_context_from_request", "locale_context_from_account", "build_locale_context", "_normalize_text", "_DATA_REGION_RE"))], "1a96d93e3c38"),
}
CODE = os.environ.get("SCAN_CODE") or os.path.join(os.path.dirname(os.path.abspath(__file__)), "../..")

sys.path.insert(0, os.path.join(CODE, "engine"))
from web_surface import DEVELOPMENT_ONLY_FILES  # noqa: E402


def fingerprint(functions):
    """讀過的那幾個函式（和它們用到的格式規則）現在的樣子；少了任何一個就回空的。"""
    text = ""
    for file, name in functions:
        with open(os.path.join(CODE, file), encoding="utf-8") as f:
            code = f.read()
        found = [ast.get_source_segment(code, x) for x in ast.walk(ast.parse(code))
                 if isinstance(x, (ast.FunctionDef, ast.AsyncFunctionDef)) and x.name == name
                 or isinstance(x, ast.Assign) and any(getattr(t, "id", "") == name for t in x.targets)]
        if not found:
            return ""
        text += "\n".join(found)
    return hashlib.sha256(text.encode()).hexdigest()[:12]


def reviewed(rule, i, replays):
    """這筆有沒有人讀過程式。讀過也不算數的情況：函式後來改過、工具看到資料庫真的報錯、或重放時真假條件真的有差別。"""
    path, param = re.sub(r"^https?://[^/]+", "", i["uri"]).split("?")[0], i.get("param", "")
    key = path
    if (rule, path) not in REVIEWED:            # 網址裡有編號的：照樣式找，而且攻擊真的在網址裡才算
        key = next((k for r, k in REVIEWED if r == rule and "{" in k and re.fullmatch(re.sub(r"\{\w+\}", "[^/]+", k), path)), path)
        if i.get("attack") and i["attack"] in urllib.parse.unquote(path):
            param = IN_PATH
    fields, functions, mark = REVIEWED.get((rule, key), ({}, [], ""))
    if param not in fields or "error message" in i.get("otherinfo", ""):
        return ""
    if fingerprint(functions) != mark:
        stale.add(f"{path}（現在的指紋 {fingerprint(functions)}）")
        return ""
    again = [r for r in replays if (r.get("rule"), r["uri"], r["param"], r["attack"]) == (rule, i["uri"], param, i.get("attack", ""))]
    if any(r.get("differs") or 0 < r.get("untouched", 0) < 500 and any(c == 0 or c >= 500 for c in r["statuses"]) for r in again):
        return ""            # 原樣送好好的、送攻擊就把主機弄壞或斷線，也是有差別
    return f"{fields[param]}；重放{'也沒有差別' if any(r['same'] for r in again) else '沒有做或比不出來'}"


def leaves(name, v):
    """示範內容裡每個可以塞字的欄位；寫法跟主機那邊記錄的一樣（a.b、a[].b）。"""
    if isinstance(v, dict) and v:
        return [x for k, y in v.items() for x in leaves(f"{name}.{k}" if name else k, y)]
    if isinstance(v, list) and v:
        return leaves(name + "[]", v[0])
    return [name]


def public_file(path):
    """給出去的檔：要真的在 web/ 裡，而且不是開發用的。"""
    rel = posixpath.normpath("/" + urllib.parse.unquote(path).replace("\\", "/")).lstrip("/") or "index.html"
    return os.path.isfile(os.path.join(CODE, "web", rel)) and rel.lower() not in DEVELOPMENT_ONLY_FILES


def properties(op, doc):
    schema = op.get("requestBody", {}).get("content", {}).get("application/json", {}).get("schema", {})
    if "$ref" in schema:
        schema = doc["components"]["schemas"][schema["$ref"].rsplit("/", 1)[1]]
    return schema.get("properties", {})


def wanted(op, doc):
    return [x for k, p in properties(op, doc).items() for x in leaves(k, p.get("example", "test"))]


def is_bool(op, doc, name):
    return properties(op, doc).get(name, {}).get("type") == "boolean"


total_fields, untouched, yes_no = 0, [], []
want, thin, door, shut, err, found, by_hand, sent, ran = [], [], [], [], {}, [], [], 0, {}
limited, web_files = {}, (0, 0)
for part in parts:
    cov = load(f"{part}/coverage.json")
    sent += sum(sum(v.values()) for v in cov.values())
    n = tally.setdefault(LABEL.get(part, "管家腦"), [0, 0])
    n[1] += sum(sum(v.values()) for v in cov.values())
    doc = load(f"{part}/openapi.json")
    seen = load(f"{part}/fields.json") if os.path.exists(os.path.join(out, part, "fields.json")) else {}
    for path, ops in doc["paths"].items():
        for method, op in ops.items():
            got = cov.get(f"{method.upper()} {path}", {})
            w = f"{part} {method.upper()} {path}"
            want.append(w)
            n[0] += 1
            # 有欄位可以攻擊的至少 10 次；沒有欄位的（例如健康檢查）打到就算
            need = 10 if op.get("requestBody") or op.get("parameters") else 1
            # 進到裡面＝真的做完一件事（2xx 而且不是「查無資料」那種拒絕）或程式自己出錯（5xx）；被登入、格式、查無資料擋回來的都不算。
            # 前幾輪只看「回的代碼是不是全部都是擋掉」，混進幾個 400 就當成打到了，61 個沒進去的接口因此漏掉
            inside = sum(n for c, n in got.items() if c[0] in "25" and not c.endswith("x"))
            closed = {path, f"{part} {path}"} & ONLY_404
            if closed and not set(got) <= {"404", "404x", "400", "400x"}:      # 給出去幾次都算，不能因為次數多就當成「進得去」
                bad.append(f"{w} 應該是關的，卻給了內容 {got}")
            if sum(got.values()) < need:
                thin.append(w)
            elif inside < need:
                why = REASON.get(path) or REASON.get(f"{part} {path}")
                (shut if why else door).append(f"{w}（{why}）" if why else w)
            fields = wanted(op, doc)
            # 是非題欄位（框架只收 true／false，塞文字一律 422）工具不會去塞，另外列出來
            yes_no += [f"{w} 的 {x}" for x in fields if part == "gateway" and seen.get(path, {}).get(x, 0) < 10 and is_bool(op, doc, x)]
            fields = [x for x in fields if f"{w} 的 {x}" not in yes_no]
            total_fields += len(fields)
            if part not in ("voice", "web"):   # 每個欄位至少收過 10 種不同的內容，才算真的被攻擊過
                untouched += [f"{w} 的 {x}" for x in fields if seen.get(path, {}).get(x, 0) < 10]
            if got.get("429", 0) * 5 > sum(got.values()):
                limited[w] = got["429"]
            if got.get("500"):
                err[w] = got["500"]
    files = load(f"{part}/files.json") if os.path.exists(os.path.join(out, part, "files.json")) else {"tried": 0, "given": {}}
    if part == "web":
        if files["tried"] < 10:
            bad.append(f"網頁檔那台只被問過 {files['tried']} 種檔名")
        leaked = sorted(x for x in files["given"] if not public_file(x))
    else:
        leaked = sorted(x for x in files["given"] if x.rstrip("/") not in ("/version", "/healthz"))      # 其他主機一個檔都不該給；這兩個是版本與健康檢查
    if leaked:
        bad.append(f"{part} 給出了不該公開的檔：{leaked[:20]}")
    if part == "web":
        web_files = (files["tried"], len(files["given"]))
    replays = load(f"{part}/replay.json")
    for a in alerts(part):
        read, left = [], []
        for i in a["instances"] if a["pluginid"] in ("6", "40018") else []:
            why = reviewed(a["pluginid"], i, replays)
            if why:
                read.append(f"{i['uri']} 的 {i.get('param', '')}（{why}）")
            else:
                left.append(i)
        by_hand += read
        if left or not read:                   # 只列還沒交代的那幾筆，已經交代的在上面
            found.append({**a, "instances": left, "count": len(left)} if left else a)
    rules = {r["id"]: r for r in load(f"{part}/rules.json")}
    done = {i for i, r in rules.items() if r["status"] == "Complete" and r["requests"] > 0}
    # 「存進去再顯示」這條要先由 40016（到處塞記號）、40017（回頭找記號）找到會顯示的地方才有東西可打；
    # 那兩條都跑完、而且沒有一處把記號顯示出來，它送 0 次就是正常結果
    if {"40016", "40017"} <= done and rules.get("40014", {}).get("status") == "Complete":
        done.add("40014")
    for rid in MUST_RUN - done:
        bad.append(f"{part} 的規則 {rid} 沒有跑完")
    for rid, r in rules.items():
        if INJECTION.search(r["name"]):
            ok, name, n, idle = ran.get(rid, (True, r["name"], 0, []))
            # 送 0 次有兩種：這台沒有適用的入口（正常），或根本沒跑完（不行）；只有後者算「沒有」
            ran[rid] = (ok and (r["status"] == "Complete" or r["status"].startswith("Skipped") and not r["requests"]),
                        name, n + r["requests"], idle if r["requests"] else idle + [part])
hosts = [p for d in ("engine", "deploy/gateway") for p in glob.glob(os.path.join(CODE, d, "*.py")) if not os.path.basename(p).startswith(("test_", "l3_fake"))]
drivers = []
for p in hosts:
    with open(p, encoding="utf-8") as f:
        if re.search(r"^\s*(?:import|from)\s+(?:psycopg|asyncpg|sqlalchemy|sqlite3|pymysql|MySQLdb|pg8000|aiosqlite)", f.read(), re.M):
            drivers.append(os.path.basename(p))
if drivers:
    bad.append(f"主機程式會直接連資料庫 {drivers}，「不自己組 SQL」不成立，要重讀")
if stale:
    bad.append(f"讀過的程式後來改過，要重讀：{sorted(stale)}")
if limited:
    bad.append(f"{len(limited)} 個接口有兩成以上的攻擊被「打太快」擋在門口")
if thin:
    bad.append(f"{len(thin)} 個接口沒有真的被打到")
if door:
    bad.append(f"{len(door)} 個接口的攻擊只停在門口，沒有進到裡面")
if untouched:
    bad.append(f"{len(untouched)} 個欄位沒有真的被塞過攻擊字串")
if any(a["riskcode"] in ("2", "3") and INJECTION.search(a["name"]) for a in found):
    bad.append("主機有注入類的中／高風險項目，要逐項看")

with open(os.path.join(out, "tool.txt"), encoding="utf-8") as f:
    tool = f.read().strip()
print("## 密室主動掃描摘要\n")
print("```\n" + tool + "\n```\n")
print(f"- 對照站：SQL 注入{'抓到' if caught_sql else '沒抓到'}、跨站指令碼{'抓到' if caught_xss else '沒抓到'}")
print("- 主機：" + "；".join(f"{k} {a} 個接口、{b} 次" for k, (a, b) in tally.items()) + f"；合計 {len(want)} 個接口、{sent} 次；沒打到 {len(thin)} 個 {thin}")
print(f"- 只停在門口、沒有理由的：{len(door)} 個 {door}")
print(f"- 進不到裡面、有理由的：{len(shut)} 個 {shut}")
print(f"- 欄位：共 {total_fields} 個，沒有真的被塞過攻擊字串的 {len(untouched)} 個 {untouched[:60]}；另有 {len(yes_no)} 個是非題欄位，框架只收是或否 {yes_no}")
print(f"- 被「打太快」擋掉兩成以上的接口：{len(limited)} 個 {limited}（密室已關掉這道限制，正式機是開著的）")
print(f"- 出現過伺服器錯誤（500）的接口：{len(err)} 個 {err}")
print(f"- 網頁檔：問過 {web_files[0]} 種不同的檔名，給出 {web_files[1]} 種，都是可以公開的" if not any("檔" in b for b in bad) else "- 網頁檔：有問題，見判定")
print(f"- 主機程式裡沒有任何資料庫驅動（查過 {len(hosts)} 個程式檔）：查資料一律經資料庫的網址接口，不自己組 SQL" if not drivers else f"- 主機程式裡有資料庫驅動：{drivers}")
print(f"- 「SQL 注入」「路徑穿越」的警示，逐筆讀過程式判定不成立的：{len(by_hand)} 筆 {by_hand}")
print("- 限制：錯誤不外露、回應又固定不變的盲注，掃描工具看不出來，靠讀程式補；資料庫是模擬的，正式資料庫裡的函式不在這次掃描內")
print("\n| 注入類規則 | 跑完 | 送出次數 |\n|---|---|---|")
for rid, (ok, name, n, idle) in sorted(ran.items(), key=lambda x: x[1][1]):
    state = "沒有" if not ok else "沒有可打的對象" if n == 0 else f"是（{'、'.join(idle)} 沒有適用的入口）" if idle else "是"
    print(f"| {name}（{rid}） | {state} | {n} |")
print("\n| 等級 | 項目 | 筆數 | 例子 |\n|---|---|---|---|")
for a in sorted(found, key=lambda a: -int(a["riskcode"])):
    ex = a["instances"][0] if a.get("instances") else {}
    print(f"| {a['riskdesc'].split()[0]} | {a['name']} | {a['count']} | {ex.get('method', '')} {ex.get('uri', '')} {ex.get('param', '')} |")
print("\n**判定：" + ("；".join(bad) if bad else "對照組有效、除了列出理由的以外每個接口都進到裡面、每個欄位都被攻擊過、注入類沒有中／高風險項目") + "**")
sys.exit(1 if bad else 0)

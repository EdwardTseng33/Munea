"""判讀那支小工具自己的考題：一份乾淨的假結果要判通過，每一種「應該擋下來」的情況各改一處，都要判不通過。"""
import copy
import json
import os
import shutil
import subprocess
import sys
import tempfile
from concurrent.futures import ThreadPoolExecutor

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.join(HERE, "../..")
RULES = [{"id": i, "name": "SQL Injection" if i == "40018" else f"rule {i}", "status": "Complete", "requests": 50}
         for i in ("6", "7", "40012", "40014", "40018", "40003", "90019", "90020")]
BASE = "http://brain0:8200"


def alert(rule, path, param, info, attack="x' AND '1'='1"):
    return {"pluginid": rule, "name": "SQL Injection" if rule == "40018" else "Path Traversal", "riskcode": "3", "riskdesc": "High (Low)", "count": "1",
            "instances": [{"uri": BASE + path, "method": "POST", "param": param, "attack": attack, "otherinfo": info}]}


def host(paths, coverage, files=None, alerts=()):
    return {"openapi": {"paths": paths}, "coverage": coverage, "fields": {}, "files": files or {"tried": 0, "given": {}},
            "replay": [], "rules": RULES, "report": {"site": [{"alerts": list(alerts)}]}}


LIMIT = alert("40018", "/notifications", "limit", "The original page results were successfully replicated using the expression [22-2] as the parameter value")
IN_URL = alert("40018", "/v1/calls/x'%20AND%20'1'='1/token", "x", "manipulated using the boolean conditions [a] and [b]")
GET = {"get": {"parameters": [{"name": "file"}]}}
GOOD = {
    "control": {"report": {"site": [{"alerts": [{**alert("40018", "/lookup", "name", ""), "riskcode": "3"}, {**alert("40012", "/echo", "name", ""), "riskcode": "3"}]}]}},
    "brain0": host({"/notifications": {"post": {}}}, {"POST /notifications": {"200": 99}}, alerts=[LIMIT, IN_URL]),
    "gateway": host({"/health": {"get": {}}}, {"GET /health": {"200": 9}}),
    "voice": host({"/{file}": GET}, {"GET /{file}": {"404": 99}}, {"tried": 40, "given": {"/healthz": 5, "/version": 5}}),
    "web": host({"/{file}": GET}, {"GET /{file}": {"200": 99, "404": 50}}, {"tried": 40, "given": {"/index.html": 9, "/src/version.js": 3}}),
}


def change(edit):
    case = copy.deepcopy(GOOD)
    edit(case)
    return case


def add(a, *replay):
    def edit(c):
        c["brain0"]["report"]["site"][0]["alerts"] = [a]
        c["brain0"]["replay"] = [{"rule": a["pluginid"], "uri": a["instances"][0]["uri"], "param": a["instances"][0]["param"],
                                  "attack": a["instances"][0]["attack"], **r} for r in replay]
    return edit


BOOL = "manipulated using the boolean conditions [a] and [b]"
BAD = {
    "讀過的欄位，但資料庫真的報錯": add(alert("40018", "/notifications", "limit", "RDBMS [SQLite] likely, given error message regular expression [x]")),
    "讀過的欄位，但重放真的有差別": add(alert("40018", "/notifications", "limit", BOOL), {"same": False, "differs": [["1", "2"]]}),
    "讀過的欄位，但送攻擊會把主機弄壞": add(alert("40018", "/notifications", "limit", BOOL), {"same": False, "untouched": 200, "statuses": [500]}),
    "沒有人讀過的欄位": add(alert("40018", "/notifications", "action", BOOL)),
    "沒有人讀過、重放看不出差別（以前會自動消掉）": add(alert("40018", "/chat", "text", BOOL), {"same": True}),
    "沒有人讀過的網址編號": add(alert("40018", "/v1/calls/x'%20AND%20'1'='1/unknown", "x", BOOL)),
    "讀過的網址樣式，但攻擊不在網址裡": add(alert("40018", "/v1/calls/x/token", "lease_version", BOOL)),
    "語音主機給出網頁檔二十次": lambda c: c["voice"]["coverage"]["GET /{file}"].update({"200": 20}),
    "語音主機給出網頁檔三次": lambda c: c["voice"]["coverage"]["GET /{file}"].update({"200": 3}),
    "語音主機給出別的檔": lambda c: c["voice"]["files"]["given"].update({"/app.py": 1}),
    "網頁檔那台給出開發用的頁面": lambda c: c["web"]["files"]["given"].update({"/selftest.html": 1}),
    "網頁檔那台給出 web 以外的檔": lambda c: c["web"]["files"]["given"].update({"/..%2fengine/server.py": 1}),
    "檔名沒有真的被攻擊過": lambda c: c["web"]["files"].update({"tried": 3}),
    "少掃一台": lambda c: c.pop("web"),
}


def run(case, code=REPO):
    with tempfile.TemporaryDirectory() as d:
        for part, items in case.items():
            os.makedirs(os.path.join(d, part))
            for name, content in items.items():
                with open(os.path.join(d, part, name + ".json"), "w", encoding="utf-8") as f:
                    json.dump(content, f, ensure_ascii=False)
        with open(os.path.join(d, "tool.txt"), "w", encoding="utf-8") as f:
            f.write("selftest")
        p = subprocess.run([sys.executable, os.path.join(HERE, "active_scan_summary.py"), d], capture_output=True, text=True, encoding="utf-8",
                           env={**os.environ, "SCAN_CODE": code, "PYTHONUTF8": "1", "PYTHONDONTWRITEBYTECODE": "1"})
        return p.returncode, "判定" in p.stdout, (p.stdout + p.stderr)[-600:]


CHANGED = {        # 讀過的程式後來被改過，指紋要對不上：（檔案, 原本的那段, 改成）
    "讀過的那行改掉（舊的只留在註解裡）": ("engine/supabase_adapter.py", '"limit": str(max(1, min(int(limit or 100), 500))),',
                                  '"limit": str(limit),  # "limit": str(max(1, min(int(limit or 100), 500))),'),
    "中間的函式改掉": ("engine/server.py", "def update_notification_event(event_id, action):\n", "def update_notification_event(event_id, action):\n    event_id = event_id + ''\n"),
    "編號格式的規則放寬": ("engine/supabase_adapter.py", 'r"^[0-9a-f]{8}-', 'r"^.*[0-9a-f]{8}-'),
}


def changed_code(d, file, old, new):
    for folder in ("engine", "deploy/gateway", "web/src"):
        os.makedirs(os.path.join(d, folder))
        for name in os.listdir(os.path.join(REPO, folder)):
            if name.endswith(".py") or name == "version.js":
                shutil.copy(os.path.join(REPO, folder, name), os.path.join(d, folder, name))
    shutil.copy(os.path.join(REPO, "web/index.html"), os.path.join(d, "web/index.html"))
    path = os.path.join(d, file)
    with open(path, encoding="utf-8") as f:
        text = f.read()
    assert old in text, old
    with open(path, "w", encoding="utf-8") as f:
        f.write(text.replace(old, new))
    return d


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as code, ThreadPoolExecutor(4) as pool:
        good = pool.submit(run, GOOD)
        bad = {k: pool.submit(run, change(v)) for k, v in BAD.items()}
        for i, (k, v) in enumerate(CHANGED.items()):
            bad[k] = pool.submit(run, GOOD, changed_code(os.path.join(code, str(i)), *v))
        wrong = [k for k, r in bad.items() if r.result()[0] != 1 or not r.result()[1]]       # 要是判不通過，不是程式自己壞掉
        code_, _, text = good.result()
    if code_ or wrong:
        raise SystemExit(f"FAIL 乾淨的那份 {'通過' if not code_ else '沒過：' + text}；該擋沒擋：{wrong}")
    print(f"PASS 乾淨的那份通過，{len(bad)} 種該擋的都擋下來")

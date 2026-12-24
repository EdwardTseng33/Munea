"""主動掃描的判讀：對照站的洞要抓得到、主機的接口要真的被打到、規則要真的跑完，注入類才准說「沒發現」。"""
import glob
import json
import os
import re
import sys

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


bad = []
control = {a["pluginid"] for a in alerts("control") if a["riskcode"] in ("2", "3")}
caught_sql, caught_xss = "40018" in control, "40012" in control
if not (caught_sql and caught_xss):
    bad.append("對照站的洞沒有全抓到，這次掃描不能當證據")

# brain0／brain1＝管家腦（接口分兩份）；gateway＝通話總機；voice＝語音主機
parts = sorted(os.path.basename(os.path.dirname(p)) for p in glob.glob(os.path.join(out, "*/openapi.json")) if "control" not in p)
LABEL = {"gateway": "通話總機", "voice": "語音主機"}
tally = {}
if len({LABEL.get(p, "管家腦") for p in parts}) < 3:
    bad.append(f"App 會連的三種自家主機沒有全部掃到：{parts}")
# 這幾個進不到裡面是有理由的，照實列在報告，不算失敗；不在這張表上的一律要進得去
REASON = {"/apple/transaction": "要蘋果的簽章", "/apple/notifications": "要蘋果的簽章", "/google/transaction": "要向 Google 查證購買",
          "/dev/page-capture": "雲端主機上是關的（回 404）", "/chat-test": "雲端主機上是關的（回 404）", "/selftest/live": "沒帶自測通行碼一律回 404",
          "/admin/login": "帳密不對就停；比對帳密的程式有收到攻擊字串",
          "/admin/worker-clock-patrol": "要連通話總機；密室不放總機鑰匙",
          "/quiz-questions": "程式有走完，但固定的 AI 回覆不是它要的格式，改用內建題目",
          "/admin/memory-living-profile": "程式有走完，但固定的 AI 回覆不是它要的格式",
          **dict.fromkeys(("voice /app", "voice /src/version.js", "voice /{file}"), "語音主機在雲端不給網頁檔（回 404）")}   # 只對語音主機成立，別台同名的不算


def leaves(name, v):
    """示範內容裡每個可以塞字的欄位；寫法跟主機那邊記錄的一樣（a.b、a[].b）。"""
    if isinstance(v, dict) and v:
        return [x for k, y in v.items() for x in leaves(f"{name}.{k}" if name else k, y)]
    if isinstance(v, list) and v:
        return leaves(name + "[]", v[0])
    return [name]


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
want, thin, door, shut, err, found, false_alarm, sent, ran = [], [], [], [], {}, [], [], 0, {}
limited = {}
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
            if part != "voice":           # 每個欄位至少收過 10 種不同的內容，才算真的被攻擊過
                untouched += [f"{w} 的 {x}" for x in fields if seen.get(path, {}).get(x, 0) < 10]
            if got.get("429", 0) * 5 > sum(got.values()):
                limited[w] = got["429"]
            if got.get("500"):
                err[w] = got["500"]
    # 同一個欄位可能同時有好幾種警示：只消掉「重放過的那一種、那一句」，不連帶消掉別的
    cleared = {(r.get("rule"), r["uri"], r["param"], r["attack"]) for r in load(f"{part}/replay.json") if r["same"]}
    for a in alerts(part):
        if a["pluginid"] in ("6", "40018") and all((a["pluginid"], i["uri"], i.get("param", ""), i.get("attack", "")) in cleared for i in a["instances"]):
            false_alarm += [f"{i['uri']} 的 {i.get('param', '')}" for i in a["instances"]]
        else:
            found.append(a)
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
print(f"- 重放後確認是誤報的「SQL 注入」「路徑穿越」警示（交錯各 10 次，遮掉回應裡的時間、隨機編號與簽章後完全相同）：{len(false_alarm)} 筆 {false_alarm}")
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

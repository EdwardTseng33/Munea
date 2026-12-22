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
want, thin, door, err, found, false_alarm, sent, ran = [], [], [], {}, [], [], 0, {}
limited = {}
for part in parts:
    cov = load(f"{part}/coverage.json")
    sent += sum(sum(v.values()) for v in cov.values())
    n = tally.setdefault(LABEL.get(part, "管家腦"), [0, 0])
    n[1] += sum(sum(v.values()) for v in cov.values())
    for path, ops in load(f"{part}/openapi.json")["paths"].items():
        for method, op in ops.items():
            got = cov.get(f"{method.upper()} {path}", {})
            w = f"{part} {method.upper()} {path}"
            want.append(w)
            n[0] += 1
            # 有欄位可以攻擊的至少 10 次；沒有欄位的（例如健康檢查）打到就算
            if sum(got.values()) < (10 if op.get("requestBody") or op.get("parameters") else 1):
                thin.append(w)
            elif set(got) <= {"401", "403", "404", "422"}:
                door.append(w)
            if got.get("429", 0) * 5 > sum(got.values()):
                limited[w] = got["429"]
            if got.get("500"):
                err[w] = got["500"]
    cleared = {(r["uri"], r["param"]) for r in load(f"{part}/replay.json") if r["same"]}
    for a in alerts(part):
        if a["pluginid"] == "40018" and all((i["uri"], i.get("param", "")) in cleared for i in a["instances"]):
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
if any(a["riskcode"] in ("2", "3") and INJECTION.search(a["name"]) for a in found):
    bad.append("主機有注入類的中／高風險項目，要逐項看")

with open(os.path.join(out, "tool.txt"), encoding="utf-8") as f:
    tool = f.read().strip()
print("## 密室主動掃描摘要\n")
print("```\n" + tool + "\n```\n")
print(f"- 對照站：SQL 注入{'抓到' if caught_sql else '沒抓到'}、跨站指令碼{'抓到' if caught_xss else '沒抓到'}")
print("- 主機：" + "；".join(f"{k} {a} 個接口、{b} 次" for k, (a, b) in tally.items()) + f"；合計 {len(want)} 個接口、{sent} 次；沒打到 {len(thin)} 個 {thin}")
print(f"- 只測到門口（全部回 401／403／404／422）：{len(door)} 個 {door}")
print(f"- 被「打太快」擋掉兩成以上的接口：{len(limited)} 個 {limited}（密室已關掉這道限制，正式機是開著的）")
print(f"- 出現過伺服器錯誤（500）的接口：{len(err)} 個 {err}")
print(f"- 重放後確認是誤報的「SQL 注入」警示（真、假、原值交錯各 10 次，遮掉回應裡的時間與隨機編號後完全相同）：{len(false_alarm)} 筆 {false_alarm}")
print("\n| 注入類規則 | 跑完 | 送出次數 |\n|---|---|---|")
for rid, (ok, name, n, idle) in sorted(ran.items(), key=lambda x: x[1][1]):
    state = "沒有" if not ok else "沒有可打的對象" if n == 0 else f"是（{'、'.join(idle)} 沒有適用的入口）" if idle else "是"
    print(f"| {name}（{rid}） | {state} | {n} |")
print("\n| 等級 | 項目 | 筆數 | 例子 |\n|---|---|---|---|")
for a in sorted(found, key=lambda a: -int(a["riskcode"])):
    ex = a["instances"][0] if a.get("instances") else {}
    print(f"| {a['riskdesc'].split()[0]} | {a['name']} | {a['count']} | {ex.get('method', '')} {ex.get('uri', '')} {ex.get('param', '')} |")
print("\n**判定：" + ("；".join(bad) if bad else "對照組有效、每個接口都打到、注入類沒有中／高風險項目") + "**")
sys.exit(1 if bad else 0)

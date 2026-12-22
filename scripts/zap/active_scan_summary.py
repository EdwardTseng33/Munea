"""主動掃描的判讀：對照站的洞要抓得到、主機的接口要真的被打到，注入類才准說「沒發現」。"""
import json
import os
import re
import sys

out = sys.argv[1]
INJECTION = re.compile(r"inject|cross site scripting|xss|traversal|file inclusion|xxe|xml external|"
                       r"template|code execution|log4shell|spring4shell|crlf|expression language|format string|"
                       r"buffer overflow|parameter tampering", re.I)


def alerts(name):
    with open(os.path.join(out, name, "report.json"), encoding="utf-8") as f:
        return [a for s in json.load(f)["site"] for a in s["alerts"]]


def console(name):
    with open(os.path.join(out, name, "console.txt"), encoding="utf-8", errors="replace") as f:
        return f.read()


bad = []
control = [a["name"] for a in alerts("control")]
caught_sql = any("SQL" in n for n in control)
caught_xss = any("Cross Site Scripting" in n for n in control)
if not (caught_sql and caught_xss):
    bad.append("對照站的洞沒有全抓到，這次掃描不能當證據")
with open(os.path.join(out, "brain/coverage.json"), encoding="utf-8") as f:
    cov = json.load(f)
with open(os.path.join(out, "brain/openapi.json"), encoding="utf-8") as f:
    want = [f"{m.upper()} {p}" for p, ops in json.load(f)["paths"].items() for m in ops]
missed = [w for w in want if sum(cov.get(w, {}).values()) < 10]
door = [w for w in want if w not in missed and set(cov[w]) <= {"401", "403", "404"}]
err = {w: cov[w]["500"] for w in want if cov.get(w, {}).get("500")}
if missed:
    bad.append(f"{len(missed)} 個接口沒有真的被打到")
found = alerts("brain")
inj = [a for a in found if INJECTION.search(a["name"])]
if any(a["riskcode"] in ("2", "3") for a in inj):
    bad.append("主機有注入類的中／高風險項目，要逐項看")
log = console("brain")
passed = sorted({m for m in re.findall(r"^PASS: (.+?) \[\d+\]", log, re.M) if INJECTION.search(m)})
tool = open(os.path.join(out, "tool.txt"), encoding="utf-8").read()

print("## 密室主動掃描摘要\n")
print("```\n" + tool.strip() + "\n```\n")
print(f"- 對照站：SQL 注入{'抓到' if caught_sql else '沒抓到'}、跨站指令碼{'抓到' if caught_xss else '沒抓到'}")
print(f"- 主機：{len(want)} 個接口，打了 {sum(sum(v.values()) for v in cov.values())} 次；沒打到 {len(missed)} 個")
print(f"- 只測到門口（全部回 401／403／404）：{len(door)} 個 {door}")
print(f"- 出現過伺服器錯誤（500）的接口：{len(err)} 個 {err}")
print(f"- 注入類通過的規則：{len(passed)} 條 {passed}")
print("\n| 等級 | 項目 | 筆數 | 例子 |\n|---|---|---|---|")
for a in sorted(found, key=lambda a: -int(a["riskcode"])):
    ex = a["instances"][0] if a.get("instances") else {}
    print(f"| {a['riskdesc'].split()[0]} | {a['name']} | {a['count']} | {ex.get('method', '')} {ex.get('uri', '')} {ex.get('param', '')} |")
if missed:
    print("\n沒打到：", missed)
print("\n**判定：" + ("；".join(bad) if bad else "對照組有效、每個接口都打到、注入類沒有中／高風險項目") + "**")
sys.exit(1 if bad else 0)

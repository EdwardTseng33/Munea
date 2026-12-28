"""掛進 zap-api-scan.py 的兩個鉤子（2026-12-22）。

zap-api-scan.py 預設用 API-Minimal 規則，跨站指令碼（40012／40014）與路徑穿越（6）都關著，
結尾卻仍把它們印成 PASS——第一輪就是對照站的洞沒抓到才發現。這裡改成全部規則都開，
並把每條規則「有沒有跑完、送了幾次、抓到幾筆」存下來，判讀只認這份、不認畫面上的 PASS。
"""
import json

POLICY = "Default Policy"
SCANS = []


def zap_active_scan(zap, target, policy):
    zap.ascan.enable_all_scanners(scanpolicyname=POLICY)
    # 40026 要開瀏覽器逐頁跑，測的是網頁裡的 JavaScript；這裡只有接口、沒有網頁，開了只會耗光時間
    zap.ascan.disable_scanners("40026", scanpolicyname=POLICY)
    return zap, target, POLICY


def zap_pre_shutdown(zap):
    rules = []
    for scan in zap.ascan.scans:
        for part in zap.ascan.scan_progress(scan["id"]):
            if not isinstance(part, dict):
                continue
            for row in part.get("HostProcess", []):
                name, rule_id, _quality, status, ms, requests, found = (row["Plugin"] + [""] * 7)[:7]
                rules.append({"id": str(rule_id), "name": name, "status": status, "ms": ms,
                              "requests": int(requests or 0), "alerts": int(found or 0)})
    with open("/zap/wrk/rules.json", "w", encoding="utf-8") as f:
        json.dump(rules, f, ensure_ascii=False, indent=1)

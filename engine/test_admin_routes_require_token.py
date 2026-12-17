# -*- coding: utf-8 -*-
"""後台每一條 POST 路由：沒帶或帶錯管理通行碼，一律擋下，而且不准順手清掉讀取快取（2026-12-02）

為什麼要這支：server.do_POST 是一長串 if/elif，每條後台路由各自呼叫 admin_authorized。
新增路由時漏寫那一行＝開一個洞，以前只靠人眼。這支把 ADMIN_POST_PATHS 每一條真的打一次
（本機起一台 server、不連任何外部服務），沒帶通行碼的請求必須回 401/403。
另外釘住：沒有通行碼的人打後台寫入路由，不能把 60 秒讀取快取清掉（12/02 前會）。

跑法：python engine/test_admin_routes_require_token.py
"""
import json
import os
import sys
import threading
import urllib.error
import urllib.request

os.environ.setdefault("GEMINI_API_KEY", "admin-routes-test-key")
os.environ["MUNEA_ADMIN_API_TOKEN"] = "admin-routes-test-token"
os.environ.pop("MUNEA_APP_KEY", None)
sys.path.insert(0, os.path.dirname(__file__))

from http.server import ThreadingHTTPServer  # noqa: E402

import server  # noqa: E402

FAILS = []


def check(name, cond):
    print(("  OK  " if cond else " FAIL ") + name)
    if not cond:
        FAILS.append(name)


def post(base, path, headers=None):
    req = urllib.request.Request(base + path, data=b"{}", method="POST",
                                 headers={"Content-Type": "application/json", **(headers or {})})
    try:
        with urllib.request.urlopen(req, timeout=20) as resp:
            return resp.status, resp.read()
    except urllib.error.HTTPError as err:
        return err.code, err.read()


def main():
    httpd = ThreadingHTTPServer(("127.0.0.1", 0), server.H)
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    base = f"http://127.0.0.1:{httpd.server_address[1]}"
    try:
        paths = sorted(p for p in server.ADMIN_POST_PATHS if p != "/admin/login")
        # 12/02 起後台路由登記在 ADMIN_POST_ROUTES 表：表跟「免會員門清單」要一模一樣，
        # 不然會有路由接了卻被會員門擋（表多）、或清單放行了卻沒人接（清單多）。
        table = set(server.ADMIN_POST_ROUTES)
        check("後台路由表＝免會員門清單（扣掉登入）"
              + ("" if table == set(paths) else f"；表多 {sorted(table - set(paths))}、清單多 {sorted(set(paths) - table)}"),
              table == set(paths))
        check("60 秒快取的讀取路由都在路由表裡", server.ADMIN_READ_CACHE_PATHS <= table)
        check("登入不在路由表（登入本身就是拿通行碼的地方）", "/admin/login" not in table)
        check("路由表沒有非後台路徑", all(p.startswith("/admin/") for p in table))
        check(f"後台路由清單不是空的（{len(paths)} 條）", len(paths) >= 40)
        for label, headers in (("沒帶通行碼", {}), ("帶錯通行碼", {"X-Munea-Admin-Token": "wrong-token"})):
            leaked = []
            for path in paths:
                status, raw = post(base, path, headers)
                if status not in (401, 403):
                    try:
                        detail = json.loads(raw or b"{}").get("error")
                    except ValueError:
                        detail = raw[:60]
                    leaked.append(f"{path}→{status} {detail}")
            check(f"{label}：{len(paths)} 條後台路由全部擋下" + ("" if not leaked else "；漏：" + "、".join(leaked)),
                  not leaked)

        # 沒通行碼的人打寫入路由，讀取快取要原封不動
        with server._ADMIN_READ_CACHE_LOCK:
            server._ADMIN_READ_CACHE["sentinel"] = (0, {"ok": True})
        for path in ("/admin/credits/grant", "/admin/accounts/delete", "/admin/subscription/set-plan"):
            post(base, path, {"X-Munea-Admin-Token": "wrong-token"})
        with server._ADMIN_READ_CACHE_LOCK:
            kept = "sentinel" in server._ADMIN_READ_CACHE
        check("沒通行碼打寫入路由，不會清掉讀取快取", kept)
    finally:
        httpd.shutdown()
        server.admin_read_cache_clear()

    print()
    if FAILS:
        print(f"❌ {len(FAILS)} 項未過")
        sys.exit(1)
    print("✅ 後台路由一律要通行碼、快取不會被外人清掉")


if __name__ == "__main__":
    main()

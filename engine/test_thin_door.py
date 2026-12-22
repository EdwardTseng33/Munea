# -*- coding: utf-8 -*-
"""薄門 · 安全閘測試（2026-07-09 立；2026-12-17 改寫 · 資安檢測 L3「安裝包不再內建通行碼」）

守的線（engine/server.py 的 thin_door_check，do_POST 第一關）：
  - 帶對通行碼（X-Munea-Key）→ 過門。架上舊版 App（1.0.73 以前）靠這條照常能用。
  - 只帶登入憑證（Authorization: Bearer …）→ 過門；真假由門後既有的會員驗證決定。
  - 帶管理／供應商憑證標頭 → 過門；真假由門後各自的檢查決定。
  - 什麼都不帶 → 403 app_key_required。
  - 公開接口（/auth-status、/account-bootstrap、機構窗口摘要、後台登入）不帶通行碼也過門，
    但同一來源 IP 每分鐘有上限，超過回 429 + Retry-After；帶對通行碼的不算在這個上限裡。
  - /apple/notifications 照舊例外：不看通行碼、也不限流（靠 Apple 的簽章驗）。
  - 環境沒設 MUNEA_APP_KEY＝不啟用（本機／區網開發不受影響）。

前半段直接呼叫判定函式；後半段真的起一台本機 server 打一輪（不連任何外部服務）。
最後順便跑 test_dev_capture_guard（畫面存檔接口在雲端主機一律關）。
跑法：python engine/test_thin_door.py
"""
import json
import os
import sys
import threading
import urllib.error
import urllib.request

os.environ.setdefault("GEMINI_API_KEY", "thin-door-test-key")
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from http.server import ThreadingHTTPServer  # noqa: E402

import server  # noqa: E402

FAILS = []
DOOR = "thin-door-unit-test-value"      # 測試用假值，不是任何真的通行碼
ENV_NAMES = ("MUNEA_APP_KEY", "MUNEA_REQUIRE_AUTH", "MUNEA_THIN_DOOR_OPEN_LIMIT_PER_MINUTE",
             "MUNEA_ADMIN_API_TOKEN", "MUNEA_ENABLE_DEV_AUTH_BYPASS")


def check(name, cond):
    print(("  OK  " if cond else " FAIL ") + name)
    if not cond:
        FAILS.append(name)


def door(path, headers=None, ip="203.0.113.7", now=1000.0):
    return server.thin_door_check(path, headers or {}, ip, now=now)


def unit_checks():
    os.environ["MUNEA_APP_KEY"] = DOOR
    os.environ.pop("MUNEA_THIN_DOOR_OPEN_LIMIT_PER_MINUTE", None)
    server._AI_RATE_HITS.clear()

    check("只帶對的通行碼→放行（舊版 App）", door("/chat", {"X-Munea-Key": DOOR}) is None)
    check("只帶登入憑證→過門", door("/chat", {"Authorization": "Bearer some-session-token"}) is None)
    check("只帶管理憑證標頭→過門", door("/admin/accounts", {"X-Munea-Admin-Token": "anything"}) is None)
    check("只帶供應商憑證標頭→過門", door("/subscription-event", {"X-Munea-Provider-Token": "anything"}) is None)
    blocked = door("/chat")
    check("什麼都不帶→403 app_key_required", blocked is not None and blocked[0] == 403 and blocked[1] == "app_key_required")
    blocked = door("/chat", {"X-Munea-Key": "wrong"})
    check("只帶錯的通行碼→403", blocked is not None and blocked[0] == 403)
    check("帶錯的通行碼但有登入憑證→過門",
          door("/chat", {"X-Munea-Key": "wrong", "Authorization": "Bearer some-session-token"}) is None)
    blocked = door("/chat", {"Authorization": "Bearer "})
    check("空的 Bearer 不算憑證→403", blocked is not None and blocked[0] == 403)
    blocked = door("/chat", {"Authorization": "Basic abc"})
    check("不是 Bearer 的 Authorization 不算→403", blocked is not None and blocked[0] == 403)
    blocked = door("/chat", {"X-Munea-Admin-Token": "   "})
    check("空白的管理標頭不算→403", blocked is not None and blocked[0] == 403)

    # 公開接口：不帶通行碼也過門，但要過來源 IP 限流
    check("公開接口清單涵蓋四條",
          {"/auth-status", "/account-bootstrap", "/enterprise/portal/summary", "/admin/login"} <= server.THIN_DOOR_OPEN_PATHS)
    check("公開接口清單沒有混進要登入的接口",
          not ({"/chat", "/family/state", "/credits/grant", "/admin/accounts"} & server.THIN_DOOR_OPEN_PATHS))
    limit = server.thin_door_open_limit_per_minute()
    check("預設上限是每分鐘 30 次", limit == 30)
    server._AI_RATE_HITS.clear()
    passed = [door("/auth-status", now=2000.0 + i * 0.1) for i in range(limit)]
    check(f"公開接口不帶通行碼：上限內 {limit} 次都放行", all(r is None for r in passed))
    over = door("/auth-status", now=2010.0)
    check("公開接口不帶通行碼：超過上限→429 rate_limited",
          over is not None and over[0] == 429 and over[1] == "rate_limited" and 1 <= over[3] <= 61)
    # 帶登入憑證的另算一個放寬的額度：機構共用對外 IP 的已登入使用者不被匿名額度誤擋，假憑證也不能無限打
    signed = {"Authorization": "Bearer junk"}
    check("匿名額度用完後，帶登入憑證的仍放行（共用 IP 的機構不誤擋）", door("/auth-status", signed, now=2011.0) is None)
    wide = limit * server.THIN_DOOR_SIGNED_IN_MULTIPLIER
    more = [door("/auth-status", signed, now=2011.1 + i * 0.01) for i in range(wide - 1)]
    check(f"帶登入憑證：放寬額度內 {wide} 次都放行", all(r is None for r in more))
    over = door("/auth-status", signed, now=2015.0)
    check("亂帶一張登入憑證也躲不掉限流（超過放寬額度→429）", over is not None and over[0] == 429)
    server._AI_RATE_HITS.clear()
    for i in range(limit):
        door("/admin/login", signed, now=2500.0 + i * 0.1)
    over = door("/admin/login", signed, now=2510.0)
    check("後台登入帶了登入憑證也不放寬", over is not None and over[0] == 429)
    server._AI_RATE_HITS.clear()
    for i in range(limit):
        door("/auth-status", now=2000.0 + i * 0.1)
    check("帶對通行碼的公開接口不算在上限裡（舊版 App 不受影響）",
          door("/auth-status", {"X-Munea-Key": DOOR}, now=2012.0) is None)
    check("限流各 IP 各算", door("/auth-status", ip="198.51.100.9", now=2013.0) is None)
    check("限流各接口各算", door("/account-bootstrap", now=2014.0) is None)
    check("視窗滑過（60 秒後）自動恢復", door("/auth-status", now=2000.0 + server.AI_RATE_WINDOW + 20) is None)

    os.environ["MUNEA_THIN_DOOR_OPEN_LIMIT_PER_MINUTE"] = "2"
    server._AI_RATE_HITS.clear()
    results = [door("/admin/login", now=3000.0 + i) for i in range(3)]
    check("上限可用環境變數調整", results[0] is None and results[1] is None and results[2] is not None and results[2][0] == 429)
    os.environ.pop("MUNEA_THIN_DOOR_OPEN_LIMIT_PER_MINUTE", None)

    # /apple/notifications：例外照舊——不看通行碼、不限流
    server._AI_RATE_HITS.clear()
    apple = [door("/apple/notifications", now=4000.0 + i * 0.01) for i in range(limit * 3)]
    check("/apple/notifications 不帶任何東西也放行、而且不限流", all(r is None for r in apple))

    # 沒設門＝不啟用
    os.environ.pop("MUNEA_APP_KEY", None)
    check("沒設門→放行(不帶碼)", door("/chat") is None)
    check("沒設門→放行(亂帶碼)", door("/chat", {"X-Munea-Key": "whatever"}) is None)


def post(base, path, headers=None, body=b"{}"):
    req = urllib.request.Request(base + path, data=body, method="POST",
                                 headers={"Content-Type": "application/json", **(headers or {})})
    try:
        with urllib.request.urlopen(req, timeout=20) as resp:
            return resp.status, resp.read(), dict(resp.headers)
    except urllib.error.HTTPError as err:
        return err.code, err.read(), dict(err.headers)


def error_code(raw):
    try:
        error = json.loads(raw or b"{}").get("error")
    except ValueError:
        return None
    return error.get("code") if isinstance(error, dict) else error


def live_checks():
    """真的起一台本機 server：確認 do_POST 第一關接的就是上面那個判定。"""
    os.environ["MUNEA_APP_KEY"] = DOOR
    os.environ["MUNEA_REQUIRE_AUTH"] = "1"                 # 跟正式機一樣：非公開接口要登入
    os.environ["MUNEA_ENABLE_DEV_AUTH_BYPASS"] = "false"
    os.environ["MUNEA_ADMIN_API_TOKEN"] = "thin-door-admin-token"
    os.environ["MUNEA_THIN_DOOR_OPEN_LIMIT_PER_MINUTE"] = "5"
    server._AI_RATE_HITS.clear()
    httpd = ThreadingHTTPServer(("127.0.0.1", 0), server.H)
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    base = f"http://127.0.0.1:{httpd.server_address[1]}"
    try:
        status, raw, _ = post(base, "/family/state")
        check("實打：什麼都不帶→403 app_key_required", status == 403 and error_code(raw) == "app_key_required")

        status, raw, _ = post(base, "/family/state", {"X-Munea-Key": DOOR})
        check("實打：只帶通行碼→過門（被門後的會員驗證擋成 401，不是薄門）",
              status == 401 and error_code(raw) != "app_key_required")

        status, raw, _ = post(base, "/family/state", {"Authorization": "Bearer not-a-real-session"})
        check("實打：只帶登入憑證→過門（假憑證被門後的會員驗證擋成 401）",
              status == 401 and error_code(raw) != "app_key_required")

        status, raw, _ = post(base, "/admin/accounts", {"X-Munea-Admin-Token": "wrong-token"})
        check("實打：帶錯的管理憑證→過門後被管理檢查擋下（不是薄門）",
              status in (401, 403) and error_code(raw) != "app_key_required")

        status, raw, _ = post(base, "/admin/accounts")
        check("實打：後台接口什麼都不帶→薄門 403", status == 403 and error_code(raw) == "app_key_required")

        status, raw, _ = post(base, "/dev/page-capture")
        check("實打：畫面存檔接口什麼都不帶→薄門 403", status == 403 and error_code(raw) == "app_key_required")

        status, raw, _ = post(base, "/auth-status", {"X-Munea-Key": DOOR})
        check("實打：公開接口帶通行碼→通", status == 200)

        statuses = [post(base, "/auth-status")[0] for _ in range(5)]
        check("實打：公開接口不帶通行碼→通（上限內）", all(s == 200 for s in statuses))
        status, raw, headers = post(base, "/auth-status")
        check("實打：公開接口不帶通行碼超過上限→429 + Retry-After",
              status == 429 and error_code(raw) == "rate_limited" and int(headers.get("Retry-After") or 0) >= 1)
        status, _, _ = post(base, "/auth-status", {"X-Munea-Key": DOOR})
        check("實打：被限流時帶對通行碼的舊版 App 照樣通", status == 200)

        status, raw, _ = post(base, "/admin/login", body=b'{"email":"nobody@example.com","password":"x"}')
        check("實打：後台登入不帶通行碼→過門（帳密不對由登入自己回）",
              status == 200 and json.loads(raw).get("ok") is False)

        apple = [post(base, "/apple/notifications", body=b'{"signedPayload":"not-a-jws"}') for _ in range(8)]
        check("實打：/apple/notifications 不帶任何東西→過門（無效簽章回 400）、不被限流",
              all(s == 400 for s, _, _ in apple))
    finally:
        httpd.shutdown()
        server._AI_RATE_HITS.clear()


def source_checks():
    root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    srv = open(os.path.join(root, "engine", "server.py"), encoding="utf-8").read()
    voice = open(os.path.join(root, "engine", "live_voice_server.py"), encoding="utf-8").read()
    post_at = srv.index("    def do_POST(self):")
    door_at = srv.index("thin_door_check(", post_at)
    body_at = srv.index("self._read_json_body()", post_at)
    check("管家腦：薄門在讀請求內容之前就判", post_at < door_at < body_at)
    check("管家腦有薄門(X-Munea-Key)", "X-Munea-Key" in srv and "MUNEA_APP_KEY" in srv)
    check("語音橋有薄門(?key=)", 'MUNEA_APP_KEY' in voice and '_gate' in voice)


def main():
    saved = {name: os.environ.get(name) for name in ENV_NAMES}
    try:
        unit_checks()
        live_checks()
        source_checks()
    finally:
        for name, value in saved.items():
            if value is None:
                os.environ.pop(name, None)
            else:
                os.environ[name] = value

    import test_dev_capture_guard
    FAILS.extend(test_dev_capture_guard.run())

    print()
    if FAILS:
        print(f"❌ {len(FAILS)} 項未過：" + "、".join(FAILS))
        sys.exit(1)
    print("✅ 薄門安全閘全過")


if __name__ == "__main__":
    main()

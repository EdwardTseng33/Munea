# -*- coding: utf-8 -*-
"""開發用畫面存檔接口 /dev/page-capture · 守門（2026-12-17 · 資安檢測 L3）

守的線：這個接口會把請求內容原樣寫進主機硬碟，只給本機開發用。
  - 雲端主機（Cloud Run 一定會帶 K_SERVICE／K_REVISION／K_CONFIGURATION，或
    MUNEA_ENV_NAME 是 production／staging）一律關，開關設了也沒用。
  - 這個判斷「不靠有沒有設通行碼 MUNEA_APP_KEY」：通行碼之後會退場，
    退場那天雲端主機上的這個接口不能跟著打開。
  - 本機也要主動設 MUNEA_ENABLE_DEV_PAGE_CAPTURE=1 才開。

跑法：python engine/test_dev_capture_guard.py（engine/test_thin_door.py 也會順便跑）
"""
import os
import sys

os.environ.setdefault("GEMINI_API_KEY", "dev-capture-guard-test-key")
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import server  # noqa: E402

ENV_NAMES = ("MUNEA_APP_KEY", "MUNEA_ENABLE_DEV_PAGE_CAPTURE", "MUNEA_ENV_NAME",
             "K_SERVICE", "K_REVISION", "K_CONFIGURATION")


def run():
    """跑一輪，回沒過的項目名稱清單。"""
    fails = []

    def check(name, cond):
        print(("  OK  " if cond else " FAIL ") + name)
        if not cond:
            fails.append(name)

    def allowed(**env):
        for name in ENV_NAMES:
            os.environ.pop(name, None)
        os.environ.update(env)
        return server.dev_page_capture_allowed()

    saved = {name: os.environ.get(name) for name in ENV_NAMES}
    try:
        check("本機預設關", allowed() is False)
        check("本機主動開了才開", allowed(MUNEA_ENABLE_DEV_PAGE_CAPTURE="1") is True)
        check("開關只認 1", allowed(MUNEA_ENABLE_DEV_PAGE_CAPTURE="true") is False)
        for marker in ("K_SERVICE", "K_REVISION", "K_CONFIGURATION"):
            check(f"雲端主機（{marker}）就算開關設了、沒設通行碼也是關",
                  allowed(MUNEA_ENABLE_DEV_PAGE_CAPTURE="1", **{marker: "munea-brain"}) is False)
        for env_name in ("production", "staging", "Production", "prod", "stage"):
            check(f"環境名是 {env_name} 就算開關設了、沒設通行碼也是關",
                  allowed(MUNEA_ENABLE_DEV_PAGE_CAPTURE="1", MUNEA_ENV_NAME=env_name) is False)
        check("本機環境名（local）不算雲端", allowed(MUNEA_ENABLE_DEV_PAGE_CAPTURE="1", MUNEA_ENV_NAME="local") is True)
        check("有設通行碼仍然一律關（多一道，不是唯一依據）",
              allowed(MUNEA_ENABLE_DEV_PAGE_CAPTURE="1", MUNEA_APP_KEY="any-non-empty-value") is False)
        check("running_on_cloud_host：本機是 False", (allowed(), server.running_on_cloud_host())[1] is False)
        check("running_on_cloud_host：Cloud Run 是 True",
              (allowed(K_SERVICE="munea-brain"), server.running_on_cloud_host())[1] is True)
    finally:
        for name in ENV_NAMES:
            os.environ.pop(name, None)
        for name, value in saved.items():
            if value is not None:
                os.environ[name] = value

    source = open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "server.py"), encoding="utf-8").read()
    guard_at = source.index("def dev_page_capture_allowed():")
    guard_body = source[guard_at:source.index("\nclass H(", guard_at)]
    cloud_at = guard_body.index("if running_on_cloud_host():")
    check("先看是不是雲端主機，再看別的", cloud_at < guard_body.index('os.environ.get("MUNEA_APP_KEY"'))
    route_at = source.index('elif self.path == "/dev/page-capture":')
    gate_at = source.index("if not dev_page_capture_allowed():", route_at)
    write_at = source.index("os.makedirs(cap_dir", route_at)
    check("接口先過這道門才寫檔", route_at < gate_at < write_at)
    return fails


if __name__ == "__main__":
    failed = run()
    print()
    if failed:
        print(f"❌ {len(failed)} 項未過：" + "、".join(failed))
        sys.exit(1)
    print("✅ 畫面存檔接口守門全過")

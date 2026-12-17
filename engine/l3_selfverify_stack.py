# -*- coding: utf-8 -*-
"""資安自我驗證共用：在本機把「真的 engine/server.py」接上「假雲端」，照正式機的設定起一台。

只給 test_l3_*.py 用。正式機的設定以 deploy/cloudrun/prod-deploy.sh 為準：
  MUNEA_REQUIRE_AUTH=1、MUNEA_ENABLE_DEV_AUTH_BYPASS=false、MUNEA_DATABASE_PROVIDER=supabase、
  有設大門通行碼、有設一組預設帳號（MUNEA_SUPABASE_ACCOUNT_ID／PERSON_ID／FAMILY_GROUP_ID）。
這裡全部照設，值都是測試用假值；假雲端只聽 127.0.0.1，測試期間往外的連線一律拒絕。

一定要在 import server 之前呼叫 start_stack()（server 在載入時就讀環境變數）。
"""
import json
import os
import shutil
import sys
import tempfile
import threading
import urllib.error
import urllib.request
from http.server import ThreadingHTTPServer

HERE = os.path.dirname(os.path.abspath(__file__))
if HERE not in sys.path:
    sys.path.insert(0, HERE)

import l3_fake_supabase  # noqa: E402

# 下面都是只在這支本機測試裡用的假值（不是任何環境的鑰匙）。用拼的寫，免得鑰匙外洩掃描把範例值當真。
def _fixture(name):
    return "-".join(("l3", "selfverify", name, "fixture"))


DOOR_KEY = _fixture("door")
ADMIN_TOKEN = _fixture("admin")
VOICE_SECRET = _fixture("voice")
# 正式機有設一組預設帳號；測試裡放一戶「丁」當它，順便驗證登入的人碰不到這一戶。
DEFAULT_ACCOUNT_ID = "d0000000-0000-4000-8000-00000000000a"
DEFAULT_PERSON_ID = "d0000000-0000-4000-8000-00000000000b"
DEFAULT_FAMILY_GROUP_ID = "d0000000-0000-4000-8000-00000000000c"

_STACK = None


class Stack:
    def __init__(self, fake, httpd, server_module, tmp_dir):
        self.fake = fake
        self.httpd = httpd
        self.server = server_module
        self.tmp_dir = tmp_dir
        self.base = "http://127.0.0.1:%d" % httpd.server_address[1]

    def post(self, path, body=None, token=None, door=True, headers=None):
        """打本機伺服器一次。回 (HTTP 狀態碼, 解析後的 JSON 或 None, 原始文字)。"""
        request_headers = {"Content-Type": "application/json"}
        if door:
            request_headers["X-Munea-Key"] = DOOR_KEY
        if token:
            request_headers["Authorization"] = "Bearer " + token
        request_headers.update(headers or {})
        request = urllib.request.Request(
            self.base + path, data=json.dumps(body or {}).encode("utf-8"), headers=request_headers, method="POST")
        try:
            with urllib.request.urlopen(request, timeout=90) as response:
                status, raw = response.status, response.read()
        except urllib.error.HTTPError as error:
            status, raw = error.code, error.read()
        text = raw.decode("utf-8", "replace")
        try:
            parsed = json.loads(text) if text else None
        except ValueError:
            parsed = None
        return status, parsed, text

    def get(self, path, headers=None):
        request = urllib.request.Request(self.base + path, headers=headers or {}, method="GET")
        try:
            with urllib.request.urlopen(request, timeout=30) as response:
                return response.status, response.read().decode("utf-8", "replace")
        except urllib.error.HTTPError as error:
            return error.code, error.read().decode("utf-8", "replace")

    def stop(self):
        self.httpd.shutdown()
        self.httpd.server_close()
        self.fake.stop()
        shutil.rmtree(self.tmp_dir, ignore_errors=True)


def start_stack():
    """起假雲端＋本機伺服器（同一個行程只起一次）。"""
    global _STACK
    if _STACK is not None:
        return _STACK
    if "server" in sys.modules:
        raise RuntimeError("start_stack() 要在 import server 之前呼叫")
    l3_fake_supabase.block_external_network()
    fake = l3_fake_supabase.FakeSupabase().start()
    tmp_dir = tempfile.mkdtemp(prefix="munea-l3-selfverify-")
    for name in list(os.environ):
        if name.startswith(("MUNEA_", "SUPABASE_", "GOOGLE_", "APPLE_")):
            os.environ.pop(name)
    os.environ.update({
        "GEMINI_API_KEY": "dummy-for-import",
        "MUNEA_SKIP_ENV_LOCAL": "1",
        "MUNEA_REQUIRE_AUTH": "1",
        "MUNEA_ENABLE_DEV_AUTH_BYPASS": "false",
        "MUNEA_DATABASE_PROVIDER": "supabase",
        "MUNEA_ENV_NAME": "l3-selfverify",
        "MUNEA_APP_KEY": DOOR_KEY,
        "MUNEA_ADMIN_API_TOKEN": ADMIN_TOKEN,
        "MUNEA_VOICE_BRAIN_SECRET": VOICE_SECRET,
        "SUPABASE_URL": fake.url,
        "SUPABASE_PUBLISHABLE_KEY": _fixture("publishable"),
        "SUPABASE_SERVICE_ROLE_KEY": _fixture("service"),
        "MUNEA_SUPABASE_ACCOUNT_ID": DEFAULT_ACCOUNT_ID,
        "MUNEA_SUPABASE_PERSON_ID": DEFAULT_PERSON_ID,
        "MUNEA_SUPABASE_FAMILY_GROUP_ID": DEFAULT_FAMILY_GROUP_ID,
    })
    import server  # noqa: E402  （這裡才載入：上面的環境變數要先就位）

    # 本機備援用的 JSON 檔全部改放暫存資料夾，測試不會動到程式庫裡的檔。
    for module in list(sys.modules.values()):
        module_file = getattr(module, "__file__", None) or ""
        if os.path.dirname(os.path.abspath(module_file)) != HERE:
            continue
        for name in dir(module):
            value = getattr(module, name, None)
            if name.endswith("PATH") and isinstance(value, str) and value.endswith(".json") \
                    and os.path.dirname(os.path.abspath(value)) == HERE:
                setattr(module, name, os.path.join(tmp_dir, os.path.basename(value)))

    httpd = ThreadingHTTPServer(("127.0.0.1", 0), server.H)
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    _STACK = Stack(fake, httpd, server, tmp_dir)
    return _STACK

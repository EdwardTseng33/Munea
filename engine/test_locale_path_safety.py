"""守門（2026-12-02）：跟著請求進來的語系值不會被拿去碰不該碰的檔案，也不會撐大快取。

涵蓋三處：
  1) chat_engine 的說明書零件（_persona_text、characters_for）
  2) health_i18n_layer 的衛教疊層（normalize、overlay、resources）
  3) server 的開發用畫面存檔接口：雲端環境（有設大門鑰匙）要當作不存在
只讀檔、不連網。
"""
import builtins
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
os.environ.setdefault("GEMINI_API_KEY", "test-key-not-real")

import chat_engine as eng  # noqa: E402
import health_i18n_layer as layer  # noqa: E402

failures = []


def require(label, condition):
    if condition:
        print("PASS", label)
    else:
        print("FAIL", label)
        failures.append(label)


BAD_LOCALES = ["../../etc/passwd", "..", "en/../../x", "en\\..\\x", "en.txt", "a" * 60, "en us", "日本語", "en\x00", "/abs"]

# ---- 1) 說明書零件 ----
default_core = eng._persona_text("core", eng.DEFAULT_PERSONA_LOCALE)
opened = []
real_open = builtins.open


def spy_open(path, *args, **kwargs):
    opened.append(str(path))
    return real_open(path, *args, **kwargs)


real_exists = os.path.exists


def spy_exists(path):
    opened.append(str(path))          # 「探路」也算：連問都不該問到資料夾外面
    return real_exists(path)


builtins.open = spy_open
os.path.exists = spy_exists
try:
    cache_before = len(eng._PERSONA_CACHE)
    for bad in BAD_LOCALES:
        require(f"persona book falls back to default for odd locale {bad!r}",
                eng._persona_text("core", bad) == default_core)
        require(f"characters fall back to default for odd locale {bad!r}", eng.characters_for(bad) is eng.CHARS)
    for index in range(50):
        eng._persona_text("core", f"zz-{index}")
    require("unknown locales do not grow the persona cache", len(eng._PERSONA_CACHE) == cache_before)
    for bad_kind in ["../core", "core/../../x", "core.zh-TW", ""]:
        try:
            eng._persona_text(bad_kind, "zh-TW")
            require(f"odd book name {bad_kind!r} is refused", False)
        except FileNotFoundError:
            require(f"odd book name {bad_kind!r} is refused", True)

    # ---- 2) 衛教疊層 ----
    for bad in BAD_LOCALES:
        got = layer.normalize(bad)
        require(f"health layer normalizes odd locale {bad!r} to a safe token",
                all(ch.isascii() and (ch.isalnum() or ch == "-") for ch in got) and len(got) <= 24)
        require(f"health overlay returns nothing for odd locale {bad!r}", layer.overlay(bad) is None)
        require(f"health resources are empty for odd locale {bad!r}", layer.resources(bad) == {})
    cache_before = len(layer._cache)
    for index in range(50):
        layer.overlay(f"zz-{index}")
    require("unknown locales do not grow the health overlay cache", len(layer._cache) == cache_before)
    require("known locales still normalize", layer.normalize("ja-JP") == "ja" and layer.normalize("en-US") == "en"
            and layer.normalize("zh-Hant-TW") == layer.DEFAULT_LOCALE and layer.normalize("") == layer.DEFAULT_LOCALE)
    require("unknown but well-formed locale is passed through unchanged", layer.normalize("ko-KR") == "ko-KR")
finally:
    builtins.open = real_open
    os.path.exists = real_exists

persona_root = os.path.realpath(eng.PERSONA_DIR)
layer_root = os.path.realpath(layer.I18N_DIR)
escaped = [p for p in opened
           if not (os.path.realpath(p).startswith(persona_root + os.sep) or os.path.realpath(p).startswith(layer_root + os.sep))]
require("no file outside the persona / health-i18n folders was opened or probed", not escaped)
require("the spy actually saw file access", len(opened) > 10)

# ---- 3) 開發用畫面存檔接口 ----
import server  # noqa: E402

saved = os.environ.pop("MUNEA_APP_KEY", None)
saved_switch = os.environ.pop("MUNEA_ENABLE_DEV_PAGE_CAPTURE", None)
try:
    require("page capture is closed by default, even on a local machine", server.dev_page_capture_allowed() is False)
    os.environ["MUNEA_ENABLE_DEV_PAGE_CAPTURE"] = "1"
    require("page capture opens only when switched on explicitly", server.dev_page_capture_allowed() is True)
    os.environ["MUNEA_APP_KEY"] = "any-non-empty-value"
    require("page capture is closed wherever the app key door is set (cloud), switch or not", server.dev_page_capture_allowed() is False)
finally:
    os.environ.pop("MUNEA_APP_KEY", None)
    os.environ.pop("MUNEA_ENABLE_DEV_PAGE_CAPTURE", None)
    if saved is not None:
        os.environ["MUNEA_APP_KEY"] = saved
    if saved_switch is not None:
        os.environ["MUNEA_ENABLE_DEV_PAGE_CAPTURE"] = saved_switch

# ---- 4) 帳號編號格式：整串比對 ----
import supabase_adapter  # noqa: E402

_good_id = "123e4567-e89b-42d3-a456-426614174000"
require("a well-formed account id is accepted", supabase_adapter.SupabaseAdapter._is_uuid(_good_id) is True)
require("an account id with a trailing newline is rejected", supabase_adapter.SupabaseAdapter._is_uuid(_good_id + chr(10)) is False)

source = open(os.path.join(HERE, "server.py"), encoding="utf-8").read()
route_at = source.index('elif self.path == "/dev/page-capture":')
gate_at = source.index("if not dev_page_capture_allowed():", route_at)
write_at = source.index('os.makedirs(cap_dir', route_at)
require("the gate runs before the route writes anything", route_at < gate_at < write_at)

if failures:
    print(f"\n{len(failures)} check(s) failed")
    sys.exit(1)
print("\nLocale path safety contract PASS")

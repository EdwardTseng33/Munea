#!/usr/bin/env python3
"""Contract tests for the operations console response security policy."""
import io
import os
import sys

os.environ.setdefault("GEMINI_API_KEY", "admin-security-test-key")
sys.path.insert(0, os.path.dirname(__file__))

import server


def response_headers(path, content_type, extra_headers=None):
    handler = server.H.__new__(server.H)
    handler.path = path
    handler.headers = {}
    handler.wfile = io.BytesIO()
    captured = {}
    handler.send_response = lambda code: captured.update({":status": str(code)})
    handler.send_header = lambda name, value: captured.update({name: str(value)})
    handler.end_headers = lambda: None
    handler._send(200, content_type, b"ok", extra_headers=extra_headers)
    return captured


def require(label, condition):
    if not condition:
        raise AssertionError(label)
    print(f"PASS {label}")


admin_html = response_headers("/admin.html?view=overview", "text/html; charset=utf-8")
require("admin HTML cannot be framed", admin_html.get("X-Frame-Options") == "DENY")
require("admin HTML disables MIME sniffing", admin_html.get("X-Content-Type-Options") == "nosniff")
require("admin HTML hides referrer", admin_html.get("Referrer-Policy") == "no-referrer")

csp = admin_html.get("Content-Security-Policy", "")
for directive in (
    "default-src 'none'",
    "base-uri 'none'",
    "frame-ancestors 'none'",
    "form-action 'self'",
    "object-src 'none'",
    "script-src 'self'",
    "connect-src 'self' https://*.run.app https://*.a.run.app",
):
    require(f"admin CSP has {directive}", directive in csp)
require("admin script policy has no unsafe-inline", "script-src 'self' 'unsafe-inline'" not in csp)
require("admin CSP has no unsafe-eval", "'unsafe-eval'" not in csp)

admin_api = response_headers(
    "/admin/usage",
    "application/json; charset=utf-8",
    extra_headers={"Retry-After": "60", "X-Frame-Options": "SAMEORIGIN"},
)
require("admin API keeps functional headers", admin_api.get("Retry-After") == "60")
require("admin API security header cannot be weakened", admin_api.get("X-Frame-Options") == "DENY")
require("admin API has no document CSP", "Content-Security-Policy" not in admin_api)

admin_asset = response_headers("/src/admin.js", "application/javascript; charset=utf-8")
require("admin asset disables MIME sniffing", admin_asset.get("X-Content-Type-Options") == "nosniff")
require("admin asset has no document CSP", "Content-Security-Policy" not in admin_asset)

app_page = response_headers("/index.html", "text/html; charset=utf-8")
require("regular app is outside admin CSP", "Content-Security-Policy" not in app_page)
# 2026-12-22：App 網頁與隱私／條款頁不准被別的網站包進框裡（自己網域的檢查頁可以）；接口回應不是頁面、不帶
require("regular app cannot be framed by other sites", app_page.get("X-Frame-Options") == "SAMEORIGIN")
legal_page = response_headers("/legal/en/privacy.html", "text/html; charset=utf-8")
require("legal page cannot be framed by other sites", legal_page.get("X-Frame-Options") == "SAMEORIGIN")
app_api = response_headers("/health", "application/json; charset=utf-8")
require("app API responses carry no framing header", "X-Frame-Options" not in app_api)

# 機構專區（照護人員版）：防嵌框只能靠標頭；頁面自己的 meta CSP 管其他的，標頭這邊只放 frame-ancestors
org_html = response_headers("/org.html?demo=1", "text/html; charset=utf-8")
require("org portal HTML cannot be framed", org_html.get("X-Frame-Options") == "DENY")
require("org portal HTML disables MIME sniffing", org_html.get("X-Content-Type-Options") == "nosniff")
require("org portal HTML hides referrer", org_html.get("Referrer-Policy") == "no-referrer")
require("org portal HTML header CSP is only frame-ancestors", org_html.get("Content-Security-Policy") == "frame-ancestors 'none'")
for asset, ctype in (("/src/org.js", "application/javascript; charset=utf-8"), ("/src/org.css", "text/css; charset=utf-8")):
    asset_headers = response_headers(asset, ctype)
    require(f"{asset} disables MIME sniffing", asset_headers.get("X-Content-Type-Options") == "nosniff")
    require(f"{asset} cannot be framed", asset_headers.get("X-Frame-Options") == "DENY")
    require(f"{asset} hides referrer", asset_headers.get("Referrer-Policy") == "no-referrer")
    require(f"{asset} has no document CSP", "Content-Security-Policy" not in asset_headers)
with open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "web", "org.html"), encoding="utf-8") as fh:
    org_meta = fh.read()
require("org portal page still carries its own meta CSP", 'http-equiv="Content-Security-Policy"' in org_meta)
require("org portal meta CSP does not rely on frame-ancestors (ignored in meta)", "frame-ancestors" not in org_meta)
# 拿得到同一個檔的寫法（結尾斜線、雙斜線、繞一圈的路徑），標頭也要一樣（#722 信任關卡）
for raw in ("/org.html/", "//org.html", "/src/../org.html", "/./org.html?demo=1"):
    variant = response_headers(raw, "text/html; charset=utf-8")
    require(f"{raw} gets the org portal headers",
            variant.get("X-Frame-Options") == "DENY" and variant.get("Content-Security-Policy") == "frame-ancestors 'none'")
admin_variant = response_headers("/admin.html/", "text/html; charset=utf-8")
require("/admin.html/ still gets the admin CSP",
        "frame-ancestors 'none'" in admin_variant.get("Content-Security-Policy", "") and admin_variant.get("X-Frame-Options") == "DENY")
require("/src/org.js/ disables MIME sniffing", response_headers("/src/org.js/", "application/javascript; charset=utf-8").get("X-Content-Type-Options") == "nosniff")
require("header path normalizes like file serving", server.normalized_request_path("/src/../org.html") == "/org.html"
        and server.normalized_request_path("//org.html") == "/org.html" and server.normalized_request_path("/") == "/")
link_portal = response_headers("/org-portal.html", "text/html; charset=utf-8")
require("link-based org portal is unchanged", "Content-Security-Policy" not in link_portal and link_portal.get("X-Frame-Options") == "SAMEORIGIN")

# 2026-12-02（送測前加固）：每個回應都要帶加密連線與不猜檔案類型這兩條，個別回應不能蓋掉
HSTS = "max-age=31536000; includeSubDomains"
for label, path, ctype in [
    ("app page", "/index.html", "text/html; charset=utf-8"),
    ("app API", "/chat", "application/json; charset=utf-8"),
    ("version", "/version", "application/json; charset=utf-8"),
    ("admin API", "/admin/overview", "application/json; charset=utf-8"),
    ("org portal", "/org.html", "text/html; charset=utf-8"),
    ("static asset", "/src/app.js", "application/javascript; charset=utf-8"),
]:
    got = response_headers(path, ctype)
    require(f"{label} sends HSTS", got.get("Strict-Transport-Security") == HSTS)
    require(f"{label} disables MIME sniffing", got.get("X-Content-Type-Options") == "nosniff")
weakened = response_headers("/chat", "application/json; charset=utf-8",
                            extra_headers={"Strict-Transport-Security": "max-age=0", "X-Content-Type-Options": "sniff"})
require("baseline headers cannot be weakened per response",
        weakened.get("Strict-Transport-Security") == HSTS and weakened.get("X-Content-Type-Options") == "nosniff")


def open_page(path, host):
    handler = server.H.__new__(server.H)
    handler.path = path
    handler.headers = {"Host": host}
    handler.client_address = ("127.0.0.1", 0)
    handler.wfile = io.BytesIO()
    captured = {}
    handler.send_response = lambda code: captured.update({":status": code})
    handler.send_header = lambda name, value: captured.update({name: str(value)})
    handler.end_headers = lambda: None
    handler.do_GET()
    return captured


# 2026-12-22：只打 admin.munea.net 以前會開到 App 首頁；現在帶去後台，其他網域的首頁不受影響
short_address = open_page("/", "admin.munea.net")
require("admin host root opens the console",
        short_address.get(":status") == 302 and short_address.get("Location") == "/admin.html")
for other_host in ("munea-brain-491603544409.asia-east1.run.app", "admin.munea.net.example.com", ""):
    other = open_page("/", other_host)
    require(f"root of {other_host or 'no host'} still serves the app",
            other.get(":status") == 200 and "Location" not in other)
console = open_page("/admin.html", "admin.munea.net")
require("console page itself is not redirected", console.get(":status") == 200 and console.get("X-Frame-Options") == "DENY")


# 2026-12-23：開發用的頁面與內部紀錄檔，在雲端一律當作沒有（web_surface，大腦與語音主機共用）
from unittest import mock

import live_voice_server
import web_surface

CLOUD = {"K_SERVICE": "munea-brain"}
WEB_ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "web")


def brain_status(path):
    return open_page(path, "127.0.0.1").get(":status")


for name in sorted(web_surface.DEVELOPMENT_ONLY_FILES):
    require(f"{name} is a real file (list is not stale)", os.path.isfile(os.path.join(WEB_ROOT, name)))
    require(f"{name} opens on a developer machine", brain_status("/" + name) == 200)
    with mock.patch.dict(os.environ, CLOUD):
        for variant in ("/" + name, "//" + name, "/src/../" + name, "/" + name + "?x=1", "/" + name + "/"):
            require(f"{variant} is 404 on the cloud brain", brain_status(variant) == 404)
        require(f"{name} is 404 on the cloud voice host", live_voice_server._file_response(name).status_code == 404)
with mock.patch.dict(os.environ, CLOUD):
    for path in ("/index.html", "/admin.html", "/org.html", "/org-portal.html", "/privacy.html", "/terms.html",
                 "/support.html", "/src/app.js", "/src/i18n/catalog-manifest.json", "/legal/manifest.json"):
        require(f"{path} is still served on the cloud brain", brain_status(path) == 200)

# 語音主機的開門頁：自己電腦上是試打頁；雲端只回一句「服務在」，上線關卡才過得了
def voice_page(path):
    return live_voice_server.process_request(None, mock.Mock(path=path, headers={}))


require("voice host root is the call test page on a developer machine", b"<html" in voice_page("/").body.lower())
with mock.patch.dict(os.environ, {"K_SERVICE": "munea-voice"}):
    root = voice_page("/")
    require("voice host root answers 200 on the cloud (deploy gate)", root.status_code == 200)
    require("voice host root does not expose the call test page", root.body == b'{"ok":true,"service":"munea-voice"}')
    require("voice host hides the call test page", voice_page("/live-voice-test.html").status_code == 404)
    # 雲端的語音主機只接通話：App、後台、法務頁一律 404（那些頁由大腦給，才有安全標頭）
    for path in ("/app", "/app/", "/app.html", "/admin.html", "/org-portal.html", "/privacy.html",
                 "/src/app.js", "/src/../admin.html", "/chat-test"):
        page = voice_page(path)
        require(f"{path} is 404 on the cloud voice host", page.status_code == 404 and not page.body)
    for path in ("/version", "/healthz"):
        require(f"{path} still answers on the cloud voice host", voice_page(path).status_code == 200)
for path in ("/app", "/admin.html"):
    require(f"{path} still opens from the voice host on a developer machine", voice_page(path).status_code == 200)

# 機構端連結頁：網址參數不能換掉資料來源（別人就能用我們的網域顯示假內容）
with open(os.path.join(WEB_ROOT, "org-portal.html"), encoding="utf-8") as fh:
    portal_page = fh.read()
require("org portal ignores ?api= outside a developer machine",
        portal_page.count('params.get("api")') == 1 and '(onOwnComputer && params.get("api"))' in portal_page)

print("Admin security header contract PASS")

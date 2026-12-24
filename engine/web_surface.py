"""網頁資料夾裡，哪些檔可以給外面的人看。

web/ 同時放了 App 本體與開發用的東西（自我檢查頁、試打頁、翻譯審查紀錄、設定範例）。
開發時在自己電腦上要開得到；放上雲端之後，只剩 App、後台、機構端與法務頁該讓人看到，
其餘一律當作沒有這個檔（404），不透露它存在。

名單給大腦（server.py）用。語音主機（live_voice_server.py）在雲端只接通話，一個網頁檔都不給，
只共用這裡的 on_cloud()。
"""

import os
import posixpath

CLOUD_MARKERS = ("K_SERVICE", "K_REVISION", "K_CONFIGURATION")   # Cloud Run 一定會帶

DEVELOPMENT_ONLY_FILES = frozenset({
    "selftest.html",
    "live-voice-test.html",
    "flashhead-live-test.html",
    "demo-face-local.html",
    "src/auth-config.example.js",
    "src/i18n/review-manifest.json",
    "src/i18n/app-surface-manifest.json",
    "src/i18n/app-surface-copy-manifest.json",
    "src/i18n/app-screen-manifest.json",
})


def on_cloud(environ=None):
    env = os.environ if environ is None else environ
    return any(str(env.get(marker) or "").strip() for marker in CLOUD_MARKERS)


def is_public_file(relative_path, environ=None):
    """relative_path 是相對於 web/ 的路徑；大小寫、反斜線、繞路的寫法都認得出來。"""
    if not on_cloud(environ):
        return True
    clean = posixpath.normpath("/" + str(relative_path or "").replace("\\", "/")).lstrip("/").lower()
    return clean not in DEVELOPMENT_ONLY_FILES

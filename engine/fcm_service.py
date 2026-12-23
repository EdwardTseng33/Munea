"""送通知到安卓手機（Google 的推播服務 FCM，HTTP v1）。跟 apns_service.py 是一對，2026-12-23。

排隊、重送、過期、告警、後台顯示都沿用 apns_service.drain_outbox 那一套，這裡只管「怎麼送給 Google、回來的結果算什麼」。
不用任何鑰匙檔：用這台雲端機器自己的身分向 Google 拿通行證（跟 google_play_store.py 的 metadata 模式同一個做法）。

Google 官方文件：
- projects.messages.send：https://firebase.google.com/docs/reference/fcm/rest/v1/projects.messages/send
- 錯誤代碼：https://firebase.google.com/docs/reference/fcm/rest/v1/ErrorCode
"""

from __future__ import annotations

import json
import os
import time
import urllib.parse
import urllib.request
from datetime import datetime

import notification_service


SEND_URL = "https://fcm.googleapis.com/v1/projects/%s/messages:send"
SCOPE = "https://www.googleapis.com/auth/firebase.messaging"
METADATA_TOKEN_URL = (
    "http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token?"
    + urllib.parse.urlencode({"scopes": SCOPE})
)
# App 端要先建好同名的通知頻道（web/src/notify-android.js），安卓才會從螢幕上方跳出來。
SAFETY_CHANNEL_ID = "munea-safety"
RETRYABLE_STATUS_CODES = {429, 500, 502, 503, 504}


def project_id(env=None):
    """沒設＝這台主機還不送安卓：不去領安卓的通知，讓它留著等設定好。"""
    return str((env or os.environ).get("MUNEA_FCM_PROJECT_ID") or "").strip()


def status(env=None):
    return {"enabled": True, "missing": []} if project_id(env) else {"enabled": False, "missing": ["MUNEA_FCM_PROJECT_ID"]}


def metadata_access_token():
    request = urllib.request.Request(METADATA_TOKEN_URL, headers={"Metadata-Flavor": "Google"})
    with urllib.request.urlopen(request, timeout=5) as response:
        return json.loads(response.read().decode("utf-8"))["access_token"]


def _seconds_left(expires_at, now):
    try:
        return max(0, int(datetime.fromisoformat(str(expires_at).replace("Z", "+00:00")).timestamp() - now))
    except ValueError:
        return None


def build_message(delivery, now=None):
    title, body = notification_service.public_push_copy(delivery)
    event_id = str(delivery.get("event_id") or "")
    android = {
        "priority": "HIGH",
        # tag：同一則重送時蓋掉舊的，不會變成兩則（iPhone 是 apns-collapse-id）
        "notification": {"channel_id": SAFETY_CHANNEL_ID, "tag": event_id, "sound": "default"},
    }
    # 手機沒開機時 Google 會先替我們留著，預設留四週。要跟我們自己的過期時間一致，不然隔天開機才跳出昨天的警訊。
    left = _seconds_left(delivery.get("expires_at"), time.time() if now is None else now) if delivery.get("expires_at") else None
    if left is not None:
        android["ttl"] = "%ds" % left
    return {"message": {
        "token": str(delivery.get("token") or ""),
        "notification": {"title": title, "body": body},
        # Google 規定這裡每一格都要是文字
        "data": {
            "eventId": event_id,
            "eventType": str(delivery.get("event_type") or "notification"),
            "resourceId": str(delivery.get("resource_id") or ""),
            "deepLink": str(delivery.get("deep_link") or "munea://notifications"),
        },
        "android": android,
    }}


def classify_response(status_code, body=None, headers=None):
    """Google 的回應 → 跟 Apple 那邊同一組結果（accepted／invalid_token／failed／suppressed）。"""
    body = body if isinstance(body, dict) else {}
    if status_code == 200:
        return {"status": "accepted", "apnsId": body.get("name")}
    error = body.get("error") if isinstance(body.get("error"), dict) else {}
    details = [item for item in error.get("details") or [] if isinstance(item, dict)]
    code = next((item["errorCode"] for item in details if item.get("errorCode")), None)
    # 他移除了 App 或換了手機。只認這個代碼：光看 404 會把「專案設錯」也當成手機失效，把大家的手機都關掉。
    if code == "UNREGISTERED":
        return {"status": "invalid_token", "errorCode": code}
    # 這兩種多半是我們送錯地方（App 的設定跟主機不是同一個專案、代碼存壞了）
    if code == "SENDER_ID_MISMATCH":
        return {"status": "invalid_token", "errorCode": code}
    bad_fields = {v.get("field") for item in details for v in item.get("fieldViolations") or [] if isinstance(v, dict)}
    if status_code == 400 and ("message.token" in bad_fields or "registration token" in str(error.get("message") or "").lower()):
        return {"status": "invalid_token", "errorCode": "INVALID_TOKEN"}
    code = code or error.get("status") or "HTTP_%s" % status_code
    if status_code == 400:
        return {"status": "suppressed", "errorCode": code}   # 內容格式不對，重送也一樣
    # 其餘都留著重送：Google 忙、我們的權限或專案設定有問題（401／403／404），修好就送得到
    try:
        retry_after = int((headers or {}).get("retry-after") or 0)
    except (TypeError, ValueError):
        retry_after = 0
    return {"status": "failed", "errorCode": code,
            "retryAfterSeconds": retry_after or (60 if status_code in RETRYABLE_STATUS_CODES else 300)}


class FCMSender:
    def __init__(self, project, token_fn=metadata_access_token, client=None):
        self.project = project
        self.token_fn = token_fn
        self.client = client
        self._token = None

    def send(self, delivery):
        if not str(delivery.get("token") or "").strip():
            return {"status": "invalid_token", "errorCode": "push_device_incomplete"}
        if self._token is None:   # 一批只拿一次；主機每分鐘換一個新的 sender，不會用到過期的
            try:
                self._token = self.token_fn()
            except Exception as error:
                return {"status": "failed", "errorCode": "fcm_auth_failed",
                        "errorDetail": type(error).__name__, "retryAfterSeconds": 300}
        import httpx
        client = self.client or httpx.Client(timeout=10.0)
        try:
            response = client.post(SEND_URL % self.project, json=build_message(delivery),
                                   headers={"authorization": "Bearer " + self._token})
            try:
                body = response.json() if response.content else {}
            except ValueError:
                body = {}
            result = classify_response(response.status_code, body, response.headers)
            if result.get("errorCode"):
                error = body.get("error") if isinstance(body, dict) else None
                result["errorDetail"] = str((error or {}).get("message") if isinstance(error, dict) else "")[:500]
            return result
        finally:
            if self.client is None:
                client.close()


class ChannelSender:
    """照每一筆的 channel 交給對的那一條路：apns＝iPhone、fcm＝安卓。沒寫的（資料庫還沒套 037）就是 iPhone。"""

    def __init__(self, senders):
        self.senders = senders

    def send(self, delivery):
        channel = delivery.get("channel") or "apns"
        sender = self.senders.get(channel)
        if sender is None:
            return {"status": "failed", "errorCode": "%s_not_configured" % channel, "retryAfterSeconds": 300}
        return sender.send(delivery)

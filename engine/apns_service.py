"""APNs HTTP/2 sender and durable outbox drain for Munea notifications."""

from __future__ import annotations

import base64
import json
import os
import threading
import time
from dataclasses import dataclass

import notification_service


APNS_PRODUCTION_HOST = "https://api.push.apple.com"
APNS_SANDBOX_HOST = "https://api.sandbox.push.apple.com"
INVALID_TOKEN_REASONS = {"BadDeviceToken", "DeviceTokenNotForTopic", "Unregistered"}
# 403＝我們自己的鑰匙有問題（過期、換了沒更新），不是那支手機的問題：留著重送，不能當成「不用送了」（2026-12-23）
RETRYABLE_STATUS_CODES = {403, 429, 500, 503}
SAFETY_ALERT_AFTER_ATTEMPTS = 3
RETRY_CAP_SECONDS = 7200
# 這兩種多半是我們送錯地方（測試／正式弄混、App 代號不對），不是他換手機：給緊急聯絡人的要告警
MISROUTED_TOKEN_REASONS = {"BadDeviceToken", "DeviceTokenNotForTopic"}


def _b64url(value):
    return base64.urlsafe_b64encode(value).rstrip(b"=").decode("ascii")


def _json_bytes(value):
    return json.dumps(value, ensure_ascii=False, separators=(",", ":")).encode("utf-8")


@dataclass(frozen=True)
class APNSConfig:
    key_id: str
    team_id: str
    private_key: str

    @classmethod
    def from_env(cls, env=None):
        env = env or os.environ
        private_key = (env.get("MUNEA_APNS_PRIVATE_KEY") or "").replace("\\n", "\n").strip()
        private_key_path = (env.get("MUNEA_APNS_PRIVATE_KEY_PATH") or "").strip()
        if not private_key and private_key_path:
            with open(private_key_path, encoding="utf-8") as source:
                private_key = source.read().strip()
        return cls(
            key_id=(env.get("MUNEA_APNS_KEY_ID") or "").strip(),
            team_id=(env.get("MUNEA_APNS_TEAM_ID") or "").strip(),
            private_key=private_key,
        )

    def configured(self):
        return bool(self.key_id and self.team_id and self.private_key)

    def status(self):
        missing = []
        if not self.key_id:
            missing.append("MUNEA_APNS_KEY_ID")
        if not self.team_id:
            missing.append("MUNEA_APNS_TEAM_ID")
        if not self.private_key:
            missing.append("MUNEA_APNS_PRIVATE_KEY or MUNEA_APNS_PRIVATE_KEY_PATH")
        return {"enabled": not missing, "missing": missing}


class APNSTokenProvider:
    def __init__(self, config, clock=time.time):
        self.config = config
        self.clock = clock
        self._lock = threading.Lock()
        self._token = None
        self._issued_at = 0

    def token(self):
        now = int(self.clock())
        with self._lock:
            if self._token and now - self._issued_at < 45 * 60:
                return self._token
            self._token = self._sign(now)
            self._issued_at = now
            return self._token

    def _sign(self, issued_at):
        if not self.config.configured():
            raise RuntimeError("apns_not_configured")
        try:
            from cryptography.hazmat.primitives import hashes, serialization
            from cryptography.hazmat.primitives.asymmetric import ec
            from cryptography.hazmat.primitives.asymmetric.utils import decode_dss_signature
        except ImportError as error:
            raise RuntimeError("apns_crypto_dependency_missing") from error
        header = _b64url(_json_bytes({"alg": "ES256", "kid": self.config.key_id}))
        claims = _b64url(_json_bytes({"iss": self.config.team_id, "iat": issued_at}))
        signing_input = f"{header}.{claims}".encode("ascii")
        key = serialization.load_pem_private_key(self.config.private_key.encode("utf-8"), password=None)
        der_signature = key.sign(signing_input, ec.ECDSA(hashes.SHA256()))
        r, s = decode_dss_signature(der_signature)
        raw_signature = r.to_bytes(32, "big") + s.to_bytes(32, "big")
        return f"{header}.{claims}.{_b64url(raw_signature)}"


def build_payload(delivery):
    delivery = delivery or {}
    metadata = delivery.get("metadata") if isinstance(delivery.get("metadata"), dict) else {}
    copy = notification_service.generic_copy(
        delivery.get("locale") or metadata.get("locale")
    )
    # 鎖屏隱私內建（2026-07-15 Edward 拍板拿掉「鎖定畫面內容」開關）：
    # 推播一律用不含藥名／健康數值／訊息內文的 public 文案，細節只在 App 內看；
    # 不再理會裝置的 showSensitiveContent 旗標。
    sensitivity = delivery.get("sensitivity") or "private"
    if sensitivity == "public":
        title = delivery.get("title") or copy["title"]
        body = delivery.get("body") or copy["body"]
    else:
        title = delivery.get("public_title") or delivery.get("publicTitle") or copy["title"]
        body = delivery.get("public_body") or delivery.get("publicBody") or copy["body"]
    event_type = delivery.get("event_type") or delivery.get("eventType") or "notification"
    event_id = str(delivery.get("event_id") or delivery.get("eventId") or "")
    payload = {
        "aps": {
            "alert": {"title": str(title)[:160], "body": str(body)[:500]},
            "sound": "default",
            "thread-id": str(event_type)[:64],
        },
        "eventId": event_id,
        "eventType": event_type,
        "resourceId": delivery.get("resource_id") or delivery.get("resourceId"),
        "deepLink": delivery.get("deep_link") or delivery.get("deepLink") or "munea://notifications",
    }
    raw = _json_bytes(payload)
    if len(raw) > 4096:
        payload["aps"]["alert"]["body"] = payload["aps"]["alert"]["body"][:180]
        raw = _json_bytes(payload)
    if len(raw) > 4096:
        raise ValueError("apns_payload_too_large")
    return payload


def classify_response(status_code, response_body=None, headers=None):
    response_body = response_body or {}
    headers = headers or {}
    reason = response_body.get("reason") if isinstance(response_body, dict) else None
    apns_id = headers.get("apns-id") or headers.get("Apns-Id")
    if status_code == 200:
        return {"status": "accepted", "apnsId": apns_id}
    if reason in INVALID_TOKEN_REASONS or status_code == 410:
        return {"status": "invalid_token", "apnsId": apns_id, "errorCode": reason or "Unregistered"}
    retry_after = headers.get("retry-after") or headers.get("Retry-After")
    try:
        retry_after = int(retry_after) if retry_after else None
    except (TypeError, ValueError):
        retry_after = None
    if status_code in RETRYABLE_STATUS_CODES:
        return {
            "status": "failed", "apnsId": apns_id,
            "errorCode": reason or f"HTTP_{status_code}",
            "retryAfterSeconds": retry_after or (300 if status_code in (403, 429) else 60),
        }
    return {
        "status": "suppressed", "apnsId": apns_id,
        "errorCode": reason or f"HTTP_{status_code}",
    }


class APNSSender:
    def __init__(self, config=None, client=None):
        self.config = config or APNSConfig.from_env()
        self.tokens = APNSTokenProvider(self.config)
        self.client = client

    def send(self, delivery):
        if not self.config.configured():
            return {"status": "failed", "errorCode": "apns_not_configured", "retryAfterSeconds": 3600}
        try:
            import httpx
        except ImportError as error:
            raise RuntimeError("apns_http2_dependency_missing") from error
        environment = delivery.get("environment") or "production"
        host = APNS_SANDBOX_HOST if environment == "sandbox" else APNS_PRODUCTION_HOST
        token = str(delivery.get("token") or "").strip()
        bundle_id = str(delivery.get("bundle_id") or delivery.get("bundleId") or "").strip()
        if not token or not bundle_id:
            return {"status": "invalid_token", "errorCode": "push_device_incomplete"}
        event_id = str(delivery.get("event_id") or delivery.get("eventId") or "")
        headers = {
            "authorization": f"bearer {self.tokens.token()}",
            "apns-topic": bundle_id,
            "apns-push-type": "alert",
            "apns-priority": "10",
            "apns-collapse-id": event_id[:64],
        }
        owns_client = self.client is None
        client = self.client or httpx.Client(http2=True, timeout=10.0)
        try:
            response = client.post(
                f"{host}/3/device/{token}", headers=headers, content=_json_bytes(build_payload(delivery))
            )
            try:
                body = response.json() if response.content else {}
            except (ValueError, json.JSONDecodeError):
                body = {}
            result = classify_response(response.status_code, body, response.headers)
            if result.get("errorCode"):
                result["errorDetail"] = str(body)[:500]
            return result
        finally:
            if owns_client:
                client.close()


def safety_delivery_problem(delivery, result):
    """給緊急聯絡人的那則是不是「我們送不出去」。回原因或 None。
    手機那邊的事（移除 App、換手機＝Unregistered）不算故障，名單上會顯示他的手機收不到。"""
    if (delivery.get("event_type") or delivery.get("eventType")) != "health_alert":
        return None
    status = result.get("status")
    attempts = int(delivery.get("attempt_count") or delivery.get("attemptCount") or 0)
    if status == "suppressed" or (status == "failed" and attempts >= SAFETY_ALERT_AFTER_ATTEMPTS):
        return result.get("errorCode") or status
    if status == "invalid_token" and result.get("errorCode") in MISROUTED_TOKEN_REASONS:
        return result.get("errorCode")
    return None


def retry_after_seconds(delivery, result):
    """失敗的等愈久再送（資料庫最多給 10 次）：固定等 5 分鐘的話，鑰匙壞掉 50 分鐘就永遠放棄了；這樣撐得到半天。"""
    if result.get("status") != "failed":
        return result.get("retryAfterSeconds")
    attempts = max(1, int(delivery.get("attempt_count") or delivery.get("attemptCount") or 1))
    base = int(result.get("retryAfterSeconds") or 60)
    return max(base, min(RETRY_CAP_SECONDS, base * 2 ** (attempts - 1)))


def drain_outbox(adapter, sender=None, limit=50, push_allowed_fn=None, on_safety_problem=None):
    sender = sender or APNSSender()
    deliveries = adapter.claim_notification_deliveries(limit=limit) or []
    summary = {"claimed": len(deliveries), "accepted": 0, "failed": 0, "invalidToken": 0, "suppressed": 0}
    results = []
    for delivery in deliveries:
        # 通知中心設定（總開關＋分類）：收件人自己關掉的類別，發送前壓下、不出手機。
        # 查不到收件人一律放行（fail-open）——設定功能故障不該讓救命提醒消失。
        if push_allowed_fn is not None:
            try:
                allowed = push_allowed_fn(delivery)
            except Exception:
                allowed = True
            if not allowed:
                adapter.complete_notification_delivery(
                    delivery.get("delivery_id") or delivery.get("deliveryId"),
                    "suppressed", error_code="push_disabled_by_settings")
                summary["suppressed"] += 1
                results.append({"status": "suppressed"})
                continue
        try:
            result = sender.send(delivery)
        except Exception as error:
            result = {
                "status": "failed", "errorCode": type(error).__name__,
                "errorDetail": str(error)[:500], "retryAfterSeconds": 300,
            }
        adapter.complete_notification_delivery(
            delivery.get("delivery_id") or delivery.get("deliveryId"),
            result.get("status") or "failed",
            apns_id=result.get("apnsId"),
            error_code=result.get("errorCode"),
            error_detail=result.get("errorDetail"),
            retry_after_seconds=retry_after_seconds(delivery, result),
        )
        problem = safety_delivery_problem(delivery, result) if on_safety_problem else None
        if problem:
            try:
                on_safety_problem(problem)
            except Exception:  # 告警送不出去，不能連帶讓其他人的通知停下來
                pass
        key = {
            "accepted": "accepted", "failed": "failed",
            "invalid_token": "invalidToken", "suppressed": "suppressed",
        }.get(result.get("status"), "failed")
        summary[key] += 1
        results.append({
            "deliveryId": delivery.get("delivery_id") or delivery.get("deliveryId"),
            "status": result.get("status"),
            "errorCode": result.get("errorCode"),
        })
    return {"ok": True, "summary": summary, "results": results}

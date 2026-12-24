"""Google Play 購買的伺服器端驗證（Android 版內購，2026-12-16）。

跟 apple_store.py 是一對：App 把 Google 給的購買憑證（purchaseToken）送上來，
這裡拿去問 Google Play Developer API「這筆是不是真的、付了沒、是誰買的」，
全部對得上才回一張 VerifiedGooglePurchase，server.py 再用跟 Apple 同一段程式入帳。

規矩（每一條都是「寧可不入帳」）：
- 憑證只從環境變數讀；沒設定就回 google_play_credentials_missing，不放行。
- 商品清單只認 apple_store.PRODUCTS 那一份（兩個商店用同一組商品代號），不另抄一份。
- 只有「已付款」（一次性商品 PURCHASED；訂閱 ACTIVE／寬限期／已取消但還沒到期）才算數，
  付款處理中（PENDING）一律不入帳。
- 購買時 App 會把登入帳號編號放進 obfuscatedAccountId；Google 回來的那格必須等於
  現在登入的人，不一樣或沒有都拒絕——別人的憑證不能拿來替自己入帳。
- purchaseToken 不寫進紀錄檔與帳本，只存它的雜湊（token_id）。

Google 官方文件：
- purchases.subscriptionsv2.get／purchases.productsv2.getproductpurchasev2
- purchases.subscriptions.acknowledge／purchases.products.consume
- orders.get（查實付金額，查不到就留空）
"""

from __future__ import annotations

import base64
import hashlib
import json
import os
import re
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from dataclasses import dataclass, field
from datetime import datetime, timezone

from apple_store import PRODUCTS

PACKAGE_NAME = "net.munea.app"
ANDROID_PUBLISHER_SCOPE = "https://www.googleapis.com/auth/androidpublisher"
TOKEN_URL = "https://oauth2.googleapis.com/token"
API_BASE = "https://androidpublisher.googleapis.com/androidpublisher/v3/applications"
METADATA_TOKEN_URL = (
    "http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token"
)

# 伺服器向 Google 驗證要用的憑證，一律從環境變數來（值放雲端保險箱，不進程式庫）：
#   GOOGLE_PLAY_SERVICE_ACCOUNT_JSON        服務帳號金鑰檔的「整份 JSON 內容」
#   GOOGLE_PLAY_USE_METADATA_CREDENTIALS    設成 true＝不用金鑰檔，改用這台雲端機器自己的身分
#                                           （要先把那個身分的信箱加進 Play Console 使用者）
ENV_SERVICE_ACCOUNT_JSON = "GOOGLE_PLAY_SERVICE_ACCOUNT_JSON"
ENV_USE_METADATA = "GOOGLE_PLAY_USE_METADATA_CREDENTIALS"

PROVIDER = "google_play"
HTTP_TIMEOUT_SECONDS = 10

ENTITLED_SUBSCRIPTION_STATES = {
    "SUBSCRIPTION_STATE_ACTIVE": "active",
    "SUBSCRIPTION_STATE_IN_GRACE_PERIOD": "grace_period",
    # 使用者按了取消、但已付的這一期還沒到期：照樣能用到到期日
    "SUBSCRIPTION_STATE_CANCELED": "active",
}

# App 重送也不會變好的原因（憑證本身有問題）；其餘視為暫時性，App 可以稍後再試。
PERMANENT_ERROR_CODES = frozenset({
    "google_purchase_token_missing",
    "google_purchase_token_invalid",
    "google_product_unknown",
    "google_product_mismatch",
    "google_purchase_not_found",
    "google_purchase_not_purchased",
    "google_subscription_not_active",
    "google_account_id_missing",
    "google_account_id_mismatch",
    "google_purchase_already_consumed",
})


class GooglePlayVerificationError(ValueError):
    def __init__(self, code, detail=None):
        super().__init__(code)
        self.code = code
        self.detail = detail or {}


@dataclass(frozen=True)
class VerifiedGooglePurchase:
    # 前面這幾格的名字刻意跟 VerifiedAppleTransaction 一樣，server.py 的共用入帳才讀得到
    transactionId: str
    originalTransactionId: str
    productId: str
    appAccountToken: str
    environment: str
    kind: str
    points: float
    plan: str
    expiresDate: str | None = None
    purchaseDate: str | None = None
    originalPurchaseDate: str | None = None
    price: int | None = None
    currency: str = ""
    # Google 專有
    orderId: str = ""
    quantity: int = 1
    status: str = "active"
    willRenew: bool | None = None
    acknowledged: bool = False
    consumed: bool = False
    linkedTokenId: str = ""
    purchaseToken: str = field(default="", repr=False)


# 會被放進 Google 網址路徑的值（購買憑證、訂單編號、商品代號）先驗格式：
# 只收這些值本來就會出現的字元，斜線、問號、百分號、空白、控制字元一律不收；之後仍照樣跳脫。
# 主機與前面的路徑是寫死的常數（API_BASE、PACKAGE_NAME），外來值改不到。
_URL_SEGMENT = re.compile(r"[A-Za-z0-9._~:\-]{1,2048}")


def _url_segment(value, error_code):
    text = str(value or "")
    if not _URL_SEGMENT.fullmatch(text):
        raise GooglePlayVerificationError(error_code)
    return urllib.parse.quote(text, safe="")


def purchase_token_id(purchase_token):
    """購買憑證的固定代號：帳本與紀錄只放這個，不放憑證本身。"""
    token = str(purchase_token or "").strip()
    if not token:
        return ""
    return "gp1." + hashlib.sha256(token.encode("utf-8")).hexdigest()


def _truthy(value):
    return str(value or "").strip().lower() in {"1", "true", "yes", "on"}


def _normalize_time(value):
    """Google 的時間是 RFC 3339（小數最多九位）；整理成跟 Apple 那邊一樣的 ...Z 字串。"""
    text = str(value or "").strip()
    if not text:
        return None
    match = re.match(r"^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(\.\d+)?(Z|[+-]\d{2}:\d{2})$", text)
    if not match:
        return None
    fraction = (match.group(2) or "")[:7]
    zone = "+00:00" if match.group(3) == "Z" else match.group(3)
    try:
        parsed = datetime.fromisoformat(match.group(1) + fraction + zone)
    except ValueError:
        return None
    return parsed.astimezone(timezone.utc).isoformat().replace("+00:00", "Z")


def _parse_time(value):
    text = _normalize_time(value)
    if not text:
        return None
    return datetime.fromisoformat(text.replace("Z", "+00:00"))


def _money_to_milli(money):
    """google.type.Money（units＋nanos）→ 千分之一元整數與幣別；格式不對就當作沒有。"""
    if not isinstance(money, dict):
        return None, ""
    currency = str(money.get("currencyCode") or "").strip().upper()
    if len(currency) != 3 or not currency.isalpha():
        return None, ""
    try:
        units = int(money.get("units") or 0)
        nanos = int(money.get("nanos") or 0)
    except (TypeError, ValueError):
        return None, ""
    if units < 0 or nanos < 0:
        return None, ""
    return units * 1000 + nanos // 1_000_000, currency


def _b64url(raw):
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode("ascii")


def _default_transport(method, url, headers=None, body=None, timeout=HTTP_TIMEOUT_SECONDS):
    """回 (HTTP 狀態碼, 解析後的 JSON 或 {})。連不上丟 OSError。"""
    request = urllib.request.Request(url, data=body, method=method, headers=headers or {})
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            status = response.status
            raw = response.read()
    except urllib.error.HTTPError as exc:
        status = exc.code
        raw = exc.read()
    try:
        payload = json.loads(raw.decode("utf-8")) if raw else {}
    except (ValueError, UnicodeDecodeError):
        payload = {}
    return status, payload if isinstance(payload, dict) else {}


class GooglePlayClient:
    """跟 Google Play Developer API 講話的那一層；transport 可以換成假的給測試用。"""

    def __init__(self, transport=None, environ=None, clock=None):
        self._transport = transport or _default_transport
        self._environ = environ if environ is not None else os.environ
        self._clock = clock or time.time
        self._lock = threading.Lock()
        self._access_token = ""
        self._access_token_expires_at = 0.0

    # ── 憑證 ──────────────────────────────────────────────
    def credentials_mode(self):
        if str(self._environ.get(ENV_SERVICE_ACCOUNT_JSON) or "").strip():
            return "service_account_json"
        if _truthy(self._environ.get(ENV_USE_METADATA)):
            return "metadata"
        return ""

    def _service_account_assertion(self):
        raw = str(self._environ.get(ENV_SERVICE_ACCOUNT_JSON) or "").strip()
        try:
            info = json.loads(raw)
            client_email = str(info["client_email"])
            private_key_pem = str(info["private_key"])
            from cryptography.hazmat.primitives import hashes, serialization
            from cryptography.hazmat.primitives.asymmetric import padding

            key = serialization.load_pem_private_key(private_key_pem.encode("utf-8"), password=None)
            now = int(self._clock())
            header = {"alg": "RS256", "typ": "JWT"}
            if info.get("private_key_id"):
                header["kid"] = str(info["private_key_id"])
            claims = {
                "iss": client_email,
                "scope": ANDROID_PUBLISHER_SCOPE,
                "aud": TOKEN_URL,
                "iat": now,
                "exp": now + 3600,
            }
            signing_input = (
                _b64url(json.dumps(header, separators=(",", ":")).encode("utf-8"))
                + "."
                + _b64url(json.dumps(claims, separators=(",", ":")).encode("utf-8"))
            )
            signature = key.sign(signing_input.encode("ascii"), padding.PKCS1v15(), hashes.SHA256())
        except Exception as exc:  # 內容不是合法的金鑰檔：不把內容帶進錯誤訊息
            raise GooglePlayVerificationError(
                "google_play_credentials_invalid", {"errorType": type(exc).__name__}
            ) from None
        return signing_input + "." + _b64url(signature)

    def access_token(self):
        mode = self.credentials_mode()
        if not mode:
            raise GooglePlayVerificationError("google_play_credentials_missing")
        with self._lock:
            if self._access_token and self._clock() < self._access_token_expires_at - 60:
                return self._access_token
            try:
                if mode == "service_account_json":
                    body = urllib.parse.urlencode({
                        "grant_type": "urn:ietf:params:oauth:grant-type:jwt-bearer",
                        "assertion": self._service_account_assertion(),
                    }).encode("ascii")
                    status, payload = self._transport(
                        "POST", TOKEN_URL,
                        headers={"Content-Type": "application/x-www-form-urlencoded"},
                        body=body,
                    )
                else:
                    status, payload = self._transport(
                        "GET",
                        METADATA_TOKEN_URL + "?" + urllib.parse.urlencode({"scopes": ANDROID_PUBLISHER_SCOPE}),
                        headers={"Metadata-Flavor": "Google"},
                    )
            except GooglePlayVerificationError:
                raise
            except Exception as exc:
                raise GooglePlayVerificationError(
                    "google_play_auth_failed", {"errorType": type(exc).__name__}
                ) from None
            token = str(payload.get("access_token") or "")
            if status != 200 or not token:
                raise GooglePlayVerificationError("google_play_auth_failed", {"httpStatus": status})
            try:
                expires_in = float(payload.get("expires_in") or 0)
            except (TypeError, ValueError):
                expires_in = 0.0
            self._access_token = token
            self._access_token_expires_at = self._clock() + max(0.0, expires_in)
            return token

    # ── API ───────────────────────────────────────────────
    def _call(self, method, path, body=None):
        token = self.access_token()
        headers = {"Authorization": "Bearer " + token, "Accept": "application/json"}
        data = None
        if body is not None:
            data = json.dumps(body).encode("utf-8")
            headers["Content-Type"] = "application/json"
        try:
            status, payload = self._transport(method, f"{API_BASE}/{PACKAGE_NAME}/{path}", headers=headers, body=data)
        except Exception as exc:
            raise GooglePlayVerificationError(
                "google_play_api_unavailable", {"errorType": type(exc).__name__}
            ) from None
        if 200 <= status < 300:
            return payload
        if status in (400, 404, 410):
            # 憑證是編的、已作廢、或不屬於這個 App
            raise GooglePlayVerificationError("google_purchase_not_found", {"httpStatus": status})
        if status in (401, 403):
            # 服務帳號沒被加進 Play Console 或權限不夠：是我們的設定問題，不是使用者的
            with self._lock:
                self._access_token = ""
            raise GooglePlayVerificationError("google_play_api_forbidden", {"httpStatus": status})
        raise GooglePlayVerificationError("google_play_api_unavailable", {"httpStatus": status})

    def get_subscription(self, purchase_token):
        return self._call("GET", "purchases/subscriptionsv2/tokens/" + _url_segment(purchase_token, "google_purchase_token_invalid"))

    def get_product(self, purchase_token):
        return self._call("GET", "purchases/productsv2/tokens/" + _url_segment(purchase_token, "google_purchase_token_invalid"))

    def get_order(self, order_id):
        return self._call("GET", "orders/" + _url_segment(order_id, "google_order_id_invalid"))

    def acknowledge_subscription(self, product_id, purchase_token):
        return self._call(
            "POST",
            "purchases/subscriptions/%s/tokens/%s:acknowledge" % (
                _url_segment(product_id, "google_product_unknown"), _url_segment(purchase_token, "google_purchase_token_invalid")),
            body={},
        )

    def consume_product(self, product_id, purchase_token):
        return self._call(
            "POST",
            "purchases/products/%s/tokens/%s:consume" % (
                _url_segment(product_id, "google_product_unknown"), _url_segment(purchase_token, "google_purchase_token_invalid")),
            body={},
        )


_DEFAULT_CLIENT = None
_DEFAULT_CLIENT_LOCK = threading.Lock()


def default_client():
    global _DEFAULT_CLIENT
    with _DEFAULT_CLIENT_LOCK:
        if _DEFAULT_CLIENT is None:
            _DEFAULT_CLIENT = GooglePlayClient()
        return _DEFAULT_CLIENT


def _check_account(obfuscated_account_id, expected_auth_user_id, detail):
    expected = str(expected_auth_user_id or "").strip().lower()
    actual = str(obfuscated_account_id or "").strip().lower()
    if not expected:
        raise GooglePlayVerificationError("google_authenticated_user_missing", detail)
    if not actual:
        raise GooglePlayVerificationError("google_account_id_missing", detail)
    if actual != expected:
        # 只留前 8 碼：夠分辨是不是同一個人，不把完整編號寫進稽核紀錄
        raise GooglePlayVerificationError("google_account_id_mismatch", {
            **detail,
            "purchaseAccountPrefix": actual[:8],
            "authUserPrefix": expected[:8],
        })
    return actual


def _find_order(client, order_id):
    """訂單（實付金額、有沒有退款）：問得到才用，問不到就當空的（不拿牌價去猜）。"""
    if not order_id:
        return {}
    try:
        return client.get_order(order_id) or {}
    except GooglePlayVerificationError:
        return {}


def verify_purchase(purchase_token, product_id, expected_auth_user_id, client=None, now=None):
    """向 Google 查這張購買憑證；全部對得上才回 VerifiedGooglePurchase，否則丟錯。"""
    purchase_token = str(purchase_token or "").strip()
    product_id = str(product_id or "").strip()
    if not purchase_token:
        raise GooglePlayVerificationError("google_purchase_token_missing")
    if not _URL_SEGMENT.fullmatch(purchase_token):
        # 格式不像 Google 發的憑證：不拿去組網址、不呼叫 Google
        raise GooglePlayVerificationError("google_purchase_token_invalid")
    token_id = purchase_token_id(purchase_token)
    detail = {"transactionId": token_id, "productId": product_id[:120]}
    product = PRODUCTS.get(product_id)
    if not product:
        raise GooglePlayVerificationError("google_product_unknown", detail)
    client = client or default_client()
    now = now or datetime.now(timezone.utc)

    try:
        if product["kind"] == "points":
            return _verify_points(client, purchase_token, token_id, product_id, product, expected_auth_user_id, detail)
        return _verify_subscription(client, purchase_token, token_id, product_id, product, expected_auth_user_id, detail, now)
    except GooglePlayVerificationError as exc:
        if not exc.detail.get("transactionId"):
            exc.detail = {**detail, **exc.detail}
        raise


def _verify_points(client, purchase_token, token_id, product_id, product, expected_auth_user_id, detail):
    payload = client.get_product(purchase_token)
    line_items = payload.get("productLineItem") or []
    line = next((item for item in line_items if isinstance(item, dict) and item.get("productId") == product_id), None)
    if not line:
        raise GooglePlayVerificationError("google_product_mismatch", detail)
    state = str((payload.get("purchaseStateContext") or {}).get("purchaseState") or "")
    if state == "PENDING":
        raise GooglePlayVerificationError("google_purchase_pending", detail)
    if state != "PURCHASED":
        raise GooglePlayVerificationError("google_purchase_not_purchased", {**detail, "purchaseState": state[:40]})
    account = _check_account(payload.get("obfuscatedExternalAccountId"), expected_auth_user_id, detail)
    offer = line.get("productOfferDetails") or {}
    try:
        quantity = int(offer.get("quantity") or 1)
    except (TypeError, ValueError):
        quantity = 1
    if quantity < 1 or quantity > 10:
        raise GooglePlayVerificationError("google_purchase_quantity_invalid", detail)
    order_id = str(payload.get("orderId") or "")[:120]
    purchased_at = _normalize_time(payload.get("purchaseCompletionTime"))
    order = _find_order(client, order_id)
    if order.get("state") == "REFUNDED":
        # 退款但沒有一併收回時，購買狀態還是 PURCHASED，要看訂單才知道錢已經退了
        raise GooglePlayVerificationError("google_purchase_not_purchased", {**detail, "purchaseState": "REFUNDED"})
    price, currency = _money_to_milli(order.get("total"))
    return VerifiedGooglePurchase(
        transactionId=token_id,
        originalTransactionId=token_id,
        productId=product_id,
        appAccountToken=account,
        environment="Sandbox" if payload.get("testPurchaseContext") is not None else "Production",
        kind="points",
        points=float(product["points"]) * quantity,
        plan="",
        purchaseDate=purchased_at,
        originalPurchaseDate=purchased_at,
        price=price,
        currency=currency,
        orderId=order_id,
        quantity=quantity,
        acknowledged=str(payload.get("acknowledgementState") or "") == "ACKNOWLEDGEMENT_STATE_ACKNOWLEDGED",
        consumed=str(offer.get("consumptionState") or "") == "CONSUMPTION_STATE_CONSUMED",
        purchaseToken=purchase_token,
    )


def _verify_subscription(client, purchase_token, token_id, product_id, product, expected_auth_user_id, detail, now):
    payload = client.get_subscription(purchase_token)
    line_items = payload.get("lineItems") or []
    line = next((item for item in line_items if isinstance(item, dict) and item.get("productId") == product_id), None)
    if not line:
        raise GooglePlayVerificationError("google_product_mismatch", detail)
    state = str(payload.get("subscriptionState") or "")
    if state == "SUBSCRIPTION_STATE_PENDING":
        raise GooglePlayVerificationError("google_purchase_pending", detail)
    status = ENTITLED_SUBSCRIPTION_STATES.get(state)
    expires = _parse_time(line.get("expiryTime"))
    if not status or not expires or expires <= now:
        raise GooglePlayVerificationError(
            "google_subscription_not_active", {**detail, "subscriptionState": state[:60]}
        )
    account = _check_account(
        (payload.get("externalAccountIdentifiers") or {}).get("obfuscatedExternalAccountId"),
        expected_auth_user_id,
        detail,
    )
    auto_renewing = line.get("autoRenewingPlan")
    will_renew = None
    if isinstance(auto_renewing, dict):
        will_renew = bool(auto_renewing.get("autoRenewEnabled"))
    if state == "SUBSCRIPTION_STATE_CANCELED":
        will_renew = False
    order_id = str(line.get("latestSuccessfulOrderId") or "")[:120]
    price, currency = _money_to_milli(_find_order(client, order_id).get("total"))
    if price is None and isinstance(auto_renewing, dict):
        price, currency = _money_to_milli(auto_renewing.get("recurringPrice"))
    started_at = _normalize_time(payload.get("startTime"))
    return VerifiedGooglePurchase(
        transactionId=token_id,
        originalTransactionId=token_id,
        productId=product_id,
        appAccountToken=account,
        environment="Sandbox" if payload.get("testPurchase") is not None else "Production",
        kind="subscription",
        points=float(product["monthlyPoints"]),
        plan=product["plan"],
        expiresDate=expires.isoformat().replace("+00:00", "Z"),
        purchaseDate=started_at,
        originalPurchaseDate=started_at,
        price=price,
        currency=currency,
        orderId=order_id,
        status=status,
        willRenew=will_renew,
        acknowledged=str(payload.get("acknowledgementState") or "") == "ACKNOWLEDGEMENT_STATE_ACKNOWLEDGED",
        linkedTokenId=purchase_token_id(payload.get("linkedPurchaseToken")),
        purchaseToken=purchase_token,
    )


def finish_purchase(verified, client=None):
    """入帳成功後跟 Google 說「貨給了」：點數包＝消耗、訂閱＝確認。

    三天內沒確認 Google 會自動退款，所以伺服器入帳後先做一次；做不成不算入帳失敗，
    App 那邊還會再做一次（同一件事做兩次沒有副作用）。回 True＝這次確定完成。
    """
    client = client or default_client()
    try:
        if verified.kind == "points":
            if not verified.consumed:
                client.consume_product(verified.productId, verified.purchaseToken)
        elif not verified.acknowledged:
            client.acknowledge_subscription(verified.productId, verified.purchaseToken)
        return True
    except GooglePlayVerificationError:
        return False


def purchase_record(verified):
    """購買紀錄用的那幾格（欄位名跟 purchase_records.normalize_purchase 一致）。"""
    return {
        "store": PROVIDER,
        # 使用者對得到 Google 收據的是訂單編號；沒有訂單編號（例如兌換碼）才用憑證代號
        "transactionId": (verified.orderId or verified.transactionId)[:120],
        "originalTransactionId": verified.originalTransactionId[:120],
        "productId": verified.productId,
        "kind": verified.kind,
        "plan": verified.plan or None,
        "purchasedAt": verified.purchaseDate,
        "expiresAt": verified.expiresDate,
        "priceMilli": verified.price,
        "currency": verified.currency or None,
        "environment": verified.environment,
    }

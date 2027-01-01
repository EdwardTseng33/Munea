#!/usr/bin/env python3
"""Google Play 購買驗證的單元測試：全部用假的 Google 回應，不連網路、不需要任何鑰匙。"""
import base64
import copy
import json
import os
import sys
import unittest
from datetime import datetime, timedelta, timezone
from unittest.mock import patch

os.environ.setdefault("GEMINI_API_KEY", "google-play-store-test-key")
sys.path.insert(0, os.path.dirname(__file__))

import apple_store
import google_play_store as gps
import server


AUTH_USER = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
OTHER_USER = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"
TOKEN = "fake-purchase-token-0001"
TOKEN_ID = gps.purchase_token_id(TOKEN)
POINTS_ID = "net.munea.app.points.200"
PRO_MONTHLY = "net.munea.app.pro.monthly"
NOW = datetime(2026, 12, 16, 8, 0, 0, tzinfo=timezone.utc)


def iso(dt):
    return dt.isoformat().replace("+00:00", "Z")


def product_payload(**overrides):
    payload = {
        "productLineItem": [{
            "productId": POINTS_ID,
            "productOfferDetails": {"quantity": 1, "consumptionState": "CONSUMPTION_STATE_YET_TO_BE_CONSUMED"},
        }],
        "purchaseStateContext": {"purchaseState": "PURCHASED"},
        "testPurchaseContext": {"fopType": "TEST"},
        "orderId": "GPA.0000-0000-0000-00001",
        "obfuscatedExternalAccountId": AUTH_USER,
        "purchaseCompletionTime": "2026-12-16T07:59:00.123456789Z",
        "acknowledgementState": "ACKNOWLEDGEMENT_STATE_PENDING",
    }
    payload.update(overrides)
    return payload


def subscription_payload(**overrides):
    payload = {
        "lineItems": [{
            "productId": PRO_MONTHLY,
            "expiryTime": iso(NOW + timedelta(days=30)),
            "latestSuccessfulOrderId": "GPA.1111-1111-1111-11111",
            "autoRenewingPlan": {
                "autoRenewEnabled": True,
                "recurringPrice": {"currencyCode": "TWD", "units": "123", "nanos": 450000000},
            },
            "offerDetails": {"basePlanId": "monthly"},
        }],
        "startTime": iso(NOW - timedelta(minutes=1)),
        "subscriptionState": "SUBSCRIPTION_STATE_ACTIVE",
        "acknowledgementState": "ACKNOWLEDGEMENT_STATE_PENDING",
        "externalAccountIdentifiers": {"obfuscatedExternalAccountId": AUTH_USER},
        "testPurchase": {},
    }
    payload.update(overrides)
    return payload


class FakeTransport:
    """假的 Google：依網址回預先準備好的內容，並記下每一次呼叫。"""

    def __init__(self, product=None, subscription=None, order=None, status=None, raises=None):
        self.product = product
        self.subscription = subscription
        self.order = order
        self.status = status or {}
        self.raises = raises
        self.calls = []

    def __call__(self, method, url, headers=None, body=None, timeout=None):
        self.calls.append({"method": method, "url": url, "headers": headers or {}, "body": body})
        if url == gps.TOKEN_URL or url.startswith(gps.METADATA_TOKEN_URL):
            if "token" in self.status:
                return self.status["token"], {}
            return 200, {"access_token": "fake-access-token", "expires_in": 3600}
        if self.raises:
            raise self.raises
        for key, code in self.status.items():
            if key != "token" and key in url:
                return code, {}
        if ":consume" in url or ":acknowledge" in url:
            return 200, {}
        if "/purchases/productsv2/tokens/" in url:
            return (200, self.product) if self.product is not None else (404, {})
        if "/purchases/subscriptionsv2/tokens/" in url:
            return (200, self.subscription) if self.subscription is not None else (404, {})
        if "/orders/" in url:
            return (200, self.order) if self.order is not None else (404, {})
        return 404, {}

    def api_calls(self):
        return [c for c in self.calls if c["url"].startswith(gps.API_BASE)]


def client_with(transport, environ=None):
    environ = {gps.ENV_USE_METADATA: "true"} if environ is None else environ
    return gps.GooglePlayClient(transport=transport, environ=environ)


class GooglePlayCredentialTests(unittest.TestCase):
    def test_missing_credentials_fail_closed_before_any_google_call(self):
        transport = FakeTransport(product=product_payload())
        with self.assertRaises(gps.GooglePlayVerificationError) as raised:
            gps.verify_purchase(TOKEN, POINTS_ID, AUTH_USER, client=client_with(transport, environ={}))
        self.assertEqual(str(raised.exception), "google_play_credentials_missing")
        self.assertEqual(transport.calls, [])

    def test_garbage_service_account_json_fails_closed_without_leaking_it(self):
        transport = FakeTransport(product=product_payload())
        environ = {gps.ENV_SERVICE_ACCOUNT_JSON: "not-json-secret-text"}
        with self.assertRaises(gps.GooglePlayVerificationError) as raised:
            gps.verify_purchase(TOKEN, POINTS_ID, AUTH_USER, client=client_with(transport, environ=environ))
        self.assertEqual(str(raised.exception), "google_play_credentials_invalid")
        self.assertNotIn("not-json-secret-text", json.dumps(raised.exception.detail))
        self.assertEqual(transport.calls, [])

    def test_service_account_signs_a_jwt_google_can_verify_and_reuses_the_token(self):
        from cryptography.hazmat.primitives import hashes, serialization
        from cryptography.hazmat.primitives.asymmetric import padding, rsa

        key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
        pem = key.private_bytes(
            serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()
        ).decode("ascii")
        environ = {gps.ENV_SERVICE_ACCOUNT_JSON: json.dumps({
            "client_email": "verifier@example.iam.gserviceaccount.com",
            "private_key": pem,
            "private_key_id": "test-key-id",
        })}
        transport = FakeTransport(product=product_payload())
        client = client_with(transport, environ=environ)
        gps.verify_purchase(TOKEN, POINTS_ID, AUTH_USER, client=client)
        gps.verify_purchase(TOKEN, POINTS_ID, AUTH_USER, client=client)

        token_calls = [c for c in transport.calls if c["url"] == gps.TOKEN_URL]
        self.assertEqual(len(token_calls), 1, "存取權杖沒過期就該重用，不要每筆都重新換")
        form = dict(pair.split("=", 1) for pair in token_calls[0]["body"].decode("ascii").split("&"))
        self.assertEqual(form["grant_type"], "urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Ajwt-bearer")
        header_b64, claims_b64, signature_b64 = form["assertion"].split(".")

        def unb64(text):
            return base64.urlsafe_b64decode(text + "=" * (-len(text) % 4))

        claims = json.loads(unb64(claims_b64))
        self.assertEqual(json.loads(unb64(header_b64))["alg"], "RS256")
        self.assertEqual(claims["iss"], "verifier@example.iam.gserviceaccount.com")
        self.assertEqual(claims["scope"], gps.ANDROID_PUBLISHER_SCOPE)
        self.assertEqual(claims["aud"], gps.TOKEN_URL)
        self.assertEqual(claims["exp"] - claims["iat"], 3600)
        key.public_key().verify(
            unb64(signature_b64), (header_b64 + "." + claims_b64).encode("ascii"),
            padding.PKCS1v15(), hashes.SHA256(),
        )
        for call in transport.api_calls():
            self.assertEqual(call["headers"]["Authorization"], "Bearer fake-access-token")

    def test_token_exchange_failure_is_reported_not_bypassed(self):
        transport = FakeTransport(product=product_payload(), status={"token": 401})
        with self.assertRaises(gps.GooglePlayVerificationError) as raised:
            gps.verify_purchase(TOKEN, POINTS_ID, AUTH_USER, client=client_with(transport))
        self.assertEqual(str(raised.exception), "google_play_auth_failed")
        self.assertEqual(transport.api_calls(), [])


class GooglePlayPointsVerificationTests(unittest.TestCase):
    def verify(self, transport, product_id=POINTS_ID, user=AUTH_USER, token=TOKEN):
        return gps.verify_purchase(token, product_id, user, client=client_with(transport), now=NOW)

    def code(self, transport, **kwargs):
        with self.assertRaises(gps.GooglePlayVerificationError) as raised:
            self.verify(transport, **kwargs)
        return str(raised.exception)

    def test_purchased_points_pack_is_verified(self):
        order = {"total": {"currencyCode": "TWD", "units": "150", "nanos": 0}}
        transport = FakeTransport(product=product_payload(), order=order)
        verified = self.verify(transport)
        self.assertEqual(verified.kind, "points")
        self.assertEqual(verified.points, apple_store.PRODUCTS[POINTS_ID]["points"])
        self.assertEqual(verified.productId, POINTS_ID)
        self.assertEqual(verified.transactionId, TOKEN_ID)
        self.assertEqual(verified.orderId, "GPA.0000-0000-0000-00001")
        self.assertEqual(verified.environment, "Sandbox")
        self.assertEqual(verified.purchaseDate, "2026-12-16T07:59:00.123456Z")
        self.assertEqual((verified.price, verified.currency), (150000, "TWD"))
        self.assertFalse(verified.consumed)
        self.assertIn("/applications/net.munea.app/purchases/productsv2/tokens/" + TOKEN, transport.api_calls()[0]["url"])
        self.assertNotIn(TOKEN, repr(verified), "購買憑證不能跟著物件被印進紀錄檔")
        self.assertNotIn(TOKEN, verified.transactionId)

    def test_price_stays_empty_when_google_does_not_return_the_order(self):
        verified = self.verify(FakeTransport(product=product_payload()))
        self.assertIsNone(verified.price)
        self.assertEqual(verified.currency, "")

    def test_production_purchase_has_no_test_context(self):
        payload = product_payload()
        payload.pop("testPurchaseContext")
        self.assertEqual(self.verify(FakeTransport(product=payload)).environment, "Production")

    def test_pending_payment_is_never_granted(self):
        payload = product_payload(purchaseStateContext={"purchaseState": "PENDING"})
        self.assertEqual(self.code(FakeTransport(product=payload)), "google_purchase_pending")

    def test_cancelled_purchase_is_rejected(self):
        payload = product_payload(purchaseStateContext={"purchaseState": "CANCELLED"})
        self.assertEqual(self.code(FakeTransport(product=payload)), "google_purchase_not_purchased")

    def test_missing_purchase_state_is_rejected(self):
        payload = product_payload()
        payload.pop("purchaseStateContext")
        self.assertEqual(self.code(FakeTransport(product=payload)), "google_purchase_not_purchased")

    def test_purchase_made_by_another_account_is_rejected(self):
        transport = FakeTransport(product=product_payload(obfuscatedExternalAccountId=OTHER_USER))
        with self.assertRaises(gps.GooglePlayVerificationError) as raised:
            self.verify(transport)
        self.assertEqual(str(raised.exception), "google_account_id_mismatch")
        self.assertEqual(raised.exception.detail["purchaseAccountPrefix"], OTHER_USER[:8])
        self.assertNotIn(OTHER_USER, json.dumps(raised.exception.detail))

    def test_purchase_without_account_id_is_rejected(self):
        payload = product_payload()
        payload.pop("obfuscatedExternalAccountId")
        self.assertEqual(self.code(FakeTransport(product=payload)), "google_account_id_missing")

    def test_token_for_a_different_product_is_rejected(self):
        transport = FakeTransport(product=product_payload())
        self.assertEqual(self.code(transport, product_id="net.munea.app.points.1800"), "google_product_mismatch")

    def test_unknown_product_is_rejected_without_calling_google(self):
        transport = FakeTransport(product=product_payload())
        self.assertEqual(self.code(transport, product_id="net.munea.app.points.9999"), "google_product_unknown")
        self.assertEqual(transport.calls, [])

    def test_empty_token_is_rejected_without_calling_google(self):
        transport = FakeTransport(product=product_payload())
        self.assertEqual(self.code(transport, token="  "), "google_purchase_token_missing")
        self.assertEqual(transport.calls, [])

    def test_malformed_token_never_reaches_a_google_url(self):
        for bad in ("abc/../../orders/1", "abc?x=1", "abc%2Fdef", "abc def", "abc#frag", "abc\\def", "a" * 2049, "憑證"):
            transport = FakeTransport(product=product_payload())
            self.assertEqual(self.code(transport, token=bad), "google_purchase_token_invalid", bad[:20])
            self.assertEqual(transport.calls, [], bad[:20])
        self.assertIn("google_purchase_token_invalid", gps.PERMANENT_ERROR_CODES)

    def test_google_error_statuses_map_to_fail_closed_codes(self):
        self.assertEqual(self.code(FakeTransport()), "google_purchase_not_found")
        self.assertEqual(self.code(FakeTransport(product=product_payload(), status={"productsv2": 403})), "google_play_api_forbidden")
        self.assertEqual(self.code(FakeTransport(product=product_payload(), status={"productsv2": 503})), "google_play_api_unavailable")
        self.assertEqual(self.code(FakeTransport(product=product_payload(), raises=OSError("down"))), "google_play_api_unavailable")

    def test_quantity_multiplies_points_and_absurd_quantity_is_rejected(self):
        payload = product_payload()
        payload["productLineItem"][0]["productOfferDetails"]["quantity"] = 2
        self.assertEqual(self.verify(FakeTransport(product=payload)).points, 2 * apple_store.PRODUCTS[POINTS_ID]["points"])
        payload["productLineItem"][0]["productOfferDetails"]["quantity"] = 500
        self.assertEqual(self.code(FakeTransport(product=payload)), "google_purchase_quantity_invalid")


class GooglePlaySubscriptionVerificationTests(unittest.TestCase):
    def verify(self, payload, product_id=PRO_MONTHLY, order=None):
        transport = FakeTransport(subscription=payload, order=order)
        return gps.verify_purchase(TOKEN, product_id, AUTH_USER, client=client_with(transport), now=NOW)

    def code(self, payload, **kwargs):
        with self.assertRaises(gps.GooglePlayVerificationError) as raised:
            self.verify(payload, **kwargs)
        return str(raised.exception)

    def test_active_subscription_is_verified(self):
        verified = self.verify(subscription_payload())
        product = apple_store.PRODUCTS[PRO_MONTHLY]
        self.assertEqual(verified.kind, "subscription")
        self.assertEqual(verified.plan, product["plan"])
        self.assertEqual(verified.points, product["monthlyPoints"])
        self.assertEqual(verified.expiresDate, iso(NOW + timedelta(days=30)))
        self.assertEqual(verified.status, "active")
        self.assertTrue(verified.willRenew)
        self.assertFalse(verified.acknowledged)
        self.assertEqual(verified.orderId, "GPA.1111-1111-1111-11111")
        # 訂單查不到時退回 Google 回的續訂價
        self.assertEqual((verified.price, verified.currency), (123450, "TWD"))

    def test_order_total_wins_over_recurring_price(self):
        verified = self.verify(subscription_payload(), order={"total": {"currencyCode": "TWD", "units": "99", "nanos": 0}})
        self.assertEqual((verified.price, verified.currency), (99000, "TWD"))

    def test_grace_period_keeps_access(self):
        self.assertEqual(self.verify(subscription_payload(subscriptionState="SUBSCRIPTION_STATE_IN_GRACE_PERIOD")).status, "grace_period")

    def test_cancelled_but_unexpired_keeps_access_without_renewal(self):
        verified = self.verify(subscription_payload(subscriptionState="SUBSCRIPTION_STATE_CANCELED"))
        self.assertEqual(verified.status, "active")
        self.assertFalse(verified.willRenew)

    def test_states_without_entitlement_are_rejected(self):
        for state in ("SUBSCRIPTION_STATE_EXPIRED", "SUBSCRIPTION_STATE_ON_HOLD", "SUBSCRIPTION_STATE_PAUSED",
                      "SUBSCRIPTION_STATE_PENDING_PURCHASE_CANCELED", "SUBSCRIPTION_STATE_UNSPECIFIED", ""):
            self.assertEqual(self.code(subscription_payload(subscriptionState=state)), "google_subscription_not_active", state)
        self.assertEqual(self.code(subscription_payload(subscriptionState="SUBSCRIPTION_STATE_PENDING")), "google_purchase_pending")

    def test_expiry_in_the_past_is_rejected_even_if_state_says_active(self):
        payload = subscription_payload()
        payload["lineItems"][0]["expiryTime"] = iso(NOW - timedelta(seconds=1))
        self.assertEqual(self.code(payload), "google_subscription_not_active")
        payload["lineItems"][0].pop("expiryTime")
        self.assertEqual(self.code(payload), "google_subscription_not_active")

    def test_subscription_of_another_account_or_product_is_rejected(self):
        payload = subscription_payload(externalAccountIdentifiers={"obfuscatedExternalAccountId": OTHER_USER})
        self.assertEqual(self.code(payload), "google_account_id_mismatch")
        self.assertEqual(self.code(subscription_payload(externalAccountIdentifiers={})), "google_account_id_missing")
        self.assertEqual(self.code(subscription_payload(), product_id="net.munea.app.plus.monthly"), "google_product_mismatch")


class GooglePlayFinishTests(unittest.TestCase):
    def test_points_are_consumed_and_subscriptions_acknowledged(self):
        transport = FakeTransport(product=product_payload(), subscription=subscription_payload())
        client = client_with(transport)
        points = gps.verify_purchase(TOKEN, POINTS_ID, AUTH_USER, client=client, now=NOW)
        subscription = gps.verify_purchase(TOKEN, PRO_MONTHLY, AUTH_USER, client=client, now=NOW)
        self.assertTrue(gps.finish_purchase(points, client=client))
        self.assertTrue(gps.finish_purchase(subscription, client=client))
        posts = [c["url"] for c in transport.api_calls() if c["method"] == "POST"]
        self.assertEqual(len(posts), 2)
        self.assertTrue(posts[0].endswith(f"/purchases/products/{POINTS_ID}/tokens/{TOKEN}:consume"))
        self.assertTrue(posts[1].endswith(f"/purchases/subscriptions/{PRO_MONTHLY}/tokens/{TOKEN}:acknowledge"))

    def test_already_finished_purchases_are_not_sent_again(self):
        payload = subscription_payload(acknowledgementState="ACKNOWLEDGEMENT_STATE_ACKNOWLEDGED")
        transport = FakeTransport(subscription=payload)
        client = client_with(transport)
        verified = gps.verify_purchase(TOKEN, PRO_MONTHLY, AUTH_USER, client=client, now=NOW)
        self.assertTrue(gps.finish_purchase(verified, client=client))
        self.assertEqual([c for c in transport.api_calls() if c["method"] == "POST"], [])

    def test_finish_failure_is_reported_not_raised(self):
        transport = FakeTransport(product=product_payload(), status={":consume": 500})
        client = client_with(transport)
        verified = gps.verify_purchase(TOKEN, POINTS_ID, AUTH_USER, client=client, now=NOW)
        self.assertFalse(gps.finish_purchase(verified, client=client))


class MemoryStores:
    """把 server 的點數帳與方案存檔換成記憶體版，才能用真的入帳程式跑。"""

    def __init__(self):
        self.credits = server.normalize_credits_store({})
        self.billing = server.normalize_billing_store({})

    def patches(self):
        def save_credits(value):
            self.credits = server.normalize_credits_store(value)
            return self.credits

        def save_billing(value, reconcile=True):
            self.billing = server.normalize_billing_store(value)
            return copy.deepcopy(self.billing)

        return [
            patch.object(server, "load_credits_store", side_effect=lambda: self.credits),
            patch.object(server, "save_credits_store", side_effect=save_credits),
            patch.object(server, "load_billing_store", side_effect=lambda: copy.deepcopy(self.billing)),
            patch.object(server, "save_billing_store", side_effect=save_billing),
            patch.object(server, "append_audit_event", return_value={}),
        ]


class GoogleTransactionResponseTests(unittest.TestCase):
    AUTH_GATE = {"auth": {"authUserId": AUTH_USER}}

    def run_with(self, transport, body, stores=None, environ=None, auth_gate=None):
        stores = stores or MemoryStores()
        client = client_with(transport, environ=environ)
        audits = []
        patches = stores.patches()[:-1] + [
            patch.object(server, "append_audit_event", side_effect=lambda event: audits.append(event) or {}),
            patch.object(gps, "default_client", return_value=client),
        ]
        for item in patches:
            item.start()
        try:
            response = server.google_transaction_response(body, auth_gate=auth_gate or self.AUTH_GATE)
        finally:
            for item in patches:
                item.stop()
        return response, stores, audits

    def points_body(self):
        return {"platform": "android", "purchaseToken": TOKEN, "productId": POINTS_ID}

    def subscription_payload_now(self, **overrides):
        now = datetime.now(timezone.utc)
        payload = subscription_payload(**overrides)
        payload["lineItems"][0]["expiryTime"] = iso(now + timedelta(days=30))
        payload["startTime"] = iso(now - timedelta(minutes=1))
        return payload

    def test_route_is_wired_and_requires_a_signed_in_user(self):
        with open(os.path.join(os.path.dirname(__file__), "server.py"), encoding="utf-8") as handle:
            source = handle.read()
        self.assertIn('elif self.path == "/google/transaction":', source)
        self.assertIn("google_transaction_response(data, auth_gate=auth_gate)", source)
        self.assertNotIn("/google/transaction", server.PUBLIC_POST_PATHS)
        self.assertNotIn("/google/transaction", server.PRIVILEGED_BILLING_POST_PATHS)
        with patch.dict(os.environ, {"MUNEA_REQUIRE_AUTH": "true"}):
            self.assertTrue(server.auth_required_for_request("/google/transaction", {}))

    def test_missing_google_credentials_never_grant(self):
        transport = FakeTransport(product=product_payload())
        response, stores, audits = self.run_with(transport, self.points_body(), environ={})
        self.assertFalse(response["ok"])
        self.assertFalse(response["verified"])
        self.assertEqual(response["error"]["code"], "google_play_credentials_missing")
        self.assertTrue(response["retryable"])
        self.assertEqual(stores.credits["transactions"], [])
        self.assertEqual(audits[0]["eventType"], "google_transaction_rejected")

    def test_points_purchase_is_granted_once_then_replayed(self):
        order = {"total": {"currencyCode": "TWD", "units": "150", "nanos": 0}}
        transport = FakeTransport(product=product_payload(), order=order)
        response, stores, audits = self.run_with(transport, self.points_body())
        self.assertTrue(response["ok"])
        self.assertTrue(response["verified"])
        self.assertFalse(response["idempotentReplay"])
        self.assertTrue(response["storeFinished"])
        self.assertEqual(response["walletSummary"]["purchased"], 100)
        grants = [tx for tx in stores.credits["transactions"] if tx["type"] == "grant"]
        self.assertEqual(len(grants), 1)
        tx = grants[0]
        self.assertEqual(tx["idempotencyKey"], "google:" + TOKEN_ID)
        self.assertEqual(tx["provider"], "google_play")
        self.assertEqual(tx["providerTransactionId"], "GPA.0000-0000-0000-00001")
        self.assertEqual(tx["walletType"], "purchased")
        self.assertEqual(tx["amount"], 100)
        # 資料庫 credit_transactions.source 有白名單：寫白名單外的值會存不進雲端
        self.assertIn(tx["source"], {"included_monthly", "apple_iap", "revenuecat", "promo",
                                     "admin_adjustment", "refund_reversal", "b2b_contract", "system"})
        self.assertNotIn(TOKEN, json.dumps(stores.credits), "購買憑證不能寫進帳本")
        self.assertNotIn(TOKEN, json.dumps(audits), "購買憑證不能寫進稽核紀錄")
        # 入帳後才向 Google 消耗
        urls = [c["url"] for c in transport.api_calls()]
        self.assertTrue(urls[-1].endswith(":consume"))

        # 同一張憑證重送（Google 那邊已標成消耗）：回「已入過」，餘額不變
        consumed = product_payload()
        consumed["productLineItem"][0]["productOfferDetails"]["consumptionState"] = "CONSUMPTION_STATE_CONSUMED"
        replay, stores, _ = self.run_with(FakeTransport(product=consumed), self.points_body(), stores=stores)
        self.assertTrue(replay["ok"])
        self.assertTrue(replay["idempotentReplay"])
        self.assertEqual(replay["walletSummary"]["purchased"], 100)
        self.assertEqual(len([tx for tx in stores.credits["transactions"] if tx["type"] == "grant"]), 1)

    def test_purchase_record_fields_are_passed_to_the_ledger_grant(self):
        order = {"total": {"currencyCode": "TWD", "units": "150", "nanos": 0}}
        captured = {}

        def fake_grant(data):
            captured.update(data)
            return {"ok": True, "walletSummary": {"purchased": 100}}

        with patch.object(server, "credits_grant_response", side_effect=fake_grant):
            self.run_with(FakeTransport(product=product_payload(), order=order), self.points_body())
        self.assertEqual(captured["purchase"], {
            "store": "google_play",
            "transactionId": "GPA.0000-0000-0000-00001",
            "originalTransactionId": TOKEN_ID,
            "productId": POINTS_ID,
            "kind": "points",
            "plan": None,
            "purchasedAt": "2026-12-16T07:59:00.123456Z",
            "expiresAt": None,
            "priceMilli": 150000,
            "currency": "TWD",
            "environment": "Sandbox",
        })

    def test_refunded_points_order_is_never_credited(self):
        """退款沒有一併收回時，Google 的購買狀態仍是「已購買」，訂單才寫著已退款。"""
        order = {"state": "REFUNDED", "total": {"currencyCode": "TWD", "units": "150", "nanos": 0}}
        response, stores, _ = self.run_with(FakeTransport(product=product_payload(), order=order), self.points_body())
        self.assertFalse(response["ok"])
        self.assertEqual(response["error"]["code"], "google_purchase_not_purchased")
        self.assertEqual(stores.credits["transactions"], [])

    def test_refunded_subscription_token_does_not_revive_the_plan(self):
        """每次重送都當場問 Google：收回的訂閱狀態是 EXPIRED，舊憑證開不了通。"""
        body = {"platform": "android", "purchaseToken": TOKEN, "productId": PRO_MONTHLY}
        response, stores, _ = self.run_with(FakeTransport(subscription=self.subscription_payload_now()), body)
        self.assertTrue(response["ok"])
        stores.billing = server.normalize_billing_store(server.expire_billing_store(stores.billing, "revoked"))
        revoked = self.subscription_payload_now(subscriptionState="SUBSCRIPTION_STATE_EXPIRED")
        response, stores, _ = self.run_with(FakeTransport(subscription=revoked), body, stores=stores)
        self.assertFalse(response["ok"])
        self.assertEqual(response["error"]["code"], "google_subscription_not_active")
        self.assertEqual(stores.billing["activePlan"], "free")

    def test_consumed_token_unknown_to_our_ledger_is_rejected(self):
        consumed = product_payload()
        consumed["productLineItem"][0]["productOfferDetails"]["consumptionState"] = "CONSUMPTION_STATE_CONSUMED"
        response, stores, _ = self.run_with(FakeTransport(product=consumed), self.points_body())
        self.assertFalse(response["ok"])
        self.assertEqual(response["error"]["code"], "google_purchase_already_consumed")
        self.assertFalse(response["retryable"])
        self.assertEqual(stores.credits["transactions"], [])

    def test_pending_and_foreign_purchases_do_not_touch_the_ledger_or_google(self):
        cases = [
            (product_payload(purchaseStateContext={"purchaseState": "PENDING"}), "google_purchase_pending", True),
            (product_payload(obfuscatedExternalAccountId=OTHER_USER), "google_account_id_mismatch", False),
        ]
        for payload, code, retryable in cases:
            transport = FakeTransport(product=payload)
            response, stores, _ = self.run_with(transport, self.points_body())
            self.assertFalse(response["ok"], code)
            self.assertEqual(response["error"]["code"], code)
            self.assertEqual(response["retryable"], retryable)
            self.assertEqual(stores.credits["transactions"], [])
            self.assertEqual([c for c in transport.api_calls() if c["method"] == "POST"], [], "沒入帳就不能消耗或確認")

    def test_failed_grant_is_never_acknowledged_to_google(self):
        transport = FakeTransport(product=product_payload())
        with patch.object(server, "credits_grant_response", return_value={"ok": False, "error": {"code": "invalid_credit_amount"}}):
            response, _, _ = self.run_with(transport, self.points_body())
        self.assertFalse(response["ok"])
        self.assertFalse(response["storeFinished"])
        self.assertEqual([c for c in transport.api_calls() if c["method"] == "POST"], [])

    def test_subscription_activates_plan_and_survives_resync_and_balance_checks(self):
        body = {"platform": "android", "purchaseToken": TOKEN, "productId": PRO_MONTHLY}
        transport = FakeTransport(subscription=self.subscription_payload_now())
        response, stores, _ = self.run_with(transport, body)
        self.assertTrue(response["ok"])
        billing = response["billing"]
        self.assertEqual(billing["platform"], "android")
        self.assertEqual(billing["provider"], "google_play")
        self.assertEqual(billing["activePlan"], "pro")
        self.assertEqual(billing["subscription"]["status"], "active")
        self.assertEqual(billing["subscription"]["productId"], PRO_MONTHLY)
        self.assertEqual(billing["subscription"]["originalTransactionId"], TOKEN_ID)
        self.assertTrue(billing["subscription"]["willRenew"])
        self.assertEqual(billing["entitlements"]["familyMembersMax"], 12)
        self.assertEqual(response["walletSummary"]["includedMonthly"], 200)
        self.assertTrue(transport.api_calls()[-1]["url"].endswith(":acknowledge"))
        grant = [tx for tx in stores.credits["transactions"] if tx["type"] == "grant"][0]
        self.assertTrue(grant["idempotencyKey"].startswith(f"subscription-allowance:{TOKEN_ID}:"))
        self.assertLessEqual(len(grant["idempotencyKey"]), 160)

        # 用掉 50 分鐘後，App 重新對帳（每次開啟都會做）與查餘額都不能把分鐘補回滿的
        wallet = next(w for w in stores.credits["wallets"] if w["type"] == "included_monthly" and w["status"] == "active")
        wallet["balance"] = 150
        acknowledged = self.subscription_payload_now(acknowledgementState="ACKNOWLEDGEMENT_STATE_ACKNOWLEDGED")
        resync, stores, _ = self.run_with(FakeTransport(subscription=acknowledged), body, stores=stores)
        self.assertTrue(resync["ok"])
        self.assertTrue(resync["idempotentReplay"])
        self.assertEqual(resync["walletSummary"]["includedMonthly"], 150)
        patches = stores.patches()
        for item in patches:
            item.start()
        try:
            again = server.ensure_current_monthly_allowance()
        finally:
            for item in patches:
                item.stop()
        self.assertTrue(again["idempotentReplay"])
        self.assertEqual(again["walletSummary"]["includedMonthly"], 150)

    def test_apple_and_google_share_the_same_entitlement_rules(self):
        expires = iso(datetime.now(timezone.utc) + timedelta(days=30))
        for product_id in ("net.munea.app.plus.monthly", "net.munea.app.pro.yearly"):
            product = apple_store.PRODUCTS[product_id]
            apple_verified = apple_store.VerifiedAppleTransaction(
                transactionId="200000000000001", originalTransactionId="200000000000001",
                productId=product_id, appAccountToken=AUTH_USER, environment="Sandbox",
                kind="subscription", points=product["monthlyPoints"], plan=product["plan"],
                expiresDate=expires, purchaseDate=iso(datetime.now(timezone.utc)),
                originalPurchaseDate=iso(datetime.now(timezone.utc)),
            )
            apple_stores = MemoryStores()
            patches = apple_stores.patches() + [patch.object(server.apple_store, "verify_transaction", return_value=apple_verified)]
            for item in patches:
                item.start()
            try:
                apple_response = server.apple_transaction_response({"signedTransaction": "a.b.c"}, auth_gate=self.AUTH_GATE)
            finally:
                for item in patches:
                    item.stop()

            payload = self.subscription_payload_now()
            payload["lineItems"][0]["productId"] = product_id
            google_response, _, _ = self.run_with(
                FakeTransport(subscription=payload),
                {"purchaseToken": TOKEN, "productId": product_id},
            )
            self.assertTrue(apple_response["ok"] and google_response["ok"])
            apple_billing, google_billing = apple_response["billing"], google_response["billing"]
            self.assertEqual(apple_billing["activePlan"], google_billing["activePlan"])
            ignore = {"monthlyCreditAnchorAt"}
            self.assertEqual(
                {k: v for k, v in apple_billing["entitlements"].items() if k not in ignore},
                {k: v for k, v in google_billing["entitlements"].items() if k not in ignore},
            )
            self.assertEqual(apple_response["walletSummary"]["includedMonthly"], google_response["walletSummary"]["includedMonthly"])
            self.assertEqual((apple_billing["platform"], google_billing["platform"]), ("ios", "android"))

    def test_expired_subscription_token_does_not_change_the_plan(self):
        payload = self.subscription_payload_now(subscriptionState="SUBSCRIPTION_STATE_EXPIRED")
        response, stores, _ = self.run_with(
            FakeTransport(subscription=payload), {"purchaseToken": TOKEN, "productId": PRO_MONTHLY})
        self.assertFalse(response["ok"])
        self.assertEqual(response["error"]["code"], "google_subscription_not_active")
        self.assertEqual(stores.billing["activePlan"], "free")
        self.assertEqual(stores.credits["transactions"], [])


if __name__ == "__main__":
    unittest.main()

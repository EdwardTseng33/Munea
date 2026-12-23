#!/usr/bin/env python3
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(__file__))

import apns_service  # noqa: E402
import fcm_service  # noqa: E402


class FakeAdapter:
    def __init__(self, deliveries):
        self.deliveries = deliveries
        self.completed = []

    def claim_notification_deliveries(self, limit=50):
        return self.deliveries[:limit]

    def complete_notification_delivery(self, delivery_id, status, **kwargs):
        self.completed.append((delivery_id, status, kwargs))


class FakeSender:
    def __init__(self, results):
        self.results = list(results)

    def send(self, _delivery):
        return self.results.pop(0)


class APNSServiceTests(unittest.TestCase):
    def delivery(self, **overrides):
        base = {
            "delivery_id": "delivery-1",
            "event_id": "event-1",
            "event_type": "medication_due",
            "resource_id": "dose-1",
            "title": "晚餐後要吃降血壓藥",
            "body": "請服用 1 顆降血壓藥。",
            "public_title": "沐寧提醒",
            "public_body": "你的健康提醒到了，解鎖後查看。",
            "sensitivity": "health_sensitive",
            "deep_link": "munea://medications/dose-1",
            "show_sensitive_content": False,
        }
        return {**base, **overrides}

    def test_sensitive_details_are_hidden_by_default(self):
        payload = apns_service.build_payload(self.delivery())
        alert = payload["aps"]["alert"]
        self.assertEqual(alert["title"], "沐寧提醒")
        self.assertNotIn("降血壓藥", alert["body"])
        self.assertEqual(payload["deepLink"], "munea://medications/dose-1")

    def test_sensitive_opt_in_flag_is_ignored(self):
        # 2026-07-15 Edward 拍板拿掉「鎖定畫面內容」開關：推播一律通用文案、
        # 藥名/健康細節只在 App 內看；就算舊裝置還帶著 opt-in 旗標也不理會。
        payload = apns_service.build_payload(self.delivery(show_sensitive_content=True))
        alert = payload["aps"]["alert"]
        self.assertNotIn("降血壓藥", alert["title"] + alert["body"])
        self.assertEqual(alert["title"], "沐寧提醒")

    def test_missing_copy_uses_delivery_locale_without_exposing_health_details(self):
        payload = apns_service.build_payload({
            "event_id": "event-es",
            "event_type": "health_alert",
            "sensitivity": "health_sensitive",
            "metadata": {"locale": "es-MX"},
        })
        alert = payload["aps"]["alert"]
        self.assertEqual(alert["title"], "Recordatorio de Munea")
        self.assertIn("Desbloquea", alert["body"])

    def test_apns_response_classification(self):
        self.assertEqual(apns_service.classify_response(200, {}, {"apns-id": "abc"})["status"], "accepted")
        self.assertEqual(apns_service.classify_response(410, {"reason": "Unregistered"})["status"], "invalid_token")
        retry = apns_service.classify_response(429, {"reason": "TooManyRequests"}, {"retry-after": "120"})
        self.assertEqual(retry["status"], "failed")
        self.assertEqual(retry["retryAfterSeconds"], 120)
        # 403＝我們的鑰匙有問題：留著重送，不能當成「不用送了」（2026-12-23）
        self.assertEqual(apns_service.classify_response(403, {"reason": "InvalidProviderToken"})["status"], "failed")
        self.assertEqual(apns_service.classify_response(400, {"reason": "BadTopic"})["status"], "suppressed")

    def test_undelivered_safety_push_is_reported_and_others_are_not(self):
        """給緊急聯絡人的那則送不出去要有人知道；手機那邊的事（移除 App）與別種通知不算故障。"""
        adapter = FakeAdapter([
            self.delivery(delivery_id="d1", event_type="health_alert", attempt_count=1),
            self.delivery(delivery_id="d2", event_type="health_alert", attempt_count=3),
            self.delivery(delivery_id="d3", event_type="health_alert", attempt_count=1),
            self.delivery(delivery_id="d4", event_type="health_alert", attempt_count=1),
            self.delivery(delivery_id="d5", event_type="family_relay", attempt_count=5),
            self.delivery(delivery_id="d6", event_type="health_alert", attempt_count=1),
        ])
        sender = FakeSender([
            {"status": "failed", "errorCode": "ServiceUnavailable"},      # 第一次失敗：還會重送，先不吵
            {"status": "failed", "errorCode": "InvalidProviderToken"},    # 第三次還失敗：報
            {"status": "suppressed", "errorCode": "BadTopic"},            # 不會再送了：立刻報
            {"status": "invalid_token", "errorCode": "Unregistered"},     # 他移除了 App
            {"status": "failed", "errorCode": "ServiceUnavailable"},      # 不是安全通知
            {"status": "invalid_token", "errorCode": "BadDeviceToken"},   # 多半是我們送錯地方：報
        ])
        problems = []

        def report(reason):
            problems.append(reason)
            raise RuntimeError("alert channel down")                       # 告警送不出去也不能卡住後面的人
        result = apns_service.drain_outbox(adapter, sender=sender, on_safety_problem=report)
        self.assertEqual(problems, ["InvalidProviderToken", "BadTopic", "BadDeviceToken"])
        self.assertEqual(result["summary"]["claimed"], 6)
        self.assertEqual(len(adapter.completed), 6)

    def test_retries_back_off_long_enough_to_outlast_a_broken_key(self):
        """資料庫最多送 10 次：鑰匙壞掉半天內修好，都還送得到。"""
        failed = {"status": "failed", "errorCode": "InvalidProviderToken", "retryAfterSeconds": 300}
        waits = [apns_service.retry_after_seconds({"attempt_count": n}, failed) for n in range(1, 10)]
        self.assertEqual(waits[:3], [300, 600, 1200])
        self.assertGreater(sum(waits), 10 * 3600)
        self.assertEqual(apns_service.retry_after_seconds({"attempt_count": 9}, {"status": "failed", "retryAfterSeconds": 86400}), 86400)
        self.assertIsNone(apns_service.retry_after_seconds({"attempt_count": 1}, {"status": "accepted"}))

    def test_contact_who_turned_safety_off_is_not_a_fault(self):
        adapter = FakeAdapter([self.delivery(delivery_id="d1", event_type="health_alert", attempt_count=1)])
        problems = []
        apns_service.drain_outbox(adapter, sender=FakeSender([]), push_allowed_fn=lambda d: False,
                                  on_safety_problem=problems.append)
        self.assertEqual(problems, [])

    def test_drain_writes_every_result_back_to_outbox(self):
        adapter = FakeAdapter([
            self.delivery(delivery_id="d1"),
            self.delivery(delivery_id="d2"),
            self.delivery(delivery_id="d3"),
        ])
        sender = FakeSender([
            {"status": "accepted", "apnsId": "a1"},
            {"status": "invalid_token", "errorCode": "Unregistered"},
            {"status": "failed", "errorCode": "ServiceUnavailable", "retryAfterSeconds": 60},
        ])
        result = apns_service.drain_outbox(adapter, sender=sender)
        self.assertEqual(result["summary"]["claimed"], 3)
        self.assertEqual(result["summary"]["accepted"], 1)
        self.assertEqual(result["summary"]["invalidToken"], 1)
        self.assertEqual(result["summary"]["failed"], 1)
        self.assertEqual([item[1] for item in adapter.completed], ["accepted", "invalid_token", "failed"])

    def test_missing_credentials_are_reported_without_secret_values(self):
        status = apns_service.APNSConfig.from_env({}).status()
        self.assertFalse(status["enabled"])
        self.assertIn("MUNEA_APNS_KEY_ID", status["missing"])
        self.assertNotIn("private_key", status)


class FakeResponse:
    def __init__(self, status_code, body, headers=None):
        self.status_code, self._body, self.headers, self.content = status_code, body, headers or {}, b"x"

    def json(self):
        return self._body


class FakeGoogle:
    """假的 Google：記下送了什麼、照順序回應。"""

    def __init__(self, *responses):
        self.responses, self.calls = list(responses), []

    def post(self, url, json=None, headers=None):
        self.calls.append((url, json, headers))
        return self.responses.pop(0)


def google_error(status_code, status, fcm_code=None, field=None, message=""):
    details = [{"@type": "type.googleapis.com/google.firebase.fcm.v1.FcmError", "errorCode": fcm_code}] if fcm_code else []
    if field:
        details.append({"@type": "type.googleapis.com/google.rpc.BadRequest", "fieldViolations": [{"field": field}]})
    return FakeResponse(status_code, {"error": {"code": status_code, "status": status, "message": message, "details": details}})


class FCMServiceTests(unittest.TestCase):
    """送安卓（Google）的那條路，2026-12-23。"""

    def delivery(self, **overrides):
        return {
            "delivery_id": "d1", "event_id": "event-1", "event_type": "health_alert", "channel": "fcm",
            "token": "droid:token", "resource_id": None, "title": "沐寧提醒：王阿姨可能需要關心", "body": "剛剛通話中，有些話讓人有點擔心。",
            "public_title": "沐寧提醒", "public_body": "家人的健康有提醒，解鎖後查看。", "sensitivity": "health_sensitive",
            "deep_link": "munea://notifications", "attempt_count": 1, **overrides,
        }

    def send(self, response, **overrides):
        google = FakeGoogle(response)
        result = fcm_service.FCMSender("munea-test", token_fn=lambda: "pass", client=google).send(self.delivery(**overrides))
        return result, google

    def test_message_is_loud_private_and_all_text(self):
        result, google = self.send(FakeResponse(200, {"name": "projects/munea-test/messages/1"}))
        self.assertEqual((result["status"], result["apnsId"]), ("accepted", "projects/munea-test/messages/1"))
        url, body, headers = google.calls[0]
        message = body["message"]
        self.assertEqual(url, "https://fcm.googleapis.com/v1/projects/munea-test/messages:send")
        self.assertEqual(headers["authorization"], "Bearer pass")
        self.assertEqual(message["notification"], {"title": "沐寧提醒", "body": "家人的健康有提醒，解鎖後查看。"})
        self.assertNotIn("王阿姨", str(body))                                  # 鎖定畫面看不到是誰、什麼事
        self.assertEqual(message["android"]["priority"], "HIGH")               # 手機休眠也要叫得醒
        self.assertEqual(message["android"]["notification"]["channel_id"], "munea-safety")
        self.assertEqual(message["android"]["notification"]["tag"], "event-1")  # 重送時蓋掉舊的那則
        self.assertTrue(all(isinstance(value, str) for value in message["data"].values()))
        self.assertEqual(message["data"]["eventId"], "event-1")

    def test_google_keeps_it_only_until_our_own_expiry(self):
        """手機沒開機時 Google 預設替我們留四週：要改成跟 12 小時過期一致。"""
        ttl = lambda expires: fcm_service.build_message(self.delivery(expires_at=expires), now=1_800_000_000)["message"]["android"].get("ttl")  # noqa: E731
        self.assertEqual(ttl("2027-01-15T20:00:00+00:00"), "43200s")
        self.assertEqual(ttl("2027-01-15T07:00:00Z"), "0s")
        self.assertIsNone(ttl(None))

    def test_google_answers_are_sorted_like_apple_ones(self):
        cases = [
            # 他移除了 App（2026-12-23 對 Google 真的問過一次，回的就是這個樣子）
            (google_error(404, "NOT_FOUND", "UNREGISTERED", message="NotRegistered"), "invalid_token", "UNREGISTERED", False),
            (google_error(400, "INVALID_ARGUMENT", "INVALID_ARGUMENT", "message.token",
                          "The registration token is not a valid FCM registration token"), "invalid_token", "INVALID_TOKEN", True),
            (google_error(403, "PERMISSION_DENIED", "SENDER_ID_MISMATCH"), "invalid_token", "SENDER_ID_MISMATCH", True),
            # 內容格式不對：重送也沒用，立刻告警
            (google_error(400, "INVALID_ARGUMENT", "INVALID_ARGUMENT", "message.android.ttl"), "suppressed", "INVALID_ARGUMENT", True),
            # 我們自己的設定壞了：留著重送，而且不能把那支手機當成失效
            (google_error(403, "PERMISSION_DENIED"), "failed", "PERMISSION_DENIED", False),
            (google_error(404, "NOT_FOUND"), "failed", "NOT_FOUND", False),
            (google_error(401, "UNAUTHENTICATED"), "failed", "UNAUTHENTICATED", False),
            (google_error(503, "UNAVAILABLE", "UNAVAILABLE"), "failed", "UNAVAILABLE", False),
            (FakeResponse(502, {}), "failed", "HTTP_502", False),
        ]
        for response, status, code, alerts_now in cases:
            with self.subTest(code=code, status=status):
                result, _ = self.send(response)
                self.assertEqual((result["status"], result["errorCode"]), (status, code))
                self.assertEqual(bool(apns_service.safety_delivery_problem(self.delivery(), result)), alerts_now)
        busy, _ = self.send(FakeResponse(429, {"error": {"status": "RESOURCE_EXHAUSTED"}}, {"retry-after": "120"}))
        self.assertEqual(busy["retryAfterSeconds"], 120)

    def test_third_failure_raises_the_alert(self):
        result, _ = self.send(google_error(403, "PERMISSION_DENIED"))
        self.assertEqual(apns_service.safety_delivery_problem(self.delivery(attempt_count=3), result), "PERMISSION_DENIED")

    def test_no_pass_from_google_is_retried_not_dropped(self):
        def broken():
            raise OSError("metadata unreachable")
        result = fcm_service.FCMSender("munea-test", token_fn=broken, client=FakeGoogle()).send(self.delivery())
        self.assertEqual((result["status"], result["errorCode"]), ("failed", "fcm_auth_failed"))

    def test_each_phone_goes_its_own_way(self):
        class Recorder:
            def __init__(self):
                self.seen = []

            def send(self, delivery):
                self.seen.append(delivery["delivery_id"])
                return {"status": "accepted"}
        apple, google = Recorder(), Recorder()
        adapter = FakeAdapter([self.delivery(delivery_id="iphone", channel="apns"), self.delivery(delivery_id="droid"),
                               {**self.delivery(delivery_id="before-037"), "channel": None}])
        apns_service.drain_outbox(adapter, sender=fcm_service.ChannelSender({"apns": apple, "fcm": google}))
        self.assertEqual((apple.seen, google.seen), (["iphone", "before-037"], ["droid"]))
        self.assertEqual(fcm_service.ChannelSender({"apns": apple}).send(self.delivery())["errorCode"], "fcm_not_configured")


if __name__ == "__main__":
    unittest.main()

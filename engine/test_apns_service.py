#!/usr/bin/env python3
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(__file__))

import apns_service  # noqa: E402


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


if __name__ == "__main__":
    unittest.main()

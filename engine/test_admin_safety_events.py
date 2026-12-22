#!/usr/bin/env python3
import os
import sys
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from unittest.mock import patch

os.environ.setdefault("GEMINI_API_KEY", "admin-safety-events-test-key")
os.environ["MUNEA_DATABASE_PROVIDER"] = "json"
sys.path.insert(0, os.path.dirname(__file__))

import server  # noqa: E402


def _tmp_json(initial):
    handle = tempfile.NamedTemporaryFile(suffix=".json", delete=False)
    handle.write(initial.encode("utf-8"))
    handle.close()
    return handle.name


class AdminSafetyEventsSummaryTests(unittest.TestCase):
    """後台「安全守護警示」：跨帳號 guardian_risk_evaluated 事件＋安全相關對話摘要（JSON 備援路徑）。"""

    def setUp(self):
        self.events_path = _tmp_json("{}")
        self.summaries_path = _tmp_json("[]")
        self.patches = [
            patch.object(server, "PRODUCT_EVENTS_PATH", self.events_path),
            patch.object(server, "CONVERSATION_SUMMARIES_PATH", self.summaries_path),
        ]
        for p in self.patches:
            p.start()

    def tearDown(self):
        for p in self.patches:
            p.stop()
        for path in (self.events_path, self.summaries_path):
            try:
                os.unlink(path)
            except OSError:
                pass

    @staticmethod
    def _iso(days_ago):
        dt = datetime.now(timezone.utc) - timedelta(days=days_ago)
        return dt.strftime("%Y-%m-%dT%H:%M:%SZ")

    def _seed_events(self, items):
        store = server.default_product_events_store()
        store["events"] = [server.normalize_product_event(item) for item in items]
        server.write_json_file(self.events_path, store)

    def _seed_summaries(self, items):
        server.write_json_file(self.summaries_path, [server.normalize_conversation_summary(item) for item in items])

    def test_empty_state_reports_zero_counts(self):
        response = server.admin_safety_events_summary({"days": 30, "limit": 50})
        self.assertTrue(response["ok"])
        self.assertEqual(response["count"], 0)
        self.assertEqual(response["recent"], [])
        self.assertEqual(response["totals"]["byRiskLevel"], {})
        self.assertEqual(response["totals"]["requiresHumanEscalation"], 0)

    def test_guardian_risk_events_and_safety_summaries_aggregate_cross_account(self):
        self._seed_events([
            {
                # analyticsExcluded=True 是 guardian_evaluate_response 對每一筆風險評估都會寫的
                # 固定旗標（避免污染「有意義互動天數」等成長指標），跟帳號是不是測試帳號無關——
                # 安全守護警示頁必須照樣算進來，不能被這個旗標濾掉（2026-07-24 smoke 紅燈實測）。
                "id": "ev-1", "accountId": "account-a", "personId": "elder-a",
                "eventName": "guardian_risk_evaluated", "eventTime": self._iso(0),
                "properties": {"riskLevel": "high", "categories": ["fall"], "analyticsExcluded": True},
            },
            {
                "id": "ev-2", "accountId": "account-b", "personId": "elder-b",
                "eventName": "guardian_risk_evaluated", "eventTime": self._iso(1),
                "properties": {"riskLevel": "low", "categories": ["mood"], "analyticsExcluded": True},
            },
        ])
        self._seed_summaries([
            {
                "id": "sum-1", "accountId": "account-c", "personId": "elder-c",
                "safetyRelevant": True, "memoryTags": ["fall"], "createdAt": self._iso(0),
            },
        ])
        response = server.admin_safety_events_summary({"days": 30, "limit": 50})
        self.assertEqual(response["count"], 3)
        self.assertEqual(response["totals"]["byRiskLevel"], {"high": 1, "low": 1, "review": 1})
        self.assertEqual(response["totals"]["requiresHumanEscalation"], 1)
        self.assertEqual(response["totals"]["summaryReviewRecords"], 1)

    def test_unhandled_alert_is_not_pushed_out_by_newer_low_risk_records(self):
        """低風險紀錄一多，較舊但還沒處理的高風險警訊也要留在送出的清單裡；處理好了才往後排。"""
        def event(event_id, level, days_ago):
            return {"id": event_id, "eventName": "guardian_risk_evaluated", "personId": "person-real",
                    "eventTime": self._iso(days_ago), "properties": {"riskLevel": level, "categories": ["loneliness"]}}
        self._seed_events([event("old-high", "high", 20)] + [event(f"low-{i}", "low", 1) for i in range(5)])
        with patch.object(server, "load_admin_inbox_marks", return_value={}):
            shown = server.admin_safety_events_summary({"days": 30, "limit": 2})
        self.assertEqual(shown["recent"][0]["id"], "old-high")
        self.assertEqual(shown["count"], 6)
        with patch.object(server, "load_admin_inbox_marks", return_value={("safety", "old-high"): self._iso(0)}):
            shown = server.admin_safety_events_summary({"days": 30, "limit": 2})
        self.assertNotIn("old-high", [row["id"] for row in shown["recent"]])

    def test_test_account_signals_are_excluded_from_counts(self):
        """2026-07-24 稽核補：這頁原本沒接測試帳號排除，示範／QA 帳號的安全事件會混進真實警示數字。"""
        self._seed_events([
            {
                "id": "ev-real", "accountId": "account-real", "personId": "elder-real",
                "eventName": "guardian_risk_evaluated", "eventTime": self._iso(0),
                "properties": {"riskLevel": "high", "categories": ["fall"]},
            },
            {
                "id": "ev-test", "accountId": "test-account-x", "personId": "elder-test",
                "eventName": "guardian_risk_evaluated", "eventTime": self._iso(0),
                "properties": {"riskLevel": "crisis", "categories": ["fall"]},
            },
        ])
        self._seed_summaries([
            {
                "id": "sum-test", "accountId": "test-account-x", "personId": "elder-test",
                "safetyRelevant": True, "memoryTags": ["fall"], "createdAt": self._iso(0),
            },
        ])
        server._TEST_ACCOUNT_ID_CACHE["ids"] = {"test-account-x"}
        server._TEST_ACCOUNT_ID_CACHE["expiresAt"] = server.time.time() + 999
        try:
            response = server.admin_safety_events_summary({"days": 30, "limit": 50})
        finally:
            server._TEST_ACCOUNT_ID_CACHE["ids"] = set()
            server._TEST_ACCOUNT_ID_CACHE["expiresAt"] = 0.0
        self.assertEqual(response["count"], 1)
        self.assertEqual(response["totals"]["byRiskLevel"], {"high": 1})
        account_ids = [event.get("accountId") for event in response["recent"]]
        self.assertNotIn("test-account-x", account_ids)


if __name__ == "__main__":
    unittest.main()

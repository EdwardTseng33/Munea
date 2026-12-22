#!/usr/bin/env python3
"""後台使用量要數到每一戶、每天的通話與沒接成要分得出來；待處理的記號存得住、按錯可以復原。

跑法：python engine/test_admin_usage_all_accounts.py
"""
import os
import sys
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from unittest import mock

os.environ.setdefault("GEMINI_API_KEY", "admin-usage-test-key")
os.environ.setdefault("MUNEA_DATABASE_PROVIDER", "json")
os.environ.setdefault("MUNEA_SKIP_ENV_LOCAL", "1")
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import server

NOW = datetime.now(timezone.utc)
STAMP = NOW.strftime("%Y-%m-%dT%H:%M:%SZ")


def event(name, account="real-1", person="p-1", when=STAMP, **props):
    return {"id": f"{name}-{account}-{when}", "eventName": name, "accountId": account, "personId": person,
            "eventTime": when, "properties": props}


class UsageTests(unittest.TestCase):
    def run_usage(self, events, excluded=(), days=30):
        with mock.patch.object(server, "load_product_events", side_effect=AssertionError("只讀得到示範帳號的那支不能用")), \
                mock.patch.object(server, "load_all_accounts_product_events", return_value=events), \
                mock.patch.object(server, "analytics_excluded_id_set", return_value=set(excluded)):
            return server.admin_usage_summary({"days": days})

    def test_counts_every_account_and_skips_test_accounts(self):
        out = self.run_usage([
            event("voice_session_started"), event("voice_session_completed", durationMs=120000),
            event("voice_session_started", account="real-2", person="p-2"),
            event("voice_call_diagnostic", account="real-2", person="p-2", outcome="failed"),
            event("voice_call_diagnostic", outcome="completed"),
            event("voice_session_completed", account="qa", person="qa", durationMs=600000),
        ], excluded={"qa"})
        self.assertEqual(len(out["daily"]), 1)
        day = out["daily"][0]
        self.assertEqual((day["callsStarted"], day["callsCompleted"], day["callsFailed"]), (2, 1, 1))
        self.assertEqual(day["voiceMinutes"], 2)
        self.assertEqual(day["activePeople"], 2)
        self.assertEqual(out["totals"]["callsFailed"], 1)
        self.assertEqual(out["totals"]["excludedEvents"], 1)

    def test_days_are_taiwan_days(self):
        # 世界標準時間 17:30 ＝ 台灣隔天 01:30
        out = self.run_usage([event("voice_session_started", when="2026-12-20T17:30:00Z")])
        self.assertEqual(out["daily"][0]["date"], "2026-12-21")
        start = server._admin_window_start(7, datetime(2026, 12, 21, 18, 0, tzinfo=timezone.utc))
        self.assertEqual(start, datetime(2026, 12, 15, 16, 0, tzinfo=timezone.utc))

    def test_failed_stage_total_equals_failed_calls(self):
        events = [event("voice_call_diagnostic", outcome="failed", firstFailedStage="voice_socket_connecting"),
                  event("voice_call_diagnostic", outcome="failed"),
                  event("voice_call_diagnostic", outcome="completed", firstFailedStage="caption")]
        with mock.patch.object(server, "load_all_accounts_product_events", return_value=events):
            out = server.admin_voice_diagnostics_summary({"days": 90})
        self.assertEqual(out["windowDays"], 90)
        self.assertEqual(sum(out["totals"]["failedCallsByStage"].values()), 2)

    def test_subscriptions_cover_every_account(self):
        with mock.patch.object(server, "load_all_accounts_product_events",
                               return_value=[event("subscription_purchased", account="real-9", plan="plus")]):
            self.assertEqual(server.admin_subscription_metrics({"days": 30})["newSubscriptions"], 1)


class InboxTests(unittest.TestCase):
    def test_mark_and_reopen(self):
        with tempfile.TemporaryDirectory() as folder, \
                mock.patch.object(server, "AUDIT_EVENTS_STORE_PATH", os.path.join(folder, "audit.json")), \
                mock.patch.object(server, "FEEDBACK_PATH", os.path.join(folder, "feedback.json")):
            saved = server.feedback_response({"type": "idea", "text": "字大一點"})
            read = lambda: server.admin_feedback_summary({})["latest"][0]["handledAt"]
            self.assertIsNone(read())
            self.assertTrue(server.admin_inbox_mark_response({"kind": "feedback", "itemId": saved["id"]})["ok"])
            self.assertTrue(read())
            with mock.patch.object(server, "utc_now",
                                   return_value=(NOW + timedelta(minutes=5)).strftime("%Y-%m-%dT%H:%M:%SZ")):
                server.admin_inbox_mark_response({"kind": "feedback", "itemId": saved["id"], "handled": False})
            self.assertIsNone(read())

    def test_unknown_kind_is_rejected_and_failed_save_is_not_success(self):
        self.assertFalse(server.admin_inbox_mark_response({"kind": "money", "itemId": "x"})["ok"])
        self.assertFalse(server.admin_inbox_mark_response({"kind": "safety"})["ok"])
        with mock.patch.object(server, "append_org_audit_event_strict", side_effect=RuntimeError("down")):
            out = server.admin_inbox_mark_response({"kind": "safety", "itemId": "x"})
        self.assertEqual(out["error"]["code"], "inbox_mark_not_saved")

    def test_unreadable_marks_never_hide_items(self):
        backend = mock.Mock()
        backend.enabled.return_value = True
        backend.load_audit_events_by_type.side_effect = RuntimeError("down")
        with mock.patch.object(server, "data_backend", return_value=backend):
            self.assertEqual(server.load_admin_inbox_marks(), {})

    def test_privacy_requests_cover_every_account_but_not_test_ones(self):
        rows = [{"id": "1", "type": "delete", "status": "requested", "accountId": a, "requestedAt": STAMP}
                for a in ("real-1", "real-2", "qa")]
        backend = mock.Mock()
        backend.enabled.return_value = True
        backend.load_admin_privacy_requests.return_value = rows
        with mock.patch.object(server, "data_backend", return_value=backend), \
                mock.patch.object(server, "analytics_excluded_id_set", return_value={"qa"}):
            out = server.load_admin_privacy_requests()
        self.assertEqual([r["accountId"] for r in out["requests"]], ["real-1", "real-2"])


if __name__ == "__main__":
    unittest.main()

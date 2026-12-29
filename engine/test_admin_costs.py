#!/usr/bin/env python3
"""後台花費：記一筆要對得上月份與日期、重記同一個月就是更正、讀不到不能變成「沒花錢」。

跑法：python engine/test_admin_costs.py
"""
import os
import sys
import tempfile
import unittest
from datetime import date
from unittest import mock

os.environ.setdefault("GEMINI_API_KEY", "admin-costs-test-key")
os.environ.setdefault("MUNEA_DATABASE_PROVIDER", "json")
os.environ.setdefault("MUNEA_SKIP_ENV_LOCAL", "1")
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import admin_costs
import server

TODAY = date(2026, 5, 20)
GOOD = {"month": "2026-05", "asOf": "2026-05-20", "aiTwd": 200, "cloudTwd": 100}


def saved(at, **details):
    return {"createdAt": at, "details": {**GOOD, **details}}


class RecordTests(unittest.TestCase):
    def test_good_record_keeps_only_known_fields(self):
        out = admin_costs.clean_cost_record({**GOOD, "aiBalanceTwd": -9, "databaseUsd": "", "note": "x"}, TODAY)
        self.assertEqual(out, {**GOOD, "aiTwd": 200.0, "cloudTwd": 100.0, "aiBalanceTwd": -9.0})

    def test_bad_records_are_rejected(self):
        for bad in ({"month": "2026-13"}, {"month": None}, {"asOf": "2026-05-21"}, {"asOf": "2026-04-30"}, {"asOf": "昨天"}, {"aiTwd": None}, {"aiTwd": -1},
                    {"aiTwd": "很多"}, {"aiTwd": float("nan")}, {"aiTwd": True}, {"cloudTwd": ""}, {"cloudTwd": 1e12}, {"databaseUsd": -5}):
            with self.assertRaises((ValueError, TypeError), msg=bad):
                admin_costs.clean_cost_record({**GOOD, **bad}, TODAY)


class SummaryTests(unittest.TestCase):
    def test_nothing_saved_is_empty_not_zero(self):
        self.assertEqual(admin_costs.cost_summary([]), {"months": [], "aiBalance": None, "database": None})

    def test_latest_record_of_a_month_wins_and_old_month_never_replaces_the_balance(self):
        out = admin_costs.cost_summary([
            saved("2026-05-20T03:00:00Z", aiTwd=300, aiBalanceTwd=600, databaseUsd=10),
            saved("2026-05-13T03:00:00Z", asOf="2026-05-13", aiTwd=150, aiBalanceTwd=900),
            saved("2026-05-20T04:00:00Z", month="2026-04", asOf="2026-05-01", aiTwd=310, cloudTwd=90, aiBalanceTwd=5),
        ])
        self.assertEqual([(m["month"], m["totalTwd"]) for m in out["months"]], [("2026-05", 400), ("2026-04", 400)])
        # 一天 300÷20＝15，600 夠用 40 天
        self.assertEqual(out["aiBalance"], {"amountTwd": 600, "asOf": "2026-05-20", "lastsUntil": "2026-06-29"})
        self.assertEqual(out["database"]["amountUsd"], 10)

    def test_first_days_of_a_month_use_last_month_pace(self):
        out = admin_costs.cost_summary([
            saved("2026-05-02T03:00:00Z", asOf="2026-05-02", aiTwd=500, aiBalanceTwd=100),
            saved("2026-05-02T03:01:00Z", month="2026-04", asOf="2026-05-02", aiTwd=300),
        ])
        self.assertEqual(out["aiBalance"]["lastsUntil"], "2026-05-12")

    def test_unknown_pace_or_empty_wallet_gives_no_date(self):
        for details in ({"aiTwd": 0, "aiBalanceTwd": 100}, {"aiBalanceTwd": 0}, {"aiBalanceTwd": -9}):
            self.assertIsNone(admin_costs.cost_summary([saved("2026-05-20T03:00:00Z", **details)])["aiBalance"]["lastsUntil"])

    def test_broken_rows_are_skipped(self):
        self.assertEqual(admin_costs.cost_summary([{"createdAt": None, "details": None}, saved("x", month=None)])["months"], [])


class ServerTests(unittest.TestCase):
    def test_save_then_read_back(self):
        with tempfile.TemporaryDirectory() as folder, mock.patch.object(server, "AUDIT_EVENTS_STORE_PATH", os.path.join(folder, "audit.json")):
            self.assertEqual(server.admin_costs_response()["months"], [])
            out = server.admin_cost_record_response({**GOOD, "aiBalanceTwd": 600})
            self.assertTrue(out["ok"], out)
            back = server.admin_costs_response()
        self.assertEqual((back["months"][0]["totalTwd"], back["aiBalance"]["amountTwd"]), (300, 600))

    def test_bad_input_and_failed_save_are_not_success(self):
        self.assertEqual(server.admin_cost_record_response({})["error"]["code"], "invalid_cost_record")
        with mock.patch.object(server, "append_org_audit_event_strict", side_effect=RuntimeError("down")):
            self.assertEqual(server.admin_cost_record_response(GOOD)["error"]["code"], "cost_record_not_saved")

    def test_unreadable_store_is_an_error_not_an_empty_month(self):
        backend = mock.Mock()
        backend.enabled.return_value = True
        backend.load_audit_events_by_type.side_effect = RuntimeError("down")
        with mock.patch.object(server, "data_backend", return_value=backend), self.assertRaises(RuntimeError):
            server.admin_costs_response()


if __name__ == "__main__":
    unittest.main()

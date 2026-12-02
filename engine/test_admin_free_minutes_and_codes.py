#!/usr/bin/env python3
"""後台第二輪（2026-12-02）：新規則漏斗（送的 5 分鐘 → 開始用 → 用完 → 付費）與全平台開通碼總覽。"""
import os
import sys
import unittest
from unittest.mock import patch

os.environ.setdefault("GEMINI_API_KEY", "admin-free-minutes-test-key")
os.environ["MUNEA_DATABASE_PROVIDER"] = "json"
sys.path.insert(0, os.path.dirname(__file__))

import enterprise_seats  # noqa: E402
import server  # noqa: E402


class FreeMinutesFunnelTests(unittest.TestCase):
    def test_counts_each_step_and_excludes_test_accounts(self):
        rows = [
            {"accountId": "a", "balance": 5, "grant": 5},       # 拿到、還沒用
            {"accountId": "b", "balance": 2.5, "grant": 5},     # 開始用
            {"accountId": "c", "balance": 0, "grant": 5},       # 用完、沒付費
            {"accountId": "d", "balance": 0, "grant": None},    # 用完、付費（grant 缺就當 5）
            {"accountId": "e", "balance": 0, "grant": 5},       # 測試帳號，不算
            {"accountId": "f", "balance": 3, "grant": 5},       # 沒用完就先付費
            {"accountId": None, "balance": 0},                  # 沒帳號，不算
        ]
        out = server.free_minutes_funnel(rows, paid_accounts={"d", "f", "zzz"}, excluded_ids={"e"})
        counts = {s["step"]: s["count"] for s in out["steps"]}
        self.assertEqual(counts, {"received": 5, "started": 4, "usedUp": 2, "paid": 1})
        rates = {s["step"]: s["rate"] for s in out["steps"]}
        self.assertIsNone(rates["received"])
        self.assertEqual(rates["started"], 0.8)
        self.assertEqual(rates["paid"], 0.5)
        self.assertEqual(out["paidWithoutUsingUp"], 1)

    def test_empty_rows_give_zero_not_error(self):
        out = server.free_minutes_funnel([], paid_accounts=set(), excluded_ids=set())
        self.assertEqual([s["count"] for s in out["steps"]], [0, 0, 0, 0])
        self.assertTrue(all(s["rate"] is None for s in out["steps"]))

    def test_growth_metrics_carries_free_minutes_funnel(self):
        with patch.object(server, "load_admin_growth_product_events", return_value=[]), \
             patch.object(server, "load_admin_growth_subscription_rows", return_value=[
                 {"accountId": "d", "status": "active", "activePlan": "plus"}]), \
             patch.object(server, "load_admin_free_once_wallet_rows", return_value=[
                 {"accountId": "d", "balance": 0, "grant": 5}]), \
             patch.object(server, "load_admin_growth_account_ids", return_value=["d"]), \
             patch.object(server, "analytics_excluded_id_set", return_value=set()):
            out = server.admin_growth_metrics({"days": 30})
        steps = {s["step"]: s["count"] for s in out["freeMinutesFunnel"]["steps"]}
        self.assertEqual(steps["paid"], 1)

    def test_growth_metrics_survives_wallet_read_failure(self):
        with patch.object(server, "load_admin_growth_product_events", return_value=[]), \
             patch.object(server, "load_admin_growth_subscription_rows", return_value=[]), \
             patch.object(server, "load_admin_free_once_wallet_rows", side_effect=RuntimeError("boom")):
            out = server.admin_growth_metrics({"days": 30})
        self.assertIsNone(out["freeMinutesFunnel"])
        self.assertTrue(out["ok"])


class ActivationFunnelSourceTests(unittest.TestCase):
    """12/02 修：正式線曾出現「註冊 1、付費 2」——註冊只數事件、付費沒排除測試帳號。"""

    def _run(self, account_ids, ledger, excluded, events=()):
        with patch.object(server, "load_admin_growth_product_events", return_value=list(events)),              patch.object(server, "load_admin_growth_subscription_rows", return_value=ledger),              patch.object(server, "load_admin_free_once_wallet_rows", return_value=[]),              patch.object(server, "load_admin_growth_account_ids", return_value=account_ids),              patch.object(server, "analytics_excluded_id_set", return_value=set(excluded)):
            out = server.admin_growth_metrics({"days": 30})
        return {s["step"]: s["count"] for s in out["funnel"]}, out

    def test_registered_counts_account_table_and_paid_excludes_tests(self):
        ledger = [
            {"accountId": "t1", "status": "active", "activePlan": "pro"},
            {"accountId": "t2", "status": "active", "activePlan": "plus"},
            {"accountId": "r1", "status": "active", "activePlan": "free"},
        ]
        counts, _ = self._run(["r1", "r2", "r3", "t1", "t2"], ledger, excluded={"t1", "t2"})
        self.assertEqual(counts["registered"], 3)
        self.assertEqual(counts["paid"], 0)

    def test_deleted_account_ledger_rows_do_not_count_as_paid(self):
        ledger = [{"accountId": "gone", "status": "active", "activePlan": "plus"},
                  {"accountId": "r1", "status": "active", "activePlan": "plus"}]
        counts, _ = self._run(["r1"], ledger, excluded=set())
        self.assertEqual(counts["paid"], 1)

    def test_account_table_unavailable_falls_back_with_note(self):
        events = [{"accountId": "r9", "eventName": "account_bootstrapped", "eventTime": "2026-11-30T00:00:00Z"}]
        with patch.object(server, "is_analytics_excluded_event", return_value=False):
            counts, out = self._run(None, [], excluded=set(), events=events)
        self.assertEqual(counts["registered"], 1)
        self.assertTrue(any("讀不到帳號表" in n for n in out["notes"]))


class RedeemCodeOverviewTests(unittest.TestCase):
    SEATS = [
        {"enterpriseClientId": "c1", "redeemCode": "12345678", "status": "active", "accountId": "x", "redeemedAt": "2026-12-01T06:00:00Z", "memberName": "王小明", "memberPhone": "0912000000"},
        {"enterpriseClientId": "c1", "redeemCode": "22345679", "status": "pending", "accountId": None, "redeemedAt": None},
        {"enterpriseClientId": "c1", "redeemCode": "32345670", "status": "released", "accountId": "y", "redeemedAt": "2026-11-20T01:00:00Z"},
        {"enterpriseClientId": "c1", "redeemCode": None, "status": "active", "accountId": "z", "inviteEmail": "a@b.c"},
        {"enterpriseClientId": "c2", "redeemCode": "42345671", "status": "active", "accountId": "w", "redeemedAt": "2026-12-02T03:00:00Z"},
    ]

    def test_stats_only_count_code_seats(self):
        stats = enterprise_seats.redeem_code_stats([s for s in self.SEATS if s["enterpriseClientId"] == "c1"])
        self.assertEqual(stats["issued"], 3)
        self.assertEqual(stats["redeemed"], 1)
        self.assertEqual(stats["unused"], 1)
        self.assertEqual(stats["released"], 1)
        self.assertEqual(stats["lastRedeemedAt"], "2026-12-01T06:00:00Z")

    def test_recent_redemptions_hide_names_phones_and_full_codes(self):
        with patch.object(enterprise_seats, "list_seats", return_value=self.SEATS):
            recent = enterprise_seats.recent_code_redemptions([{"id": "c1", "name": "A"}, {"id": "c2", "name": "B"}])
        self.assertEqual([r["clientName"] for r in recent], ["B", "A", "A"])
        self.assertEqual(recent[0]["codeTail"], "71")
        blob = repr(recent)
        for secret in ("王小明", "0912000000", "12345678", "42345671"):
            self.assertNotIn(secret, blob)

    def test_clients_response_adds_platform_totals(self):
        clients = [
            {"id": "c1", "name": "A", "codes": {"issued": 3, "redeemed": 1, "unused": 1, "released": 1}},
            {"id": "c2", "name": "B", "codes": {"issued": 1, "redeemed": 1, "unused": 0, "released": 0}},
            {"id": "c3", "name": "C"},
        ]
        with patch.object(enterprise_seats, "clients_overview", return_value=clients), \
             patch.object(enterprise_seats, "recent_code_redemptions", return_value=[]):
            out = server.enterprise_clients_response({})
        self.assertEqual(out["codesOverview"]["totals"], {"issued": 4, "redeemed": 2, "unused": 1, "released": 1})
        self.assertEqual(out["count"], 3)


class PagedSelectTests(unittest.TestCase):
    """雲端資料庫一次最多回 1000 列；後台大表要一頁一頁撈，不能停在第一頁（12/02 成長頁卡在 7/30 的根因）。"""

    def _adapter(self, total):
        import supabase_adapter
        adapter = supabase_adapter.SupabaseAdapter.__new__(supabase_adapter.SupabaseAdapter)
        calls = []

        def fake_select(table, query):
            calls.append(dict(query))
            off, lim = int(query["offset"]), min(int(query["limit"]), 1000)
            return [{"n": i} for i in range(off, min(total, off + lim))]
        adapter._select = fake_select
        return adapter, calls

    def test_reads_past_first_thousand(self):
        adapter, calls = self._adapter(2500)
        rows = adapter._select_paged("product_events", {"order": "event_time.asc"}, 20000)
        self.assertEqual(len(rows), 2500)
        self.assertEqual([r["n"] for r in rows[998:1002]], [998, 999, 1000, 1001])
        self.assertEqual([c["offset"] for c in calls], ["0", "1000", "2000"])

    def test_respects_limit_and_stops_on_exact_page(self):
        adapter, calls = self._adapter(5000)
        self.assertEqual(len(adapter._select_paged("t", {}, 1500)), 1500)
        adapter, calls = self._adapter(1000)
        self.assertEqual(len(adapter._select_paged("t", {}, 20000)), 1000)
        self.assertEqual(len(calls), 2)


if __name__ == "__main__":
    unittest.main()

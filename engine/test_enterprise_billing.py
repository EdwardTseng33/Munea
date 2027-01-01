#!/usr/bin/env python3
"""企業席次月結測試（需求單 4：計費規則、請款單、ESG 成效月報、4.4 隱私鐵律、5.2 收款欄位）。
本檔跟 test_subscription_expiry.py 等既有測試同一套風格：unittest + 直接 import 目標模組。
大部分測試不接真的 Supabase——env 沒設 MUNEA_DATABASE_PROVIDER=supabase 時 configured()
就是 False，所有資料存取自動走本機 JSON 備援／或測試直接注入資料（seats/raw_metrics）。
唯一的例外是 InvoiceSupabaseFieldRoundTripTests：用一個假造的『已連線』backend
（FakeSupabaseBackend）驗證 5.2 六個收款欄位真的會被送進 payload、也真的讀得回來，
不是本地 JSON 備援那條路在幫忙掩護。"""
import copy
import os
import sys
import tempfile
import unittest
from datetime import date
from unittest.mock import patch

os.environ["MUNEA_DATABASE_PROVIDER"] = "json"
_TMP = tempfile.mkdtemp(prefix="munea-enterprise-billing-")
os.environ["MUNEA_ENTERPRISE_INVOICES_PATH"] = os.path.join(_TMP, "enterprise_invoices_store.json")
os.environ["MUNEA_ENTERPRISE_CLIENTS_PATH"] = os.path.join(_TMP, "enterprise_clients_store.json")
os.environ["MUNEA_ENTERPRISE_SEATS_PATH"] = os.path.join(_TMP, "enterprise_seats_store.json")
os.environ["MUNEA_ENTERPRISE_SEAT_EVENTS_PATH"] = os.path.join(_TMP, "enterprise_seat_events_store.json")
# 故意指到一個不存在的檔案：get_billing_settings() 讀不到本地備援時回「核心欄位皆空」，
# 剛好符合大部分測試想要的預設狀態（尚未設定）；要測「已設定」的情境時用 settings= 注入，
# 不用真的寫這個檔案。
os.environ["MUNEA_ENTERPRISE_BILLING_SETTINGS_PATH"] = os.path.join(_TMP, "enterprise_billing_settings_store.json")
# 2026-07-20 三次需求：ESG 月報存檔——同樣指到 tmp 目錄，不然預設會落在 engine/ 底下
# 污染程式庫目錄（跟上面幾行 invoices/clients/seats 同一個理由）。
os.environ["MUNEA_ENTERPRISE_REPORTS_PATH"] = os.path.join(_TMP, "enterprise_reports_store.json")
sys.path.insert(0, os.path.dirname(__file__))

import enterprise_seats  # noqa: E402
import enterprise_billing as eb  # noqa: E402

# 2026-07-20 三次需求收尾補強：走完整套測試（python -m unittest discover）時實測抓到
# 的真 bug——很多其他測試檔（例如 test_admin_maintenance_paths.py）會 import server.py，
# server.py 又會 import enterprise_billing／enterprise_seats；如果那個 import 發生在
# 本檔上面這幾行 os.environ[...] 設定「之前」（discover 依檔名排序，不保證本檔先跑），
# 兩支模組的 INVOICES_PATH／CLIENTS_PATH 等常數就已經在第一次 import 時被讀成預設值
# （engine/ 底下的真檔案）凍結住了——Python 模組只 import 一次、常數不會因為 env
# 變數事後被改就重新讀取，本檔上面設的 os.environ 因此完全沒生效。
# 後果很嚴重：本檔測試會真的寫進本機開發用的 enterprise_invoices_store.json 等檔案
# （汙染真環境、汙染其他 session 的手動測試），而且測試結果會隨 discover 的 import
# 順序不同而時過時不過（flaky）。
# 修法：import 完直接覆寫模組屬性本身，不依賴「env 變數要在 import 當下被讀到」這個
# 已經被證明不可靠的假設——不管哪個模組先被誰 import，這裡都強制把路徑釘回 tmp 目錄。
eb.INVOICES_PATH = os.environ["MUNEA_ENTERPRISE_INVOICES_PATH"]
eb.REPORTS_PATH = os.environ["MUNEA_ENTERPRISE_REPORTS_PATH"]
enterprise_seats.CLIENTS_PATH = os.environ["MUNEA_ENTERPRISE_CLIENTS_PATH"]
enterprise_seats.SEATS_PATH = os.environ["MUNEA_ENTERPRISE_SEATS_PATH"]
enterprise_seats.SEAT_EVENTS_PATH = os.environ["MUNEA_ENTERPRISE_SEAT_EVENTS_PATH"]
enterprise_seats.INVOICES_PATH = os.environ["MUNEA_ENTERPRISE_INVOICES_PATH"]
enterprise_seats.BILLING_SETTINGS_PATH = os.environ["MUNEA_ENTERPRISE_BILLING_SETTINGS_PATH"]


CLIENT_ID = "11111111-1111-4111-8111-111111111111"


def make_client(**overrides):
    client = {
        "id": CLIENT_ID,
        "name": "測試股份有限公司",
        "taxId": "12345678",
        "billingAddress": "台北市信義區測試路 1 號",
        "contactName": "王小美",
        "contactEmail": "hr@example.com",
        "planTier": "plus",
        "unitPriceTwd": 3000,
        "seatQuota": 10,
        "status": "active",
    }
    client.update(overrides)
    return client


def make_seat(seat_id, status, activated_at=None, grace_started_at=None, account_id=None, **overrides):
    seat = {
        "id": seat_id,
        "enterpriseClientId": CLIENT_ID,
        "inviteEmail": f"{seat_id}@example.com",
        "accountId": account_id or f"acct-{seat_id}",
        "status": status,
        "activatedAt": activated_at,
        "graceStartedAt": grace_started_at,
        "graceUntil": None,
        "releasedAt": None,
        "releasedReason": None,
    }
    seat.update(overrides)
    return seat


JULY = eb.billing_period_for(2026, 7)  # (2026-07-01, 2026-07-31)


class BillingPeriodTests(unittest.TestCase):
    def test_billing_period_for_returns_first_and_last_day(self):
        start, end = eb.billing_period_for(2026, 2)
        self.assertEqual(start, date(2026, 2, 1))
        self.assertEqual(end, date(2026, 2, 28))

    def test_compute_due_date_is_15th_of_next_month(self):
        _, period_end = eb.billing_period_for(2026, 7)
        self.assertEqual(eb.compute_due_date(period_end), date(2026, 8, 15))

    def test_compute_due_date_wraps_year_at_december(self):
        _, period_end = eb.billing_period_for(2026, 12)
        self.assertEqual(eb.compute_due_date(period_end), date(2027, 1, 15))


class SeatBillableRuleTests(unittest.TestCase):
    """需求單 4.1 五條規則，一條一個測試。"""

    def test_active_seat_from_earlier_month_is_billable(self):
        period_start, period_end = JULY
        seat = make_seat("s1", "active", activated_at="2026-05-10T00:00:00Z")
        self.assertTrue(eb.is_seat_billable(seat, period_start, period_end))

    def test_new_seat_activated_this_month_is_free(self):
        period_start, period_end = JULY
        seat = make_seat("s2", "active", activated_at="2026-07-15T00:00:00Z")
        self.assertFalse(eb.is_seat_billable(seat, period_start, period_end))

    def test_seat_removed_mid_month_is_still_billed(self):
        period_start, period_end = JULY
        seat = make_seat(
            "s3", "grace",
            activated_at="2026-03-01T00:00:00Z",
            grace_started_at="2026-07-20T00:00:00Z",
        )
        self.assertTrue(eb.is_seat_billable(seat, period_start, period_end))

    def test_seat_already_in_grace_before_this_month_is_not_billed(self):
        period_start, period_end = JULY
        seat = make_seat(
            "s4", "grace",
            activated_at="2026-01-01T00:00:00Z",
            grace_started_at="2026-06-10T00:00:00Z",
        )
        self.assertFalse(eb.is_seat_billable(seat, period_start, period_end))

    def test_waiting_seat_is_never_billed(self):
        period_start, period_end = JULY
        seat = make_seat("s5", "waiting", activated_at="2026-01-01T00:00:00Z")
        self.assertFalse(eb.is_seat_billable(seat, period_start, period_end))

    def test_pending_seat_is_never_billed(self):
        period_start, period_end = JULY
        seat = make_seat("s6", "pending")
        self.assertFalse(eb.is_seat_billable(seat, period_start, period_end))

    def test_released_seat_still_billed_if_grace_started_mid_month(self):
        period_start, period_end = JULY
        seat = make_seat(
            "s7", "released",
            activated_at="2026-02-01T00:00:00Z",
            grace_started_at="2026-07-05T00:00:00Z",
            released_at="2026-07-31T00:00:00Z",
            released_reason="removed_by_client",
        )
        self.assertTrue(eb.is_seat_billable(seat, period_start, period_end))

    def test_billable_seats_for_client_filters_injected_seats(self):
        period_start, period_end = JULY
        seats = [
            make_seat("a", "active", activated_at="2026-01-01T00:00:00Z"),
            make_seat("b", "active", activated_at="2026-07-10T00:00:00Z"),  # new this month
            make_seat("c", "waiting", activated_at="2026-01-01T00:00:00Z"),
            make_seat("d", "pending"),
        ]
        billable = eb.billable_seats_for_client(CLIENT_ID, period_start, period_end, seats=seats)
        self.assertEqual([s["id"] for s in billable], ["a"])



class InvoiceAmountTests(unittest.TestCase):
    def test_matches_acceptance_formula_seats_times_unit_price_times_1_05(self):
        amounts = eb.compute_invoice_amounts(45, 3000)
        self.assertEqual(amounts["subtotalTwd"], 135000)
        self.assertEqual(amounts["taxTwd"], 6750)
        self.assertEqual(amounts["totalTwd"], 141750)
        self.assertEqual(amounts["totalTwd"], round(45 * 3000 * 1.05))

    def test_subtotal_plus_tax_always_equals_total(self):
        for seats, price in ((1, 999), (7, 1250), (13, 3333), (0, 5000)):
            amounts = eb.compute_invoice_amounts(seats, price)
            self.assertEqual(amounts["subtotalTwd"] + amounts["taxTwd"], amounts["totalTwd"])

    def test_zero_billable_seats_yields_zero_total(self):
        amounts = eb.compute_invoice_amounts(0, 3000)
        self.assertEqual(amounts["totalTwd"], 0)


class InvoiceNoTests(unittest.TestCase):
    def test_format_is_MU_yyyymm_clientcode(self):
        client = make_client()
        period_start, _ = JULY
        invoice_no = eb.generate_invoice_no(client, period_start)
        expected_code = eb.derive_client_code(client)
        self.assertEqual(invoice_no, f"MU-202607-{expected_code}")
        self.assertTrue(invoice_no.startswith("MU-202607-"))


class OverdueAndOutstandingTests(unittest.TestCase):
    def test_overdue_days_zero_when_paid(self):
        invoice = {"status": "issued", "dueDate": "2026-06-15", "paidAt": "2026-06-20T00:00:00Z", "totalTwd": 1000}
        self.assertEqual(eb.compute_overdue_days(invoice, today=date(2026, 7, 20)), 0)

    def test_overdue_days_zero_when_still_draft(self):
        invoice = {"status": "draft", "dueDate": "2026-06-15", "totalTwd": 1000}
        self.assertEqual(eb.compute_overdue_days(invoice, today=date(2026, 7, 20)), 0)

    def test_overdue_days_counts_from_due_date_when_unpaid_issued(self):
        invoice = {"status": "issued", "dueDate": "2026-06-15", "paidAt": None, "totalTwd": 1000}
        self.assertEqual(eb.compute_overdue_days(invoice, today=date(2026, 7, 20)), 35)

    def test_outstanding_total_sums_only_issued_unpaid(self):
        invoices = [
            {"status": "issued", "paidAt": None, "totalTwd": 1000},
            {"status": "issued", "paidAt": "2026-07-01T00:00:00Z", "totalTwd": 2000},
            {"status": "draft", "paidAt": None, "totalTwd": 5000},
            {"status": "issued", "paidAt": None, "totalTwd": 3000},
        ]
        self.assertEqual(eb.compute_outstanding_total(invoices), 4000)

    def test_client_overdue_days_takes_the_worst_unpaid_invoice(self):
        invoices = [
            {"status": "issued", "dueDate": "2026-07-10", "paidAt": None, "totalTwd": 1000},
            {"status": "issued", "dueDate": "2026-06-01", "paidAt": None, "totalTwd": 2000},
        ]
        self.assertEqual(eb.client_overdue_days(CLIENT_ID, invoices=invoices, today=date(2026, 7, 20)), 49)

    def test_is_client_blocked_for_report_at_7_days_boundary(self):
        exactly_7 = [{"status": "issued", "dueDate": "2026-07-13", "paidAt": None, "totalTwd": 1000}]
        under_7 = [{"status": "issued", "dueDate": "2026-07-14", "paidAt": None, "totalTwd": 1000}]
        self.assertTrue(eb.is_client_blocked_for_report(CLIENT_ID, invoices=exactly_7, today=date(2026, 7, 20)))
        self.assertFalse(eb.is_client_blocked_for_report(CLIENT_ID, invoices=under_7, today=date(2026, 7, 20)))


class InvoiceGenerationAndPersistenceTests(unittest.TestCase):
    def test_build_invoice_draft_only_counts_billable_seats(self):
        period_start, period_end = JULY
        client = make_client(unitPriceTwd=3000)
        seats = [
            make_seat("a", "active", activated_at="2026-01-01T00:00:00Z"),
            make_seat("b", "active", activated_at="2026-07-10T00:00:00Z"),
            make_seat("c", "waiting", activated_at="2026-01-01T00:00:00Z"),
        ]
        draft = eb.build_invoice_draft(client, seats, period_start, period_end)
        self.assertEqual(draft["billableSeats"], 1)
        self.assertEqual(draft["subtotalTwd"], 3000)
        self.assertEqual(draft["status"], "draft")
        self.assertEqual(draft["dueDate"], "2026-08-15")
        self.assertEqual(len(draft["seatSnapshot"]), 1)
        self.assertEqual(draft["seatSnapshot"][0]["seatId"], "a")
        # 去識別化：快照不准帶 email／姓名
        self.assertNotIn("inviteEmail", draft["seatSnapshot"][0])

    def test_generate_monthly_invoice_persists_and_is_retrievable(self):
        period_start, period_end = JULY
        client = make_client(unitPriceTwd=3000)
        seats = [make_seat("a", "active", activated_at="2026-01-01T00:00:00Z")]
        saved = eb.generate_monthly_invoice(client, seats, period_start, period_end)
        self.assertTrue(saved["id"])
        fetched = eb.get_invoice(saved["id"])
        self.assertEqual(fetched["invoiceNo"], saved["invoiceNo"])
        by_no = eb.get_invoice_by_no(saved["invoiceNo"])
        self.assertEqual(by_no["id"], saved["id"])

    def test_rerunning_monthly_close_same_period_does_not_duplicate_invoice(self):
        period_start, period_end = JULY
        client = make_client(unitPriceTwd=3000)
        seats = [make_seat("a", "active", activated_at="2026-01-01T00:00:00Z")]
        first = eb.generate_monthly_invoice(client, seats, period_start, period_end)
        second = eb.generate_monthly_invoice(client, seats, period_start, period_end)
        self.assertEqual(first["invoiceNo"], second["invoiceNo"])
        matches = [i for i in eb.list_invoices(client_id=CLIENT_ID) if i["invoiceNo"] == first["invoiceNo"]]
        self.assertEqual(len(matches), 1)

    def test_rerunning_monthly_close_after_paid_does_not_revert_payment_status(self):
        """2026-07-20 三次需求走完整流程實測踩到的真 bug：這期間的請款單已經
        issued／paid（有 sentAt／paidAt／invoiceHtmlSnapshot 這些人工動作留下的痕跡）後，
        重跑月結（例如手滑點兩次「跑月結」按鈕）不准把它打回 draft、抹掉收款紀錄——
        鐵律 5.1『已入帳＝開通開關』要是被這樣悄悄繞過就是安全性問題。
        用獨立 client id（不共用 CLIENT_ID）避免『已入帳』這個持久狀態污染到其他
        也用 CLIENT_ID+JULY 這組期間的既有測試（本檔既有測試假設同期間重跑永遠會被
        重算回 draft，本條修法之後這個假設不再成立，靠獨立 id 隔離即可，不必去重寫
        整份既有測試）。"""
        period_start, period_end = JULY
        client = make_client(unitPriceTwd=3000, id="55555555-5555-4555-8555-555555555555")
        seats = [make_seat("rp1", "active", activated_at="2026-01-01T00:00:00Z")]
        draft = eb.generate_monthly_invoice(client, seats, period_start, period_end)
        issued = dict(draft)
        issued["status"] = "issued"
        issued["sentAt"] = "2026-08-01T00:00:00Z"
        issued = eb.save_invoice(issued)
        issued["status"] = "paid"
        issued["paidAt"] = "2026-08-05T00:00:00Z"
        issued["paidAmountTwd"] = issued["totalTwd"]
        issued["invoiceHtmlSnapshot"] = "<html>凍結的原樣</html>"
        paid = eb.save_invoice(issued)
        self.assertEqual(paid["status"], "paid")

        rerun = eb.generate_monthly_invoice(client, seats, period_start, period_end)
        self.assertEqual(rerun["id"], paid["id"])
        self.assertEqual(rerun["status"], "paid")
        self.assertEqual(rerun["paidAt"], "2026-08-05T00:00:00Z")
        self.assertEqual(rerun["invoiceHtmlSnapshot"], "<html>凍結的原樣</html>")

        fetched = eb.get_invoice(paid["id"])
        self.assertEqual(fetched["status"], "paid")
        self.assertEqual(fetched["paidAt"], "2026-08-05T00:00:00Z")

    def test_rerunning_monthly_close_while_still_draft_recomputes_normally(self):
        """還沒人工放行過（一直是 draft）的請款單，重跑月結要照常重算——上面那條
        修法只鎖『已經有人動過』的單，不能連正常的重算需求都一起卡死。"""
        period_start, period_end = eb.billing_period_for(2026, 9)
        client = make_client(unitPriceTwd=3000, id="44444444-4444-4444-8444-444444444444")
        seats = [make_seat("rd1", "active", activated_at="2026-01-01T00:00:00Z")]
        first = eb.generate_monthly_invoice(client, seats, period_start, period_end)
        self.assertEqual(first["billableSeats"], 1)
        seats.append(make_seat("rd2", "active", activated_at="2026-01-01T00:00:00Z", account_id="acct-rd2"))
        second = eb.generate_monthly_invoice(client, seats, period_start, period_end)
        self.assertEqual(second["id"], first["id"])
        self.assertEqual(second["billableSeats"], 2)



def six_active_seats():
    period_start, _ = JULY
    return [
        make_seat(f"seat{i}", "active", activated_at="2026-01-01T00:00:00Z", account_id=f"acct{i}")
        for i in range(6)
    ]


def raw_metrics_for(account_ids):
    """每人 7/5 一通 10 分鐘、7/12 一通 4 分鐘；前兩位有用藥與通知紀錄。"""
    calls = [
        {"account_id": aid, "amount": -1, "source_ref": f"{aid}-{day}", "created_at": f"2026-07-{day}T10:{m:02d}:00+00:00"}
        for aid in account_ids for day, minutes in (("05", 10), ("12", 4)) for m in range(minutes)
    ]
    doses, notices = [], []
    if len(account_ids) > 0:
        doses += [{"account_id": account_ids[0], "status": st} for st in ("taken", "taken", "scheduled")]
        notices.append({"account_id": account_ids[0], "event_type": "health_alert", "delivered": True})
    if len(account_ids) > 1:
        doses += [{"account_id": account_ids[1], "status": st} for st in ("missed", "skipped", "snoozed")]
        notices.append({"account_id": account_ids[1], "event_type": "family_relay", "delivered": True})
    if len(account_ids) > 2:
        notices.append({"account_id": account_ids[2], "event_type": "health_alert", "delivered": False})
    return {"callMinutes": calls, "doseEvents": doses, "familyNotices": notices}


class FakeReportBackend:
    """只認得正式庫真的有在寫的表；問到別張（例如從沒人寫過的分析表）就當場失敗。"""

    def __init__(self, tables):
        self.tables, self.queries = tables, []

    def enabled(self):
        return True

    def _select_paged(self, table, query, limit):
        self.queries.append((table, query))
        rows = self.tables[table]
        for key in ("account_id", "actor_person_id"):
            if str(query.get(key, "")).startswith("in.("):
                wanted = query[key][4:-1].split(",")
                rows = [r for r in rows if r.get(key) in wanted]
        return rows[:limit]


class ESGReportRealDataTests(unittest.TestCase):
    """2026-12-23：月報原本讀五張沒有人寫的分析表，有客戶時通話與通知會全部印成 0。"""

    def tables(self):
        return {
            "credit_ledger": [
                {"account_id": "acct0", "amount": -1, "source_ref": "call-1", "created_at": "2026-07-01T10:00:00+00:00"},
                {"account_id": "acct0", "amount": -1, "source_ref": "call-1", "created_at": "2026-07-01T10:01:00+00:00"},
                # 台灣 7/3 早上六點＝世界時間 7/2 22:00，跟同一天晚上那通算同一天
                {"account_id": "acct1", "amount": -1, "source_ref": "call-2", "created_at": "2026-07-02T22:00:00+00:00"},
                {"account_id": "acct1", "amount": -1, "source_ref": "call-3", "created_at": "2026-07-03T12:00:00+00:00"},
            ],
            "medication_dose_events": [{"account_id": "acct0", "status": "taken"}, {"account_id": "acct1", "status": "missed"}],
            "persons": [{"id": f"elder{i}", "account_id": f"acct{i}"} for i in range(6)],
            "notification_events": [
                {"event_type": "health_alert", "actor_person_id": "elder0", "recipient_person_id": "daughter",
                 "notification_deliveries": [{"status": "failed"}, {"status": "accepted"}]},
                {"event_type": "health_alert", "actor_person_id": "elder1", "recipient_person_id": "son",
                 "notification_deliveries": [{"status": "failed"}]},
                {"event_type": "health_alert", "actor_person_id": "someone-else", "recipient_person_id": "x",
                 "notification_deliveries": [{"status": "accepted"}]},
            ],
        }

    def test_numbers_come_from_records_the_system_really_writes(self):
        backend = FakeReportBackend(self.tables())
        client, seats = make_client(seatQuota=10), six_active_seats()
        raw = eb.gather_esg_metrics(client, seats, *JULY, backend=backend)
        report = eb.build_esg_report(client, seats, *JULY, invoices=[], raw_metrics=raw)
        s2, s3, s4 = (report["sections"][k] for k in ("companionship", "care", "familyValue"))
        self.assertEqual(s2["avgWeeklyCallCount"], round(3 / 6 / (31 / 7), 2))
        self.assertEqual(s2["avgCallMinutes"], round(4 / 3, 1))
        self.assertEqual(s2["chatDayRatio"], round(2 / (6 * 31), 4))
        self.assertEqual(s2["activeAccountRatio"], round(2 / 6, 4))
        self.assertEqual(s3["medicationCompletionRate"], 0.5)
        self.assertEqual(s3["safetyNoticesSent"], 1)  # 沒送成功的、不是這家公司的都不算
        self.assertEqual(s4["familiesNotifiedRatio"], round(1 / 6, 4))
        ledger = next(q for t, q in backend.queries if t == "credit_ledger")
        self.assertEqual(ledger["and"], "(created_at.gte.2026-06-30T16:00:00Z,created_at.lt.2026-07-31T16:00:00Z)")

    def test_many_accounts_are_fetched_in_batches(self):
        backend = FakeReportBackend({t: [] for t in self.tables()})
        seats = [make_seat(f"s{i}", "active", activated_at="2026-01-01T00:00:00Z", account_id=f"a{i}") for i in range(120)]
        eb.gather_esg_metrics(make_client(), seats, *JULY, backend=backend)
        self.assertEqual(sum(1 for t, _ in backend.queries if t == "credit_ledger"), 3)

    def test_unreadable_or_incomplete_data_never_becomes_zero(self):
        class Broken(FakeReportBackend):
            def _select_paged(self, table, query, limit):
                raise RuntimeError("db down")
        with self.assertRaises(RuntimeError):
            eb.gather_esg_metrics(make_client(), six_active_seats(), *JULY, backend=Broken({}))
        tables = self.tables()
        tables["credit_ledger"] = tables["credit_ledger"][:1] * eb._REPORT_ROW_LIMIT
        with self.assertRaisesRegex(RuntimeError, "truncated"):
            eb.gather_esg_metrics(make_client(), six_active_seats(), *JULY, backend=FakeReportBackend(tables))
        report = eb.build_esg_report(
            make_client(seatQuota=10), six_active_seats(), *JULY, invoices=[],
            raw_metrics={"callMinutes": None, "doseEvents": None, "familyNotices": None},
        )
        self.assertNotIn("每週對話", report["sections"]["gri"]["griNarrative"])
        self.assertNotIn(">0 次<", eb.render_esg_report_html(report))

    def test_report_never_claims_emergency_response_or_shows_sales_notes(self):
        page = eb.render_esg_report_html(eb.build_esg_report(
            make_client(seatQuota=20), six_active_seats(), *JULY, invoices=[],
            raw_metrics=raw_metrics_for([s["accountId"] for s in six_active_seats()]),
        ))
        for word in ("接住", "續約", "談判", "有意義陪伴"):
            self.assertNotIn(word, page)
        self.assertIn("不是即時通報或緊急救援服務", page)


class ESGReportSuppressionTests(unittest.TestCase):
    def test_cohort_of_6_shows_real_numbers(self):
        period_start, period_end = JULY
        client = make_client(seatQuota=10)
        seats = six_active_seats()
        account_ids = [s["accountId"] for s in seats]
        report = eb.build_esg_report(
            client, seats, period_start, period_end,
            invoices=[], raw_metrics=raw_metrics_for(account_ids),
        )
        companionship = report["sections"]["companionship"]
        self.assertFalse(companionship["suppressed"])
        self.assertEqual(companionship["sampleSize"], 6)
        self.assertEqual(companionship["avgWeeklyCallCount"], round(12 / 6 / (31 / 7), 2))
        self.assertEqual(companionship["avgCallMinutes"], 7.0)
        care = report["sections"]["care"]
        self.assertFalse(care["suppressed"])
        self.assertEqual(care["medicationCompletionRate"], 0.5)  # 2 已服用 ／（2 已服用＋1 錯過＋1 略過）
        self.assertEqual(care["safetyNoticesSent"], 1)
        family = report["sections"]["familyValue"]
        self.assertFalse(family["suppressed"])
        self.assertEqual(family["familiesNotifiedRatio"], round(2 / 6, 4))
        coverage = report["sections"]["coverage"]
        self.assertEqual(coverage["activeSeats"], 6)
        self.assertFalse(coverage["lowUtilizationFlag"])  # 6/10 = 60% >= 50%

    def test_cohort_under_5_suppresses_behavioural_sections_but_keeps_coverage(self):
        period_start, period_end = JULY
        client = make_client(seatQuota=10)
        seats = [
            make_seat(f"seat{i}", "active", activated_at="2026-01-01T00:00:00Z", account_id=f"acct{i}")
            for i in range(3)
        ]
        account_ids = [s["accountId"] for s in seats]
        report = eb.build_esg_report(
            client, seats, period_start, period_end,
            invoices=[], raw_metrics=raw_metrics_for(account_ids),
        )
        for key in ("companionship", "care", "familyValue"):
            section = report["sections"][key]
            self.assertTrue(section["suppressed"], f"{key} should be suppressed with cohort<5")
            # sampleSize 本身也是「該組數字」，遮蔽時要換成粗粒度標記，不留精確整數
            # （例如「這家公司只有 3 個人」）——2026-07-20 補：光看 suppressed 旗標不夠，
            # sampleSize 也要真的被清掉，見 enforce_privacy_guard() 規則 3b。
            self.assertEqual(section["sampleSize"], eb.SUPPRESSED_SAMPLE_SIZE_LABEL)
            for field, value in section.items():
                if field in ("sampleSize", "suppressed"):
                    continue
                self.assertIsNone(value, f"{key}.{field} should be None when suppressed")
        # 涵蓋與參與是合約層級數字，即使 cohort < 5 仍然照常呈現（不受規則 3 限制）
        coverage = report["sections"]["coverage"]
        self.assertEqual(coverage["activeSeats"], 3)
        # 一個違反規則 3 的報告不該通過隱私鐵律；正確遮蔽過的報告要能通過
        eb.enforce_privacy_guard(report)

    def test_low_utilization_flag_below_50_percent(self):
        period_start, period_end = JULY
        client = make_client(seatQuota=10)
        seats = [
            make_seat(f"seat{i}", "active", activated_at="2026-01-01T00:00:00Z", account_id=f"acct{i}")
            for i in range(4)
        ]
        account_ids = [s["accountId"] for s in seats]
        report = eb.build_esg_report(
            client, seats, period_start, period_end,
            invoices=[], raw_metrics=raw_metrics_for(account_ids),
        )
        self.assertTrue(report["sections"]["coverage"]["lowUtilizationFlag"])  # 4/10 = 40%


class ESGReportOverdueBlockTests(unittest.TestCase):
    def test_overdue_7_days_or_more_blocks_report_but_invoice_still_generated(self):
        period_start, period_end = JULY
        client = make_client(unitPriceTwd=3000)
        seats = [make_seat("a", "active", activated_at="2026-01-01T00:00:00Z")]
        overdue_invoices = [{"status": "issued", "dueDate": "2026-07-10", "paidAt": None, "totalTwd": 5000}]
        result = eb.run_monthly_close_for_client(
            client, seats, period_start, period_end,
            existing_invoices=overdue_invoices, today=date(2026, 7, 20), persist_invoice=False,
        )
        self.assertIsNotNone(result["invoice"])
        self.assertEqual(result["invoice"]["billableSeats"], 1)
        self.assertIsNone(result["report"])
        self.assertEqual(result["reportBlocked"]["reason"], "overdue")
        self.assertEqual(result["reportBlocked"]["overdueDays"], 10)

    def test_not_yet_overdue_produces_report_normally(self):
        period_start, period_end = JULY
        client = make_client(unitPriceTwd=3000, seatQuota=1)
        seats = [make_seat("a", "active", activated_at="2026-01-01T00:00:00Z")]
        recent_invoices = [{"status": "issued", "dueDate": "2026-07-18", "paidAt": None, "totalTwd": 5000}]
        result = eb.run_monthly_close_for_client(
            client, seats, period_start, period_end,
            existing_invoices=recent_invoices, today=date(2026, 7, 20), persist_invoice=False,
            raw_metrics=raw_metrics_for(["a"]),
        )
        self.assertIsNotNone(result["report"])
        self.assertIsNone(result["reportBlocked"])



def valid_report_fixture(cohort_size=6):
    period_start, period_end = JULY
    client = make_client(seatQuota=10)
    seats = [
        make_seat(f"seat{i}", "active", activated_at="2026-01-01T00:00:00Z", account_id=f"acct{i}")
        for i in range(cohort_size)
    ]
    account_ids = [s["accountId"] for s in seats]
    return eb.build_esg_report(
        client, seats, period_start, period_end,
        invoices=[], raw_metrics=raw_metrics_for(account_ids),
    )


class PrivacyGuardCleanPassTests(unittest.TestCase):
    """對照組：正確組出來的報告（不管有沒有觸發遮蔽）都應該順利通過，不誤殺。"""

    def test_well_formed_report_with_enough_cohort_passes(self):
        report = valid_report_fixture(cohort_size=6)
        self.assertTrue(eb.enforce_privacy_guard(report))

    def test_well_formed_report_with_small_cohort_passes(self):
        report = valid_report_fixture(cohort_size=2)
        self.assertTrue(eb.enforce_privacy_guard(report))


class PrivacyGuardRule1NameLeakTests(unittest.TestCase):
    """規則 1：不得含任何長輩姓名、帳號識別、聯絡方式——故意塞一個長輩姓名欄位，應被擋下。"""

    def test_resident_name_field_is_blocked(self):
        report = copy.deepcopy(valid_report_fixture())
        report["sections"]["coverage"]["residentName"] = "王小明"
        with self.assertRaises(eb.PrivacyViolationError) as ctx:
            eb.enforce_privacy_guard(report)
        self.assertIn("規則1", str(ctx.exception))

    def test_raw_account_id_leaked_into_wrong_field_is_blocked(self):
        report = copy.deepcopy(valid_report_fixture())
        # 把一個帳號 UUID 錯塞進不該放識別碼的欄位（不是 id 欄位）
        report["sections"]["companionship"]["debugAccountRef"] = "acct-11111111-1111-4111-8111-111111111111"
        with self.assertRaises(eb.PrivacyViolationError):
            eb.enforce_privacy_guard(report)


class PrivacyGuardRule2ConversationLeakTests(unittest.TestCase):
    """規則 2：不得含任何對話內容或摘要片段——故意塞一段對話摘要，應被擋下。"""

    def test_conversation_summary_field_is_blocked(self):
        report = copy.deepcopy(valid_report_fixture())
        report["sections"]["companionship"]["conversationSummary"] = "長輩今天說想念孫子，情緒穩定，聊了半小時。"
        with self.assertRaises(eb.PrivacyViolationError) as ctx:
            eb.enforce_privacy_guard(report)
        self.assertIn("規則2", str(ctx.exception))

    def test_long_free_text_in_unexpected_field_is_blocked(self):
        report = copy.deepcopy(valid_report_fixture())
        long_text = "這是一段超過一百個字的可疑文字內容，" * 10
        report["sections"]["care"]["extraDebugNote"] = long_text
        with self.assertRaises(eb.PrivacyViolationError):
            eb.enforce_privacy_guard(report)


class PrivacyGuardRule3SmallGroupTests(unittest.TestCase):
    """規則 3：分組人數 < 5 時不單獨呈現——要真的遮蔽，不是只標注 suppressed 就算數。
    2026-07-20 補：蘇菲 review 發現原本的檢查只查「有沒有標 suppressed」，沒查
    「標了 suppressed 之後數字是不是真的被清掉」——這一段補上那道漏掉的防線。"""

    def test_small_sample_claimed_unsuppressed_is_blocked(self):
        """漏標的情況：sampleSize < 5 卻沒標 suppressed。"""
        report = copy.deepcopy(valid_report_fixture(cohort_size=6))
        report["sections"]["companionship"]["sampleSize"] = 3
        report["sections"]["companionship"]["suppressed"] = False
        with self.assertRaises(eb.PrivacyViolationError) as ctx:
            eb.enforce_privacy_guard(report)
        self.assertIn("規則3", str(ctx.exception))

    def test_suppressed_flag_true_but_metric_number_still_present_is_blocked(self):
        """故意違反 → 應被擋下：標了 suppressed=True，但其中一個行為指標數字沒被清掉
        （只標注、沒有真的遮蔽）——這正是 4.4 規則 3『要有實際的遮蔽邏輯，不是只標注』
        要擋的情況，也是這次補的洞本身。"""
        report = copy.deepcopy(valid_report_fixture(cohort_size=3))
        self.assertTrue(report["sections"]["companionship"]["suppressed"])
        # 模擬「忘記把數字清成 None」的 bug：suppressed 旗標是對的，數字卻還留著
        report["sections"]["companionship"]["avgCallMinutes"] = 12.5
        with self.assertRaises(eb.PrivacyViolationError) as ctx:
            eb.enforce_privacy_guard(report)
        self.assertIn("規則3", str(ctx.exception))
        self.assertIn("avgCallMinutes", str(ctx.exception))

    def test_suppressed_flag_true_but_raw_sampleSize_int_still_present_is_blocked(self):
        """故意違反 → 應被擋下：sampleSize 沒被換成 SUPPRESSED_SAMPLE_SIZE_LABEL、
        還留著精確整數（例如 3）——sampleSize 本身也算『該組數字』，不能因為
        其他指標都清乾淨了就放過它，見 build_esg_report() 對 sampleSize 的遮蔽決定。"""
        report = copy.deepcopy(valid_report_fixture(cohort_size=3))
        self.assertEqual(report["sections"]["care"]["sampleSize"], eb.SUPPRESSED_SAMPLE_SIZE_LABEL)
        report["sections"]["care"]["sampleSize"] = 3  # 故意還原成精確整數
        with self.assertRaises(eb.PrivacyViolationError) as ctx:
            eb.enforce_privacy_guard(report)
        self.assertIn("規則3", str(ctx.exception))
        self.assertIn("sampleSize", str(ctx.exception))

    def test_correctly_suppressed_small_sample_passes(self):
        """正確對照組：sampleSize 已換成 <5 標記、所有行為指標數字都清成 None、
        suppressed=True——這是 build_esg_report() 對小樣本公司的正常輸出，應該通過。"""
        report = copy.deepcopy(valid_report_fixture(cohort_size=3))
        # build_esg_report 本來就會正確標記 suppressed=True 並把 sampleSize 換成 <5，
        # 這裡只是再次確認守門有放行，不是誤殺正常報告。
        self.assertTrue(report["sections"]["companionship"]["suppressed"])
        self.assertEqual(report["sections"]["companionship"]["sampleSize"], eb.SUPPRESSED_SAMPLE_SIZE_LABEL)
        self.assertIsNone(report["sections"]["companionship"]["avgCallMinutes"])
        self.assertTrue(eb.enforce_privacy_guard(report))


class PrivacyGuardRule4IndividualListTests(unittest.TestCase):
    """規則 4：只准彙總數字與比例——故意塞一份逐人清單，應被擋下。"""

    def test_per_person_breakdown_list_is_blocked(self):
        report = copy.deepcopy(valid_report_fixture())
        report["sections"]["care"]["perPersonBreakdown"] = [
            {"personRef": "p1", "completedCount": 3},
            {"personRef": "p2", "completedCount": 1},
        ]
        with self.assertRaises(eb.PrivacyViolationError) as ctx:
            eb.enforce_privacy_guard(report)
        self.assertIn("規則4", str(ctx.exception))



class HtmlRenderingTests(unittest.TestCase):
    def test_render_invoice_html_contains_key_figures(self):
        period_start, period_end = JULY
        client = make_client(unitPriceTwd=3000)
        seats = [make_seat("a", "active", activated_at="2026-01-01T00:00:00Z")]
        invoice = eb.build_invoice_draft(client, seats, period_start, period_end)
        rendered = eb.render_invoice_html(invoice, client)
        self.assertIn("<!DOCTYPE html>", rendered)
        self.assertIn(invoice["invoiceNo"], rendered)
        self.assertIn("測試股份有限公司", rendered)
        self.assertIn(eb._fmt_money(invoice["totalTwd"]), rendered)
        self.assertIn("草稿", rendered)  # draft 狀態要有標記，避免被誤當正式單據寄出

    def test_render_invoice_html_escapes_client_name(self):
        client = make_client(name="<script>alert(1)</script>")
        period_start, period_end = JULY
        seats = []
        invoice = eb.build_invoice_draft(client, seats, period_start, period_end)
        rendered = eb.render_invoice_html(invoice, client)
        self.assertNotIn("<script>alert(1)</script>", rendered)
        self.assertIn("&lt;script&gt;", rendered)

    def test_render_esg_report_html_runs_privacy_guard_and_renders(self):
        report = valid_report_fixture(cohort_size=6)
        rendered = eb.render_esg_report_html(report)
        self.assertIn("<!DOCTYPE html>", rendered)
        self.assertIn("測試股份有限公司", rendered)
        self.assertIn("ESG 成效月報", rendered)

    def test_render_esg_report_html_blocks_on_tampered_report(self):
        report = copy.deepcopy(valid_report_fixture(cohort_size=6))
        report["sections"]["coverage"]["residentName"] = "王小明"
        with self.assertRaises(eb.PrivacyViolationError):
            eb.render_esg_report_html(report)


class MonthlyCloseBatchTests(unittest.TestCase):
    def test_run_monthly_close_produces_invoice_and_report_per_client(self):
        client_a = make_client(id="aaaaaaaa-1111-4111-8111-111111111111", name="甲公司", unitPriceTwd=3000, seatQuota=10)
        client_b = make_client(id="bbbbbbbb-2222-4222-8222-222222222222", name="乙公司（逾期）", unitPriceTwd=2000, seatQuota=5)
        seats_by_client = {
            client_a["id"]: [
                make_seat(f"a{i}", "active", activated_at="2026-01-01T00:00:00Z", account_id=f"a-acct{i}")
                for i in range(6)
            ],
            client_b["id"]: [
                make_seat("b0", "active", activated_at="2026-01-01T00:00:00Z", account_id="b-acct0"),
            ],
        }

        def fake_list_seats(client_id=None, **kwargs):
            return seats_by_client.get(client_id, [])

        original_list_seats = eb.enterprise_seats.list_seats
        eb.enterprise_seats.list_seats = fake_list_seats
        try:
            for cid, seats in seats_by_client.items():
                for seat in seats:
                    eb.gather_esg_metrics  # sanity import touch (no-op)
            results = eb.run_monthly_close(
                period_start=JULY[0], period_end=JULY[1],
                clients=[client_a, client_b], persist_invoice=False,
            )
        finally:
            eb.enterprise_seats.list_seats = original_list_seats

        self.assertIn(client_a["id"], results)
        self.assertIn(client_b["id"], results)
        result_a = results[client_a["id"]]
        self.assertEqual(result_a["invoice"]["billableSeats"], 6)
        self.assertEqual(result_a["invoice"]["totalTwd"], round(6 * 3000 * 1.05))
        self.assertIsNotNone(result_a["report"])
        self.assertIsNone(result_a["reportBlocked"])

        result_b = results[client_b["id"]]
        self.assertEqual(result_b["invoice"]["billableSeats"], 1)
        # 乙公司沒有帶任何逾期發票資料進來（existing_invoices 沒給 → 內部會去查 list_invoices，
        # 在乾淨的本機 store 裡查不到任何 issued 單 → 視為未逾期），報告應正常產出。
        self.assertIsNotNone(result_b["report"])



class FakeSupabaseBackend:
    """假造一個『Supabase 已連線』的 backend，驗證 5.2 六個收款欄位真的會被送進
    payload（不是被 _invoice_item_to_supabase_row 過濾掉），也真的能從『回傳的 row』
    讀回來。不接真的網路，但走的是跟正式環境一樣的 save_invoice() → _upsert_invoice_remote()
    → backend._request() 這條路，不是本地 JSON 備援在幫忙掩護。"""

    def __init__(self):
        self._rows_by_invoice_no = {}
        self.last_payload = None

    def enabled(self):
        return True

    def _is_uuid(self, value):
        return isinstance(value, str) and len(value) == 36 and value.count("-") == 4

    def _request(self, method, table, query=None, payload=None, prefer=None):
        assert table == "enterprise_invoices"
        assert method == "POST"
        self.last_payload = dict(payload)
        row = dict(payload)
        row.setdefault("id", "99999999-9999-4999-8999-999999999999")
        row.setdefault("created_at", "2026-07-20T00:00:00Z")
        row["updated_at"] = "2026-07-20T00:00:00Z"
        self._rows_by_invoice_no[row["invoice_no"]] = row
        return [row]

    def _select(self, table, query):
        assert table == "enterprise_invoices"
        return list(self._rows_by_invoice_no.values())

    def _first(self, table, query):
        rows = self._select(table, query)
        return rows[0] if rows else None


class InvoiceSupabaseFieldRoundTripTests(unittest.TestCase):
    """需求單 5.2：確認六個收款欄位真的能寫進 Supabase payload、也真的讀得回來。"""

    def test_invoice_status_enum_includes_invoiced(self):
        self.assertIn("invoiced", eb.INVOICE_STATUSES)

    def test_unset_payment_fields_send_null_not_zero_or_missing(self):
        period_start, period_end = JULY
        client = make_client(unitPriceTwd=3000)
        seats = [make_seat("a", "active", activated_at="2026-01-01T00:00:00Z")]
        draft = eb.build_invoice_draft(client, seats, period_start, period_end)
        row = eb._invoice_item_to_supabase_row(draft)
        for column in ("sent_at", "paid_at", "paid_amount_twd", "payment_note",
                       "invoice_number", "invoice_issued_at"):
            self.assertIn(column, row, f"{column} 不該從 payload 消失")
            self.assertIsNone(row[column], f"{column} 未設值時應送 null，不是 0 或空字串")

    def test_five_two_fields_round_trip_through_fake_supabase_backend(self):
        period_start, period_end = JULY
        client = make_client(unitPriceTwd=3000)
        seats = [make_seat("a", "active", activated_at="2026-01-01T00:00:00Z")]
        draft = eb.build_invoice_draft(client, seats, period_start, period_end)
        draft.update({
            "status": "paid",
            "sentAt": "2026-08-01T09:00:00Z",
            "paidAt": "2026-08-10T10:00:00Z",
            "paidAmountTwd": 3150,
            "paymentNote": "匯款帳號末五碼 12345",
            "invoiceNumber": "AB12345678",
            "invoiceIssuedAt": "2026-08-11T00:00:00Z",
        })

        fake_backend = FakeSupabaseBackend()
        with patch.object(eb, "_backend", return_value=fake_backend):
            saved = eb.save_invoice(draft)

            # 送出去的 payload 真的帶了六欄，型別／值都對得上
            self.assertEqual(fake_backend.last_payload["sent_at"], "2026-08-01T09:00:00Z")
            self.assertEqual(fake_backend.last_payload["paid_at"], "2026-08-10T10:00:00Z")
            self.assertEqual(fake_backend.last_payload["paid_amount_twd"], 3150)
            self.assertEqual(fake_backend.last_payload["payment_note"], "匯款帳號末五碼 12345")
            self.assertEqual(fake_backend.last_payload["invoice_number"], "AB12345678")
            self.assertEqual(fake_backend.last_payload["invoice_issued_at"], "2026-08-11T00:00:00Z")

            # save_invoice() 回傳值（已經過 _invoice_row_to_item 正規化）六欄都讀得回來
            self.assertEqual(saved["sentAt"], "2026-08-01T09:00:00Z")
            self.assertEqual(saved["paidAt"], "2026-08-10T10:00:00Z")
            self.assertEqual(saved["paidAmountTwd"], 3150)
            self.assertEqual(saved["paymentNote"], "匯款帳號末五碼 12345")
            self.assertEqual(saved["invoiceNumber"], "AB12345678")
            self.assertEqual(saved["invoiceIssuedAt"], "2026-08-11T00:00:00Z")
            self.assertEqual(saved["status"], "paid")

            # 再走一次 list_invoices()／get_invoice()（同一個假 backend），確認查詢路徑也讀得回來
            fetched = eb.get_invoice(saved["id"])
            self.assertEqual(fetched["paidAmountTwd"], 3150)
            self.assertEqual(fetched["invoiceNumber"], "AB12345678")
            listed = eb.list_invoices(client_id=CLIENT_ID)
            self.assertTrue(any(i["invoiceNo"] == draft["invoiceNo"] and i["paidAt"] == "2026-08-10T10:00:00Z" for i in listed))

    def test_zero_is_a_valid_paid_amount_and_is_not_confused_with_unset(self):
        """paid_amount_twd 的 check 是 >= 0，0 是合法值（例如全額折讓／贈送），
        不該被 item.get(...) or 0 這種寫法誤判成『沒填』。"""
        period_start, period_end = JULY
        client = make_client(unitPriceTwd=3000)
        seats = [make_seat("a", "active", activated_at="2026-01-01T00:00:00Z")]
        draft = eb.build_invoice_draft(client, seats, period_start, period_end)
        draft["paidAmountTwd"] = 0
        row = eb._invoice_item_to_supabase_row(draft)
        self.assertEqual(row["paid_amount_twd"], 0)
        self.assertIsNotNone(row["paid_amount_twd"])



def make_billing_settings(**overrides):
    """需求單二次補充（2026-07-20）：開票方／收款帳戶設定，跟 enterprise_seats.py
    normalize_billing_settings() 走同一套 camelCase 欄位，確保跟真實資料路徑形狀一致。"""
    payload = {
        "issuerCompanyName": "借用抬頭股份有限公司",
        "issuerTaxId": "87654321",
        "issuerAddress": "台北市大安區借用路 99 號",
        "issuerPhone": "02-1234-5678",
        "issuerContactName": "陳小華",
        "bankName": "測試銀行",
        "bankBranch": "測試分行",
        "bankAccountName": "借用抬頭股份有限公司",
        "bankAccountNo": "1234567890123",
        "paymentTermsDays": 15,
        "invoiceFooterNote": "本單為代收轉付性質，如有疑問請洽窗口。",
    }
    payload.update(overrides)
    return enterprise_seats.normalize_billing_settings(payload)


class ComputeDueDateSettingsTests(unittest.TestCase):
    """付款期限可由後台 paymentTermsDays 設定，讀不到／無效值退回 15。"""

    def test_default_still_15_days_when_no_override_given(self):
        _, period_end = JULY
        self.assertEqual(eb.compute_due_date(period_end), date(2026, 8, 15))

    def test_custom_payment_terms_days_is_respected(self):
        _, period_end = JULY
        self.assertEqual(eb.compute_due_date(period_end, 30), date(2026, 8, 30))

    def test_invalid_payment_terms_days_falls_back_to_default(self):
        _, period_end = JULY
        for bad_value in (None, 0, -5, "15", 15.5, True):
            with self.subTest(bad_value=bad_value):
                self.assertEqual(eb.compute_due_date(period_end, bad_value), date(2026, 8, 15))


class BuildInvoiceDraftUsesSettingsTests(unittest.TestCase):
    """build_invoice_draft() 用注入的 settings 算 dueDate，不用重新查一次。"""

    def test_due_date_follows_injected_payment_terms_days(self):
        period_start, period_end = JULY
        client = make_client(unitPriceTwd=3000)
        seats = [make_seat("a", "active", activated_at="2026-01-01T00:00:00Z")]
        settings = make_billing_settings(paymentTermsDays=20)
        draft = eb.build_invoice_draft(client, seats, period_start, period_end, settings=settings)
        self.assertEqual(draft["dueDate"], "2026-08-20")

    def test_no_settings_injected_falls_back_to_default_due_date(self):
        period_start, period_end = JULY
        client = make_client(unitPriceTwd=3000)
        seats = [make_seat("a", "active", activated_at="2026-01-01T00:00:00Z")]
        draft = eb.build_invoice_draft(client, seats, period_start, period_end)
        self.assertEqual(draft["dueDate"], "2026-08-15")


class RenderInvoiceHtmlBillingSettingsTests(unittest.TestCase):
    """需求單二次補充：開票方／收款帳戶不能寫死，且未設定時不准靜默印空白。"""

    def _draft(self):
        period_start, period_end = JULY
        client = make_client(unitPriceTwd=3000)
        seats = [make_seat("a", "active", activated_at="2026-01-01T00:00:00Z")]
        return eb.build_invoice_draft(client, seats, period_start, period_end), client

    def test_unconfigured_settings_shows_prominent_warning_not_blank(self):
        draft, client = self._draft()
        empty_settings = enterprise_seats.normalize_billing_settings(None)
        self.assertFalse(enterprise_seats.is_billing_settings_configured(empty_settings))
        rendered = eb.render_invoice_html(draft, client, settings=empty_settings)
        self.assertIn("尚未設定開票資訊", rendered)
        self.assertIn("尚未設定收款帳戶", rendered)
        self.assertIn('class="warning-banner"', rendered)  # 警示區塊真的被插入，不是只有樣式表定義
        # 沒設定時不准出現正常欄位的標籤（那些欄位本來就沒有東西可印，
        # 印出來只會是「統一編號：—」這種看起來像故障、不是明顯警示的空白）
        self.assertNotIn("匯款銀行：", rendered)
        self.assertNotIn("戶名：", rendered)

    def test_default_no_settings_argument_also_shows_warning(self):
        """呼叫端完全不傳 settings（既有呼叫慣例）時，內部即時查目前設定；
        測試環境的本地備援檔不存在，等於尚未設定，一樣要印警示，不能悄悄印空白。"""
        draft, client = self._draft()
        rendered = eb.render_invoice_html(draft, client)
        self.assertIn("尚未設定開票資訊", rendered)

    def test_configured_settings_shows_real_issuer_and_bank_info(self):
        draft, client = self._draft()
        settings = make_billing_settings()
        rendered = eb.render_invoice_html(draft, client, settings=settings)
        self.assertNotIn("尚未設定開票資訊", rendered)
        self.assertNotIn("尚未設定收款帳戶", rendered)
        # 樣式表本身永遠定義 .warning-banner 這個 class（CSS 規則不代表有用到），
        # 真正要驗證的是「有沒有實際插入這個警示區塊」，查 class 屬性的用法而不是查
        # class 名稱這個子字串（子字串一定會命中樣式表，不能拿來判斷警示有沒有顯示）。
        self.assertNotIn('class="warning-banner"', rendered)
        self.assertIn("借用抬頭股份有限公司", rendered)
        self.assertIn("87654321", rendered)
        self.assertIn("測試銀行", rendered)
        self.assertIn("測試分行", rendered)
        self.assertIn("1234567890123", rendered)
        self.assertIn("本單為代收轉付性質，如有疑問請洽窗口。", rendered)

    def test_configured_but_optional_fields_blank_shows_dash_not_warning(self):
        """核心四欄（抬頭／銀行／戶名／帳號）都填了，選填欄位（電話／聯絡人／分行／
        備註）沒填——這是正常狀態，不該觸發警示，只是那幾行顯示「—」。"""
        draft, client = self._draft()
        settings = make_billing_settings(issuerPhone=None, issuerContactName=None, bankBranch=None, invoiceFooterNote=None)
        rendered = eb.render_invoice_html(draft, client, settings=settings)
        self.assertNotIn("尚未設定開票資訊", rendered)
        self.assertIn("電話：—", rendered)
        self.assertIn("聯絡人：—", rendered)

    def test_bank_account_number_never_appears_in_log_output(self):
        """帳號是敏感資料，請款單上要印完整帳號給客戶匯款，但不准寫進任何記錄檔／
        稽核紀錄——用 assertNoLogs 直接驗證這次呼叫完全沒有觸發任何 log 輸出
        （不是『log 了但沒印帳號』，是這整條路徑本來就不該 log 任何東西）。"""
        draft, client = self._draft()
        settings = make_billing_settings(bankAccountNo="9999888877776666")
        try:
            with self.assertNoLogs(eb.LOGGER):
                rendered = eb.render_invoice_html(draft, client, settings=settings)
        except AttributeError:
            # assertNoLogs 是 Python 3.10+ 才有；用備援寫法確認同一件事：
            # 直接掛一個 handler 攔截所有 log record，檢查帳號字串沒出現在任何一筆裡。
            import logging
            records = []
            handler = logging.Handler()
            handler.emit = lambda record: records.append(record.getMessage())
            eb.LOGGER.addHandler(handler)
            try:
                rendered = eb.render_invoice_html(draft, client, settings=settings)
            finally:
                eb.LOGGER.removeHandler(handler)
            for message in records:
                self.assertNotIn("9999888877776666", message)
        self.assertIn("9999888877776666", rendered)  # 帳號本來就該出現在請款單本文裡


class InvoiceHtmlSnapshotTests(unittest.TestCase):
    """2026-07-20 三次需求：get_invoice_html() 是「取出可下載請款單 HTML」唯一入口——
    draft 即時重繪最新設定；issued 之後一律回凍結快照，不管設定後來怎麼改。"""

    def setUp(self):
        self.client = make_client()
        enterprise_seats.upsert_client(self.client)

    def test_draft_invoice_has_no_snapshot_and_live_renders(self):
        period_start, period_end = JULY
        seats = [make_seat("dh1", "active", activated_at="2026-01-01T00:00:00Z")]
        draft = eb.generate_monthly_invoice(self.client, seats, period_start, period_end, persist=True)
        self.assertIsNone(draft.get("invoiceHtmlSnapshot"))
        rendered = eb.get_invoice_html(draft["id"])
        self.assertIn("<!DOCTYPE html>", rendered)
        self.assertIn(draft["invoiceNo"], rendered)

    def test_issued_invoice_returns_frozen_snapshot_even_after_settings_change(self):
        period_start, period_end = JULY
        seats = [make_seat("dh2", "active", activated_at="2026-01-01T00:00:00Z")]
        draft = eb.generate_monthly_invoice(self.client, seats, period_start, period_end, persist=True)
        old_settings = make_billing_settings(bankAccountNo="1111100000011111")
        frozen_html = eb.render_invoice_html(draft, self.client, settings=old_settings)
        updated = dict(draft)
        updated["status"] = "issued"
        updated["invoiceHtmlSnapshot"] = frozen_html
        saved = eb.save_invoice(updated)
        rendered = eb.get_invoice_html(saved["id"])
        self.assertIn("1111100000011111", rendered)
        # 帳務對帳的核心保證：就算之後改了收款帳號，這張已寄出的單重下載仍是原樣，
        # 不會偷偷冒出新帳號讓人誤匯錯地方。
        self.assertNotIn("9999900000099999", rendered)

    def test_missing_invoice_returns_none(self):
        self.assertIsNone(eb.get_invoice_html("not-a-real-id"))


class ReportPersistenceTests(unittest.TestCase):
    """2026-07-20 三次需求：ESG 月報一算完就整份凍結存檔——save_report()／list_reports()／
    get_report() 三個入口。"""

    def setUp(self):
        self.client = make_client()
        enterprise_seats.upsert_client(self.client)

    def _fresh_report(self, cohort_size=6):
        return valid_report_fixture(cohort_size=cohort_size)

    def test_save_report_then_get_report_round_trips(self):
        report = self._fresh_report()
        saved = eb.save_report(report, invoice_id="fake-invoice-id")
        self.assertTrue(saved.get("id"))
        self.assertEqual(saved["enterpriseClientId"], CLIENT_ID)
        self.assertEqual(saved["invoiceId"], "fake-invoice-id")
        self.assertIn("<!DOCTYPE html>", saved["reportHtml"])
        fetched = eb.get_report(saved["id"])
        self.assertEqual(fetched["reportHtml"], saved["reportHtml"])
        self.assertEqual(fetched["reportData"]["client"]["id"], CLIENT_ID)

    def test_save_report_same_client_period_overwrites_not_duplicates(self):
        report = self._fresh_report()
        first = eb.save_report(report)
        second = eb.save_report(report)
        listed = eb.list_reports(client_id=CLIENT_ID)
        matching = [r for r in listed if r["periodStart"] == first["periodStart"]]
        self.assertEqual(len(matching), 1)
        self.assertEqual(first["id"], second["id"])

    def test_get_report_html_returns_html_string(self):
        report = self._fresh_report()
        saved = eb.save_report(report)
        html_out = eb.get_report_html(saved["id"])
        self.assertIn("ESG 成效月報", html_out)

    def test_get_report_missing_id_returns_none(self):
        self.assertIsNone(eb.get_report("nope"))
        self.assertIsNone(eb.get_report_html("nope"))


class DownloadableDocumentsTests(unittest.TestCase):
    """2026-07-20 三次需求：list_downloadable_documents() 是單一公司頁「月報與請款單
    下載」清單的資料來源——合併請款單與月報、依期間排序、每筆都內嵌 html。"""

    def setUp(self):
        # 這一批測試共用同一個暫存檔，前面測試留下的請款單會被 list_downloadable_documents()
        # 一起撈到——所以「草稿」那題單獨跑會過、整批跑會紅（2026-08-10 抓到，紅了十天）。
        # 每題開始前先把請款單與月報清空，各測各的。
        for path in (eb.INVOICES_PATH, eb.REPORTS_PATH):
            try:
                os.remove(path)
            except FileNotFoundError:
                pass
        self.client = make_client(unitPriceTwd=3000)
        enterprise_seats.upsert_client(self.client)

    def test_merges_invoice_and_report_sorted_by_period_desc(self):
        period_start, period_end = JULY
        seats = [make_seat("dd1", "active", activated_at="2026-01-01T00:00:00Z", account_id="acct-dd1")]
        invoice = eb.generate_monthly_invoice(self.client, seats, period_start, period_end, persist=True)
        report = eb.build_esg_report(
            self.client, seats, period_start, period_end,
            invoices=[], raw_metrics=raw_metrics_for(["acct-dd1"]),
        )
        eb.save_report(report, invoice_id=invoice["id"])

        docs = eb.list_downloadable_documents(CLIENT_ID, self.client)
        self.assertEqual(len(docs), 2)
        types = {d["type"] for d in docs}
        self.assertEqual(types, {"invoice", "report"})
        for d in docs:
            self.assertTrue(d["html"])
            self.assertIn("2026年7月", d["period"])

    def test_draft_invoice_without_snapshot_still_has_html_via_live_render(self):
        period_start, period_end = JULY
        seats = [make_seat("dd2", "active", activated_at="2026-01-01T00:00:00Z")]
        eb.generate_monthly_invoice(self.client, seats, period_start, period_end, persist=True)
        docs = eb.list_downloadable_documents(CLIENT_ID, self.client)
        invoice_docs = [d for d in docs if d["type"] == "invoice"]
        self.assertEqual(len(invoice_docs), 1)
        self.assertIn("<!DOCTYPE html>", invoice_docs[0]["html"])
        self.assertIn("草稿", invoice_docs[0]["label"])

    def test_no_documents_returns_empty_list(self):
        other_client = make_client(id="22222222-2222-4222-8222-222222222222", name="沒有文件公司")
        enterprise_seats.upsert_client(other_client)
        docs = eb.list_downloadable_documents(other_client["id"], other_client)
        self.assertEqual(docs, [])


class MonthlyCloseReportLinkingTests(unittest.TestCase):
    """2026-07-20 三次需求：run_monthly_close_for_client() 除了算，還要把報告存檔並
    回填 invoice.reportRef——但只在 persist_invoice=True 時才落地，dry-run 不能偷偷存檔。"""

    def setUp(self):
        self.client = make_client(unitPriceTwd=3000, id="33333333-3333-4333-8333-333333333333")
        enterprise_seats.upsert_client(self.client)

    def test_persist_true_saves_report_and_links_reportRef(self):
        period_start, period_end = JULY
        seats = [make_seat("mc1", "active", activated_at="2026-01-01T00:00:00Z", account_id="acct-mc1")]
        for s in seats:
            s["enterpriseClientId"] = self.client["id"]
        result = eb.run_monthly_close_for_client(
            self.client, seats, period_start, period_end, persist_invoice=True,
        )
        self.assertIsNotNone(result["report"])
        self.assertTrue(result["invoice"].get("reportRef"))
        saved_report = eb.get_report(result["invoice"]["reportRef"])
        self.assertIsNotNone(saved_report)
        self.assertEqual(saved_report["enterpriseClientId"], self.client["id"])
        # 存進資料庫的請款單也要看得到同一個 reportRef，不是只有回傳值有、落地的沒有。
        persisted_invoice = eb.get_invoice(result["invoice"]["id"])
        self.assertEqual(persisted_invoice["reportRef"], result["invoice"]["reportRef"])

    def test_persist_false_does_not_save_report(self):
        period_start, period_end = JULY
        seats = [make_seat("mc2", "active", activated_at="2026-01-01T00:00:00Z", account_id="acct-mc2")]
        for s in seats:
            s["enterpriseClientId"] = self.client["id"]
        result = eb.run_monthly_close_for_client(
            self.client, seats, period_start, period_end, persist_invoice=False,
        )
        self.assertIsNotNone(result["report"])
        self.assertIsNone(result["invoice"].get("reportRef"))
        self.assertEqual(eb.list_reports(client_id=self.client["id"]), [])



if __name__ == "__main__":
    unittest.main()

#!/usr/bin/env python3
"""購買紀錄（資安檢測交易類 4.1.3.2.2／4.1.3.2.3）：商品、時間、金額查得到，而且不灌水、不猜金額。"""
import os
import sys
import unittest
from types import SimpleNamespace
from unittest.mock import patch

os.environ.setdefault("GEMINI_API_KEY", "purchase-records-test-key")
sys.path.insert(0, os.path.dirname(__file__))

import apple_store
import purchase_records
import server
from supabase_adapter import SupabaseAdapter


AUTH_USER = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"


class FakeVerifier:
    def __init__(self, decoded):
        self.decoded = decoded

    def verify_and_decode_signed_transaction(self, _signed):
        return self.decoded


def decoded_transaction(**overrides):
    values = {
        "transactionId": "100000000000001",
        "originalTransactionId": "100000000000001",
        "bundleId": apple_store.BUNDLE_ID,
        "productId": "net.munea.app.points.200",
        "appAccountToken": AUTH_USER,
        "environment": SimpleNamespace(value="Sandbox"),
        "revocationDate": None,
        "expiresDate": None,
        "purchaseDate": 1797400000000,
        "originalPurchaseDate": None,
        "price": 790000,
        "currency": "TWD",
    }
    values.update(overrides)
    return SimpleNamespace(**values)


def grant(tx_id, amount, *, wallet_type="purchased", created="2026-12-01T00:00:00Z", purchase=None, reason="verified_storekit_purchase", provider="apple_storekit2"):
    tx = {
        "type": "grant", "amount": amount, "walletType": wallet_type, "provider": provider,
        "providerTransactionId": tx_id, "reason": reason, "createdAt": created,
    }
    if purchase:
        tx["purchase"] = purchase
    return tx


class ApplePriceTests(unittest.TestCase):
    def test_receipt_price_and_currency_are_kept(self):
        verified = apple_store.verify_transaction("a.b.c", AUTH_USER, verifiers=[FakeVerifier(decoded_transaction())])
        self.assertEqual(verified.price, 790000)
        self.assertEqual(verified.currency, "TWD")
        record = purchase_records.apple_purchase(verified)
        self.assertEqual(record["store"], "apple")
        self.assertEqual(record["productId"], "net.munea.app.points.200")
        self.assertEqual(record["priceMilli"], 790000)
        self.assertEqual(record["currency"], "TWD")
        self.assertTrue(record["purchasedAt"])

    def test_receipt_without_price_leaves_amount_empty(self):
        decoded = decoded_transaction()
        del decoded.price
        del decoded.currency
        verified = apple_store.verify_transaction("a.b.c", AUTH_USER, verifiers=[FakeVerifier(decoded)])
        self.assertIsNone(verified.price)
        record = purchase_records.apple_purchase(verified)
        self.assertIsNone(record["priceMilli"])
        self.assertIsNone(record["currency"])

    def test_bad_price_values_are_dropped(self):
        for bad in (True, -1, "790000", 7.9):
            verified = apple_store.verify_transaction(
                "a.b.c", AUTH_USER, verifiers=[FakeVerifier(decoded_transaction(price=bad))])
            self.assertIsNone(verified.price, bad)


class NormalizeTests(unittest.TestCase):
    def test_only_whitelisted_fields_survive(self):
        record = purchase_records.normalize_purchase({
            "transactionId": "1", "productId": "p", "kind": "points", "priceMilli": 1000, "currency": "twd",
            "cardNumber": "4111", "email": "someone@example.com",
        })
        self.assertNotIn("cardNumber", record)
        self.assertNotIn("email", record)
        self.assertEqual(record["currency"], "TWD")

    def test_price_needs_currency(self):
        record = purchase_records.normalize_purchase({"transactionId": "1", "priceMilli": 1000})
        self.assertIsNone(record["priceMilli"])
        record = purchase_records.normalize_purchase({"transactionId": "1", "currency": "TWD"})
        self.assertIsNone(record["currency"])

    def test_missing_transaction_id_is_nothing(self):
        self.assertIsNone(purchase_records.normalize_purchase({"productId": "p"}))
        self.assertIsNone(purchase_records.normalize_purchase("x"))


class HistoryTests(unittest.TestCase):
    def test_one_row_per_store_transaction_newest_first(self):
        sub = {"store": "apple", "transactionId": "200", "productId": "net.munea.app.pro.yearly",
               "kind": "subscription", "plan": "pro", "purchasedAt": "2026-11-01T00:00:00Z",
               "priceMilli": 11500000, "currency": "TWD"}
        pack = {"store": "apple", "transactionId": "300", "productId": "net.munea.app.points.200",
                "kind": "points", "purchasedAt": "2026-12-05T00:00:00Z", "priceMilli": 790000, "currency": "TWD"}
        rows = purchase_records.history_from_transactions([
            grant("200", 200, wallet_type="included_monthly", created="2026-11-01T00:00:05Z", purchase=sub),
            # 同一張年繳收據：商店通知再記一次、下個月發點數又記一次——都不是新的扣款
            grant("200", 200, wallet_type="included_monthly", created="2026-11-01T00:01:00Z", purchase=sub),
            grant("200", 200, wallet_type="included_monthly", created="2026-12-01T00:00:00Z", purchase=sub),
            grant("300", 100, created="2026-12-05T00:00:03Z", purchase=pack),
            {"type": "consume", "amount": -3, "provider": None, "createdAt": "2026-12-06T00:00:00Z"},
            {"type": "grant", "amount": 5, "source": "promo", "provider": None, "createdAt": "2026-12-06T00:00:00Z"},
        ])
        self.assertEqual([row["transactionId"] for row in rows], ["300", "200"])
        self.assertEqual(rows[0]["priceMilli"], 790000)
        self.assertEqual(rows[1]["plan"], "pro")
        self.assertTrue(all(row["status"] == "completed" for row in rows))

    def test_renewal_is_its_own_row(self):
        def sub(tx_id, when):
            return {"store": "apple", "transactionId": tx_id, "originalTransactionId": "500",
                    "productId": "net.munea.app.plus.monthly", "kind": "subscription", "plan": "plus",
                    "purchasedAt": when, "priceMilli": 599000, "currency": "TWD"}
        rows = purchase_records.history_from_transactions([
            grant("500", 100, wallet_type="included_monthly", created="2026-11-01T00:00:00Z", purchase=sub("500", "2026-11-01T00:00:00Z")),
            grant("501", 100, wallet_type="included_monthly", created="2026-12-01T00:00:00Z", purchase=sub("501", "2026-12-01T00:00:00Z")),
        ])
        self.assertEqual([row["transactionId"] for row in rows], ["501", "500"])
        self.assertEqual({row["priceMilli"] for row in rows}, {599000})

    def test_refunded_pack_is_marked(self):
        pack = {"store": "apple", "transactionId": "300", "kind": "points", "priceMilli": 790000, "currency": "TWD"}
        rows = purchase_records.history_from_transactions([
            grant("300", 100, purchase=pack),
            {"type": "refund", "amount": -100, "provider": "apple_storekit2", "providerTransactionId": "300",
             "createdAt": "2026-12-02T00:00:00Z"},
        ])
        self.assertEqual(rows[0]["status"], "refunded")
        rows = purchase_records.history_from_transactions([
            grant("300", 100, purchase=pack),
            {"type": "refund", "amount": -100, "provider": "apple_storekit2", "providerTransactionId": "300"},
            {"type": "refund_reversal", "amount": 100, "provider": "apple_storekit2", "providerTransactionId": "300"},
        ])
        self.assertEqual(rows[0]["status"], "completed")

    def test_old_rows_without_receipt_details_never_invent_a_price(self):
        rows = purchase_records.history_from_transactions([
            grant("900", 300, created="2026-09-01T00:00:00Z"),
            grant("901", 100, wallet_type="included_monthly", created="2026-09-02T00:00:00Z",
                  reason="verified_storekit_subscription_allowance"),
        ], products=apple_store.PRODUCTS)
        by_id = {row["transactionId"]: row for row in rows}
        self.assertEqual(by_id["900"]["productId"], "net.munea.app.points.500")
        self.assertEqual(by_id["900"]["kind"], "points")
        self.assertIsNone(by_id["900"]["priceMilli"])
        self.assertEqual(by_id["901"]["kind"], "subscription")
        self.assertEqual(by_id["901"]["plan"], "plus")
        self.assertIsNone(by_id["901"]["productId"])  # 分不出月繳年繳就不填
        self.assertEqual(by_id["900"]["purchasedAt"], "2026-09-01T00:00:00Z")

    def test_non_store_grants_are_not_purchases(self):
        rows = purchase_records.history_from_transactions([
            {"type": "grant", "amount": 50, "provider": "admin", "providerTransactionId": "x1"},
            {"type": "grant", "amount": 5, "source": "free_once"},
        ])
        self.assertEqual(rows, [])

    def test_limit_is_capped(self):
        txs = [grant(str(1000 + i), 100, created=f"2026-10-{(i % 28) + 1:02d}T00:00:00Z") for i in range(150)]
        self.assertEqual(len(purchase_records.history_from_transactions(txs, limit=999)), 100)
        self.assertEqual(len(purchase_records.history_from_transactions(txs, limit=3)), 3)


class ServerWiringTests(unittest.TestCase):
    def test_verified_purchase_is_stored_with_price_and_listed(self):
        saved = {}
        store = {"wallets": [], "transactions": [], "ledger": []}

        def fake_save(data):
            saved["store"] = data
            return data

        verified = apple_store.verify_transaction("a.b.c", AUTH_USER, verifiers=[FakeVerifier(decoded_transaction())])
        with patch.object(server, "load_credits_store", return_value=store), \
                patch.object(server, "save_credits_store", side_effect=fake_save), \
                patch.object(apple_store, "verify_transaction", return_value=verified), \
                patch.object(server, "append_audit_event"):
            result = server.apple_transaction_response(
                {"signedTransaction": "a.b.c", "transactionId": "100000000000001"},
                auth_gate={"auth": {"authUserId": AUTH_USER}},
            )
            self.assertTrue(result["ok"], result)
            history = server.purchase_history_response({})
        tx = saved["store"]["transactions"][-1]
        self.assertEqual(tx["purchase"]["priceMilli"], 790000)
        self.assertEqual(tx["purchase"]["productId"], "net.munea.app.points.200")
        self.assertTrue(history["ok"])
        self.assertEqual(len(history["purchases"]), 1)
        row = history["purchases"][0]
        self.assertEqual((row["productId"], row["priceMilli"], row["currency"], row["credits"]),
                         ("net.munea.app.points.200", 790000, "TWD", 100.0))

    def test_database_round_trip_keeps_purchase_details(self):
        adapter = SupabaseAdapter.__new__(SupabaseAdapter)
        adapter.account_id = "acc"
        adapter.person_id = None
        adapter.payload_account_id = lambda value: value or "acc"
        purchase = purchase_records.normalize_purchase({
            "store": "apple", "transactionId": "300", "productId": "net.munea.app.points.200",
            "kind": "points", "purchasedAt": "2026-12-05T00:00:00Z", "priceMilli": 790000, "currency": "TWD"})
        row = adapter.credit_transaction_to_row({
            "type": "grant", "amount": 100, "provider": "apple_storekit2", "providerTransactionId": "300",
            "idempotencyKey": "apple:300", "purchase": purchase})
        self.assertEqual(row["metadata"]["purchase"]["priceMilli"], 790000)
        back = SupabaseAdapter.credit_transaction_row_to_transaction({**row, "created_at": "2026-12-05T00:00:03Z"})
        self.assertEqual(back["purchase"], purchase)
        plain = adapter.credit_transaction_to_row({"type": "consume", "amount": -1, "idempotencyKey": "k"})
        self.assertNotIn("purchase", plain["metadata"])


class GooglePlayHistoryTest(unittest.TestCase):
    def test_google_rows_use_the_ledger_provider_and_accept_provider_style_store_names(self):
        rows = purchase_records.history_from_transactions([
            {"type": "grant", "provider": "google_play", "providerTransactionId": "GPA.1234-5678", "amount": 300,
             "createdAt": "2026-12-20T02:00:00Z",
             "purchase": {"store": "google_play", "transactionId": "GPA.1234-5678", "productId": "net.munea.app.points.500",
                          "kind": "points", "purchasedAt": "2026-12-20T02:00:00Z", "priceMilli": 150000, "currency": "TWD"}},
        ])
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0]["store"], "google")
        self.assertEqual(rows[0]["priceMilli"], 150000)

    def test_google_monthly_top_up_without_purchase_data_is_not_a_purchase(self):
        rows = purchase_records.history_from_transactions([
            {"type": "grant", "provider": "google_play", "providerTransactionId": "gp1.abcdef", "amount": 300,
             "walletType": "included_monthly", "reason": "subscription_monthly_allowance", "createdAt": "2027-01-20T00:00:00Z"},
        ])
        self.assertEqual(rows, [])

    def test_a_receipt_cannot_file_itself_under_the_other_store(self):
        rows = purchase_records.history_from_transactions([
            {"type": "grant", "provider": "apple_storekit2", "providerTransactionId": "2000001", "amount": 100,
             "createdAt": "2026-12-20T02:00:00Z",
             "purchase": {"store": "google", "transactionId": "2000001", "productId": "net.munea.app.points.200", "kind": "points"}},
        ])
        self.assertEqual(rows[0]["store"], "apple")


class StoreGrantCarriesPurchaseDataTest(unittest.TestCase):
    """Apple 與 Google 共用同一段入帳程式；兩邊都要把購買資料（商品、金額、時間）帶進帳本，
    購買紀錄頁才列得出來。少帶的那一家，使用者會看到付了錢卻沒有紀錄。"""

    def test_both_store_paths_pass_purchase_data_into_the_shared_grant(self):
        import os
        import re
        with open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "server.py"), encoding="utf-8") as handle:
            source = handle.read()
        calls = re.findall(r"apply_verified_store_purchase\((.*?)\n    \)", source, re.S)
        self.assertEqual(len(calls), 2, "expected exactly the Apple and Google call sites")
        joined = "\n".join(calls)
        self.assertIn("purchase=purchase_records.apple_purchase(verified)", joined)
        self.assertIn("purchase=google_play_store.purchase_record(verified)", joined)
        shared = source.split("def apply_verified_store_purchase(", 1)[1].split("\ndef ", 1)[0]
        self.assertEqual(shared.count('**({"purchase": purchase} if purchase else {})'), 2,
                         "both the points grant and the subscription grant must record the purchase")


if __name__ == "__main__":
    unittest.main()

#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""分鐘入帳：同一筆只入一次、退過款的不會活回來。

用真的 engine/server.py 接本機的假雲端（engine/l3_fake_supabase.py，唯一鍵與白名單照 supabase/sql）。
只有「Apple 簽章驗證」換成假的——那一段由 test_apple_store.py 顧。

跑法：python engine/test_credits_idempotency.py     （不連任何外部服務）
"""
import copy
import os
import sys
import tempfile
import threading
import unittest
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace
from unittest.mock import patch

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import l3_selfverify_stack  # noqa: E402

STACK = l3_selfverify_stack.start_stack()
FAKE = STACK.fake
S = STACK.server

USERS = {"B": "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", "C": "cccccccc-cccc-4ccc-8ccc-cccccccccccc"}
TOKENS, ACCOUNTS, RECEIPTS = {}, {}, {}
BASELINE = None
POINTS = "net.munea.app.points.200"          # 100 分鐘
PLUS_YEARLY = "net.munea.app.plus.yearly"    # 每月 100 分鐘
PRO_YEARLY = "net.munea.app.pro.yearly"      # 每月 200 分鐘


def now():
    return datetime.now(timezone.utc)


def iso(value):
    return value.astimezone(timezone.utc).isoformat().replace("+00:00", "Z")


def setUpModule():
    global BASELINE
    for who, user in USERS.items():
        TOKENS[who] = FAKE.issue_token(user, who.lower() + "@example.test")
        status, body, text = post("/account-bootstrap", {"displayName": who, "locale": "zh-TW"}, who)
        assert status == 200 and body.get("ok"), text[:300]
        ACCOUNTS[who] = body["store"]["account"]["id"]
    BASELINE = FAKE.snapshot()


def tearDownModule():
    STACK.stop()


def post(path, body=None, who="B"):
    return STACK.post(path, body or {}, token=TOKENS[who])


def receipt(name, tx, *, product=PLUS_YEARLY, original=None, bought_days_ago=20, first_days_ago=None, days=365, who="B"):
    """準備一張「Apple 驗得過」的憑證；App 送 name 上來就會驗出這一張。"""
    info = S.apple_store.PRODUCTS[product]
    points = info["kind"] == "points"
    bought = now() - timedelta(days=bought_days_ago)
    first = now() - timedelta(days=first_days_ago) if first_days_ago is not None else bought
    RECEIPTS[name] = S.apple_store.VerifiedAppleTransaction(
        transactionId=tx, originalTransactionId=original or tx, productId=product, appAccountToken=USERS[who],
        environment="Production", kind=info["kind"], points=info.get("points") or info.get("monthlyPoints"),
        plan=info.get("plan", ""), purchaseDate=iso(bought), originalPurchaseDate=iso(first),
        expiresDate=None if points else iso(bought + timedelta(days=days)))
    return RECEIPTS[name]


def notice(name, event, uuid, *, signed=None):
    """Apple 主機通知：內容就是 name 那張憑證，加上通知種類。"""
    base = RECEIPTS[name]
    return S.apple_store.VerifiedAppleNotification(
        notificationType=event, subtype="", notificationUUID=uuid, signedDate=iso(signed or now()),
        environment=base.environment, productId=base.productId, transactionId=base.transactionId,
        originalTransactionId=base.originalTransactionId, appAccountToken=base.appAccountToken, kind=base.kind,
        points=base.points, plan=base.plan, expiresDate=base.expiresDate, purchaseDate=base.purchaseDate,
        originalPurchaseDate=base.originalPurchaseDate, willRenew=True)


def send(name, who="B"):
    return post("/apple/transaction", {"signedTransaction": name}, who)[1]


def balance(who="B"):
    return post("/credits/balance", {}, who)[1]["walletSummary"]


def plan(who="B"):
    return post("/entitlements", {}, who)[1]["billing"]["activePlan"]


def rows(table, who="B", **match):
    with FAKE.lock:
        return [dict(r) for r in FAKE.table(table) if r.get("account_id") == ACCOUNTS[who]
                and all(r.get(k) == v for k, v in match.items())]


def purchased(who="B"):
    return sum(float(r["balance"]) for r in rows("credit_wallets", who, wallet_type="purchased"))


def spend_included(amount, who="B"):
    """通話扣分鐘：正式環境由資料庫函式直接扣錢包，這裡照樣直接改錢包。"""
    with FAKE.lock:
        for row in FAKE.table("credit_wallets"):
            if row["account_id"] == ACCOUNTS[who] and row["wallet_type"] == "included_monthly" and row["status"] == "active":
                row["balance"] = float(row["balance"]) - amount
                row["updated_at"] = FAKE._touch() if hasattr(FAKE, "_touch") else iso(now())


def old_call_minutes(count, who="B"):
    """過去幾個月講的電話，一分鐘一筆，都比現在早。"""
    start = now() - timedelta(days=120)
    for index in range(count):
        FAKE.seed("credit_transactions", {
            "account_id": ACCOUNTS[who], "transaction_type": "consume", "amount": 1, "source": "system",
            "reason": "realtime_voice_avatar_minute", "idempotency_key": "call:old:%s:%d" % (who, index),
            "created_at": iso(start + timedelta(minutes=index))})


def all_at_once(count, action):
    barrier, results = threading.Barrier(count), [None] * count

    def go(index):
        barrier.wait()
        results[index] = action()

    threads = [threading.Thread(target=go, args=(index,)) for index in range(count)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()
    return results


class CloudHook:
    """在假雲端的某個動作上動手腳：before＝動作之前先做一件事、fail＝動作沒做就斷線、lost＝做了但回覆沒送到。"""

    def __init__(self, method, table, *, times=1, before=None, fail=False, lost=False, when=None):
        self.spec = (method, table)
        self.times, self.before, self.fail, self.lost, self.when = times, before, fail, lost, when
        self.original = FAKE.handle_rest

    def __enter__(self):
        def hooked(method, table, query, payload, prefer):
            hit = (method, table) == self.spec and self.times > 0 and (not self.when or self.when(query, payload))
            if hit:
                self.times -= 1
                if self.before:
                    self.before()
                if self.fail:
                    return 503, {"message": "cloud unavailable"}
            result = self.original(method, table, query, payload, prefer)
            return (503, {"message": "reply lost"}) if hit and self.lost else result
        FAKE.handle_rest = hooked
        return self

    def __exit__(self, *_):
        FAKE.handle_rest = self.original


class Case(unittest.TestCase):
    def setUp(self):
        with FAKE.lock:
            FAKE.tables = copy.deepcopy(BASELINE)
        RECEIPTS.clear()
        for target, name, value in (
                (S.apple_store, "verify_transaction", lambda jws, _user: RECEIPTS[jws]),
                (S.apple_store, "verify_notification", lambda payload: payload)):
            item = patch.object(target, name, side_effect=value)
            item.start()
            self.addCleanup(item.stop)

    def notify(self, *args, **kwargs):
        return S.apply_verified_apple_notification(notice(*args, **kwargs))


class MoreThanFiveHundredRows(Case):
    def test_used_up_month_is_not_refilled(self):
        receipt("sub", "2000000000001")
        self.assertTrue(send("sub")["ok"])
        self.assertEqual(balance()["includedMonthly"], 100)
        old_call_minutes(505)
        for _ in range(3):
            spend_included(balance()["includedMonthly"])
            self.assertEqual(balance()["includedMonthly"], 0, "這個月用完了，再開 App 不能又補滿")

    def test_old_points_receipt_is_not_credited_again(self):
        receipt("pack", "2000000000002", product=POINTS)
        send("pack")
        self.assertEqual(purchased(), 100)
        old_call_minutes(505)
        for _ in range(3):
            answer = send("pack")
            self.assertTrue(answer["ok"])
            self.assertTrue(answer["idempotentReplay"])
        self.assertEqual(purchased(), 100)

    def test_purchase_history_keeps_every_purchase(self):
        receipt("first", "2000000000003", product=POINTS, bought_days_ago=200)
        send("first")
        for row in FAKE.table("credit_transactions"):
            if row.get("provider_transaction_id") == "2000000000003":
                row["created_at"] = iso(now() - timedelta(days=200))
        old_call_minutes(505)
        receipt("latest", "2000000000004", product=POINTS, bought_days_ago=0)
        send("latest")
        history = post("/purchases/history")[1]["purchases"]
        self.assertEqual([row["transactionId"] for row in history], ["2000000000004", "2000000000003"])


class SameReceiptAtTheSameTime(Case):
    def test_points_receipt_sent_eight_times_at_once(self):
        credited, entries, first_time = [], [], []
        for round_no in range(10):
            tx = "20000000001%02d" % round_no
            receipt("pack", tx, product=POINTS)
            before = purchased()
            answers = all_at_once(8, lambda: send("pack"))
            self.assertTrue(all(answer["ok"] for answer in answers), answers)
            credited.append(purchased() - before)
            entries.append(len(rows("credit_transactions", provider_transaction_id=tx)))
            first_time.append(sum(not answer["idempotentReplay"] for answer in answers))
        self.assertEqual(credited, [100] * 10, "每一輪都只能加 100")
        self.assertEqual(entries, [1] * 10)
        self.assertEqual(first_time, [1] * 10, "八個請求裡只有一個是真的入帳")

    def test_different_receipts_at_the_same_time_are_all_credited(self):
        names = ["pack%d" % index for index in range(6)]
        for index, name in enumerate(names):
            receipt(name, "20000000002%02d" % index, product=POINTS)
        queue = list(names)
        answers = all_at_once(6, lambda: send(queue.pop()))
        self.assertTrue(all(answer["ok"] for answer in answers), answers)
        self.assertEqual(purchased(), 600)

    def test_refund_and_its_reversal_apply_once(self):
        receipt("pack", "2000000000301", product=POINTS)
        send("pack")
        all_at_once(6, lambda: self.notify("pack", "REFUND", "r-1"))
        self.assertEqual(purchased(), 0)
        all_at_once(6, lambda: self.notify("pack", "REFUND_REVERSED", "r-2"))
        self.assertEqual(purchased(), 100)

    def test_minute_spent_while_crediting_is_not_given_back(self):
        receipt("sub", "2000000000302")
        send("sub")
        receipt("pack", "2000000000303", product=POINTS)
        with CloudHook("GET", "credit_ledger", before=lambda: spend_included(1)):   # 讀完錢包之後、寫回之前
            send("pack")
        summary = balance()
        self.assertEqual((summary["includedMonthly"], summary["purchased"]), (99, 100))

    def test_without_cloud_the_local_ledger_also_credits_once(self):
        folder = tempfile.mkdtemp(prefix="munea-credits-")
        offline = SimpleNamespace(enabled=lambda: False, load_credits_store=lambda: None, save_credits_store=lambda _s: None)
        grant = {"amount": 100, "walletType": "purchased", "source": "apple_iap", "idempotencyKey": "apple:local-1"}
        with patch.object(S, "data_backend", return_value=offline), \
                patch.object(S, "CREDITS_STORE_PATH", os.path.join(folder, "credits.json")):
            all_at_once(8, lambda: S.credits_grant_response(dict(grant)))
            self.assertEqual(S.credit_wallet_summary(S.load_credits_store())["purchased"], 100)


class InterruptedHalfway(Case):
    """付了錢的人不能因為斷線就拿不到，也不能因為重送就拿兩份。"""

    def resend_until_ok(self, hook):
        receipt("pack", "2000000000401", product=POINTS)
        with hook:
            self.assertFalse(send("pack")["ok"], "雲端沒寫成功就不能回成功，否則 App 會把這筆結案")
        S.supabase_adapter._reset_circuit()
        self.assertTrue(send("pack")["ok"])
        self.assertEqual(purchased(), 100)
        send("pack")
        self.assertEqual(purchased(), 100)
        self.assertEqual(len(rows("credit_transactions", provider_transaction_id="2000000000401")), 1)

    def test_wallet_write_never_happened(self):
        self.resend_until_ok(CloudHook("PATCH", "credit_wallets", fail=True))

    def test_wallet_write_happened_but_reply_was_lost(self):
        self.resend_until_ok(CloudHook("PATCH", "credit_wallets", lost=True))

    def test_claim_happened_but_reply_was_lost(self):
        self.resend_until_ok(CloudHook("POST", "credit_transactions", lost=True))

    def test_local_backup_is_never_used_to_decide_what_to_credit(self):
        self.resend_until_ok(CloudHook("GET", "credit_wallets", fail=True))

    def test_ledger_cannot_be_checked(self):
        self.resend_until_ok(CloudHook("GET", "credit_transactions", times=99, fail=True))

    def test_apple_is_asked_to_notify_again(self):
        receipt("sub", "2000000000402")
        with CloudHook("PATCH", "credit_wallets", fail=True):
            first = self.notify("sub", "SUBSCRIBED", "s-1")
        self.assertFalse(first["ok"])
        self.assertTrue(first["retryable"])
        self.assertTrue(self.notify("sub", "SUBSCRIBED", "s-1")["ok"])
        self.assertEqual(balance()["includedMonthly"], 100)


class RefundedReceipt(Case):
    def assert_refused(self, answer):
        self.assertFalse(answer["ok"])
        self.assertEqual(answer["error"]["code"], "apple_transaction_revoked")

    def test_resending_the_old_receipt_does_not_revive_the_plan(self):
        receipt("sub", "2000000000501")
        send("sub")
        self.assertEqual(plan(), "plus")
        self.assertTrue(self.notify("sub", "REFUND", "n-1")["ok"])
        self.assertEqual(plan(), "free")
        self.assert_refused(send("sub"))
        self.assertEqual(plan(), "free")
        self.assertEqual(balance()["includedMonthly"], 0)

    def test_late_notification_of_the_same_purchase_does_not_revive_it(self):
        receipt("sub", "2000000000502")
        send("sub")
        self.notify("sub", "REFUND", "n-2")
        self.assertTrue(self.notify("sub", "SUBSCRIBED", "n-0", signed=now() - timedelta(days=1))["ok"])
        self.assertEqual(plan(), "free")
        self.assertEqual(balance()["includedMonthly"], 0)

    def test_receipt_replaced_by_the_refunded_upgrade_stays_dead(self):
        receipt("plus", "2000000000503", bought_days_ago=60)
        send("plus")
        receipt("pro", "2000000000504", product=PRO_YEARLY, original="2000000000503", bought_days_ago=5, first_days_ago=60)
        send("pro")
        self.assertEqual(plan(), "pro")
        self.notify("pro", "REFUND", "n-3")
        self.assert_refused(send("plus"))
        self.assertEqual(plan(), "free")

    def test_buying_again_after_a_refund_works(self):
        receipt("sub", "2000000000505", bought_days_ago=20)
        send("sub")
        self.notify("sub", "REFUND", "n-4")
        receipt("again", "2000000000506", original="2000000000505", bought_days_ago=0, first_days_ago=20)
        self.assertTrue(send("again")["ok"])
        self.assertEqual(plan(), "plus")
        self.assertEqual(balance()["includedMonthly"], 100)

    def test_refund_of_an_older_renewal_does_not_block_the_current_one(self):
        receipt("current", "2000000000508", original="2000000000507", bought_days_ago=2, first_days_ago=60)
        send("current")
        receipt("older", "2000000000507", bought_days_ago=60, days=30)
        self.notify("older", "REFUND", "n-5")
        self.assertTrue(send("current")["ok"])
        self.assertEqual(plan(), "plus")

    def test_reversed_refund_is_accepted_again(self):
        receipt("sub", "2000000000509")
        send("sub")
        self.notify("sub", "REFUND", "n-6", signed=now() - timedelta(hours=2))
        self.assertTrue(self.notify("sub", "REFUND_REVERSED", "n-7", signed=now() - timedelta(hours=1))["ok"])
        self.assertEqual(plan(), "plus")
        self.assertTrue(send("sub")["ok"])
        self.assertEqual(plan(), "plus")

    def test_points_refunded_before_they_were_credited(self):
        receipt("pack", "2000000000510", product=POINTS)
        self.notify("pack", "REFUND", "n-8")
        self.assert_refused(send("pack"))
        self.assertEqual(purchased(), 0)

    def test_refund_processed_before_this_version_is_recognised(self):
        """舊版沒有留退款記號，只有稽核紀錄；那些退過款的憑證也不能活回來。"""
        receipt("sub", "2000000000511")
        FAKE.seed("audit_events", {
            "account_id": ACCOUNTS["B"], "event_type": "apple_server_notification_applied",
            "details": {"notificationType": "REFUND", "transactionId": "2000000000511"}})
        self.assert_refused(send("sub"))
        self.assertEqual(plan(), "free")

    def test_unknown_refund_state_does_not_open_the_plan(self):
        receipt("sub", "2000000000512")
        with CloudHook("GET", "credit_transactions", fail=True):
            self.assertFalse(send("sub")["ok"])
        self.assertEqual(plan(), "free")
        self.assertTrue(send("sub")["ok"])

    def test_refund_shows_in_the_purchase_history(self):
        receipt("sub", "2000000000513")
        send("sub")
        self.notify("sub", "REFUND", "n-9")
        history = post("/purchases/history")[1]["purchases"]
        self.assertEqual([(row["transactionId"], row["status"]) for row in history], [("2000000000513", "refunded")])

    def test_minutes_left_open_by_a_broken_refund_are_closed_on_retry(self):
        receipt("sub", "2000000000514")
        send("sub")
        with CloudHook("PATCH", "credit_wallets", fail=True):
            answer = self.notify("sub", "REFUND", "n-10")
        self.assertFalse(answer["ok"])
        self.assertTrue(answer["retryable"], "分鐘沒收回來，要請 Apple 再通知一次")
        S.supabase_adapter._reset_circuit()
        self.assertTrue(self.notify("sub", "REFUND", "n-10")["ok"])
        self.assertEqual((plan(), balance()["includedMonthly"]), ("free", 0))


class NormalPurchasesStillWork(Case):
    def test_next_month_of_a_yearly_plan_is_refilled(self):
        receipt("sub", "2000000000601", bought_days_ago=20)
        send("sub")
        spend_included(100)
        self.assertEqual(balance()["includedMonthly"], 0)
        next_month = now() + timedelta(days=20)
        token = S.REQUEST_DATA_IDENTITY.set({"accountId": ACCOUNTS["B"], "personId": rows("persons")[0]["id"]})
        try:
            self.assertTrue(S.ensure_current_monthly_allowance(now=next_month)["ok"])
            again = S.ensure_current_monthly_allowance(now=next_month)
        finally:
            S.REQUEST_DATA_IDENTITY.reset(token)
        self.assertTrue(again["idempotentReplay"])
        active = rows("credit_wallets", wallet_type="included_monthly", status="active")
        self.assertEqual([float(row["balance"]) for row in active], [100], "舊的那期收掉、新的一期給滿")

    def test_renewal_gives_the_new_month(self):
        receipt("jan", "2000000000602", bought_days_ago=40, days=30)
        FAKE.seed("credit_transactions", {   # 上一期是舊版入的帳：沒有這一版的記號
            "account_id": ACCOUNTS["B"], "transaction_type": "grant", "amount": 100, "source": "included_monthly",
            "reason": "x", "idempotency_key": "apple-subscription:2000000000602", "metadata": {"walletType": "included_monthly"}})
        receipt("feb", "2000000000603", original="2000000000602", bought_days_ago=10, first_days_ago=40, days=30)
        self.assertTrue(self.notify("feb", "DID_RENEW", "w-1")["ok"])
        self.assertEqual(balance()["includedMonthly"], 100)
        spend_included(60)
        self.assertTrue(send("feb")["idempotentReplay"])
        self.assertEqual(balance()["includedMonthly"], 40)

    def test_upgrade_in_the_same_month_gives_the_bigger_allowance(self):
        receipt("plus", "2000000000604", bought_days_ago=10)
        send("plus")
        spend_included(30)
        receipt("pro", "2000000000605", product=PRO_YEARLY, original="2000000000604", bought_days_ago=1, first_days_ago=10)
        send("pro")
        self.assertEqual(balance()["includedMonthly"], 200)

    def test_one_month_is_given_once_whichever_way_it_arrives(self):
        """購買當下、開 App 補發、Apple 通知，三條路的編號不同，但講的是同一個月。"""
        receipt("sub", "2000000000606")
        send("sub")
        spend_included(30)
        self.assertEqual(balance()["includedMonthly"], 70)
        self.assertTrue(self.notify("sub", "SUBSCRIBED", "w-2")["ok"])
        self.assertEqual(balance()["includedMonthly"], 70)

    def test_purchase_credited_by_the_previous_version_is_a_replay(self):
        FAKE.seed("credit_wallets", {"account_id": ACCOUNTS["B"], "wallet_type": "purchased", "balance": 40})
        FAKE.seed("credit_transactions", {
            "account_id": ACCOUNTS["B"], "transaction_type": "grant", "amount": 100, "balance_after": 100,
            "source": "apple_iap", "reason": "verified_storekit_purchase", "idempotency_key": "apple:2000000000607",
            "provider": "apple_storekit2", "provider_transaction_id": "2000000000607",
            "metadata": {"localWalletId": "wallet_purchased", "walletType": "purchased"}})
        receipt("pack", "2000000000607", product=POINTS)
        self.assertTrue(send("pack")["idempotentReplay"])
        self.assertEqual(purchased(), 40)

    def test_admin_grant_is_recorded_in_the_cloud(self):
        """後台發分鐘的來源名稱不在資料庫白名單裡；要換成認得的，否則整筆紀錄寫不進去。"""
        status, body, text = STACK.post("/admin/credits/grant", {"accountId": ACCOUNTS["B"], "amount": 30, "reason": "補償"},
                                        headers={"X-Munea-Admin-Token": l3_selfverify_stack.ADMIN_TOKEN})
        self.assertTrue(body and body.get("ok"), (status, text[:300]))
        self.assertEqual(purchased(), 30)
        self.assertEqual([float(row["amount"]) for row in rows("credit_transactions", source="admin_adjustment")], [30])

    def test_two_accounts_sharing_one_original_id_each_get_their_month_once(self):
        """同一支手機換帳號再訂，Apple 給的原始編號會一樣；資料庫的編號是全站唯一，不能讓後來的人領不到、或一直領。"""
        for who, tx in (("B", "2000000000608"), ("C", "2000000000609")):
            receipt(who, tx, original="2000000000608", bought_days_ago=5, first_days_ago=20, who=who)
            with FAKE.lock:
                FAKE.seed("subscription_ledger", {
                    "account_id": ACCOUNTS[who], "provider": "apple_storekit2", "status": "active", "active_plan": "plus",
                    "product_id": PLUS_YEARLY, "original_transaction_id": "2000000000608",
                    "expires_at": iso(now().replace(microsecond=0) + timedelta(days=300)), "updated_at": "2099-01-01T00:00:00Z",
                    "entitlements": {"monthlyCredits": 100, "monthlyCreditAnchorAt": RECEIPTS[who].originalPurchaseDate[:16] + ":00Z"}})
            self.assertEqual(balance(who)["includedMonthly"], 100)
        for who in ("B", "C"):
            spend_included(100, who)
            self.assertEqual(balance(who)["includedMonthly"], 0)


if __name__ == "__main__":
    unittest.main(verbosity=2 if "-v" in sys.argv else 1)

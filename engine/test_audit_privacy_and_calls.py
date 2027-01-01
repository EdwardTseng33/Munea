# -*- coding: utf-8 -*-
"""2026-12-24 全面排查修掉的幾件事，守著不要回來：
- 資料庫的錯誤不能把整列內容（藥名、稱呼）帶進主機記錄和公司 Slack。
- 檢舉家人動態、意見回饋：Slack 只說有一則，不帶內容。
- App 斷線沒掛成的通話，每分鐘由主機收掉，不會一直照時鐘扣分鐘。
- 認不出來電者時不讀也不存預設帳號的聊天；邀請碼換網路來源也不能一直猜。
"""
import json
import os
import re
import sys
import unittest
from unittest import mock

os.environ.setdefault("GEMINI_API_KEY", "test")
os.environ["MUNEA_DATABASE_PROVIDER"] = "json"
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import server  # noqa: E402
import supabase_adapter  # noqa: E402

SECRET = "王小明的降血壓藥 185/100"


class ErrorTextTests(unittest.TestCase):
    def test_row_contents_never_reach_the_error_text(self):
        raw = json.dumps({"code": "23514", "message": 'new row for relation "x" violates check constraint "y"',
                          "details": "Failing row contains (1, %s)." % SECRET, "hint": SECRET}, ensure_ascii=False)
        text = supabase_adapter.safe_error_detail(raw)
        self.assertNotIn(SECRET, text)
        self.assertIn("23514", text)   # 主機靠代碼判斷要不要退本機備份
        self.assertIn("violates check constraint", text)

    def test_messages_that_quote_the_value_keep_only_the_code(self):
        raw = json.dumps({"code": "22P02", "message": 'invalid input syntax for type uuid: "%s"' % SECRET})
        self.assertEqual(supabase_adapter.safe_error_detail(raw), "22P02")

    def test_missing_table_is_still_recognised(self):
        raw = json.dumps({"code": "PGRST205", "message": "Could not find the table 'public.x' in the schema cache"})
        self.assertTrue(server.is_missing_table_error(RuntimeError(supabase_adapter.safe_error_detail(raw))))

    def test_alert_keeps_only_the_type_for_other_exceptions(self):
        self.assertEqual(server.alert_error_text(ValueError(SECRET)), "ValueError")


class FeedbackAlertTests(unittest.TestCase):
    def test_slack_never_gets_the_feedback_text(self):
        sent = []
        with mock.patch.object(server.notify, "ops", lambda name, summary="": sent.append(summary)), \
                mock.patch.object(server, "read_json_file", return_value=[]), \
                mock.patch.object(server, "write_json_file"):
            result = server.feedback_response({"type": "bug", "category": "檢舉動態", "text": "【檢舉家人動態】" + SECRET})
        self.assertTrue(result["ok"])
        self.assertEqual(len(sent), 1)
        self.assertNotIn(SECRET, sent[0])
        self.assertIn("檢舉動態", sent[0])


class AbandonedCallTests(unittest.TestCase):
    def _drain(self, backend):
        with mock.patch.object(server, "data_backend", return_value=backend), \
                mock.patch.object(server, "_drain_notification_outbox", return_value={"ok": True}):
            return server.drain_notification_outbox_response()

    def test_every_minute_tick_closes_abandoned_calls(self):
        backend = mock.Mock()
        backend.enabled.return_value = True
        backend.close_expired_calls.return_value = 2
        self.assertEqual(self._drain(backend), {"ok": True, "closedCalls": 2})

    def test_failure_does_not_stop_notifications(self):
        backend = mock.Mock()
        backend.enabled.return_value = True
        backend.close_expired_calls.side_effect = RuntimeError("down")
        self.assertEqual(self._drain(backend), {"ok": True, "closedCalls": None})

    def test_adapter_calls_the_database_function(self):
        adapter = supabase_adapter.make_adapter()
        with mock.patch.object(adapter, "_request", return_value=3) as request:
            self.assertEqual(adapter.close_expired_calls(), 3)
        self.assertEqual(request.call_args.args[:2], ("POST", "rpc/munea_call_reap_expired"))


class UnknownCallerTests(unittest.TestCase):
    """語音主機問「上次聊什麼」但查不到這個人：不能拿預設帳號的內容給他，也不能存進去。"""

    def test_cloud_mode_reads_and_stores_nothing(self):
        cloud = mock.Mock()
        cloud.configured.return_value = True
        with mock.patch.object(server.supabase_adapter, "make_adapter", return_value=cloud), \
                mock.patch.object(server, "_voice_identity_scope", return_value=(None, None)), \
                mock.patch.object(server, "_recent_call_recap_line_core", return_value=SECRET) as read, \
                mock.patch.object(server, "_persist_voice_call_turns_core") as store:
            recap = server.voice_call_recap_response({"userId": "nobody"})
            memory = server.voice_call_memory_response({"userId": "nobody", "turns": [{"role": "user", "text": SECRET}]})
        self.assertEqual(recap, {"ok": True, "recapLine": "", "identityResolved": False})
        self.assertEqual(memory, {"ok": True, "stored": False, "identityResolved": False})
        read.assert_not_called()
        store.assert_not_called()


class AdminGrantRecordTests(unittest.TestCase):
    def test_database_accepts_the_source_name(self):
        """後台補分鐘以前寫了資料庫不收的來源：餘額有加、明細沒留（12/10、12/24 各一次）。"""
        path = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "supabase", "sql", "006_billing_credits_foundation.sql")
        with open(path, encoding="utf-8") as handle:
            rules = handle.read().split("create table if not exists public.credit_transactions", 1)[1]
        allowed = re.findall(r"'([a-z0-9_]+)'", rules.split("source in (", 1)[1].split(")", 1)[0])
        saved = []
        with mock.patch.object(server, "_resolve_admin_target_identity", return_value={"identity": {}, "accountName": "x"}), \
                mock.patch.object(server, "load_credits_store", return_value={}), \
                mock.patch.object(server, "credit_wallet_summary", return_value={"total": 0}), \
                mock.patch.object(server, "append_audit_event"), \
                mock.patch.object(server, "credits_grant_response",
                                  side_effect=lambda data: saved.append(data) or {"ok": True}):
            server.admin_grant_credits_response({"accountId": "a", "amount": 5})
        self.assertIn(saved[0]["source"], allowed)


class CloudTroubleTests(unittest.TestCase):
    def test_second_read_still_knows_the_cloud_is_down(self):
        """第一次讀不到時頂著用的備份不能進快取，不然 5 秒內再問會當成真的回出去。"""
        class Down:
            def load_app_profile_store(self):
                supabase_adapter._REQUEST_HEALTH.unreachable = True
                raise supabase_adapter.SupabaseRequestError("down", error_kind="unreachable")
        empty = {"store": None, "ts": 0.0, "owner": None}
        with mock.patch.object(server, "data_backend", return_value=Down()), \
                mock.patch.object(server, "load_json_app_profile_store", return_value={"familyGroup": {}}), \
                mock.patch.dict(server._APP_PROFILE_CACHE, empty):
            for _ in range(2):
                supabase_adapter.begin_request()
                server.load_app_profile_store()
                self.assertTrue(supabase_adapter.request_saw_unreachable())
        supabase_adapter.begin_request()

    def test_person_without_a_circle_gets_nothing_instead_of_an_error(self):
        adapter = supabase_adapter.SupabaseAdapter(
            env={"MUNEA_DATABASE_PROVIDER": "supabase", "SUPABASE_URL": "https://db.example",
                 "SUPABASE_SERVICE_ROLE_KEY": "k", "MUNEA_SUPABASE_FAMILY_GROUP_ID": "0" * 8 + "-0000-4000-8000-" + "0" * 12},
            identity={"accountId": "1" * 8 + "-0000-4000-8000-" + "1" * 12,
                      "personId": "2" * 8 + "-0000-4000-8000-" + "2" * 12, "familyGroupId": ""})
        with mock.patch.object(supabase_adapter.urllib.request, "urlopen", side_effect=AssertionError("不該送出去")):
            self.assertEqual(adapter.load_family_activities(), [])
            self.assertEqual(adapter.load_family_relays(), [])
            self.assertIsNone(adapter.claim_next_family_relay())


class HealthHistoryTests(unittest.TestCase):
    ME, MOM, GROUP = ("%s-0000-4000-8000-%s" % (c * 8, c * 12) for c in "123")

    def save(self, entry, stored=None, read_error=None):
        """本人的手機上傳健康紀錄；回傳寫進雲端的整份內容（沒寫＝None）。"""
        backend = mock.Mock(request_scoped=True, person_id=self.ME, account_id="a")
        backend.enabled.return_value = True
        backend.owns_person_id.return_value = False
        backend.family_group_account_id.return_value = "a"
        backend.load_family_state_store.return_value = {"vitals": {"value": stored or {}}}
        backend.load_family_state_store.side_effect = read_error
        with mock.patch.object(server, "data_backend", return_value=backend), \
                mock.patch.object(server, "_family_state_json_all", return_value={}):
            try:
                server.family_state_response({"action": "save", "key": "vitals", "familyGroupId": self.GROUP,
                                              "value": {self.ME: entry}})
            except RuntimeError:
                pass
        calls = backend.save_family_state_entry.call_args_list
        return calls[0].args[1] if calls else None

    def test_a_new_phone_does_not_wipe_the_history(self):
        stored = {self.ME: {"day": "2026-12-01", "log": {"2026-11-01": {"hr": 70}, "2026-12-01": {"hr": 71, "spo2": 97}}},
                  self.MOM: {"log": {"2026-12-01": {"hr": 60}}}}
        out = self.save({"day": "2026-12-24", "log": {"2026-12-24": {"hr": 72}, "2026-12-01": {"hr": 75}}}, stored)
        self.assertEqual(out[self.ME]["log"], {"2026-11-01": {"hr": 70}, "2026-12-01": {"hr": 75, "spo2": 97},
                                               "2026-12-24": {"hr": 72}})
        self.assertEqual(out[self.MOM], stored[self.MOM])
        self.assertEqual(out[self.ME]["day"], "2026-12-24")
        # 新手機第一次只送今天吃藥幾次，沒帶歷史
        self.assertEqual(self.save({"med": {"taken": 1}}, stored)[self.ME]["log"], stored[self.ME]["log"])

    def test_history_has_a_limit(self):
        import datetime
        day = lambda n: (datetime.date(2025, 1, 1) + datetime.timedelta(days=n)).isoformat()
        out = self.save({"log": {day(400): {"hr": 1}}}, {self.ME: {"log": {day(n): {"hr": 1} for n in range(400)}}})
        self.assertEqual((len(out[self.ME]["log"]), max(out[self.ME]["log"])), (server.VITALS_LOG_DAYS, day(400)))

    def test_failed_read_never_writes_back(self):
        """沒讀到現在有什麼就寫回去，會把全家的數據洗掉。"""
        self.assertIsNone(self.save({"log": {"2026-12-24": {"hr": 72}}}, read_error=RuntimeError("timeout")))


class InviteGuessingTests(unittest.TestCase):
    def setUp(self):
        patcher = mock.patch.dict(server._INVITE_ATTEMPTS, {}, clear=True)
        patcher.start()
        self.addCleanup(patcher.stop)

    def test_changing_network_does_not_reset_the_account(self):
        for i in range(server.INVITE_MAX_FAILS):
            self.assertFalse(server.invite_rate_limited("10.0.0.%d" % i, "guesser"))
            server.record_invite_failure("10.0.0.%d" % i, "guesser")
        self.assertTrue(server.invite_rate_limited("10.0.9.9", "guesser"))
        self.assertFalse(server.invite_rate_limited("10.0.9.9", "someone-else"))

    def test_slow_guessing_is_stopped_for_the_day(self):
        with mock.patch.object(server.time, "time") as clock:
            for i in range(server.INVITE_MAX_FAILS_PER_DAY):
                clock.return_value = 1_000_000 + i * 1200   # 每 20 分鐘猜一次，10 分鐘的門檻擋不到
                self.assertFalse(server.invite_rate_limited("10.0.0.%d" % i, "guesser"), i)
                server.record_invite_failure("10.0.0.%d" % i, "guesser")
            self.assertTrue(server.invite_rate_limited("10.0.9.9", "guesser"))
            clock.return_value += 86400 + 1
            self.assertFalse(server.invite_rate_limited("10.0.9.9", "guesser"))


if __name__ == "__main__":
    unittest.main()

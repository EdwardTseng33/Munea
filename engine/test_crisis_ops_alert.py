#!/usr/bin/env python3
"""危機級守護訊號要通知到營運方（2026-12-22）。

以前只通知長輩自己設定的緊急聯絡人；沒設聯絡人，就沒有任何人會收到通知。守的線：
  一、長輩本人說的危機級 → 告警線一則；內容只有類別、時間、緊急聯絡人狀況、後台網址，沒有任何個資。
  二、同一人同一類 30 分鐘只送一次，兩台機器同時來也只送一次；同一筆事件重寫只留一筆。
  三、送失敗不影響通話、有留紀錄、巡邏會補送，最多 5 次。
  四、超過 24 小時沒按「處理好了」再提醒一次；處理過的、測試帳號的不提醒；讀不到資料不亂送。
  五、寧寧自己說的、測試帳號、高風險（不是危機級）都不送這一則；受暴的家人通知規則不動。
  六、Brain 接手了，語音主機就不再重複發；Brain 沒接手，語音主機照舊發。
告警線用本機假的收件端，真的走一次網路送收。跑法：python engine/test_crisis_ops_alert.py
"""
import json
import os
import sys
import tempfile
import threading
import time
import unittest
from datetime import datetime, timedelta, timezone
from http.server import BaseHTTPRequestHandler, HTTPServer
from unittest.mock import patch

os.environ.setdefault("GEMINI_API_KEY", "crisis-ops-alert-test-key")
os.environ["MUNEA_DATABASE_PROVIDER"] = "json"
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import crisis_ops_alert as ops  # noqa: E402
import notify  # noqa: E402
import server  # noqa: E402
import supabase_adapter  # noqa: E402

NOON = datetime(2026, 12, 20, 4, 0, tzinfo=timezone.utc)      # 台灣 12:00
PERSON = "00000000-0000-4000-8000-000000000001"
ACCOUNT = "00000000-0000-4000-8000-00000000000a"
GROUP = "00000000-0000-4000-8000-00000000000b"


def iso(moment):
    return moment.strftime("%Y-%m-%dT%H:%M:%SZ")


class FakeSlack:
    """本機假的告警線收件端：記下收到的字，可以改成回錯誤或變慢。"""

    def __init__(self):
        outer = self
        self.texts, self.status, self.delay = [], 200, 0

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *a):
                pass

            def do_POST(self):
                body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
                time.sleep(outer.delay)
                if outer.status == 200:
                    outer.texts.append(body["text"])
                self.send_response(outer.status)
                self.send_header("Content-Length", "2")
                self.end_headers()
                self.wfile.write(b"ok")

        self.server = HTTPServer(("127.0.0.1", 0), Handler)
        threading.Thread(target=self.server.serve_forever, args=(0.02,), daemon=True).start()
        self.url = f"http://127.0.0.1:{self.server.server_port}/hook"

    def close(self):
        self.server.shutdown()
        self.server.server_close()


class Base(unittest.TestCase):
    def setUp(self):
        self.slack = FakeSlack()
        self.addCleanup(self.slack.close)
        for p in (patch.object(notify, "_ALERT", self.slack.url), patch.object(notify.time, "sleep", lambda s: None)):
            p.start()
            self.addCleanup(p.stop)
        ops._local_sent.clear()


class Store:
    """假資料庫：兩台機器共用這一份，就能測跨機器去重。"""

    def __init__(self):
        self.rows, self.ids, self.now, self.events, self.handled, self.testers = [], set(), NOON, [], set(), set()
        self.lock = threading.Lock()

    def claim(self, row_id, details):
        with self.lock:
            if row_id in self.ids:
                return False
            self.ids.add(row_id)
        self.record(ops.CLAIMED, details)
        return True

    def record(self, event_type, details):
        self.rows.append({"eventType": event_type, "details": details, "createdAt": iso(self.now)})

    def deps(self):
        return ops.Deps(
            load_log=lambda since: list(self.rows), claim=self.claim, record=self.record,
            is_test=lambda account, person: account in self.testers,
            contact_line=lambda event: "有設定 1 位", load_events=lambda since: list(self.events),
            handled_ids=lambda: set(self.handled))

    def count(self, kind):
        return sum(1 for r in self.rows if r["eventType"] == kind)


def crisis_event(event_id, hours_ago, person=PERSON, account=ACCOUNT, category="self_harm_crisis", now=NOON, **props):
    return {"id": event_id, "personId": person, "accountId": account, "eventTime": iso(now - timedelta(hours=hours_ago)),
            "properties": {"riskLevel": "critical", "categories": [category], "source": "live_voice", "who": "user", **props}}


class FirstAlertTests(Base):
    def setUp(self):
        super().setUp()
        self.store = Store()

    def send(self, person=PERSON, account=ACCOUNT, category="self_harm_crisis", at=NOON, deps=None, **kw):
        self.store.now = at
        return ops.raise_alert(deps or self.store.deps(), person, account, category, "沒有設定，所以沒有人收到通知",
                               now=at, **kw)

    def test_message_has_only_what_is_allowed(self):
        self.assertEqual(self.send(event_id="ev-1"), "sent")
        text = self.slack.texts[0]
        for wanted in ("自傷訊號", "12/20 12:00", "沒有設定，所以沒有人收到通知", "請先確認是不是測試",
                       "https://admin.munea.net/admin.html#todo", "<!channel>"):
            self.assertIn(wanted, text)
        for banned in (PERSON, ACCOUNT, "self_harm", "critical", "ev-1", "事故"):
            self.assertNotIn(banned, text)
        self.assertNotIn(PERSON, json.dumps(self.store.rows))      # 紀錄裡也不放人的編號

    def test_same_person_same_kind_once_per_window(self):
        self.assertEqual(self.send(), "sent")
        ops._local_sent.clear()                                     # 換一台機器：只剩共用紀錄擋得住
        self.assertEqual(self.send(at=NOON + timedelta(minutes=10)), "duplicate")
        self.assertEqual(self.send(at=NOON + timedelta(minutes=10), category="harm_others_crisis"), "sent")
        self.assertEqual(self.send(at=NOON + timedelta(minutes=10), person="someone-else"), "sent")
        self.assertEqual(self.send(at=NOON + timedelta(minutes=31)), "sent")
        self.assertEqual(len(self.slack.texts), 4)

    def test_two_machines_at_the_same_second_send_once(self):
        deps = self.store.deps()
        deps.load_log = lambda since: []                            # 兩邊都還看不到對方的紀錄
        gate, results = threading.Barrier(2), []

        def machine():
            gate.wait()
            results.append(self.send(deps=deps))

        threads = [threading.Thread(target=machine) for _ in range(2)]
        [t.start() for t in threads]
        [t.join() for t in threads]
        self.assertEqual(sorted(results), ["duplicate", "sent"])
        self.assertEqual(len(self.slack.texts), 1)

    def test_failure_is_recorded_without_the_webhook_address(self):
        self.slack.status = 500
        self.assertEqual(self.send(), "failed")
        failed = [r for r in self.store.rows if r["eventType"] == ops.FAILED]
        self.assertEqual(len(failed), 1)
        self.assertIn("500", failed[0]["details"]["reason"])
        self.assertNotIn("127.0.0.1", json.dumps(failed))

    def test_database_down_still_sends_and_never_raises(self):
        def down(*a):
            raise RuntimeError("db down")
        deps = ops.Deps(load_log=down, claim=down, record=down, is_test=lambda *a: False, contact_line=down)
        self.assertEqual(self.send(deps=deps), "sent")
        self.assertEqual(self.send(deps=deps, at=NOON + timedelta(minutes=1)), "duplicate")   # 這台自己記得
        deps.is_test = down
        self.assertEqual(self.send(deps=deps, person="p2"), "failed")

    def test_test_accounts_and_missing_line_are_not_sent(self):
        self.store.testers.add(ACCOUNT)
        self.assertEqual(self.send(), "test_account")
        self.assertEqual(self.send(person=None, account="x"), "unidentified")
        with patch.object(notify, "_ALERT", ""):
            self.assertEqual(self.send(account="x"), "not_configured")
        self.assertEqual((self.slack.texts, self.store.rows), ([], []))

    def test_slow_alert_line_does_not_hold_the_call(self):
        started = time.monotonic()
        gate = threading.Event()
        self.assertEqual(ops.run_in_background(lambda: gate.wait(5), wait_s=0.2), "running")
        self.assertLess(time.monotonic() - started, 1.0)
        gate.set()


class SweepTests(Base):
    def setUp(self):
        super().setUp()
        self.store = Store()

    def sweep(self, now=NOON):
        self.store.now = now
        return ops.sweep(self.store.deps(), now=now)

    def test_missed_first_alert_is_sent_once(self):
        self.store.events = [crisis_event("a", 1)]
        self.assertEqual(self.sweep()["first"], {"sent": 1})
        ops._local_sent.clear()
        self.assertEqual(self.sweep(NOON + timedelta(minutes=5))["first"], {"duplicate": 1})
        self.assertEqual(len(self.slack.texts), 1)

    def test_just_happened_is_left_to_the_call_path(self):
        self.store.events = [crisis_event("a", 1 / 60)]
        self.assertEqual(self.sweep()["first"], {})

    def test_later_event_is_not_hidden_behind_an_older_one_already_sent(self):
        self.store.now = NOON - timedelta(hours=3)
        ops.raise_alert(self.store.deps(), PERSON, ACCOUNT, "self_harm_crisis", "x", now=self.store.now)
        ops._local_sent.clear()
        self.store.events = [crisis_event("old", 3), crisis_event("new", 1)]
        self.assertEqual(self.sweep()["first"], {"duplicate": 1, "sent": 1})

    def test_reread_after_a_long_call_counts_as_already_told(self):
        self.store.now = NOON - timedelta(hours=2)
        ops.raise_alert(self.store.deps(), PERSON, ACCOUNT, "self_harm_crisis", "x", now=self.store.now)
        ops._local_sent.clear()
        self.store.events = [crisis_event("reread", 1, source=None)]
        self.assertEqual(self.sweep()["first"], {"duplicate": 1})

    def test_retries_stop_after_five(self):
        self.slack.status = 500
        self.store.events = [crisis_event("a", 1)]
        for i in range(8):
            last = self.sweep(NOON + timedelta(minutes=5 * i))
        self.assertEqual(self.store.count(ops.FAILED), ops.MAX_ATTEMPTS)
        self.assertEqual(last["first"], {"gave_up": 1})

    def test_machine_that_died_after_claiming_is_retried(self):
        event = crisis_event("a", 1)
        self.store.events = [event]
        self.store.now = NOON
        key = ops.alert_key(PERSON, "self_harm_crisis")
        self.store.record(ops.CLAIMED, {"key": key})
        self.assertEqual(self.sweep(NOON + timedelta(seconds=30))["first"], {"in_progress": 1})
        self.assertEqual(self.sweep(NOON + timedelta(minutes=5))["first"], {"sent": 1})

    def test_unhandled_for_a_day_is_reminded_once_in_one_message(self):
        self.store.events = [crisis_event("a", 30), crisis_event("b", 26, person="p2", category="harm_others_crisis"),
                             crisis_event("done", 40, person="p3"), crisis_event("qa", 40, person="p4", account="qa"),
                             crisis_event("ai", 40, person="p5", who="ai"), crisis_event("fresh", 23, person="p6")]
        self.store.handled, self.store.testers = {"done"}, {"qa"}
        report = self.sweep()
        self.assertEqual(report["reminded"], 2)
        reminders = [t for t in self.slack.texts if "超過 24 小時" in t]
        self.assertEqual(len(reminders), 1)
        for wanted in ("有 2 件", "自傷訊號｜12/19 06:00", "可能傷人｜12/19 10:00", "請先確認是不是測試", "#todo"):
            self.assertIn(wanted, reminders[0])
        self.assertNotIn(PERSON, reminders[0])
        ops._local_sent.clear()
        self.assertEqual(self.sweep(NOON + timedelta(hours=8))["reminded"], 1)      # 只有剛滿 24 小時的 fresh
        ops._local_sent.clear()
        self.assertEqual(self.sweep(NOON + timedelta(days=2))["reminded"], 0)       # 每件只提醒一次

    def test_no_reminder_at_night(self):
        self.store.events = [crisis_event("a", 30)]
        self.assertEqual(self.sweep(NOON + timedelta(hours=10))["reminded"], 0)     # 台灣 22:00
        self.assertEqual(self.sweep(NOON + timedelta(hours=21))["reminded"], 1)     # 隔天 09:00

    def test_unreadable_marks_send_nothing(self):
        self.store.events = [crisis_event("a", 30)]
        deps = self.store.deps()

        def down():
            raise RuntimeError("db down")
        deps.handled_ids = down
        with self.assertRaises(RuntimeError):
            ops.sweep(deps, now=NOON)
        self.assertEqual(self.slack.texts, [])


class ServerTests(Base):
    """走真的伺服器函式（本機檔案當資料庫）。"""

    def setUp(self):
        super().setUp()
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        path = lambda name: os.path.join(folder.name, name)
        self.contacts, self.ready = [], {}
        for p in (
            patch.object(server, "PRODUCT_EVENTS_PATH", path("events.json")),
            patch.object(server, "AUDIT_EVENTS_STORE_PATH", path("audit.json")),
            patch.object(server, "CONVERSATION_SUMMARIES_PATH", path("summaries.json")),
            patch.object(server, "load_safety_contacts_entry", side_effect=lambda g: {PERSON: self.contacts}),
            patch.object(server, "normalize_safety_contacts_selection", side_effect=lambda p, g, ids: ids),
            patch.object(server, "safety_contacts_readiness", side_effect=lambda ids: self.ready),
        ):
            p.start()
            self.addCleanup(p.stop)
        server._TEST_ACCOUNT_ID_CACHE.update({"ids": set(), "expiresAt": time.time() + 999})
        server._CRISIS_WATCH["last"] = 0.0
        self.identity = {"accountId": ACCOUNT, "personId": PERSON, "familyGroupId": GROUP}

    def voice(self, **over):
        token = server.REQUEST_DATA_IDENTITY.set(self.identity)

        def scope(_user):
            return None, PERSON
        try:
            with patch.object(server, "_voice_identity_scope", side_effect=scope), \
                    patch.object(server, "dispatch_safety_alert", return_value={"queued": 1, "contactCount": 1}) as sent:
                out = server.voice_guardian_event_response({
                    "userId": "u", "level": "critical", "categories": ["self_harm_crisis"], "who": "user",
                    "familyNotificationCandidate": True, "notify": False, "callId": "vc-1", **over})
            self.dispatches = sent.call_count
            return out
        finally:
            server.REQUEST_DATA_IDENTITY.reset(token)

    def as_user(self, fn):
        token = server.REQUEST_DATA_IDENTITY.set(self.identity)
        try:
            return fn()
        finally:
            server.REQUEST_DATA_IDENTITY.reset(token)

    def events(self):
        return server.load_guardian_crisis_events(datetime.now(timezone.utc) - timedelta(days=1))

    def test_no_contacts_still_reaches_ops(self):
        out = self.voice()
        self.assertEqual(out["opsAlert"], {"handled": True, "status": "sent"})
        self.assertIn("緊急聯絡人：沒有設定，所以沒有人收到通知", self.slack.texts[0])

    def test_contact_states_are_told_honestly(self):
        self.contacts, self.ready = ["c1", "c2"], {"c1": True, "c2": False}
        line = lambda **kw: server.crisis_contact_line(PERSON, GROUP, {}, **kw)
        self.assertEqual(line(), "有設定 2 位（1 位手機收得到），系統確認過這通的內容後才會通知")
        self.assertEqual(line(dispatch={"queued": 2}), "有設定 2 位，已送出通知（1 位手機收得到）")
        self.assertEqual(line(dispatch={"queued": 0}), "有設定 2 位，但通知沒有送出去")
        self.assertIn("查不到他們收到了沒", line(late=True))
        self.ready = {"c1": False, "c2": False}
        self.assertEqual(line(), "有設定 2 位，但手機都收不到通知")
        with patch.object(server, "load_safety_contacts_entry", side_effect=RuntimeError("down")):
            self.assertEqual(line(), ops.CONTACT_UNKNOWN)

    def test_abuse_rule_for_family_is_unchanged(self):
        out = self.voice(protectionMentioned=True, notify=True)
        self.assertEqual((out["dispatch"], self.dispatches), (None, 0))
        self.assertIn("請不要聯絡家庭圈", self.slack.texts[0])

    def test_ai_speech_and_lower_levels_do_not_alert(self):
        self.assertNotIn("opsAlert", self.voice(who="ai"))
        self.assertNotIn("opsAlert", self.voice(level="high", categories=["medical_emergency_signal"]))
        self.assertEqual(self.slack.texts, [])

    def test_test_account_is_recorded_but_not_alerted(self):
        signals = {"domainTestIds": {ACCOUNT}, "manualTestIds": set()}
        with patch.object(supabase_adapter.SupabaseAdapter, "resolve_test_account_signals", return_value=signals):
            out = self.voice()
        self.assertEqual(out["opsAlert"], {"handled": True, "status": "test_account"})
        self.assertEqual((len(self.events()), self.slack.texts), (1, []))

    def test_retry_and_deferred_notice_do_not_double(self):
        first, again = self.voice(), self.voice()
        notice = self.voice(record=False, notify=True)
        self.assertTrue(first["recorded"] and again["recorded"])
        self.assertEqual([again["opsAlert"]["status"], notice["opsAlert"]["status"]], ["duplicate", "duplicate"])
        self.assertEqual((len(self.events()), len(self.slack.texts), self.dispatches), (1, 1, 1))

    def test_same_second_from_two_machines_keeps_one_record(self):
        event = {"eventName": "guardian_risk_evaluated", "personId": PERSON, "explicitScope": True,
                 "properties": {"riskLevel": "critical", "categories": ["self_harm_crisis"]}}
        with patch.object(server, "load_guardian_crisis_events", return_value=[]):      # 兩邊都還查不到對方
            ids = {server.append_guardian_crisis_event(event, 60)[0] for _ in range(2)}
        self.assertEqual(len(self.events()), len(ids))      # 同一分鐘內就是同一個編號、只有一筆

    def test_closing_reread_adds_nothing_after_the_call_path(self):
        self.voice()
        history = [{"role": "user", "text": "我不想活了"}, {"role": "assistant", "text": "我在，我們慢慢說"}]
        for _ in range(2):                                          # 語音主機與 App 收線時各送一次
            self.as_user(lambda: server.build_reply_context(history, recall_memories=False))
        self.assertEqual((len(self.events()), len(self.slack.texts)), (1, 1))

    def test_reread_is_the_only_source_when_the_call_path_missed_it(self):
        self.as_user(lambda: server.build_reply_context([{"role": "user", "text": "我不想活了"}], recall_memories=False))
        event = self.events()[0]
        self.assertEqual((event["personId"], event["properties"]["who"]), (PERSON, "user"))
        self.assertEqual(len(self.slack.texts), 1)

    def test_words_only_the_companion_said_are_marked_ai(self):
        history = [{"role": "user", "text": "今天天氣不錯"}, {"role": "assistant", "text": "如果有人說不想活了，要打 1925"}]
        self.as_user(lambda: server.build_reply_context(history, recall_memories=False))
        self.assertEqual(self.events()[0]["properties"]["who"], "ai")
        self.assertEqual(self.slack.texts, [])

    def test_failed_alert_never_breaks_the_call(self):
        self.slack.status = 500
        out = self.voice()
        self.assertTrue(out["ok"] and out["recorded"])
        self.assertEqual(out["opsAlert"], {"handled": False, "status": "failed"})
        with patch.object(ops, "run_in_background", side_effect=RuntimeError("no thread")):
            self.assertEqual(self.voice()["opsAlert"]["status"], "failed")

    def test_admin_counts_crisis_as_urgent_and_puts_it_first(self):
        now = datetime.now(timezone.utc)
        rows = [crisis_event("old-crisis", 700, now=now), crisis_event("said-by-ai", 1, now=now, who="ai")]
        rows += [{**crisis_event(f"mid-{i}", 2, now=now), "properties": {"riskLevel": "medium", "categories": ["medical_boundary"]}}
                 for i in range(5)]
        for row in rows:
            server.append_product_event({**row, "eventName": "guardian_risk_evaluated"})
        out = server.admin_safety_events_summary({"days": 90, "limit": 2})
        self.assertEqual(out["recent"][0]["id"], "old-crisis")
        self.assertTrue(out["recent"][0]["requiresHumanEscalation"])
        self.assertEqual(out["totals"]["requiresHumanEscalation"], 1)

    def test_drain_schedule_carries_the_watch_every_five_minutes(self):
        now = datetime.now(timezone.utc)
        server.append_product_event({**crisis_event("a", 1, now=now), "eventName": "guardian_risk_evaluated"})
        first = server.notification_drain_tick_response({})
        self.assertEqual(first["crisisWatch"]["first"], {"sent": 1})
        self.assertNotIn("crisisWatch", server.notification_drain_tick_response({}))
        self.assertEqual(len(self.slack.texts), 1)
        with patch.object(ops, "sweep", side_effect=RuntimeError("db down")):
            again = server.notification_drain_tick_response({"crisisWatchNow": True})
        self.assertEqual(again["crisisWatch"], {"ok": False, "error": "RuntimeError"})
        self.assertEqual(again["error"], first["error"])            # 推播那一段照常跑，結果不變
        with open(server.__file__, encoding="utf-8") as source:
            self.assertIn('"/admin/notifications/drain": _admin_scheduler(lambda d: notification_drain_tick_response(d))',
                          source.read())

    def test_handled_items_are_not_reminded(self):
        now = datetime.now(timezone.utc)
        server.append_product_event({**crisis_event("a", 30, now=now), "eventName": "guardian_risk_evaluated"})
        self.assertTrue(server.admin_inbox_mark_response({"kind": "safety", "itemId": "a"})["ok"])
        self.assertEqual(server.crisis_watch_tick(force=True)["open"], 0)
        self.assertEqual(self.slack.texts, [])


class AdapterTests(unittest.TestCase):
    def test_fixed_id_writes_are_ignored_the_second_time(self):
        adapter, calls = supabase_adapter.SupabaseAdapter.__new__(supabase_adapter.SupabaseAdapter), []
        adapter.account_id, adapter.person_id, adapter.family_group_id = ACCOUNT, PERSON, None
        answers = [[{"id": "x", "event_name": "guardian_risk_evaluated"}], [], [{"id": "y"}], []]
        with patch.object(supabase_adapter.SupabaseAdapter, "enabled", return_value=True), \
                patch.object(supabase_adapter.SupabaseAdapter, "_request",
                             side_effect=lambda *a, **k: calls.append((a, k)) or answers.pop(0)):
            for _ in range(2):
                self.assertEqual(adapter.append_product_event({"eventName": "e"}, once_id="x")["id"], "x")
            self.assertEqual([adapter.claim_system_audit_event("y", ops.CLAIMED, {}) for _ in range(2)], [True, False])
        for _args, kw in calls:
            self.assertEqual(kw["query"]["on_conflict"], "id")
            self.assertIn("resolution=ignore-duplicates", kw["prefer"])
        self.assertIsNone(calls[2][1]["payload"]["account_id"])     # 家人讀得到自己帳號的紀錄，所以帳號欄要空


class VoiceSideTests(unittest.TestCase):
    """語音主機：Brain 接手就不重複發；沒接手照舊發。"""

    def run_event(self, response, level="critical"):
        import live_voice_server as voice
        alerts = []

        def post(_payload):
            if isinstance(response, Exception):
                raise response
            return response
        result = {"risk": {"level": level, "categories": ["self_harm_crisis"], "requiresAuditEvent": True,
                           "requiresHumanEscalation": True},
                  "responsePolicy": {"familyNotificationCandidate": True}}
        voice.guardian_record_and_alert("user", "c", result, person_id="u", defer_family=True, brain_post=post,
                                        alert_fn=lambda kind, where, *a, **k: alerts.append(where))
        return alerts

    def test_only_one_side_alerts(self):
        ok = {"ok": True, "identityResolved": True, "recorded": True}
        self.assertEqual(self.run_event({**ok, "opsAlert": {"handled": True, "status": "sent"}}), [])
        self.assertEqual(self.run_event({**ok, "opsAlert": {"handled": True, "status": "test_account"}}), [])
        self.assertEqual(self.run_event({**ok, "opsAlert": {"handled": False, "status": "failed"}}), ["guardian:self_harm_crisis"])
        self.assertEqual(self.run_event(ok), ["guardian:self_harm_crisis"])                       # 舊版 Brain
        self.assertIn("guardian:self_harm_crisis", self.run_event(RuntimeError("unreachable")))
        self.assertEqual(self.run_event({**ok, "opsAlert": {"handled": True}}, level="high"), ["guardian:self_harm_crisis"])


if __name__ == "__main__":
    unittest.main()

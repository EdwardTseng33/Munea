#!/usr/bin/env python3
"""緊急聯絡人通知（2026-11-09 1.0.72）：
一、選人只收同家庭圈成員，最多 3 位、排除自己
二、存檔按人合併（vitals 同招）
三、派送去重／限頻（30 分鐘同桶不多排）
四、鎖定畫面文案完全通用（無健康數值／逐字稿／長輩名）
五、守護腦 hook：familyNotificationCandidate 才派送、沒 person_id 不派送。"""
import os
import sys
import tempfile
import unittest
from unittest import mock

os.environ.setdefault("GEMINI_API_KEY", "safety-contacts-test-key")
os.environ["MUNEA_DATABASE_PROVIDER"] = "json"
_TMP = tempfile.mkdtemp(prefix="munea-safety-contacts-")
# (env var, server 模組常數, 檔名)
_STORES = (
    ("MUNEA_FAMILY_STATE_STORE_PATH", "FAMILY_STATE_STORE_PATH", "family_state_store.json"),
    ("MUNEA_APP_PROFILE_STORE_PATH", "APP_PROFILE_STORE_PATH", "app_profile_store.json"),
    ("MUNEA_NOTIFICATION_EVENTS_PATH", "NOTIFICATION_EVENTS_PATH", "notification_events.json"),
    ("MUNEA_NOTIFICATION_DELIVERIES_PATH", "NOTIFICATION_DELIVERIES_PATH", "notification_deliveries.json"),
    ("MUNEA_PUSH_DEVICES_PATH", "PUSH_DEVICES_PATH", "push_devices.json"),
    ("MUNEA_NOTIFICATION_SETTINGS_PATH", "NOTIFICATION_SETTINGS_PATH", "notification_settings.json"),
)
for _env, _attr, _name in _STORES:
    os.environ[_env] = os.path.join(_TMP, _name)
sys.path.insert(0, os.path.dirname(__file__))

import server  # noqa: E402
import notification_service  # noqa: E402

# 整包 pytest 一起跑時 server 早被別的測試檔 import 過，上面的 env var 不會再被讀，
# 路徑常數會指向 engine/ 底下的真檔或別人的暫存檔——所以這裡直接把模組常數換成自己的暫存檔，
# 跑完換回去。
_ORIGINAL_PATHS = {}


def setUpModule():
    for _env, attr, name in _STORES:
        _ORIGINAL_PATHS[attr] = getattr(server, attr)
        setattr(server, attr, os.path.join(_TMP, name))


def tearDownModule():
    for attr, value in _ORIGINAL_PATHS.items():
        setattr(server, attr, value)
    _ORIGINAL_PATHS.clear()


class _IsolatedTestCase(unittest.TestCase):
    """每一條都在『沒有登入身分』的本機 JSON 模式下跑——前面測試檔若漏 reset
    REQUEST_DATA_IDENTITY，不會把存推播裝置／讀通知改成別人的身分。"""

    def setUp(self):
        env = mock.patch.dict(os.environ, {"MUNEA_DATABASE_PROVIDER": "json"})
        env.start()
        self.addCleanup(env.stop)
        token = server.REQUEST_DATA_IDENTITY.set({})
        self.addCleanup(server.REQUEST_DATA_IDENTITY.reset, token)
        super().setUp()


def _seed_members(*ids_and_names):
    for pid, name in ids_and_names:
        server.save_family_member({"id": pid, "displayName": name, "role": "family_contact"})


class SelectionValidationTest(_IsolatedTestCase):
    def test_filters_non_members_and_self_and_caps_at_three(self):
        _seed_members(("m1", "大女兒"), ("m2", "二兒子"), ("m3", "小兒子"), ("m4", "媳婦"))
        cleaned = server.normalize_safety_contacts_selection(
            "elder-a", "shared",
            ["m1", "m2", "m3", "m4", "stranger", "elder-a", "m1"],
        )
        self.assertEqual(cleaned, ["m1", "m2", "m3"])

    def test_no_members_rejects_everything(self):
        cleaned = server.normalize_safety_contacts_selection("elder-b", "shared-empty-group", ["ghost-1"])
        self.assertEqual(cleaned, [])


class SaveLoadRoundtripTest(_IsolatedTestCase):
    def test_save_merges_by_person_not_overwrite(self):
        _seed_members(("c1", "大女兒"), ("c2", "二兒子"))
        server.save_safety_contacts_entry("shared", "elder-x", ["c1"])
        server.save_safety_contacts_entry("shared", "elder-y", ["c2"])
        entry = server.load_safety_contacts_entry("shared")
        self.assertEqual(entry.get("elder-x"), ["c1"])
        self.assertEqual(entry.get("elder-y"), ["c2"])

    def test_response_save_then_load_roundtrip(self):
        _seed_members(("c3", "媳婦"))
        save_result = server.safety_contacts_response({
            "action": "save", "personId": "elder-z", "familyGroupId": "shared",
            "contactPersonIds": ["c3", "nobody"],
        })
        self.assertTrue(save_result["ok"])
        self.assertEqual(save_result["contactPersonIds"], ["c3"])
        load_result = server.safety_contacts_response({"action": "load", "personId": "elder-z", "familyGroupId": "shared"})
        self.assertEqual(load_result["contactPersonIds"], ["c3"])


class DispatchDedupeTest(_IsolatedTestCase):
    def test_no_contacts_is_clean_noop(self):
        result = server.dispatch_safety_alert("elder-lonely", "vitals")
        self.assertEqual(result, {"queued": 0, "contactCount": 0})

    def test_unknown_category_is_clean_noop(self):
        result = server.dispatch_safety_alert("elder-x", "something_else")
        self.assertEqual(result, {"queued": 0, "contactCount": 0})

    def test_dispatch_dedupes_within_same_time_bucket(self):
        _seed_members(("d1", "大女兒"), ("d2", "二兒子"))
        server.save_safety_contacts_entry("shared", "elder-dedupe", ["d1", "d2"])
        first = server.dispatch_safety_alert("elder-dedupe", "guardian")
        second = server.dispatch_safety_alert("elder-dedupe", "guardian")
        self.assertEqual(first["contactCount"], 2)
        self.assertEqual(second["contactCount"], 2)
        events, _backend = server.load_notification_events(limit=200)
        matching = [e for e in events if e.get("actorPersonId") == "elder-dedupe"]
        self.assertEqual(len(matching), 2)

    def test_lock_screen_has_no_sensitive_specifics(self):
        _seed_members(("e1", "大女兒"))
        server.save_safety_contacts_entry("shared", "elder-privacy", ["e1"])
        server.dispatch_safety_alert("elder-privacy", "vitals")
        events, _backend = server.load_notification_events(limit=200)
        ev = next(e for e in events if e.get("actorPersonId") == "elder-privacy")
        lock_title, lock_body = notification_service.lock_screen_content(ev, show_sensitive_content=False)
        self.assertEqual(lock_title, "沐寧提醒")
        self.assertNotIn("elder-privacy", lock_body)
        self.assertNotIn("血壓", lock_body)
        self.assertNotIn("心率", lock_body)
        self.assertEqual(ev["sensitivity"], "health_sensitive")
        self.assertEqual(ev["eventType"], "health_alert")


class ContactAssignmentTest(_IsolatedTestCase):
    """子女端『你是 X 的緊急聯絡人』提示要用的資料來源（2026-11-09 補、#687 coordinator 提醒後補）。"""

    def test_contact_sees_who_picked_them(self):
        _seed_members(("g1", "大女兒"))
        server.save_safety_contacts_entry("shared", "elder-g", ["g1"])
        load_as_contact = server.safety_contacts_response({"action": "load", "personId": "g1", "familyGroupId": "shared"})
        self.assertEqual(len(load_as_contact["contactFor"]), 1)
        self.assertEqual(load_as_contact["contactFor"][0]["personId"], "elder-g")

    def test_elder_does_not_see_themselves_as_a_contact(self):
        _seed_members(("g2", "二兒子"))
        server.save_safety_contacts_entry("shared", "elder-h", ["g2"])
        load_as_elder = server.safety_contacts_response({"action": "load", "personId": "elder-h", "familyGroupId": "shared"})
        self.assertEqual(load_as_elder["contactFor"], [])

    def test_no_assignment_is_clean_empty_list(self):
        result = server.safety_contact_assignments_for("nobody-picked-me", "shared")
        self.assertEqual(result, [])


class SafetyAlertEndpointGuardTest(_IsolatedTestCase):
    def test_guardian_category_rejected_from_public_endpoint(self):
        result = server.safety_alert_response({"category": "guardian", "personId": "elder-1"})
        self.assertEqual(result, {"ok": False, "error": "category_not_allowed"})

    def test_vitals_category_allowed(self):
        _seed_members(("f1", "大女兒"))
        server.save_safety_contacts_entry("shared", "elder-vitals", ["f1"])
        result = server.safety_alert_response({
            "category": "vitals", "personId": "elder-vitals", "familyGroupId": "shared",
        })
        self.assertTrue(result["ok"])
        self.assertEqual(result["queued"], 1)


def _register_phone(person_id, token_char, locale="zh-TW"):
    server.save_push_device(notification_service.normalize_device({
        "personId": person_id, "accountId": "acc-" + person_id, "authUserId": "auth-" + person_id,
        "token": token_char * 64, "bundleId": "net.munea.app", "locale": locale,
        "permissionStatus": "authorized", "notificationsEnabled": True,
    }))


def _notices(elder, contact):
    events = server.read_json_file(server.NOTIFICATION_EVENTS_PATH, [])
    return [e for e in events if e.get("actorPersonId") == elder and e.get("recipientPersonId") == contact]


def _deliveries(event_id):
    return [d for d in server.read_json_file(server.NOTIFICATION_DELIVERIES_PATH, []) if d.get("eventId") == event_id]


class NeverSilentlyMissedTest(_IsolatedTestCase):
    """2026-12-23 Edward：我們的義務就是確認用戶有設定緊急聯絡人時，通知有正確送到對方手機的推播上。
    每一種「以前會安靜地漏掉」的情況都演一次。"""

    def test_member_lookup_failure_does_not_wipe_the_saved_list(self):
        _seed_members(("n1", "大女兒"))
        save = {"action": "save", "personId": "elder-n1", "familyGroupId": "shared", "contactPersonIds": ["n1"]}
        self.assertTrue(server.safety_contacts_response(save)["ok"])
        with mock.patch.object(server, "load_family_members", side_effect=RuntimeError("db down")):
            self.assertFalse(server.safety_contacts_response(save)["ok"])
        self.assertEqual(server.load_safety_contacts_entry("shared")["elder-n1"], ["n1"])

    def test_unreadable_list_is_an_error_not_no_contacts(self):
        with mock.patch.object(server, "load_safety_contacts_entry", side_effect=RuntimeError("db down")) as load:
            result = server.dispatch_safety_alert("elder-n2", "guardian")
        self.assertEqual(result, {"queued": 0, "contactCount": 0, "error": "contacts_unavailable"})
        self.assertEqual(load.call_count, 2)                               # 先再試一次

    def test_one_hiccup_still_notifies(self):
        _seed_members(("n3", "大女兒"))
        server.save_safety_contacts_entry("shared", "elder-n3", ["n3"])
        real, calls = server.enqueue_notification_event, []

        def flaky(item, **kw):
            calls.append(1)
            if len(calls) == 1:
                raise RuntimeError("blip")
            return real(item, **kw)
        with mock.patch.object(server, "enqueue_notification_event", side_effect=flaky):
            result = server.dispatch_safety_alert("elder-n3", "guardian")
        self.assertEqual((result["queued"], result["contactCount"], result["reachable"]), (1, 1, 0))
        self.assertEqual(len(_notices("elder-n3", "n3")), 1)

    def test_list_saved_under_another_circle_is_still_found(self):
        """名單存在他加入的圈，通話端算出來的是他自己的圈：以前查不到就誰也不通知。"""
        entries = {"g-own": {}, "g-joined": {"elder-n4": ["n4"]}}
        backend = mock.Mock()
        backend.enabled.return_value = True
        backend.family_group_ids_for_person.return_value = ["g-joined", "g-own"]
        with mock.patch.object(server, "data_backend", return_value=backend), \
                mock.patch.object(server, "load_safety_contacts_entry", side_effect=lambda g: entries[g]), \
                mock.patch.object(server, "load_family_members", return_value=[{"personId": "n4"}]) as members:
            self.assertEqual(server.resolve_safety_contacts("elder-n4", "g-own"), ([("g-joined", "n4")], None))
        self.assertEqual(members.call_args.kwargs["family_group_id"], "g-joined")   # 對方要是那個圈的人才算

    def _two_circles(self, entries, unreadable=()):
        """兩個家庭圈都有名單；回 (進場用的 context, 存檔紀錄)。"""
        own, joined = "11111111-1111-4111-8111-111111111111", "22222222-2222-4222-8222-222222222222"
        book = {own: dict(entries[0]), joined: dict(entries[1])}
        backend = mock.Mock()
        backend.enabled.return_value = True
        backend.family_group_id = own
        backend.person_id = "e1"
        backend.family_group_ids_for_person.return_value = [joined, own]
        backend.push_readiness_for_persons.side_effect = lambda ids: {i: False for i in ids}

        def read(group):
            if group in unreadable:
                raise RuntimeError("db down")
            return dict(book[group])

        def write(group, elder, ids):
            book[group][elder] = list(ids)
        ctx = [mock.patch.object(server, "data_backend", return_value=backend),
               mock.patch.object(server, "load_safety_contacts_entry", side_effect=read),
               mock.patch.object(server, "save_safety_contacts_entry", side_effect=write),
               mock.patch.object(server, "load_family_members", return_value=[{"personId": p} for p in ("a", "b", "e1")]),
               mock.patch.object(server, "_safety_alert_elder_label", return_value="")]
        for c in ctx:
            c.start()
            self.addCleanup(c.stop)
        return own, joined, book

    def test_removed_contact_is_gone_from_every_circle(self):
        """在別的圈設過的人，這次沒選就要真的拿掉——他可能正是想避開的人。"""
        own, joined, book = self._two_circles(({"e1": ["a"], "x": ["a"]}, {}))
        self.assertEqual(server.safety_contacts_response({"familyGroupId": joined})["contactPersonIds"], ["a"])   # 看得到
        out = server.safety_contacts_response({"action": "save", "familyGroupId": joined, "contactPersonIds": ["b"]})
        self.assertEqual((out["ok"], out["contactPersonIds"]), (True, ["b"]))
        self.assertEqual(server.resolve_safety_contacts("e1", own), ([(joined, "b")], None))
        self.assertEqual(book[own]["x"], ["a"])                             # 別人的名單不動

    def test_saving_under_the_alias_does_not_clear_itself(self):
        own, _joined, book = self._two_circles(({}, {}))
        book["shared"] = book[own]
        self.assertTrue(server.safety_contacts_response({"action": "save", "familyGroupId": "shared", "contactPersonIds": ["b"]})["ok"])
        self.assertEqual(book[own]["e1"], ["b"])

    def test_one_unreadable_circle_does_not_silence_the_other(self):
        own, joined = "11111111-1111-4111-8111-111111111111", "22222222-2222-4222-8222-222222222222"
        self._two_circles(({}, {"e1": ["b"]}), unreadable=(own,))
        with mock.patch.object(server, "_enqueue_safety_notification", return_value=True) as sent:
            result = server.dispatch_safety_alert("e1", "guardian", own)
        self.assertEqual(sent.call_args.args[1:3], ("b", joined))
        self.assertEqual((result["queued"], result["error"]), (1, "contacts_unavailable"))      # 送得到的先送，仍然告警
        with self.assertRaises(RuntimeError):
            server.safety_contacts_response({"familyGroupId": joined})                          # 畫面不能當成「沒設」

    def test_contact_in_another_circle_is_told_too(self):
        self._two_circles(({"a": ["e1"]}, {"b": ["e1"], "a": ["e1"]}))
        self.assertEqual(sorted(x["personId"] for x in server.safety_contact_assignments_for("e1", None)), ["a", "b"])

    def test_alert_expires_so_an_old_one_never_pops_up(self):
        _seed_members(("n8", "大女兒"))
        server.save_safety_contacts_entry("shared", "elder-n8", ["n8"])
        with mock.patch.object(server, "enqueue_notification_event", return_value=({"id": "x"}, "json")) as enqueue:
            server.dispatch_safety_alert("elder-n8", "guardian")
        left = server.parse_iso_datetime(enqueue.call_args.args[0]["expiresAt"]) - server.datetime.now(server.timezone.utc)
        self.assertAlmostEqual(left.total_seconds() / 3600, 12, delta=0.1)

    def test_contact_category_switch_does_not_block_it(self):
        """分類開關寫的是「通知你選定的家人」；聯絡人關掉它，不能讓家人的警訊安靜消失。"""
        off = {"pushEnabled": True, "categories": {"safety": False, "medication": False}}
        self.assertTrue(notification_service.push_allowed(off, "health_alert"))
        self.assertFalse(notification_service.push_allowed(off, "medication_due"))
        # 總開關由「手機停止登記」執行，不在這裡擋（見 test_notification_settings 的 MasterSwitchStopsEveryPhoneTest）
        self.assertTrue(notification_service.push_allowed({**off, "pushEnabled": False}, "health_alert"))

    def test_someone_who_left_the_circle_is_not_notified(self):
        _seed_members(("n5", "大女兒"))
        server.save_safety_contacts_entry("shared", "elder-n5", ["n5", "gone-1"])
        self.assertEqual(server.dispatch_safety_alert("elder-n5", "guardian")["contactCount"], 1)

    def test_contact_reads_it_in_their_own_language(self):
        _seed_members(("n6", "Daughter"))
        server.save_safety_contacts_entry("shared", "elder-n6", ["n6"])
        backend = mock.Mock()
        backend.enabled.return_value = True
        backend.notification_locale_for_person.return_value = "en"
        with mock.patch.object(server, "data_backend", return_value=backend):
            self.assertEqual(server._notification_locale_for("n6"), "en")
        with mock.patch.object(server, "_notification_locale_for", return_value="en"):
            server.dispatch_safety_alert("elder-n6", "guardian")
        self.assertIn("Munea alert", _notices("elder-n6", "n6")[0]["title"])

    def test_vitals_that_cannot_be_queued_raise_a_system_alert(self):
        _seed_members(("n7", "大女兒"))
        server.save_safety_contacts_entry("shared", "elder-n7", ["n7"])
        for broken in ("enqueue_notification_event", "load_safety_contacts_entry"):
            with mock.patch.object(server, broken, side_effect=RuntimeError("db down")), \
                    mock.patch.object(server.notify, "alert") as alert:
                server.safety_alert_response({"category": "vitals", "personId": "elder-n7"})
            self.assertEqual(alert.call_count, 1, broken)
            self.assertNotIn("n7", str(alert.call_args))                    # 不帶任何人的編號


class ConfirmContactTest(_IsolatedTestCase):
    """設為緊急聯絡人的當下就送一則到他手機：他知道這件事，也當場證明這條路通。"""

    def test_sent_right_away_when_the_phone_is_ready_and_only_once(self):
        _seed_members(("k1", "大女兒"))
        _register_phone("k1", "1")
        save = {"action": "save", "personId": "elder-k1", "familyGroupId": "shared", "contactPersonIds": ["k1"]}
        server.safety_contacts_response(save)
        server.safety_contacts_response(save)
        notices = _notices("elder-k1", "k1")
        self.assertEqual(len(notices), 1)
        self.assertIn("緊急聯絡人", notices[0]["title"])
        self.assertEqual(len(_deliveries(notices[0]["id"])), 1)
        self.assertEqual(notification_service.lock_screen_content(notices[0])[1], "家人把你設為緊急聯絡人，解鎖後查看。")

    def test_waits_until_the_phone_can_receive_it(self):
        _seed_members(("k2", "二兒子"))
        server.safety_contacts_response({"action": "save", "personId": "elder-k2", "familyGroupId": "shared",
                                         "contactPersonIds": ["k2"]})
        self.assertEqual(_notices("elder-k2", "k2"), [])                     # 還收不到：先不發
        phone = {"action": "register", "device": {
            "personId": "k2", "accountId": "acc-k2", "authUserId": "auth-k2", "token": "2" * 64,
            "bundleId": "net.munea.app", "permissionStatus": "authorized", "notificationsEnabled": True}}
        with mock.patch.object(server, "_notification_identity", return_value={}):
            self.assertTrue(server.push_devices_response(phone)["ok"])
            self.assertTrue(server.push_devices_response(phone)["ok"])       # 每次開 App 都會登記一次
        self.assertEqual(len(_notices("elder-k2", "k2")), 1)

    def test_a_broken_notice_never_breaks_saving_or_registering(self):
        _seed_members(("k3", "媳婦"))
        _register_phone("k3", "3")
        with mock.patch.object(server, "enqueue_notification_event", side_effect=RuntimeError("db down")):
            self.assertTrue(server.safety_contacts_response({
                "action": "save", "personId": "elder-k3", "familyGroupId": "shared", "contactPersonIds": ["k3"]})["ok"])
            self.assertEqual(server.confirm_safety_contact_for_device("k3"), 0)

    def test_every_language_has_the_wording(self):
        for locale in ("zh-TW", "en", "ja", "es"):
            copy = notification_service.health_alert_copy("contact_set", "X", locale)
            self.assertIn("X", copy["title"])
            self.assertNotIn("X", copy["publicBody"])


class AdminNotifiedTest(_IsolatedTestCase):
    """後台安全紀錄：每一件都看得到通知有沒有送到聯絡人手機。"""

    # 事件時間從「現在」往回推兩小時。原本寫死 2026-12-23 08:00，過了 12 小時
    # （SAFETY_ALERT_EXPIRES_HOURS）「還在送」就會被算成「沒送出去」，測試從隔天清晨起一直紅。
    EVENT_AT = server.datetime.now(server.timezone.utc) - server.timedelta(hours=2)

    @staticmethod
    def _row(contact, minutes, deliveries, category="guardian"):
        at = AdminNotifiedTest.EVENT_AT + server.timedelta(minutes=minutes)
        return {"actor_person_id": "e", "recipient_person_id": contact, "created_at": at.isoformat(),
                "metadata": {"category": category}, "notification_deliveries": deliveries}

    def _attach(self, rows):
        backend = mock.Mock()
        backend.enabled.return_value = True
        if isinstance(rows, Exception):
            backend.load_safety_notifications.side_effect = rows
        else:
            backend.load_safety_notifications.return_value = rows
        event = {"source": "guardian", "personId": "e", "eventTime": self.EVENT_AT.isoformat()}
        with mock.patch.object(server, "data_backend", return_value=backend):
            return server.attach_safety_notifications([event], "2026-12-01T00:00:00Z"), event

    def test_each_contact_gets_one_state(self):
        known, event = self._attach([
            self._row("a", 1, [{"status": "accepted"}, {"status": "invalid_token"}]),     # 兩支手機，一支收到就算
            self._row("b", 1, []),                                                        # 沒有收得到推播的手機
            self._row("c", 1, [{"status": "suppressed", "error_code": "BadTopic"}]),
            self._row("d", 1, [{"status": "suppressed", "error_code": "push_disabled_by_settings"}]),
            self._row("f", 1, [{"status": "queued"}]),
            self._row("i", 1, [{"status": "suppressed", "error_code": "device_changed_owner"}]),
            self._row("g", 600, [{"status": "accepted"}]),                                # 十小時後那次，不算這件
            self._row("h", 1, [{"status": "accepted"}], category="contact_set"),          # 設定時那則，不算
        ])
        self.assertTrue(known)
        self.assertEqual(event["notified"], {"sent": 1, "unreachable": 3, "failed": 1, "sending": 1})

    def test_never_sent_before_it_expired_counts_as_failed(self):
        self.assertEqual(server._safety_delivery_state([{"status": "sending"}], expired=True), "failed")
        self.assertEqual(server._safety_delivery_state([{"status": "sending"}, {"status": "accepted"}], expired=True), "sent")

    def test_without_the_database_it_says_unknown(self):
        backend = mock.Mock()
        backend.enabled.return_value = False
        with mock.patch.object(server, "data_backend", return_value=backend):
            self.assertFalse(server.attach_safety_notifications([], "2026-12-01T00:00:00Z"))

    def test_unreadable_is_not_reported_as_not_sent(self):
        known, event = self._attach(RuntimeError("db down"))
        self.assertFalse(known)
        self.assertNotIn("notified", event)


class StuckOutboxTest(_IsolatedTestCase):
    def _check(self, **overdue):
        backend = mock.Mock()
        backend.enabled.return_value = True
        backend.has_overdue_safety_delivery.configure_mock(**overdue)
        with mock.patch.object(server, "data_backend", return_value=backend), \
                mock.patch.object(server.notify, "alert") as alert:
            return server.alert_if_safety_push_stuck(), alert.call_count

    def test_only_a_stuck_notice_raises_an_alert(self):
        self.assertEqual(self._check(return_value=True), (True, 1))
        self.assertEqual(self._check(return_value=False), (False, 0))
        self.assertEqual(self._check(side_effect=RuntimeError("db down")), (False, 0))


class ReadinessTest(_IsolatedTestCase):
    def test_readiness_reflects_push_device_state(self):
        device = notification_service.normalize_device({
            "personId": "ready-contact", "accountId": "acc-1", "authUserId": "auth-1",
            "token": "b" * 64, "bundleId": "net.munea.app",
            "permissionStatus": "authorized", "notificationsEnabled": True,
        })
        server.save_push_device(device)
        readiness = server.safety_contacts_readiness(["ready-contact", "not-ready-contact"])
        self.assertEqual(readiness, {"ready-contact": True, "not-ready-contact": False})


class GuardianHookTest(_IsolatedTestCase):
    """守護腦 high/critical -> server.dispatch_safety_alert 的接線（2026-11-09）：
    familyNotificationCandidate 為真且有 person_id 才派送；protection_event／沒 person_id 都不派送。"""

    def setUp(self):
        super().setUp()
        import live_voice_server as voice
        self.voice = voice
        self.calls = []
        self._original_dispatch = server.dispatch_safety_alert

        def _fake_dispatch(person_id, category, **kw):
            self.calls.append((person_id, category))
            return {"queued": 0, "contactCount": 0}

        server.dispatch_safety_alert = _fake_dispatch

    def tearDown(self):
        server.dispatch_safety_alert = self._original_dispatch

    def _risk(self, level, category, family_candidate, protection_event=False):
        return {
            "risk": {
                "level": level, "categories": [category],
                "requiresAuditEvent": True, "requiresHumanEscalation": level in ("high", "critical"),
                "protectionEvent": protection_event,
            },
            "responsePolicy": {"familyNotificationCandidate": family_candidate},
        }

    def test_dispatches_for_high_risk_with_person_id(self):
        self.voice.guardian_record_and_alert(
            "user", 1, self._risk("high", "medical_emergency_signal", True),
            record_fn=lambda *a, **k: None, alert_fn=lambda *a, **k: None,
            person_id="elder-call-1",
        )
        self.assertEqual(self.calls, [("elder-call-1", "guardian")])

    def test_skips_without_person_id(self):
        self.voice.guardian_record_and_alert(
            "user", 1, self._risk("high", "medical_emergency_signal", True),
            record_fn=lambda *a, **k: None, alert_fn=lambda *a, **k: None,
            person_id=None,
        )
        self.assertEqual(self.calls, [])

    def test_skips_protection_event_even_with_person_id(self):
        self.voice.guardian_record_and_alert(
            "user", 1, self._risk("high", "protection_event", False, protection_event=True),
            record_fn=lambda *a, **k: None, alert_fn=lambda *a, **k: None,
            person_id="elder-call-2",
        )
        self.assertEqual(self.calls, [])

    def test_skips_low_level_risk(self):
        self.voice.guardian_record_and_alert(
            "user", 1, self._risk("low", "emotional_distress", False),
            record_fn=lambda *a, **k: None, alert_fn=lambda *a, **k: None,
            person_id="elder-call-3",
        )
        self.assertEqual(self.calls, [])

    def test_dispatch_failure_does_not_raise(self):
        def _boom(*a, **k):
            raise RuntimeError("boom")

        server.dispatch_safety_alert = _boom
        try:
            self.voice.guardian_record_and_alert(
                "user", 1, self._risk("critical", "self_harm_crisis", True),
                record_fn=lambda *a, **k: None, alert_fn=lambda *a, **k: None,
                person_id="elder-call-4",
            )
        except Exception as e:
            self.fail("guardian_record_and_alert must never raise, got: %s" % e)


if __name__ == "__main__":
    unittest.main(verbosity=2)

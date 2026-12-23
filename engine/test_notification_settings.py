#!/usr/bin/env python3
"""通知中心設定測試（2026-07-15 Edward 定稿）：
①沒存過設定＝不阻擋、分類全開 ②設定存取冪等 ③總開關/分類開關真的擋發送
④安全通知只管本人手機（家人收件人走自己的設定）⑤推播一律 public 文案。"""
import os
import sys
import tempfile
import unittest
from unittest import mock

os.environ.setdefault("GEMINI_API_KEY", "notification-settings-test-key")
os.environ["MUNEA_DATABASE_PROVIDER"] = "json"
_TMP = tempfile.mkdtemp(prefix="munea-notif-settings-")
# (env var, server 模組常數, 檔名)
_STORES = (
    ("MUNEA_NOTIFICATION_SETTINGS_PATH", "NOTIFICATION_SETTINGS_PATH", "notification_settings.json"),
    ("MUNEA_NOTIFICATION_EVENTS_PATH", "NOTIFICATION_EVENTS_PATH", "notification_events.json"),
    ("MUNEA_NOTIFICATION_DELIVERIES_PATH", "NOTIFICATION_DELIVERIES_PATH", "notification_deliveries.json"),
    ("MUNEA_PUSH_DEVICES_PATH", "PUSH_DEVICES_PATH", "push_devices.json"),
)
for _env, _attr, _name in _STORES:
    os.environ[_env] = os.path.join(_TMP, _name)
sys.path.insert(0, os.path.dirname(__file__))

import server  # noqa: E402
import notification_service  # noqa: E402
import apns_service  # noqa: E402

# 整包 pytest 一起跑時 server 早被別的測試檔 import 過，上面的 env var 不會再被讀，
# 路徑常數會指向 engine/notification_settings.json（進版控的真檔）或別人的暫存檔——
# 所以直接把模組常數換成自己的暫存檔，跑完換回去。
_PATCHES = [mock.patch.object(server, _attr, os.path.join(_TMP, _name)) for _env, _attr, _name in _STORES]


def setUpModule():
    for p in _PATCHES:
        p.start()


def tearDownModule():
    for p in _PATCHES:
        p.stop()


class SettingsDefaultsAndRoundtripTest(unittest.TestCase):
    def test_defaults_allow_categories_on(self):
        # 沒存過設定＝覆蓋層不阻擋（預設關的 UX 由 App 端「未開啟不註冊裝置」實現）
        settings = server.load_notification_settings("person-x")
        self.assertTrue(settings["pushEnabled"])
        self.assertEqual(settings["categories"],
                         {c: True for c in notification_service.NOTIFICATION_CATEGORIES})

    def test_set_and_get_roundtrip(self):
        server.save_notification_settings(
            {"pushEnabled": True, "categories": {"medication": False, "bogus": False}},
            person_id="person-y")
        settings = server.load_notification_settings("person-y")
        self.assertTrue(settings["pushEnabled"])
        self.assertFalse(settings["categories"]["medication"])
        self.assertTrue(settings["categories"]["clinic"])
        self.assertNotIn("bogus", settings["categories"])

    def test_response_get_and_set(self):
        result = server.notification_settings_response(
            {"action": "set", "pushEnabled": True})
        self.assertTrue(result["ok"] and result["settings"]["pushEnabled"])
        self.assertTrue(server.notification_settings_response({})["settings"]["pushEnabled"])


class PushAllowedTest(unittest.TestCase):
    def test_master_switch_blocks_everything_but_the_emergency_contact_push(self):
        """給緊急聯絡人的看「手機有沒有登記要收」，不看這份設定：設定沒同步到時，不能擋掉開了通知的人。
        總開關關掉會把手機一起停掉（MasterSwitchStopsEveryPhoneTest），所以照樣不會收到。"""
        settings = {"pushEnabled": False, "categories": {}}
        for event_type in ("medication_due", "clinic_upcoming", "family_relay"):
            self.assertFalse(notification_service.push_allowed(settings, event_type))
        self.assertTrue(notification_service.push_allowed(settings, "health_alert"))

    def test_category_switch_blocks_only_its_type(self):
        settings = {"pushEnabled": True, "categories": {"medication": False}}
        self.assertFalse(notification_service.push_allowed(settings, "medication_due"))
        self.assertTrue(notification_service.push_allowed(settings, "clinic_upcoming"))
        self.assertTrue(notification_service.push_allowed(settings, "family_relay"))

    def test_safety_switch_is_per_recipient(self):
        """每個人用自己的設定。給緊急聯絡人的警訊不看 safety 分類（2026-12-23）：
        那個開關寫的是「通知你選定的家人」，聯絡人關掉它，不能讓家人的警訊安靜消失。"""
        server.save_notification_settings(
            {"pushEnabled": True, "categories": {"safety": False}}, person_id="elder-1")
        server.save_notification_settings(
            {"pushEnabled": True}, person_id="family-1")
        elder = server.load_notification_settings("elder-1")
        family = server.load_notification_settings("family-1")
        self.assertTrue(notification_service.push_allowed(elder, "health_alert"))
        self.assertTrue(notification_service.push_allowed(family, "health_alert"))


class MasterSwitchStopsEveryPhoneTest(unittest.TestCase):
    """總開關跟著人走：在一支手機關掉，名下每一支都停；別人的不動；重新登記就恢復。"""

    def _as(self, person):
        token = server.REQUEST_DATA_IDENTITY.set(
            {"accountId": "acc-" + person, "personId": person, "authUserId": "auth-" + person})
        self.addCleanup(server.REQUEST_DATA_IDENTITY.reset, token)

    def _register(self, char):
        device, error = server.save_push_device({
            "token": char * 64, "environment": "production", "bundleId": "net.munea.app",
            "permissionStatus": "authorized", "notificationsEnabled": True, "locale": "zh-TW"})
        self.assertIsNotNone(device, error)

    def setUp(self):
        path = os.path.join(tempfile.mkdtemp(prefix="munea-switch-"), "push_devices.json")
        patcher = mock.patch.object(server, "PUSH_DEVICES_PATH", path)
        patcher.start()
        self.addCleanup(patcher.stop)

    def test_off_stops_all_my_phones_and_register_brings_one_back(self):
        self._as("other")
        self._register("c")
        self._as("contact")
        self._register("a")
        self._register("b")
        server.notification_settings_response({"action": "set", "pushEnabled": True, "categories": {"family": False}})
        self.assertTrue(server.safety_contacts_readiness(["contact"])["contact"])      # 只改分類：手機不動
        server.notification_settings_response({"action": "set", "pushEnabled": False})
        self.assertEqual(server.safety_contacts_readiness(["contact", "other"]), {"contact": False, "other": True})
        self._register("a")                                                            # 重新打開＝App 會再登記一次
        self.assertTrue(server.safety_contacts_readiness(["contact"])["contact"])

    def test_failure_to_stop_is_not_reported_as_saved(self):
        self._as("contact")
        with mock.patch.object(server, "disable_all_push_devices", side_effect=RuntimeError("cloud down")):
            with self.assertRaises(RuntimeError):
                server.notification_settings_response({"action": "set", "pushEnabled": False})


class ClaimKnowsTheRecipientTest(unittest.TestCase):
    """領件函式不帶收件人；補查得到，分類開關才有作用。查不到照樣送。"""
    EVENT = "11111111-2222-4333-8444-555555555555"

    def _adapter(self, events):
        from supabase_adapter import SupabaseAdapter
        adapter = SupabaseAdapter.__new__(SupabaseAdapter)
        adapter.enabled = lambda: True
        self.asked = []
        adapter._request = lambda *a, **k: [
            {"delivery_id": "d1", "event_id": self.EVENT, "event_type": "family_relay"},
            {"delivery_id": "d2", "event_id": "99999999-2222-4333-8444-555555555555", "event_type": "health_alert"}]

        def select(table, query):
            self.asked.append((table, query["id"]))
            if isinstance(events, Exception):
                raise events
            return events
        adapter._select = select
        return adapter

    def test_recipient_is_filled_in_for_switchable_types_only(self):
        for channels in (["apns"], ["fcm"], ["apns", "fcm"]):   # iPhone、安卓、兩條一起領，都要補得到
            with self.subTest(channels=channels):
                adapter = self._adapter([{"id": self.EVENT, "recipient_person_id": "p1"}])
                rows = adapter.claim_notification_deliveries(channels=channels)
                self.assertEqual([r.get("recipient_person_id") for r in rows], ["p1", None])
                self.assertEqual(self.asked, [("notification_events", "in.(%s)" % self.EVENT)])

    def test_lookup_failure_still_returns_the_deliveries(self):
        rows = self._adapter(RuntimeError("down")).claim_notification_deliveries()
        self.assertEqual([r.get("recipient_person_id") for r in rows], [None, None])


class DrainSuppressionTest(unittest.TestCase):
    def test_drain_suppresses_when_settings_block(self):
        completed = []

        class FakeAdapter:
            def claim_notification_deliveries(self, limit=50):
                return [{"delivery_id": "d1", "recipient_person_id": "elder-1",
                         "event_type": "medication_due"}]

            def complete_notification_delivery(self, delivery_id, status, **kw):
                completed.append((delivery_id, status, kw.get("error_code")))

        result = apns_service.drain_outbox(
            FakeAdapter(), sender=object(),
            push_allowed_fn=lambda d: False)
        self.assertEqual(result["summary"]["suppressed"], 1)
        self.assertEqual(completed, [("d1", "suppressed", "push_disabled_by_settings")])


class PublicCopyAlwaysTest(unittest.TestCase):
    def test_payload_ignores_show_sensitive_flag(self):
        payload = apns_service.build_payload({
            "sensitivity": "health_sensitive", "show_sensitive_content": True,
            "title": "該吃脂溶錠了", "body": "脂溶錠 2 顆",
            "public_title": "沐寧提醒", "public_body": "你的健康提醒到了，解鎖後查看。",
        })
        alert = payload["aps"]["alert"]
        self.assertNotIn("脂溶錠", alert["title"] + alert["body"])
        self.assertEqual(alert["title"], "沐寧提醒")


if __name__ == "__main__":
    unittest.main(verbosity=2)

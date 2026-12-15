#!/usr/bin/env python3
import os
import json
import sys
import tempfile
import unittest
from unittest.mock import patch

os.environ.setdefault("GEMINI_API_KEY", "family-relay-test-key")
os.environ["MUNEA_DATABASE_PROVIDER"] = "json"
os.environ["MUNEA_FAMILY_RELAY_SIGNING_SECRET"] = "family-relay-unit-secret"
sys.path.insert(0, os.path.dirname(__file__))

import server  # noqa: E402
import live_voice_server  # noqa: E402
import chat_engine as eng  # noqa: E402
from supabase_adapter import SupabaseAdapter  # noqa: E402


SENDER = "11111111-1111-4111-8111-111111111111"
RECIPIENT = "22222222-2222-4222-8222-222222222222"
OTHER = "33333333-3333-4333-8333-333333333333"
FAMILY = "44444444-4444-4444-8444-444444444444"


def json_backend(person_id):
    return SupabaseAdapter(
        env={"MUNEA_DATABASE_PROVIDER": "json"},
        identity={"personId": person_id, "familyGroupId": FAMILY},
    )


class FamilyRelayTests(unittest.TestCase):
    def setUp(self):
        handle = tempfile.NamedTemporaryFile(suffix=".json", delete=False)
        handle.write(b"[]")
        handle.close()
        self.path = handle.name
        self.path_patch = patch.object(server, "FAMILY_RELAYS_PATH", self.path)
        self.path_patch.start()

    def tearDown(self):
        self.path_patch.stop()
        try:
            os.unlink(self.path)
        except OSError:
            pass

    def response(self, person_id, payload):
        with patch.object(server, "data_backend", return_value=json_backend(person_id)):
            return server.family_relays_response(payload)

    def test_relay_is_recipient_specific_and_delivered_once(self):
        created = self.response(SENDER, {
            "action": "create",
            "relay": {
                "senderPersonId": OTHER,
                "recipientPersonId": RECIPIENT,
                "senderLabel": "媽媽",
                "recipientLabel": "小宇",
                "content": "晚上早點睡，不要又熬夜了",
            },
        })
        self.assertTrue(created["ok"])
        self.assertEqual(created["relay"]["senderPersonId"], SENDER)
        self.assertIsNone(self.response(OTHER, {"action": "claim"})["relay"])

        claimed = self.response(RECIPIENT, {"action": "claim"})["relay"]
        self.assertEqual(claimed["content"], "晚上早點睡，不要又熬夜了")
        self.assertEqual(claimed["status"], "claimed")
        self.assertTrue(live_voice_server.verify_family_relay_proof(claimed))
        self.assertFalse(live_voice_server.verify_family_relay_proof({**claimed, "content": "被竄改的話"}))

        wrong = self.response(RECIPIENT, {"action": "ack", "id": claimed["id"], "claimToken": "wrong"})
        self.assertFalse(wrong["ok"])
        delivered = self.response(RECIPIENT, {
            "action": "ack", "id": claimed["id"], "claimToken": claimed["claimToken"],
        })
        self.assertTrue(delivered["ok"])
        self.assertEqual(delivered["relay"]["status"], "delivered")
        self.assertIsNone(self.response(RECIPIENT, {"action": "claim"})["relay"])

    def test_failed_call_can_release_for_next_attempt(self):
        self.response(SENDER, {
            "action": "create",
            "relay": {"recipientPersonId": RECIPIENT, "senderLabel": "阿嬤", "recipientLabel": "小宇", "content": "記得吃早餐"},
        })
        claimed = self.response(RECIPIENT, {"action": "claim"})["relay"]
        released = self.response(RECIPIENT, {
            "action": "release", "id": claimed["id"], "claimToken": claimed["claimToken"],
        })
        self.assertTrue(released["ok"])
        self.assertEqual(released["relay"]["status"], "pending")
        self.assertIsNotNone(self.response(RECIPIENT, {"action": "claim"})["relay"])

    def test_stale_claim_from_force_quit_is_requeued(self):
        self.response(SENDER, {
            "action": "create",
            "relay": {"recipientPersonId": RECIPIENT, "senderLabel": "媽媽", "recipientLabel": "小宇", "content": "早點休息"},
        })
        claimed = self.response(RECIPIENT, {"action": "claim"})["relay"]
        with open(self.path, encoding="utf-8") as source:
            items = json.load(source)
        items[0]["claimedAt"] = "2020-01-01T00:00:00+00:00"
        with open(self.path, "w", encoding="utf-8") as target:
            json.dump(items, target, ensure_ascii=False)
        reclaimed = self.response(RECIPIENT, {"action": "claim"})["relay"]
        self.assertEqual(reclaimed["id"], claimed["id"])
        self.assertNotEqual(reclaimed["claimToken"], claimed["claimToken"])


class RelayConfirmationRuleTests(unittest.TestCase):
    """傳話要「整理過、唸回去、他點頭」才送（Edward 2026-07-31）。

    他對寧寧說的是「幫我跟他說他晚餐的藥忘記吃了」——那是講給寧寧聽的第三人稱。
    原句照送，收到的人會看到一句在講別人的話。所以要先轉成「直接對收件人說」的口氣；
    但整理會有走鐘風險，唸回去讓他點頭就是那道保險。這兩件缺一不可，所以一起守。
    """

    def setUp(self):
        # 2026-08-13 起，傳話這段規則從 live_voice_server.py 搬進
        # engine/persona/voice-sections.<語系>.txt（一國一本，外語版才翻得到）。
        # 這支守的是「規則有沒有在」，不是「規則寫在哪個檔」——所以連規則書一起看。
        import os
        with open(live_voice_server.__file__, encoding="utf-8") as source:
            self.source = source.read()
        sections = os.path.join(os.path.dirname(live_voice_server.__file__), "persona", "voice-sections.zh-TW.txt")
        if os.path.exists(sections):
            with open(sections, encoding="utf-8") as book:
                self.source += book.read()

    def _relay_rule(self):
        start = self.source.index("他要傳話給家庭圈成員時")
        return self.source[start:start + 900]

    def test_relay_rule_requires_rewriting_into_second_person(self):
        rule = self._relay_rule()
        self.assertIn("直接對收件人說", rule)
        self.assertIn("第二人稱", rule)

    def test_relay_rule_keeps_meaning_locked_while_rewording(self):
        rule = self._relay_rule()
        self.assertIn("只能改說法", rule)
        for forbidden in ("不補他沒說的事", "不刪他交代的細節", "不猜他的用意"):
            self.assertIn(forbidden, rule)

    def test_relay_rule_requires_read_back_and_explicit_yes(self):
        rule = self._relay_rule()
        self.assertIn("這樣可以嗎", rule)
        self.assertIn("他明確說可以才呼叫 send_family_relay", rule)
        self.assertIn("沒得到同意就不要送", rule)

    def test_relay_rule_handles_a_correction_round(self):
        # 他說「不對，要改」的時候不能就這樣送出去，也不能默默丟掉——要重整理再確認一次
        self.assertIn("重整理、再唸一次確認", self._relay_rule())

    def test_relay_tool_description_states_the_gate(self):
        declaration = next(
            fn for tool in (live_voice_server._REMINDER_TOOLS,)
            for fn in tool.function_declarations if fn.name == "send_family_relay"
        )
        self.assertIn("明確說可以之後", declaration.description)
        self.assertIn("不要呼叫", declaration.description)
        message = declaration.parameters.properties["message"].description
        self.assertIn("直接對收件人說", message)


class RelayCapabilityFactTests(unittest.TestCase):
    """她有沒有傳話工具，說明書只能講一種（2026-12-16）。

    12/15 考卷 S61：工具明明給了，她卻說「我沒有直接聯絡您女兒的工具」。原因是底盤固定寫著
    「他想傳話就引導他用 App 的傳話功能」「手上沒有傳話工具的時候…」，跟語音線的
    「你可以呼叫 send_family_relay」同時在她眼前。現在由系統照這通電話的開關只放一段。"""

    def test_core_has_no_unfilled_relay_slot_in_any_locale(self):
        for locale in ("zh-TW", "en", "ja", "es"):
            for relay in (True, False):
                core = eng.core_instruction("offline", locale, relay=relay)
                self.assertNotIn("&&RELAY_SECTION&&", core, f"{locale} relay={relay}")

    def test_with_the_tool_she_is_not_told_she_lacks_it(self):
        prompt = live_voice_server.system_instruction(allow_reminders=True)
        self.assertIn("這通電話你手上有傳話工具", prompt)
        self.assertNotIn("手上沒有傳話工具", prompt)
        self.assertNotIn("引導他用 App 的傳話功能", prompt)

    def test_without_the_tool_the_no_promise_line_stays(self):
        for prompt in (
            live_voice_server.system_instruction(allow_reminders=False),
            eng.core_instruction("offline"),
        ):
            self.assertIn("這通電話你手上沒有傳話工具", prompt)
            self.assertIn("「我幫你聯絡家人」「我提醒你家人一聲」都不可以說", prompt)
            self.assertNotIn("這通電話你手上有傳話工具", prompt)

    def test_demo_calls_never_get_the_relay_tool_wording(self):
        prompt = live_voice_server.system_instruction(allow_reminders=True, demo_mode=True)
        self.assertNotIn("這通電話你手上有傳話工具", prompt)

    def test_recipient_can_be_a_kinship_term(self):
        declaration = next(
            fn for fn in live_voice_server._REMINDER_TOOLS.function_declarations
            if fn.name == "send_family_relay"
        )
        recipient = declaration.parameters.properties["recipientName"].description
        self.assertIn("稱謂", recipient)
        self.assertIn("不需要先問全名", recipient)
        self.assertIn("不用問全名", eng.voice_sections("zh-TW")["reminders"])

    def test_relay_failure_reaches_her_as_a_plain_fact(self):
        fact = live_voice_server.relay_error_fact
        missing = fact("send_family_relay", {"status": "error", "error": "recipient_not_in_family_circle"})
        self.assertIn("家庭圈裡找不到", missing["message"])
        self.assertIn("沒有傳出去", missing["message"])
        twice = fact("send_family_relay", {"status": "error", "error": "recipient_ambiguous"})
        self.assertIn("哪一位", twice["message"])
        # 成功、別的工具、沒見過的原因：原樣回傳，交給通用說法
        ok = {"status": "ok"}
        self.assertIs(fact("set_clinic_reminder", ok), ok)
        other = {"status": "error", "error": "recipient_ambiguous"}
        self.assertIs(fact("set_clinic_reminder", other), other)
        unknown = {"status": "error", "error": "relay_write_failed"}
        self.assertIs(fact("send_family_relay", unknown), unknown)
        self.assertIn("沒有存成功", live_voice_server.tool_response_for_model(unknown)["message"])

    def test_relay_success_says_it_is_a_message_not_an_alert(self):
        sent = live_voice_server.relay_error_fact(
            "send_family_relay", {"status": "ok", "recipientName": "小美", "message": "你晚餐的藥忘記吃了"})
        self.assertEqual("ok", sent["status"])
        self.assertIn("留言給小美", sent["message"])
        self.assertEqual("你晚餐的藥忘記吃了", sent["sentMessage"])
        self.assertIn("不是馬上通知", sent["message"])
        self.assertIn("現在自己打電話或求救", sent["message"])

    def test_relay_timeout_is_reported_as_unknown_not_failed(self):
        late = live_voice_server.relay_error_fact(
            "send_family_relay", {"status": "error", "error": "app_write_timeout"})
        self.assertIn("不確定", late["message"])
        self.assertIn("不要馬上重送", late["message"])
        self.assertNotIn("沒有存成功", live_voice_server.tool_response_for_model(late)["message"])

    def test_with_the_tool_the_emergency_and_consent_lines_are_stated(self):
        # 信任審查必修：有工具之後，「急症不能拿傳話代替打電話」與「同意才送」要寫在同一段
        for locale, needles in {
            "zh-TW": ("他說可以才送", "不是馬上通知", "傳話不能代替", "不主動提議傳話"),
            "en": ("only once they say yes", "not an instant alert", "never replaces"),
            "ja": ("言われてから送ります", "すぐ届く知らせではありません", "代わりになりません"),
            "es": ("solo cuando diga que sí", "no es un aviso inmediato", "nunca lo sustituye"),
        }.items():
            section = eng.voice_sections(locale)["relay-on"]
            for needle in needles:
                self.assertIn(needle, section, f"{locale}: {needle}")

    def test_relay_facts_follow_the_call_language(self):
        fact = live_voice_server.relay_error_fact
        ok = {"status": "ok", "recipientName": "Sam"}
        self.assertIn("not an instant alert", fact("send_family_relay", ok, "en")["message"])
        self.assertIn("すぐ届く知らせではありません", fact("send_family_relay", ok, "ja")["message"])
        self.assertIn("不是馬上通知", fact("send_family_relay", ok, "zh-TW")["message"])
        # 沒有那一國的句子就退回英文，不退回中文
        self.assertIn("not an instant alert", fact("send_family_relay", ok, "es")["message"])
        for code in live_voice_server._RELAY_ERROR_FACTS:
            for lang in ("en", "ja"):
                message = fact("send_family_relay", {"status": "error", "error": code}, lang)["message"]
                self.assertNotRegex(message, "沒有傳出去|照實告訴他", f"{lang}/{code} 還是中文")

    def test_tool_description_says_leave_a_message_not_notify(self):
        declaration = next(
            fn for fn in live_voice_server._REMINDER_TOOLS.function_declarations
            if fn.name == "send_family_relay"
        )
        self.assertIn("我留言給他", declaration.description)
        self.assertIn("不說「我通知他」", declaration.description)


if __name__ == "__main__":
    unittest.main()

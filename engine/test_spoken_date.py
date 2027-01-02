#!/usr/bin/env python3
"""她的時鐘：說明書第一句是台灣時間；要存的日期跟他說的對不上，就不存、先問清楚。

2026-12-29：真的語音模型在台灣凌晨把日期答成前一天。台灣 00:00～08:00 說「明天回診」會被存成今天。
跑法：python engine/test_spoken_date.py（不需要網路或鑰匙）
"""
import datetime
import json
import os
import re
import unittest
from unittest import mock

os.environ.setdefault("GEMINI_API_KEY", "test")

import live_voice_server as lv
import localization
import spoken_date as sd
from test_voice_session_extend import _FakeSession, _FakeWs, _msg
from voice_locale_session import VoiceLocaleSession

VISIT = "set_clinic_reminder"
SAVERS = ("set_clinic_reminder", "set_personal_event", "create_family_activity")


def at(text):
    return datetime.datetime.strptime(text, "%Y-%m-%d %H:%M")


def day(text):
    return datetime.date.fromisoformat(text)


def stopped(now, date, said, st=None):
    return bool(sd.problem({} if st is None else st, {"date": date, sd.SAID: said}, now=at(now)))


class ClockLine(unittest.TestCase):
    def test_boundaries_month_and_year(self):
        for now, today, tomorrow, after in (
            ("2026-12-29 00:00", "2026年12月29日星期二，凌晨 00:00", "12月30日星期三", "12月31日星期四"),
            ("2026-12-29 07:59", "2026年12月29日星期二，早上 07:59", "12月30日星期三", "12月31日星期四"),
            ("2026-12-29 08:00", "2026年12月29日星期二，早上 08:00", "12月30日星期三", "12月31日星期四"),
            ("2026-12-31 23:59", "2026年12月31日星期四，深夜 23:59", "1月1日星期五", "1月2日星期六"),
            ("2027-01-01 00:00", "2027年1月1日星期五，凌晨 00:00", "1月2日星期六", "1月3日星期日"),
            ("2027-02-28 18:00", "2027年2月28日星期日，傍晚 18:00", "3月1日星期一", "3月2日星期二"),
        ):
            line = sd.clock_line(at(now))
            self.assertIn(f"現在是台灣時間 {today}。明天{tomorrow}，後天{after}。", line)

    def test_other_languages_get_their_own_line(self):
        line = sd.clock_line(at("2026-12-31 06:00"), "ja")
        self.assertIn("today is Thursday 2026-12-31. Tomorrow is Friday 2027-01-01", line)
        self.assertIsNone(re.search(r"[\u4e00-\u9fff]", line))

    def test_it_is_the_very_first_thing_and_said_once(self):
        for trial in ("", "agent"):
            with mock.patch.dict(os.environ, {"MUNEA_VOICE_PROMPT_STYLE": trial}):
                book = lv.system_instruction(char="寧寧", name="寧寧", user="阿明", fam=3, allow_reminders=True)
            self.assertTrue(book.startswith("現在是台灣時間 "), book[:80])
            self.assertEqual(book.count("現在是台灣時間"), 1)
            self.assertNotIn("&&TIME&&", book)

    def test_taiwan_is_eight_hours_ahead_whatever_the_machine_says(self):
        utc = datetime.datetime.now(datetime.timezone.utc).replace(tzinfo=None)
        self.assertAlmostEqual((sd.taiwan_now() - utc).total_seconds(), 8 * 3600, delta=5)


class DaysMeant(unittest.TestCase):
    def test_what_people_say(self):
        today = day("2026-12-29")      # 星期二
        for said, *days in (
            ("明天", "2026-12-30"), ("明天早上", "2026-12-30"), ("明仔載", "2026-12-30"), ("今晚", "2026-12-29"), ("今明兩天", "2026-12-29", "2026-12-30"),
            ("後天", "2026-12-31"), ("大後天", "2027-01-01"), ("三天後", "2027-01-01"), ("三天以後", "2027-01-01"), ("再過三天", "2027-01-01"),
            ("兩個禮拜後", "2027-01-12"), ("禮拜三", "2026-12-30", "2027-01-06"), ("這禮拜五", "2027-01-01"), ("下禮拜三", "2027-01-06"),
            ("下下禮拜二", "2027-01-12"), ("明天星期三", "2026-12-30"), ("禮拜三禮拜五", "2026-12-30", "2027-01-06", "2027-01-01", "2027-01-08"),
            ("1月5號", "2027-01-05"), ("一月五號", "2027-01-05"), ("下個月的五號", "2027-01-05"), ("五號", "2027-01-05"), ("三十一號", "2026-12-31"),
            ("120天後", "2027-04-28"), ("一百二十天後", "2027-04-28"), ("100天後", "2027-04-08"), ("十二天後", "2027-01-10"),
            ("民國116年12月30號", "2027-12-30"), ("民國一百一十六年一月五號", "2027-01-05"), ("二零二七年十二月三十號", "2027-12-30"),
            ("後年一月五號", "2028-01-05"), ("今年12月30號", "2026-12-30"), ("下下個月五號", "2027-02-05"), ("這個月三十號", "2026-12-30"),
            ("明年十二月三十號", "2027-12-30"), ("2027年12月30號", "2027-12-30"), ("2027-01-05", "2027-01-05"), ("元旦", "2027-01-01"), ("12/31", "2026-12-31"),
            ("tomorrow", "2026-12-30"), ("the day after tomorrow", "2026-12-31"), ("next Friday", "2027-01-01", "2027-01-08"), ("明日", "2026-12-30"),
        ):
            self.assertEqual(sd.days_meant(said, today), {day(d) for d in days}, said)
        for said in ("", "過年前", "農曆1月5號", "初一", "週末", "改天", "一個月後", "兩個月後的五號", "三年後1月5號", "大後年1月5號", "兩個禮拜後的禮拜五"):
            self.assertIsNone(sd.days_meant(said, today), said)
        for said in ("明天星期五", "明後天", "明天或後天", "禮拜三還是禮拜四"):
            self.assertEqual(sd.days_meant(said, today), set(), said + "：要先問是哪一天")

    def test_next_week_when_the_week_turns(self):
        self.assertEqual(sd.days_meant("下禮拜三", day("2027-01-04")), {day("2027-01-13")})     # 台灣星期一清晨，世界時間還是上一週
        self.assertEqual(sd.days_meant("下禮拜三", day("2027-01-03")), {day("2027-01-06"), day("2027-01-13")})   # 星期日說，兩種算法都有人用


class SavedDate(unittest.TestCase):
    def test_tomorrow_at_every_boundary(self):
        """她用世界時間算，台灣 08:00 以前的「明天」會變成今天。"""
        for now, right, wrong in (
            ("2026-12-29 05:00", "2026-12-30", "2026-12-29"), ("2026-12-29 07:59", "2026-12-30", "2026-12-29"),
            ("2026-12-29 08:00", "2026-12-30", "2026-12-29"), ("2026-12-29 23:59", "2026-12-30", "2026-12-29"),
            ("2026-12-31 07:59", "2027-01-01", "2026-12-31"), ("2027-02-28 07:59", "2027-03-01", "2027-02-28"),
        ):
            self.assertFalse(stopped(now, right, "明天"), now)
            self.assertTrue(stopped(now, wrong, "明天"), now)

    def test_middle_of_the_night_asks_once_which_day(self):
        for now in ("2026-12-29 00:00", "2026-12-29 04:59"):
            st = {"call_turns": []}
            for _ in range(2):       # 同一口氣連送兩次也不能過
                self.assertTrue(stopped(now, "2026-12-30", "明天早上", st), now)
            self.assertFalse(stopped(now, "2026-12-29", "今天早上", st), "他說的是睡醒後的今天")
            st["call_turns"].append({})
            self.assertFalse(stopped(now, "2026-12-30", "明天早上", st), "問過了")
            self.assertFalse(stopped(now, "2026-12-30", "明天12月30號"), "他說得很清楚")
            st = {"call_turns": []}
            self.assertTrue(stopped(now, "2026-12-29", "明天", st))       # 她先算錯，問他是不是 12 月 30 號
            st["call_turns"].append({})
            self.assertFalse(stopped(now, "2026-12-30", "明天", st), "他剛確認過，不要再問一次")

    def test_early_morning_without_his_words_asks_once(self):
        for said, date in (("", "2026-12-29"), ("過年前", "2027-02-01"), ("12月29號", "2026-12-29")):
            self.assertTrue(stopped("2026-12-29 07:59", date, said), said)
            self.assertFalse(stopped("2026-12-29 08:00", date, said), said)
        self.assertFalse(stopped("2026-12-29 07:59", "2026-12-29", "今天下午"))
        self.assertFalse(stopped("2026-12-29 07:59", "2027-01-05", "1月5號"))

    def test_midnight_passed_during_the_call(self):
        self.assertTrue(stopped("2026-12-30 00:01", "2026-12-29", "今天"))
        self.assertTrue(stopped("2027-03-01 00:01", "2027-02-28", "今天三月一號"))

    def test_same_breath_cannot_force_it_through(self):
        st = {"call_turns": []}
        self.assertEqual([stopped("2026-12-29 06:00", "2026-12-29", "明天", st) for _ in range(4)], [True] * 4)
        for expected in (True, False):       # 分開問過他兩次，他都還是要這一天
            st["call_turns"][:] = [{}]       # 很長的電話紀錄滿了，段數不會再變多
            self.assertEqual(stopped("2026-12-29 06:00", "2026-12-29", "明天", st), expected)

    def test_app_handles_a_missing_or_broken_date(self):
        for date in ("", "明天", None, "2026-02-30"):
            self.assertFalse(stopped("2026-12-29 06:00", date, "明天"), date)

    def test_what_she_is_told(self):
        text = sd.problem({}, {"date": "2026-12-31", sd.SAID: "明天"}, now=at("2026-12-31 07:59"))
        for must in ("還沒有存", "台灣現在是12月31日星期四早上 07:59", "他說「明天」，那是1月1日星期五", "你填的是12月31日星期四", "他說對了再設"):
            self.assertIn(must, text)

    def test_every_tool_that_saves_a_day_asks_for_his_words(self):
        with open(lv.__file__, encoding="utf-8") as source:
            code = source.read()
        for name in SAVERS:
            tool = code[code.index(f'name="{name}"'):]
            tool = tool[:tool.index("types.FunctionDeclaration(")] if "types.FunctionDeclaration(" in tool else tool
            self.assertIn("spoken_date.SAID: types.Schema(", tool, name)
            self.assertRegex(tool, r"required=\[[^\]]*spoken_date\.SAID", name)
        self.assertEqual(len(re.findall(r'^ +"date": types\.Schema', code, re.M)), len(SAVERS), "多了一支存日期的工具，也要核對")


class WholeCall(unittest.IsolatedAsyncioTestCase):
    """假的模型和假的 App，走完真的通話流程。"""

    async def _talk(self, now, *turns):
        def msg(content=None, tool_call=None):
            return _msg(go_away=None, session_resumption_update=None, server_content=content, data=None, tool_call=tool_call)

        def content(**kw):
            return _msg(**{"input_transcription": None, "output_transcription": None, "interrupted": False, "turn_complete": False, **kw})

        batches = []
        for said, date, words, reply in turns:
            batch = [msg(content(input_transcription=_msg(text=said)))]
            if date:
                args = {"title": "回診", "date": date, sd.SAID: words, "time": "10:00"}
                batch.append(msg(tool_call=_msg(function_calls=[_msg(id=f"t{len(batches)}", name=VISIT, args=args)])))
            batches.append(batch + [msg(content(output_transcription=_msg(text=reply))), msg(content(turn_complete=True))])
        with mock.patch.object(sd, "taiwan_now", return_value=at(now)):
            session, st, to_app = _FakeSession(batches), lv._new_call_state(), []

            class App(_FakeWs):
                async def send(self, data):
                    await super().send(data)
                    event = json.loads(data) if isinstance(data, str) else {}
                    if event.get("type") == "action":
                        to_app.append(event["args"])
                        st["action_results"][event["id"]].set_result({"ok": True, "result": {"ok": True}})

            await lv._run_voice_session(
                session, cli=None, ws=App(), cid=9, t0=0.0, st=st, char="寧寧", location=None, topics=None, fam=0, day_call=None,
                call_payload=None, gate_key="", call_token="", asr_context_terms=["寧寧"], first_connect=False, resumption_handle=None,
                voice_locale_session=VoiceLocaleSession({}))
        return to_app, [r.response for sent in session.tool_responses for r in sent["function_responses"]]

    async def test_wrong_day_never_reaches_the_phone_until_he_confirms(self):
        to_app, answers = await self._talk(
            "2026-12-29 07:59", ("明天早上十點要回診", "2026-12-29", "明天", "是明天12月30號星期三，對嗎？"), ("對", "2026-12-30", "明天", "好，設好了。"))
        self.assertEqual(to_app, [{"title": "回診", "date": "2026-12-30", "time": "10:00"}], "手機收到的跟以前一樣，沒有多的欄位")
        self.assertEqual([(a["status"], a["retryable"]) for a in answers], [("error", True), ("ok", False)])
        self.assertEqual(answers[0]["error"], "date_unclear")

    async def test_right_day_goes_straight_through(self):
        to_app, answers = await self._talk("2026-12-31 07:59", ("明天早上十點要回診", "2027-01-01", "明天", "好，設好了。"))
        self.assertEqual((to_app[0]["date"], answers[0]["status"]), ("2027-01-01", "ok"))


class Greeting(unittest.TestCase):
    def test_the_cue_to_speak_carries_the_time(self):
        self.assertEqual(sd.greeting_note(at("2026-12-29 02:13")), "（系統提示，不要唸出來：現在是台灣凌晨 02:13，12月29日星期二。）")
        with open(lv.__file__, encoding="utf-8") as source:
            self.assertIn("types.Part(text=spoken_date.greeting_note() + greet_cue)", source.read())


if __name__ == "__main__":
    unittest.main()

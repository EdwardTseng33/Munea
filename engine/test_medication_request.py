"""App 排不出來的吃法（隔天、每週、只吃一次、三天…）不可以存成每天。

2026-12-28 考題：「每個禮拜一吃骨質疏鬆的藥」4 次有 3 次存成每天，嘴上還說「每個禮拜一會提醒你」。
"""
import asyncio
import inspect
import os
import time
import unittest
from types import SimpleNamespace

os.environ.setdefault("GEMINI_API_KEY", "offline-test-key")
import live_voice_server as lv  # noqa: E402
import medication_request as mr  # noqa: E402

NOT_DAILY, ONCE, DAYS = "medication_not_daily", "medication_once_unsupported", "medication_days_unsupported"


def _call(now, *before, name="", days="長期"):
    """before：他前幾句說的話，舊的在前面。days 預設就是她最常填錯的「長期」。"""
    turns = [{"role": "user", "content": t} for t in before]
    return mr.unsupported({"user_buf": now, "call_turns": turns}, {"name": name, "slots": ["早餐後"], "days": days})


class Blocked(unittest.TestCase):
    def _all(self, code, texts):
        self.assertEqual({t: _call(t) for t in texts}, {t: code for t in texts})

    def test_not_every_day(self):
        self._all(NOT_DAILY, [
            "每個禮拜一早上九點提醒我吃骨質疏鬆的藥", "每個禮拜一，早上九點，提醒我吃骨鬆的藥", "每週一三五吃", "每个礼拜一吃药", "每隔一天早上八點吃葉酸", "隔天吃一次",
            "兩天吃一次", "三天吃一顆", "每三天吃一次", "一個禮拜吃一次", "一週三次", "一個月打一次針", "每個月一號吃", "每個月吃一次驅蟲藥", "禮拜一跟禮拜四要吃",
            "禮拜一，禮拜四要吃", "禮拜一到禮拜五要吃", "週一到五早上吃藥", "週末才吃", "每個禮拜打一針", "兩週吃一次", "每十天才吃一次的膠囊", "每10天吃一次", "每双周吃一次", "每個月底最後一天要吃一次", "隔一天一颗那个降胆固醇的药", "血壓藥每天吃，骨鬆的藥是每個禮拜一", "每兩個禮拜吃一次", "那個藥要隔兩天吃", "這罐藥要間隔兩天", "不是每天吃喔", "每個禮拜一吃骨鬆的藥，血壓藥每天吃",
            "take it every Monday", "every other day", "once a week", "every two days", "every two weeks", "on Mondays and Thursdays", "毎週月曜日に飲む", "一日おきに", "三日ごとに薬を飲む", "毎日じゃなくて二日に一回"])

    def test_only_one_day(self):
        self._all(ONCE, [
            "明天早上七點提醒我吃魚油，明天吃一次就好", "明天早上七點提醒我吃魚油", "後天早餐後提醒我吃藥", "今天晚上提醒我吃感冒藥", "今晚睡前提醒我吃安眠藥", "下禮拜一早餐後提醒我吃藥",
            "禮拜三早上提醒我吃藥", "十二月三十號早上提醒我吃藥".replace("十二", "12").replace("三十", "30"), "只要提醒我這一次", "這次就好", "只吃一次", "只吃一天", "幫我設這週六，就那天喔，吃這個藥", "我就吃這禮拜天這一次", "只有那天喔", "這禮拜六那次之後就停", "明天早上一顆藥就好喔", "只要吃這禮拜四的一次", "只需要明早那一顆藥", "Please set a reminder for just this coming Friday", "下禮拜一我有看醫生，那天要記得吃那顆藥", "我下個月五號那天要吃這顆藥",
            "不用每天，就明天記得提醒我吃藥就好",
            "拔牙那天才需要吃一次消炎藥其他天不用吃", "只有本月二十号要吃一次药", "remind me to take fish oil tomorrow at 7", "just once",
            "I need to take it once next Wednesday", "a reminder for the medicine just for this Friday", "明日の朝だけ薬を一度飲む", "来週の月曜日に一回だけ薬を飲む", "今天吃一次就好之後不用", "只要今天睡前吃一次這個就好，不用設定長期的"])

    def test_day_counts_the_app_cannot_stop_at(self):
        self._all(DAYS, [
            "早餐後吃感冒藥，吃三天", "早上跟晚上吃抗生素，吃五天", "每天早餐後吃，連續吃五天", "吃10天", "吃十天", "每天吃，持續六天", "每天吃，只要十天", "吃七八天就好", "药每天吃个九天停掉", "连续吃十天就好每天一颗不用吃一个月", "吃七天以外啦，吃六天就好", "吃三個禮拜", "吃兩個月", "吃半個月", "吃一個半月", "吃半年",
            "醫生開三天的藥，早餐後提醒我", "三天份的感冒藥，早餐後吃", "吃到禮拜五", "吃到月底".replace("月底", "下個月"), "連續喝七天就好...啊不對啦是五天", "for 3 days", "for two months", "for just 5 days", "毎日、5日間だけ飲む"])

    def test_what_she_fills_in_counts_when_there_is_no_transcript(self):
        for days, code in {"每週一": NOT_DAILY, "每隔一天": NOT_DAILY, "一次": ONCE, "只有一次": ONCE, "1 天": ONCE, "單次": ONCE, "3天": DAYS, "五天": DAYS, "5 天份": DAYS}.items():
            self.assertEqual(_call("", days=days), code, days)


class Allowed(unittest.TestCase):
    """平常的提醒不可以被誤擋。"""

    def test_ordinary_requests(self):
        texts = ["每天早餐後提醒我吃血壓藥", "早餐後提醒我吃血壓藥", "幫我設早餐後吃血壓藥", "每天早上七點提醒我吃魚油", "睡前吃安眠藥", "三餐後吃胃藥", "早晚各吃一次", "一天三次，飯後吃",
                 "血壓藥早餐後吃一次就好", "每天吃一次就好", "一天吃一次就好", "每天早餐後吃一顆", "早餐後吃兩顆", "每天晚上提醒我吃藥", "明天開始每天早餐後吃", "從明天開始早餐後吃血壓藥",
                 "下禮拜一開始吃鈣片", "吃一個禮拜", "吃七天", "吃兩個禮拜", "吃十四天", "吃一個月", "吃三個月", "吃九十天", "長期吃", "一個禮拜天天吃，一天兩次", "吃三天沒好，改吃七天", "一直吃的那個血壓藥",
                 "好", "對", "早餐後", "可以啊", "這三天都沒吃藥，幫我設早餐後吃血壓藥", "已經吃三天了，早餐後提醒我", "我吃了五天了都沒好，早餐後提醒我吃",
                 "我每個禮拜都去爬山，早餐後提醒我吃血壓藥", "每個月要回診，每天早餐後吃血壓藥", "明天要去看醫生，幫我設早餐後吃血壓藥", "今天醫生說血壓藥早餐後要吃", "住院那天開始吃的血壓藥，早餐後提醒我",
                 "醫生開的血壓藥一天吃三次飯後吃然後我每個禮拜天都要去爬山這藥不能漏掉", "就要一天吃四次對了上星期三我去公園摔倒", "現在是一天吃兩次早晚各一粒明天下午要回診拿處方箋", "Take it three times a day. Don't forget, I go to the mountain every Sunday", "每天早餐後吃藥每個月要回診一次", "每天晚上睡前吃一顆醫生交代要吃對了每個禮拜六我兒子會帶孫子回來吃飯",
                 "週三要去爬山早上記得提醒我吃藥一次一顆飯後", "每個禮拜都去公園爬山記得提醒我一天一顆藥", "明天要去看醫生早餐後提醒我吃血壓藥",
                 "every day after breakfast", "take it once a day", "My son visits on Friday. Remind me to take my pill after breakfast", "7日間飲む", "remind me to take my pill after breakfast", "for a week", "take it three times a day", "毎日朝食後に飲む"]
        self.assertEqual({t: _call(t) for t in texts}, {t: "" for t in texts})

    def test_what_she_fills_in(self):
        for days in ["長期", "每天", "每天一次", "7 天", "14天", "兩週", "一個月", "90 天", "", None, "早晚各一次", "飯後"]:
            self.assertEqual(_call("早餐後提醒我吃血壓藥", days=days), "", days)


class AcrossTurns(unittest.TestCase):
    WEEKLY = "每個禮拜一要吃骨質疏鬆的藥"

    def test_just_saying_ok_is_not_choosing_daily(self):
        for now in ["早上九點", "好", "好，那就早餐後", ""]:
            self.assertEqual(_call(now, self.WEEKLY, name="骨質疏鬆藥物"), NOT_DAILY, now)
        self.assertEqual(_call("好，那就早餐後", "明天早上七點提醒我吃魚油，吃一次就好", name="魚油"), ONCE)

    def test_he_changed_his_mind(self):
        self.assertEqual(_call("那改成每天早餐後", self.WEEKLY, name="骨質疏鬆藥物"), "")
        self.assertEqual(_call("好", self.WEEKLY, "醫生說改每天吃", name="骨質疏鬆藥物"), "")
        self.assertEqual(_call("不是每天，是每個禮拜一", "每天早餐後吃骨鬆藥", name="骨鬆藥"), NOT_DAILY)

    def test_another_medicine_afterwards_is_fine(self):
        self.assertEqual(_call("那幫我設早餐後吃鈣片", self.WEEKLY, name="鈣片"), "")
        self.assertEqual(_call("睡前", self.WEEKLY, "那安眠藥也幫我設", name="安眠藥"), "")

    def test_small_talk_earlier_does_not_block(self):
        self.assertEqual(_call("幫我設睡前", "我每個禮拜都去爬山", "明天女兒要回來", name="安眠藥"), "")

    def test_nothing_to_look_at_lets_it_through(self):
        self.assertEqual(mr.unsupported({}, None), "")
        self.assertEqual(mr.unsupported({"user_buf": None, "call_turns": None}, {"slots": ["早餐後"]}), "")


class IndependentReview(unittest.TestCase):
    """2026-12-28 Codex 另外審出來的句子，全部留著當回歸測試。"""
    NAME = "骨鬆藥"

    def _is(self, code, *texts):
        self.assertEqual({t: _call(t, name=self.NAME) for t in texts}, {t: code for t in texts})

    def test_taiwanese_ways_to_say_not_daily(self):
        self._is(NOT_DAILY, "骨鬆藥一個禮拜吃一顆", "骨鬆藥一個月吃一顆", "提醒我骨鬆藥七天吃一次", "提醒我骨鬆藥隔七天吃一次",
                 "提醒我骨鬆藥兩天服用一次", "提醒我骨鬆藥吃一休一", "骨鬆藥拜一吃一顆", "骨鬆藥一三五吃", "骨鬆藥初一十五吃", "骨鬆藥月初吃一次")

    def test_only_today_and_five_days(self):
        self._is(ONCE, "骨鬆藥今天早晚各吃一次，其他天不用")
        self.assertEqual(_call("每天早餐後吃骨鬆藥，療程五天", days="5天"), DAYS)
        self.assertEqual(_call("每天早餐後吃骨鬆藥", days="5天"), DAYS)

    def test_changed_his_mind(self):
        self._is(NOT_DAILY, "每天早餐後吃，啊不是，改成隔天")
        self._is("", "隔天吃，啊不是，改成每天早餐後吃")

    def test_daily_with_extra_words(self):
        self._is("", "每天早餐後吃藥，週末都吃", "每天早餐後吃藥，每週七天都吃", "我每週領藥，提醒我每天早餐後吃藥")

    def test_which_medicine_is_he_talking_about(self):
        for before in (["骨鬆藥每週吃一次", "血壓藥每天吃"], ["骨鬆藥", "每週吃一次"], ["骨鬆藥", "每個禮拜一次"],
                       ["骨鬆藥每週一次", "早上", "早餐後", "八點", "一顆", "對", "好"], ["骨質疏鬆的藥每個禮拜一吃", "好"]):
            self.assertEqual(_call("骨鬆藥早餐後", *before, name=self.NAME), NOT_DAILY, before)
        self.assertEqual(_call("血壓藥早餐後", "骨鬆藥每週吃一次", name="血壓藥"), "")

    def test_odd_input_never_hangs_or_crashes(self):
        for text in ("只" + " " * 198 + "X", "一" * 200, "每 " * 100, "吃 1 " * 50, "星期一" * 66, "明天" * 100, "take " * 40, "只 要 " * 50,
                     "1" * 200, " " * 200, "骨鬆藥 for \u017fix days", None):
            started = time.perf_counter()
            mr.unsupported({"user_buf": text, "call_turns": [{"role": "user", "content": text}] * 40}, {"name": "骨鬆藥", "days": "長期"})
            self.assertLess(time.perf_counter() - started, 0.5, repr(text)[:30])
        self.assertEqual(_call("骨鬆藥 for \u017fix days"), DAYS)
        self.assertEqual(mr.unsupported({"user_buf": "每天吃", "call_turns": 5}, {}), "medication_not_heard")   # 自己出錯就不存


class NotSureThenAsk(unittest.TestCase):
    """聽起來可能不是每天、但認不準：不存，先問一句。他說每天才設。"""
    ASK = "medication_confirm_daily"

    def _after(self, answer, asked="這個是每天都要吃嗎？"):
        turns = [{"role": "user", "content": "骨鬆藥輪流吃"}, {"role": "assistant", "content": asked}]
        return mr.unsupported({"user_buf": answer, "call_turns": turns}, {"name": "骨鬆藥", "days": "長期"})

    def test_ask_first(self):
        for text in ("骨鬆藥輪流吃", "痛的時候吃止痛藥", "骨鬆藥十五號吃"):
            self.assertEqual(_call(text), self.ASK, text)

    def test_only_a_yes_to_that_question_counts(self):
        self.assertEqual(self._after("對"), "")
        self.assertEqual(self._after("對，每天"), "")
        self.assertEqual(self._after("不是，每個禮拜一次"), NOT_DAILY)
        self.assertEqual(self._after("好，那就早餐後", asked="要早餐後還是晚餐後？"), self.ASK)


class Wiring(unittest.TestCase):
    def test_checked_before_it_reaches_the_app(self):
        source = inspect.getsource(lv)
        guard = source.index("med_problem := medication_request.unsupported(st, fargs)")
        self.assertLess(guard, source.index('"type": "action", "id": action_id,', guard))

    def test_she_is_told_the_truth_and_not_to_retry(self):
        for code in (NOT_DAILY, ONCE, DAYS):
            message = mr.MESSAGES[code]
            out = lv.tool_response_for_model({"status": "error", "error": code, "message": message})
            self.assertFalse(out["retryable"], code)
            for must in ("沒有存", "設不了", "藥師", "不可以說已經設好", "不可以建議他改成每天"):
                self.assertIn(must, out["message"], code)

    def test_log_never_has_the_medicine_name(self):
        self.assertEqual(mr.log_fields({"name": "安眠藥", "slots": ["睡前"], "days": "一次"}, False), {"slots": "睡前", "days": "一次", "ok": False})


class WaitForTranscript(unittest.IsolatedAsyncioTestCase):
    """她要設藥時，他那句話的逐字稿可能還沒到。用假的訊息流測，不連模型。"""

    async def _run(self, steps, voice=True, history=(), days="長期"):
        st = {"user_buf": "", "last_voice_at": 0.0, "call_turns": [{"role": "user", "content": t} for t in history]}
        seen = []

        async def stream():
            if voice:
                st["last_voice_at"] = time.monotonic() + 0.001
            for wait, kind, text in steps:
                await asyncio.sleep(wait)
                sc = SimpleNamespace(
                    input_transcription=SimpleNamespace(text=text) if kind == "他說" else None,
                    turn_complete=kind == "講完", interrupted=kind == "插話")
                call = SimpleNamespace(function_calls=[SimpleNamespace(name=text or "set_medication_reminder")])
                yield SimpleNamespace(kind=kind, server_content=sc, tool_call=call if kind == "動作" else None)

        started = time.monotonic()
        async for msg in mr.after_transcript(stream(), st):
            if msg.kind == "他說":
                st["user_buf"] += msg.server_content.input_transcription.text
            if msg.kind == "動作" and msg.tool_call.function_calls[0].name == "set_medication_reminder":
                seen.append(("設藥", mr.unsupported(st, {"name": "骨鬆藥", "slots": ["早餐後"], "days": days}),
                             round(time.monotonic() - started, 1)))
            else:
                seen.append((msg.kind,))
            if msg.kind == "講完":
                st["user_buf"] = ""
        return seen

    def _verdict(self, seen):
        return [x[1] for x in seen if x[0] == "設藥"]

    async def test_late_transcript_is_waited_for(self):
        seen = await self._run([(0, "動作", ""), (0.2, "聲音", ""), (0.2, "他說", "每個禮拜一提醒我"), (0.2, "他說", "吃骨鬆藥"), (1.5, "講完", "")])
        self.assertEqual(self._verdict(seen), ["medication_not_daily"])
        self.assertEqual([x[0] for x in seen], ["聲音", "他說", "他說", "設藥", "講完"])   # 其他訊息沒有被卡住

    async def test_second_half_of_the_sentence_arrives_late(self):
        seen = await self._run([(0, "他說", "提醒我吃骨鬆藥"), (0, "動作", ""), (0.2, "他說", "，每個禮拜一"), (1, "講完", "")])
        self.assertEqual(self._verdict(seen), ["medication_not_daily"])

    async def test_late_ordinary_request_is_still_set(self):
        seen = await self._run([(0, "動作", ""), (0.3, "他說", "每天早餐後提醒我吃骨鬆藥"), (1, "講完", "")])
        self.assertEqual(self._verdict(seen), [""])

    async def test_never_arrives_then_not_saved(self):
        seen = await self._run([(0, "動作", ""), (4, "講完", "")], history=["每天提醒我吃骨鬆藥"])
        self.assertEqual(self._verdict(seen), ["medication_not_heard"])
        self.assertLess(seen[0][2], 3)
        message = mr.MESSAGES["medication_not_heard"]
        out = lv.tool_response_for_model({"status": "error", "error": "medication_not_heard", "message": message, "retryable": True})
        self.assertEqual((out["status"], out["retryable"]), ("error", True))   # 他再說一次之後可以重設
        for must in ("還沒有設", "再說一次", "不可以說已經設好"):
            self.assertIn(must, out["message"])

    async def test_turn_ends_or_he_cuts_in_before_transcript(self):
        for kind in ("講完", "插話"):
            seen = await self._run([(0, "動作", ""), (0.1, kind, "")])
            self.assertEqual([x[0] for x in seen], ["設藥", kind])
            self.assertEqual(self._verdict(seen), ["medication_not_heard"])

    async def test_no_wait_when_transcript_already_here_or_he_did_not_speak(self):
        early = await self._run([(0, "他說", "每天早餐後提醒我吃骨鬆藥"), (0.6, "動作", ""), (1, "講完", "")])
        self.assertEqual((early[1][1], early[1][2]), ("", 0.6))
        followup = await self._run([(0, "動作", ""), (1, "講完", "")], voice=False, history=["每天提醒我吃骨鬆藥"])
        self.assertEqual((followup[0][1], followup[0][2]), ("", 0.0))

    async def test_other_tools_and_stream_end_are_untouched(self):
        seen = await self._run([(0, "動作", "add_calendar_event"), (0, "動作", "")])
        self.assertEqual([x[0] for x in seen], ["動作", "設藥"])

    async def test_connection_error_still_reaches_the_call(self):
        async def broken():
            yield SimpleNamespace(tool_call=SimpleNamespace(function_calls=[SimpleNamespace(name="set_medication_reminder")]))
            raise ConnectionError("斷線")
        with self.assertRaises(ConnectionError):
            async for _ in mr.after_transcript(broken(), {"last_voice_at": time.monotonic() + 9}):
                pass


if __name__ == "__main__":
    unittest.main()

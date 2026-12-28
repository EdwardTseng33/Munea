"""App 排不出來的吃法（隔天、每週、只吃一次、三天…）不可以存成每天。

2026-12-28 考題：「每個禮拜一吃骨質疏鬆的藥」4 次有 3 次存成每天，嘴上還說「每個禮拜一會提醒你」。
"""
import inspect
import json
import os
import time
import unittest

os.environ.setdefault("GEMINI_API_KEY", "offline-test-key")
import live_voice_server as lv  # noqa: E402
import medication_request as mr  # noqa: E402
from test_voice_session_extend import VoiceLocaleSession, _FakeSession, _FakeWs, _msg  # noqa: E402

NOT_DAILY, ONCE, DAYS, ASK = "medication_not_daily", "medication_once_unsupported", "medication_days_unsupported", "medication_confirm_daily"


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

    def _all(self, code, texts):
        self.assertEqual({t: _call(t) for t in texts}, {t: code for t in texts})

    def test_he_said_every_day(self):
        self._all("", [
            "每天早餐後提醒我吃血壓藥", "每天早上七點提醒我吃魚油", "三餐後吃胃藥", "早晚各吃一次", "一天三次，飯後吃", "每天吃一次就好", "一天吃一次就好", "每天早餐後吃一顆", "每天晚上提醒我吃藥", "明天開始每天早餐後吃", "吃一個禮拜",
            "吃七天", "吃兩個禮拜", "吃十四天", "吃一個月", "吃三個月", "吃九十天", "長期吃", "一個禮拜天天吃，一天兩次", "吃三天沒好，改吃七天", "每個月要回診，每天早餐後吃血壓藥",
            "醫生開的血壓藥一天吃三次飯後吃然後我每個禮拜天都要去爬山這藥不能漏掉", "就要一天吃四次對了上星期三我去公園摔倒", "現在是一天吃兩次早晚各一粒明天下午要回診拿處方箋",
            "Take it three times a day. Don't forget, I go to the mountain every Sunday", "每天早餐後吃藥每個月要回診一次", "每天晚上睡前吃一顆醫生交代要吃對了每個禮拜六我兒子會帶孫子回來吃飯",
            "每個禮拜都去公園爬山記得提醒我一天一顆藥", "every day after breakfast", "take it once a day", "7日間飲む", "for a week", "take it three times a day",
            "毎日朝食後に飲む",
        ])

    def test_he_did_not_say_how_often_so_ask_once(self):
        self._all(ASK, [
            "早餐後提醒我吃血壓藥", "幫我設早餐後吃血壓藥", "睡前吃安眠藥", "血壓藥早餐後吃一次就好", "早餐後吃兩顆", "從明天開始早餐後吃血壓藥", "下禮拜一開始吃鈣片", "一直吃的那個血壓藥", "好", "對", "早餐後", "可以啊",
            "這三天都沒吃藥，幫我設早餐後吃血壓藥", "已經吃三天了，早餐後提醒我", "我吃了五天了都沒好，早餐後提醒我吃", "我每個禮拜都去爬山，早餐後提醒我吃血壓藥", "明天要去看醫生，幫我設早餐後吃血壓藥", "今天醫生說血壓藥早餐後要吃",
            "住院那天開始吃的血壓藥，早餐後提醒我", "週三要去爬山早上記得提醒我吃藥一次一顆飯後", "明天要去看醫生早餐後提醒我吃血壓藥", "My son visits on Friday. Remind me to take my pill after breakfast",
            "remind me to take my pill after breakfast",
        ])

    def test_what_she_fills_in(self):
        for days in ["長期", "每天", "每天一次", "7 天", "14天", "兩週", "一個月", "90 天", "", None, "早晚各一次", "飯後"]:
            self.assertEqual(_call("每天早餐後提醒我吃血壓藥", days=days), "", days)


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
        self.assertEqual(_call("那幫我設每天早餐後吃鈣片", self.WEEKLY, name="鈣片"), "")
        self.assertEqual(_call("睡前", self.WEEKLY, "那安眠藥也幫我設，每天吃", name="安眠藥"), "")

    def test_small_talk_earlier_does_not_block(self):
        self.assertEqual(_call("幫我設睡前，每天", "我每個禮拜都去爬山", "明天女兒要回來", name="安眠藥"), "")

    def test_transcript_late_or_missing_then_ask(self):
        self.assertEqual(mr.unsupported({}, None), ASK)
        self.assertEqual(mr.unsupported({"user_buf": None, "call_turns": None}, {"slots": ["早餐後"], "days": "長期"}), ASK)
        self.assertEqual(_call("", "你好", name="骨鬆藥"), ASK)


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
        self.assertEqual(_call("血壓藥每天早餐後", "骨鬆藥每週吃一次", name="血壓藥"), "")
        self.assertEqual(_call("血壓藥早餐後", "骨鬆藥每週吃一次", name="血壓藥"), ASK)

    def test_odd_input_never_hangs_or_crashes(self):
        for text in ("只" + " " * 198 + "X", "一" * 200, "每 " * 100, "吃 1 " * 50, "星期一" * 66, "明天" * 100, "take " * 40, "只 要 " * 50,
                     "1" * 200, " " * 200, "骨鬆藥 for \u017fix days", None):
            started = time.perf_counter()
            mr.unsupported({"user_buf": text, "call_turns": [{"role": "user", "content": text}] * 40}, {"name": "骨鬆藥", "days": "長期"})
            self.assertLess(time.perf_counter() - started, 0.5, repr(text)[:30])
        self.assertEqual(_call("骨鬆藥 for \u017fix days"), DAYS)
        self.assertEqual(mr.unsupported({"user_buf": "每天吃", "call_turns": 5}, {}), ASK)   # 自己出錯就不存


class DailyButNotForever(unittest.TestCase):
    """有說每天，可是只吃幾天；或是他把每天取消了。2026-12-28 沒看過的新題漏掉的。"""

    def _all(self, code, *texts):
        self.assertEqual({t: _call(t) for t in texts}, {t: code for t in texts})

    def test_any_number_of_days_counts(self):
        self._all(DAYS, "頭孢呋辛這次六天啦 六天每天都要提醒我", "克拉黴素從明天起十天 每一天早上晚上提醒", "這袋九天 每天下午四點叫我吃 吃完就不用了",
                  "去氧羥四環黴素幫我設八天 每天午餐後", "富露施每天早餐後泡來喝 先排五天", "這回二十天 每天早飯前提醒", "今天跟明天每天都要吃", "牙醫開這三天的，每天三餐飯後叫我吃", "a daily reminder for twenty days", "二十日分 毎晩の通知")

    def test_days_about_something_else_do_not(self):
        self._all("", "我這三天都在女兒家，每天早餐後提醒我吃血壓藥", "住院五天剛回來，血壓藥每天早餐後", "三天前開始不舒服，每天早餐後提醒我吃藥",
                  "這三天忘記吃，每天早餐後提醒我吃藥", "星期六日也要吃啦，血壓藥是每天早上八點", "你幫我看有沒有每天早上吃血壓藥的提醒，沒有就設一個",
                  "血壓藥每天早餐後，下個月要去宜蘭玩三天兩夜")

    def test_days_are_what_he_said_not_what_she_filled(self):
        def filled(now, days, *before):
            args = {"name": "消炎藥", "slots": ["早餐後"], "days": days}
            turns = [{"role": "user", "content": t} for t in before]
            return mr.unsupported({"user_buf": now, "call_turns": turns}, args), args["days"]
        self.assertEqual(filled("早餐後提醒我吃消炎藥，吃七天", "長期"), ("", "7天"))
        self.assertEqual(filled("好，早餐後", "長期", "消炎藥要吃兩個禮拜"), ("", "14天"))
        self.assertEqual(filled("吃一個月", "一個月"), ("", "30天"))
        self.assertEqual(filled("每天早餐後吃，連續吃三個月", None), ("", "90天"))
        self.assertEqual(filled("每天早餐後提醒我吃消炎藥", "長期"), ("", "長期"))     # 沒說天數就不動
        self.assertEqual(filled("每天早餐後提醒我吃消炎藥", "兩週"), ("", "14天"))

    def test_daily_was_cancelled(self):
        self._all(NOT_DAILY, "葉酸幫我排星期五 醫生寫一週一次 我剛講每天那個取消", "卡麥角林每個星期四晚上一次 不要設成早晚喔", "二十一天吃藥七天休息 幫我照格子輪",
                  "降尿酸那顆現在改禮拜二四六了 原來每天的那個提醒幫我換掉", "化療口服藥 吃十四天停七天 再接下一輪", "来週の火曜 そのあとも二週間ごとに声かけて")
        self._all(ONCE, "明天中午給阿嬤 只設明天 不用每一天")


class AskOnceThenSet(unittest.TestCase):
    """沒聽到他說每天：不存，先問一句。他說對，就能設，之後不再問。"""
    QUESTION = "這個是每天都要吃嗎？"

    def _after(self, *talk):
        """talk：他、她、他、她…輪流講，最後一句是他現在說的。"""
        turns = [{"role": "assistant" if i % 2 else "user", "content": t} for i, t in enumerate(talk[:-1])]
        return mr.unsupported({"user_buf": talk[-1], "call_turns": turns}, {"name": "血壓藥", "days": "長期"})

    def test_yes_is_enough(self):
        for answer in ("對", "對啊", "嗯", "是", "要", "每天"):
            self.assertEqual(self._after("早餐後提醒我吃血壓藥", self.QUESTION, answer), "", answer)

    def test_not_asked_again_later_in_the_call(self):
        self.assertEqual(self._after("提醒我吃血壓藥", self.QUESTION, "對", "要早餐後還是晚餐後？", "早餐後"), "")

    def test_anything_else_is_not_a_yes(self):
        self.assertEqual(self._after("提醒我吃血壓藥", self.QUESTION, "不是，每個禮拜一次"), NOT_DAILY)
        self.assertEqual(self._after("提醒我吃血壓藥", self.QUESTION, "對，但是禮拜天不用"), ASK)
        self.assertEqual(self._after("提醒我吃血壓藥", "要早餐後還是晚餐後？", "好，早餐後"), ASK)
        self.assertEqual(self._after("血壓藥每個禮拜一吃", "那每天都提醒你好嗎？", "早餐後"), NOT_DAILY)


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

    def test_asking_first_can_be_set_afterwards(self):
        message = mr.MESSAGES[ASK]
        for must in ("還沒有設", "每天都要吃嗎", "不可以說已經設好"):
            self.assertIn(must, message)
        self.assertIn('"retryable": med_problem == "medication_confirm_daily"', inspect.getsource(lv))

    def test_log_never_has_the_medicine_name(self):
        self.assertEqual(mr.log_fields({"name": "安眠藥", "slots": ["睡前"], "days": "一次"}, False), {"slots": "睡前", "days": "一次", "ok": False})


class WholeCall(unittest.IsolatedAsyncioTestCase):
    """用假的模型和假的 App 走完真的通話流程：他說話 → 她要設藥 → 送不送去手機 → 回她什麼。"""

    async def _talk(self, *turns):
        """turns：(他說的話, 她填的 days 或 None＝沒設藥, 她說的話)。回 (送到手機的設藥, 回給她的結果)。"""
        def msg(content=None, tool_call=None):
            return _msg(go_away=None, session_resumption_update=None, server_content=content, data=None, tool_call=tool_call)

        def content(**kw):
            return _msg(**{"input_transcription": None, "output_transcription": None, "interrupted": False, "turn_complete": False, **kw})

        batches = []
        for said, days, reply in turns:
            batch = [msg(content(input_transcription=_msg(text=said)))] if said else []
            if days is not None:
                args = {"name": "骨鬆藥", "slots": ["早餐後"], "days": days}
                batch.append(msg(tool_call=_msg(function_calls=[_msg(id=f"t{len(batches)}", name="set_medication_reminder", args=args)])))
            batches.append(batch + [msg(content(output_transcription=_msg(text=reply))), msg(content(turn_complete=True))])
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

    async def test_weekly_never_reaches_the_phone(self):
        to_app, answers = await self._talk(("每個禮拜一早上九點提醒我吃骨鬆藥", "長期", "這個我現在設不了。"), ("好，那就早餐後", "長期", "還是設不了喔。"))
        self.assertEqual(to_app, [])
        self.assertEqual([(a["status"], a["error"]) for a in answers], [("error", NOT_DAILY)] * 2)

    async def test_ask_once_then_it_is_set(self):
        to_app, answers = await self._talk(("早餐後提醒我吃骨鬆藥", "長期", "這個是每天都要吃嗎？"), ("對", "長期", "好，設好了。"))
        self.assertEqual([a["days"] for a in to_app], ["長期"])
        self.assertEqual([a["status"] for a in answers], ["error", "ok"])

    async def test_every_day_goes_straight_through(self):
        to_app, answers = await self._talk(("每天早餐後提醒我吃骨鬆藥", "長期", "好，設好了。"))
        self.assertEqual((len(to_app), answers[0]["status"]), (1, "ok"))

    async def test_phone_gets_the_days_he_said(self):
        to_app, _ = await self._talk(("每天早餐後吃骨鬆藥，吃七天", "長期", "好，設好了。"))
        self.assertEqual([a["days"] for a in to_app], ["7天"])

    async def test_transcript_never_arrived(self):
        to_app, answers = await self._talk(("", "長期", "這個是每天都要吃嗎？"))
        self.assertEqual((to_app, answers[0]["error"]), ([], ASK))


if __name__ == "__main__":
    unittest.main()

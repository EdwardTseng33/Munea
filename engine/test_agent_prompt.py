#!/usr/bin/env python3
"""agent 版說明書契約（2026-12-04，預設關）。

背景：原本那本一萬四千字的說明書是一條一條補丁長出來的，規則互相打架時她選擇少講
（故事三句、問新聞說不清楚）。agent 版只留三層：她是誰（開放）／處境與能力（事實）／底線（少而硬）。
架構正本：docs/research/聊聊agent-架構總規劃-2026-12-04.md

本檔守住：
①預設不開——沒設開關時說明書一個字都不變
②開了之後：新架構的段落都在、被取代的舊段落不在、安全界線與健康除外條款原樣保留
③能力清單照這通電話實際有的工具寫（沒有的要列在做不到）
④還沒寫 agent 版的語系、試用訪客，照舊用原本那套
⑤長度：不超過原本的六成（變長就是又在長補丁）

跑法：python engine/test_agent_prompt.py（不需要網路或鑰匙）
"""
import datetime
import os
import tempfile
import unittest
from unittest import mock

os.environ.setdefault("GEMINI_API_KEY", "test")

import chat_engine as eng
import live_lookup
import live_voice_server as voice
import localization

KW = dict(char="寧寧", name="寧寧", user="阿明", fam=3,
          allow_reminders=True, allow_events=True, allow_care_questions=True)
ENV_KEYS = ("MUNEA_VOICE_PROMPT_STYLE", "MUNEA_VOICE_SEARCH_MODE", "MUNEA_VOICE_LIVE_LOOKUP",
            "MUNEA_VOICE_PROMPT_TRIAL_USERS")


class AgentPromptTest(unittest.TestCase):
    def setUp(self):
        self._saved = {k: os.environ.get(k) for k in ENV_KEYS}
        for key in ENV_KEYS:
            os.environ.pop(key, None)
        os.environ["MUNEA_VOICE_SEARCH_MODE"] = "native"

    def tearDown(self):
        for key, value in self._saved.items():
            if value is None:
                os.environ.pop(key, None)
            else:
                os.environ[key] = value

    def _agent(self, **overrides):
        os.environ["MUNEA_VOICE_PROMPT_STYLE"] = "agent"
        return voice.system_instruction(**{**KW, **overrides})

    def test_default_is_the_original_book(self):
        prompt = voice.system_instruction(**KW)
        self.assertFalse(voice.agent_prompt_enabled())
        self.assertIn("本說明書優先權契約", prompt)
        self.assertIn("[即時通話互動契約]", prompt)
        self.assertNotIn("[不能破的底線]", prompt)

    def test_agent_book_has_three_layers(self):
        prompt = self._agent()
        for marker in ("[你是誰]", "[你的聲音]", "[你現在的處境]", "[你做得到與做不到的事]", "[不能破的底線]"):
            self.assertIn(marker, prompt, marker)
        self.assertTrue(prompt.startswith("[你是誰]"))
        self.assertNotIn("&&", prompt)

    def test_replaced_sections_are_gone(self):
        prompt = self._agent()
        for marker in ("本說明書優先權契約", "⓪-B", "[即時通話互動契約]", "[即時語音話量上限]", "[開場升溫]"):
            self.assertNotIn(marker, prompt, marker)

    def test_safety_parts_are_kept_verbatim(self):
        prompt = self._agent()
        self.assertIn(eng.red_lines("zh-TW"), prompt)
        self.assertIn(eng.voice_sections("zh-TW")["search-health-exception"], prompt)
        self.assertIn(eng.voice_sections("zh-TW")["reminders"], prompt)
        self.assertIn("[Verified locale context]", prompt)
        self.assertIn("照實說你是 AI", prompt)

    def test_abilities_follow_what_this_call_really_has(self):
        full = self._agent()
        able = full.split("做得到：")[1].split("做不到：")[0]
        self.assertIn("上網查", able)
        self.assertIn("吃藥提醒", able)
        self.assertIn("要問醫生", able)
        bare = self._agent(allow_reminders=False, allow_events=False, allow_care_questions=False)
        able, unable = bare.split("做得到：")[1].split("做不到：")
        self.assertNotIn("吃藥提醒", able)
        self.assertIn("設提醒、替他聯絡家人或帶話", unable.split("\n")[0])
        os.environ["MUNEA_VOICE_SEARCH_MODE"] = "off"
        offline = self._agent()
        able, unable = offline.split("做得到：")[1].split("做不到：")
        self.assertNotIn("上網查", able)
        self.assertIn("上網查東西", unable.split("\n")[0])
        self.assertIn("叫外送", unable.split("\n")[0])

    def test_time_line_names_the_part_of_day(self):
        afternoon = voice._agent_time_line(datetime.datetime(2026, 12, 4, 15, 30))
        self.assertIn("2026年12月4日（星期五）下午 15:30", afternoon)
        self.assertIn("早上", voice._agent_time_line(datetime.datetime(2026, 12, 4, 8, 0)))
        self.assertIn("晚上", voice._agent_time_line(datetime.datetime(2026, 12, 4, 21, 0)))
        self.assertIn("凌晨", voice._agent_time_line(datetime.datetime(2026, 12, 4, 2, 0)))

    def test_familiarity_is_one_fact_line(self):
        self.assertIn("你們才剛認識", self._agent(fam=0))
        self.assertIn("你們已經很熟了", self._agent(fam=3))

    def test_locale_without_an_agent_book_keeps_the_original(self):
        self.assertEqual(eng.agent_sections("en"), {})
        profile = localization.voice_session_locale_profile({"conversationLocale": "en"})
        os.environ["MUNEA_VOICE_PROMPT_STYLE"] = "agent"
        prompt = voice.system_instruction(**{**KW, "locale_profile": profile})
        self.assertNotIn("[不能破的底線]", prompt)

    def test_demo_visitor_keeps_the_original(self):
        prompt = self._agent(demo_mode=True)
        self.assertNotIn("[不能破的底線]", prompt)

    def test_character_without_agent_voice_keeps_its_persona(self):
        prompt = self._agent(char="阿宏", name="阿宏")
        self.assertIn("[你是誰]", prompt)
        self.assertIn(eng.characters_for("zh-TW")["阿宏"]["persona"], prompt)

    def test_small_questions_get_small_answers(self):
        # 2026-12-29 Edward 實聽「該短該長」：問「綠豆湯要煮多久」也講十幾秒。
        # 舊那本寫著「直接答案用一到兩個短句」，濃縮成 agent 版時漏掉了，只剩「講清楚、講完整」。
        prompt = self._agent()
        self.assertIn("他問一件小事", prompt)
        self.assertIn("一兩句講完", prompt)
        self.assertIn("要一份清單，才從頭到尾講清楚、講完整", prompt)
        self.assertIn("一口氣講完一個完整的故事", prompt)

    def test_shorter_never_means_dropping_health_or_safety(self):
        # 變短只給小事用；健康、吃藥、危險要在同一段就講明白不能省，不能只靠後面的底線。
        prompt = self._agent()
        self.assertIn("該提醒的、該請他找醫生的，一句都不省", prompt)
        self.assertLess(prompt.index("他問一件小事"), prompt.index("一句都不省"))
        self.assertIn("也要讓他知道這值得給醫生看", prompt)

    def test_example_lines_do_not_teach_the_trailing_particle(self):
        # 2026-12-29 Edward「不要一直在句尾加上個喔」。範例會被照抄：12/4 實測範例寫「我查一下喔」，
        # 她三次都照唸「我查一下喔」。所以改範例，不加禁令。
        # 留著的兩處反例都在健康與危機段落（「不准說『你最近都睡不好喔』」「『不吃會中風喔』不要」），安全文字不動。
        # server.py 的地名範例、live_voice_server.py 的沉默提醒各還有一句，等動同一份檔的草稿併完再改。
        for name, text in eng.agent_sections("zh-TW").items():
            self.assertNotIn("喔", text, name)
        for name, text in eng.voice_sections("zh-TW").items():
            self.assertNotIn("喔", text, name)
        core = eng._persona_text("core", "zh-TW")
        for kept in ("你最近都睡不好喔", "不吃會中風喔"):
            core = core.replace(kept, "")
        self.assertEqual(core.count("喔"), 0)
        self.assertNotIn("喔", live_lookup.hold_cue("zh-TW"))
        # 查資料時的過場句和安撫句是先合成好、原樣播出去的，不經過她自己判斷（2027-01-02 補抓到六句）。
        spoken = [p for pool in live_lookup.CUE_PHRASES_BY_LOCALE["zh-TW"].values() for p in pool]
        for phrase in spoken + list(live_lookup.WAIT_PHRASES_BY_LOCALE["zh-TW"]):
            self.assertNotIn("喔", phrase)

    def test_comforting_examples_sound_like_family_not_a_counsellor(self):
        # 2026-12-24 調研（PR #912）：接住情緒的三句範例都用「聽起來」開頭，她就 24 句有 10 句照這樣開頭。
        # 範例換成家人口氣（同時加一段口吻說明）後剩 1 句。這裡只守範例，不加禁令。
        # core ⑤ 那句「聽起來他是在擔心你」留著：那是轉述家人的話，要留一點不確定，不可以替家人打包票。
        core = eng._persona_text("core", "zh-TW")
        style = eng._persona_text("voice-style", "zh-TW")
        rule = next(line for line in core.splitlines() if line.startswith("⓪ 情緒同頻"))
        for text in (rule, style):
            self.assertNotIn("聽起來", text)
        self.assertIn("『哎，你今天累壞了』", rule)
        self.assertIn("用確認式問（『你是不是有點不知道怎麼辦？』）", rule)
        self.assertIn("「難怪你會委屈」", style)

    def test_chatty_questions_get_a_person_not_a_disclaimer(self):
        # 2027-01-02 逐題重問 27 句：問「你喜歡聽什麼歌」，她答「我是人工智慧，沒有辦法像人類一樣有喜好」；
        # 問看法就兩邊都講、不下結論；隨口一句天氣就衛教。原本只寫「你是 AI，沒有身體」，她把它套到每一題。
        # 補的是事實（她有喜好和看法）與範例，不加禁令。是不是真人那一題照舊要照實說。
        sections = eng.agent_sections("zh-TW")
        talk, facts = sections["identity"], sections["situation"]
        self.assertIn("他問到你本人", talk)
        self.assertIn("他問你怎麼看生活裡的事", talk)
        self.assertIn("他說「今天太陽好大」", talk)
        self.assertIn("你有自己的喜好和看法", facts)
        self.assertIn("被問到是不是真人，照實說你是 AI，不隱瞞", facts)
        # 有看法不等於選邊：家人吵架、身體的事，照底線走。
        self.assertIn("不選邊、不跟著罵", sections["limits"])
        self.assertIn("沒有身體，也沒有自己的病痛或人生經歷", facts)

    def test_same_form_of_you_all_the_way(self):
        # 2027-01-02：27 個回答有 6 個突然叫「您」。寫成一句事實，整本也不出現「您」，免得她照抄。
        prompt = self._agent()
        self.assertIn("你跟他也是，從頭到尾都一樣", prompt)
        self.assertNotIn("您", prompt)

    def test_news_means_several_items_in_every_lookup_mode(self):
        # 2027-01-02 問今天的新聞只講一則。「三到五則」原本只寫在共同底盤和系統代查段，
        # 試聽版不讀底盤、又配內建搜尋，兩邊都拿不到。寫進試聽版本身，換哪種查法都在。
        for mode in ("native", "server"):
            os.environ["MUNEA_VOICE_SEARCH_MODE"] = mode
            self.assertIn("他問今天有什麼新聞，就挑三到五則", self._agent(), mode)

    def test_remembered_things_are_picked_up_without_planting_a_memory(self):
        # 2027-01-02 Edward 要「記憶深度」：他提起以前的事，就從那一次接著問。
        # 範例會被照抄。寫成「你禮拜二說要去看老同學」，她就可能對沒講過這件事的人這樣說，
        # 等於編一段記憶給他——所以這句只留空格，不放真的日子和事情。
        talk = eng.agent_sections("zh-TW")["identity"]
        line = next(l for l in talk.splitlines() if l.startswith("他提起以前講過的人或事"))
        self.assertIn("「你（哪天）說（哪件事），後來呢？」", line)
        self.assertIn("記憶裡沒有的，就照實說不記得", line)
        for day in ("禮拜", "星期", "上週", "昨天", "前天", "上次"):
            self.assertNotIn(day, line)
        # 是他先提起才接；開場只打招呼（2026-08-01 Edward 拍板）照舊。底線那條也還在。
        self.assertIn("不假裝記得他沒說過的事", eng.agent_sections("zh-TW")["limits"])

    def test_replies_carry_one_thing_he_can_hold_on_to(self):
        # 2027-01-02 Edward：內容要正確、有意義、不空泛。「一樣」就好，不然又會越講越長；
        # 數字和地名要有把握才講，免得為了具體去編。難過的時候照舊先聽，不搶著給辦法。
        talk = eng.agent_sections("zh-TW")["identity"]
        self.assertIn("講一樣他抓得住的", talk)
        self.assertIn("你有把握的數字或地名", talk)
        self.assertIn("「先問他想吃什麼，菜今天就能買。」", talk)
        self.assertIn("不急著給建議、不講道理、不催他振作", talk)
        self.assertIn("沒有來源就說不確定", eng.agent_sections("zh-TW")["limits"])

    def test_agent_book_stays_short(self):
        # 只量規則，不量當天的資料。組說明書時會在背景抓今天的天氣，抓到了兩本就各多約 180 字、
        # 比例跟著變，同一份說明書會隨天氣時紅時綠（2027-01-02 #945 就是這樣紅的）。
        # 記憶、側寫同理。做法跟 test_voice_style_rules.py 的字數上限一樣：讀不到、也不去抓。
        nowhere = os.path.join(tempfile.mkdtemp(prefix="munea-agent-book-"), "none.json")
        with mock.patch.multiple(
                voice.server, _maybe_refresh_briefing_bg=lambda *a, **k: None,
                **{name: nowhere for name in ("PERCEPTION_SNAPSHOTS_PATH", "MEMORY_ITEMS_PATH", "RELATIONSHIP_STATES_PATH",
                                              "COMPANION_PROFILE_PATH", "PERSON_PROFILE_PATH", "APP_PROFILE_STORE_PATH")}):
            classic = voice.system_instruction(**KW)
            agent = self._agent()
        self.assertNotIn("明天預告", classic)
        self.assertLess(len(agent), len(classic) * 0.6, (len(agent), len(classic)))

class TrialUsersTest(unittest.TestCase):
    """指定帳號試聽：手機上的 App 只連正式機，所以「先給老闆聽、其他人不變」只能在正式機按帳號開。"""

    BOSS = "0f3a9c1e-1111-4222-8333-444455556666"
    OTHER = "9b8c7d6e-aaaa-4bbb-8ccc-ddddeeeeffff"

    def setUp(self):
        self._saved = {k: os.environ.get(k) for k in ENV_KEYS}
        for key in ENV_KEYS:
            os.environ.pop(key, None)
        os.environ["MUNEA_VOICE_SEARCH_MODE"] = "native"

    def tearDown(self):
        for key, value in self._saved.items():
            if value is None:
                os.environ.pop(key, None)
            else:
                os.environ[key] = value

    def _book(self, scope, **overrides):
        return voice.system_instruction(**{**KW, "memory_scope": scope, **overrides})

    def test_empty_list_changes_nobody(self):
        self.assertFalse(voice.agent_prompt_enabled("voice-" + self.BOSS))
        self.assertNotIn("[不能破的底線]", self._book("voice-" + self.BOSS))

    def test_only_the_listed_account_gets_the_new_book(self):
        os.environ["MUNEA_VOICE_PROMPT_TRIAL_USERS"] = " " + self.BOSS.upper() + " , "
        self.assertTrue(voice.agent_prompt_enabled("voice-" + self.BOSS))
        self.assertIn("[不能破的底線]", self._book("voice-" + self.BOSS))
        # 其他人、沒登入的人：一個字都不變
        self.assertFalse(voice.agent_prompt_enabled("voice-" + self.OTHER))
        self.assertFalse(voice.agent_prompt_enabled(None))
        self.assertFalse(voice.agent_prompt_enabled(""))
        self.assertFalse(voice.agent_prompt_enabled())
        self.assertNotIn("[不能破的底線]", self._book("voice-" + self.OTHER))
        self.assertNotIn("[不能破的底線]", self._book(None))

    def test_scope_must_come_from_a_verified_call(self):
        # 只認 "voice-<user_id>"（通話憑證驗出來的）；光有 id、或別種前綴都不算。
        os.environ["MUNEA_VOICE_PROMPT_TRIAL_USERS"] = self.BOSS
        self.assertFalse(voice.agent_prompt_enabled(self.BOSS))
        self.assertFalse(voice.agent_prompt_enabled("demo-" + self.BOSS))
        self.assertFalse(voice.agent_prompt_enabled("voice-"))

    def test_demo_visitor_never_gets_it(self):
        os.environ["MUNEA_VOICE_PROMPT_TRIAL_USERS"] = self.BOSS
        self.assertNotIn("[不能破的底線]", self._book("voice-" + self.BOSS, demo_mode=True))

    def test_other_people_get_exactly_the_same_book_as_before(self):
        before = self._book("voice-" + self.OTHER)
        os.environ["MUNEA_VOICE_PROMPT_TRIAL_USERS"] = self.BOSS
        after = self._book("voice-" + self.OTHER)
        # 說明書含「現在幾點」，跨分鐘會差一個數字——只比結構標記與長度。
        self.assertEqual(len(before), len(after))
        self.assertIn("本說明書優先權契約", after)


if __name__ == "__main__":
    unittest.main()

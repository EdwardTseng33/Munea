#!/usr/bin/env python3
"""系統代查契約（2026-12-04）。

背景：3.8 掛內建搜尋時常常沒查就照印象講（問電影、問新聞都編），掛我們的查詢工具
她又常不叫。查詢本身沒問題，壞在「要不要查」交給語音模型決定。改成伺服器聽字幕判斷、
自己查好、把有出處的結果塞回通話給她講。

本檔守住：
①什麼話算「要查」、什麼不算（健康一律不查、「檢查一下」不是上網查、追問只在剛查過時算）
②交給查詢模型的問題只帶「日期＋原話」（實測加指示反而不去查）
③系統代查模式下通話上不掛任何搜尋工具、說明書有對應段落且不超過預算
④主力查詢模型排兩次（隨機失手時同一顆再試一次）

跑法：python engine/test_server_lookup.py（不需要網路或鑰匙）
"""
import os
import unittest

os.environ.setdefault("GEMINI_API_KEY", "test")

import live_lookup
import live_voice_server as voice


class DetectIntentTest(unittest.TestCase):
    def test_changing_facts_are_looked_up(self):
        cases = {
            "南港喜樂時代現在有什麼電影？": live_lookup.CUE_CATEGORY_STORE,
            "今天有什麼新聞？": live_lookup.CUE_CATEGORY_NEWS,
            "明天會不會下雨": live_lookup.CUE_CATEGORY_WEATHER,
            "附近有什麼好吃的": live_lookup.CUE_CATEGORY_STORE,
            "幫我查一下高鐵幾點": live_lookup.CUE_CATEGORY_OTHER,
        }
        for text, expected in cases.items():
            self.assertEqual(live_lookup.detect_lookup_intent(text), expected, text)

    def test_ordinary_chat_is_not_looked_up(self):
        for text in (
            "你好嗎", "我今天去店裡買菜", "家庭活動要怎麼用", "我明天要去醫院檢查一下",
            "我昨天晚上沒睡好", "",
        ):
            self.assertIsNone(live_lookup.detect_lookup_intent(text, recent_lookup=True), text)

    def test_health_is_never_looked_up(self):
        # 說明書硬規矩：健康問題不准用網路內容回答。
        for text in ("這個藥要怎麼吃，幫我查一下", "幫我查一下血壓高要吃什麼", "我膝蓋痛，上網查查"):
            self.assertIsNone(live_lookup.detect_lookup_intent(text, recent_lookup=True), text)
            self.assertTrue(live_lookup.is_health_question(text), text)

    def test_followup_only_counts_right_after_a_lookup(self):
        self.assertIsNone(live_lookup.detect_lookup_intent("還有沒有其他的？"))
        self.assertEqual(
            live_lookup.detect_lookup_intent("還有沒有其他的？", recent_lookup=True),
            live_lookup.CUE_CATEGORY_FOLLOWUP,
        )

    def test_tell_me_more_only_counts_right_after_a_lookup(self):
        self.assertIsNone(live_lookup.detect_lookup_intent("第二則多講一點"))
        self.assertEqual(
            live_lookup.detect_lookup_intent("第二則多講一點", recent_lookup=True),
            live_lookup.CUE_CATEGORY_DEEPER,
        )
        query = live_lookup.server_query(
            "第二則多講一點", live_lookup.CUE_CATEGORY_DEEPER, "2026年12月4日（週五）",
            previous=("今天有什麼新聞？", "行政院表示不副署。輝達黃仁勳出席聽證會。"),
        )
        self.assertIn("第二則多講一點", query)
        self.assertIn("輝達", query)

    def test_english_and_japanese(self):
        self.assertEqual(
            live_lookup.detect_lookup_intent("What's the weather tomorrow?", "en"),
            live_lookup.CUE_CATEGORY_WEATHER,
        )
        self.assertEqual(
            live_lookup.detect_lookup_intent("今日のニュースは？", "ja"),
            live_lookup.CUE_CATEGORY_NEWS,
        )
        self.assertIsNone(live_lookup.detect_lookup_intent("How are you today?", "en"))

    def test_model_announcing_a_lookup_is_noticed(self):
        self.assertTrue(live_lookup.model_announced_lookup("好，我查一下喔"))
        self.assertTrue(live_lookup.model_announced_lookup("Let me check that for you."))
        self.assertFalse(live_lookup.model_announced_lookup("你明天去檢查一下比較安心"))


class ServerQueryTest(unittest.TestCase):
    def test_query_is_date_plus_what_he_said(self):
        query = live_lookup.server_query("今天有什麼新聞？", "news", "2026年12月4日（週五）")
        self.assertEqual(query, "今天是 2026年12月4日（週五）。今天有什麼新聞？")

    def test_followup_carries_previous_question_and_result(self):
        query = live_lookup.server_query(
            "還有沒有其他的？", live_lookup.CUE_CATEGORY_FOLLOWUP, "2026年12月4日（週五）",
            previous=("南港喜樂時代現在有什麼電影？", "今天上映高寮大劫、我就是洛基。"),
        )
        self.assertIn("南港喜樂時代現在有什麼電影？", query)
        self.assertIn("高寮大劫", query)
        self.assertNotIn("還有沒有其他的？", query)

    def test_injection_wraps_result_and_forbids_reading_the_note(self):
        text = live_lookup.result_injection("今天上映高寮大劫。 https://example.com [1]")
        self.assertIn("今天上映高寮大劫。", text)
        self.assertNotIn("https://", text)
        self.assertIn("不要唸出這段說明", text)
        self.assertIn("沒查到", live_lookup.failure_injection())


class ServerModeWiringTest(unittest.TestCase):
    def setUp(self):
        self._saved = {k: os.environ.get(k) for k in ("MUNEA_VOICE_SEARCH_MODE", "MUNEA_VOICE_LIVE_LOOKUP")}
        os.environ["MUNEA_VOICE_SEARCH_MODE"] = "server"

    def tearDown(self):
        for key, value in self._saved.items():
            if value is None:
                os.environ.pop(key, None)
            else:
                os.environ[key] = value

    def test_mode_flags(self):
        self.assertTrue(voice.server_lookup_enabled())
        self.assertTrue(voice.search_online_enabled())
        self.assertFalse(voice.native_search_enabled())
        self.assertFalse(voice.live_lookup_enabled())

    def test_no_search_tool_on_the_call(self):
        cfg = voice.live_config(char="寧寧", name="寧寧", user="測試", fam=3)
        for tool in (cfg.tools or []):
            self.assertIsNone(getattr(tool, "google_search", None))
            names = [d.name for d in (getattr(tool, "function_declarations", None) or [])]
            self.assertNotIn(live_lookup.TOOL_NAME, names)

    def test_prompt_has_server_section_and_health_exception_only(self):
        prompt = voice.system_instruction(char="寧寧", name="寧寧", user="測試", fam=3)
        self.assertIn("[即時資訊｜系統代查]", prompt)
        self.assertIn("查詢的健康除外條款", prompt)
        self.assertNotIn("[即時資訊｜內建搜尋]", prompt)
        self.assertNotIn("[即時資訊｜無搜尋]", prompt)
        self.assertNotIn("你不會自己上網查", prompt)

    def test_demo_visitor_gets_no_lookup(self):
        prompt = voice.system_instruction(char="寧寧", name="寧寧", demo_mode=True)
        self.assertNotIn("[即時資訊｜系統代查]", prompt)
        self.assertIn("[即時資訊｜無搜尋]", prompt)

    def test_every_locale_has_the_section(self):
        import chat_engine as eng
        for locale in ("zh-TW", "en", "ja", "es"):
            self.assertIn("search-server", eng.voice_sections(locale), locale)

    def test_primary_lookup_model_gets_a_second_try(self):
        os.environ.pop("MUNEA_SERVER_LOOKUP_MODELS", None)
        models = voice._server_lookup_models()
        self.assertEqual(models[0], models[1])
        self.assertGreaterEqual(len(set(models)), 2)

    def test_result_waits_until_the_app_finished_playing_the_filler(self):
        # 3.8 送聲音比播放快；只等「送完」就塞結果，App 會把沒播完的「我查一下」清掉。
        import inspect
        src = inspect.getsource(voice)
        start = src.index("async def _server_lookup_run")
        body = src[start:start + 3600]
        self.assertIn('now < float(st.get("playout_head") or 0.0)', body)

    def test_today_label_has_a_date(self):
        self.assertRegex(voice._today_label("zh-TW"), r"^\d{4}年\d{1,2}月\d{1,2}日（週.）$")
        self.assertRegex(voice._today_label("en"), r"^\d{4}-\d{2}-\d{2} \(\w{3}\)$")


if __name__ == "__main__":
    unittest.main()

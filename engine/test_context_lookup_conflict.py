#!/usr/bin/env python3
"""記憶資料段不准跟「去查」打架（2026-12-04）。

實測（正式線同一套說明書）：問「今天有什麼新聞？」，她一字不差地回
「這我就不知道了欸，最近都在看什麼？」而不去查。
根因：記憶資料那段在 8/1 加了一句「你沒有今天的新聞可以報，就老實說這我就不知道了欸」
（當時沒有查詢能力，為了擋假新聞）；後來語音線開了上網查，查詢段寫「他問新聞就去查」。
兩句同時在說明書裡，她照前一句講。同段還有「此輪不需要外部即時事實」「一次講一兩家就好」
也在壓查詢。

修法：語音線告訴記憶資料段「這通查得到」（canLookup），那段就換成不打架的說法。
沒帶這個旗標（文字線、舊版語音、查詢關掉）＝原本的說法一個字都不變。

跑法：python engine/test_context_lookup_conflict.py（不需要網路或鑰匙）
"""
import os
import sys
import unittest

os.environ.setdefault("GEMINI_API_KEY", "test")
os.environ["MUNEA_DATABASE_PROVIDER"] = "json"

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import server  # noqa: E402

OLD_NEWS = "沒有「今天的新聞」可以報"
OLD_PHRASE = "這我就不知道了欸"
OLD_NO_FACTS = "此輪不需要外部即時事實"
OLD_ONE_OR_TWO = "**一次講一兩家就好**"


def instruction(**extra):
    data = {"displayName": "寧寧", "location": "臺北市大安區", **extra}
    return server.reply_context_instruction(server.build_reply_context([], "寧寧", data))


class ContextLookupConflictTest(unittest.TestCase):
    def test_without_lookup_nothing_changes(self):
        inst = instruction()
        for text in (OLD_NEWS, OLD_PHRASE, OLD_NO_FACTS, OLD_ONE_OR_TWO):
            self.assertIn(text, inst, text)
        self.assertNotIn("他問了就真的去查，只講查到的", inst)

    def test_with_lookup_the_blocking_lines_are_gone(self):
        inst = instruction(canLookup=True)
        for text in (OLD_NEWS, OLD_PHRASE, OLD_NO_FACTS, OLD_ONE_OR_TWO):
            self.assertNotIn(text, inst, text)

    def test_with_lookup_the_honesty_half_stays(self):
        inst = instruction(canLookup=True)
        self.assertIn("他問了就真的去查，只講查到的", inst)
        self.assertIn("不要憑印象講可能過時或根本不存在的劇名歌名或新聞", inst)
        self.assertIn("他沒問，就不要自己報新聞", inst)
        self.assertIn("他要的是清單（有哪些、還有沒有），就把查到的講完整", inst)

    def test_flag_survives_the_brain_window(self):
        # 語音那台是向 Brain 要這段的：Brain 的窗口要把旗標帶進去，不能在半路掉了。
        ctx = server.build_reply_context([], "寧寧", {"canLookup": True})
        self.assertTrue(ctx["canLookup"])
        self.assertFalse(server.build_reply_context([], "寧寧", {})["canLookup"])
        import inspect
        self.assertIn('"canLookup"', inspect.getsource(server.voice_reply_context_response))

    def test_voice_sends_the_flag_only_when_it_can_look_up(self):
        import inspect
        import live_voice_server as voice
        source = inspect.getsource(voice.system_instruction)
        self.assertIn('data["canLookup"] = True', source)
        self.assertIn('"canLookup"', inspect.getsource(voice._brain_reply_context))


if __name__ == "__main__":
    unittest.main()

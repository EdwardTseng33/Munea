"""2026-12-18 Edward 想把寧寧換成更有磁性、溫和的女聲：預設不動，只開試聽用的環境變數。"""
import os
import unittest

os.environ.setdefault("GEMINI_API_KEY", "test")

import chat_engine as eng


class NingningVoiceOverrideTest(unittest.TestCase):
    def _chars(self):
        return {"寧寧": {"voice": "Despina"}, "阿宏": {"voice": "Charon"}}

    def test_default_comes_from_characters_json_and_is_allowed(self):
        import json
        with open(os.path.join(os.path.dirname(__file__), "characters.json"), encoding="utf-8") as f:
            default = json.load(f)["寧寧"]["voice"]
        self.assertIn(default, eng.NINGNING_VOICE_CANDIDATES)
        if not os.environ.get("MUNEA_NINGNING_VOICE"):
            self.assertEqual(eng.CHARS["寧寧"]["voice"], default)

    def test_allowed_female_voice_switches_only_ningning(self):
        chars = self._chars()
        self.assertEqual(eng._apply_ningning_voice_override(chars, "sulafat"), "Sulafat")
        self.assertEqual(chars["寧寧"]["voice"], "Sulafat")
        self.assertEqual(chars["阿宏"]["voice"], "Charon")

    def test_unknown_or_male_voice_is_ignored(self):
        for raw in ("Charon", "Sulfat", "rm -rf", "Puck"):
            chars = self._chars()
            self.assertIsNone(eng._apply_ningning_voice_override(chars, raw))
            self.assertEqual(chars["寧寧"]["voice"], "Despina")

    def test_empty_means_no_change(self):
        chars = self._chars()
        self.assertIsNone(eng._apply_ningning_voice_override(chars, ""))
        self.assertEqual(chars["寧寧"]["voice"], "Despina")

    def test_candidates_include_recommended_voices(self):
        for v in ("Sulafat", "Gacrux", "Vindemiatrix", "Despina", "Laomedeia"):
            self.assertIn(v, eng.NINGNING_VOICE_CANDIDATES)

    def test_tone_section_in_zh_tw_book(self):
        with open(os.path.join(os.path.dirname(__file__), "persona", "voice-style.zh-TW.txt"), encoding="utf-8") as f:
            book = f.read()
        self.assertIn("尾音下收", book)
        self.assertIn("慢半拍", book)
        self.assertIn("喔呢啦一輪最多一個", book)


if __name__ == "__main__":
    unittest.main()

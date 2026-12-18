# -*- coding: utf-8 -*-
"""語音引擎選擇契約（2026-11-12）。

背景：Google 官方停用頁寫 gemini-3.1-flash-live-preview 最早 2026-11-17 關閉，
接替者是 gemini-3.8-live。這支測試鎖住三件事：

  ① 沒設環境變數 → 仍是 31／3.1（正式機零改變，切換要明確動手）
  ② MUNEA_VOICE_ENGINE=38 → 模型換成 gemini-3.8-live，且走開發者鑰匙那條路（不是 Vertex）
  ③ 寫錯字一律退回 31，不可以炸掉通話

模型名在模組載入時就決定，所以每個情境各開一個乾淨的子行程來驗。
跑法：python engine/test_voice_engine_select.py（不需網路或真鑰匙）
"""
import os
import subprocess
import sys
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
SNIPPET = "import live_voice_server as v; print(v.VOICE_ENGINE + '|' + v.MODEL)"


def _resolve(engine=None, override=None):
    env = dict(os.environ, GEMINI_API_KEY="test", PYTHONIOENCODING="utf-8")
    env.pop("MUNEA_VOICE_ENGINE", None)
    env.pop("MUNEA_VOICE_MODEL_OVERRIDE", None)
    if engine is not None:
        env["MUNEA_VOICE_ENGINE"] = engine
    if override is not None:
        env["MUNEA_VOICE_MODEL_OVERRIDE"] = override
    out = subprocess.run([sys.executable, "-c", SNIPPET], cwd=HERE, env=env,
                         capture_output=True, text=True, encoding="utf-8", timeout=120)
    if out.returncode != 0:
        raise AssertionError(out.stderr[-600:])
    return tuple(out.stdout.strip().splitlines()[-1].split("|"))


class VoiceEngineSelectTests(unittest.TestCase):
    def test_default_stays_31(self):
        self.assertEqual(_resolve(), ("31", "gemini-3.1-flash-live-preview"))

    def test_38_selects_gemini_38_live(self):
        for value in ("38", "live38", "3.8", " 38 "):
            self.assertEqual(_resolve(value), ("38", "gemini-3.8-live"), value)

    def test_38_model_override(self):
        self.assertEqual(_resolve("38", "gemini-3.8-live-extended-thinking"),
                         ("38", "gemini-3.8-live-extended-thinking"))

    def test_4_selects_gemini_4_live(self):
        # 2026-12-15：gemini-4-live 是 3.8 的接替者（同價、同一條 Live 線）。
        for value in ("4", "40", "live4", "g4", " 4 "):
            self.assertEqual(_resolve(value), ("4", "gemini-4-live"), value)

    def test_typo_falls_back_to_31(self):
        self.assertEqual(_resolve("3,8"), ("31", "gemini-3.1-flash-live-preview"))
        self.assertEqual(_resolve("gemini38"), ("31", "gemini-3.1-flash-live-preview"))

    def test_38_is_not_vertex(self):
        # 38 走開發者鑰匙；_make_client 只有 vertex25 才走 Google 雲身分。
        env = dict(os.environ, GEMINI_API_KEY="test", MUNEA_VOICE_ENGINE="38", PYTHONIOENCODING="utf-8")
        code = ("import live_voice_server as v; c = v._make_client('test'); "
                "print(bool(getattr(c, 'vertexai', False) or getattr(getattr(c, '_api_client', None), 'vertexai', False)))")
        out = subprocess.run([sys.executable, "-c", code], cwd=HERE, env=env,
                             capture_output=True, text=True, encoding="utf-8", timeout=120)
        self.assertEqual(out.returncode, 0, out.stderr[-400:])
        self.assertEqual(out.stdout.strip().splitlines()[-1], "False")


class VoiceEngineThinkingGuardTests(unittest.TestCase):
    """3.8 基本款收到 thinking_level 會回 1007、整通撥不通（2026-11-12 實測）。
    測試機若留著 MUNEA_VOICE_THINKING_LEVEL，切到 38 不可以因此斷線。"""

    def _thinking(self, engine, override=None):
        env = dict(os.environ, GEMINI_API_KEY="test", PYTHONIOENCODING="utf-8",
                   MUNEA_VOICE_ENGINE=engine, MUNEA_VOICE_THINKING_LEVEL="low")
        env.pop("MUNEA_VOICE_MODEL_OVERRIDE", None)
        if override:
            env["MUNEA_VOICE_MODEL_OVERRIDE"] = override
        code = "import live_voice_server as v; print(v.live_config().thinking_config is not None)"
        out = subprocess.run([sys.executable, "-c", code], cwd=HERE, env=env,
                             capture_output=True, text=True, encoding="utf-8", timeout=120)
        self.assertEqual(out.returncode, 0, out.stderr[-400:])
        return out.stdout.strip().splitlines()[-1] == "True"

    def test_38_never_sends_thinking_level(self):
        self.assertFalse(self._thinking("38"))

    def test_4_never_sends_thinking_level(self):
        # 官方遷移做法：從 3.8 換到 4 不送 thinking_level，回合收尾與工具行為才跟 3.8 一樣。
        self.assertFalse(self._thinking("4"))

    def test_31_still_sends_when_asked(self):
        self.assertTrue(self._thinking("31"))

    def test_38_extended_thinking_variant_may_send(self):
        self.assertTrue(self._thinking("38", "gemini-3.8-live-extended-thinking"))


class VoiceEngineToolBehaviorTests(unittest.TestCase):
    """3.8 工具預設非同步＝App 多收一個無聲 turn_complete（2026-11-12 實測）。
    38 要把每個函式標成 BLOCKING；31 不可以多送這個欄位；共用宣告不可被改到。"""

    CODE = (
        "import live_voice_server as v\n"
        "cfg = v.live_config(allow_reminders=True, allow_events=True, allow_care_questions=True)\n"
        "decls = [d for t in cfg.tools for d in (t.function_declarations or [])]\n"
        "shared = [d for t in (v._REMINDER_TOOLS, v._EVENT_TOOLS, v._CARE_QUESTION_TOOLS) for d in t.function_declarations]\n"
        "print(len(decls), sum(1 for d in decls if d.behavior == v.types.Behavior.BLOCKING),"
        " sum(1 for d in shared if d.behavior is not None))\n"
    )

    def _counts(self, engine):
        env = dict(os.environ, GEMINI_API_KEY="test", PYTHONIOENCODING="utf-8", MUNEA_VOICE_ENGINE=engine)
        out = subprocess.run([sys.executable, "-c", self.CODE], cwd=HERE, env=env,
                             capture_output=True, text=True, encoding="utf-8", timeout=120)
        self.assertEqual(out.returncode, 0, out.stderr[-400:])
        return tuple(int(x) for x in out.stdout.strip().splitlines()[-1].split())

    def test_38_marks_every_function_blocking(self):
        total, blocking, shared_touched = self._counts("38")
        self.assertGreater(total, 0)
        self.assertEqual(blocking, total)
        self.assertEqual(shared_touched, 0)

    def test_4_marks_every_function_blocking(self):
        total, blocking, shared_touched = self._counts("4")
        self.assertGreater(total, 0)
        self.assertEqual(blocking, total)
        self.assertEqual(shared_touched, 0)

    def test_31_sends_no_behavior_field(self):
        total, blocking, shared_touched = self._counts("31")
        self.assertGreater(total, 0)
        self.assertEqual(blocking, 0)
        self.assertEqual(shared_touched, 0)


class VoiceEngineGreetTailTests(unittest.TestCase):
    """3.8 的開場提示尾巴不可以再接語言規則（2026-11-13 實測：接了她整通會在回答結尾唸免責聲明）。
    2026-11-16：英日西補驗後，3.8 所有語系都不接；3.1 維持原樣。"""

    CODE = "; ".join((
        "import live_voice_server as v",
        "tw = {'sessionLocale': 'zh-TW', 'replyLanguageInstruction': 'LANG-RULES'}",
        "en = {'sessionLocale': 'en-US', 'replyLanguageInstruction': 'LANG-RULES'}",
        "print(repr(v.greet_language_tail(tw)) + '|' + repr(v.greet_language_tail(en)))",
    ))

    def _tails(self, engine):
        env = dict(os.environ, GEMINI_API_KEY="test", PYTHONIOENCODING="utf-8", MUNEA_VOICE_ENGINE=engine)
        out = subprocess.run([sys.executable, "-c", self.CODE], cwd=HERE, env=env,
                             capture_output=True, text=True, encoding="utf-8", timeout=120)
        self.assertEqual(out.returncode, 0, out.stderr[-400:])
        return out.stdout.strip().splitlines()[-1]

    def test_38_drops_language_rules_from_every_greeting(self):
        self.assertEqual(self._tails("38"), "''|''")

    def test_4_drops_language_rules_from_every_greeting(self):
        self.assertEqual(self._tails("4"), "''|''")

    def test_31_keeps_language_rules_in_greeting(self):
        self.assertEqual(self._tails("31"), "'LANG-RULES'|'LANG-RULES'")


class VoiceEnginePacingAddendumTests(unittest.TestCase):
    """2026-12-15 同日 79 題對照：4 的回話中位 73 字（3.8 是 45 字）、14/172 句超過 120 字。
    只有 4＋繁中說明書多一段「一輪只做一件事」；3.8、3.1 與其他語系的說明書一個字都不能變。"""

    CODE = "; ".join((
        "import live_voice_server as v",
        "si = v.system_instruction()",
        "print(int('[這一通的話量——再講一次]' in si), int(bool(v.engine_pacing_addendum('zh-TW'))),"
        " int(bool(v.engine_pacing_addendum('ja'))), int(bool(v.engine_pacing_addendum('en'))),"
        " int('不能省' in v.engine_pacing_addendum('zh-TW') and '危急' in v.engine_pacing_addendum('zh-TW')))",
    ))

    def _flags(self, engine):
        env = dict(os.environ, GEMINI_API_KEY="test", PYTHONIOENCODING="utf-8", MUNEA_VOICE_ENGINE=engine)
        env.pop("MUNEA_VOICE_PROMPT_STYLE", None)
        out = subprocess.run([sys.executable, "-c", self.CODE], cwd=HERE, env=env,
                             capture_output=True, text=True, encoding="utf-8", timeout=120)
        self.assertEqual(out.returncode, 0, out.stderr[-400:])
        return out.stdout.strip().splitlines()[-1]

    def test_4_gets_pacing_section_in_traditional_chinese_only(self):
        # 說明書裡有、繁中有、日文沒有、英文沒有；安全與轉介那兩句保留條款都在。
        self.assertEqual(self._flags("4"), "1 1 0 0 1")

    def test_38_and_31_prompts_unchanged(self):
        self.assertEqual(self._flags("38"), "0 0 0 0 0")
        self.assertEqual(self._flags("31"), "0 0 0 0 0")


if __name__ == "__main__":
    unittest.main(verbosity=2)

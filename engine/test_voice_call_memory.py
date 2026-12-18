#!/usr/bin/env python3
"""通話記憶回寫測試（Edward 2026-07-15：20 分鐘後再打還被重問吃飯沒）。

驗三件事：
1. 語音線每輪字幕會收進整通紀錄（_capture_call_turns），防爆上限有效。
2. 收線回寫 persist_voice_call_turns：正規化 history、交給聊後管線；
   對方整通沒說話就跳過；管線炸掉不外拋（收線路徑不能炸）。
3. 上一通重點 recent_call_recap_line：視窗內回接續指令、過期/沒紀錄回空字串。
"""
import os
import sys
import tempfile
import time
import unittest
from unittest.mock import patch

os.environ.setdefault("GEMINI_API_KEY", "voice-memory-test-key")
os.environ["MUNEA_DATABASE_PROVIDER"] = "json"
os.environ["MUNEA_VOICE_CALL_MEMORY"] = "1"   # 功能總開關預設關；測試明確打開
_TMP = tempfile.mkdtemp(prefix="munea-voice-memory-")
for _env, _name in (
    ("MUNEA_MEMORY_ITEMS_PATH", "memory_items.json"),
    ("MUNEA_CONVERSATION_SUMMARIES_PATH", "conversation_summaries.json"),
    ("MUNEA_PRODUCT_EVENTS_PATH", "product_events.json"),
    ("MUNEA_RELATIONSHIP_STATES_PATH", "companion_relationship_states.json"),
    ("MUNEA_WELLBEING_PATH", "wellbeing_signals.json"),
):
    os.environ[_env] = os.path.join(_TMP, _name)
sys.path.insert(0, os.path.dirname(__file__))

import server  # noqa: E402
import live_voice_server  # noqa: E402
import call_control_client  # noqa: E402


def _reset_summaries():
    server.save_conversation_summaries([])


class CaptureCallTurnsTest(unittest.TestCase):
    def test_capture_appends_both_sides_in_order(self):
        st = {"user_buf": "我還沒吃晚餐", "ai_buf": "那等等要記得吃喔", "call_turns": []}
        live_voice_server._capture_call_turns(st)
        self.assertEqual(st["call_turns"], [
            {"role": "user", "content": "我還沒吃晚餐"},
            {"role": "assistant", "content": "那等等要記得吃喔"},
        ])

    def test_capture_skips_empty_and_caps_turns(self):
        st = {"user_buf": "  ", "ai_buf": "", "call_turns": []}
        live_voice_server._capture_call_turns(st)
        self.assertEqual(st["call_turns"], [])
        st = {"user_buf": "好", "ai_buf": "",
              "call_turns": [{"role": "user", "content": str(i)} for i in range(130)]}
        live_voice_server._capture_call_turns(st, max_turns=120)
        self.assertEqual(len(st["call_turns"]), 120)
        self.assertEqual(st["call_turns"][-1], {"role": "user", "content": "好"})

    def test_capture_truncates_long_text(self):
        st = {"user_buf": "很" * 700, "ai_buf": "", "call_turns": []}
        live_voice_server._capture_call_turns(st, max_chars=600)
        self.assertEqual(len(st["call_turns"][0]["content"]), 600)


class PersistVoiceCallTurnsTest(unittest.TestCase):
    def test_persist_normalizes_and_forwards_to_post_turn(self):
        captured = {}

        def fake_post_turn(data):
            captured.update(data)
            return {"ok": True}

        with patch.object(server, "butler_post_turn_response", fake_post_turn):
            result = server.persist_voice_call_turns(
                [
                    {"role": "user", "content": " 我還沒吃 "},
                    {"role": "assistant", "content": "要記得吃喔"},
                    {"role": "user", "content": ""},
                    "not-a-dict",
                ],
                char="寧寧", voice_session_id="call-123",
            )
        self.assertEqual(result, {"ok": True})
        # text 與 content 都要有：memory_engine／心情分析讀 text、conversation_text 讀兩者皆可
        self.assertEqual(captured["history"], [
            {"role": "user", "text": "我還沒吃", "content": "我還沒吃"},
            {"role": "assistant", "text": "要記得吃喔", "content": "要記得吃喔"},
        ])
        self.assertEqual(captured["char"], "寧寧")
        self.assertEqual(captured["voiceSessionId"], "call-123")
        self.assertEqual(captured["source"], "live_voice")

    def test_persist_stringifies_voice_session_id(self):
        captured = {}
        with patch.object(server, "butler_post_turn_response",
                          lambda data: captured.update(data) or {"ok": True}):
            server.persist_voice_call_turns(
                [{"role": "user", "content": "喂"}], voice_session_id=7)
        # 整數流水號必須轉字串，否則 Supabase 端 UUID_RE.match(int) 會 TypeError
        self.assertEqual(captured["voiceSessionId"], "7")
        with patch.object(server, "butler_post_turn_response",
                          lambda data: captured.update(data) or {"ok": True}):
            server.persist_voice_call_turns([{"role": "user", "content": "喂"}])
        self.assertIsNone(captured["voiceSessionId"])

    def test_persist_accepts_text_key_input(self):
        captured = {}
        with patch.object(server, "butler_post_turn_response",
                          lambda data: captured.update(data) or {"ok": True}):
            server.persist_voice_call_turns([{"role": "user", "text": "app 端格式"}])
        self.assertEqual(captured["history"][0]["text"], "app 端格式")

    def test_persist_real_extractors_see_user_text(self):
        """memory_engine.extract 與 mood 分析只讀 text 欄位——確保真萃取看得到對話。"""
        import memory_engine
        history_seen = {}

        def fake_extract(history):
            history_seen["texts"] = [
                h.get("text") for h in history if h.get("role") == "user"]
            return []

        with patch.object(memory_engine, "extract", fake_extract):
            server.persist_voice_call_turns(
                [
                    {"role": "user", "content": "我孫子下個月要結婚了"},
                    {"role": "assistant", "content": "好棒喔"},
                ],
                voice_session_id="call-extract")
        self.assertEqual(history_seen["texts"], ["我孫子下個月要結婚了"])

    def test_persist_skips_when_user_never_spoke(self):
        with patch.object(server, "butler_post_turn_response") as post_turn:
            result = server.persist_voice_call_turns(
                [{"role": "assistant", "content": "阿公你好呀"}])
        self.assertIsNone(result)
        post_turn.assert_not_called()

    def test_persist_swallows_pipeline_errors(self):
        with patch.object(server, "butler_post_turn_response", side_effect=RuntimeError("boom")):
            result = server.persist_voice_call_turns(
                [{"role": "user", "content": "喂？"}])
        self.assertIsNone(result)

    def test_persist_end_to_end_stores_summary(self):
        _reset_summaries()
        result = server.persist_voice_call_turns(
            [
                {"role": "user", "content": "我今天去公園散步"},
                {"role": "assistant", "content": "聽起來很舒服耶"},
            ],
            char="寧寧", voice_session_id="call-e2e",
        )
        self.assertTrue(result and result.get("ok"))
        summaries = server.load_conversation_summaries(limit=10)
        self.assertTrue(summaries)
        self.assertEqual(summaries[-1].get("voiceSessionId"), "call-e2e")
        self.assertFalse(
            summaries[-1].get("privacy", {}).get("storesRawTranscriptByDefault", True))


class RecentCallRecapLineTest(unittest.TestCase):
    def test_recap_within_window_feeds_real_summary(self):
        """v2（2026-07-29）：防編造地基蓋好後，改餵真摘要——她才講得出
        「上次你提到X，後來還好嗎？」這種真貼身。四道新閘取代 v1 的「內容不知道」。"""
        _reset_summaries()
        server.append_conversation_summary({
            "summary": "聊到陽台的花開了，他說膝蓋還是有點痠，約好下次講孫子婚禮的事。",
            "memoryTags": ["self_harm", "diet"],
        })
        line = server.recent_call_recap_line()
        self.assertIn("上次聊天", line)
        self.assertIn("分鐘", line)
        self.assertIn("不要當開場再問一次", line)
        # 真摘要進來了（v2 的核心）
        self.assertIn("陽台的花", line)
        # memoryTags 是內部英文 slug、可能含守護腦風險分類，絕不能進 prompt（v1 鐵律不變）
        self.assertNotIn("self_harm", line)
        self.assertNotIn("diet", line)
        # 四道新閘：不逐字複誦、紀錄外不知道、以他現在說的為準
        self.assertIn("不要逐字複誦", line)
        self.assertIn("不准補", line)
        self.assertIn("以他現在說的為準", line)
        # 舊版「自然接續」措辭（無邊界的接續邀請）仍不得回歸
        self.assertNotIn("自然接續", line)

    def test_recap_safety_relevant_falls_back_to_time_only(self):
        """安全敏感的通話不把內容當日常寒暄接——退回 v1 只講時間。"""
        _reset_summaries()
        server.append_conversation_summary({
            "summary": "使用者提到心情很低落、有負面念頭，已依守護流程處理。",
            "safetyRelevant": True,
        })
        line = server.recent_call_recap_line()
        self.assertIn("上次聊天", line)
        self.assertNotIn("低落", line)
        self.assertIn("不知道", line)

    def test_recap_content_env_off_falls_back(self):
        """MUNEA_VOICE_RECAP_CONTENT=0 一個字退回 v1（可逆退路）。"""
        _reset_summaries()
        server.append_conversation_summary({"summary": "聊到花開了"})
        os.environ["MUNEA_VOICE_RECAP_CONTENT"] = "0"
        try:
            line = server.recent_call_recap_line()
            self.assertNotIn("花開", line)
            self.assertIn("不知道", line)
        finally:
            os.environ.pop("MUNEA_VOICE_RECAP_CONTENT", None)

    def test_recap_expired_returns_empty(self):
        _reset_summaries()
        server.append_conversation_summary({
            "summary": "old call",
            "createdAt": time.strftime(
                "%Y-%m-%dT%H:%M:%SZ",
                time.gmtime(time.time() - (server.VOICE_CALL_RECAP_WINDOW_HOURS + 1) * 3600)),
        })
        self.assertEqual(server.recent_call_recap_line(), "")

    def test_recap_empty_store_returns_empty(self):
        _reset_summaries()
        self.assertEqual(server.recent_call_recap_line(), "")

    def test_recap_hours_wording(self):
        _reset_summaries()
        server.append_conversation_summary({
            "summary": "call three hours ago",
            "createdAt": time.strftime(
                "%Y-%m-%dT%H:%M:%SZ", time.gmtime(time.time() - 3 * 3600)),
        })
        line = server.recent_call_recap_line()
        self.assertIn("3 小時", line)


class FeatureGateTest(unittest.TestCase):
    """總開關預設關：現行 Voice 部署沒有 Supabase env，落地是容器本機 JSON
    （全來電者共用、回收即失），沒明確開啟前收發都必須是 no-op。"""

    def test_disabled_flag_makes_persist_and_recap_noop(self):
        _reset_summaries()
        server.append_conversation_summary({"summary": "fresh call"})
        with patch.dict(os.environ, {"MUNEA_VOICE_CALL_MEMORY": ""}):
            with patch.object(server, "butler_post_turn_response") as post_turn:
                self.assertIsNone(server.persist_voice_call_turns(
                    [{"role": "user", "content": "喂"}]))
            post_turn.assert_not_called()
            self.assertEqual(server.recent_call_recap_line(), "")
        # 重新打開就恢復
        self.assertIn("上次聊天", server.recent_call_recap_line())


class PersonScopeTest(unittest.TestCase):
    """收線回寫與開場接續必須同 scope 隔離：A 的上次聊天不能講給 B 聽。"""

    def test_recap_only_sees_same_person_scope(self):
        _reset_summaries()
        server.persist_voice_call_turns(
            [{"role": "user", "content": "我今天去復健"},
             {"role": "assistant", "content": "辛苦了"}],
            voice_session_id="call-a", person_id="voice-user-a")
        line_a = server.recent_call_recap_line(person_id="voice-user-a")
        line_b = server.recent_call_recap_line(person_id="voice-user-b")
        self.assertIn("上次聊天", line_a)
        self.assertEqual(line_b, "")

    def test_persist_without_scope_falls_back_to_primary(self):
        _reset_summaries()
        server.persist_voice_call_turns(
            [{"role": "user", "content": "喂喂"},
             {"role": "assistant", "content": "我在"}],
            voice_session_id="call-dev")
        summaries = server.load_conversation_summaries(limit=5)
        self.assertEqual(
            summaries[-1].get("personId"), server.PRIMARY_CARE_RECIPIENT_ID)


class VoiceBrainBridgeTest(unittest.TestCase):
    """B 路線：Voice 掛斷交 Brain 代存、開場向 Brain 要重點。
    Brain 端點以內部密語為啟用條件（不受 MUNEA_VOICE_CALL_MEMORY 管）。"""

    def test_brain_endpoints_work_even_when_master_flag_off(self):
        _reset_summaries()
        with patch.dict(os.environ, {"MUNEA_VOICE_CALL_MEMORY": ""}):
            stored = server.voice_call_memory_response({
                "turns": [{"role": "user", "content": "我今天去看醫生"},
                          {"role": "assistant", "content": "檢查還順利嗎"}],
                "char": "寧寧", "voiceSessionId": "live-9",
            })
            self.assertTrue(stored["ok"] and stored["stored"])
            recap = server.voice_call_recap_response({})
            self.assertIn("上次聊天", recap["recapLine"])

    def test_brain_endpoint_unknown_identity_falls_back_to_default_person(self):
        _reset_summaries()
        # json 模式 resolve_auth_identity 回 None → identityResolved=False、走預設人
        result = server.voice_call_memory_response({
            "userId": "99999999-9999-4999-8999-999999999999",
            "turns": [{"role": "user", "content": "喂"}],
        })
        self.assertTrue(result["ok"])
        self.assertFalse(result["identityResolved"])

    def test_brain_channel_config_requires_both_url_and_secret(self):
        env = {"MUNEA_BRAIN_INTERNAL_URL": "http://brain", "MUNEA_VOICE_BRAIN_SECRET": "s3"}
        with patch.dict(os.environ, env):
            self.assertEqual(live_voice_server._brain_memory_config(), ("http://brain", "s3"))
        with patch.dict(os.environ, {"MUNEA_BRAIN_INTERNAL_URL": "http://brain",
                                     "MUNEA_VOICE_BRAIN_SECRET": ""}):
            self.assertEqual(live_voice_server._brain_memory_config(), (None, None))
        with patch.dict(os.environ, {"MUNEA_BRAIN_INTERNAL_URL": "",
                                     "MUNEA_VOICE_BRAIN_SECRET": "s3"}):
            self.assertEqual(live_voice_server._brain_memory_config(), (None, None))

    def test_internal_post_carries_brain_secret_and_app_door_key(self):
        class FakeResponse:
            def __enter__(self):
                return self

            def __exit__(self, *_args):
                return False

            def read(self):
                return b'{"ok": true}'

        with patch.object(call_control_client.urllib.request, "urlopen",
                          return_value=FakeResponse()) as urlopen:
            result = call_control_client.post_internal(
                "https://brain.example", "brain-secret", "/voice/call-recap",
                {"userId": "user-1"}, app_key="app-door-key")

        request = urlopen.call_args.args[0]
        headers = {key.lower(): value for key, value in request.header_items()}
        self.assertEqual(result, {"ok": True})
        self.assertEqual(headers["authorization"], "Bearer brain-secret")
        self.assertEqual(headers["x-munea-key"], "app-door-key")


class NoRawTranscriptAsMemoryTest(unittest.TestCase):
    """2026-12-15 成對通話考題抓到：一通電話沒講到新鮮事（早安、還好），
    整通逐字稿被當成一條記憶存起來——因為「模型說沒有值得記的」跟「模型沒跑成」都回空清單，
    呼叫端一律退回關鍵字版，而關鍵字版存的是整段對話原文。"""

    HISTORY = [
        {"role": "user", "text": "早安。", "content": "早安。"},
        {"role": "assistant", "text": "早安，今天過得怎麼樣？", "content": "早安，今天過得怎麼樣？"},
        {"role": "user", "text": "還好，沒什麼事。", "content": "還好，沒什麼事。"},
    ]

    def setUp(self):
        server.save_memory_items([])

    def test_nothing_worth_remembering_stores_nothing(self):
        import memory_engine
        import model_router
        with patch.object(memory_engine, "extract",
                          return_value=memory_engine.ExtractResult([], ran_ok=True)), \
                patch.object(model_router, "memory_extract_response") as keyword_fallback:
            result = server._post_turn_extract(self.HISTORY, "p-small-talk")
        keyword_fallback.assert_not_called()
        self.assertEqual(result["stored"], 0)
        self.assertEqual(result["candidates"], [])
        self.assertEqual(result["extractor"], "memory_engine")
        self.assertEqual(server.load_memory_items(), [])

    def test_extractor_failure_still_falls_back(self):
        import memory_engine
        import model_router
        with patch.object(memory_engine, "extract",
                          return_value=memory_engine.ExtractResult([], ran_ok=False)), \
                patch.object(model_router, "memory_extract_response",
                             return_value={"candidates": []}) as keyword_fallback:
            result = server._post_turn_extract(self.HISTORY, "p-fail")
        keyword_fallback.assert_called_once()
        self.assertEqual(result["extractor"], "keyword_fallback")

    def test_plain_empty_list_keeps_old_fallback(self):
        """舊寫法（或別處替換掉 extract）回一般空清單＝分不出成功失敗，照舊退回。"""
        import memory_engine
        import model_router
        with patch.object(memory_engine, "extract", return_value=[]), \
                patch.object(model_router, "memory_extract_response",
                             return_value={"candidates": []}) as keyword_fallback:
            server._post_turn_extract(self.HISTORY, "p-legacy")
        keyword_fallback.assert_called_once()

    def test_extract_tells_empty_answer_from_failure(self):
        import memory_engine

        class _Reply:
            def __init__(self, text):
                self.text = text

        class _Models:
            def __init__(self, behaviour):
                self.behaviour = behaviour

            def generate_content(self, **_kwargs):
                return self.behaviour()

        class _Client:
            def __init__(self, behaviour):
                self.models = _Models(behaviour)

        def boom():
            raise RuntimeError("model down")

        with patch.object(memory_engine, "_client", None):
            self.assertFalse(memory_engine.extract(self.HISTORY).ran_ok)
        with patch.object(memory_engine, "_client", _Client(lambda: _Reply("[]"))):
            empty = memory_engine.extract(self.HISTORY)
            self.assertEqual(list(empty), [])
            self.assertTrue(empty.ran_ok)
            silent = memory_engine.extract([{"role": "assistant", "text": "阿公你好呀"}])
            self.assertEqual(list(silent), [])
            self.assertTrue(silent.ran_ok)
        with patch.object(memory_engine, "_client", _Client(boom)):
            failed = memory_engine.extract(self.HISTORY)
            self.assertEqual(list(failed), [])
            self.assertFalse(failed.ran_ok)
        with patch.object(memory_engine, "_client", _Client(
                lambda: _Reply('[{"type": "family", "content": "女兒叫小雯"}]'))):
            found = memory_engine.extract(self.HISTORY)
            self.assertTrue(found.ran_ok)
            self.assertEqual(found[0]["content"], "女兒叫小雯")


if __name__ == "__main__":
    unittest.main(verbosity=2)


class AiCallRecapTest(unittest.TestCase):
    """2026-11-05「記憶修 A」第一步：上次重點要是他說的真內容，不是內部英文稽核行。"""

    def test_internal_audit_line_is_never_fed_as_memory(self):
        _reset_summaries()
        server.append_conversation_summary({
            "summary": "Post-turn companion review covered food_cooking; user turns: 4; Guardian risk: none.",
        })
        with patch.dict(os.environ, {"MUNEA_VOICE_CALL_MEMORY": "1"}):
            line = server.recent_call_recap_line()
        self.assertNotIn("Post-turn", line)
        self.assertIn("不知道", line)   # 退回只知道多久前聊過（v1）

    def test_live_voice_call_stores_ai_recap(self):
        _reset_summaries()
        with patch.object(server, "ai_call_recap_summary", return_value="他說膝蓋還有點痠，週末女兒要回來"):
            server.persist_voice_call_turns(
                [{"role": "user", "content": "膝蓋還是痠痠的，週末女兒要回來"},
                 {"role": "assistant", "content": "那要多休息喔"}],
                char="寧寧", voice_session_id="call-recap")
        latest = server.load_conversation_summaries(limit=10)[-1]
        self.assertEqual(latest["summary"], "他說膝蓋還有點痠，週末女兒要回來")
        with patch.dict(os.environ, {"MUNEA_VOICE_CALL_MEMORY": "1"}):
            self.assertIn("膝蓋還有點痠", server.recent_call_recap_line())

    def test_empty_recap_keeps_audit_line_but_not_as_memory(self):
        _reset_summaries()
        with patch.object(server, "ai_call_recap_summary", return_value=""):
            server.persist_voice_call_turns(
                [{"role": "user", "content": "聽得到嗎"}, {"role": "assistant", "content": "聽得到喔"}],
                char="寧寧", voice_session_id="call-empty")
        latest = server.load_conversation_summaries(limit=10)[-1]
        self.assertTrue(latest["summary"].startswith(server.INTERNAL_AUDIT_SUMMARY_PREFIX))
        with patch.dict(os.environ, {"MUNEA_VOICE_CALL_MEMORY": "1"}):
            self.assertNotIn("Post-turn", server.recent_call_recap_line())

    def test_recap_prompt_only_quotes_both_sides_with_labels(self):
        prompt = server._call_recap_instruction([
            {"role": "user", "text": "我今天去看牙醫"}, {"role": "assistant", "text": "辛苦了"}])
        self.assertIn("他：我今天去看牙醫", prompt)
        self.assertIn("陪伴者：辛苦了", prompt)
        self.assertIn("只能寫【他】自己講的事", prompt)

    def test_no_user_words_means_no_ai_call(self):
        with patch.object(server.eng, "client") as client:
            self.assertEqual(server.ai_call_recap_summary([{"role": "assistant", "text": "哈囉"}]), "")
            client.models.generate_content.assert_not_called()

    def test_gendered_english_recap_is_rejected(self):
        """不知道對方性別：英文摘要寫了 he/she 就不收，免得下一通她照著叫錯。"""
        fake = type("R", (), {"text": '{"recap": "He saw his doctor today."}'})()
        with patch.dict(os.environ, {"MUNEA_CALL_RECAP_AI": "1"}), \
                patch.object(server.eng, "client") as client:
            client.models.generate_content.return_value = fake
            self.assertEqual(server.ai_call_recap_summary([{"role": "user", "text": "I saw my doctor"}]), "")


class DuplicateCallSaveTest(unittest.TestCase):
    """12/4：同一通電話收線時，Voice 代存與 App 掛斷各送一次——
    ①App 那筆（只有內部英文一行）晚幾百毫秒寫進去，不能把真重點蓋掉；
    ②兩條同時對帳寫入時，同一件事不能存兩條；
    ③Voice 等 Brain 代存不能再是 8 秒就放棄。"""

    def test_audit_line_written_later_does_not_hide_real_recap(self):
        _reset_summaries()
        now = time.time()
        server.append_conversation_summary({
            "summary": "他說膝蓋還有點痠，週末女兒要回來吃飯",
            "createdAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(now - 61)),
        })
        server.append_conversation_summary({
            "summary": server.INTERNAL_AUDIT_SUMMARY_PREFIX + " covered general companionship; user turns: 6; Guardian risk: none.",
            "createdAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(now - 60)),
        })
        line = server._recent_call_recap_line_core(now=now)
        self.assertIn("膝蓋", line)
        self.assertNotIn(server.INTERNAL_AUDIT_SUMMARY_PREFIX, line)

    def test_only_audit_lines_still_gives_time_only(self):
        _reset_summaries()
        server.append_conversation_summary({
            "summary": server.INTERNAL_AUDIT_SUMMARY_PREFIX + " covered general companionship; user turns: 2; Guardian risk: none.",
        })
        line = server._recent_call_recap_line_core()
        self.assertIn("不知道", line)
        self.assertNotIn(server.INTERNAL_AUDIT_SUMMARY_PREFIX, line)

    def test_latest_safety_call_is_not_replaced_by_older_recap(self):
        _reset_summaries()
        now = time.time()
        server.append_conversation_summary({
            "summary": "他說今天去公園散步",
            "createdAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(now - 3600)),
        })
        server.append_conversation_summary({
            "summary": server.INTERNAL_AUDIT_SUMMARY_PREFIX + " covered mood; Safety-relevant content was detected.",
            "safetyRelevant": True,
            "createdAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(now - 60)),
        })
        line = server._recent_call_recap_line_core(now=now)
        self.assertNotIn("公園", line)
        self.assertIn("不知道", line)

    def test_concurrent_saves_of_same_facts_store_once(self):
        import threading as _threading
        import memory_engine
        facts = [{"type": "relationship", "tier": "long", "content": "女兒週末要回來吃飯",
                  "importance": 0.7, "confidence": 0.9}]

        def fake_reconcile(candidates, existing):
            known = {str(it.get("content")) for it in existing or []}
            add = [c for c in candidates if c["content"] not in known]
            time.sleep(0.2)   # 拉長「讀完還沒寫」的空檔，沒排隊的話兩條都會判成新的
            return {"add": add, "supersede": [], "noop": [c for c in candidates if c not in add]}

        # 用記憶體裡的一本帳代替雲端：本機 JSON 是「讀整份→寫整份」，兩條同時寫會互蓋、
        # 反而看不出重複；雲端是逐筆新增，兩條都會留下來。
        store = []
        store_guard = _threading.Lock()

        def fake_append(items):
            with store_guard:
                store.extend(items)
            return items

        history = [{"role": "user", "text": "女兒週末要回來吃飯"}]
        with patch.object(memory_engine, "extract", return_value=list(facts)), \
                patch.object(memory_engine, "reconcile", side_effect=fake_reconcile), \
                patch.object(server, "load_memory_items", side_effect=lambda limit=1000: list(store)), \
                patch.object(server, "append_memory_items", side_effect=fake_append):
            threads = [_threading.Thread(target=server._post_turn_extract,
                                         args=(history, server.PRIMARY_CARE_RECIPIENT_ID))
                       for _ in range(2)]
            for t in threads:
                t.start()
            for t in threads:
                t.join()
        same = [it for it in store if it.get("content") == "女兒週末要回來吃飯"]
        self.assertEqual(len(same), 1)

    def test_voice_waits_long_enough_for_brain_save(self):
        self.assertGreaterEqual(live_voice_server.CALL_MEMORY_BRAIN_TIMEOUT_S, 45)
        src = open(live_voice_server.__file__, encoding="utf-8").read()
        call = src[src.index('"/voice/call-memory",'):]
        call = call[:call.index("_diag(call_id")]
        self.assertIn("timeout=CALL_MEMORY_BRAIN_TIMEOUT_S", call)

    def test_post_turn_does_not_recall_memories(self):
        # 12/4 正式：聊後 context 段 29 秒＝拿整通對話去比對最多 200 條記憶；聊後根本用不到召回結果。
        with patch.object(server, "memory_retrieve_response",
                          side_effect=AssertionError("post-turn should not recall memories")) as recall:
            out = server.butler_post_turn_response({
                "history": [{"role": "user", "text": "今天膝蓋比較不痠了"}],
                "storeSummary": False, "storeMemory": False, "analyzeMood": False,
            })
        recall.assert_not_called()
        self.assertTrue(out.get("ok", True))

    def _fake_embed(self, delay):
        import memory_engine

        def fake(text, task_type="RETRIEVAL_DOCUMENT"):
            text = (text or "").strip()
            if task_type == "RETRIEVAL_DOCUMENT":
                time.sleep(delay)
            vec = [1.0, float(len(text) % 7) + 0.1]
            memory_engine._embed_cache[(task_type, text)] = vec
            return vec
        return fake

    def test_retrieve_embeds_cold_items_in_parallel(self):
        import memory_engine
        items = [{"content": f"記憶第{i}條", "importance": 0.5} for i in range(40)]
        memory_engine._embed_cache.clear()
        try:
            with patch.object(memory_engine, "_client", object()), \
                    patch.object(memory_engine, "_embed", side_effect=self._fake_embed(0.2)):
                t0 = time.monotonic()
                out = memory_engine.retrieve("膝蓋", items, limit=5)
                elapsed = time.monotonic() - t0
        finally:
            memory_engine._embed_cache.clear()
        self.assertEqual(len(out), 5)
        self.assertLess(elapsed, 3.0)   # 一條條排隊要 8 秒

    def test_retrieve_never_waits_past_budget(self):
        import memory_engine
        items = [{"content": f"慢的記憶{i}", "importance": 0.5} for i in range(20)]
        memory_engine._embed_cache.clear()
        try:
            with patch.object(memory_engine, "_client", object()), \
                    patch.object(memory_engine, "RETRIEVE_EMBED_BUDGET_S", 0.3), \
                    patch.object(memory_engine, "_embed", side_effect=self._fake_embed(2.0)):
                t0 = time.monotonic()
                out = memory_engine.retrieve("膝蓋", items, limit=5)
                elapsed = time.monotonic() - t0
        finally:
            memory_engine._embed_cache.clear()
        self.assertLess(elapsed, 1.5)
        self.assertEqual(out, [])   # 都沒趕上就這次不比對，不卡住

    def test_call_memory_failure_alerts_without_content(self):
        sent = []
        live_voice_server._call_memory_fail_alert(
            "c1", "brain_err", TimeoutError("user 王小明 said 膝蓋痛"),
            alert_fn=lambda *a, **k: sent.append((a, k)))
        self.assertEqual(len(sent), 1)
        (kind, where, detail), kw = sent[0]
        self.assertEqual(kind, "data")
        self.assertEqual(where, "voice:call_memory_brain_err")
        self.assertEqual(detail, "err=TimeoutError")   # 不帶錯誤原文（可能夾著人名或對話）
        self.assertFalse(kw.get("critical"))

    def test_every_call_memory_failure_path_raises_alert(self):
        # 12/04：App 那份代存拿掉後（#796）這裡是唯一一條路——每個失敗分支都要報，不能只寫診斷。
        src = open(live_voice_server.__file__, encoding="utf-8").read()
        for marker in ('"node.call_memory_brain_err"', '"node.call_memory_err"'):
            start = 0
            hits = 0
            while True:
                i = src.find(marker, start)
                if i < 0:
                    break
                hits += 1
                self.assertIn("_call_memory_fail_alert(", src[i:i + 250], marker)
                start = i + 1
            self.assertGreaterEqual(hits, 1, marker)

    def test_slow_post_turn_logs_stage_seconds_only(self):
        t0 = 100.0
        stages = {"start": t0, "context": t0 + 25, "summary": t0 + 26, "extract": t0 + 30,
                  "mood": t0 + 31, "state": t0 + 31.5}
        with self.assertLogs("munea.server", level="WARNING") as logs:
            server._log_slow_post_turn(stages, "live_voice", 12)
        self.assertIn("context=25.0s", logs.output[0])
        self.assertIn("total=31.5s", logs.output[0])
        fast = {k: t0 for k in stages}
        with patch.object(server.LOGGER, "warning") as warn:
            server._log_slow_post_turn(fast, "app", 2)
        warn.assert_not_called()

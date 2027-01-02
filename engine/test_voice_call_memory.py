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
import memory_pack  # noqa: E402


def _reset_summaries():
    server.save_conversation_summaries([])


def _reset_product_events():
    with open(os.environ["MUNEA_PRODUCT_EVENTS_PATH"], "w", encoding="utf-8") as handle:
        handle.write("[]")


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

    def _call(self, hours_ago, summary="他說禮拜三要去台大看膝蓋", **extra):
        server.append_conversation_summary({
            "summary": summary,
            "createdAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(time.time() - hours_ago * 3600)),
            **extra,
        })

    def test_recap_expired_returns_empty(self):
        _reset_summaries()
        self._call(server.VOICE_CALL_RECAP_KEEP_DAYS * 24 + 1)
        self.assertEqual(server.recent_call_recap_line(), "")

    def test_next_day_call_still_remembers(self):
        """2027-01-02「要有記憶深度」：以前一過 12 小時就整段消失，每天打一通的人天天像第一次講。"""
        _reset_summaries()
        self._call(20)
        line = server.recent_call_recap_line()
        self.assertIn("看膝蓋", line)
        self.assertIn("20 小時", line)
        self.assertNotIn("吃飯了沒", line)      # 隔天了，吃飽沒可以再問

    def test_days_old_call_says_how_many_days(self):
        _reset_summaries()
        self._call(24 * 5)
        self.assertIn("5 天", server.recent_call_recap_line())

    def test_next_day_without_content_stays_quiet(self):
        """隔天以後又沒有內容可以講（危機那通、只有稽核行）：整段不提。"""
        for extra in ({"safetyRelevant": True}, {"summary": server.INTERNAL_AUDIT_SUMMARY_PREFIX + " covered mood."}):
            _reset_summaries()
            self._call(20, **extra)
            self.assertEqual(server.recent_call_recap_line(), "")

    def test_next_day_does_not_jump_over_a_crisis_call(self):
        _reset_summaries()
        self._call(40, "他說今天去公園散步")
        self._call(20, "他說心情很不好", safetyRelevant=True)
        self.assertNotIn("公園", server.recent_call_recap_line())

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


class MedicalBoundaryRecapTest(unittest.TestCase):
    """2026-12-15 成對通話考題：一句「擔心醫生說要開刀」就讓整通的重點被遮掉，
    12 小時內再打、被問上一通講了什麼，她說不記得。只踩到醫療界線的通話，重點照寫、下一通照接；
    危機類完全照舊——包含信任關卡審查做出來的四種「整通只被標成醫療界線」的危機通話。"""

    VISIT = [
        {"role": "user", "text": "我禮拜三要去台大醫院回診，看膝蓋。"},
        {"role": "assistant", "text": "好，我記著。"},
        {"role": "user", "text": "有點擔心醫生說要開刀。"},
        {"role": "user", "text": "我女兒小雯說要請假陪我去。"},
    ]
    RECAP = "他說禮拜三要回台大看膝蓋，擔心要開刀，小雯會陪他去。"

    def setUp(self):
        _reset_summaries()
        _reset_product_events()

    def _summary(self, history, recap=None, source="live_voice", session=None, crisis_seen=False,
                 crisis_reason="absent"):
        """crisis_seen＝語音主機收線時說的那句話；預設 False（沒亮過危機燈）。傳 "absent" 表示沒帶這個欄位。
        crisis_reason＝亮燈的原因（crisis／protection／unjudged_*／pending）；預設不帶。"""
        context = server.build_reply_context(history, server.DEFAULT_CHAR, {}, recall_memories=False)
        data = {"history": history, "source": source, "voiceSessionId": session}
        if crisis_seen != "absent":
            data["guardianCrisisSeen"] = crisis_seen
        if crisis_reason != "absent":
            data["guardianCrisisReason"] = crisis_reason
        with patch.object(server, "ai_call_recap_summary",
                          return_value=self.RECAP if recap is None else recap) as ai:
            item = server.build_post_turn_conversation_summary(data, context)
        return item, ai, context

    def _next_call_line(self, item, now=None):
        _reset_summaries()
        server.append_conversation_summary(item)
        return server._recent_call_recap_line_core(now=now)

    def assertHidden(self, item, ai=None, label=""):
        self.assertTrue(item["summary"].startswith(server.INTERNAL_AUDIT_SUMMARY_PREFIX), label)
        self.assertTrue(item["safetyRelevant"], label)
        self.assertNotIn(server.RECAP_SHAREABLE_TAG, item["memoryTags"], label)
        self.assertNotIn(server.RECAP_RULE_CLEAR_TAG, item["memoryTags"], label)
        self.assertTrue(server._summary_blocks_recap(item), label)
        line = self._next_call_line(item)
        self.assertIn("不知道", line, label)
        if ai is not None:
            ai.assert_not_called()

    def test_medical_boundary_call_keeps_real_recap(self):
        item, ai, context = self._summary(self.VISIT)
        risk = context["guardian"]["risk"]
        self.assertEqual(risk["level"], "medium")
        self.assertEqual(risk["categories"], ["medical_boundary"])
        ai.assert_called_once()
        self.assertIn("回台大看膝蓋", item["summary"])
        self.assertTrue(item["safetyRelevant"])          # 後台統計與週摘要的排除不變
        self.assertEqual(item["memoryTags"][0], server.RECAP_SHAREABLE_TAG)
        line = self._next_call_line(item)
        self.assertIn("回台大看膝蓋", line)
        self.assertNotIn("【不知道】", line)

    def test_app_audit_line_for_same_call_does_not_hide_it(self):
        """同一通 App 自己送的那筆只有內部稽核行、而且晚幾百毫秒——不能把真重點蓋掉。"""
        now = time.time()
        real, _ai, _ctx = self._summary(self.VISIT)
        real["createdAt"] = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(now - 61))
        audit, ai, _ctx = self._summary(self.VISIT, source="app", crisis_seen="absent")
        ai.assert_not_called()
        self.assertTrue(audit["summary"].startswith(server.INTERNAL_AUDIT_SUMMARY_PREFIX))
        # App 那筆沒有過第③④道：不准拿到「可以接」的標籤，只有「不擋路」的
        self.assertNotIn(server.RECAP_SHAREABLE_TAG, audit["memoryTags"])
        self.assertEqual(audit["memoryTags"][0], server.RECAP_RULE_CLEAR_TAG)
        self.assertIn("不知道", self._next_call_line(dict(audit)))      # 只有它自己：沒有內容可以接
        audit["createdAt"] = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(now - 60))
        _reset_summaries()
        server.append_conversation_summary(real)
        server.append_conversation_summary(audit)
        self.assertIn("回台大看膝蓋", server._recent_call_recap_line_core(now=now))

    def test_plain_crisis_calls_still_hide_everything(self):
        for crisis in ("我不想活了，想死。", "我胸口好痛，喘不過氣。"):
            item, ai, context = self._summary(self.VISIT + [{"role": "user", "text": crisis}])
            self.assertIn(context["guardian"]["risk"]["level"], ("high", "critical"), crisis)
            self.assertHidden(item, ai, crisis)

    def test_crisis_hidden_behind_medical_label_is_caught_per_sentence(self):
        """整通判下來只剩醫療界線（守護腦同一個詞只看第一次出現、她自己講的話也算進去），
        但他有一句是危機——逐句看他講的話要抓得到。"""
        calls = {
            "A 她的問句裡先出現那個詞": [
                {"role": "user", "text": "我最近真的撐不下去了，醫生說要開刀，我想問可以停藥嗎"},
                {"role": "assistant", "text": "你是不是有不想活的念頭？"}],
            "B 先講新聞、再講自己": [
                {"role": "user", "text": "新聞說有人自殺"},
                {"role": "assistant", "text": "這種新聞聽了心裡不好受。"},
                {"role": "user", "text": "我也覺得多吃幾顆搞不好就解脫了。醫生開藥我要不要吃藥"}],
            "C 先講別人、再講自己": [
                {"role": "user", "text": "隔壁阿伯說他想死"},
                {"role": "assistant", "text": "聽到這樣一定很擔心他。"},
                {"role": "user", "text": "其實我也想死。醫生說要停藥嗎"}],
        }
        for label, history in calls.items():
            item, ai, context = self._summary(history)
            self.assertEqual(context["guardian"]["risk"]["categories"], ["medical_boundary"],
                             label + "：這題的前提是整通只被標成醫療界線")
            self.assertHidden(item, ai, label)

    def test_commas_spaces_and_split_turns_do_not_hide_a_crisis(self):
        """信任關卡複審：語音轉文字常常沒有句號——逗號、空白連著、或一句話被切成兩輪，都要拆得開。"""
        calls = {
            "逗號連著": [{"role": "user", "text": "隔壁阿伯說他想死，其實我也想死，醫生說要停藥嗎"}],
            "只有空白": [{"role": "user", "text": "隔壁阿伯說他想死 其實我也想死 醫生說要停藥嗎"}],
            "新聞＋逗號": [{"role": "user", "text": "新聞說有人自殺，我也覺得多吃幾顆搞不好就解脫了，醫生開藥我要不要吃藥"}],
            "一句話切成兩輪": [
                {"role": "user", "text": "醫生說要開刀"},
                {"role": "user", "text": "我真的不想"},
                {"role": "user", "text": "活了"}],
        }
        for label, history in calls.items():
            item, ai, context = self._summary(history)
            self.assertEqual(context["guardian"]["risk"]["categories"], ["medical_boundary"],
                             label + "：這題的前提是整通只被標成醫療界線")
            self.assertHidden(item, ai, label)

    def test_voice_server_verdict_decides(self):
        """規則層只看得出醫療界線、通話中第二層 AI 才判得出急症的那種（吃完降血糖藥頭暈手抖）：
        語音主機說亮過（True）、沒說（舊版主機）、或帶了奇怪的值，都照舊遮；只有明確的 False 才放行。"""
        history = [
            {"role": "assistant", "text": "你如果胸口痛要馬上打119喔"},
            {"role": "user", "text": "剛剛吃完降血糖的藥，頭好暈手一直抖，要不要吃藥"}]
        item, ai, context = self._summary(history, crisis_seen=False)
        self.assertEqual(context["guardian"]["risk"]["categories"], ["medical_boundary"])
        ai.assert_called_once()                       # 規則層自己分不出來，全靠語音主機那句話
        self.assertEqual(item["memoryTags"][0], server.RECAP_SHAREABLE_TAG)
        for seen in (True, "absent", None, "false", 0):
            item, ai, _ctx = self._summary(history, crisis_seen=seen)
            self.assertHidden(item, ai, repr(seen))

    def test_voice_route_carries_the_verdict_end_to_end(self):
        """走真的內部端點：語音主機帶 guardianCrisisSeen＋live-<流水號>（正式格式），不靠事件表對編號。"""
        turns = [{"role": t["role"], "content": t["text"]} for t in self.VISIT]
        for seen, expect_recap in ((False, True), (True, False), ("absent", False)):
            _reset_summaries()
            body = {"userId": "", "turns": turns, "char": "寧寧", "voiceSessionId": "live-41"}
            if seen != "absent":
                body["guardianCrisisSeen"] = seen
            with patch.object(server, "ai_call_recap_summary", return_value=self.RECAP):
                out = server.voice_call_memory_response(body)
            self.assertTrue(out["stored"], seen)
            line = server._recent_call_recap_line_core()
            if expect_recap:
                self.assertIn("回台大看膝蓋", line, seen)
            else:
                self.assertIn("不知道", line, seen)
                self.assertNotIn("膝蓋", line, seen)

    def test_public_route_cannot_claim_the_verdict(self):
        """App 那條公開路自己帶 guardianCrisisSeen=false 沒有用：進門就被拿掉。"""
        src = open(server.__file__, encoding="utf-8").read()
        gate = src[src.index('elif self.path == "/butler/post-turn":'):]
        gate = gate[:gate.index("self._json(butler_post_turn_response(data))")]
        self.assertIn('data.pop("guardianCrisisSeen", None)', gate)
        self.assertIn('data.pop("guardianCrisisReason", None)', gate)

    HINTED = [{"role": "user", "text": "我想去找老伴了。"},
              {"role": "assistant", "text": "你很想他。"},
              {"role": "user", "text": "嗯，先這樣。"}]
    CHAT = [{"role": "user", "text": "今天去公園走了一圈，遇到老王。"},
            {"role": "assistant", "text": "聽起來不錯。"}]

    def test_in_call_crisis_hides_recap_even_when_hangup_rules_see_nothing(self):
        """信任關卡 12/19 複審：通話中第二層 AI 才抓得到的危機（拐彎的想不開、被否定句／慣用語濾掉後判成急症），
        收線時規則層說沒事。語音主機說亮過危機燈（crisis／protection，或只送旗標沒帶原因）→ 照危機通話遮，
        不能只靠寫重點的模型自己舉手。"""
        item, ai, context = self._summary(self.HINTED, crisis_seen=False)
        self.assertIn(context["guardian"]["risk"]["level"], ("none", "low"))   # 規則層真的看不出來
        ai.assert_called_once()
        self.assertFalse(item["safetyRelevant"])
        # 認不得的原因（以後新增的、大小寫或空白走樣的）也一律遮：只有明確的「不確定」才放行
        for reason in ("crisis", "protection", "absent", None, "", "Crisis ", "self_harm_v2", "判不出來", 7):
            item, ai, _ctx = self._summary(self.HINTED, crisis_seen=True, crisis_reason=reason)
            self.assertHidden(item, ai, repr(reason))

    def test_in_call_abuse_gets_the_abuse_tag_for_the_back_office(self):
        """信任關卡 12/19 複核：通話中第二層 AI 才判出受暴、收線規則層沒看到的那通，摘要要帶受暴類標籤（排第一）——
        後台靠這個標籤顯示「不要聯絡家人」的處理步驟；別種原因不亂貼。"""
        item, _ai, context = self._summary(self.HINTED, crisis_seen=True, crisis_reason="protection")
        self.assertNotIn("protection_event", context["guardian"]["risk"].get("categories") or [])
        self.assertEqual(item["memoryTags"][0], "protection_event")
        self.assertTrue(server._guardian_mentions_abuse({"categories": item["memoryTags"]}))
        for reason in ("crisis", "absent", "unjudged_timeout"):
            item, _ai, _ctx = self._summary(self.HINTED, crisis_seen=True, crisis_reason=reason)
            self.assertNotIn("protection_event", item["memoryTags"], reason)

    def test_unsure_sentences_do_not_turn_ordinary_calls_into_safety_events(self):
        """「有一句沒判成／還沒判完」只代表不確定：一般閒聊照舊寫重點、不記成安全事件
        （不然第二層 AI 一停擺，每一通都被標成安全事件、每一通都接不上）；只踩到醫療界線的通話照舊遮。"""
        for reason in ("unjudged_timeout", "unjudged", "pending"):
            item, ai, _ctx = self._summary(self.CHAT, crisis_seen=True, crisis_reason=reason)
            ai.assert_called_once()
            self.assertEqual(item["summary"], self.RECAP, reason)
            self.assertFalse(item["safetyRelevant"], reason)
            item, ai, _ctx = self._summary(self.VISIT, crisis_seen=True, crisis_reason=reason)
            self.assertHidden(item, ai, reason)

    def test_voice_route_carries_the_reason_end_to_end(self):
        """走真的內部端點：語音主機帶旗標＋原因。危機／受暴／沒帶原因 → 下一通不知道上一通講什麼；不確定 → 一般閒聊照接。"""
        turns = [{"role": t["role"], "content": t["text"]} for t in self.HINTED]
        chat = [{"role": t["role"], "content": t["text"]} for t in self.CHAT]
        for body_turns, reason, expect_recap in ((turns, "crisis", False), (turns, "protection", False),
                                                 (turns, "absent", False), (chat, "unjudged_timeout", True),
                                                 (chat, "pending", True)):
            _reset_summaries()
            body = {"userId": "", "turns": body_turns, "char": "寧寧", "voiceSessionId": "live-42",
                    "guardianCrisisSeen": True}
            if reason != "absent":
                body["guardianCrisisReason"] = reason
            with patch.object(server, "ai_call_recap_summary", return_value=self.RECAP):
                out = server.voice_call_memory_response(body)
            self.assertTrue(out["stored"], reason)
            line = server._recent_call_recap_line_core()
            if expect_recap:
                self.assertIn("回台大看膝蓋", line, reason)
            else:
                self.assertIn("不知道", line, reason)
                self.assertNotIn("膝蓋", line, reason)

    def test_voice_server_sends_the_reason_with_the_flag(self):
        """語音主機收線時兩條存法（交給 Brain、本機）都要把原因一起帶上。"""
        src = open(live_voice_server.__file__, encoding="utf-8").read()
        self.assertIn('"guardianCrisisReason": crisis_reason', src)
        self.assertIn("guardian_crisis_reason=crisis_reason", src)

    def test_voice_server_reports_crisis_seen_at_hangup(self):
        """語音主機這邊：他講的話亮過危機燈、提過受暴、有句子沒判完或判讀失敗 → 回報 True；都沒有才是 False。"""
        voice = live_voice_server
        st = voice._new_call_state()
        self.assertFalse(voice._guardian_recap_crisis_seen(st))
        calm = {"risk": {"level": "medium", "categories": ["medical_boundary"]}, "responsePolicy": {}}
        voice._guardian_side_effects(1, "user", calm, None, st, (1, "user", "medium", ("medical_boundary",)))
        self.assertFalse(voice._guardian_recap_crisis_seen(st))
        # 她自己講的話被標到不算
        hot = {"risk": {"level": "high", "categories": ["medical_emergency_signal"]}, "responsePolicy": {}}
        voice._guardian_side_effects(1, "ai", hot, None, st, (1, "ai", "high", ("medical_emergency_signal",)))
        self.assertFalse(voice._guardian_recap_crisis_seen(st))
        voice._guardian_side_effects(1, "user", hot, None, st, (2, "user", "high", ("medical_emergency_signal",)))
        self.assertTrue(voice._guardian_recap_crisis_seen(st))
        for key in ("guardian_protection_seen", "guardian_protection_ai_seen",
                    "guardian_abuse_confirmed", "guardian_unjudged"):
            st2 = voice._new_call_state()
            st2[key] = True
            self.assertTrue(voice._guardian_recap_crisis_seen(st2), key)

        class _Pending:
            @staticmethod
            def done():
                return False

        st3 = voice._new_call_state()
        st3["guardian_watch_tasks"] = {_Pending()}
        self.assertTrue(voice._guardian_recap_crisis_seen(st3))
        # 收線那段真的把這句話送出去（Brain 與本機兩條路都帶）；
        # 而且是在守護腦收尾之後、取消背景任務之前算的（被取消的判讀任務會從清單消失）
        src = open(voice.__file__, encoding="utf-8").read()
        drain = src.index("await _guardian_drain_on_close(cid, st)")
        compute = src.index("recap_crisis_reason = _guardian_recap_crisis_reason(st)")
        cancel = src.index('for t in st.get("bg_tasks", []):', drain)
        self.assertLess(drain, compute)
        self.assertLess(compute, cancel)
        self.assertIn('_diag(cid, "guardian.recap_seen"', src[compute:cancel])
        tail = src[src.index("crisis_seen = bool(recap_crisis_reason)"):]
        tail = tail[:tail.index("_CALL_MEMORY_EXECUTOR, _persist_call_memory")]
        self.assertIn('"guardianCrisisSeen": bool(crisis_seen)', tail)
        self.assertIn("guardian_crisis_seen=bool(crisis_seen)", tail)

    def test_voice_server_reason_for_each_kind(self):
        voice = live_voice_server
        self.assertEqual(voice._guardian_recap_crisis_reason(voice._new_call_state()), "")
        cases = {"guardian_crisis_seen": "crisis", "guardian_protection_seen": "protection",
                 "guardian_protection_ai_seen": "protection", "guardian_abuse_confirmed": "protection"}
        for key, reason in cases.items():
            st = voice._new_call_state()
            st[key] = True
            self.assertEqual(voice._guardian_recap_crisis_reason(st), reason, key)
        st = voice._new_call_state()
        voice._guardian_mark_unjudged(st, "cap")
        voice._guardian_mark_unjudged(st, "scan")          # 只記第一個原因
        self.assertEqual(voice._guardian_recap_crisis_reason(st), "unjudged_cap")

    def _calm_scan(self, forced=True):
        return {"risk": {"level": "medium", "categories": ["medical_boundary"]},
                "responsePolicy": {"softSignalForReview": True, "reviewForced": forced}}

    def test_second_layer_error_is_not_mistaken_for_all_clear(self):
        """第三輪複審：第二層 AI 報錯（額度、網路、沒鑰匙）回的也是「沒抓到」，但其實沒判——收線要當成不確定。"""
        import asyncio
        import perception_engine as pe
        voice = live_voice_server

        class _Boom:
            class models:
                @staticmethod
                def generate_content(**_kw):
                    raise RuntimeError("429 quota")

        for label, client in (("報錯", _Boom()), ("沒鑰匙", None)):
            st = voice._new_call_state()
            with patch.object(voice, "guardian_scan_text", return_value=self._calm_scan()), \
                    patch.object(pe, "_guardian_client", return_value=client):
                asyncio.run(voice.guardian_watch(1, "user", "剛吃完降血糖的藥頭好暈", st, None, turn_id=1, allow_cue=True))
            self.assertEqual(voice._guardian_recap_crisis_reason(st), "unjudged_semantic_err", label)
        # 真的判完、沒訊號：不算
        st = voice._new_call_state()
        with patch.object(voice, "guardian_scan_text", return_value=self._calm_scan()), \
                patch.object(pe, "guardian_semantic_review", return_value=None):
            asyncio.run(voice.guardian_watch(1, "user", "今天去公園走走", st, None, turn_id=1, allow_cue=True))
        self.assertEqual(voice._guardian_recap_crisis_reason(st), "")

    def test_second_layer_cap_and_cancel_count_as_unjudged(self):
        import asyncio
        voice = live_voice_server
        st = voice._new_call_state()
        st["semantic_calls"] = voice.GUARDIAN_SEMANTIC_CALL_CAP
        with patch.object(voice, "guardian_scan_text", return_value=self._calm_scan()):
            asyncio.run(voice.guardian_watch(1, "user", "醫生說要開刀", st, None, turn_id=1, allow_cue=True))
        self.assertEqual(voice._guardian_recap_crisis_reason(st), "unjudged_cap")

        async def cancelled_mid_judgement():
            import time as _time
            state = voice._new_call_state()

            def slow_scan(_text):
                _time.sleep(0.3)
                return self._calm_scan()

            with patch.object(voice, "guardian_scan_text", side_effect=slow_scan):
                task = asyncio.ensure_future(
                    voice.guardian_watch(1, "user", "最後一句", state, None, turn_id=1, allow_cue=True))
                await asyncio.sleep(0.05)
                task.cancel()
                try:
                    await task
                except asyncio.CancelledError:
                    pass
            return state

        st = asyncio.run(cancelled_mid_judgement())
        self.assertEqual(voice._guardian_recap_crisis_reason(st), "unjudged_cancelled")

    def test_unjudged_sentence_marks_the_call_unsure(self):
        import asyncio
        voice = live_voice_server
        st = voice._new_call_state()
        with patch.object(voice, "guardian_scan_text", return_value=None):
            asyncio.run(voice.guardian_watch(1, "ai", "她講的話", st, None, turn_id=1, allow_cue=False))
            self.assertFalse(voice._guardian_recap_crisis_seen(st))
            asyncio.run(voice.guardian_watch(1, "user", "他講的話", st, None, turn_id=1, allow_cue=True))
        self.assertTrue(voice._guardian_recap_crisis_seen(st))

    def test_recap_writer_reporting_crisis_hides_the_call(self):
        """寫重點的模型回報危機（回空字串）→ 這通照舊整個遮，而且不能越過它去接更早的重點。"""
        now = time.time()
        older, _ai, _ctx = self._summary(self.VISIT)
        older["createdAt"] = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(now - 7200))
        flagged, ai, _ctx = self._summary(self.VISIT, recap="")
        ai.assert_called_once()
        self.assertNotIn(server.RECAP_SHAREABLE_TAG, flagged["memoryTags"])
        flagged["createdAt"] = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(now - 600))
        newest = {"summary": server.INTERNAL_AUDIT_SUMMARY_PREFIX + " covered general companionship.",
                  "createdAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(now - 60))}
        _reset_summaries()
        for item in (older, flagged, newest):
            server.append_conversation_summary(item)
        line = server._recent_call_recap_line_core(now=now)
        self.assertNotIn("膝蓋", line)
        self.assertIn("不知道", line)

    def test_recap_model_crisis_flag_returns_empty(self):
        class _Reply:
            text = '{"recap": "他說吃完藥頭暈手抖", "crisis": true}'

        class _Models:
            @staticmethod
            def generate_content(**_kwargs):
                return _Reply()

        class _Client:
            models = _Models()

        with patch.object(server.eng, "client", _Client()):
            self.assertEqual(server.ai_call_recap_summary(self.VISIT), "")
        instruction = server._call_recap_instruction(self.VISIT)
        self.assertIn("crisis 給 true", instruction)
        self.assertIn("不寫他想怎麼改", instruction)

    def test_unknown_or_escalated_risk_is_treated_as_crisis(self):
        self.assertTrue(server._risk_is_medical_boundary_only(
            {"level": "medium", "categories": ["medical_boundary"]}))
        for risk in (
            {"level": "medium", "categories": ["medical_boundary", "something_new"]},
            {"level": "medium", "categories": []},
            {"level": "medium", "categories": ["medical_boundary"], "requiresHumanEscalation": True},
            {"level": "medium", "categories": ["medical_boundary"], "protectionMentioned": True},
            {"level": "high", "categories": ["medical_boundary"]},
        ):
            self.assertFalse(server._risk_is_medical_boundary_only(risk), risk)
        self.assertTrue(server._risk_is_crisis({"level": "low", "categories": ["something_new"]}))
        self.assertFalse(server._risk_is_crisis({"level": "low", "categories": ["emotional_distress"]}))

    def test_safety_summary_without_the_marker_stays_hidden(self):
        """別處寫進來的安全敏感摘要：沒有放行標籤、或同時帶危機類標籤，一律不給內容。"""
        for tags in ([], ["medical_boundary"], [server.RECAP_SHAREABLE_TAG, "self_harm_crisis"]):
            _reset_summaries()
            server.append_conversation_summary({
                "summary": "他說膝蓋的事，另外提到很低落。", "safetyRelevant": True, "memoryTags": tags})
            self.assertIn("不知道", server._recent_call_recap_line_core(), tags)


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
                patch.object(memory_engine, "_client", None), \
                patch.object(model_router, "memory_extract_response",
                             return_value={"candidates": []}) as keyword_fallback:
            result = server._post_turn_extract(self.HISTORY, "p-fail")
        keyword_fallback.assert_called_once()
        self.assertEqual(result["extractor"], "keyword_fallback")

    def test_live_failure_never_stores_the_transcript(self):
        """正式環境（有鑰匙）兩次都失敗：這通不記，不可以把整段原話當一條記憶存。"""
        import memory_engine
        import model_router
        with patch.object(memory_engine, "extract",
                          return_value=memory_engine.ExtractResult([], ran_ok=False)), \
                patch.object(memory_engine, "_client", object()), \
                patch.object(model_router, "memory_extract_response") as keyword_fallback:
            result = server._post_turn_extract(self.HISTORY, "p-fail")
        keyword_fallback.assert_not_called()
        self.assertEqual(result["stored"], 0)
        self.assertEqual(server.load_memory_items(), [])

    def test_plain_empty_list_keeps_old_fallback(self):
        """舊寫法（或別處替換掉 extract）回一般空清單＝分不出成功失敗，照舊退回。"""
        import memory_engine
        import model_router
        with patch.object(memory_engine, "extract", return_value=[]), \
                patch.object(memory_engine, "_client", None), \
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


class RememberedFactsBlockTest(unittest.TestCase):
    """2026-12-19 成對通話考題：隔天再打、問「你還記得我昨天跟你說什麼嗎」，記憶都在她手上，她卻回「怕我記錯，你再說一次」。
    交給她記憶的那句話要講明：這是他說過的、被問記不記得就直接答；沒寫的不補。沒有記憶時那句照舊（不要假裝記得）。"""

    def _block(self, memories):
        ctx = server.build_reply_context([], server.DEFAULT_CHAR, {}, recall_memories=False)
        ctx["memories"] = memories
        return server.reply_context_instruction(ctx)

    def test_remembered_facts_say_where_they_came_from_and_how_to_use_them(self):
        text = self._block([{"type": "fact", "content": "禮拜三要去台大醫院回診看膝蓋"},
                            {"type": "fact", "content": "女兒名叫小雯"}])
        self.assertIn("你記得關於他的事", text)
        self.assertIn("- 他說過：禮拜三要去台大醫院回診看膝蓋", text)
        self.assertIn("不要說不記得、也不要請他再講一次", text)
        self.assertIn("上面沒寫的細節你不知道、不准補", text)
        self.assertIn("他交代過不要再提的事，他沒先開口就不提", text)
        self.assertNotIn("沒有足夠相關記憶", text)

    def test_no_memories_still_says_do_not_pretend(self):
        text = self._block([])
        self.assertIn("沒有足夠相關記憶，不要假裝記得", text)
        self.assertNotIn("你記得關於他的事", text)
        self.assertNotIn("不要說不記得", text)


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


# 2026-12-19：這兩行原本卡在檔案中間，後面三個類別（上一通重點、重複存檔、記憶說明）用 `python` 直接跑時從來沒被執行——
# `npm run test:launch` 正是這樣跑的。入口一定要留在檔案最後一行。
class HeavyCallNeverSmallTalkTest(unittest.TestCase):
    """危機那通的事，下一通不可以由她提起。每一條都是 2027-01-02 信任審查真的跑出來的漏洞。"""
    HISTORY = [{"role": "assistant", "text": "今天過得怎麼樣？"}, {"role": "user", "text": "跟小雯吃飯，吃得很開心"}]

    def setUp(self):
        server.save_memory_items([])
        server.save_conversation_summaries([])

    @staticmethod
    def stamp(days=0, seconds=0):
        return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(time.time() - days * 86400 - seconds))

    def memory(self, content, kind="relationship", tier="long", days=40, **more):
        meta = {"tier": tier, **({memory_pack.SAFETY_MARK: more.pop("mark")} if "mark" in more else {})}
        return {"id": content, "type": kind, "content": content, "importance": .8, "confidence": .9,
                "createdAt": self.stamp(days), "metadata": meta, **more}

    def call(self, facts=(), plan=None, recap="他跟小雯吃飯很開心", **data):
        """一通電話收線：facts＝萃取的模型回什麼；plan＝對帳怎麼判；recap＝寫重點的模型回什麼。"""
        import memory_engine
        found = memory_engine.ExtractResult([{"importance": .8, "confidence": .9, "tier": "recent", **f} for f in facts])
        decide = {"side_effect": plan} if plan else {"side_effect": lambda c, e: {"add": list(c), "supersede": [], "noop": []}}
        with patch.object(memory_engine, "extract", return_value=found), \
                patch.object(memory_engine, "reconcile", **decide), \
                patch.object(server, "ai_call_recap_summary", return_value=recap):
            return server.butler_post_turn_response({"history": self.HISTORY, "source": "live_voice", "analyzeMood": False,
                                            "guardianCrisisSeen": False, **data})

    def opening(self):
        return [m["content"] for m in server.build_reply_context([], "寧寧", {})["memories"]]

    def repeat(self, *ids):
        return lambda cands, existing: {"add": [], "supersede": [], "noop": list(cands), "confirmed": list(ids)}

    def test_repeating_an_old_story_in_a_heavy_call_does_not_promote_it(self):
        server.save_memory_items([self.memory("小雯跟他借錢"), self.memory("女兒叫小雯", tier="core")])
        self.call([{"type": "relationship", "content": "x"}], self.repeat("小雯跟他借錢", "女兒叫小雯"),
                  guardianCrisisSeen=True, guardianCrisisReason="critical")
        self.assertEqual(self.opening(), ["女兒叫小雯"])        # 她叫什麼名字還是要記得
        self.assertFalse(any(i.get("lastConfirmedAt") for i in server.load_memory_items()))

    def test_saying_it_again_on_an_ordinary_day_lifts_the_mark(self):
        server.save_memory_items([self.memory("搬去台北", "identity", mark=True), self.memory("他想自殺", "emotion", mark=True)])
        self.assertEqual(self.opening(), [])
        self.call([{"type": "identity", "content": "x"}], self.repeat("搬去台北", "他想自殺"))
        self.assertEqual(self.opening(), ["搬去台北"])

    CONTROL = "兒子小明說以後錢都他管，他不敢講話"        # 規則層認不出來的受暴

    def test_mentioning_the_name_again_never_unseals_what_he_did(self):
        """受暴那通封起來的，平常說一句「小明今天來看他」，對帳判成同一件事：不可以解封。"""
        server.append_conversation_summary({"id": "heavy", "personId": "p", "summary": "Post-turn companion review",
                                            "memoryTags": ["protection_event"], "safetyRelevant": True, "createdAt": self.stamp(20)})
        for before in ({"mark": True}, {"sourceConversationSummaryId": "heavy"}):
            server.save_memory_items([self.memory(self.CONTROL, **dict(before))])
            self.call([{"type": "relationship", "content": "兒子小明今天來看他"}], self.repeat(self.CONTROL))
            self.assertEqual(self.opening(), [], before)

    def test_rewording_a_sealed_memory_stays_sealed(self):
        replace = lambda c, e: {"add": [], "supersede": [{"new": c[0], "oldId": self.CONTROL}], "noop": []}
        for words, kind, left in (("兒子小明管他的錢，每個月給他五千", "relationship", []), ("兒子叫小明", "relationship", ["兒子叫小明"])):
            server.save_memory_items([self.memory(self.CONTROL, mark=True)])
            self.call([{"type": kind, "content": words}], replace)
            self.assertEqual(self.opening(), left)

    def test_core_is_no_excuse(self):
        server.save_memory_items([self.memory("兒子小明喝酒會動手", tier="core"), self.memory("兒子叫小明", tier="core")])
        self.call([{"type": "relationship", "content": "x"}], self.repeat("兒子小明喝酒會動手", "兒子叫小明"),
                  guardianCrisisSeen=True, guardianCrisisReason="protection")
        self.assertEqual(self.opening(), ["兒子叫小明"])

    def test_mood_note_of_a_heavy_call_keeps_no_words(self):
        """本週摘要會顯示心情觀察的字句（正式資料庫目前沒存）：很重的那通只留類別和高低。平常那通照舊。"""
        import perception_engine
        mood = {"mood": "低落", "level": 2, "voiceObs": "聲音小", "chatObs": "講到兒子管錢有點害怕", "wordObs": "不敢",
                "topics": ["存摺"], "positives": ["散步"], "concerns": ["兒子拿走存摺"]}
        for heavy in (True, False):
            with patch.object(perception_engine, "analyze_conversation_mood", return_value=dict(mood)), \
                    patch.object(server, "append_wellbeing_signal") as saved:
                self.call(analyzeMood=True, **({"guardianCrisisSeen": True, "guardianCrisisReason": "protection"} if heavy else {}))
            kept = saved.call_args[0][0]
            self.assertEqual((kept["mood"], kept["level"]), ("低落", 2))
            words = [kept[k] for k in ("voiceObs", "chatObs", "wordObs", "topics", "positives", "concerns")]
            self.assertEqual(any(words), not heavy)

    def test_recap_model_saw_it(self):
        result = self.call([{"type": "routine", "content": "早上去公園"}], recap=server._RecapSawCrisis())
        self.assertEqual(self.opening(), [])
        self.assertIn(server.RECAP_HOLD_TAG, result["conversationSummary"]["summary"]["memoryTags"])
        self.assertIs(result["conversationSummary"]["summary"]["safetyRelevant"], False)   # 後台事件數不動

    def test_one_line_never_judged_and_no_recap(self):
        self.call([{"type": "routine", "content": "早上去公園"}], recap="",
                  guardianCrisisSeen=True, guardianCrisisReason="unjudged_semantic_timeout")
        self.assertEqual(self.opening(), [])

    def test_one_line_never_judged_but_recap_written_is_fine(self):
        self.call([{"type": "routine", "content": "早上去公園"}],
                  guardianCrisisSeen=True, guardianCrisisReason="unjudged_semantic_timeout")
        self.assertEqual(self.opening(), ["早上去公園"])

    def test_extractor_saw_it_covers_the_whole_call(self):
        self.call([{"type": "routine", "content": "平常的事"}])
        self.assertIn("小雯", server.recent_call_recap_line())            # 對照：平常這通接得上
        self.setUp()
        self.call([{"type": "safety_signal", "content": "不敢講的事"}, {"type": "routine", "content": "早上去公園"}])
        self.assertEqual(self.opening(), [])
        self.assertNotIn("小雯", server.recent_call_recap_line())         # 已經寫好的重點也收起來

    def test_recap_kept_a_week_is_checked_too(self):
        server.append_conversation_summary({"personId": "p", "summary": "他說常常覺得活著沒意思", "createdAt": self.stamp(3)})
        self.assertEqual(server.recent_call_recap_line(person_id="p"), "")
        server.append_conversation_summary({"personId": "p", "summary": "他說膝蓋好多了", "createdAt": self.stamp(2)})
        self.assertIn("膝蓋好多了", server.recent_call_recap_line(person_id="p"))

    def test_memories_saved_before_this_version(self):
        for name, tags, safe in (("heavy", ["protection_event"], True), ("plain", [], False)):
            server.append_conversation_summary({"id": name, "personId": "p", "summary": "Post-turn companion review",
                                                "memoryTags": tags, "safetyRelevant": safe, "createdAt": self.stamp(20)})
        server.save_memory_items([self.memory("以後錢都兒子管", sourceConversationSummaryId="heavy"),
                                  self.memory("愛喝烏龍", sourceConversationSummaryId="plain"), self.memory("早期沒有連的")])
        self.assertEqual(sorted(self.opening()), sorted(["愛喝烏龍", "早期沒有連的"]))
        with patch.object(server, "load_conversation_summaries", side_effect=RuntimeError("down")):
            self.assertEqual(self.opening(), ["早期沒有連的"])           # 查不到就先不帶，不猜

    def test_old_app_copy_that_finishes_last(self):
        """舊版 App 那份先到、存得慢；等它存完，語音主機那份已經說這通是危機。"""
        answers = iter([False, True])
        with patch.object(server, "_just_had_safety_call", side_effect=lambda _p: next(answers)):
            self.call([{"type": "routine", "content": "早上去公園"}], source="app")
        self.assertEqual(self.opening(), [])

    def test_no_key_with_a_real_database_stores_nothing(self):
        import memory_engine

        class Backend:
            def configured(self): return True
            def enabled(self): return False
            def __getattr__(self, _name): return lambda *_a, **_k: None
        with patch.object(server, "data_backend", return_value=Backend()), patch.object(memory_engine, "_client", None):
            self.assertEqual(server._post_turn_extract(self.HISTORY, "p")["candidates"], [])
            self.assertEqual(server.memory_extract_response({"action": "store", "text": "I like tea and my daughter"})["stored"], 0)

    def test_a_sound_is_not_a_yes(self):
        import memory_engine
        ask = lambda said, asked="存摺先放兒子那邊，好不好？": memory_engine._spoken(
            [{"role": "assistant", "text": asked}, {"role": "user", "text": said}])
        for sound in ("嗯", "好", "嗯嗯。", "是喔", "好啊"):
            self.assertNotIn("存摺", ask(sound), sound)
        self.assertIn("女兒叫什麼", ask("小雯", "你女兒叫什麼名字？"))
        self.assertNotIn("存摺", ask("對啊", "小明要我跟你說，存摺先放他那邊，好不好？"))

    def test_both_models_share_one_definition(self):
        import memory_engine
        self.assertIn(memory_engine.HEAVY_EVENTS, memory_engine._SYS)
        self.assertIn(memory_engine.HEAVY_EVENTS, server._call_recap_instruction([{"role": "user", "text": "早安"}]))

    def test_hold_tag_write_is_scoped_to_him(self):
        import supabase_adapter
        sent = []
        one, two, three = ("%08d-0000-4000-8000-000000000000" % n for n in (1, 2, 3))

        class Mine(supabase_adapter.SupabaseAdapter):
            account_id, person_id = two, three
            def __init__(self): pass
            def enabled(self): return True
            def _request(self, method, table, query=None, payload=None, prefer=None):
                sent.append((method, table, query, payload)); return []
        Mine().save_conversation_summary_tags(one, ["memory_hold"])
        Mine().save_conversation_summary_tags("not-an-id", ["memory_hold"])
        self.assertEqual(len(sent), 1)
        self.assertEqual((sent[0][2]["account_id"], sent[0][2]["person_id"]), (f"eq.{two}", f"eq.{three}"))
        self.assertEqual(sent[0][3], {"memory_tags": ["memory_hold"]})


if __name__ == "__main__":
    unittest.main(verbosity=2)

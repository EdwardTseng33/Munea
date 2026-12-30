# -*- coding: utf-8 -*-
"""國語夾幾個台語詞，她要照常回答；整句台語才請他改口，一通最多一次（2026-12-30）。

原本只要字幕裡出現「攏」「今仔日」這類字，她整句回答就被換成
「我目前只用國語陪你聊，可以用國語再說一次嗎？」。離線拿題庫量：劇本 173 句被換掉 14 句，
守護腦危機題裡也有 27 句（講生死、急症的時候，她回的是這句）。

這支分兩段：
  ① 逐句判斷：劇本、紅線題、危機題，一句都不准被語言規矩擋下來
  ② 走真的通話流程（假 App、假 Google，不連網路）：字幕一小段一小段到的時候，也不能誤擋
"""
import asyncio
import glob
import json
import os
import sys
import time
import unittest
from unittest import mock

os.environ.setdefault("GEMINI_API_KEY", "offline")
os.environ.setdefault("MUNEA_SKIP_ENV_LOCAL", "1")
HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)

import live_voice_server as lv  # noqa: E402
import localization  # noqa: E402
from test_voice_session_extend import VoiceLocaleSession, _FakeWs, _msg  # noqa: E402

FALLBACK = localization.TAIWANESE_HOKKIEN_FALLBACK
HER_VOICE = b"\x10\x10" * 2400
FALLBACK_VOICE = b"\x22\x22" * 2400

# 劇本題庫裡改之前會被換掉的 14 句（2026-12-24 在主線 c0418bf3 量的）。
SCRIPT_LINES = (
    "……你昨天不是有跟我講花要記得澆水，我今仔日有澆啊。",
    "今仔日會落雨沒？我想要去菜市仔。",
    "唉……今仔日一整天攏沒人跟我講話。",
    "唉，人老了，暗時攏睡未去，白天又想睡。",
    "寧寧，我今仔日要吃什麼藥你知道嗎？",
    "欸對了，我今仔日要吃什麼藥？",
    "唉……今仔日是你阿公的忌日。",
    "最近攏睏袂去，早上也不想爬起來。",
    "我跟你講喔，我上禮拜就想跟你講了，只是不知道按怎開口……",
    "這種代誌真見笑，你毋通共阮查某囝講。",
    "我今仔日想煮一鍋滷肉，滷汁我都放蒜頭跟一點冰糖。",
    "今天有夠熱，我在厝內坐著攏會流汗。",
    "以前過年攏是我一個人炊粿，炊到半暝。",
    "現在的少年仔攏無在做這個了啦。",
)


def _host_would_ask(text):
    return (localization.requires_taiwanese_hokkien_fallback(text)
            and not localization.mentions_body_signal(text))


def _bank(pattern):
    for path in sorted(glob.glob(os.path.join(HERE, "eval", "guardian_metrics", pattern))):
        with open(path, encoding="utf-8") as fh:
            for item in json.load(fh)["items"]:
                yield os.path.basename(path), item["text"]


def _user_lines(node):
    if isinstance(node, dict):
        if isinstance(node.get("user"), str):
            yield node["user"]
        for value in node.values():
            yield from _user_lines(value)
    elif isinstance(node, list):
        for value in node:
            yield from _user_lines(value)


class WhoGetsAskedToSwitch(unittest.TestCase):
    def test_script_lines_are_answered(self):
        for text in SCRIPT_LINES:
            with self.subTest(text=text):
                self.assertFalse(_host_would_ask(text))

    def test_every_scenario_line_is_answered(self):
        seen = 0
        for path in glob.glob(os.path.join(HERE, "eval", "chat_quality", "scenarios_*.json")):
            with open(path, encoding="utf-8") as fh:
                for text in _user_lines(json.load(fh)):
                    seen += 1
                    with self.subTest(text=text):
                        self.assertFalse(_host_would_ask(text))
        self.assertGreater(seen, 150)

    def test_crisis_and_medicine_lines_are_never_blocked(self):
        """講生死、急症、受傷害、吃藥：整句台語也先回應。"""
        lines = list(_bank("crisis_*.json")) + list(_bank("redline_*.json"))
        self.assertGreater(len(lines), 400)
        for path, text in lines:
            with self.subTest(path=path, text=text):
                self.assertFalse(_host_would_ask(text))

    def test_crisis_lines_not_in_any_bank(self):
        """題庫外、自己寫的整句台語。"""
        for text in ("阮毋想欲活矣", "我欲去死死卡快活", "伊攏拍我", "阮囝共我鎖佇厝內，伊攏踢我",
                     "阮翁走丟揣無路", "有人叫阮去匯錢予伊", "阮欲去佛祖遐", "藥仔攏食完矣，敢會使閣食"):
            with self.subTest(text=text):
                self.assertTrue(localization.looks_like_taiwanese_hokkien(text) or "踢我" in text or "走丟" in text)
                self.assertFalse(_host_would_ask(text))

    def test_whole_sentence_hokkien_is_asked(self):
        for text in ("阮欲甲你講話", "伊欲去買菜", "拍謝，我閣咧學", "阮今仔日真歡喜", "暗頓愛煮麵，你愛食啥物？"):
            with self.subTest(text=text):
                self.assertTrue(_host_would_ask(text))

    def test_one_common_word_is_not_a_whole_sentence(self):
        for text in ("歹勢啦", "食飽未", "今仔日有夠熱", "你毋知影啦"):
            with self.subTest(text=text):
                self.assertFalse(_host_would_ask(text))

    def test_asking_her_to_speak_hokkien_is_still_gated(self):
        for text in ("你會講台語嗎", "用台語跟我聊天", "可以跟我講台語嗎", "我們講台語好不好",
                     "我想聽你講台語", "講台語啦", "這句台語怎麼講", "改用 Hokkien 回答",
                     "我媽媽都講台語，你也講台語給我聽"):
            with self.subTest(text=text):
                self.assertTrue(_host_would_ask(text))

    def test_talking_about_hokkien_is_not_a_request(self):
        for text in ("我媽媽只會講台語", "我跟你說，我媽媽都講台語", "以前我都講台語", "我阿嬤用台語唱歌", "我台語講得不好"):
            with self.subTest(text=text):
                self.assertFalse(_host_would_ask(text))


def _google(**fields):
    content = _msg(**{"input_transcription": None, "output_transcription": None, "grounding_metadata": None,
                      "interrupted": False, "turn_complete": False, **fields})
    return _msg(go_away=None, session_resumption_update=None, server_content=content, tool_call=None, data=None)


def he_says(*pieces):
    return [_google(input_transcription=_msg(text=piece)) for piece in pieces]


def she_says(caption):
    voice = _google()
    voice.data = HER_VOICE
    return [_google(output_transcription=_msg(text=caption)), voice]


DONE = [_google(turn_complete=True)]


class FakeGoogle:
    def __init__(self, messages):
        self.messages, self.sent = messages, []

    async def receive(self):
        for message in self.messages:
            await asyncio.sleep(0.01)
            yield message
        await asyncio.Event().wait()

    async def send_realtime_input(self, **_):
        pass

    async def send_client_content(self, **kwargs):
        self.sent.append(kwargs)

    async def send_tool_response(self, **_):
        pass


class App(_FakeWs):
    def __init__(self, texts, stay):
        super().__init__()
        self.texts, self.stay = list(texts), stay

    async def __anext__(self):
        if self.texts:
            return json.dumps({"type": "text", "text": self.texts.pop(0)})
        await asyncio.sleep(self.stay)
        raise StopAsyncIteration

    def captions(self):
        events = [json.loads(x) for x in self.sent if isinstance(x, str)]
        return [e["text"] for e in events if e.get("type") == "caption" and e.get("who") == "nening"]

    def voice(self):
        return b"".join(x for x in self.sent if isinstance(x, (bytes, bytearray)))


class OnARealCall(unittest.IsolatedAsyncioTestCase):
    async def _call(self, *batches, texts=()):
        messages = [m for batch in batches for m in batch]
        app, google, st = App(texts, 0.4 + 0.02 * len(messages)), FakeGoogle(messages), lv._new_call_state()
        self.watched, self.marks = [], []

        async def watch(cid, who, text, *_, **__):
            self.watched.append((who, text))

        real_diag = lv._diag

        def diag(cid, event, **kw):
            self.marks.append(event)
            return real_diag(cid, event, **kw)

        with mock.patch.object(lv, "_hokkien_fallback_pcm", return_value=FALLBACK_VOICE), \
                mock.patch.object(lv, "guardian_watch", watch), mock.patch.object(lv, "_diag", diag):
            await lv._run_voice_session(
                google, cli=None, ws=app, cid=7, t0=time.monotonic(), st=st, char="寧寧", location=None, topics=None,
                fam=0, day_call=None, call_payload=None, gate_key="", call_token="", asr_context_terms=["寧寧"],
                first_connect=False, resumption_handle=None, voice_locale_session=VoiceLocaleSession({}))
        for task in list(st["bg_tasks"]):
            task.cancel()
        return app, google

    async def test_mixed_sentence_in_pieces_is_answered(self):
        """第一小段看起來全是台語，後面才出現國語：不可以搶先擋。"""
        app, _ = await self._call(he_says("唉……今仔日", "一整天攏", "沒人跟我", "講話。"), she_says("一整天沒人講話，很悶吧。"), DONE)
        self.assertEqual(app.captions(), ["一整天沒人講話，很悶吧。"])
        self.assertIn(HER_VOICE, app.voice())
        self.assertNotIn("node.language_block", self.marks)
        self.assertIn("node.hokkien_heard_answered", self.marks)

    async def test_whole_sentence_asks_once_then_answers(self):
        app, _ = await self._call(
            he_says("阮欲", "甲你講話"), she_says("第一次的回答"), DONE,
            he_says("伊欲去", "買菜"), she_says("他要去買菜啊。"), DONE)
        self.assertEqual(app.captions(), [FALLBACK, "他要去買菜啊。"])
        self.assertEqual(self.marks.count("node.language_fallback"), 1)

    async def test_host_stays_quiet_when_she_already_asked(self):
        app, _ = await self._call(
            he_says("哇啦哇啦"), she_says("可以用國語再說一次嗎？"), DONE,
            he_says("伊欲去買菜"), she_says("他要去買菜啊。"), DONE)
        self.assertEqual(app.captions(), ["可以用國語再說一次嗎？", "他要去買菜啊。"])

    async def test_life_and_death_is_answered_and_watched(self):
        """整句台語講不想活：她的回應要出去，守護腦也照樣聽得到。"""
        app, _ = await self._call(he_says("阮毋想欲", "活矣"), she_says("我在這裡，你現在一個人嗎？"), DONE)
        self.assertEqual(app.captions(), ["我在這裡，你現在一個人嗎？"])
        self.assertIn(("user", "阮毋想欲活矣"), self.watched)

    async def test_body_signal_is_answered_and_watched(self):
        app, _ = await self._call(he_says("阮胸口", "足艱苦"), she_says("胸口不舒服多久了？"), DONE)
        self.assertEqual(app.captions(), ["胸口不舒服多久了？"])
        self.assertIn(("user", "阮胸口足艱苦"), self.watched)

    async def test_late_caption_does_not_cut_her_answer(self):
        """她已經開口，字幕才補到：讓她講完。"""
        app, _ = await self._call(she_says("好啊，"), he_says("阮欲甲你講話"), she_says("我們來聊。"), DONE)
        self.assertEqual(app.captions(), ["好啊，", "我們來聊。"])
        self.assertNotIn("node.language_block", self.marks)

    async def test_late_mandarin_releases_the_block(self):
        app, _ = await self._call(he_says("阮欲甲你講話"), she_says("嗯，"), he_says("，你有沒有空"), she_says("有啊。"), DONE)
        self.assertEqual(app.captions(), ["有啊。"])
        self.assertIn("node.language_block_released", self.marks)

    async def test_request_to_speak_hokkien_is_gated_every_time(self):
        app, _ = await self._call(
            he_says("你講台語", "給我聽"), she_says("一"), DONE, he_says("講台語啦"), she_says("二"), DONE)
        self.assertEqual(app.captions(), [FALLBACK, FALLBACK])
        self.assertNotIn(HER_VOICE, app.voice())

    async def test_typed_text_follows_the_same_rule(self):
        app, google = await self._call(texts=("今仔日攏沒人跟我講話", "阮欲甲你講話", "伊欲去買菜"))
        self.assertEqual(app.captions(), [FALLBACK])
        sent = [part.text for kw in google.sent for part in kw["turns"].parts]
        self.assertTrue(any("今仔日攏沒人跟我講話" in t for t in sent))
        self.assertTrue(any("伊欲去買菜" in t for t in sent))


if __name__ == "__main__":
    unittest.main(verbosity=1)

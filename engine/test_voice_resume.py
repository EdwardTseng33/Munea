# -*- coding: utf-8 -*-
"""喊錯插話時，她要把話接著講完；真的有人插話時，舊的話一個字都不能再冒出來。

假的 App、假的 Google 走真的通話流程，不連網路、不花額度。
"""
import array
import asyncio
import json
import os
import sys
import unittest
from unittest import mock

os.environ.setdefault("GEMINI_API_KEY", "offline")
os.environ.setdefault("MUNEA_SKIP_ENV_LOCAL", "1")
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import voice_resume  # noqa: E402
import test_voice_turn_handoff as handoff  # noqa: E402  （只借工具；直接匯入類別會把那邊的測試再跑一次）
from test_voice_turn_handoff import BARGE_IN, LOUD, SOFT, FakeGoogle, _msg, google_says, he_was_heard, mic  # noqa: E402

S = 24000                       # 她的聲音一秒幾個取樣


def tone(level, seconds):
    n = int(S * seconds) // 2
    return array.array("h", [level, -level] * n).tobytes()


def pcm_msg(data):
    return _msg(go_away=None, session_resumption_update=None, server_content=None, tool_call=None, data=data)


# 三句話、中間各停 0.3 秒；用音量當記號，看得出播到哪一句
SENTENCES = tone(3000, 1.5) + tone(0, .3) + tone(4000, 1.5) + tone(0, .3) + tone(5000, 1.5)


def heard_on_phone(app):
    """手機照 1.0.80 的規矩，插話之後實際會播的聲音。"""
    dropping, after, out = False, False, b""
    for item in app.sent:
        if isinstance(item, bytes):
            out += item if after and not dropping else b""
            continue
        e = json.loads(item)
        if e["type"] == "interrupted" or (e["type"] == "barge_in_ack" and e["accepted"]):
            dropping, after = True, True
        elif e["type"] == "turn_complete":
            dropping = False
    return out


def levels(pcm):
    """聽到的是哪幾段、照什麼順序。只看大小：前面墊的安靜差一格取樣，正負號就整個相反（雲端機器 1/2 就這樣紅過）。"""
    out = []
    for v in map(abs, array.array("h", pcm)):
        if v and (not out or out[-1] != v):
            out.append(v)
    return out


class CarryOn(unittest.IsolatedAsyncioTestCase):
    _call = handoff.TurnHandoff._call

    async def _run(self, script, after):
        # 送出 3 秒後喊插話：扣掉手機起播的緩衝，大概播到第二句中間
        app, st = await self._call(FakeGoogle(script), [(3.0, "{}")] + BARGE_IN + after)
        return app, st, heard_on_phone(app)

    async def test_whole_sentence_was_already_sent(self):
        app, _, pcm = await self._run([(0, pcm_msg(SENTENCES)), (.1, google_says(turn_complete=True))], mic(SOFT, 2.6))
        self.assertEqual(levels(pcm), [4000, 5000], "要從被打斷的那一句開頭接，不是整段重講")
        self.assertGreater(len(pcm) / 2 / S, 3.2)
        self.assertEqual(app.events()[-1]["type"], "turn_complete", "接完要收尾，輪到他講")

    async def test_rest_was_still_coming(self):
        at = lambda seconds: int(S * seconds) * 2
        app, st, pcm = await self._run([
            (0, pcm_msg(SENTENCES[:at(1.8)])), (2.0, pcm_msg(SENTENCES[at(1.8):at(2.6)])),
            (3.2, pcm_msg(SENTENCES[at(2.6):at(4.0)])), (5.6, pcm_msg(SENTENCES[at(4.0):])),
            (5.8, google_says(turn_complete=True))], mic(SOFT, 3.2))
        self.assertEqual(levels(pcm), [4000, 5000], "照順序接上，不能有一段播兩次")
        self.assertAlmostEqual(pcm.count(array.array("h", [5000]).tobytes()) * 2 / S, 1.5, delta=.05)
        self.assertFalse(st["client_barge_in"])

    async def test_he_really_spoke(self):
        """聽到他講話：舊的話不能再冒出來，新的回答要播。"""
        _, _, pcm = await self._run([
            (0, pcm_msg(SENTENCES)), (.1, google_says(turn_complete=True)),
            (4.3, he_was_heard("等一下")), (4.4, pcm_msg(tone(7000, 1)))], mic(LOUD, .3) + mic(SOFT, 2.8))
        self.assertEqual(levels(pcm), [7000])

    async def test_google_says_interrupted(self):
        _, _, pcm = await self._run([
            (0, pcm_msg(SENTENCES)), (3.2, google_says(interrupted=True)), (3.2, google_says(turn_complete=True))],
            mic(SOFT, 2.6))
        self.assertEqual(levels(pcm), [])

    async def test_old_app_sends_quiet_late(self):
        """1.0.80 停播後 1.8 秒才又送小聲的聲音：Google 要 3 秒多才說得出他講了什麼，不能搶在那之前接話。"""
        _, _, pcm = await self._run([
            (0, pcm_msg(SENTENCES)), (.1, google_says(turn_complete=True)), (5.8, he_was_heard("等一下"))],
            [(2.0, SOFT)] + mic(SOFT, 1.9))
        self.assertEqual(levels(pcm), [])

    async def test_noise_never_stops(self):
        with mock.patch.object(voice_resume, "GIVE_UP_S", 2.4):
            _, st, pcm = await self._run([(0, pcm_msg(SENTENCES)), (.1, google_says(turn_complete=True))], mic(LOUD, 2.8))
        self.assertEqual(levels(pcm), [])
        self.assertFalse(st["voice_resume"].waiting)

    async def test_family_message_is_not_resumed(self):
        """正在轉達家人的話：App 會留到下一通重講，這裡不接，免得講兩次。"""
        app_steps = [(3.0, "{}")] + BARGE_IN + mic(SOFT, 2.6)
        google = FakeGoogle([(0, pcm_msg(SENTENCES))])
        with mock.patch("live_voice_server._new_call_state", side_effect=self._state_with_relay):
            app, _ = await self._call(google, app_steps)
        self.assertEqual(levels(heard_on_phone(app)), [])

    _real_state = staticmethod(__import__("live_voice_server")._new_call_state)

    def _state_with_relay(self):
        return {**self._real_state(), "relay_greet_id": "r1"}

    async def test_switch_off(self):
        with mock.patch.dict(os.environ, {"MUNEA_VOICE_RESUME": "0"}):
            _, _, pcm = await self._run([(0, pcm_msg(SENTENCES)), (.1, google_says(turn_complete=True))], mic(SOFT, 2.6))
        self.assertEqual(levels(pcm), [])


class Cutting(unittest.TestCase):
    def test_starts_after_the_last_pause(self):
        cut = int(S * 2.5) * 2
        self.assertAlmostEqual(voice_resume.phrase_start(SENTENCES, cut) / 2 / S, 1.8, delta=.05)

    def test_no_pause_nearby_starts_at_the_cut(self):
        pcm = tone(3000, 10)
        self.assertEqual(voice_resume.phrase_start(pcm, S * 2 * 8), S * 2 * 8)

    def test_first_sentence_starts_over(self):
        self.assertEqual(voice_resume.phrase_start(SENTENCES, S * 2), 0)

    def test_only_a_tail_left_is_dropped(self):
        r = voice_resume.VoiceResume()
        r.sent(tone(3000, 2)); r.turn_done()
        self.assertTrue(r.stopped(10.0, 10.3))
        self.assertEqual(r.take()[0], b"")

    def test_only_once_per_turn(self):
        r = voice_resume.VoiceResume()
        r.sent(tone(3000, 4)); r.turn_done()
        self.assertTrue(r.stopped(10.0, 13.0))
        rest, _ = r.take()
        r.sent(rest)
        self.assertFalse(r.stopped(20.0, 23.0))
        r.turn_done(); r.sent(tone(3000, 4))
        self.assertTrue(r.stopped(30.0, 33.0))


if __name__ == "__main__":
    unittest.main()

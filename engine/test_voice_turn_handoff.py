# -*- coding: utf-8 -*-
"""輪到他講的時候，主機有沒有讓路（2026-12-28 語音體檢）。

正式線紀錄抓到三件事：
1. 他插話後馬上停下來，她隔 3.4～4.7 秒才接（平常 1.1 秒）。原因是「他安靜了」沒送到 Google：
   App 停播後 1.8 秒不上傳小聲的聲音，主機在她出聲後 2.5 秒內也把小聲的丟掉。
2. 他先開口、她已經在回答，主機又叫她打招呼，把她自己切斷。

3. 她整句已經送完、手機還在播的時候插話：手機等不到「這輪結束」，把她下一句整句丟掉（30 次插話中 10 次）。

這裡用假的 App 和假的 Google 走真的通話流程，不連網路、不花額度。
假的 Google 照正式線的設定判斷：收到連續 650 毫秒的安靜，才算他講完。
"""
import array
import asyncio
import json
import os
import sys
import time
import unittest

os.environ.setdefault("GEMINI_API_KEY", "offline")
os.environ.setdefault("MUNEA_SKIP_ENV_LOCAL", "1")
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import live_voice_server as lv  # noqa: E402
from voice_echo_guard import frame_rms, his_turn  # noqa: E402
from test_voice_session_extend import VoiceLocaleSession, _FakeWs, _msg  # noqa: E402

FRAME_S = 2048 / 48000.0                      # App 一格麥克風聲音的長度
LOUD = array.array("h", [6000, -6000] * 341).tobytes()
SOFT = array.array("h", [500, -500] * 341).tobytes()   # 房間底噪、句尾輕聲：比回音門檻小


class FakeGoogle:
    """收麥克風聲音、記下幾點收到；她要講的話照 script 的時間送出。"""

    def __init__(self, script=()):
        self.script, self.heard, self.cues = script, [], []

    async def receive(self):
        start = time.monotonic()
        for at, message in self.script:
            await asyncio.sleep(max(0.0, start + at - time.monotonic()))
            yield message
        await asyncio.Event().wait()

    async def send_realtime_input(self, audio=None, **_):
        if audio is not None:
            self.heard.append((time.monotonic(), bytes(audio.data)))

    async def send_client_content(self, **kwargs):
        self.cues.append(kwargs)

    async def send_tool_response(self, **_):
        pass

    def turn_ended_at(self, silence_ms=650):
        """他最後一次出聲之後，收滿 650 毫秒安靜的時間；還沒收滿回 None。"""
        quiet, spoke = 0.0, False
        for at, data in self.heard:
            if frame_rms(data) >= 1500:
                quiet, spoke = 0.0, True
            elif spoke:
                quiet += len(data) / 32.0
                if quiet >= silence_ms:
                    return at
        return None


class App(_FakeWs):
    """照 steps 的時間送東西給主機。step＝(等幾秒, 內容)。"""

    def __init__(self, steps):
        super().__init__()
        self.steps = list(steps)

    async def __anext__(self):
        if not self.steps:
            raise StopAsyncIteration
        wait, message = self.steps.pop(0)
        await asyncio.sleep(wait)
        return message if isinstance(message, (bytes, str)) else json.dumps(message)

    def events(self):
        return [json.loads(x) for x in self.sent if isinstance(x, str)]


def she_says(seconds):
    return _msg(go_away=None, session_resumption_update=None, server_content=None, tool_call=None,
                data=b"\x10\x10" * int(24000 * seconds))


def google_says(**flags):
    content = _msg(input_transcription=None, output_transcription=None, grounding_metadata=None,
                   **{"interrupted": False, "turn_complete": False, **flags})
    return _msg(go_away=None, session_resumption_update=None, server_content=content, tool_call=None, data=None)


def he_was_heard(text):
    content = _msg(input_transcription=_msg(text=text), output_transcription=None, interrupted=False, turn_complete=False)
    return _msg(go_away=None, session_resumption_update=None, server_content=content, tool_call=None, data=None)


def mic(frame, seconds):
    return [(FRAME_S, frame)] * int(round(seconds / FRAME_S))


BARGE_IN = [(0, {"type": "barge_in_start", "sustain_ms": 150, "evidence_frames": 8})] + \
    [(0, LOUD)] * 8 + [(0, {"type": "barge_in", "sustain_ms": 150})]


class TurnHandoff(unittest.IsolatedAsyncioTestCase):
    async def _call(self, google, steps):
        app, st = App(steps), lv._new_call_state()
        await lv._run_voice_session(
            google, cli=None, ws=app, cid=7, t0=time.monotonic(), st=st, char="寧寧", location=None, topics=None, fam=0,
            day_call=None, call_payload=None, gate_key="", call_token="", asr_context_terms=["寧寧"], first_connect=False,
            resumption_handle=None, voice_locale_session=VoiceLocaleSession({}))
        for task in list(st["bg_tasks"]):
            task.cancel()
        return app, st

    def _wait_after_last_voice(self, google):
        last_loud = max(at for at, data in google.heard if frame_rms(data) >= 1500)
        ended = google.turn_ended_at()
        self.assertIsNotNone(ended, "Google 一直沒收到足夠的安靜，會一直等他講完")
        return ended - last_loud

    async def test_short_barge_in_from_the_store_app(self):
        """1.0.80 以前的 App：停播後 1.8 秒完全不上傳，之後才又有底噪。Google 0.1 秒後就回「被打斷、這輪結束」。"""
        google = FakeGoogle([(0, she_says(3)), (0.4, google_says(interrupted=True)), (0.4, google_says(turn_complete=True))])
        await self._call(google, [(0.3, "{}")] + BARGE_IN + [(1.8, SOFT)] + mic(SOFT, 1.2))
        self.assertLess(self._wait_after_last_voice(google), 1.5)

    async def test_old_turn_ending_late_does_not_stop_the_quiet(self):
        """辨識文字先到、舊的那一輪才收尾：安靜還是要補到他講完為止。"""
        google = FakeGoogle([(0, she_says(3)), (0.4, he_was_heard("等一下")),
                             (0.45, google_says(interrupted=True)), (0.45, google_says(turn_complete=True))])
        await self._call(google, [(0.3, "{}")] + BARGE_IN + [(1.8, SOFT)] + mic(SOFT, 1.2))
        self.assertLess(self._wait_after_last_voice(google), 1.5)

    async def test_short_barge_in_when_the_app_keeps_sending(self):
        """新的 App 停播後照樣上傳：主機不補，也不丟掉他的輕聲。"""
        google = FakeGoogle([(0, she_says(3))])
        await self._call(google, [(0.3, "{}")] + BARGE_IN + mic(SOFT, 1.2))
        self.assertLess(self._wait_after_last_voice(google), 1.0)
        self.assertFalse([d for _, d in google.heard if not any(d)], "App 有在送聲音，主機不該再補安靜")

    async def test_pause_inside_the_interruption_is_not_the_end(self):
        """「等一下……我是說明天」：中間停 0.9 秒，不能被當成講完。"""
        google = FakeGoogle([(0, she_says(3))])
        await self._call(google, [(0.3, "{}")] + BARGE_IN + [(0.9, LOUD)] + mic(LOUD, 0.4) + [(0.3, LOUD)])
        self.assertIsNone(google.turn_ended_at())

    async def test_short_answer_right_after_she_finishes(self):
        """她剛講完，他馬上回一聲「好」。"""
        google = FakeGoogle([(0, she_says(0.2))])
        await self._call(google, [(1.1, LOUD)] + mic(LOUD, 0.3) + mic(SOFT, 1.2))
        self.assertLess(self._wait_after_last_voice(google), 1.0)

    async def test_her_own_echo_is_still_blocked(self):
        """他沒開口：她的聲音從喇叭漏回來，照樣擋掉。"""
        google = FakeGoogle([(0, she_says(1))])
        _, st = await self._call(google, [(0.2, SOFT)] + mic(SOFT, 1.5))
        self.assertEqual(google.heard, [])
        self.assertGreater(st["echo_dropped"], 30)

    async def test_no_quiet_is_sent_when_nobody_interrupts(self):
        google = FakeGoogle([(0, she_says(1))])
        await self._call(google, [(1.5, "{}")])
        self.assertEqual(google.heard, [])

    async def _reply_after_barge_in(self, script):
        """回傳手機照 1.0.80 的規矩實際會播的「插話之後的聲音」長度。"""
        google = FakeGoogle(script)
        app, _ = await self._call(google, [(0.6, "{}")] + BARGE_IN + [(1.2, "{}")])
        dropping, after_ack, played = False, False, 0
        for item in app.sent:
            if isinstance(item, bytes):
                played += len(item) if after_ack and not dropping else 0
                continue
            event = json.loads(item)
            if event["type"] == "interrupted" or (event["type"] == "barge_in_ack" and event["accepted"]):
                dropping, after_ack = True, True
            elif event["type"] == "turn_complete":
                dropping = False
        return played

    async def test_reply_is_heard_when_her_sentence_was_already_sent(self):
        """她三秒的話一下就送完，手機還在播；他插話，她的下一句要播得出來。"""
        played = await self._reply_after_barge_in([
            (0, she_says(3)), (0.1, google_says(turn_complete=True)),
            (1.0, he_was_heard("等一下")), (1.1, she_says(1))])
        self.assertEqual(played, len(b"\x10\x10" * 24000))

    async def test_old_sentence_stays_silent_when_it_was_still_coming(self):
        """她那句還沒送完就被插話：剩下的舊聲音不能播，新的那句要播。"""
        played = await self._reply_after_barge_in([
            (0, she_says(3)), (0.9, he_was_heard("等一下")), (0.95, she_says(2)),
            (1.0, google_says(interrupted=True)), (1.0, google_says(turn_complete=True)), (1.1, she_says(1))])
        self.assertEqual(played, len(b"\x10\x10" * 24000))

    async def test_no_greeting_when_she_is_already_answering(self):
        google = FakeGoogle([(0.3, he_was_heard("我想問一下")), (0.5, she_says(1))])
        relay = {"id": "r1", "senderLabel": "女兒", "content": "記得吃飯"}
        app, _ = await self._call(google, [(0, {"type": "greet", "relay": relay}), (1.6, "{}")])
        self.assertEqual(google.cues, [], "又叫她打招呼，會把她正在講的那句切斷")
        self.assertIn({"type": "relay_interrupted", "id": "r1"}, app.events())   # 傳話留到下一通

    async def test_she_still_greets_when_nobody_spoke(self):
        google = FakeGoogle()
        await self._call(google, [(0, {"type": "greet"}), (1.4, "{}")])
        self.assertEqual(len(google.cues), 1)

    def test_whose_turn(self):
        self.assertFalse(his_turn(0.0, 10.0, 12.0))      # 還沒開口
        self.assertFalse(his_turn(11.0, 10.0, 12.0))     # 她的聲音還在播，可能是回音
        self.assertTrue(his_turn(12.5, 10.0, 12.0))      # 播完才開口
        self.assertTrue(his_turn(10.5, 10.0, 0.0))       # 插話成立，她已經停了


if __name__ == "__main__":
    unittest.main()

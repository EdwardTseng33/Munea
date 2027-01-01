#!/usr/bin/env python3
"""語音線什麼時候該關、什麼時候該接著講（2026-12-24 排查）。

全部用假的 Google、假的總機；只有「個資不放網址」那條真的在本機開一條連線。
"""
import asyncio
import base64
import json
import os
import sys
import time
import types as pytypes
import unittest
from unittest.mock import patch
from urllib.parse import urlencode

os.environ.setdefault("GEMINI_API_KEY", "voice-line-test-key")
sys.path.insert(0, os.path.dirname(__file__))

import websockets  # noqa: E402

import live_voice_server as lvs  # noqa: E402
from voice_locale_session import VoiceLocaleSession  # noqa: E402

CALL = {"call_id": "11111111-1111-4111-8111-111111111111", "lease_version": 1}
NS = pytypes.SimpleNamespace


class Ws:
    """假的手機端：messages 送完就一直開著；closed 記下主機什麼時候關線。"""

    def __init__(self, messages=(), state=websockets.State.OPEN):
        self.messages, self.state, self.sent = list(messages), state, []
        self.closed = self.closed_at = None
        self.delay = 0
        self.request = NS(path="/?char=x", headers=None)

    async def send(self, data):
        self.sent.append(data)

    async def close(self, code=1000, reason=""):
        if self.closed is None:
            self.closed, self.closed_at = (code, reason), time.monotonic()

    def __aiter__(self):
        return self

    async def __anext__(self):
        await asyncio.sleep(self.delay)
        if self.messages:
            return self.messages.pop(0)
        await asyncio.Event().wait()


class ProviderFailureClosesFirst(unittest.TestCase):
    def test_line_closes_before_the_slow_wrap_up(self):
        failed_at = []

        class Session:
            async def receive(self):
                await asyncio.sleep(0.05)
                failed_at.append(time.monotonic())
                raise lvs.genai_errors.APIError(1011, {"error": {"message": "internal", "code": 1011}})
                yield  # noqa

        class Connection:
            async def __aenter__(self):
                return Session()

            async def __aexit__(self, *_):
                return False

        client = NS(aio=NS(live=NS(connect=lambda **_: Connection())))
        config = NS(thinking_config=None, realtime_input_config=NS(
            automatic_activity_detection=NS(silence_duration_ms=800)))
        ws = Ws()
        with patch.object(lvs, "_pick_client", lambda: (None, client)), \
                patch.object(lvs, "live_config", lambda *a, **k: config), \
                patch.object(lvs, "_start_health_profile_fetch", lambda *a: None), \
                patch.object(lvs, "_hokkien_fallback_pcm", lambda *a: b""), \
                patch.object(lvs, "_capture_call_turns",
                             lambda st, *a, **k: st.__setitem__("call_turns", [{"role": "user", "text": "hi"}])), \
                patch.object(lvs.server, "_voice_call_memory_enabled", lambda: True), \
                patch.object(lvs, "_brain_memory_config", lambda: ("", "")), \
                patch.object(lvs.server, "persist_voice_call_turns", lambda *a, **k: time.sleep(2)):
            asyncio.run(lvs.handle(ws))
        self.assertIsNotNone(ws.closed, "Google 出錯後主機沒有關線")
        self.assertLess(ws.closed_at - failed_at[0], 1.0, "他對著沒人的線講話")


class SendFailureIsNotAHangUp(unittest.TestCase):
    """往 Google 送聲音時發現那頭關了：手機的線還開著，就不是他掛斷。"""

    def run_session(self, ws, rotating=False):
        class Session:
            async def send_realtime_input(self, **_):
                raise lvs.genai_errors.APIError(1006, {"error": {"message": "closed", "code": 1006}})

            async def receive(self):
                if rotating:
                    yield NS(go_away=NS(time_left="50s"))
                await asyncio.Event().wait()

        ws.delay = 0.05   # 讓換線預告先到，再送聲音
        return asyncio.run(lvs._run_voice_session(
            Session(), cli=None, ws=ws, cid=1, t0=0.0, st=lvs._new_call_state(), char="寧寧", location=None, topics=None,
            fam=0, day_call=None, call_payload=None, gate_key="", call_token="", asr_context_terms=[],
            first_connect=False, resumption_handle="h", voice_locale_session=VoiceLocaleSession({})))

    def test_expected_rotation_continues_the_call(self):
        ended, handle = self.run_session(Ws([b"\x10\x27" * 320]), rotating=True)
        self.assertFalse(ended, "該換線的被當成他掛斷")
        self.assertEqual(handle, "h")

    def test_real_hang_up_still_ends(self):
        ended, _ = self.run_session(
            Ws([b"\x10\x27" * 320], state=websockets.State.CLOSED), rotating=True)
        self.assertTrue(ended)

    def test_unexpected_provider_failure_is_reported_as_failure(self):
        with self.assertRaises(lvs.genai_errors.APIError):
            self.run_session(Ws([b"\x10\x27" * 320]))


class NobodyWaitsForEachOther(unittest.TestCase):
    """接通時一聲雜音，她以為他先開口就不打招呼——兩邊不能就這樣互等下去。"""

    def greetings(self, reply=None, noise_frames=1):
        said = []

        class Session:
            async def send_client_content(self, **kwargs):
                said.append(kwargs["turns"].parts[0].text)

            async def send_realtime_input(self, **_):
                pass

            async def receive(self):
                await asyncio.sleep(0.3)
                if reply:
                    yield reply
                await asyncio.Event().wait()

        ws = Ws([json.dumps({"type": "greet"})] + [b"\x10\x27" * 320] * noise_frames)
        ws.delay = 0.05

        async def scenario():
            call = asyncio.create_task(lvs._run_voice_session(
                Session(), cli=None, ws=ws, cid=1, t0=0.0, st=lvs._new_call_state(), char="寧寧", location=None,
                topics=None, fam=0, day_call=None, call_payload=None, gate_key="", call_token="",
                asr_context_terms=[], first_connect=False, resumption_handle=None,
                voice_locale_session=VoiceLocaleSession({})))
            await asyncio.sleep(2.2)
            call.cancel()
            await asyncio.wait([call])

        with patch.object(lvs, "SILENT_OPENING_QUIET_S", 0.4, create=True), \
                patch.object(lvs, "SILENT_OPENING_MAX_S", 0.8, create=True):
            asyncio.run(scenario())
        return said

    def test_noise_does_not_leave_both_sides_waiting(self):
        self.assertEqual(len(self.greetings()), 1, "他聽不到任何聲音，只會以為壞了")

    def test_constant_background_noise_is_also_rescued(self):
        self.assertEqual(len(self.greetings(noise_frames=60)), 1)

    def test_she_does_not_talk_over_someone_who_really_spoke(self):
        heard = NS(server_content=NS(input_transcription=NS(text="喂"), output_transcription=None,
                                     grounding_metadata=None, interrupted=False, turn_complete=False),
                   data=None, tool_call=None)
        self.assertEqual(self.greetings(reply=heard), [])


class CallStillCounts(unittest.TestCase):
    def ready(self, ws, st, post, wait_s=0.05):
        with patch.object(lvs, "post_internal", post):
            return asyncio.run(lvs._report_voice_ready_after_uplink(
                ws, "t", 0.0, st, CALL, wait_s=wait_s, poll_s=0.01))

    def test_line_without_any_sound_is_closed(self):
        ws = Ws()
        self.assertFalse(self.ready(ws, {"first_mic": False}, lambda *a: {"ok": True}))
        self.assertIsNotNone(ws.closed, "線留著，晚點送聲音就變成沒在算的通話")

    def test_busy_gateway_is_retried_with_the_same_event(self):
        events = []

        def post(*args):
            events.append(args[3]["event_id"])
            if len(events) < 3:
                raise lvs.CallControlError("busy")
            return {"ok": True}

        ws = Ws()
        self.assertTrue(self.ready(ws, {"first_mic": True}, post))
        self.assertEqual((len(events), len(set(events)), ws.closed), (3, 1, None))

    def test_unreachable_gateway_never_cuts_a_call(self):
        """換網路重接也會回報一次就緒；總機剛好忙，早就接通的電話要照常講。"""
        def post(*_):
            raise lvs.CallControlError("down")

        ws = Ws()
        self.assertFalse(self.ready(ws, {"first_mic": True}, post))
        self.assertIsNone(ws.closed)

    def test_gateway_saying_no_closes_the_line(self):
        ws = Ws()
        self.assertFalse(self.ready(ws, {"first_mic": True}, lambda *a: {"ok": False, "reason": "stale_lease"}))
        self.assertIsNotNone(ws.closed)

    def watch(self, answers):
        ws, asked = Ws(), []

        def post(*args):
            asked.append(args[2])
            answer = answers.pop(0) if answers else {"ok": True, "state": "active"}
            if isinstance(answer, Exception):
                raise answer
            return answer

        async def scenario():
            await asyncio.wait([asyncio.create_task(
                lvs._close_when_call_is_over(ws, "t", CALL, every_s=0.01))], timeout=0.3)

        with patch.object(lvs, "post_internal", post):
            asyncio.run(scenario())
        self.assertTrue(all(path == f"/v1/internal/calls/{CALL['call_id']}/state" for path in asked))
        return ws

    def test_line_closes_once_the_gateway_says_it_is_over(self):
        self.assertIsNotNone(self.watch([{"ok": True, "state": "active"}, {"ok": True, "state": "ended"}]).closed)

    def test_not_knowing_never_cuts_a_call(self):
        unknown = [lvs.CallControlError("HTTP 404"), lvs.CallControlError("HTTP 503"), {}]
        self.assertIsNone(self.watch(unknown).closed)

    def test_second_line_for_the_same_call_replaces_the_first(self):
        first, second, other = Ws(), Ws(), Ws()

        async def scenario():
            await lvs._claim_live_call(CALL, first, 1)
            await lvs._claim_live_call({**CALL, "call_id": "2"}, other, 2)
            await lvs._claim_live_call(CALL, second, 3)
            lvs._forget_live_call(CALL, first)      # 舊線收尾不能把新線的登記拿掉
            self.assertIs(lvs._LIVE_CALLS[CALL["call_id"]], second)
            lvs._forget_live_call(CALL, second)
            lvs._forget_live_call({"call_id": "2"}, other)

        asyncio.run(scenario())
        self.assertIsNotNone(first.closed)
        self.assertIsNone(second.closed)
        self.assertIsNone(other.closed)
        self.assertEqual(lvs._LIVE_CALLS, {})


class PersonalDetailsStayOutOfTheAddress(unittest.TestCase):
    def test_real_connection_with_and_without_the_header(self):
        seen = []

        async def handler(ws):
            seen.append((ws.request.path, lvs._params_from_subprotocol(ws)))
            await ws.close()

        async def scenario():
            async with websockets.serve(handler, "127.0.0.1", 0,
                                        select_subprotocol=lvs._select_voice_subprotocol) as srv:
                url = "ws://127.0.0.1:%d/" % srv.sockets[0].getsockname()[1]
                packed = base64.urlsafe_b64encode(
                    urlencode({"user": "王媽媽", "token": "a.b", "cap_rem": "1"}).encode()).decode().rstrip("=")
                async with websockets.connect(url, subprotocols=["munea.v1", packed]) as ws:
                    self.assertEqual(ws.subprotocol, "munea.v1", "沒回這個，瀏覽器會拒絕連線")
                    await ws.wait_closed()
                async with websockets.connect(url + "?user=x") as ws:   # 舊版 App
                    self.assertIsNone(ws.subprotocol)
                    await ws.wait_closed()

        asyncio.run(scenario())
        self.assertEqual(seen[0], ("/", {"user": ["王媽媽"], "token": ["a.b"], "cap_rem": ["1"]}))
        self.assertEqual(seen[1], ("/?user=x", {}))


class SmallGuards(unittest.TestCase):
    def test_unconfirmed_write_is_neither_success_nor_failure(self):
        late = {"status": "error", "error": "app_write_timeout"}
        for locale, unsure in (("zh-TW", "不確定"), ("en", "not sure"), ("ja", "わからない")):
            message = lvs.tool_response_for_model(lvs.write_timeout_fact(late, locale))["message"]
            self.assertIn(unsure, message)
        refused = {"status": "error", "error": "care_question_list_full"}
        self.assertEqual(lvs.write_timeout_fact(refused, "zh-TW"), refused)

    def test_only_our_own_face_hosts(self):
        for url in ("https://abc123-8188.proxy.runpod.net", "https://tw-03.access.glows.ai:26000",
                    "https://someone--munea-flashhead-avatar.modal.run"):
            self.assertTrue(lvs._face_host_allowed(url), url)
        for url in ("http://169.254.169.254/", "https://metadata.google.internal", "https://evil.example",
                    "https://abc123-8188.proxy.runpod.net.evil.example", "http://tw-03.access.glows.ai", ""):
            self.assertFalse(lvs._face_host_allowed(url), url)

    def test_one_message_has_a_size_limit(self):
        self.assertLessEqual(lvs.VOICE_MESSAGE_MAX_BYTES, 1024 * 1024)
        with open(lvs.__file__, encoding="utf-8") as handle:
            self.assertIn("max_size=VOICE_MESSAGE_MAX_BYTES", handle.read())


if __name__ == "__main__":
    unittest.main()

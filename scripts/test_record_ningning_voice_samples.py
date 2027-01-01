"""錄寧寧試聽音檔那支的離線測試：不連網，用假的即時語音連線驗流程。"""
import asyncio
import math
import os
import struct
import sys
import tempfile
import types as pytypes
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import record_ningning_voice_samples as rec  # noqa: E402


def tone(seconds, amp, rate=24000, freq=220):
    n = int(seconds * rate)
    return [int(amp * math.sin(2 * math.pi * freq * i / rate)) for i in range(n)]


class FakeMsg:
    def __init__(self, data=None, text=None, done=False):
        self.data = data
        sc = pytypes.SimpleNamespace(
            output_transcription=pytypes.SimpleNamespace(text=text) if text else None,
            turn_complete=done)
        self.server_content = sc if (text or done) else None


class FakeSession:
    def __init__(self, pcm, heard):
        self.pcm, self.heard = pcm, heard

    async def __aenter__(self):
        return self

    async def __aexit__(self, *a):
        return False

    async def send_client_content(self, **kw):
        self.sent = kw

    async def receive(self):
        half = len(self.pcm) // 2
        yield FakeMsg(data=self.pcm[:half], text=self.heard[: len(self.heard) // 2])
        yield FakeMsg(data=self.pcm[half:], text=self.heard[len(self.heard) // 2:])
        yield FakeMsg(done=True)


class FakeClient:
    def __init__(self, plan):
        self.plan = plan  # voice -> list of (pcm, heard) per attempt
        self.calls = []
        live = pytypes.SimpleNamespace(connect=self._connect)
        self.aio = pytypes.SimpleNamespace(live=live)

    def _connect(self, model, config):
        voice = config.speech_config.voice_config.prebuilt_voice_config.voice_name
        self.calls.append((model, voice, config.speech_config.language_code))
        attempts = self.plan[voice]
        pcm, heard = attempts.pop(0) if len(attempts) > 1 else attempts[0]
        return FakeSession(pcm, heard)


class RecordSamplesTest(unittest.TestCase):
    def test_end_to_end_with_fake_live(self):
        text = rec.DEFAULT_TEXT
        quiet = rec.samples_to_pcm([0] * 24000 + tone(3, 2000) + [0] * 12000)
        loud = rec.samples_to_pcm([0] * 6000 + tone(4, 20000) + [0] * 6000)
        plan = {
            "Despina": [(quiet, text)],
            "Sulafat": [(loud, "嗯我在"), (loud, text)],  # 第一次唸漏，要重錄
            "Gacrux": [(quiet, rec._to_traditional(text))],
        }
        client = FakeClient(plan)
        with tempfile.TemporaryDirectory() as d:
            args = rec.parse_args(["--out", d, "--voices", "Despina", "Sulafat", "Gacrux"])
            rows = asyncio.run(rec.main_async(args, client=client))
            self.assertEqual([r["voice"] for r in rows], ["Despina", "Sulafat", "Gacrux"])
            self.assertEqual(rows[1]["attempt"], 2)
            for r in rows:
                self.assertGreaterEqual(r["similarity"], rec.MIN_SIMILARITY)
                rate, ch, samples = rec.read_wav(os.path.join(d, r["file"]))
                self.assertEqual((rate, ch), (24000, 1))
                self.assertAlmostEqual(rec.rms_dbfs(samples), rec.TARGET_RMS_DBFS, delta=0.5)
                self.assertLessEqual(rec.peak_dbfs(samples), rec.PEAK_CEILING_DBFS + 0.1)
            # 頭尾靜音被去掉：quiet 原本 4.5 秒，只剩 3 秒＋前後各 0.15 秒
            self.assertAlmostEqual(rows[0]["seconds"], 3.3, delta=0.05)
            self.assertTrue(os.path.exists(os.path.join(d, "量測.md")))
        self.assertTrue(all(c[0] == "gemini-4-live" for c in client.calls))
        self.assertTrue(all(c[2] == client.calls[0][2] for c in client.calls))

    def test_system_instruction_has_persona_and_tone(self):
        s = rec.build_system_instruction()
        self.assertIn("你是寧寧", s)
        self.assertIn("尾音下收", s)
        self.assertIn("一字不差", s)

    def test_key_never_needs_printing(self):
        with tempfile.NamedTemporaryFile("w", delete=False, suffix=".env") as f:
            f.write("OTHER=1\nGEMINI_API_KEYS=k1, k2\n")
        try:
            self.assertEqual(rec.read_api_key(f.name, environ={}), "k1")
        finally:
            os.unlink(f.name)
        self.assertEqual(rec.read_api_key(None, environ={"GEMINI_API_KEY": "k9"}), "k9")
        self.assertEqual(rec.read_api_key(None, environ={}), "")

    def test_similarity_handles_simplified_and_punctuation(self):
        self.assertGreater(rec.transcript_similarity("記得吃藥喔。", "记得吃药哦"), 0.7)
        self.assertEqual(rec.transcript_similarity("記得", ""), 0.0)


if __name__ == "__main__":
    unittest.main()

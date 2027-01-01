# -*- coding: utf-8 -*-
"""講話那條線死了，主機要很快發現（2026-12-29 真機：上行死掉 26 秒才斷）。

用真的連線走主機的 main()，不連 Google、不花額度。時間縮成十分之一跑。
"""
import asyncio
import base64
import os
import socket
import sys
import time
import unittest

os.environ.setdefault("GEMINI_API_KEY", "offline")
os.environ.setdefault("MUNEA_SKIP_ENV_LOCAL", "1")
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import live_voice_server as lv  # noqa: E402

EVERY, WITHIN = lv.LINE_CHECK_EVERY_S, lv.LINE_ANSWER_WITHIN_S
FAST = 10
SLACK = 0.6   # 電腦忙的時候多等一點；換成真實時間是 6 秒


class DeadLine(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.ended = asyncio.get_running_loop().create_future()

        async def handle(ws):
            try:
                async for _ in ws:
                    pass
            except lv.websockets.ConnectionClosed:
                pass
            if not self.ended.done():
                self.ended.set_result(lv._line_end(ws))

        with socket.socket() as s:
            s.bind(("127.0.0.1", 0))
            self.port = s.getsockname()[1]
        saved = {k: os.environ.get(k) for k in ("PORT", "LIVE_VOICE_HOST")}
        old_handle = lv.handle
        os.environ.update(PORT=str(self.port), LIVE_VOICE_HOST="127.0.0.1")
        lv.handle, lv.LINE_CHECK_EVERY_S, lv.LINE_ANSWER_WITHIN_S = handle, EVERY / FAST, WITHIN / FAST

        def restore():
            lv.handle, lv.LINE_CHECK_EVERY_S, lv.LINE_ANSWER_WITHIN_S = old_handle, EVERY, WITHIN
            for k, v in saved.items():
                os.environ.pop(k, None) if v is None else os.environ.__setitem__(k, v)

        self.addCleanup(restore)
        self.host = asyncio.create_task(lv.main())
        for _ in range(100):
            try:
                self.reader, self.writer = await asyncio.open_connection("127.0.0.1", self.port)
                break
            except OSError:
                await asyncio.sleep(0.05)
        key = base64.b64encode(os.urandom(16)).decode()
        self.writer.write((f"GET / HTTP/1.1\r\nHost: 127.0.0.1:{self.port}\r\nUpgrade: websocket\r\n"
                           f"Connection: Upgrade\r\nSec-WebSocket-Key: {key}\r\n"
                           "Sec-WebSocket-Version: 13\r\n\r\n").encode())
        self.assertIn(b" 101 ", await self.reader.readuntil(b"\r\n\r\n"))
        self.opened = time.monotonic()

    async def asyncTearDown(self):
        self.writer.close()
        self.host.cancel()
        await asyncio.gather(self.host, return_exceptions=True)

    def send(self, opcode, payload=b""):
        """手機送出的一則短訊息（一定要加遮罩，這裡用全 0）。"""
        self.writer.write(bytes([0x80 | opcode, 0x80 | len(payload)]) + b"\0" * 4 + payload)

    async def how_it_ended(self, within):
        """主機說結束後，中間那一站（正式機是 Google 入口）會把線放掉，主機才收得完。"""
        await asyncio.wait_for(self.reader.read(), within)
        self.cut_after = time.monotonic() - self.opened
        self.writer.close()
        return await asyncio.wait_for(self.ended, 1)

    async def answer(self, late, times):
        for _ in range(times):
            head = await self.reader.readexactly(2)
            payload = await self.reader.readexactly(head[1] & 127)
            self.assertEqual(head[0], 0x89, "只該收到「還在嗎」")
            await asyncio.sleep(late)
            self.send(0xA, payload)

    async def test_dead_line_is_cut_quickly(self):
        how = await self.how_it_ended(10)
        self.assertEqual(how, "no_answer")
        self.assertAlmostEqual(self.cut_after, 25 / FAST, delta=SLACK, msg="線死了要在第 25 秒左右切")

    async def test_slow_line_is_kept(self):
        """上傳塞住，回答晚 12 秒、16 秒才到，都不能切：切了，他剛講的那句就不見了。"""
        await self.answer(12 / FAST, 2)
        await self.answer(16 / FAST, 1)
        await self.answer(0, 1)   # 塞過之後，下一則還是「還在嗎」、不是切線
        self.assertFalse(self.ended.done(), "塞一下就被切線")

    async def test_hang_up_is_not_called_a_dead_line(self):
        self.send(0x8, (1000).to_bytes(2, "big") + b"keepalive")   # 理由寫什麼都不能認錯人
        self.assertEqual(await self.how_it_ended(1), "app_1000")


if __name__ == "__main__":
    unittest.main()

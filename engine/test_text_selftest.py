#!/usr/bin/env python3
"""大腦自我檢查門 /selftest/text 的守門測試（不連網路）。

背景：2026-12-04 中午模型預付額度用完約半小時，文字模型一律被拒，語音線的自我檢查剛好都過，
所以沒有任何警報。這個門讓看門狗「真的叫一次文字模型」。這裡守住：
  - 沒帶對鑰匙一律 404，而且不叫模型（不讓陌生人燒錢）；主機沒設鑰匙＝門關著
  - 過＝200、不過＝503（看門狗靠狀態碼擋）
  - 60 秒內只真的叫一次
  - 模型名從 gemini_models 取；主模型不行會試備援，全部不行才算失敗
  - 額度用完／卡住／回空白都回報成失敗而不是丟例外，錯誤訊息保留 402 那句、不外洩鑰匙
  - 大腦門口真的掛著這個門
"""

import io
import json
import os
import sys
import threading
import unittest
from types import SimpleNamespace
from unittest import mock

os.environ.setdefault("GEMINI_API_KEY", "text-selftest-unit-key")
os.environ.setdefault("MUNEA_DATABASE_PROVIDER", "json")
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import gemini_models
import text_selftest as t

DEPLETED = (
    "402 RESOURCE_EXHAUSTED. {'error': {'code': 402, 'message': 'Your prepayment credits are depleted. "
    "Please go to AI Studio at https://ai.studio/projects to manage your project and billing.', "
    "'status': 'RESOURCE_EXHAUSTED'}}"
)


class _FakeClient:
    """假的模型連線：behaviours[模型名] 可以是字串（回這句）、例外（丟出去）、或 "hang"（卡住）。"""

    def __init__(self, behaviours):
        self.calls = []
        self._behaviours = behaviours
        self._release = threading.Event()
        self.models = SimpleNamespace(generate_content=self._generate)

    def _generate(self, model=None, contents=None):
        self.calls.append((model, contents))
        behaviour = self._behaviours.get(model, "好")
        if behaviour == "hang":
            self._release.wait(5)
            return SimpleNamespace(text="")
        if isinstance(behaviour, Exception):
            raise behaviour
        return SimpleNamespace(text=behaviour)

    def release(self):
        self._release.set()


class AuthTests(unittest.TestCase):
    def test_only_the_thin_door_key_in_the_header_opens_it(self):
        env = {"MUNEA_APP_KEY": "right-key"}
        self.assertTrue(t.authorized({"X-Munea-Selftest-Key": "right-key"}, env))
        for headers in ({}, {"X-Munea-Selftest-Key": ""}, {"X-Munea-Selftest-Key": "wrong-key"},
                        {"X-Munea-Key": "right-key"}):
            self.assertFalse(t.authorized(headers, env))

    def test_no_key_configured_means_closed(self):
        for env in ({}, {"MUNEA_APP_KEY": ""}, {"MUNEA_APP_KEY": "   "}):
            self.assertFalse(t.authorized({"X-Munea-Selftest-Key": ""}, env))
            self.assertFalse(t.authorized({"X-Munea-Selftest-Key": "anything"}, env))


class RunTests(unittest.TestCase):
    def test_one_word_back_from_the_main_model_is_a_pass(self):
        client = _FakeClient({})
        result = t.run_text_selftest(client)
        self.assertTrue(result["ok"])
        self.assertEqual(result["model"], gemini_models.TEXT_MODEL)
        self.assertEqual(client.calls, [(gemini_models.TEXT_MODEL, t.SELFTEST_PROMPT)])  # 過了就不多叫
        self.assertIn("total_ms", result)
        self.assertNotIn("error", result)

    def test_the_prompt_stays_tiny(self):
        self.assertLessEqual(len(t.SELFTEST_PROMPT), 12)

    def test_model_names_come_from_gemini_models(self):
        client = _FakeClient({name: RuntimeError("boom") for name in gemini_models.TEXT_MODELS})
        t.run_text_selftest(client)
        self.assertEqual([model for model, _ in client.calls], list(gemini_models.TEXT_MODELS))

    def test_backup_model_rescues_and_the_main_failure_is_noted(self):
        client = _FakeClient({"main": RuntimeError("404 model retired"), "backup": "好"})
        result = t.run_text_selftest(client, models=("main", "backup"))
        self.assertTrue(result["ok"])
        self.assertEqual(result["model"], "backup")
        self.assertEqual(result["primary_model"], "main")
        self.assertEqual(result["primary_error"], "RuntimeError")

    def test_depleted_credits_fail_every_model_and_keep_the_reason(self):
        client = _FakeClient({"main": RuntimeError(DEPLETED), "backup": RuntimeError(DEPLETED)})
        result = t.run_text_selftest(client, models=("main", "backup"))
        self.assertFalse(result["ok"])
        self.assertEqual(result["model"], "main")
        self.assertEqual(result["error"], "RuntimeError")
        self.assertIn("402", result["detail"])
        self.assertIn("prepayment credits are depleted", result["detail"])
        self.assertLessEqual(len(result["detail"]), 200)
        self.assertEqual(len(client.calls), 2)

    def test_empty_reply_is_a_failure(self):
        result = t.run_text_selftest(_FakeClient({"main": "   "}), models=("main",))
        self.assertFalse(result["ok"])
        self.assertEqual(result["error"], "empty_reply")

    def test_hanging_model_times_out_instead_of_blocking(self):
        client = _FakeClient({"main": "hang"})
        try:
            result = t.run_text_selftest(client, models=("main",), timeout_s=0.2)
        finally:
            client.release()
        self.assertFalse(result["ok"])
        self.assertEqual(result["error"], "timeout")
        self.assertLess(result["total_ms"], 2000)

    def test_error_text_never_leaks_a_key(self):
        boom = RuntimeError("POST https://x/v1/models?key=SECRETVALUE&alt=json failed token=ABC123")
        result = t.run_text_selftest(_FakeClient({"main": boom}), models=("main",))
        self.assertNotIn("SECRETVALUE", result["detail"])
        self.assertNotIn("ABC123", result["detail"])
        self.assertIn("key=<hidden>", result["detail"])

    def test_bare_google_keys_and_quoted_keys_are_hidden_too(self):
        # 假鑰匙當場拼出來：程式庫裡不放任何長得像真鑰匙的字串（鑰匙掃描會擋）。
        fake_google = "AI" + "za" + "Sy" + "A1234567890" + "abcdefghijklmnopqrstuv"
        fake_plain = "PLAIN" + "SECRET"
        fake_token = "T0" + "KEN"
        quoted = "{'api_" + "key': '" + fake_plain + "', \"to" + "ken\": \"" + fake_token + "\"}"
        boom = RuntimeError("bad key " + fake_google + " in " + quoted)
        detail = t.run_text_selftest(_FakeClient({"main": boom}), models=("main",))["detail"]
        for leaked in (fake_google[:17], fake_plain, fake_token):
            self.assertNotIn(leaked, detail)
        self.assertIn("<hidden>", detail)

    def test_no_model_configured_is_a_failure_not_a_crash(self):
        result = t.run_text_selftest(_FakeClient({}), models=())
        self.assertFalse(result["ok"])
        self.assertEqual(result["error"], "no_text_model_configured")


class CacheAndResponseTests(unittest.TestCase):
    def setUp(self):
        t.reset_for_test()

    def test_repeat_within_a_minute_reuses_the_last_result(self):
        clock = {"t": 1000.0}
        runs = []

        def runner():
            runs.append(1)
            return {"ok": True, "n": len(runs)}

        first = t.cached(runner, now=lambda: clock["t"])
        clock["t"] += 30
        second = t.cached(runner, now=lambda: clock["t"])
        clock["t"] += 31
        third = t.cached(runner, now=lambda: clock["t"])
        self.assertNotIn("cached", first)
        self.assertTrue(second["cached"])
        self.assertEqual(second["n"], 1)
        self.assertEqual(third["n"], 2)
        self.assertEqual(len(runs), 2)

    def test_a_failure_is_cached_too(self):
        """壞掉的時候更不能被人連打——失敗結果一樣 60 秒內只跑一次。"""
        clock = {"t": 50.0}
        runs = []

        def runner():
            runs.append(1)
            return {"ok": False, "error": "ClientError"}

        t.cached(runner, now=lambda: clock["t"])
        clock["t"] += 10
        again = t.cached(runner, now=lambda: clock["t"])
        self.assertTrue(again["cached"])
        self.assertEqual(len(runs), 1)

    def test_while_one_run_is_in_flight_others_get_the_last_result_without_queueing(self):
        """有人連打時不排隊佔連線：正在跑就直接回上次結果。"""
        clock = {"t": 1000.0}
        t.cached(lambda: {"ok": True, "n": 1}, now=lambda: clock["t"])
        clock["t"] += 120  # 快取過期，下一個請求會真的去跑
        entered, release, seen = threading.Event(), threading.Event(), {}

        def slow_runner():
            entered.set()
            release.wait(5)
            return {"ok": True, "n": 2}

        worker = threading.Thread(
            target=lambda: seen.update(slow=t.cached(slow_runner, now=lambda: clock["t"])), daemon=True)
        worker.start()
        self.assertTrue(entered.wait(5))
        try:
            meanwhile = t.cached(lambda: self.fail("第二個請求不該再叫模型"), now=lambda: clock["t"])
        finally:
            release.set()
            worker.join(5)
        self.assertTrue(meanwhile["cached"])
        self.assertEqual(meanwhile["n"], 1)
        self.assertEqual(seen["slow"]["n"], 2)

    def test_pass_is_200_and_fail_is_503(self):
        status, body = t.response({"ok": True, "model": "m"})
        self.assertEqual(status, 200)
        self.assertTrue(json.loads(body.decode("utf-8"))["ok"])
        status, body = t.response({"ok": False, "error": "ClientError", "detail": DEPLETED[:200]})
        self.assertEqual(status, 503)
        self.assertEqual(json.loads(body.decode("utf-8"))["error"], "ClientError")
        self.assertEqual(t.response({"ok": "yes"})[0], 503)  # 只有明確的 True 才算過


class BrainDoorTests(unittest.TestCase):
    """把大腦真的那個 do_GET 拿出來跑（假 handler，不起伺服器、不連網路）。"""

    @classmethod
    def setUpClass(cls):
        with mock.patch("google.genai.Client", return_value=SimpleNamespace()):
            import server
        cls.server = server

    def setUp(self):
        t.reset_for_test()

    def _get(self, path, key=None, result=None):
        server = self.server
        handler = server.H.__new__(server.H)
        handler.path = path
        handler.headers = {} if key is None else {"X-Munea-Selftest-Key": key}
        handler.wfile = io.BytesIO()
        captured = {"headers": {}}
        handler.send_response = lambda code: captured.update({"status": code})
        handler.send_header = lambda name, value: captured["headers"].update({name: value})
        handler.end_headers = lambda: None
        runs = []

        def runner(client, *args, **kwargs):
            runs.append(client)
            return dict(result or {"ok": True, "model": gemini_models.TEXT_MODEL})

        with mock.patch.object(server.text_selftest, "run_text_selftest", runner), \
                mock.patch.dict(os.environ, {"MUNEA_APP_KEY": "right-key"}):
            handler.do_GET()
        return captured, handler.wfile.getvalue(), runs

    def test_missing_or_wrong_key_is_404_and_never_calls_the_model(self):
        for key in (None, "", "wrong-key"):
            captured, _body, runs = self._get("/selftest/text", key=key)
            self.assertEqual(captured["status"], 404)
            self.assertEqual(runs, [])

    def test_right_key_runs_once_and_answers_200(self):
        captured, body, runs = self._get("/selftest/text", key="right-key")
        self.assertEqual(captured["status"], 200)
        self.assertEqual(runs, [self.server.eng.client])  # 用的是大腦平常那條模型連線
        self.assertTrue(json.loads(body.decode("utf-8"))["ok"])
        self.assertTrue(str(captured["headers"].get("Content-Type", "")).startswith("application/json"))

    def test_failure_answers_503_with_the_reason(self):
        captured, body, _runs = self._get(
            "/selftest/text", key="right-key",
            result={"ok": False, "error": "ClientError", "detail": DEPLETED[:200]})
        self.assertEqual(captured["status"], 503)
        payload = json.loads(body.decode("utf-8"))
        self.assertEqual(payload["error"], "ClientError")
        self.assertIn("prepayment", payload["detail"])

    def test_second_hit_within_a_minute_does_not_call_the_model_again(self):
        _captured, _body, first_runs = self._get("/selftest/text", key="right-key")
        captured, body, second_runs = self._get("/selftest/text/", key="right-key")
        self.assertEqual(len(first_runs), 1)
        self.assertEqual(second_runs, [])
        self.assertEqual(captured["status"], 200)
        self.assertTrue(json.loads(body.decode("utf-8"))["cached"])

    def test_no_key_configured_on_the_host_means_closed(self):
        server = self.server
        handler = server.H.__new__(server.H)
        handler.path = "/selftest/text"
        handler.headers = {"X-Munea-Selftest-Key": ""}
        handler.wfile = io.BytesIO()
        captured = {}
        handler.send_response = lambda code: captured.update({"status": code})
        handler.send_header = lambda name, value: None
        handler.end_headers = lambda: None
        with mock.patch.dict(os.environ, {"MUNEA_APP_KEY": ""}):
            handler.do_GET()
        self.assertEqual(captured["status"], 404)


if __name__ == "__main__":
    unittest.main()

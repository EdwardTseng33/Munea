#!/usr/bin/env python3
"""守門（2026-12-24）：main 檢查的 Slack 通知不可在「被新推送取消的那輪」發出。

smoke.yml 用 concurrency cancel-in-progress：main 連推時舊的那輪被取消、各欄結果是空的，
通知卻照發，#munea-alerts 出現整則空白＋Launch tests: cancelled 的假警報。
規則：通知要有 !cancelled()；真的失敗（failure）仍要通知。只讀檔案文字，不需 yaml 套件。"""
import os
import re
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SMOKE = os.path.join(ROOT, ".github", "workflows", "smoke.yml")


def _notify_block():
    with open(SMOKE, encoding="utf-8") as f:
        src = f.read()
    m = re.search(r"\n  notify-main-failure:\n(.*?)(?=\n  [A-Za-z0-9_-]+:\n|\Z)", src, re.S)
    if not m:
        raise AssertionError("smoke.yml 找不到 notify-main-failure")
    return src, m.group(1)


class CiNotifyCancelledGuardTest(unittest.TestCase):
    def test_workflow_still_cancels_superseded_runs(self):
        src, _ = _notify_block()
        self.assertIn("cancel-in-progress: true", src)

    def test_notify_skips_cancelled_runs(self):
        _, block = _notify_block()
        condition = block.split("runs-on:", 1)[0]
        self.assertIn("always()", condition)
        self.assertIn("!cancelled()", condition)

    def test_real_failures_still_notify(self):
        _, block = _notify_block()
        condition = block.split("runs-on:", 1)[0]
        self.assertIn("needs['launch-tests'].result == 'failure'", condition)
        self.assertIn("refs/heads/main", condition)


if __name__ == "__main__":
    unittest.main(verbosity=2)

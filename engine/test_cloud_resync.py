#!/usr/bin/env python3
"""雲端回補工人契約（90 分路線 #2 · 2026-07-24）：
①欠帳有記（含身分）②雲端恢復自動補回③補前先探測防重複④重複鍵當已補上
⑤連線沒醒整輪先睡⑥重試到頂放棄＋告警（資料仍在本機備份）⑦三個寫入口不再往上丟 500。
規則被改壞這裡亮紅燈。"""
import os
import tempfile
import unittest
from unittest import mock

_TMP = tempfile.mkdtemp(prefix="munea-resync-test-")
os.environ["MUNEA_CLOUD_PENDING_PATH"] = os.path.join(_TMP, "pending.json")
os.environ.setdefault("GEMINI_API_KEY", "dummy-for-contract-test")

import cloud_resync
import supabase_adapter

HERE = os.path.dirname(os.path.abspath(__file__))

# 整包 pytest 一起跑時 cloud_resync 早被別的測試檔 import 過，上面的 env var 不會再被讀，
# PENDING_PATH 會指向 engine/cloud_pending_writes.json（進版控的真檔）——所以直接把模組常數換成暫存檔。
_PENDING_PATCH = mock.patch.object(cloud_resync, "PENDING_PATH", os.path.join(_TMP, "pending.json"))


def setUpModule():
    _PENDING_PATCH.start()


def tearDownModule():
    _PENDING_PATCH.stop()


class FakeAdapter:
    def __init__(self, probe_rows=None, request_error=None):
        self.probe_rows = probe_rows or []
        self.request_error = request_error
        self.select_calls = []
        self.insert_calls = []

    def enabled(self):
        return True

    def memory_item_to_row(self, item):
        return {"account_id": "acc", "person_id": "p", "memory_type": "t", "content": item.get("content", "")}

    def conversation_summary_to_row(self, item):
        return {"account_id": "acc", "person_id": "p", "summary": item.get("summary", "")}

    def wellbeing_signal_to_row(self, item):
        return {"account_id": "acc", "person_id": "p", "mood": item.get("mood", "")}

    def _select(self, table, query):
        self.select_calls.append((table, query))
        return self.probe_rows

    def _request(self, method, table, query=None, payload=None, prefer=None):
        self.insert_calls.append((method, table, payload))
        if self.request_error:
            raise self.request_error
        return [{"id": "new"}]


def _reset_queue():
    cloud_resync._write_pending([])


class RecordPendingTest(unittest.TestCase):
    def setUp(self):
        _reset_queue()

    def test_record_keeps_item_and_identity(self):
        cloud_resync.record_pending("memory_items", {"content": "他愛種花"}, identity={"personId": "p1"})
        entries = cloud_resync._read_pending()
        self.assertEqual(len(entries), 1)
        self.assertEqual(entries[0]["store"], "memory_items")
        self.assertEqual(entries[0]["identity"], {"personId": "p1"})
        self.assertEqual(entries[0]["attempts"], 0)

    def test_unknown_store_or_empty_item_is_ignored(self):
        cloud_resync.record_pending("not_a_store", {"x": 1})
        cloud_resync.record_pending("memory_items", None)
        self.assertEqual(cloud_resync.pending_count(), 0)

    def test_overflow_drops_oldest_and_alerts(self):
        alerts = []
        with mock.patch.object(cloud_resync, "_alert", side_effect=lambda w, d: alerts.append(w)):
            with mock.patch.object(cloud_resync, "MAX_PENDING", 3):
                for i in range(5):
                    cloud_resync.record_pending("memory_items", {"content": f"m{i}"})
        entries = cloud_resync._read_pending()
        self.assertEqual(len(entries), 3)
        self.assertEqual(entries[0]["item"]["content"], "m2")  # 最舊的被丟
        self.assertTrue(alerts)


class DrainTest(unittest.TestCase):
    def setUp(self):
        _reset_queue()

    def test_replays_to_cloud_when_recovered(self):
        cloud_resync.record_pending("memory_items", {"content": "他愛種花"})
        fake = FakeAdapter()
        stats = cloud_resync.drain_once(adapter_factory=lambda _i: fake)
        self.assertEqual(stats["done"], 1)
        self.assertEqual(cloud_resync.pending_count(), 0)
        self.assertEqual(len(fake.insert_calls), 1)  # 真的補寫了

    def test_probe_hit_means_already_there_no_duplicate_insert(self):
        cloud_resync.record_pending("memory_items", {"content": "他愛種花"})
        fake = FakeAdapter(probe_rows=[{"id": "exists"}])
        stats = cloud_resync.drain_once(adapter_factory=lambda _i: fake)
        self.assertEqual(stats["done"], 1)
        self.assertEqual(len(fake.insert_calls), 0)  # 雲端已有＝不再疊一筆

    def test_duplicate_key_error_counts_as_done(self):
        cloud_resync.record_pending("wellbeing_signals", {"mood": "calm"})
        err = supabase_adapter.SupabaseRequestError("dup", error_kind="http_error", error_code="23505")
        fake = FakeAdapter(request_error=err)
        stats = cloud_resync.drain_once(adapter_factory=lambda _i: fake)
        self.assertEqual(stats["done"], 1)
        self.assertEqual(cloud_resync.pending_count(), 0)

    def test_unreachable_stops_round_and_keeps_entries(self):
        cloud_resync.record_pending("memory_items", {"content": "a"})
        cloud_resync.record_pending("memory_items", {"content": "b"})
        err = supabase_adapter.SupabaseRequestError("down", error_kind="unreachable")
        fake = FakeAdapter(request_error=err)
        stats = cloud_resync.drain_once(adapter_factory=lambda _i: fake)
        self.assertEqual(stats["done"], 0)
        self.assertEqual(cloud_resync.pending_count(), 2)  # 一筆都不丟、下輪再來
        self.assertEqual(len(fake.insert_calls), 1)  # 第一筆撞牆就整輪睡、沒逐筆硬撞

    def test_gives_up_after_max_attempts_with_alert(self):
        cloud_resync.record_pending("conversation_summaries", {"summary": "聊了種花"})
        err = supabase_adapter.SupabaseRequestError("perm", error_kind="permission")
        fake = FakeAdapter(request_error=err)
        alerts = []
        with mock.patch.object(cloud_resync, "_alert", side_effect=lambda w, d: alerts.append(w)), \
             mock.patch.object(cloud_resync, "MAX_ATTEMPTS", 2):
            cloud_resync.drain_once(adapter_factory=lambda _i: fake)   # attempts 1
            stats = cloud_resync.drain_once(adapter_factory=lambda _i: fake)  # attempts 2 → 放棄
        self.assertEqual(stats["gaveUp"], 1)
        self.assertEqual(cloud_resync.pending_count(), 0)
        self.assertIn("cloud resync give-up", alerts)


class RejectedRowTest(unittest.TestCase):
    """12/16：雲端明確拒收（必填空白／外鍵／格式）＝重試也沒用，第一輪就放棄並說出錯誤代碼。"""

    def setUp(self):
        _reset_queue()

    def test_not_null_rejection_gives_up_first_round_with_code(self):
        secret = "他每週二去看孫子"
        cloud_resync.record_pending("memory_items", {"content": secret})
        err = supabase_adapter.SupabaseRequestError("null", error_kind="http_error", status_code=400, error_code="23502")
        fake = FakeAdapter(request_error=err)
        alerts = []
        with mock.patch.object(cloud_resync, "_alert", side_effect=lambda w, d: alerts.append((w, d))):
            stats = cloud_resync.drain_once(adapter_factory=lambda _i: fake)
        self.assertEqual(stats["gaveUp"], 1)
        self.assertEqual(cloud_resync.pending_count(), 0)
        self.assertEqual(len(alerts), 1)
        where, detail = alerts[0]
        self.assertEqual(where, "cloud resync give-up")
        self.assertIn("23502", detail)
        self.assertIn("雲端拒收", detail)
        # 不送內容。原本檢查「a）」：待補編號是隨機 16 進位、尾碼剛好是 a 時會誤判（12/24 main 紅燈），改成比對真內容。
        self.assertNotIn(secret, detail)
        self.assertNotIn("每週二", detail)

    def test_foreign_key_rejection_is_permanent(self):
        err = supabase_adapter.SupabaseRequestError("fk", error_kind="http_error", status_code=409, error_code="23503")
        self.assertTrue(cloud_resync._is_permanent_error(err))

    def test_transient_and_permission_errors_still_retry(self):
        for err in (
            supabase_adapter.SupabaseRequestError("down", error_kind="unreachable"),
            supabase_adapter.SupabaseRequestError("perm", error_kind="permission", status_code=401),
            supabase_adapter.SupabaseRequestError("busy", error_kind="http_error", status_code=503),
            supabase_adapter.SupabaseRequestError("slow", error_kind="http_error", status_code=429),
        ):
            self.assertFalse(cloud_resync._is_permanent_error(err), err)

    def test_transient_error_keeps_entry_until_max_attempts(self):
        cloud_resync.record_pending("memory_items", {"content": "他愛種花"})
        err = supabase_adapter.SupabaseRequestError("busy", error_kind="http_error", status_code=503)
        fake = FakeAdapter(request_error=err)
        stats = cloud_resync.drain_once(adapter_factory=lambda _i: fake)
        self.assertEqual(stats["gaveUp"], 0)
        self.assertEqual(cloud_resync.pending_count(), 1)


class PendingFileNotShippedTest(unittest.TestCase):
    def test_pending_queue_file_is_not_committed(self):
        """待補佇列是執行期狀態：進版控就會跟著每次部署復活（7/31～12/16 的反覆假告警）。"""
        import subprocess
        repo = os.path.dirname(HERE)
        try:
            out = subprocess.run(
                ["git", "-C", repo, "ls-files", "engine/cloud_pending_writes.json"],
                capture_output=True, text=True, timeout=10,
            ).stdout.strip()
        except Exception:
            self.skipTest("git not available")
        self.assertEqual(out, "", "engine/cloud_pending_writes.json 不可進版控")


class WiringContractTest(unittest.TestCase):
    def test_three_append_paths_queue_pending_and_no_longer_raise(self):
        with open(os.path.join(HERE, "server.py"), encoding="utf-8") as f:
            src = f.read()
        self.assertIn('cloud_resync.record_pending_many("memory_items"', src)
        self.assertIn('cloud_resync.record_pending("conversation_summaries"', src)
        self.assertIn('cloud_resync.record_pending("wellbeing_signals"', src)
        # 三個純疊加寫入口不再把暫時性雲端錯誤往上丟 500（退本機＋告警＋待補）
        self.assertNotIn('if data_backend().enabled() and not is_missing_table_error(e):\n            raise e\n        log_cloud_write_fallback("append memory items', src)
        self.assertIn("cloud_resync.start_worker()", src)

    def test_unreachable_writes_are_queued_not_skipped(self):
        # 12/7：原本用 is_missing_table_error 判斷「別進佇列」，它連「連不上」也算進去——
        # 斷線那筆反而不進佇列、只留在會被收掉的主機上。三個寫入口改用只認缺表的判斷。
        with open(os.path.join(HERE, "server.py"), encoding="utf-8") as f:
            src = f.read()
        self.assertNotIn("not is_missing_table_error(e):\n            cloud_resync.record_pending", src)
        self.assertEqual(src.count("not is_table_missing_error(e):\n            cloud_resync.record_pending"), 3)
        import ast
        tree = ast.parse(src)
        fn = next(n for n in tree.body if isinstance(n, ast.FunctionDef) and n.name == "is_table_missing_error")
        ns = {}
        exec(compile(ast.Module(body=[fn], type_ignores=[]), "server.py", "exec"), ns)
        check = ns["is_table_missing_error"]
        self.assertTrue(check(Exception("404 PGRST205 Could not find the table")))
        self.assertFalse(check(supabase_adapter.SupabaseRequestError("Supabase POST memory_items unreachable: TimeoutError", error_kind="unreachable")))
        self.assertFalse(check(Exception("Supabase circuit open: recent connection failure")))


class PendingFileNotShippedTest(unittest.TestCase):
    def test_pending_queue_file_is_gitignored(self):
        # 12/7：測試殘留的兩筆假資料被提交進版控 → 跟著映像上正式機 → 每台新主機兩小時後假告警一次
        with open(os.path.join(HERE, "..", ".gitignore"), encoding="utf-8") as f:
            ignored = f.read().splitlines()
        self.assertIn("engine/cloud_pending_writes.json", ignored)


if __name__ == "__main__":
    unittest.main(verbosity=2)

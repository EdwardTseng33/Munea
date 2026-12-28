#!/usr/bin/env python3
"""守門（2026-12-16）：程式認得的每個陪伴角色，Supabase 遷移裡都要種得到那一列。

為什麼：companion_relationship_states.persona_template_id 有外鍵指向 companion_persona_templates。
10/29 沐沐（mumu-flat-male）回歸時只改了程式、沒補遷移 → 選沐沐的人聊完寫關係狀態被拒（23503）、
/butler/post-turn 回錯誤（#munea-alerts 12/10、12/12）。之後新角色沒種就在這裡亮紅燈。
只讀檔案、不連資料庫、不 import server（避免拉起整台引擎）。"""
import ast
import glob
import os
import re
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
SQL_DIR = os.path.join(os.path.dirname(HERE), "supabase", "sql")


def _code_template_ids():
    with open(os.path.join(HERE, "server.py"), encoding="utf-8") as f:
        tree = ast.parse(f.read())
    for node in tree.body:
        if isinstance(node, ast.Assign) and any(
            isinstance(t, ast.Name) and t.id == "COMPANION_TEMPLATES" for t in node.targets
        ):
            return {k.value for k in node.value.keys if isinstance(k, ast.Constant)}
    raise AssertionError("找不到 server.py 的 COMPANION_TEMPLATES")


def _seeded_template_ids():
    seeded = set()
    pattern = re.compile(
        r"insert\s+into\s+public\.companion_persona_templates\s*\(.*?\)\s*values(.*?)on\s+conflict",
        re.IGNORECASE | re.DOTALL,
    )
    for path in sorted(glob.glob(os.path.join(SQL_DIR, "*.sql"))):
        with open(path, encoding="utf-8") as f:
            sql = f.read()
        for block in pattern.findall(sql):
            # 每一列的第一個值＝template_id
            seeded.update(re.findall(r"\(\s*'([a-z0-9-]+)'", block))
    return seeded


class CompanionTemplatesSeededTest(unittest.TestCase):
    def test_every_code_template_has_a_seed_row(self):
        missing = sorted(_code_template_ids() - _seeded_template_ids())
        self.assertEqual(missing, [], f"這些角色程式認得、資料庫沒種（聊完寫關係狀態會被拒）：{missing}")

    def test_mumu_is_seeded(self):
        self.assertIn("mumu-flat-male", _seeded_template_ids())


if __name__ == "__main__":
    unittest.main(verbosity=2)

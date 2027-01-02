#!/usr/bin/env python3
"""Negative governance tests for the source-derived API inventory."""

from __future__ import annotations

import copy
import json
import unittest
from pathlib import Path

from api_contract_inventory import INVENTORY_PATH, ROOT, Route, extract_routes, validate_inventory


class ApiContractInventoryTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.inventory = json.loads((ROOT / INVENTORY_PATH).read_text(encoding="utf-8"))
        cls.routes = extract_routes(ROOT)

    def assert_error(self, errors: list[str], marker: str) -> None:
        self.assertTrue(any(marker in error for error in errors), f"missing {marker!r} in {errors}")

    def route_entry(self, inventory: dict, surface: str, method: str, path: str) -> dict:
        return next(
            entry for entry in inventory["routes"]
            if (entry["surface"], entry["method"], entry["path"]) == (surface, method, path)
        )

    def test_committed_inventory_matches_source(self) -> None:
        self.assertEqual(validate_inventory(self.inventory, ROOT, self.routes), [])
        # 2026-07-20 營運後台擴充：brain 新增 4 支 /admin 指標接口（用藥依從率／家庭圈健康度／心情趨勢／關係深度）
        # 2026-07-20 補：企業席次（B2B）後台管理／批次開通／月結請款 13 支管理接口
        # 2026-07-20 再補：會員維運 2 支接口（後台手動發點數／改方案）
        # 2026-07-21 再補：延長訂閱天數 1 支 ＋「成長與黏著」PMF 指標頁 /admin/growth-metrics 1 支
        # 2026-07-21 再補：測試帳號人工標記 /admin/accounts/set-test-flag 1 支
        # 2026-07-22 再補：免費帳號閒置清理 /admin/retention/run 1 支
        # 2026-07-29 再補：測試帳號清場 /admin/accounts/delete 1 支（只刪得掉已標記為測試的帳號）
        # 2026-07-30 再補：企業席次到期自動處理 /admin/enterprise/seats/sweep 1 支
        # 2026-08-10 再補：機構窗口專區 2 支（管理員發專屬連結 /admin/enterprise/portal/issue-link
        #   ＋窗口只讀彙總 /enterprise/portal/summary）——補助案 C1 查核點 P0-5
        # 2026-10-26 再補：機構窗口月報下載 GET /enterprise/portal/report 1 支（同一張簽章憑證驗證）——B2B2C 評估方案 C
        # 2026-10-29 再補：機構端專區第 2 段 9 支——機構人員 /org/me、/org/summary、/org/elders、/org/elder/care-week、/org/reports
        #   ＋家庭成員同意開關 /org-consent、/org-consent/set ＋後台 /admin/enterprise/staff/invite、/admin/enterprise/consent/status
        # 2026-11-09 再補：緊急聯絡人通知 2 支（長輩選人 POST /safety-contacts ＋ App 端健康數據觸發 POST /safety-alert）
        # 2026-12-22 再補：待處理「處理好了」記號 /admin/inbox/mark 1 支
        # 2026-12-24 再補：總機 /v1/internal/calls/{call_id}/state 1 支（語音主機問這通還算不算數）
        # 2026-12-28 再補：後台花費 2 支（讀 /admin/costs、每週記一筆 /admin/costs/record）
        self.assertEqual(self.inventory["routeCounts"], {"brain": 129, "gateway": 24, "voice": 4})
        self.assertIn(Route("voice", "WS", "/"), self.routes)

    def test_new_source_route_must_be_registered(self) -> None:
        routes = set(self.routes)
        routes.add(Route("brain", "POST", "/governance-fixture"))
        errors = validate_inventory(self.inventory, ROOT, routes)
        self.assert_error(errors, "source route is not registered: brain POST /governance-fixture")

    def test_deleted_source_route_cannot_remain_in_inventory(self) -> None:
        routes = {route for route in self.routes if route != Route("brain", "POST", "/chat")}
        errors = validate_inventory(self.inventory, ROOT, routes)
        self.assert_error(errors, "inventory route no longer exists: brain POST /chat")

    def test_auth_downgrade_is_blocked(self) -> None:
        inventory = copy.deepcopy(self.inventory)
        entry = self.route_entry(inventory, "gateway", "POST", "/v1/internal/reap")
        entry["auth"] = "public"
        errors = validate_inventory(inventory, ROOT, self.routes)
        self.assert_error(errors, "auth downgrade for gateway POST /v1/internal/reap")

    def test_duplicate_route_is_blocked(self) -> None:
        inventory = copy.deepcopy(self.inventory)
        inventory["routes"].append(copy.deepcopy(inventory["routes"][0]))
        errors = validate_inventory(inventory, ROOT, self.routes)
        self.assert_error(errors, "duplicate route:")

    def test_critical_route_requires_test_evidence(self) -> None:
        inventory = copy.deepcopy(self.inventory)
        entry = self.route_entry(inventory, "gateway", "POST", "/v1/calls")
        entry["tests"] = []
        errors = validate_inventory(inventory, ROOT, self.routes)
        self.assert_error(errors, "critical route has no test: gateway POST /v1/calls")

    def test_test_evidence_must_point_to_a_repo_file(self) -> None:
        inventory = copy.deepcopy(self.inventory)
        entry = self.route_entry(inventory, "gateway", "POST", "/v1/calls")
        entry["tests"] = ["scripts/does-not-exist.py"]
        errors = validate_inventory(inventory, ROOT, self.routes)
        self.assert_error(errors, "route test target does not exist for gateway POST /v1/calls")


if __name__ == "__main__":
    unittest.main()

#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""資安檢測自我驗證 · 4.1.4.2.1「連線管理機制」第 (3) 點：登出後，舊的登入憑證不能再用。

要回答的問題只有一個：使用者按了登出之後，登出前那張存取憑證（JWT）在到期之前，
我們的伺服器還收不收？

伺服器的做法（engine/server.py verify_supabase_access_token）：每一個請求都把憑證拿去問登入服務
「這張現在還有效嗎」，不自己驗簽章、不留快取。登入服務在使用者登出時刪掉那個工作階段，
之後再問就回「工作階段不存在」。所以答案應該是「登出成功的下一個請求起就不收」。

這支在本機把這件事做一遍：真的 engine/server.py（正式機設定）＋本機的假登入服務。
假登入服務照 Supabase Auth 的公開行為做：登出＝刪工作階段；問已刪工作階段的憑證＝403 session_not_found。
（真實雲端的行為沒有在這支測試裡驗——規則是不對正式機或測試機發請求。）

跑法：python engine/test_l3_logout_revocation.py
"""
import json
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import l3_selfverify_stack  # noqa: E402

STACK = l3_selfverify_stack.start_stack()
FAKE = STACK.fake
USER = "11111111-1111-4111-8111-111111111111"

READS = [("/person-profile", {}), ("/routine-reminders", {"action": "list"}), ("/family/state", {"action": "load"}),
         ("/credits/balance", {}), ("/purchases/history", {}), ("/notifications", {}), ("/entitlements", {}),
         ("/privacy-export", {"action": "request"})]
WRITES = [("/person-profile", {"action": "save", "profile": {"name": "登出後不該寫進去"}}),
          ("/routine-reminders", {"action": "save", "reminder": {"title": "登出後不該寫進去", "type": "medication"}}),
          ("/wellbeing/log", {"mood": "登出後不該寫進去"}),
          ("/family/state", {"action": "save", "key": "meds", "value": [{"name": "登出後不該寫進去"}]}),
          ("/account-deletion", {"action": "request"})]


def post(path, body, token):
    return STACK.post(path, body, token=token)


class LogoutRevocationTests(unittest.TestCase):

    @classmethod
    def setUpClass(cls):
        cls.token = FAKE.issue_token(USER, "logout@example.test")
        status, body, text = post("/account-bootstrap", {"displayName": "登出測試", "locale": "zh-TW"}, cls.token)
        assert status == 200 and body.get("ok"), text[:300]
        cls.account_id = body["store"]["account"]["id"]

    def test_1_every_request_is_checked_with_the_auth_service_no_cache(self):
        for path, body in READS[:4] * 2:
            before = FAKE.auth_lookups
            status, _parsed, text = post(path, body, self.token)
            self.assertEqual(status, 200, (path, text[:200]))
            self.assertGreaterEqual(FAKE.auth_lookups - before, 1, "%s 這一次沒有去問登入服務（有快取？）" % path)

    def test_2_token_is_rejected_on_the_very_next_request_after_logout(self):
        token = FAKE.issue_token(USER, "logout@example.test")           # 這台裝置的工作階段
        other_device = FAKE.issue_token(USER, "logout@example.test")    # 同一個人在另一台裝置的工作階段
        for path, body in READS:
            self.assertEqual(post(path, body, token)[0], 200, path)
        snapshot_before = json.dumps(FAKE.snapshot(), sort_keys=True, default=str, ensure_ascii=False)

        FAKE.sign_out(token)                                             # 使用者按下登出

        rejected = []
        for path, body in READS + WRITES:
            status, parsed, text = post(path, body, token)
            if status != 401 or "登出後不該寫進去" in json.dumps(FAKE.snapshot(), default=str, ensure_ascii=False):
                rejected.append("%s → %s %s" % (path, status, text[:120]))
        self.assertEqual(rejected, [], "登出後舊憑證還能用：\n" + "\n".join(rejected))
        self.assertEqual(json.dumps(FAKE.snapshot(), sort_keys=True, default=str, ensure_ascii=False), snapshot_before,
                         "登出後用舊憑證打的請求改到了資料")
        # 建帳號接口本身不擋門（要讓新使用者進得來），但沒有有效憑證就不會回任何帳號資料
        status, parsed, text = post("/account-bootstrap", {"displayName": "x"}, token)
        self.assertFalse(parsed.get("ok"))
        self.assertTrue(parsed.get("requiresAuth"))
        self.assertNotIn(self.account_id, text)
        status, parsed, _text = post("/auth-status", {}, token)
        self.assertFalse(parsed.get("ok"))
        # 登出只登出這台：另一台裝置的工作階段不受影響（App 用的是「只登出本機」）
        self.assertEqual(post("/person-profile", {}, other_device)[0], 200)

    def test_3_unknown_tampered_or_missing_tokens_are_rejected(self):
        good = FAKE.issue_token(USER, "logout@example.test")
        for label, token in (("沒帶", None), ("亂填", "not-a-token"), ("改一個字", good[:-1] + ("0" if good[-1] != "0" else "1")),
                             ("別種前綴", "dev-local-token-" + USER)):
            status, _parsed, _text = post("/person-profile", {}, token)
            self.assertEqual(status, 401, label)

    def test_4_fail_closed_when_the_auth_service_cannot_be_reached(self):
        token = FAKE.issue_token(USER, "logout@example.test")
        self.assertEqual(post("/person-profile", {}, token)[0], 200)
        FAKE.auth_outage = True
        try:
            for path, body in READS[:3] + WRITES[:2]:
                self.assertEqual(post(path, body, token)[0], 401, path)
        finally:
            FAKE.auth_outage = False
        self.assertEqual(post("/person-profile", {}, token)[0], 200)


def tearDownModule():
    STACK.stop()


if __name__ == "__main__":
    unittest.main(verbosity=2)

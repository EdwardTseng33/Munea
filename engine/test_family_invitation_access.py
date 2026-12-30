#!/usr/bin/env python3
"""Authorization and entitlement checks for family-circle invitation flows."""
import os
import re
import sys
import unittest
from unittest.mock import patch

os.environ.setdefault("GEMINI_API_KEY", "family-invite-test-key")
sys.path.insert(0, os.path.dirname(__file__))

import server


OWNER_AUTH = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
APPLICANT_AUTH = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"
OWNER_PERSON = "11111111-1111-4111-8111-111111111111"
APPLICANT_PERSON = "22222222-2222-4222-8222-222222222222"
FAMILY_ID = "33333333-3333-4333-8333-333333333333"


def paid_billing(plan="plus"):
    return {
        "activePlan": plan,
        "subscription": {"status": "active"},
        "serverVerificationRequired": False,
    }


# 免費帳號在資料庫裡的三種樣子：從沒買過、剛註冊（伺服器驗證旗標還開著）、訂閱到期退回免費
FREE_BILLINGS = (
    {"activePlan": "free", "subscription": {"status": "inactive"}},
    {"activePlan": "free", "subscription": {"status": "inactive"}, "serverVerificationRequired": True},
    {"activePlan": "free", "subscription": {"status": "expired"}, "serverVerificationRequired": False},
)


class FakeFamilyBackend:
    enabled = lambda self: True
    request_scoped = True

    def __init__(self, auth_user_id=OWNER_AUTH, billing=None, owner=True):
        self.auth_user_id = auth_user_id
        self.person_id = OWNER_PERSON if auth_user_id == OWNER_AUTH else APPLICANT_PERSON
        self.family_group_id = FAMILY_ID
        self._billing = billing or paid_billing()
        self._owner = owner

    def is_account_owner(self):
        return self._owner

    def load_billing_store(self):
        return self._billing


def pending_invitation():
    return {
        "id": "fam_inv_1",
        "familyGroupId": FAMILY_ID,
        "shortCode": "123456",
        "status": "pending",
        "expiresAt": "2099-01-01T00:00:00+00:00",
        "metadata": {"maxMembers": 4, "plan": "plus", "ownerAuthUserId": OWNER_AUTH},
    }


class FamilyInvitationAccessTests(unittest.TestCase):
    def response(self, backend, data, actor=None):
        actor = {"authUserId": backend.auth_user_id} if actor is None else actor
        with patch.object(server, "data_backend", return_value=backend):
            return server.family_invitations_response(data, client_ip="127.0.0.1", actor=actor)

    def test_guest_cannot_create_or_join(self):
        backend = FakeFamilyBackend()
        self.assertEqual(self.response(backend, {"action": "create"}, actor={})["error"], "auth_required")
        self.assertEqual(self.response(backend, {"action": "accept", "shortCode": "123456"}, actor={})["error"], "auth_required")

    # 2026-07-31 Edward 拍板、12-30 再確認：連本人 2 人免費，第 3 個人起才要付費方案。
    # App 7/31 就開放了，這道門卻留在 7/14 的「只收 Plus 和 Pro」，免費用戶邀請和加入都被擋。
    def create(self, billing, members):
        made = []

        def store(payload):
            made.append(payload)
            return {"shortCode": "123456", **payload}, "supabase"

        with patch.object(server, "create_family_invitation", side_effect=store), \
             patch.object(server, "family_circle_member_count", return_value=members):
            return self.response(FakeFamilyBackend(billing=billing), {"action": "create"}), made

    def join(self, billing, invitation, members):
        backend = FakeFamilyBackend(APPLICANT_AUTH, billing=billing)
        added = []

        def add(group_id, person_id):
            added.append((group_id, person_id))
            return {"id": person_id}, None

        with patch.object(server, "find_pending_family_invitation_by_code", return_value=(invitation, "supabase")), \
             patch.object(server, "family_circle_member_count", return_value=members), \
             patch.object(server, "add_family_member_after_invitation", side_effect=add), \
             patch.object(server, "update_family_invitation_after_code_exchange",
                          side_effect=lambda _id, change: ({**invitation, **change}, "supabase")):
            return self.response(backend, {"action": "accept", "shortCode": "123456"}), added

    def test_free_owner_can_invite_one_family_member(self):
        for billing in FREE_BILLINGS:
            result, made = self.create(billing, members=1)
            self.assertTrue(result["ok"], result)
            self.assertEqual(made[0]["metadata"]["maxMembers"], 2)
            self.assertEqual(made[0]["metadata"]["plan"], "free")

    def test_free_member_can_join_a_free_or_paid_circle(self):
        free_circle = {**pending_invitation(), "metadata": {"maxMembers": 2, "plan": "free", "ownerAuthUserId": OWNER_AUTH}}
        for invitation, members in ((free_circle, 1), (pending_invitation(), 3)):
            result, added = self.join(FREE_BILLINGS[0], invitation, members)
            self.assertTrue(result["ok"], result)
            self.assertEqual(added, [(FAMILY_ID, APPLICANT_PERSON)])

    def test_third_person_needs_a_paid_plan(self):
        # 圈主再按邀請：說要升級，不發一組沒人用得了的碼（1.0.80 收到這個代號就會打開升級說明）
        result, made = self.create(FREE_BILLINGS[0], members=2)
        self.assertEqual((result["error"], made), ("family_plan_required", []))
        # 第 3 個人拿先前那組碼來加入：不管他自己有沒有付費，免費圈都滿了
        free_circle = {**pending_invitation(), "metadata": {"maxMembers": 2, "plan": "free", "ownerAuthUserId": OWNER_AUTH}}
        for billing in (FREE_BILLINGS[0], paid_billing("pro")):
            result, added = self.join(billing, free_circle, members=2)
            self.assertEqual((result["error"], added), ("circle_full", []))

    def test_paid_limits_are_unchanged(self):
        for plan, limit in (("plus", 4), ("pro", 12)):
            result, made = self.create(paid_billing(plan), members=limit - 1)
            self.assertTrue(result["ok"], result)
            self.assertEqual(made[0]["metadata"]["maxMembers"], limit)
        self.assertEqual(self.create(paid_billing("plus"), members=4)[0]["error"], "family_plan_required")

    def test_unverified_or_lapsed_plan_only_gets_the_free_size(self):
        for billing in ({**paid_billing("pro"), "serverVerificationRequired": True},
                        {**paid_billing("plus"), "subscription": {"status": "expired"}}):
            result, made = self.create(billing, members=1)
            self.assertTrue(result["ok"], result)
            self.assertEqual(made[0]["metadata"]["maxMembers"], 2)

    def test_app_and_server_use_the_same_sizes(self):
        with open(os.path.join(os.path.dirname(__file__), "..", "web", "src", "app.js"), encoding="utf-8") as f:
            app = f.read()
        found = re.search(r"const CIRCLE_LIMITS = \{ free: (\d+), plus: (\d+), pro: (\d+) \};", app)
        self.assertEqual([int(n) for n in found.groups()], [server.FAMILY_CIRCLE_LIMITS[p] for p in ("free", "plus", "pro")])
        self.assertEqual(server.default_billing_store()["entitlements"]["familyMembersMax"], server.FAMILY_CIRCLE_LIMITS["free"])

    def test_create_uses_server_owned_identity_and_limit(self):
        backend = FakeFamilyBackend(billing=paid_billing("pro"))
        captured = {}

        def create(payload):
            captured.update(payload)
            return {"shortCode": "123456", **payload}, "supabase"

        with patch.object(server, "create_family_invitation", side_effect=create):
            result = self.response(backend, {
                "action": "create",
                "familyGroupId": "forged-family",
                "inviterPersonId": "forged-person",
                "metadata": {"maxMembers": 9999},
            })

        self.assertTrue(result["ok"])
        self.assertEqual(captured["familyGroupId"], FAMILY_ID)
        self.assertEqual(captured["inviterPersonId"], OWNER_PERSON)
        self.assertEqual(captured["metadata"]["maxMembers"], 12)
        self.assertEqual(captured["metadata"]["ownerAuthUserId"], OWNER_AUTH)

    def test_join_uses_authenticated_person_not_client_person_id(self):
        backend = FakeFamilyBackend(APPLICANT_AUTH)
        captured = {}

        def update(_invitation_id, patch):
            captured.update(patch)
            return {"id": "fam_inv_1", "familyGroupId": FAMILY_ID, **patch}, "supabase"

        with patch.object(server, "find_pending_family_invitation_by_code", return_value=(pending_invitation(), "supabase")), \
             patch.object(server, "family_circle_member_count", return_value=1), \
             patch.object(server, "add_family_member_after_invitation", return_value=({"id": APPLICANT_PERSON}, None)), \
             patch.object(server, "update_family_invitation_after_code_exchange", side_effect=update):
            result = self.response(backend, {
                "action": "accept",
                "shortCode": "123456",
                "inviteePersonId": "forged-person",
                "inviteeName": "小美",
            })

        self.assertTrue(result["ok"])
        self.assertEqual(captured["inviteePersonId"], APPLICANT_PERSON)
        self.assertEqual(captured["metadata"]["inviteeAuthUserId"], APPLICANT_AUTH)

    def test_application_uses_authenticated_identity_not_client_fields(self):
        backend = FakeFamilyBackend(APPLICANT_AUTH)
        captured = {}

        def update(_invitation_id, patch):
            captured.update(patch)
            return {"id": "fam_inv_1", "familyGroupId": FAMILY_ID, **patch}, "supabase"

        with patch.object(server, "find_pending_family_invitation_by_code", return_value=(pending_invitation(), "supabase")), \
             patch.object(server, "update_family_invitation_after_code_exchange", side_effect=update):
            result = self.response(backend, {
                "action": "apply",
                "shortCode": "123456",
                "inviteePersonId": "forged-person",
                "authUserId": "forged-auth-user",
                "inviteeName": "Applicant",
            })

        self.assertTrue(result["ok"])
        self.assertEqual(captured["inviteePersonId"], APPLICANT_PERSON)
        self.assertEqual(captured["metadata"]["applicantPersonId"], APPLICANT_PERSON)
        self.assertEqual(captured["metadata"]["applicantAuthUserId"], APPLICANT_AUTH)

    def test_full_circle_cannot_be_bypassed(self):
        backend = FakeFamilyBackend(APPLICANT_AUTH)
        with patch.object(server, "find_pending_family_invitation_by_code", return_value=(pending_invitation(), "supabase")), \
             patch.object(server, "family_circle_member_count", return_value=4), \
             patch.object(server, "update_family_invitation_after_code_exchange", side_effect=AssertionError("must not accept")):
            result = self.response(backend, {"action": "accept", "shortCode": "123456"})
        self.assertEqual(result["error"], "circle_full")


if __name__ == "__main__":
    unittest.main()

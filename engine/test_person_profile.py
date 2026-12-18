#!/usr/bin/env python3
"""開帳與個人資料重整（2026-07-24）——個人資料雲端同步接口的護欄測試。

涵蓋三層：
  1. normalize_person_profile() 純函式的邊界清洗（年份/月份範圍、字串裁切、空值）。
  2. person_profile_response()（server.py）在本機 JSON fallback 下的 save/load 迴圈。
  3. SupabaseAdapter 的 row<->profile 對應與 PATCH 目標（不打真網路，mock _request）。
"""
import os
import sys
import tempfile
import unittest
from unittest.mock import patch

os.environ.setdefault("GEMINI_API_KEY", "person-profile-test-key")
os.environ["MUNEA_DATABASE_PROVIDER"] = "json"
sys.path.insert(0, os.path.dirname(__file__))

import server  # noqa: E402
from supabase_adapter import SupabaseAdapter  # noqa: E402


PERSON_A = "33333333-3333-4333-8333-333333333333"
FAMILY_A = "55555555-5555-4555-8555-555555555555"


def json_backend(person_id=PERSON_A):
    return SupabaseAdapter(
        env={"MUNEA_DATABASE_PROVIDER": "json"},
        identity={"personId": person_id, "familyGroupId": FAMILY_A},
    )


class NormalizePersonProfileTests(unittest.TestCase):
    def test_trims_and_limits_text_fields(self):
        profile = server.normalize_person_profile({
            "name": "  秀英  ",
            "nick": "阿嫉" * 30,
            "county": "台北市",
            "district": "大安區",
        })
        self.assertEqual(profile["name"], "秀英")
        self.assertEqual(len(profile["nick"]), 40)
        self.assertEqual(profile["county"], "台北市")
        self.assertEqual(profile["district"], "大安區")

    def test_birth_year_out_of_range_becomes_none(self):
        profile = server.normalize_person_profile({"birthYear": 1899})
        self.assertIsNone(profile["birthYear"])
        profile2 = server.normalize_person_profile({"birthYear": 2101})
        self.assertIsNone(profile2["birthYear"])
        profile3 = server.normalize_person_profile({"birthYear": 1954})
        self.assertEqual(profile3["birthYear"], 1954)

    def test_birth_month_out_of_range_becomes_none(self):
        self.assertIsNone(server.normalize_person_profile({"birthMonth": 0})["birthMonth"])
        self.assertIsNone(server.normalize_person_profile({"birthMonth": 13})["birthMonth"])
        self.assertEqual(server.normalize_person_profile({"birthMonth": 7})["birthMonth"], 7)

    def test_non_numeric_birth_fields_do_not_raise(self):
        profile = server.normalize_person_profile({"birthYear": "not-a-year", "birthMonth": "x"})
        self.assertIsNone(profile["birthYear"])
        self.assertIsNone(profile["birthMonth"])

    def test_empty_input_returns_blank_profile_with_timestamp(self):
        profile = server.normalize_person_profile({})
        self.assertEqual(profile["name"], "")
        self.assertEqual(profile["nick"], "")
        self.assertIsNone(profile["birthYear"])
        self.assertTrue(profile["updatedAt"])


class PersonProfileResponseJsonFallbackTests(unittest.TestCase):
    def setUp(self):
        handle = tempfile.NamedTemporaryFile(suffix=".json", delete=False)
        handle.write(b"{}")
        handle.close()
        self.path = handle.name
        self.path_patch = patch.object(server, "PERSON_PROFILE_PATH", self.path)
        self.path_patch.start()
        self.backend_patch = patch.object(server, "data_backend", return_value=json_backend())
        self.backend_patch.start()

    def tearDown(self):
        self.backend_patch.stop()
        self.path_patch.stop()
        try:
            os.unlink(self.path)
        except OSError:
            pass

    def test_load_before_save_returns_blank_profile(self):
        result = server.person_profile_response({"action": "load"})
        self.assertTrue(result["ok"])
        self.assertEqual(result["profile"]["nick"], "")
        self.assertIsNone(result["profile"]["birthYear"])

    def test_save_then_load_round_trips(self):
        saved = server.person_profile_response({
            "action": "save",
            "profile": {
                "name": "陳秀英",
                "nick": "阿嫉",
                "birthYear": 1954,
                "birthMonth": 3,
                "county": "台南市",
                "district": "東區",
            },
        })
        self.assertTrue(saved["ok"])
        self.assertEqual(saved["profile"]["nick"], "阿嫉")
        self.assertEqual(saved["profile"]["birthYear"], 1954)

        loaded = server.person_profile_response({"action": "load"})
        self.assertEqual(loaded["profile"]["name"], "陳秀英")
        self.assertEqual(loaded["profile"]["nick"], "阿嫉")
        self.assertEqual(loaded["profile"]["birthYear"], 1954)
        self.assertEqual(loaded["profile"]["birthMonth"], 3)
        self.assertEqual(loaded["profile"]["county"], "台南市")
        self.assertEqual(loaded["profile"]["district"], "東區")
        self.assertTrue(loaded["profile"]["updatedAt"])

    def test_save_updates_updated_at_each_time(self):
        first = server.person_profile_response({"action": "save", "profile": {"nick": "阿嫉"}})
        second = server.person_profile_response({"action": "save", "profile": {"nick": "阿公"}})
        self.assertEqual(second["profile"]["nick"], "阿公")
        self.assertTrue(second["profile"]["updatedAt"] >= first["profile"]["updatedAt"])


class SupabaseAdapterPersonProfileMappingTests(unittest.TestCase):
    def test_person_row_to_profile_maps_columns(self):
        profile = SupabaseAdapter.person_row_to_profile({
            "profile_name": "陳秀英",
            "nickname": "阿嫉",
            "birth_year": 1954,
            "birth_month": 3,
            "county": "台南市",
            "district": "東區",
            "updated_at": "2026-07-24T00:00:00Z",
        })
        self.assertEqual(profile["name"], "陳秀英")
        self.assertEqual(profile["nick"], "阿嫉")
        self.assertEqual(profile["birthYear"], 1954)
        self.assertEqual(profile["birthMonth"], 3)
        self.assertEqual(profile["county"], "台南市")
        self.assertEqual(profile["district"], "東區")

    def test_person_row_to_profile_handles_missing_row(self):
        profile = SupabaseAdapter.person_row_to_profile(None)
        self.assertEqual(profile["name"], "")
        self.assertEqual(profile["nick"], "")
        self.assertIsNone(profile["birthYear"])

    def test_profile_to_person_row_only_sends_provided_fields(self):
        row = SupabaseAdapter.profile_to_person_row({"nick": "阿嫉"})
        self.assertEqual(row, {"nickname": "阿嫉"})

    def test_profile_to_person_row_clears_with_explicit_empty_string(self):
        row = SupabaseAdapter.profile_to_person_row({"nick": ""})
        self.assertEqual(row, {"nickname": None})

    def test_profile_to_person_row_rejects_bad_year(self):
        row = SupabaseAdapter.profile_to_person_row({"birthYear": "not-a-year"})
        self.assertEqual(row, {"birth_year": None})

    def test_load_person_profile_disabled_backend_returns_none(self):
        backend = json_backend()
        self.assertFalse(backend.enabled())
        self.assertIsNone(backend.load_person_profile())
        self.assertIsNone(backend.save_person_profile({"nick": "阿嫉"}))

    def test_save_person_profile_patches_persons_by_person_id(self):
        backend = SupabaseAdapter(
            env={
                "MUNEA_DATABASE_PROVIDER": "supabase",
                "SUPABASE_URL": "https://example.supabase.co",
                "SUPABASE_SERVICE_ROLE_KEY": "service-role-test-key",
            },
            identity={"accountId": FAMILY_A, "personId": PERSON_A, "familyGroupId": FAMILY_A},
        )
        self.assertTrue(backend.enabled())
        with patch.object(backend, "_request", return_value=[{
            "id": PERSON_A,
            "profile_name": "陳秀英",
            "nickname": "阿嫉",
            "birth_year": 1954,
            "birth_month": 3,
            "county": "台南市",
            "district": "東區",
            "updated_at": "2026-07-24T00:00:00Z",
        }]) as mock_request:
            result = backend.save_person_profile({"nick": "阿嫉", "birthYear": 1954})
        self.assertEqual(result["nick"], "阿嫉")
        mock_request.assert_called_once_with(
            "PATCH",
            "persons",
            query={"id": f"eq.{PERSON_A}", "select": "*"},
            payload={"nickname": "阿嫉", "birth_year": 1954},
            prefer="return=representation",
        )

    def _supabase_backend(self):
        return SupabaseAdapter(
            env={
                "MUNEA_DATABASE_PROVIDER": "supabase",
                "SUPABASE_URL": "https://example.supabase.co",
                "SUPABASE_SERVICE_ROLE_KEY": "service-role-test-key",
            },
            identity={"accountId": FAMILY_A, "personId": PERSON_A, "familyGroupId": FAMILY_A},
        )

    def test_save_retries_without_country_when_column_missing(self):
        # 2026-12-02 正式線：028 沒套、persons 沒 country 欄 → 每次存檔 500。缺欄要略過 country、其他照存。
        from supabase_adapter import SupabaseRequestError
        backend = self._supabase_backend()
        missing = SupabaseRequestError(
            "Supabase PATCH persons failed: 400 {\"code\":\"PGRST204\",\"message\":\"Could not find the 'country' column of 'persons' in the schema cache\"}",
            status_code=400,
            error_code="PGRST204",
        )
        saved_row = {"id": PERSON_A, "nickname": "阿嫉", "county": "台南市", "updated_at": "2026-12-02T00:00:00Z"}
        with patch.object(backend, "_request", side_effect=[missing, [saved_row]]) as mock_request:
            result = backend.save_person_profile({"nick": "阿嫉", "county": "台南市", "country": ""})
        self.assertEqual(result["nick"], "阿嫉")
        self.assertEqual(mock_request.call_count, 2)
        self.assertIn("country", mock_request.call_args_list[0].kwargs["payload"])
        self.assertEqual(mock_request.call_args_list[1].kwargs["payload"], {"nickname": "阿嫉", "county": "台南市"})

    def test_save_does_not_swallow_other_missing_columns(self):
        from supabase_adapter import SupabaseRequestError
        backend = self._supabase_backend()
        other = SupabaseRequestError(
            "Supabase PATCH persons failed: 400 {\"code\":\"PGRST204\",\"message\":\"Could not find the 'nickname' column of 'persons' in the schema cache\"}",
            status_code=400,
            error_code="PGRST204",
        )
        with patch.object(backend, "_request", side_effect=other) as mock_request:
            with self.assertRaises(SupabaseRequestError):
                backend.save_person_profile({"nick": "阿嫉", "country": "TW"})
        self.assertEqual(mock_request.call_count, 1)

    def test_save_with_country_column_present_sends_country_once(self):
        backend = self._supabase_backend()
        with patch.object(backend, "_request", return_value=[{"id": PERSON_A, "country": "JP"}]) as mock_request:
            backend.save_person_profile({"country": "jp"})
        mock_request.assert_called_once()
        self.assertEqual(mock_request.call_args.kwargs["payload"], {"country": "JP"})

    def test_save_person_profile_with_no_fields_reads_current_row_instead_of_patching(self):
        backend = SupabaseAdapter(
            env={
                "MUNEA_DATABASE_PROVIDER": "supabase",
                "SUPABASE_URL": "https://example.supabase.co",
                "SUPABASE_SERVICE_ROLE_KEY": "service-role-test-key",
            },
            identity={"accountId": FAMILY_A, "personId": PERSON_A, "familyGroupId": FAMILY_A},
        )
        with patch.object(backend, "_first", return_value={"id": PERSON_A, "nickname": "阿嫉"}) as mock_first:
            with patch.object(backend, "_request") as mock_request:
                result = backend.save_person_profile({})
        mock_request.assert_not_called()
        mock_first.assert_called_once()
        self.assertEqual(result["nick"], "阿嫉")


class InputLengthLimitTests(unittest.TestCase):
    """資安檢測 4.1.5.4.1（2026-12-17）：使用者輸入存入前要有長度上限——超長的字不會被原樣存進去。"""

    LONG = "長" * 5000

    def test_clamp_nested_text_cuts_strings_and_keeps_structure(self):
        cleaned = server.clamp_nested_text({
            "name": self.LONG, "count": 3, "on": True, "none": None,
            "list": [self.LONG, 7, {"deep": self.LONG}],
            "k" * 500: "v",
        })
        self.assertEqual(len(cleaned["name"]), server.NESTED_TEXT_MAX)
        self.assertEqual((cleaned["count"], cleaned["on"], cleaned["none"]), (3, True, None))
        self.assertEqual(len(cleaned["list"][0]), server.NESTED_TEXT_MAX)
        self.assertEqual(cleaned["list"][1], 7)
        self.assertEqual(len(cleaned["list"][2]["deep"]), server.NESTED_TEXT_MAX)
        self.assertEqual(max(len(key) for key in cleaned), server.NESTED_KEY_MAX)
        # 正常長度的資料一個字都不動
        normal = {"title": "回診", "times": ["08:00", "20:00"], "dosage": "1 顆"}
        self.assertEqual(server.clamp_nested_text(normal), normal)

    def test_clamp_nested_text_stops_at_absurd_depth(self):
        nested = "x"
        for _ in range(40):
            nested = [nested]
        server.clamp_nested_text(nested)   # 不會無限往下、也不會丟例外

    def test_family_member_relationship_and_name_are_limited(self):
        member = server.normalize_family_member({
            "id": "m1", "displayName": self.LONG, "relationship": self.LONG,
            "permissions": {"note": self.LONG},
        })
        self.assertEqual(len(member["displayName"]), 40)
        self.assertEqual(len(member["relationship"]), 40)
        self.assertEqual(len(member["permissions"]["note"]), server.NESTED_TEXT_MAX)
        self.assertEqual(server.normalize_family_member({"id": "m2"})["relationship"], "family")

    def test_family_member_patch_relationship_is_limited_before_cloud_write(self):
        person_payload, _ = json_backend().family_member_patch_to_rows({"relationship": self.LONG, "displayName": self.LONG})
        self.assertEqual(len(person_payload["relationship"]), 40)
        self.assertEqual(len(person_payload["display_name"]), 80)

    def test_family_group_name_is_limited(self):
        with patch.object(server, "load_legacy_companion_profile", return_value=server.normalize_companion_profile({})):
            store = server.normalize_app_profile_store({"familyGroup": {"name": self.LONG, "members": []}})
            default_store = server.normalize_app_profile_store({})
        self.assertEqual(len(store["familyGroup"]["name"]), 40)
        self.assertEqual(default_store["familyGroup"]["name"], "Munea Care Circle")

    def test_family_activity_title_and_free_form_parts_are_limited(self):
        activity = server.normalize_family_activity({
            "title": self.LONG,
            "payload": {"place": self.LONG, "options": [self.LONG]},
            "result": {"winner": self.LONG},
            "participants": [{"personId": "p1", "response": {"answer": self.LONG}, "contribution": {"note": self.LONG}}],
        })
        self.assertEqual(len(activity["title"]), 120)
        self.assertEqual(len(activity["payload"]["place"]), server.NESTED_TEXT_MAX)
        self.assertEqual(len(activity["payload"]["options"][0]), server.NESTED_TEXT_MAX)
        self.assertEqual(len(activity["result"]["winner"]), server.NESTED_TEXT_MAX)
        self.assertEqual(len(activity["participants"][0]["response"]["answer"]), server.NESTED_TEXT_MAX)
        self.assertEqual(len(activity["participants"][0]["contribution"]["note"]), server.NESTED_TEXT_MAX)

    def test_family_state_save_does_not_store_oversized_text(self):
        handle = tempfile.NamedTemporaryFile(suffix=".json", delete=False)
        handle.write(b"{}")
        handle.close()
        try:
            with patch.object(server, "FAMILY_STATE_STORE_PATH", handle.name), \
                    patch.object(server, "data_backend", return_value=json_backend()):
                for key, value in (
                    ("visits", [{"title": self.LONG, "date": "2026-12-20"}]),
                    ("meds", [{"name": self.LONG, "slots": ["早餐後"]}]),
                    ("activities", [{"type": "event", "name": self.LONG, "place": self.LONG}]),
                    ("circle", [{"name": self.LONG, "relationship": self.LONG}]),
                ):
                    saved = server.family_state_response({"action": "save", "key": key, "value": value, "familyGroupId": "fam-test"})
                    self.assertTrue(saved["ok"], key)
                loaded = server.family_state_response({"action": "load", "familyGroupId": "fam-test"})["state"]
            self.assertEqual(len(loaded["visits"][0]["title"]), server.NESTED_TEXT_MAX)
            self.assertEqual(loaded["visits"][0]["date"], "2026-12-20")
            self.assertEqual(len(loaded["meds"][0]["name"]), server.NESTED_TEXT_MAX)
            self.assertEqual(loaded["meds"][0]["slots"], ["早餐後"])
            self.assertEqual(len(loaded["activities"][0]["place"]), server.NESTED_TEXT_MAX)
            self.assertEqual(len(loaded["circle"][0]["relationship"]), server.NESTED_TEXT_MAX)
            with open(handle.name, encoding="utf-8") as source:
                self.assertNotIn(self.LONG, source.read())
        finally:
            os.unlink(handle.name)

    def test_mood_log_limits_text_and_keeps_numeric_mood_key(self):
        saved = []
        with patch.object(server, "append_wellbeing_signal", side_effect=lambda signal: saved.append(signal) or signal), \
                patch.object(server, "append_product_event", return_value=None):
            server.wellbeing_log_response({"mood": self.LONG, "moodKey": 0, "moodColor": {"hex": self.LONG}})
            server.wellbeing_log_response({"mood": "平靜", "moodKey": self.LONG})
        self.assertEqual(len(saved[0]["mood"]), 40)
        self.assertEqual(saved[0]["moodKey"], 0)                 # 0＝開心，必須還是數字 0
        self.assertNotIsInstance(saved[0]["moodKey"], str)
        self.assertEqual(len(saved[0]["moodColor"]["hex"]), 80)
        self.assertEqual(saved[1]["mood"], "平靜")
        self.assertEqual(len(saved[1]["moodKey"]), 40)

    def test_product_event_properties_are_limited(self):
        with patch.object(server, "load_app_profile_store", return_value={"account": {"id": "a"}, "familyGroup": {"id": "f"}}):
            event = server.normalize_product_event({"eventName": "x", "properties": {"note": self.LONG, "n": 1}})
        self.assertEqual(len(event["properties"]["note"]), server.NESTED_TEXT_MAX)
        self.assertEqual(event["properties"]["n"], 1)


if __name__ == "__main__":
    unittest.main()

"""
Supabase-ready data adapter for Munea.

This module is intentionally stdlib-only for the current prototype. It keeps
Supabase service credentials on the backend side and lets server.py keep a JSON
fallback until the cloud project, auth, and seeded account/person ids are ready.
"""
import json
import hashlib
import os
import re
import threading
import time
import uuid
import urllib.error
import urllib.parse
import urllib.request

import localization
import notification_service


UUID_RE = re.compile(
    r"^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$",
    re.IGNORECASE,
)


# ── 雲端斷路器（跨 adapter 實例共用，因 data_backend() 每次重建 adapter）──
_CIRCUIT = {"open_until": 0.0}
_CIRCUIT_COOLDOWN = 20.0  # 秒：一次連線失敗後，這段時間內直接秒退走本地備份

# ── 缺表短記憶：某表回過 404(缺表) 就記著 30 秒，同批後續呼叫秒退不再白跑往返 ──
# 等 Codex 建好表、TTL 過期會自動重試恢復。
_MISSING_TABLES = {}
_MISSING_TTL = 30.0

# ── 演習腳本的保留帳號名（2026-07-29）──
# scripts/run-queue-burst-drill.py 與 run-runpod-failover-drill.py 建臨時帳號時用的固定名字。
# 兩支腳本現在建立當下就標 is_test_account，這份名單是收「腳本改版前留下的存量」——
# 演習中途斷線收屍不完全時，帳號列會留在正式庫，沒名單就會混進後台名冊看起來像真用戶。
# 新增演習腳本時，名字要一起加進來（也記得在腳本裡帶 is_test_account=True）。
DRILL_ACCOUNT_NAMES = ("Queue burst drill", "RunPod failover drill")


class SupabaseRequestError(RuntimeError):
    """Structured REST failure without weakening existing RuntimeError callers."""

    def __init__(
        self,
        message,
        *,
        error_kind="http_error",
        status_code=None,
        error_code=None,
    ):
        super().__init__(message)
        self.error_kind = error_kind
        self.status_code = status_code
        self.error_code = error_code


class FamilyStateCleanupError(RuntimeError):
    """刪帳號前清「留在別人家人圈裡的那幾格」沒清乾淨。

    訊息一律是固定字串、不串接底層錯誤：資料庫回的錯誤細節可能夾整列內容
    （整家人的健康數字），而這個例外會一路走到告警頻道。要分辨原因看 error_kind
    （固定詞彙：連線類別、version_conflict、still_present、row_unidentified、例外類別名）。"""

    def __init__(self, error_kind, cells_removed=0):
        super().__init__("account_deletion_family_state_cleanup_failed")
        self.error_kind = str(error_kind or "unknown")
        self.cells_removed = int(cells_removed or 0)


class CreditKeyTakenError(RuntimeError):
    """這個交易編號已經記在別的帳號底下（編號在資料庫是全站唯一）。"""


# 這幾種錯誤的「訊息」本身就會引用填進來的值（格式不對、太長），只留代碼
_VALUE_ECHO_ERROR_CODES = ("22",)


def safe_error_detail(raw, error_code=None):
    """資料庫回的錯誤只留代碼和訊息。details／hint 會附上整列內容（藥名、稱呼、記憶），
    這段文字會進雲端記錄和告警，所以不帶（2026-12-24 排查）。"""
    try:
        parsed = json.loads(raw)
    except (TypeError, ValueError):
        parsed = None
    if not isinstance(parsed, dict):
        # 不是資料庫的格式（閘道、代理的錯誤頁）：裡面不會有我們的資料列，留開頭方便查
        return str(raw or "")[:120]
    code = str(error_code or parsed.get("code") or "")
    if code.startswith(_VALUE_ECHO_ERROR_CODES):
        return code
    return " ".join(part for part in (code, str(parsed.get("message") or "")[:160]) if part)


# 這一次請求有沒有碰過「資料庫連不上」（每條執行緒各記各的，請求開始時歸零）
_REQUEST_HEALTH = threading.local()


def begin_request():
    _REQUEST_HEALTH.unreachable = False


def request_saw_unreachable():
    return bool(getattr(_REQUEST_HEALTH, "unreachable", False))


def _circuit_open():
    return time.time() < _CIRCUIT["open_until"]


def _trip_circuit():
    _CIRCUIT["open_until"] = time.time() + _CIRCUIT_COOLDOWN


def _reset_circuit():
    _CIRCUIT["open_until"] = 0.0


def _table_known_missing(table):
    until = _MISSING_TABLES.get(table)
    return until is not None and time.time() < until


def _mark_table_missing(table):
    _MISSING_TABLES[table] = time.time() + _MISSING_TTL


class SupabaseAdapter:
    def __init__(self, env=None, identity=None):
        self.env = env or os.environ
        identity = identity or {}
        self.request_scoped = bool(identity)
        self.url = (self.env.get("SUPABASE_URL") or "").rstrip("/")
        self.service_key = self.env.get("SUPABASE_SERVICE_ROLE_KEY") or ""
        self.provider = (self.env.get("MUNEA_DATABASE_PROVIDER") or "json").lower()
        # 環境裡的預設帳號只給「沒有登入身分」的情況用。登入的人缺哪一格就是空的：
        # 退出家人圈的人以前會掉進預設的示範圈，兩個這樣的人看得到彼此（2026-12-24 排查）。
        defaults = {} if identity else self.env
        self.account_id = identity.get("accountId") or identity.get("account_id") or defaults.get("MUNEA_SUPABASE_ACCOUNT_ID") or ""
        self.person_id = identity.get("personId") or identity.get("person_id") or defaults.get("MUNEA_SUPABASE_PERSON_ID") or ""
        self.family_group_id = identity.get("familyGroupId") or identity.get("family_group_id") or defaults.get("MUNEA_SUPABASE_FAMILY_GROUP_ID") or ""
        self.auth_user_id = identity.get("authUserId") or identity.get("auth_user_id") or ""

    def configured(self):
        return self.provider == "supabase" and bool(self.url) and bool(self.service_key)

    def _service_headers(self):
        headers = {
            "apikey": self.service_key,
            "content-type": "application/json",
        }
        # New Supabase secret keys are opaque API keys. Legacy service_role
        # keys are JWTs and still require the bearer header.
        if not self.service_key.startswith("sb_secret_"):
            headers["authorization"] = f"Bearer {self.service_key}"
        return headers

    def payload_account_id(self, value=None):
        """Never trust a client-supplied tenant id on an authenticated request."""
        return self.account_id if self.request_scoped else (value or self.account_id)

    def owns_account_id(self, account_id):
        return bool(self.request_scoped and self._is_uuid(account_id) and account_id == self.account_id)

    def owns_person_id(self, person_id):
        if not self.request_scoped or not self._is_uuid(person_id):
            return False
        return bool(self._first(
            "persons",
            {"id": f"eq.{person_id}", "account_id": f"eq.{self.account_id}", "select": "id"},
        ))

    def owns_family_group_id(self, family_group_id):
        if not self.request_scoped or not self._is_uuid(family_group_id):
            return False
        # A member invited into another account's circle legitimately operates
        # on that circle while retaining their own billing account.
        if family_group_id == self.family_group_id:
            return True
        return bool(self._first(
            "family_groups",
            {"id": f"eq.{family_group_id}", "account_id": f"eq.{self.account_id}", "select": "id"},
        ))

    def account_in_family_group(self, family_group_id):
        """這個帳號（任何一個沒刪掉的 person）現在還掛在這個家人圈嗎——有效的 family_memberships。

        跨帳號讀家人圈的門檻：被邀進別人圈的人（免費也可以，7/31 起）靠這一列進門；
        訂閱過期時 reconcile_billing_expiry 會刪掉外部 membership，刪了就進不來。
        """
        if not self.enabled() or not self._is_uuid(family_group_id or "") or not self._is_uuid(self.account_id or ""):
            return False
        people = self._select("persons", {
            "account_id": f"eq.{self.account_id}", "deleted_at": "is.null", "select": "id",
        }) or []
        person_ids = [p.get("id") for p in people if self._is_uuid(p.get("id") or "")]
        if not person_ids:
            return False
        return bool(self._first("family_memberships", {
            "family_group_id": f"eq.{family_group_id}",
            "person_id": f"in.({','.join(person_ids)})",
            "select": "id",
            "limit": "1",
        }))

    def is_account_owner(self):
        """Whether the authenticated, request-scoped user owns this account."""
        if not self.request_scoped or not self._is_uuid(self.auth_user_id):
            return False
        return bool(self._first(
            "account_members",
            {
                "account_id": f"eq.{self.account_id}",
                "user_id": f"eq.{self.auth_user_id}",
                "role": "eq.owner",
                "status": "eq.active",
                "select": "id",
            },
        ))

    def delete_scoped_account(self, auth_user_id):
        """Permanently delete an owner account and its Supabase Auth identity."""
        if not self.enabled() or not self.request_scoped:
            raise RuntimeError("Account deletion requires a request-scoped Supabase identity")
        if not self._is_uuid(auth_user_id) or auth_user_id != self.auth_user_id:
            raise PermissionError("account_deletion_identity_mismatch")

        owner = self._first(
            "account_members",
            {
                "account_id": f"eq.{self.account_id}",
                "user_id": f"eq.{auth_user_id}",
                "role": "eq.owner",
                "status": "eq.active",
                "select": "id",
            },
        )
        if not owner:
            raise PermissionError("account_deletion_owner_required")

        # 先清「留在別人家人圈裡、屬於自己的那幾格」，清不乾淨就整個停下來（帳號還在、可以再按一次）。
        # 放在刪帳號之前：帳號一刪，成員資格跟著連動刪，就再也查不到他待過哪幾個家人圈。
        try:
            family_state_cleanup = self._remove_own_cells_from_other_family_circles()
        except FamilyStateCleanupError as exc:
            self._record_family_state_cleanup_failure(auth_user_id, exc)
            raise
        family_state_cells_removed = family_state_cleanup["cellsRemoved"]
        family_state_details = {"familyStateCellsRemoved": family_state_cells_removed}
        if family_state_cleanup["skipped"]:
            # 沒清就放行的情況（這個環境沒有那張表）要留痕，不能無聲放行。
            family_state_details["familyStateCleanupSkipped"] = family_state_cleanup["skipped"]

        receipt_hash = hashlib.sha256(f"{self.account_id}:{auth_user_id}".encode("utf-8")).hexdigest()
        self._request(
            "POST",
            "audit_events",
            query={"select": "id"},
            payload={
                "account_id": self.account_id,
                "actor_user_id": auth_user_id,
                "event_type": "account_deletion_confirmed",
                "target_table": "accounts",
                "target_id": self.account_id,
                "details": {
                    "receiptHash": receipt_hash,
                    "scope": "account_and_cascading_personal_data",
                    # 只記清了幾格，不記是哪個家人圈、哪些人。
                    **family_state_details,
                },
            },
            prefer="return=minimal",
        )
        deleted = self._request(
            "DELETE",
            "accounts",
            query={"id": f"eq.{self.account_id}", "select": "id"},
            prefer="return=representation",
        )
        if not deleted:
            raise RuntimeError("Supabase account deletion did not delete an account row")

        auth_deleted = False
        auth_error = None
        try:
            self._delete_auth_user(auth_user_id)
            auth_deleted = True
        except Exception as exc:
            # Personal tables are already gone. Surface cleanup state without
            # pretending the Auth identity was removed too.
            auth_error = type(exc).__name__

        return {
            "accountDeleted": True,
            "authUserDeleted": auth_deleted,
            "cleanupRequired": not auth_deleted,
            "receiptHash": receipt_hash,
            "authCleanupError": auth_error,
            "familyStateCellsRemoved": family_state_cells_removed,
            "familyStateCleanupSkipped": family_state_cleanup["skipped"],
        }

    # family_state_entries 裡「按人分格」的鑰匙。整列掛在家人圈建立者的帳號底下，
    # 資料庫的連動刪除摸不到別人那一列 JSON 裡的某一格，所以刪帳號／匯出要自己處理：
    #   vitals、safetyContacts：{personId: 那個人的資料}
    #   circle：[{personId, name, relationship, …}]（家人圈名單，一人一筆）
    # 其餘鑰匙（meds／familyFeed／activities／visit／routine／wallet）是整家共用一份、
    # 裡面沒有記是誰的，分不出哪一筆屬於誰——刪帳號不動、匯出不放（寧可少刪、不帶別人的出去）。
    FAMILY_STATE_PERSON_KEYED = ("vitals", "safetyContacts")
    FAMILY_STATE_ROSTER_KEY = "circle"

    @classmethod
    def _split_person_from_family_state(cls, state_key, value, person_id):
        """把一個家人圈條目拆成（有沒有他那一格, 他那一格, 拿掉之後剩下的值）。

        形狀認不得（不是預期的物件／清單）一律回「沒有」、原值不動。"""
        if state_key in cls.FAMILY_STATE_PERSON_KEYED and isinstance(value, dict) and person_id in value:
            return True, value[person_id], {k: v for k, v in value.items() if k != person_id}
        if state_key == cls.FAMILY_STATE_ROSTER_KEY and isinstance(value, list):
            def is_mine(member):
                return isinstance(member, dict) and person_id in (member.get("personId"), member.get("id"))
            mine = [member for member in value if is_mine(member)]
            if mine:
                return True, mine, [member for member in value if not is_mine(member)]
        return False, None, value

    FAMILY_STATE_ROW_SELECT = "id,account_id,family_group_id,state_key,value,updated_at"
    # 同一列寫回最多試幾次（每次都要「這一列還是我讀到的那一版」才寫得進去）。
    FAMILY_STATE_CLEANUP_WRITE_ATTEMPTS = 3
    # 最多清幾輪。每一輪清完都重讀複查；最後一輪清完還複查到本人就停下來、不刪帳號。
    FAMILY_STATE_CLEANUP_ROUNDS = 2

    def _family_state_query_for_groups(self, family_group_ids):
        keys = ",".join(self.FAMILY_STATE_PERSON_KEYED + (self.FAMILY_STATE_ROSTER_KEY,))
        return {
            "family_group_id": f"in.({','.join(family_group_ids)})",
            "state_key": f"in.({keys})",
            "select": self.FAMILY_STATE_ROW_SELECT,
        }

    def _remove_own_cells_from_other_family_circles(self):
        """刪帳號前：把本人留在「別人帳號的家人圈」裡的那幾格拿掉。

        回 {"cellsRemoved": 清掉幾格（被別人寫回來又重清的也算一次）, "skipped": None 或沒清就放行的原因}。
        只改有他那一格的那幾列的 value，一次一列；不刪整列、不碰其他人的格子。
        自己帳號底下的家人圈不處理——那整個會跟著帳號連動刪，維持原本的行為。
        沒清乾淨一律丟 FamilyStateCleanupError（固定訊息、不夾底層錯誤細節），呼叫端不會往下刪帳號。"""
        if not self._is_uuid(self.person_id):
            raise PermissionError("account_deletion_identity_mismatch")
        progress = {"cellsRemoved": 0, "skipped": None}
        try:
            self._run_family_state_cleanup(progress)
        except FamilyStateCleanupError as exc:
            exc.cells_removed = progress["cellsRemoved"]
            raise
        except SupabaseRequestError as exc:
            raise FamilyStateCleanupError(exc.error_kind, progress["cellsRemoved"]) from None
        except Exception as exc:
            raise FamilyStateCleanupError(type(exc).__name__, progress["cellsRemoved"]) from None
        return progress

    def _run_family_state_cleanup(self, progress):
        memberships = self._select(
            "family_memberships",
            {"person_id": f"eq.{self.person_id}", "select": "family_group_id"},
        ) or []
        group_ids = sorted({
            row.get("family_group_id") for row in memberships
            if self._is_uuid(row.get("family_group_id") or "")
        })
        if not group_ids:
            return
        query = self._family_state_query_for_groups(group_ids)
        for round_index in range(self.FAMILY_STATE_CLEANUP_ROUNDS + 1):
            try:
                entries = self._select("family_state_entries", query) or []
            except SupabaseRequestError as exc:
                if exc.error_kind == "missing_table" and round_index == 0:
                    # 這個環境沒有這張表＝沒有任何一格可清，不擋刪帳號；但要留痕（呼叫端寫進稽核紀錄）。
                    progress["skipped"] = "missing_table"
                    return
                raise
            pending = [
                row for row in entries
                if row.get("account_id") != self.account_id
                and self._split_person_from_family_state(row.get("state_key"), row.get("value"), self.person_id)[0]
            ]
            if not pending:
                return  # 複查通過：三把鑰匙裡都沒有本人了
            if round_index == self.FAMILY_STATE_CLEANUP_ROUNDS:
                # 清了又被寫回來、清了又被寫回來：不在「還看得到他」的情況下刪帳號。
                raise FamilyStateCleanupError("still_present")
            for row in pending:
                if self._remove_person_from_family_state_row(row):
                    progress["cellsRemoved"] += 1

    def _remove_person_from_family_state_row(self, row):
        """把本人那一格從這一列拿掉。回 True＝拿掉了；False＝這一列已經沒有他（或整列不在了）。

        寫回的條件帶上讀到的 updated_at（007 的觸發器每次修改都會更新它）：
        讀完之後別人改過這一列，就寫不進去——重讀、重算、再寫，不拿舊內容蓋掉別人剛寫的新值。"""
        for _attempt in range(self.FAMILY_STATE_CLEANUP_WRITE_ATTEMPTS):
            found, _mine, rest = self._split_person_from_family_state(
                row.get("state_key"), row.get("value"), self.person_id,
            )
            if not found:
                return False
            row_id = row.get("id")
            version = row.get("updated_at")
            if not self._is_uuid(row_id or "") or not version:
                raise FamilyStateCleanupError("row_unidentified")
            patched = self._request(
                "PATCH",
                "family_state_entries",
                query={"id": f"eq.{row_id}", "updated_at": f"eq.{version}", "select": "id"},
                payload={"value": rest},
                prefer="return=representation",
            )
            if patched:
                return True
            row = self._first("family_state_entries", {"id": f"eq.{row_id}", "select": self.FAMILY_STATE_ROW_SELECT})
            if not row:
                return False
        raise FamilyStateCleanupError("version_conflict")

    def _record_family_state_cleanup_failure(self, auth_user_id, error):
        """清理失敗留痕：只記已清格數與錯誤類別，不記內容、不記是哪個家人圈。留痕本身失敗不蓋掉原本的失敗。"""
        try:
            self._request(
                "POST",
                "audit_events",
                query={"select": "id"},
                payload={
                    "account_id": self.account_id,
                    "actor_user_id": auth_user_id,
                    "event_type": "account_deletion_family_state_cleanup_failed",
                    "target_table": "accounts",
                    "target_id": self.account_id,
                    "details": {
                        "familyStateCellsRemoved": error.cells_removed,
                        "errorKind": error.error_kind,
                    },
                },
                prefer="return=minimal",
            )
        except Exception:
            pass

    def export_scoped_personal_data(self):
        """Build a portable export for only the authenticated person's data."""
        if not self.enabled() or not self.request_scoped:
            raise RuntimeError("Personal export requires a request-scoped Supabase identity")
        if not self._is_uuid(self.auth_user_id) or not self._is_uuid(self.person_id):
            raise PermissionError("privacy_export_identity_mismatch")

        def rows(table, query):
            try:
                return self._select(table, {**query, "select": query.get("select") or "*"}) or []
            except Exception as exc:
                # Older environments may not have every additive migration yet.
                if getattr(exc, "code", None) == 404 or "404" in str(exc) or "does not exist" in str(exc):
                    return []
                raise

        account = rows("accounts", {
            "id": f"eq.{self.account_id}",
            "select": "id,name,locale,preferred_languages,created_at,updated_at",
        })
        membership = rows("account_members", {
            "account_id": f"eq.{self.account_id}",
            "user_id": f"eq.{self.auth_user_id}",
            "select": "id,account_id,user_id,role,status,created_at,updated_at",
        })
        person_base = "id,account_id,display_name,relationship,locale,timezone,is_primary_care_recipient,region_code,attributes,created_at,updated_at"
        person_query = {"id": f"eq.{self.person_id}", "account_id": f"eq.{self.account_id}"}
        # 本人在個人資料卡填的稱呼、姓名、生日、所在地也是他的資料；欄位還沒建的環境退回原本那組
        person = rows("persons", {
            **person_query,
            "select": person_base + ",profile_name,nickname,birth_year,birth_month,county,district,country",
        }) or rows("persons", {**person_query, "select": person_base})
        family_memberships = rows("family_memberships", {
            "person_id": f"eq.{self.person_id}",
            "select": "id,account_id,family_group_id,person_id,role,permissions,created_at,updated_at",
        })
        family_groups = []
        for group_id in sorted({row.get("family_group_id") for row in family_memberships if self._is_uuid(row.get("family_group_id") or "")}):
            family_groups.extend(rows("family_groups", {
                "id": f"eq.{group_id}",
                "select": "id,name,created_at,updated_at",
            }))

        person_tables = {
            "companionProfiles": ("companion_profiles", "*"),
            "routineReminders": ("routine_reminders", "*"),
            "medicationDoseEvents": ("medication_dose_events", "*"),
            "voiceSessions": ("voice_sessions", "*"),
            "conversationSummaries": ("conversation_summaries", "*"),
            "safetyEvents": ("safety_events", "*"),
            "productEvents": ("product_events", "*"),
            "dailyUserMetrics": ("daily_user_metrics", "*"),
            "voiceSessionMetrics": ("voice_session_metrics", "*"),
            "reminderEvents": ("reminder_events", "*"),
            "familyInteractionEvents": ("family_interaction_events", "*"),
            "memoryItems": ("memory_items", "id,account_id,person_id,source_conversation_summary_id,memory_type,content,source,confidence,importance,sensitivity,consent_scope,valid_from,valid_until,last_confirmed_at,supersedes_memory_id,metadata,created_at,updated_at"),
            "perceptionSnapshots": ("perception_snapshots", "*"),
            "wellbeingSignals": ("wellbeing_signals", "*"),
            "consentRecords": ("consent_records", "*"),
            "familyActivityParticipation": ("family_activity_participants", "*"),
        }
        personal = {
            key: rows(table, {
                "account_id": f"eq.{self.account_id}",
                "person_id": f"eq.{self.person_id}",
                "select": select,
                "order": "created_at.asc",
                "limit": "5000",
            })
            for key, (table, select) in person_tables.items()
        }
        # 家人圈共用狀態裡屬於本人的那一格（健康數字、緊急聯絡人、名單上自己那一筆）。
        # 整列掛在家人圈建立者帳號底下、裡面有其他家人的格子，所以只挑本人那一格放進副本。
        family_state_entries = []
        family_group_ids = sorted({
            row.get("family_group_id") for row in family_memberships
            if self._is_uuid(row.get("family_group_id") or "")
        })
        if family_group_ids:
            for row in rows("family_state_entries", self._family_state_query_for_groups(family_group_ids)):
                found, mine, _rest = self._split_person_from_family_state(
                    row.get("state_key"), row.get("value"), self.person_id,
                )
                if found:
                    family_state_entries.append({
                        "familyGroupId": row.get("family_group_id"),
                        "stateKey": row.get("state_key"),
                        "value": mine,
                    })
        family_state_entries.sort(key=lambda entry: (entry["familyGroupId"] or "", entry["stateKey"] or ""))
        personal["familyStateEntries"] = family_state_entries
        account_tables = {
            "subscription": "subscription_ledger",
            "usage": "usage_ledger",
            "creditWallets": "credit_wallets",
            "creditTransactions": "credit_transactions",
            "creditLedger": "credit_ledger",
            "privacyRequests": "privacy_requests",
        }
        account_data = {
            key: rows(table, {
                "account_id": f"eq.{self.account_id}",
                "select": "*",
                "order": "created_at.asc",
                "limit": "5000",
            })
            for key, table in account_tables.items()
        }
        # 傳出去、收到的家人傳話，還有送過的意見（含附圖）也是本人的資料
        personal["familyRelays"] = rows("family_relay_messages", {
            "or": f"(sender_person_id.eq.{self.person_id},recipient_person_id.eq.{self.person_id})",
            "select": "id,sender_label,recipient_label,content,status,created_at,delivered_at",
            "order": "created_at.asc",
            "limit": "5000",
        })
        personal["feedback"] = rows("feedback_items", {
            "account_id": f"eq.{self.account_id}",
            "person_id": f"eq.{self.person_id}",
            "select": "id,type,category,content,score,image_data_url,created_at",
            "order": "created_at.asc",
            "limit": "1000",
        })
        account_data["auditEvents"] = rows("audit_events", {
            "account_id": f"eq.{self.account_id}",
            "actor_user_id": f"eq.{self.auth_user_id}",
            "select": "id,event_type,target_table,target_id,details,created_at",
            "order": "created_at.asc",
            "limit": "5000",
        })
        return {
            "schemaVersion": 1,
            "scope": "authenticated_person_and_owned_billing_account",
            "account": account[0] if account else None,
            "accountMembership": membership[0] if membership else None,
            "person": person[0] if person else None,
            "familyMemberships": family_memberships,
            "familyGroups": family_groups,
            "personalData": personal,
            "billingAndPrivacy": account_data,
        }

    def _delete_auth_user(self, auth_user_id):
        if not self.configured() or not self._is_uuid(auth_user_id):
            raise RuntimeError("Supabase Auth admin deletion is not configured")
        url = f"{self.url}/auth/v1/admin/users/{urllib.parse.quote(auth_user_id)}?should_soft_delete=false"
        headers = self._service_headers()
        req = urllib.request.Request(url, headers=headers, method="DELETE")
        try:
            with urllib.request.urlopen(req, timeout=4) as resp:
                if resp.status not in (200, 204):
                    raise RuntimeError(f"Supabase Auth user deletion failed: {resp.status}")
        except urllib.error.HTTPError as exc:
            detail = exc.read().decode("utf-8", "replace")[:300]
            raise RuntimeError(f"Supabase Auth user deletion failed: {exc.code} {detail}") from exc

    def close_expired_calls(self):
        """把超過 45 秒沒心跳的通話結帳收掉（資料庫函式自己鎖、重複叫沒關係）。回收掉幾通。"""
        result = self._request("POST", "rpc/munea_call_reap_expired", payload={})
        if isinstance(result, list):
            result = result[0] if result else 0
        if isinstance(result, dict):
            result = result.get("munea_call_reap_expired")
        return int(result or 0)

    def touch_account_last_seen(self, account_id=None):
        """App 開機蓋上線章（免費帳號閒置清理的主要訊號）。

        /account-bootstrap 成功後呼叫；失敗不擋開機流程（呼叫端 try/except）。
        """
        target = account_id or self.account_id
        if not self.enabled() or not self._is_uuid(target):
            return False
        self._request(
            "PATCH",
            "accounts",
            query={"id": f"eq.{target}"},
            payload={"last_seen_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())},
            prefer="return=minimal",
        )
        return True

    def run_free_account_retention(self, inactive_days=60, warning_lead_days=7,
                                   max_deletions=20, dry_run=True):
        """免費帳號閒置清理：跑資料庫函式，真刪時順手清孤兒 Auth 登入身分。

        資料庫函式（024）管兩段式警示／刪除與五道排除；帳號列刪掉後，
        Auth 登入身分照 delete_scoped_account 既有路走 Admin API 刪，
        刪不掉不假裝成功——cleanupRequired 帶回去給呼叫端告警。
        """
        if not self.enabled():
            raise RuntimeError("Supabase adapter is not configured for retention runs")
        result = self._request(
            "POST",
            "rpc/munea_run_free_account_retention",
            payload={
                "p_inactive_days": int(inactive_days),
                "p_warning_lead_days": int(warning_lead_days),
                "p_max_deletions": int(max_deletions),
                "p_dry_run": bool(dry_run),
            },
        ) or {}
        cleanup = {"attempted": 0, "deleted": 0, "failed": []}
        if not dry_run:
            seen = set()
            for uid in result.get("authUserIdsToCleanup") or []:
                uid = str(uid)
                if uid in seen or not self._is_uuid(uid):
                    continue
                seen.add(uid)
                cleanup["attempted"] += 1
                try:
                    self._delete_auth_user(uid)
                    cleanup["deleted"] += 1
                except Exception as exc:
                    cleanup["failed"].append({"authUserId": uid, "error": type(exc).__name__})
        result["authCleanup"] = cleanup
        result["cleanupRequired"] = bool(cleanup["failed"])
        return result

    def _fetch_auth_users_map(self, wanted_ids, per_page=200, max_pages=10):
        """一次撈 GoTrue 使用者清單建索引 → {authUserId: user}，取代「一戶問一次」。

        名冊要顯示「這一戶是誰登入的」，登入資料在 GoTrue（不是一般資料表），沒辦法跟其他表
        一起 in.() 批次查。舊法逐一問，一戶一次來回——6 戶實測就佔掉整支名冊約七成時間，
        戶數上去照樣會撞後台 15 秒逾時（#329 只解了另一半）。

        改用列表接口分頁掃，想找的都找到就提早停。
        上限 max_pages 是保險：使用者數遠超過 per_page × max_pages 時不再往下掃，
        沒撈到的那幾戶回退成逐一查（呼叫端負責），寧可慢一點也不讓名冊整個掛掉。
        任何失敗回空 dict，呼叫端照舊逐一查。"""
        wanted = {str(i) for i in (wanted_ids or []) if i}
        if not self.configured() or not wanted:
            return {}
        found = {}
        for page in range(1, max_pages + 1):
            url = f"{self.url}/auth/v1/admin/users?page={page}&per_page={int(per_page)}"
            req = urllib.request.Request(url, headers=self._service_headers(), method="GET")
            try:
                with urllib.request.urlopen(req, timeout=8) as resp:
                    payload = json.loads(resp.read().decode("utf-8"))
            except Exception:
                break
            users = payload.get("users") if isinstance(payload, dict) else payload
            if not isinstance(users, list) or not users:
                break
            for user in users:
                uid = str((user or {}).get("id") or "")
                if uid in wanted:
                    found[uid] = user
            if len(found) >= len(wanted) or len(users) < per_page:
                break
        return found

    def _fetch_auth_user(self, auth_user_id):
        """GoTrue Admin 單一 user 查詢，回整個 user 物件（測試帳號網域判準＋名冊會員資料共用）。
        任何失敗（逾時／找不到／格式異常）一律回 None，不讓名冊或分析請求被單一查詢拖垮。"""
        if not self.configured() or not self._is_uuid(auth_user_id):
            return None
        url = f"{self.url}/auth/v1/admin/users/{urllib.parse.quote(auth_user_id)}"
        req = urllib.request.Request(url, headers=self._service_headers(), method="GET")
        try:
            with urllib.request.urlopen(req, timeout=4) as resp:
                payload = json.loads(resp.read().decode("utf-8"))
        except Exception:
            return None
        # GoTrue 舊版包一層 {"user": {...}}，新版直接回 user 物件；兩種都接。
        user = payload.get("user") if isinstance(payload, dict) and isinstance(payload.get("user"), dict) else payload
        return user if isinstance(user, dict) else None

    def _fetch_auth_user_email(self, auth_user_id):
        """只取 email 的薄包裝（網域判準用）。"""
        return (self._fetch_auth_user(auth_user_id) or {}).get("email")

    @staticmethod
    def auth_user_to_owner(user):
        """把 GoTrue user 物件收斂成後台名冊要顯示的「這個帳號是誰登入的」四欄。

        signInMethod 取 app_metadata.provider（Google／Apple／Email）；Apple 選「隱藏我的電子郵件」
        時 email 會是 @privaterelay.appleid.com 轉信地址——那是 Apple 給的上限，不是我們漏抓，
        所以另外標 emailIsPrivateRelay 讓後台老實顯示「Apple 隱藏信箱」而不是假裝拿到真信箱。"""
        user = user or {}
        metadata = user.get("user_metadata") or {}
        email = (user.get("email") or "").strip()
        provider = (user.get("app_metadata") or {}).get("provider") or ""
        return {
            "authUserId": user.get("id") or "",
            "email": email,
            "emailIsPrivateRelay": email.lower().endswith("@privaterelay.appleid.com"),
            "signInMethod": provider,
            "signInName": metadata.get("name") or metadata.get("full_name") or "",
            "signedUpAt": user.get("created_at"),
            "lastSignInAt": user.get("last_sign_in_at"),
        }

    def enabled(self):
        return (
            self.configured()
            and self._is_uuid(self.account_id)
            and self._is_uuid(self.person_id)
        )

    def resolve_auth_identity(self, auth_user_id):
        """Resolve an authenticated user to one account-scoped data identity."""
        if not self.configured():
            return None
        if not self._is_uuid(auth_user_id):
            raise RuntimeError("A valid auth user id is required for account scoping")

        member = self._first(
            "account_members",
            {"user_id": f"eq.{auth_user_id}", "status": "eq.active", "select": "*"},
        )
        account_id = (member or {}).get("account_id")
        if not self._is_uuid(account_id):
            return None

        person = self._first(
            "persons",
            {"account_id": f"eq.{account_id}", "auth_user_id": f"eq.{auth_user_id}", "select": "*"},
        )
        if not person:
            person = self._first(
                "persons",
                {"account_id": f"eq.{account_id}", "is_primary_care_recipient": "eq.true", "select": "*"},
            )
        person_id = (person or {}).get("id")
        if not self._is_uuid(person_id):
            return None

        # A person may retain their own subscription account while joining one
        # other family's circle.  The latest membership is the active circle;
        # the initial self-membership remains as the user's standalone fallback.
        membership = self._first(
            "family_memberships",
            {"person_id": f"eq.{person_id}", "select": "*", "order": "created_at.desc", "limit": "1"},
        )
        family_group_id = (membership or {}).get("family_group_id") or ""
        return {
            "accountId": account_id,
            "personId": person_id,
            "familyGroupId": family_group_id if self._is_uuid(family_group_id) else "",
            "authUserId": auth_user_id,
        }

    def status(self):
        missing = []
        if self.provider != "supabase":
            missing.append("MUNEA_DATABASE_PROVIDER=supabase")
        if not self.url:
            missing.append("SUPABASE_URL")
        if not self.service_key:
            missing.append("SUPABASE_SERVICE_ROLE_KEY")
        if not self._is_uuid(self.account_id):
            missing.append("MUNEA_SUPABASE_ACCOUNT_ID")
        if not self._is_uuid(self.person_id):
            missing.append("MUNEA_SUPABASE_PERSON_ID")
        return {
            "provider": "supabase" if self.provider == "supabase" else "json",
            "enabled": self.enabled(),
            "missing": missing,
            "tables": [
                "accounts",
                "account_members",
                "persons",
                "family_groups",
                "family_memberships",
                "companion_profiles",
                "subscription_ledger",
                "usage_ledger",
                "privacy_requests",
                "product_events",
                "daily_user_metrics",
                "voice_session_metrics",
                "reminder_events",
                "family_interaction_events",
                "cost_ledger",
                "admin_notes",
                "memory_items",
                "perception_snapshots",
                "ai_brain_runs",
                "companion_persona_templates",
                "companion_relationship_states",
                "entitlement_policy_versions",
                "credit_wallets",
                "credit_transactions",
                "credit_ledger",
                "family_invitations",
                "consent_records",
                "wellbeing_signals",
                "family_state_entries",
                "family_activities",
                "family_activity_participants",
                "medication_dose_events",
                "family_relay_messages",
                "push_devices",
                "notification_events",
                "notification_deliveries",
                "notification_settings",
                "enterprise_clients",
                "enterprise_seats",
                "enterprise_seat_events",
                "enterprise_invoices",
            ],
        }

    def check_table(self, table):
        if not self.enabled():
            return False
        select_columns = {
            "companion_persona_templates": "template_id",
            "entitlement_policy_versions": "policy_key",
            "notification_settings": "person_id",
        }
        column = select_columns.get(table, "id")
        self._request("GET", table, query={"select": column, "limit": "1"})
        return True

    def load_companion_profile(self):
        if not self.enabled():
            return None
        rows = self._select("companion_profiles", {"person_id": f"eq.{self.person_id}", "select": "*", "limit": "1"})
        if not rows:
            return None
        return self.companion_row_to_profile(rows[0])

    def load_app_profile_store(self):
        if not self.enabled():
            return None
        account = self._first("accounts", {"id": f"eq.{self.account_id}", "select": "*"})
        person = self._first("persons", {"id": f"eq.{self.person_id}", "select": "*"})
        family_group = self._load_family_group()
        members = self._load_family_members(family_group["id"] if family_group else None)
        companion = self.load_companion_profile() or {}
        locale_context = localization.locale_context_from_account(account, person)
        return {
            "schemaVersion": 1,
            "account": {
                "id": self.account_id,
                "locale": locale_context["uiLocale"],
                "preferredLanguages": locale_context["preferredLanguages"],
                "localeContext": locale_context,
                "createdAt": (account or {}).get("created_at"),
            },
            "familyGroup": {
                "id": (family_group or {}).get("id") or self.family_group_id or "",
                "name": (family_group or {}).get("name") or "Munea Care Circle",
                "members": members or [self.person_row_to_member(person, role="primary_user")],
            },
            "primaryCareRecipientId": self.person_id,
            "companionProfiles": {
                self.person_id: companion,
            },
            "updatedAt": (account or {}).get("updated_at") or (person or {}).get("updated_at"),
        }

    def load_admin_accounts(self, query=None, limit=50):
        if not self.enabled():
            return None
        query = (query or "").strip()
        limit = max(1, min(200, int(limit or 50)))
        filters = {"select": "*", "order": "created_at.desc", "limit": str(limit)}
        if query:
            if self._is_uuid(query):
                filters["or"] = f"(id.eq.{query},name.ilike.*{query}*)"
            else:
                filters["name"] = f"ilike.*{query}*"
        rows = self._select("accounts", filters) or []
        account_ids = [account.get("id") for account in rows if account.get("id")]
        # 2026-07-29 改批次查詢：原本每一戶各查四次（家庭圈／主要使用者／家人／陪伴角色），
        # 12 戶就要 49 次來回、實測 6.7 秒；照這個斜率大約 30 戶起，後台名冊就會撞上前端 15 秒
        # 逾時、整頁讀不出來。改成四張表各查一次、在記憶體裡歸戶，總來回固定 5 次不隨戶數成長。
        groups_by_account, persons_by_account = {}, {}
        memberships_by_account, companions_by_person = {}, {}
        if account_ids:
            id_str = ",".join(account_ids)
            in_filter = f"in.({id_str})"
            for row in self._select("family_groups", {"account_id": in_filter, "select": "*"}) or []:
                # 一戶多個家庭圈時取第一筆，跟原本 limit=1 的行為一致
                groups_by_account.setdefault(row.get("account_id"), row)
            for row in self._select(
                "persons",
                {"account_id": in_filter, "is_primary_care_recipient": "eq.true", "select": "*"},
            ) or []:
                persons_by_account.setdefault(row.get("account_id"), row)
            for row in self._select("family_memberships", {"account_id": in_filter, "select": "*"}) or []:
                memberships_by_account.setdefault(row.get("account_id"), []).append(row)
            for row in self._select("companion_profiles", {"account_id": in_filter, "select": "*"}) or []:
                companions_by_person.setdefault((row.get("account_id"), row.get("person_id")), row)

        summaries = []
        for account in rows:
            account_id = account.get("id")
            family_group = groups_by_account.get(account_id)
            primary_person = persons_by_account.get(account_id)
            # 原本只撈「屬於這一戶當前家庭圈」的成員——批次撈回來後在記憶體裡照樣過濾，不放寬。
            memberships = []
            if family_group and family_group.get("id"):
                memberships = [m for m in memberships_by_account.get(account_id, [])
                               if m.get("family_group_id") == family_group.get("id")]
            companion = None
            if primary_person and primary_person.get("id"):
                companion = companions_by_person.get((account_id, primary_person.get("id")))
            summaries.append(self.admin_account_rows_to_summary(account, family_group, primary_person, memberships, companion))
        # 測試帳號判準（2026-07-21 補）：email @munea.net 網域 union 人工標記，只查一次（不逐列查），
        # 標成 isTestAccount 給名冊隱藏／分析排除共用；查失敗一律 fail-open（見 resolve_test_account_signals）。
        signals = self.resolve_test_account_signals(account_ids=account_ids)
        test_ids = (signals.get("domainTestIds") or set()) | (signals.get("manualTestIds") or set())
        owners = signals.get("ownersByAccount") or {}
        for summary in summaries:
            account_id = summary.get("accountId")
            summary["isTestAccount"] = account_id in test_ids
            # 後台名冊要能回答「這一戶是誰登入的」：email／登入方式／註冊時間／最後登入。
            # 查不到 owner（例如演習腳本留下的孤兒帳號列）就給空殼，讓前端顯示「查無登入身分」，
            # 不要無聲留白讓人以為系統壞了。
            summary["owner"] = owners.get(account_id) or {
                "authUserId": "", "email": "", "emailIsPrivateRelay": False,
                "signInMethod": "", "signInName": "", "signedUpAt": None, "lastSignInAt": None,
            }
        return summaries

    def resolve_test_account_signals(self, account_ids=None, limit=200):
        """算出測試帳號 ID 集合（不含 family/person/companion 這些重欄位，跟 load_admin_accounts
        分開走一支輕量方法，讓 server.py 的分析排除快取可以低成本重算，不必每次都跑整份名冊 N+1 查詢）。
        兩路判準：
          - domainTestIds：帳號 owner（account_members role=owner status=active）的 Supabase Auth
            email 屬 @munea.net 網域（走 GoTrue Admin 逐一查，量少可控——bounded 到傳入/掃描的帳號數）。
          - manualTestIds：accounts.is_test_account=true（人工標記，欄位需先跑
            supabase/sql/023_test_account_flag.sql；沒跑會查詢失敗，這裡吞掉當作沒有標記，不炸整支）。
        account_ids=None 時自行掃描最近 limit 筆帳號（供 server.py 分析排除快取用）；
        帶入 account_ids 時只查那批（供 load_admin_accounts 用自己已經撈到的那一頁帳號）。
        任何一步失敗都 fail-open，回空集合，不誤傷正常帳號、也不讓呼叫端被拖垮。"""
        domain_ids, manual_ids = set(), set()
        if not self.enabled():
            return {"domainTestIds": domain_ids, "manualTestIds": manual_ids}
        if account_ids is None:
            try:
                limit = max(1, min(500, int(limit or 200)))
                rows = self._select("accounts", {"select": "id", "order": "created_at.desc", "limit": str(limit)}) or []
                account_ids = [r.get("id") for r in rows if r.get("id")]
            except Exception:
                account_ids = []
        else:
            account_ids = [aid for aid in account_ids if aid]
        if not account_ids:
            return {"domainTestIds": domain_ids, "manualTestIds": manual_ids}
        id_str = ",".join(account_ids)
        try:
            flagged = self._select("accounts", {"select": "id", "is_test_account": "eq.true", "id": f"in.({id_str})"})
            manual_ids = {r.get("id") for r in (flagged or []) if r.get("id")}
        except Exception:
            pass  # is_test_account 欄位可能還沒 migrate，人工標記先當沒有，不影響網域判準那條
        # 演習保留名字（2026-07-29 補）：壓力／故障演習腳本建的帳號名字是寫死的常數，
        # 演習中途斷線時收屍不完全，帳號列會留在正式庫混進用戶名冊。腳本已改成建立當下就標
        # is_test_account，但「腳本改版前留下的存量」沒有那面旗子——靠名字補一條判準收乾淨。
        # 這是保留字，不是模糊比對：真實用戶不會把家庭帳號取名叫「Queue burst drill」。
        try:
            drill_names = ",".join(f'"{name}"' for name in DRILL_ACCOUNT_NAMES)
            named = self._select(
                "accounts",
                {"select": "id,name", "id": f"in.({id_str})", "name": f"in.({drill_names})"},
            ) or []
            manual_ids |= {r.get("id") for r in named if r.get("id")}
        except Exception:
            pass
        owners = {}
        try:
            memberships = self._select(
                "account_members",
                {"account_id": f"in.({id_str})", "role": "eq.owner", "status": "eq.active", "select": "account_id,user_id"},
            ) or []
            # 先用列表接口一次撈；沒撈到的（使用者數超過掃描上限那種）才逐一補問。
            owner_user_ids = [m.get("user_id") for m in memberships if m.get("user_id")]
            checked_users = dict(self._fetch_auth_users_map(owner_user_ids))
            for m in memberships:
                account_id, user_id = m.get("account_id"), m.get("user_id")
                if not account_id or not user_id:
                    continue
                if user_id not in checked_users:
                    checked_users[user_id] = self._fetch_auth_user(user_id)
                user = checked_users[user_id] or {}
                owners[account_id] = self.auth_user_to_owner(user) if user else {"authUserId": user_id}
                email = user.get("email")
                if email and str(email).strip().lower().endswith("@munea.net"):
                    domain_ids.add(account_id)
        except Exception:
            pass
        # ownersByAccount 順帶回去給名冊用（同一趟 GoTrue 查詢，不為了顯示 email 多打一輪）。
        return {"domainTestIds": domain_ids, "manualTestIds": manual_ids, "ownersByAccount": owners}

    def set_account_test_flag(self, account_id, is_test):
        """人工標記／取消標記帳號為測試帳號（accounts.is_test_account）。只影響「名冊隱藏＋分析
        數據排除」判準，不動任何帳務／方案／聊天資料。欄位需先跑
        supabase/sql/023_test_account_flag.sql；沒跑會丟 SupabaseRequestError，呼叫端（server.py）
        接住轉成好懂的錯誤碼，提示先跑 migration。"""
        if not self.enabled():
            raise RuntimeError("Supabase adapter is not configured")
        if not self._is_uuid(account_id):
            raise RuntimeError("A valid account id is required")
        rows = self._request(
            "PATCH",
            "accounts",
            query={"id": f"eq.{account_id}", "select": "id,is_test_account"},
            payload={"is_test_account": bool(is_test)},
            prefer="return=representation",
        )
        return rows[0] if rows else None

    def admin_delete_test_account(self, account_id, actor=None):
        """後台永久刪除一個測試帳號（帳號列＋連動個人資料＋Supabase Auth 登入身分）。

        跟 delete_scoped_account（用戶自己刪自己、需要本人登入身分）分開兩支：這支是維運端清場用的，
        身分驗證由 server.py 的後台通行碼那層負責，這裡負責「不准誤刪真客戶」這道業務閘——

          只有 accounts.is_test_account = true 的帳號才刪得掉。

        要刪真實用戶帳號一律走用戶自己的刪除流程或隱私請求，維運端不開後門；想刪測試帳號就先在後台
        勾「標記為測試帳號」，兩個動作分開＝手滑點錯也刪不掉付費客戶。
        刪除前寫 audit_events 留痕；Auth 登入身分刪不掉時老實回報 cleanupRequired，不假裝乾淨。"""
        if not self.configured():
            raise RuntimeError("Supabase adapter is not configured")
        if not self._is_uuid(account_id):
            raise RuntimeError("A valid account id is required")

        account = self._first("accounts", {"id": f"eq.{account_id}", "select": "id,name,is_test_account", "limit": "1"})
        if not account:
            raise LookupError("account_not_found")
        if not account.get("is_test_account"):
            raise PermissionError("account_deletion_requires_test_flag")

        owner_ids = []
        try:
            members = self._select(
                "account_members",
                {"account_id": f"eq.{account_id}", "role": "eq.owner", "select": "user_id"},
            ) or []
            owner_ids = [m.get("user_id") for m in members if self._is_uuid(m.get("user_id") or "")]
        except Exception:
            owner_ids = []

        try:
            self._request(
                "POST",
                "audit_events",
                query={"select": "id"},
                payload={
                    "account_id": account_id,
                    "event_type": "admin_test_account_deleted",
                    "target_table": "accounts",
                    "target_id": account_id,
                    "details": {
                        "accountName": account.get("name") or "",
                        "actor": str(actor or "admin_console")[:120],
                        "scope": "test_account_and_cascading_data",
                        "authUserIds": owner_ids,
                    },
                },
                prefer="return=minimal",
            )
        except Exception:
            pass  # 留痕失敗不擋清場（帳號本來就是測試資料），刪除結果照樣如實回報

        deleted = self._request(
            "DELETE",
            "accounts",
            query={"id": f"eq.{account_id}", "select": "id"},
            prefer="return=representation",
        )
        if not deleted:
            raise RuntimeError("Supabase account deletion did not delete an account row")

        cleanup = {"attempted": 0, "deleted": 0, "failed": []}
        for uid in owner_ids:
            cleanup["attempted"] += 1
            try:
                self._delete_auth_user(uid)
                cleanup["deleted"] += 1
            except Exception as exc:
                cleanup["failed"].append({"authUserId": uid, "error": type(exc).__name__})
        return {
            "ok": True,
            "accountId": account_id,
            "accountName": account.get("name") or "",
            "authCleanup": cleanup,
            "cleanupRequired": bool(cleanup["failed"]),
        }

    @staticmethod
    def feedback_row_to_item(row):
        """把 feedback_items 資料列換回 engine/feedback_store.json 原本的欄位形狀，讓
        admin_feedback_summary 不必因為換資料源而改聚合邏輯。"""
        row = row or {}
        item = {
            "id": row.get("id") or "",
            "type": row.get("type") or "",
            "category": row.get("category") or "",
            "text": row.get("content") or "",
            "score": row.get("score"),
            "appVersion": row.get("app_version") or "",
            "plan": row.get("plan") or "",
            "createdAt": row.get("created_at"),
        }
        if row.get("image_data_url"):
            item["image"] = row.get("image_data_url")
        return item

    def feedback_item_to_row(self, item):
        item = item or {}
        return {
            "id": item.get("id"),
            "account_id": self.payload_account_id(item.get("accountId") or item.get("account_id")) or None,
            "person_id": item.get("personId") or item.get("person_id") or self.person_id or None,
            "type": item.get("type"),
            "category": item.get("category") or None,
            "content": item.get("text") or item.get("content") or "",
            "score": item.get("score"),
            "app_version": item.get("appVersion") or item.get("app_version") or None,
            "plan": item.get("plan") or None,
            "image_data_url": item.get("image") or item.get("image_data_url"),
            "created_at": item.get("createdAt") or item.get("created_at"),
        }

    def save_feedback_item(self, item):
        """意見與建議收件箱寫入 Supabase feedback_items（026 沒跑之前呼叫端會接住缺表例外、
        退回本地 JSON——見 server.feedback_response）。"""
        if not self.enabled():
            return None
        rows = self._request(
            "POST",
            "feedback_items",
            query={"select": "*"},
            payload=self.feedback_item_to_row(item),
            prefer="return=representation",
        )
        return self.feedback_row_to_item(rows[0]) if rows else None

    def load_admin_feedback_items(self, limit=2000):
        """後台意見與建議收件箱：不篩 account_id，service-role 全表查詢，跟其他後台跨帳號頁
        （medication_dose_events／wellbeing_signals 等）同一套模式。"""
        if not self.enabled():
            return None
        limit = max(1, min(5000, int(limit or 2000)))
        rows = self._select_paged("feedback_items", {
            "select": "*",
            "order": "created_at.desc",
            "limit": str(limit),
        }, limit)
        return [self.feedback_row_to_item(row) for row in rows or []]

    def load_admin_medication_doses(self, since_date=None, limit=3000):
        """後台跨帳號用藥依從率：不依 account_id 篩選、service-role 全表查詢近 N 天服藥事件。"""
        if not self.enabled():
            return None
        limit = max(1, min(5000, int(limit or 3000)))
        filters = {
            "select": "*",
            "order": "scheduled_date.desc,updated_at.desc",
            "limit": str(limit),
        }
        if since_date:
            filters["scheduled_date"] = f"gte.{str(since_date)[:10]}"
        rows = self._select_paged("medication_dose_events", filters, limit)
        return [self.medication_dose_row_to_item(row) for row in rows or []]

    def load_admin_wellbeing_signals(self, since_iso=None, limit=5000):
        """後台跨帳號心情趨勢：不篩 account_id，service-role 全表查詢近 N 天心情訊號（wellbeing_signals）。
        只回全表列，不做內容過濾——聊天內容（facts 裡的 topics/positives/concerns 等）由呼叫端自行決定
        要不要用；後台心情趨勢頁只聚合次數與分數，不轉交任何原始對話文字。"""
        if not self.enabled():
            return None
        limit = max(1, min(10000, int(limit or 5000)))
        filters = {
            "select": "*",
            "order": "observed_at.desc",
            "limit": str(limit),
        }
        if since_iso:
            filters["observed_at"] = f"gte.{since_iso}"
        rows = self._select_paged("wellbeing_signals", filters, limit)
        signals = [self.wellbeing_row_to_signal(row) for row in rows or []]
        # 後台聚合用：mood 換成英文 key（App 顯示走 load_wellbeing_signals，不經這條，不受影響）。
        for signal in signals:
            signal["mood"] = self._recover_admin_wellbeing_mood(signal)
        return signals

    def load_persons_by_ids(self, person_ids):
        """後台名單顯示用：批次查 person display_name（只回顯示名，不含其他個資）。"""
        if not self.enabled():
            return None
        ids = sorted({str(pid) for pid in (person_ids or []) if pid and self._is_uuid(str(pid))})
        if not ids:
            return {}
        rows = self._select("persons", {
            "id": f"in.({','.join(ids)})",
            "select": "id,display_name",
            "limit": str(len(ids)),
        })
        return {row.get("id"): row.get("display_name") for row in rows or [] if row.get("id")}

    def load_admin_family_memberships(self, limit=5000):
        """後台跨帳號家庭圈成員名單：不篩 account_id，service-role 全表查詢角色（誰是長輩／誰是家人）。"""
        if not self.enabled():
            return None
        limit = max(1, min(10000, int(limit or 5000)))
        rows = self._select_paged("family_memberships", {
            "select": "id,account_id,family_group_id,person_id,role,created_at,updated_at",
            "order": "family_group_id.asc,created_at.asc",
            "limit": str(limit),
        }, limit)
        return [{
            "id": row.get("id"),
            "accountId": row.get("account_id"),
            "familyGroupId": row.get("family_group_id"),
            "personId": row.get("person_id"),
            "role": row.get("role") or "family_contact",
            "createdAt": row.get("created_at"),
            "updatedAt": row.get("updated_at"),
        } for row in rows or []]

    def load_admin_family_invitations(self, since_iso=None, limit=3000):
        """後台跨帳號邀請成效：不篩 account_id，service-role 全表查詢。"""
        if not self.enabled():
            return None
        limit = max(1, min(5000, int(limit or 3000)))
        filters = {"select": "*", "order": "created_at.desc", "limit": str(limit)}
        if since_iso:
            filters["created_at"] = f"gte.{since_iso}"
        rows = self._select_paged("family_invitations", filters, limit)
        return [self.family_invitation_row_to_invitation(row) for row in rows or []]

    def load_admin_family_relay_messages(self, since_iso=None, limit=5000):
        """後台跨帳號家人傳話：不篩 account_id，service-role 全表查詢。"""
        if not self.enabled():
            return None
        limit = max(1, min(10000, int(limit or 5000)))
        filters = {"select": "*", "order": "created_at.desc", "limit": str(limit)}
        if since_iso:
            filters["created_at"] = f"gte.{since_iso}"
        rows = self._select_paged("family_relay_messages", filters, limit)
        return [self.family_relay_row_to_relay(row) for row in rows or []]

    def load_admin_family_activities(self, since_iso=None, limit=3000):
        """後台跨帳號家庭活動：不篩 account_id，service-role 全表查詢。"""
        if not self.enabled():
            return None
        limit = max(1, min(5000, int(limit or 3000)))
        filters = {"select": "*", "order": "updated_at.desc", "limit": str(limit)}
        if since_iso:
            filters["updated_at"] = f"gte.{since_iso}"
        rows = self._select_paged("family_activities", filters, limit)
        return [self.family_activity_row_to_activity(row) for row in rows or []]

    def load_admin_family_activity_participants(self, since_iso=None, limit=5000):
        """後台跨帳號家庭活動參與者：不篩 account_id，service-role 全表查詢。"""
        if not self.enabled():
            return None
        limit = max(1, min(10000, int(limit or 5000)))
        filters = {"select": "*", "order": "updated_at.desc", "limit": str(limit)}
        if since_iso:
            filters["updated_at"] = f"gte.{since_iso}"
        rows = self._select_paged("family_activity_participants", filters, limit)
        return [self.family_activity_participant_row_to_participant(row) for row in rows or []]

    def load_admin_family_engagement_events(self, event_names, since_iso=None, limit=5000):
        """後台跨帳號『看家庭看板／看家人訊息』事件：不篩 account_id，service-role 全表查詢。"""
        if not self.enabled():
            return None
        names = [str(name) for name in (event_names or []) if name]
        if not names:
            return []
        limit = max(1, min(10000, int(limit or 5000)))
        filters = {
            "select": "*",
            "event_name": f"in.({','.join(names)})",
            "order": "event_time.desc",
            "limit": str(limit),
        }
        if since_iso:
            filters["event_time"] = f"gte.{since_iso}"
        rows = self._select_paged("product_events", filters, limit)
        return [self.product_event_row_to_event(row) for row in rows or []]

    def load_family_groups_by_ids(self, family_group_ids):
        """後台名單顯示用：批次查家庭圈名稱（只回名稱，不含其他個資）。"""
        if not self.enabled():
            return None
        ids = sorted({str(fid) for fid in (family_group_ids or []) if fid and self._is_uuid(str(fid))})
        if not ids:
            return {}
        rows = self._select("family_groups", {
            "id": f"in.({','.join(ids)})",
            "select": "id,name",
            "limit": str(len(ids)),
        })
        return {row.get("id"): row.get("name") for row in rows or [] if row.get("id")}

    def load_admin_family_last_action(self, family_group_ids, event_names, limit=1000):
        """『沒人顧』名單用：不限視窗，查這些家庭圈最後一次傳話／看家庭看板的時間，找最久沒人顧的家。"""
        if not self.enabled():
            return None
        ids = sorted({str(fid) for fid in (family_group_ids or []) if fid and self._is_uuid(str(fid))})
        if not ids:
            return {}
        id_list = ",".join(ids)
        limit = max(1, min(5000, int(limit or 1000)))
        last_seen = {}

        def _bump(fg, ts):
            if fg and ts and (fg not in last_seen or ts > last_seen[fg]):
                last_seen[fg] = ts

        relay_rows = self._select_paged("family_relay_messages", {
            "family_group_id": f"in.({id_list})",
            "select": "family_group_id,created_at",
            "order": "created_at.desc",
            "limit": str(limit),
        }, limit) or []
        for row in relay_rows:
            _bump(row.get("family_group_id"), row.get("created_at"))

        names = [str(name) for name in (event_names or []) if name]
        if names:
            event_rows = self._select_paged("product_events", {
                "family_group_id": f"in.({id_list})",
                "event_name": f"in.({','.join(names)})",
                "select": "family_group_id,event_time",
                "order": "event_time.desc",
                "limit": str(limit),
            }, limit) or []
            for row in event_rows:
                _bump(row.get("family_group_id"), row.get("event_time"))

        return last_seen

    def load_admin_relationship_states(self, limit=5000):
        """後台跨帳號關係深度：不篩 account_id，service-role 全表查詢目前關係狀態（現況快照，不分時間窗）。
        只取 person/account/等級/時間欄位，不取 tone_overrides／user_boundaries／relationship_memory
        （那些是內部運作用的狀態，不是後台該看的東西）。"""
        if not self.enabled():
            return None
        limit = max(1, min(10000, int(limit or 5000)))
        rows = self._select_paged("companion_relationship_states", {
            "select": "person_id,account_id,rapport_level,created_at,updated_at",
            "deleted_at": "is.null",
            "order": "updated_at.desc",
            "limit": str(limit),
        }, limit)
        return [{
            "personId": row.get("person_id"),
            "accountId": row.get("account_id"),
            "rapportLevel": row.get("rapport_level") or "new",
            "createdAt": row.get("created_at"),
            "updatedAt": row.get("updated_at"),
        } for row in rows or []]

    def load_admin_memory_item_counts(self, limit=20000):
        """後台跨帳號記憶筆數：不篩 account_id，service-role 全表查詢——只取 person/account/建立時間，
        絕不選 content／metadata／memory_type／source 任何一個欄位。後台『關係深度』頁只算幾筆記憶，
        記憶內容永遠不能透過這支查詢流出。"""
        if not self.enabled():
            return None
        limit = max(1, min(50000, int(limit or 20000)))
        rows = self._select_paged("memory_items", {
            "select": "person_id,account_id,created_at",
            "deleted_at": "is.null",
            "order": "created_at.desc",
            "limit": str(limit),
        }, limit)
        return [{
            "personId": row.get("person_id"),
            "accountId": row.get("account_id"),
            "createdAt": row.get("created_at"),
        } for row in rows or []]

    def load_family_groups_by_account_ids(self, account_ids):
        """後台名單顯示用：批次查帳號對應的家庭圈名稱（只回名稱，不含其他個資）。"""
        if not self.enabled():
            return None
        ids = sorted({str(aid) for aid in (account_ids or []) if aid and self._is_uuid(str(aid))})
        if not ids:
            return {}
        rows = self._select("family_groups", {
            "account_id": f"in.({','.join(ids)})",
            "select": "account_id,name",
            "limit": str(len(ids)),
        })
        return {row.get("account_id"): row.get("name") for row in rows or [] if row.get("account_id")}

    # ── 企業席次（B2B）：企業席次·後台管理與月結 需求單 2.1–2.5 ──
    # 這四張表／grant_ref 欄位不屬於任何單一 account，不走 payload_account_id() 的
    # 「信任邊界」機制（那套是給一般使用者請求用的）。這裡全部是後台 service-role 操作，
    # 呼叫端（engine/enterprise_seats.py）本身就是唯一信任邊界。

    def find_auth_user_by_email(self, email):
        """GoTrue Admin API 用 email 精確比對找已註冊帳號（企業名單匯入預檢用：判斷「已註冊」）。
        只需要 URL + service key，不需要帳號／person 身分，跟 _delete_auth_user 同一個入口。"""
        email = str(email or "").strip().lower()
        if not self.configured() or not email:
            return None
        url = f"{self.url}/auth/v1/admin/users?email={urllib.parse.quote(email)}"
        req = urllib.request.Request(url, headers=self._service_headers(), method="GET")
        try:
            with urllib.request.urlopen(req, timeout=4) as resp:
                raw = resp.read().decode("utf-8")
                data = json.loads(raw) if raw else {}
        except urllib.error.HTTPError as exc:
            detail = exc.read().decode("utf-8", "replace")[:300]
            raise SupabaseRequestError(
                f"Supabase admin user lookup failed: {exc.code} {detail}",
                error_kind="permission" if exc.code in (401, 403) else "http_error",
                status_code=exc.code,
            ) from exc
        except (urllib.error.URLError, TimeoutError, ConnectionError, OSError) as exc:
            raise SupabaseRequestError(
                f"Supabase admin user lookup unreachable: {type(exc).__name__}",
                error_kind="unreachable",
            ) from exc
        users = data.get("users") if isinstance(data, dict) else data
        for user in users or []:
            if str(user.get("email") or "").strip().lower() == email:
                return user
        return None

    def load_enterprise_clients(self, query=None, status=None, limit=200):
        """後台企業客戶列表：不篩 account_id（企業客戶本來就不屬於任何單一 account）。"""
        if not self.enabled():
            return None
        limit = max(1, min(500, int(limit or 200)))
        filters = {"select": "*", "order": "created_at.desc", "limit": str(limit)}
        if status:
            filters["status"] = f"eq.{status}"
        query = str(query or "").strip()
        if query:
            filters["or"] = f"(name.ilike.*{query}*,tax_id.ilike.*{query}*,contact_email.ilike.*{query}*)"
        rows = self._select("enterprise_clients", filters)
        return [self.enterprise_client_row_to_item(row) for row in rows or []]

    def get_enterprise_client(self, client_id):
        if not self.enabled() or not self._is_uuid(client_id or ""):
            return None
        row = self._first("enterprise_clients", {"id": f"eq.{client_id}", "select": "*"})
        return self.enterprise_client_row_to_item(row) if row else None

    def save_enterprise_client(self, client):
        """依 id 是否存在做 upsert（先 PATCH，沒命中再 POST），跟 save_companion_profile 同一套寫法。"""
        if not self.enabled():
            return None
        payload = self.enterprise_client_to_row(client)
        client_id = (client or {}).get("id")
        rows = None
        if client_id and self._is_uuid(client_id):
            rows = self._request(
                "PATCH", "enterprise_clients",
                query={"id": f"eq.{client_id}", "select": "*"},
                payload=payload, prefer="return=representation",
            )
        if not rows:
            create_payload = dict(payload)
            if client_id and self._is_uuid(client_id):
                create_payload["id"] = client_id
            rows = self._request(
                "POST", "enterprise_clients",
                query={"select": "*"},
                payload=create_payload, prefer="return=representation",
            )
        return self.enterprise_client_row_to_item(rows[0]) if rows else None

    def enterprise_client_to_row(self, client):
        client = client or {}
        row = {
            "name": str(client.get("name") or "").strip()[:200],
            "client_code": client.get("clientCode") or client.get("client_code"),
            "tax_id": client.get("taxId") or client.get("tax_id"),
            "billing_address": client.get("billingAddress") or client.get("billing_address"),
            "contact_name": client.get("contactName") or client.get("contact_name"),
            "contact_email": client.get("contactEmail") or client.get("contact_email"),
            "contact_phone": client.get("contactPhone") or client.get("contact_phone"),
            "plan_tier": client.get("planTier") or client.get("plan_tier") or "plus",
            "unit_price_twd": client.get("unitPriceTwd") if client.get("unitPriceTwd") is not None else (client.get("unit_price_twd") or 0),
            "contract_start": client.get("contractStart") or client.get("contract_start"),
            "contract_end": client.get("contractEnd") or client.get("contract_end"),
            "seat_quota": int(client.get("seatQuota") or client.get("seat_quota") or 0),
            "status": client.get("status") or "active",
            "report_recipients": client.get("reportRecipients") or client.get("report_recipients") or [],
            "notes": client.get("notes"),
        }
        # 030：客戶類型（care／esg）。030 還沒套到資料庫前不送這欄，免得整列存不進去；
        # 只有明確設了 esg 才送（care 本來就是資料庫預設值）。
        kind = client.get("clientKind") or client.get("client_kind")
        if kind and kind != "care":
            row["client_kind"] = kind
        return row

    @staticmethod
    def enterprise_client_row_to_item(row):
        row = row or {}
        return {
            "id": row.get("id") or "",
            "name": row.get("name") or "",
            "clientCode": row.get("client_code"),
            "taxId": row.get("tax_id"),
            "billingAddress": row.get("billing_address"),
            "contactName": row.get("contact_name"),
            "contactEmail": row.get("contact_email"),
            "contactPhone": row.get("contact_phone"),
            "planTier": row.get("plan_tier") or "plus",
            "unitPriceTwd": row.get("unit_price_twd") or 0,
            "contractStart": row.get("contract_start"),
            "contractEnd": row.get("contract_end"),
            "seatQuota": row.get("seat_quota") or 0,
            "status": row.get("status") or "active",
            "reportRecipients": row.get("report_recipients") or [],
            "clientKind": row.get("client_kind") or "care",
            "notes": row.get("notes"),
            "createdAt": row.get("created_at"),
            "updatedAt": row.get("updated_at"),
        }

    def load_enterprise_seats(self, client_id=None, status=None, account_id=None, invite_email=None, limit=2000):
        if not self.enabled():
            return None
        limit = max(1, min(5000, int(limit or 2000)))
        filters = {"select": "*", "order": "created_at.asc", "limit": str(limit)}
        if client_id:
            filters["enterprise_client_id"] = f"eq.{client_id}"
        if status:
            filters["status"] = f"eq.{status}"
        if account_id:
            filters["account_id"] = f"eq.{account_id}"
        if invite_email:
            filters["invite_email"] = f"ilike.{invite_email}"
        rows = self._select("enterprise_seats", filters)
        return [self.enterprise_seat_row_to_item(row) for row in rows or []]

    def load_account_enterprise_seats(self, account_ids, limit=5000):
        """後台名冊用：一次撈出這批帳號各自「還在效期內的企業席次是哪一家公司的」。
        名冊只顯示 free/plus/pro 看不出這個人是自己買的還是企業給的——收費對帳與客服
        都需要知道（2026-07-30 Edward）。

        只認 active／grace／waiting 三種狀態：released 已經是歷史、pending 還沒綁到帳號。
        同一帳號理論上只會有一顆有效席次，真的撞到多顆就取最早建立那顆（跟開通順序一致）。
        """
        wanted = [aid for aid in (account_ids or []) if self._is_uuid(aid or "")]
        if not self.configured() or not wanted:
            return {}
        rows = self._select("enterprise_seats", {
            "account_id": f"in.({','.join(wanted)})",
            "status": "in.(active,grace,waiting)",
            "select": "id,account_id,enterprise_client_id,status,grace_until,waiting_until,activated_at",
            "order": "created_at.asc",
            "limit": str(max(1, min(5000, int(limit or 5000)))),
        }) or []
        seats = {}
        for row in rows:
            seats.setdefault(row.get("account_id"), row)
        if not seats:
            return {}
        client_ids = sorted({s.get("enterprise_client_id") for s in seats.values()
                             if self._is_uuid(s.get("enterprise_client_id") or "")})
        names = {}
        if client_ids:
            for row in self._select("enterprise_clients", {
                "id": f"in.({','.join(client_ids)})",
                "select": "id,name,plan_tier,contract_end",
            }) or []:
                names[row.get("id")] = row
        out = {}
        for account_id, seat in seats.items():
            client = names.get(seat.get("enterprise_client_id")) or {}
            out[account_id] = {
                "seatId": seat.get("id"),
                "seatStatus": seat.get("status"),
                "clientId": seat.get("enterprise_client_id"),
                "clientName": client.get("name") or "",
                "planTier": client.get("plan_tier") or "",
                "contractEnd": client.get("contract_end"),
                "graceUntil": seat.get("grace_until"),
                "waitingUntil": seat.get("waiting_until"),
            }
        return out

    def get_enterprise_seat(self, seat_id):
        if not self.enabled() or not self._is_uuid(seat_id or ""):
            return None
        row = self._first("enterprise_seats", {"id": f"eq.{seat_id}", "select": "*"})
        return self.enterprise_seat_row_to_item(row) if row else None

    def get_enterprise_seat_by_redeem_code(self, code):
        """033：用開通碼找席次。碼是全表唯一，最多一筆。"""
        if not self.enabled() or not code:
            return None
        row = self._first("enterprise_seats", {"redeem_code": f"eq.{code}", "select": "*"})
        return self.enterprise_seat_row_to_item(row) if row else None

    def claim_enterprise_seat(self, seat_id, account_id, now_iso):
        """033：把一席「還沒人認領」的席次綁到帳號——條件寫在同一個 PATCH 裡
        （account_id 是 null 且 status 還是 pending），兩個人同時輸入同一組碼時，
        資料庫只會讓其中一個成功；另一個拿到空結果（回 None）。
        回 False 代表後端沒啟用（呼叫端退本機備援）。"""
        if not self.enabled():
            return False
        if not self._is_uuid(seat_id or "") or not self._is_uuid(account_id or ""):
            return None
        rows = self._request(
            "PATCH", "enterprise_seats",
            query={"id": f"eq.{seat_id}", "account_id": "is.null", "status": "eq.pending", "select": "*"},
            payload={"account_id": account_id, "status": "active", "activated_at": now_iso, "redeemed_at": now_iso},
            prefer="return=representation",
        )
        return self.enterprise_seat_row_to_item(rows[0]) if rows else None

    def create_enterprise_seat(self, seat):
        if not self.enabled():
            return None
        payload = self.enterprise_seat_to_row(seat)
        rows = self._request("POST", "enterprise_seats", query={"select": "*"}, payload=payload, prefer="return=representation")
        return self.enterprise_seat_row_to_item(rows[0]) if rows else None

    def update_enterprise_seat(self, seat_id, patch):
        """局部更新一筆席次（狀態流轉／綁定帳號用）。patch 已是 snake_case 欄位，只送有值的欄位。"""
        if not self.enabled() or not seat_id:
            return None
        rows = self._request(
            "PATCH", "enterprise_seats",
            query={"id": f"eq.{seat_id}", "select": "*"},
            payload=patch, prefer="return=representation",
        )
        return self.enterprise_seat_row_to_item(rows[0]) if rows else None

    def enterprise_seat_to_row(self, seat):
        seat = seat or {}
        row = {
            "enterprise_client_id": seat.get("enterpriseClientId") or seat.get("enterprise_client_id"),
            # 033（2026-11-17）：開通碼席次沒有 email，要送 null 不是空字串——空字串會撞
            # 「同公司 email 不可重複」的唯一索引（第二席起就寫不進去）。
            "invite_email": (str(seat.get("inviteEmail") or seat.get("invite_email") or "").strip().lower() or None),
            "account_id": seat.get("accountId") or seat.get("account_id"),
            "status": seat.get("status") or "pending",
            "activated_at": seat.get("activatedAt") or seat.get("activated_at"),
            "waiting_until": seat.get("waitingUntil") or seat.get("waiting_until"),
            "grace_started_at": seat.get("graceStartedAt") or seat.get("grace_started_at"),
            "grace_until": seat.get("graceUntil") or seat.get("grace_until"),
            "released_at": seat.get("releasedAt") or seat.get("released_at"),
            "released_reason": seat.get("releasedReason") or seat.get("released_reason"),
            "notes": seat.get("notes"),
        }
        # 030：分點標籤。同上，030 未套用前只在真的有值時才送。
        site_label = seat.get("siteLabel") or seat.get("site_label")
        if site_label:
            row["site_label"] = str(site_label).strip()[:80]
        # 033：開通碼與機構名冊上的稱呼／手機。同 030 的做法——033 未套用前只在真的有值時才送，
        # 舊的 email 席次不受影響。
        for item_key, column in (("redeemCode", "redeem_code"), ("memberName", "member_name"),
                                 ("memberPhone", "member_phone"), ("redeemedAt", "redeemed_at")):
            value = seat.get(item_key) or seat.get(column)
            if value:
                row[column] = value
        return row

    @staticmethod
    def enterprise_seat_row_to_item(row):
        row = row or {}
        return {
            "id": row.get("id") or "",
            "enterpriseClientId": row.get("enterprise_client_id") or "",
            "inviteEmail": row.get("invite_email") or "",
            "accountId": row.get("account_id"),
            "status": row.get("status") or "pending",
            "activatedAt": row.get("activated_at"),
            "waitingUntil": row.get("waiting_until"),
            "graceStartedAt": row.get("grace_started_at"),
            "graceUntil": row.get("grace_until"),
            "releasedAt": row.get("released_at"),
            "releasedReason": row.get("released_reason"),
            "siteLabel": row.get("site_label"),
            "redeemCode": row.get("redeem_code"),
            "memberName": row.get("member_name"),
            "memberPhone": row.get("member_phone"),
            "redeemedAt": row.get("redeemed_at"),
            "notes": row.get("notes"),
            "createdAt": row.get("created_at"),
            "updatedAt": row.get("updated_at"),
        }

    def append_enterprise_seat_event(self, event):
        if not self.enabled():
            return None
        payload = self.enterprise_seat_event_to_row(event)
        rows = self._request("POST", "enterprise_seat_events", query={"select": "*"}, payload=payload, prefer="return=representation")
        return self.enterprise_seat_event_row_to_item(rows[0]) if rows else None

    def load_enterprise_seat_events(self, seat_id=None, limit=500):
        if not self.enabled():
            return None
        limit = max(1, min(2000, int(limit or 500)))
        filters = {"select": "*", "order": "created_at.desc", "limit": str(limit)}
        if seat_id:
            filters["seat_id"] = f"eq.{seat_id}"
        rows = self._select("enterprise_seat_events", filters)
        return [self.enterprise_seat_event_row_to_item(row) for row in rows or []]

    def enterprise_seat_event_to_row(self, event):
        event = event or {}
        return {
            "seat_id": event.get("seatId") or event.get("seat_id"),
            "from_status": event.get("fromStatus") or event.get("from_status"),
            "to_status": event.get("toStatus") or event.get("to_status"),
            "actor": event.get("actor") or "admin",
            "reason": event.get("reason"),
            "metadata": event.get("metadata") or {},
        }

    @staticmethod
    def enterprise_seat_event_row_to_item(row):
        row = row or {}
        return {
            "id": row.get("id") or "",
            "seatId": row.get("seat_id") or "",
            "fromStatus": row.get("from_status"),
            "toStatus": row.get("to_status") or "",
            "actor": row.get("actor") or "admin",
            "reason": row.get("reason"),
            "metadata": row.get("metadata") or {},
            "createdAt": row.get("created_at"),
        }

    def insert_enterprise_subscription_grant(self, payload):
        """企業席次授予會員資格：直接寫一筆 subscription_ledger（provider='enterprise'）。
        grant_ref 必填的鐵律由呼叫端 engine/enterprise_seats.py 的
        validate_subscription_grant_ref() 先擋，這裡只負責落地——資料庫另有
        subscription_ledger_enterprise_requires_grant_ref check constraint 當最後一道防線。"""
        if not self.enabled():
            return None
        rows = self._request(
            "POST", "subscription_ledger",
            query={"select": "*"},
            payload=payload, prefer="return=representation",
        )
        return rows[0] if rows else None

    def get_latest_subscription_ledger(self, account_id):
        """讀一個帳號目前最新一筆 subscription_ledger（依 updated_at desc 取第一筆）。
        不依賴 self.account_id／self.identity（呼叫端通常是後台操作某個席次綁定的帳號，
        不是目前這個 request 本人的帳號）。企業席次鐵律 3『不得重複授予』用這個判斷
        該帳號現有的個人（非企業）訂閱等級。"""
        if not self.enabled() or not self._is_uuid(account_id or ""):
            return None
        return self._first("subscription_ledger", {
            "account_id": f"eq.{account_id}",
            "select": "*",
            "order": "updated_at.desc",
        })

    def get_subscription_ledger_by_grant_ref(self, grant_ref):
        """依 grant_ref（= enterprise_seats.id）查是否已經授予過——避免同一席次重插兩筆
        subscription_ledger（鐵律 3『不得重複授予』的 idempotent 防線）。"""
        if not self.enabled() or not self._is_uuid(grant_ref or ""):
            return None
        return self._first("subscription_ledger", {
            "grant_ref": f"eq.{grant_ref}",
            "select": "*",
            "order": "updated_at.desc",
        })

    def load_admin_subscription_ledger(self, limit=20000):
        """後台『成長與黏著』付費判定：不篩 account_id，service-role 全表查詢 subscription_ledger，
        只取判斷『這個帳號有沒有變成真正付費方案』需要的欄位——個人訂閱與企業席次授予都會落在
        這張表（status=active 且 active_plan 不是 free），免費體驗贈點走 credit_wallets，
        不會出現在這裡，不會被誤算成付費。"""
        if not self.enabled():
            return None
        limit = max(1, min(50000, int(limit or 20000)))
        rows = self._select_paged("subscription_ledger", {
            "select": "account_id,status,active_plan,provider,created_at,updated_at",
            "order": "created_at.asc",
        }, limit)
        return [{
            "accountId": row.get("account_id"),
            "status": row.get("status") or "inactive",
            "activePlan": row.get("active_plan") or "free",
            "provider": row.get("provider"),
            "createdAt": row.get("created_at"),
            "updatedAt": row.get("updated_at"),
        } for row in rows or []]

    def load_admin_account_ids(self, limit=20000):
        """後台『啟用漏斗』註冊數：帳號表全部帳號的 id（不篩、不帶個資欄位）。"""
        if not self.enabled():
            return None
        limit = max(1, min(50000, int(limit or 20000)))
        rows = self._select_paged("accounts", {"select": "id", "order": "created_at.asc"}, limit)
        return [row.get("id") for row in rows or [] if row.get("id")]

    def load_admin_free_once_wallets(self, limit=20000):
        """後台『新規則漏斗』：每個帳號註冊送的那一次 5 分鐘（035 起的 free_allowance／free-once 錢包）
        現在還剩多少。只取漏斗要的欄位；送多少記在 metadata.grant（沒有就由呼叫端用預設 5 分鐘）。"""
        if not self.enabled():
            return None
        limit = max(1, min(50000, int(limit or 20000)))
        rows = self._select_paged("credit_wallets", {
            "select": "account_id,balance,metadata,created_at,updated_at",
            "wallet_type": "eq.free_allowance",
            "period": "eq.free-once",
            "order": "created_at.asc",
        }, limit)
        return [{
            "accountId": row.get("account_id"),
            "balance": row.get("balance"),
            "grant": (row.get("metadata") or {}).get("grant"),
            "createdAt": row.get("created_at"),
            "updatedAt": row.get("updated_at"),
        } for row in rows or []]

    def load_enterprise_invoices(self, client_id=None, limit=200):
        """唯讀：企業請款單清單／單一公司請款單。寫入（產出請款單、標已寄出／已入帳）
        屬 engine/enterprise_billing.py 的責任，這裡只給 enterprise_seats.py 的鐵律 2
        『未付款不得開通』守門查詢用，以及後台『單一公司明細』顯示收款紀錄用。"""
        if not self.enabled():
            return None
        limit = max(1, min(500, int(limit or 200)))
        filters = {"select": "*", "order": "period_start.desc", "limit": str(limit)}
        if client_id:
            filters["enterprise_client_id"] = f"eq.{client_id}"
        rows = self._select("enterprise_invoices", filters)
        return [self.enterprise_invoice_row_to_item(row) for row in rows or []]

    @staticmethod
    def enterprise_invoice_row_to_item(row):
        row = row or {}
        return {
            "id": row.get("id") or "",
            "invoiceNo": row.get("invoice_no") or "",
            "enterpriseClientId": row.get("enterprise_client_id") or "",
            "periodStart": row.get("period_start"),
            "periodEnd": row.get("period_end"),
            "billableSeats": row.get("billable_seats") or 0,
            "unitPriceTwd": row.get("unit_price_twd") or 0,
            "subtotalTwd": row.get("subtotal_twd") or 0,
            "taxTwd": row.get("tax_twd") or 0,
            "totalTwd": row.get("total_twd") or 0,
            "status": row.get("status") or "draft",
            "dueDate": row.get("due_date"),
            "seatSnapshot": row.get("seat_snapshot") or [],
            "reportRef": row.get("report_ref"),
            "sentAt": row.get("sent_at"),
            "paidAt": row.get("paid_at"),
            "paidAmountTwd": row.get("paid_amount_twd"),
            "paymentNote": row.get("payment_note"),
            "invoiceNumber": row.get("invoice_number"),
            "invoiceIssuedAt": row.get("invoice_issued_at"),
            # 2026-07-20 三次需求：請款單一旦寄出（issued）就把畫面凍結存這欄，
            # 之後重下載一律回這份原樣，不看之後改過的開票／收款設定
            # （見 engine/enterprise_billing.py 的 get_invoice_html() 決策理由）。
            "invoiceHtmlSnapshot": row.get("invoice_html_snapshot"),
            "createdAt": row.get("created_at"),
            "updatedAt": row.get("updated_at"),
        }

    # ── ESG 成效月報存檔（2026-07-20 三次需求：接通「月報與請款單下載」）──
    # 讀寫入口見 engine/enterprise_billing.py 的 save_report()／list_reports()／
    # get_report()——這裡只是薄薄一層 row↔item 轉換，跟其餘 enterprise_* 方法同一個分層原則。
    # 月報一算完就整份凍結存檔（原始數據 jsonb ＋ 渲染好的 HTML 一起存），之後下載
    # 一律回這份存檔的原樣，不即時重算（理由見 enterprise_billing.py 的 save_report() docstring）。

    def load_enterprise_reports(self, client_id=None, limit=200):
        if not self.enabled():
            return None
        limit = max(1, min(500, int(limit or 200)))
        filters = {"select": "*", "order": "period_start.desc", "limit": str(limit)}
        if client_id:
            filters["enterprise_client_id"] = f"eq.{client_id}"
        rows = self._select("enterprise_reports", filters)
        return [self.enterprise_report_row_to_item(row) for row in rows or []]

    def get_enterprise_report(self, report_id):
        if not self.enabled() or not self._is_uuid(report_id or ""):
            return None
        row = self._first("enterprise_reports", {"id": f"eq.{report_id}", "select": "*"})
        return self.enterprise_report_row_to_item(row) if row else None

    def save_enterprise_report(self, item):
        """同一家公司同一帳單期間重跑月結＝覆蓋舊報告（on_conflict 對齊
        022_enterprise_documents.sql 的 enterprise_reports_client_period_uidx），
        不會累積出好幾份同期間的報告混淆下載清單。"""
        if not self.enabled():
            return None
        payload = self.enterprise_report_to_row(item)
        report_id = item.get("id")
        if report_id and self._is_uuid(report_id):
            payload["id"] = report_id
        rows = self._request(
            "POST", "enterprise_reports",
            query={"on_conflict": "enterprise_client_id,period_start", "select": "*"},
            payload=payload, prefer="resolution=merge-duplicates,return=representation",
        )
        return self.enterprise_report_row_to_item(rows[0]) if rows else None

    @staticmethod
    def enterprise_report_to_row(item):
        item = item or {}
        return {
            "enterprise_client_id": item.get("enterpriseClientId"),
            "invoice_id": item.get("invoiceId"),
            "period_start": item.get("periodStart"),
            "period_end": item.get("periodEnd"),
            "report_data": item.get("reportData") or {},
            "report_html": item.get("reportHtml") or "",
            "generated_at": item.get("generatedAt"),
        }

    @staticmethod
    def enterprise_report_row_to_item(row):
        row = row or {}
        return {
            "id": row.get("id") or "",
            "enterpriseClientId": row.get("enterprise_client_id") or "",
            "invoiceId": row.get("invoice_id"),
            "periodStart": row.get("period_start"),
            "periodEnd": row.get("period_end"),
            "reportData": row.get("report_data") or {},
            "reportHtml": row.get("report_html") or "",
            "generatedAt": row.get("generated_at"),
            "createdAt": row.get("created_at"),
            "updatedAt": row.get("updated_at"),
        }

    # ── 開票／收款設定（單列表 · 2026-07-20 二次需求）──
    # 讀取入口見 engine/enterprise_seats.py 的 get_billing_settings()／
    # save_billing_settings()；enterprise_billing.py 產請款單時要呼叫那兩個函式，
    # 不直接呼叫這裡（跟其餘 enterprise_* 方法同一個分層原則）。

    def get_enterprise_billing_settings(self):
        if not self.enabled():
            return None
        row = self._first("enterprise_billing_settings", {"select": "*", "limit": "1"})
        return self.enterprise_billing_settings_row_to_item(row) if row else {}

    def save_enterprise_billing_settings(self, settings):
        """單列表用 on_conflict=singleton 做 upsert——第一次寫是 insert，
        之後每次存都是同一列覆寫，不會累積多筆。"""
        if not self.enabled():
            return None
        payload = self.enterprise_billing_settings_to_row(settings)
        payload["singleton"] = True
        rows = self._request(
            "POST", "enterprise_billing_settings",
            query={"on_conflict": "singleton", "select": "*"},
            payload=payload, prefer="resolution=merge-duplicates,return=representation",
        )
        return self.enterprise_billing_settings_row_to_item(rows[0]) if rows else None

    @staticmethod
    def enterprise_billing_settings_to_row(settings):
        settings = settings or {}
        return {
            "issuer_company_name": settings.get("issuerCompanyName") or settings.get("issuer_company_name"),
            "issuer_tax_id": settings.get("issuerTaxId") or settings.get("issuer_tax_id"),
            "issuer_address": settings.get("issuerAddress") or settings.get("issuer_address"),
            "issuer_phone": settings.get("issuerPhone") or settings.get("issuer_phone"),
            "issuer_contact_name": settings.get("issuerContactName") or settings.get("issuer_contact_name"),
            "bank_name": settings.get("bankName") or settings.get("bank_name"),
            "bank_branch": settings.get("bankBranch") or settings.get("bank_branch"),
            "bank_account_name": settings.get("bankAccountName") or settings.get("bank_account_name"),
            "bank_account_no": settings.get("bankAccountNo") or settings.get("bank_account_no"),
            "payment_terms_days": int(settings.get("paymentTermsDays") or settings.get("payment_terms_days") or 15),
            "invoice_footer_note": settings.get("invoiceFooterNote") or settings.get("invoice_footer_note"),
            "updated_by": settings.get("updatedBy") or settings.get("updated_by"),
        }

    @staticmethod
    def enterprise_billing_settings_row_to_item(row):
        row = row or {}
        return {
            "issuerCompanyName": row.get("issuer_company_name"),
            "issuerTaxId": row.get("issuer_tax_id"),
            "issuerAddress": row.get("issuer_address"),
            "issuerPhone": row.get("issuer_phone"),
            "issuerContactName": row.get("issuer_contact_name"),
            "bankName": row.get("bank_name"),
            "bankBranch": row.get("bank_branch"),
            "bankAccountName": row.get("bank_account_name"),
            "bankAccountNo": row.get("bank_account_no"),
            "paymentTermsDays": row.get("payment_terms_days") or 15,
            "invoiceFooterNote": row.get("invoice_footer_note"),
            "updatedAt": row.get("updated_at"),
            "updatedBy": row.get("updated_by"),
        }

    # ------------------------------------------------------------------
    # 機構端專區第 2 段（030）：照護人員、機構照護模式同意、機構端替長輩讀資料。
    # 全部 service-role、全部「明講」帳號／人；不吃 self.account_id（機構人員沒有 App 帳號，
    # request-scoped 的 account_id 是空的，拿它當條件會查到空集合、或更糟——查到別人）。
    # ------------------------------------------------------------------

    def load_org_staff(self, client_id=None, auth_user_id=None, email=None, status=None, limit=500):
        if not self.enabled():
            return None
        limit = max(1, min(2000, int(limit or 500)))
        query = {"select": "*", "order": "created_at.asc", "limit": str(limit)}
        if client_id:
            query["enterprise_client_id"] = f"eq.{client_id}"
        if auth_user_id:
            if not self._is_uuid(auth_user_id):
                return []
            query["auth_user_id"] = f"eq.{auth_user_id}"
        if email:
            query["email"] = f"ilike.{str(email).strip().lower()}"
        if status:
            query["status"] = f"eq.{status}"
        rows = self._select("org_staff", query)
        return [self.org_staff_row_to_item(row) for row in rows or []]

    def get_org_staff(self, staff_id):
        if not self.enabled() or not self._is_uuid(staff_id or ""):
            return None
        row = self._first("org_staff", {"id": f"eq.{staff_id}", "select": "*"})
        return self.org_staff_row_to_item(row) if row else None

    def create_org_staff(self, item):
        if not self.enabled():
            return None
        rows = self._request("POST", "org_staff", query={"select": "*"},
                             payload=self.org_staff_to_row(item), prefer="return=representation")
        return self.org_staff_row_to_item(rows[0]) if rows else None

    def update_org_staff(self, staff_id, patch):
        """patch 已是 snake_case 欄位（auth_user_id／status／activated_at／last_login_at…）。"""
        if not self.enabled() or not self._is_uuid(staff_id or ""):
            return None
        rows = self._request("PATCH", "org_staff", query={"id": f"eq.{staff_id}", "select": "*"},
                             payload=patch, prefer="return=representation")
        return self.org_staff_row_to_item(rows[0]) if rows else None

    def org_staff_to_row(self, item):
        item = item or {}
        row = {
            "enterprise_client_id": item.get("enterpriseClientId") or item.get("enterprise_client_id"),
            "email": str(item.get("email") or "").strip().lower(),
            "display_name": str(item.get("displayName") or item.get("display_name") or "").strip()[:80],
            "role": item.get("role") or "case_manager",
            "site_label": item.get("siteLabel") or item.get("site_label"),
            "status": item.get("status") or "invited",
            "invited_by": item.get("invitedBy") or item.get("invited_by") or "admin",
            "notes": item.get("notes"),
        }
        auth_user_id = item.get("authUserId") or item.get("auth_user_id")
        if self._is_uuid(auth_user_id or ""):
            row["auth_user_id"] = auth_user_id
        return row

    @staticmethod
    def org_staff_row_to_item(row):
        row = row or {}
        return {
            "id": row.get("id") or "",
            "enterpriseClientId": row.get("enterprise_client_id") or "",
            "email": row.get("email") or "",
            "authUserId": row.get("auth_user_id"),
            "displayName": row.get("display_name") or "",
            "role": row.get("role") or "case_manager",
            "siteLabel": row.get("site_label"),
            "status": row.get("status") or "invited",
            "invitedBy": row.get("invited_by") or "admin",
            "invitedAt": row.get("invited_at"),
            "activatedAt": row.get("activated_at"),
            "disabledAt": row.get("disabled_at"),
            "lastLoginAt": row.get("last_login_at"),
            "notes": row.get("notes"),
            "createdAt": row.get("created_at"),
            "updatedAt": row.get("updated_at"),
        }

    def load_org_care_consents(self, client_id=None, seat_id=None, account_id=None, status=None, limit=5000):
        if not self.enabled():
            return None
        limit = max(1, min(10000, int(limit or 5000)))
        query = {"select": "*", "order": "updated_at.desc", "limit": str(limit)}
        if client_id:
            query["enterprise_client_id"] = f"eq.{client_id}"
        if seat_id:
            query["seat_id"] = f"eq.{seat_id}"
        if account_id:
            query["account_id"] = f"eq.{account_id}"
        if status:
            query["status"] = f"eq.{status}"
        rows = self._select("org_care_consents", query)
        return [self.org_care_consent_row_to_item(row) for row in rows or []]

    def upsert_org_care_consent(self, item):
        """一個席次一列：靠 seat_id 的唯一索引做 merge（Prefer resolution=merge-duplicates）。"""
        if not self.enabled():
            return None
        rows = self._request(
            "POST", "org_care_consents",
            query={"select": "*", "on_conflict": "seat_id"},
            payload=self.org_care_consent_to_row(item),
            prefer="resolution=merge-duplicates,return=representation",
        )
        return self.org_care_consent_row_to_item(rows[0]) if rows else None

    def org_care_consent_to_row(self, item):
        item = item or {}
        row = {
            "enterprise_client_id": item.get("enterpriseClientId") or item.get("enterprise_client_id"),
            "seat_id": item.get("seatId") or item.get("seat_id"),
            "account_id": item.get("accountId") or item.get("account_id"),
            "status": item.get("status") or "granted",
            "scope": item.get("scope") or "care_week",
            "granted_by_role": item.get("grantedByRole") or item.get("granted_by_role") or "family",
            "granted_at": item.get("grantedAt") or item.get("granted_at"),
            "revoked_at": item.get("revokedAt") or item.get("revoked_at"),
            "note": item.get("note"),
        }
        for camel, snake in (("grantedByAuthUserId", "granted_by_auth_user_id"),
                             ("revokedByAuthUserId", "revoked_by_auth_user_id")):
            value = item.get(camel) or item.get(snake)
            row[snake] = value if self._is_uuid(value or "") else None
        # 撤回相關欄位要能被「清回 null」（再打開時），其餘 None 欄位不送、交給資料庫預設值。
        keep_null = {"revoked_at", "revoked_by_auth_user_id"}
        return {k: v for k, v in row.items() if v is not None or k in keep_null}

    @staticmethod
    def org_care_consent_row_to_item(row):
        row = row or {}
        return {
            "id": row.get("id") or "",
            "enterpriseClientId": row.get("enterprise_client_id") or "",
            "seatId": row.get("seat_id") or "",
            "accountId": row.get("account_id") or "",
            "status": row.get("status") or "granted",
            "scope": row.get("scope") or "care_week",
            "grantedByAuthUserId": row.get("granted_by_auth_user_id"),
            "grantedByRole": row.get("granted_by_role") or "family",
            "grantedAt": row.get("granted_at"),
            "revokedAt": row.get("revoked_at"),
            "revokedByAuthUserId": row.get("revoked_by_auth_user_id"),
            "note": row.get("note"),
            "createdAt": row.get("created_at"),
            "updatedAt": row.get("updated_at"),
        }

    def load_org_primary_persons(self, account_ids):
        """機構端名單用：這批帳號各自的主要被照顧者（只拿 id 與稱呼欄位，不拿其他個資）。
        回 {account_id: {"personId", "nickname", "profileName"}}；稱呼要不要顯示由 org_api 依同意決定。"""
        if not self.enabled():
            return None
        account_filter = self._cohort_in_filter(account_ids)
        if not account_filter:
            return {}
        rows = self._select("persons", {
            "select": "id,account_id,nickname,profile_name,is_primary_care_recipient,deleted_at",
            "account_id": account_filter,
            "deleted_at": "is.null",
            "order": "is_primary_care_recipient.desc,created_at.asc",
            "limit": str(max(1, min(5000, len(account_ids or []) * 4))),
        })
        out = {}
        for row in rows or []:
            acc = row.get("account_id")
            if not acc or acc in out:
                continue
            out[acc] = {
                "personId": row.get("id"),
                "nickname": row.get("nickname") or "",
                "profileName": row.get("profile_name") or "",
            }
        return out

    def load_org_person_wellbeing_signals(self, account_id, person_id, limit=200):
        """機構端替某位已同意的長輩讀心情訊號：帳號與人兩個條件都要明講，缺一不查。"""
        if not self.enabled():
            return None
        if not (self._is_uuid(account_id or "") and self._is_uuid(person_id or "")):
            return []
        rows = self._select("wellbeing_signals", {
            "account_id": f"eq.{account_id}", "person_id": f"eq.{person_id}",
            "select": "*", "order": "observed_at.desc",
            "limit": str(max(1, min(1000, int(limit or 200)))),
        })
        return [self.wellbeing_row_to_signal(row) for row in reversed(rows or [])]

    def load_org_person_conversation_summaries(self, account_id, person_id, limit=300):
        """機構端只拿通話「發生過」的事實（時間）；摘要正文連選都不選——資料庫就不會送出來。"""
        if not self.enabled():
            return None
        if not (self._is_uuid(account_id or "") and self._is_uuid(person_id or "")):
            return []
        rows = self._select("conversation_summaries", {
            "account_id": f"eq.{account_id}", "person_id": f"eq.{person_id}", "deleted_at": "is.null",
            "select": "id,account_id,person_id,created_at,deleted_at,safety_relevant",
            "order": "created_at.desc", "limit": str(max(1, min(1000, int(limit or 300)))),
        })
        return [{
            "id": row.get("id") or "", "accountId": row.get("account_id") or "", "personId": row.get("person_id"),
            "summary": "", "memoryTags": [], "safetyRelevant": bool(row.get("safety_relevant")),
            "createdAt": row.get("created_at"), "deletedAt": row.get("deleted_at"),
        } for row in rows or []]

    def save_app_profile_store(self, store):
        if not self.enabled():
            return None
        store = store or {}
        profiles = store.get("companionProfiles") or store.get("companion_profiles") or {}
        active_profile = profiles.get(self.person_id) or store.get("companionProfile") or store.get("companion_profile")
        if active_profile:
            self.save_companion_profile(active_profile)
        return self.load_app_profile_store()

    def save_companion_profile(self, profile):
        if not self.enabled():
            return None
        payload = self.profile_to_companion_row(profile)
        rows = self._request(
            "PATCH",
            "companion_profiles",
            query={"person_id": f"eq.{self.person_id}", "select": "*"},
            payload=payload,
            prefer="return=representation",
        )
        if not rows:
            rows = self._request(
                "POST",
                "companion_profiles",
                query={"select": "*"},
                payload=payload,
                prefer="return=representation",
        )
        return self.companion_row_to_profile(rows[0]) if rows else None

    @staticmethod
    def person_row_to_profile(row):
        """persons 表的個人資料欄位 → App 端 personProfile 形狀。

        刻意不讀 display_name（該欄位現行語意是 AI 陪伴角色名稱，見
        bootstrap_account／profile_to_person_row 的註解）；使用者本人名字走
        另開的 profile_name 欄位，避免兩種語意混在同一欄。
        """
        row = row or {}
        return {
            "name": row.get("profile_name") or "",
            "nick": row.get("nickname") or "",
            "birthYear": row.get("birth_year"),
            "birthMonth": row.get("birth_month"),
            "county": row.get("county") or "",
            "district": row.get("district") or "",
            "country": (row.get("country") or "").upper(),
            "updatedAt": row.get("updated_at") or row.get("created_at"),
        }

    @staticmethod
    def profile_to_person_row(profile):
        """個人資料卡存檔 → persons 表 PATCH payload（只送有帶到的欄位）。

        `None` 代表「這次沒帶這個欄位」（不覆蓋既有值）；空字串／0 是使用者
        明確清空，一樣要送出去蓋掉舊值。
        """
        profile = profile or {}
        row = {}
        if profile.get("name") is not None:
            row["profile_name"] = (str(profile.get("name") or "").strip()[:80]) or None
        if profile.get("nick") is not None:
            row["nickname"] = (str(profile.get("nick") or "").strip()[:40]) or None
        if profile.get("birthYear") is not None:
            try:
                year = int(profile.get("birthYear"))
                row["birth_year"] = year if 1900 <= year <= 2100 else None
            except (TypeError, ValueError):
                row["birth_year"] = None
        if profile.get("birthMonth") is not None:
            try:
                month = int(profile.get("birthMonth"))
                row["birth_month"] = month if 1 <= month <= 12 else None
            except (TypeError, ValueError):
                row["birth_month"] = None
        # 2026-07-31 跨國：地名上限跟 server.py 一致放寬到 60（西班牙市名最長 26 字）
        if profile.get("county") is not None:
            row["county"] = (str(profile.get("county") or "").strip()[:60]) or None
        if profile.get("district") is not None:
            row["district"] = (str(profile.get("district") or "").strip()[:60]) or None
        if profile.get("country") is not None:
            row["country"] = (str(profile.get("country") or "").strip()[:2].upper()) or None
        return row

    def load_person_profile(self):
        """讀本人（self.person_id）的個人資料——名稱/暱稱/生日/所在地。

        照片（avatar）不上雲，這裡不含這個欄位（沿用需求單拍板：第一版照片只留本機）。
        """
        if not self.enabled():
            return None
        row = self._first("persons", {"id": f"eq.{self.person_id}", "select": "*"})
        if not row:
            return None
        return self.person_row_to_profile(row)

    def save_person_profile(self, profile):
        """把個人資料卡存檔寫回本人（self.person_id）的 persons 列。

        persons 列在帳號 bootstrap 時就建好了（primary_care_recipient），這裡
        只做 PATCH、不需要像 companion_profiles 那樣處理「找不到列就補一筆」。
        """
        if not self.enabled():
            return None
        payload = self.profile_to_person_row(profile)
        if not payload:
            return self.load_person_profile()
        try:
            rows = self._request(
                "PATCH",
                "persons",
                query={"id": f"eq.{self.person_id}", "select": "*"},
                payload=payload,
                prefer="return=representation",
            )
        except SupabaseRequestError as exc:
            # 2026-12-02 正式線查到：028_person_country.sql 沒套到東京，persons 沒有 country 欄，
            # App 每次存個人資料都帶 country（空字串也算）→ PGRST204 → 500，
            # 名字／暱稱／生日／所在地從 7/31 起一筆都沒上雲。country 是選填欄：
            # 資料庫還沒有這欄時，拿掉它再存一次，其他欄照樣存進去；套完 028 後自然不再走這條。
            if not self._is_missing_optional_person_column(exc, payload):
                raise
            payload = {k: v for k, v in payload.items() if k not in self.OPTIONAL_PERSON_COLUMNS}
            if not payload:
                return self.load_person_profile()
            rows = self._request(
                "PATCH",
                "persons",
                query={"id": f"eq.{self.person_id}", "select": "*"},
                payload=payload,
                prefer="return=representation",
            )
        return self.person_row_to_profile(rows[0]) if rows else None

    # 後加、可能還沒套到某個環境的 persons 選填欄（缺欄時存檔先略過，不讓整筆失敗）
    OPTIONAL_PERSON_COLUMNS = ("country",)

    @classmethod
    def _is_missing_optional_person_column(cls, exc, payload):
        message = str(exc)
        if getattr(exc, "error_code", None) != "PGRST204" and "PGRST204" not in message:
            return False
        return any(
            col in payload and f"'{col}' column" in message
            for col in cls.OPTIONAL_PERSON_COLUMNS
        )

    def bootstrap_account(self, data=None):
        if not self.enabled():
            return None
        data = data or {}
        auth_user_id = data.get("authUserId") or data.get("auth_user_id") or data.get("userId") or data.get("user_id")
        if not self._is_uuid(auth_user_id):
            raise RuntimeError("Supabase account bootstrap requires a verified auth user id")

        existing_member = self._first(
            "account_members",
            {"user_id": f"eq.{auth_user_id}", "status": "eq.active", "select": "*"},
        )
        if existing_member:
            previous_account_id = self.account_id
            previous_person_id = self.person_id
            previous_family_group_id = self.family_group_id
            try:
                self.account_id = existing_member.get("account_id") or self.account_id
                # 家人圈也要換成這個人自己的（或他加入的那一圈）。沒換的話，回來的人拿到的是
                # 伺服器設定裡預設帳號的家人圈代號、名稱與成員名單。
                self.family_group_id = (self.resolve_auth_identity(auth_user_id) or {}).get("familyGroupId") or ""
                person = self._first("persons", {"account_id": f"eq.{self.account_id}", "is_primary_care_recipient": "eq.true", "select": "*"})
                if person and person.get("id"):
                    self.person_id = person["id"]
                if str(data.get("action") or "").lower() in ("update", "patch"):
                    account = self._first("accounts", {"id": f"eq.{self.account_id}", "select": "*"})
                    locale_context = localization.locale_context_from_request(
                        data,
                        account,
                        person,
                    )
                    fields = localization.locale_context_storage_fields(
                        locale_context,
                        (person or {}).get("attributes"),
                    )
                    self._request(
                        "PATCH",
                        "accounts",
                        query={"id": f"eq.{self.account_id}", "select": "*"},
                        payload=fields["account"],
                        prefer="return=representation",
                    )
                    self._request(
                        "PATCH",
                        "persons",
                        query={"id": f"eq.{self.person_id}", "select": "*"},
                        payload=fields["person"],
                        prefer="return=representation",
                    )
                return self.load_app_profile_store()
            finally:
                self.account_id = previous_account_id
                self.person_id = previous_person_id
                self.family_group_id = previous_family_group_id

        account_id = str(uuid.uuid4())
        person_id = str(uuid.uuid4())
        family_group_id = str(uuid.uuid4())
        display_name = (data.get("displayName") or data.get("display_name") or "Munea user").strip()[:80] or "Munea user"
        companion = data.get("companionProfile") or data.get("companion_profile") or {}
        locale_context = localization.locale_context_from_request(data)
        locale_fields = localization.locale_context_storage_fields(locale_context)

        account = self._request(
            "POST",
            "accounts",
            query={"select": "*"},
            payload={
                "id": account_id,
                "name": data.get("accountName") or data.get("account_name") or "Munea account",
                **locale_fields["account"],
            },
            prefer="return=representation",
        )[0]
        self._request(
            "POST",
            "account_members",
            query={"select": "*"},
            payload={
                "account_id": account_id,
                "user_id": auth_user_id,
                "role": data.get("role") or "owner",
                "status": "active",
            },
            prefer="return=representation",
        )
        person = self._request(
            "POST",
            "persons",
            query={"select": "*"},
            payload={
                "id": person_id,
                "account_id": account_id,
                "auth_user_id": auth_user_id,
                "display_name": display_name,
                "relationship": data.get("relationship") or "self",
                **locale_fields["person"],
                "is_primary_care_recipient": True,
            },
            prefer="return=representation",
        )[0]
        family_group = self._request(
            "POST",
            "family_groups",
            query={"select": "*"},
            payload={
                "id": family_group_id,
                "account_id": account_id,
                "name": data.get("familyGroupName") or data.get("family_group_name") or "Munea Care Circle",
            },
            prefer="return=representation",
        )[0]
        self._request(
            "POST",
            "family_memberships",
            query={"select": "*"},
            payload={
                "account_id": account_id,
                "family_group_id": family_group_id,
                "person_id": person_id,
                "role": "primary_user",
                "permissions": {"manage_companion": True, "view_family_dashboard": True},
            },
            prefer="return=representation",
        )

        previous_account_id = self.account_id
        previous_person_id = self.person_id
        previous_family_group_id = self.family_group_id
        try:
            self.account_id = account_id
            self.person_id = person_id
            self.family_group_id = family_group_id
            self.save_companion_profile({
                "templateId": companion.get("templateId") or companion.get("template_id") or "nening-real-female",
                "displayName": companion.get("displayName") or companion.get("display_name") or "Munea",
                "nameTouched": bool(companion.get("nameTouched") or companion.get("name_touched")),
            })
            self.save_billing_store({
                "activePlan": "free",
                "platform": "ios",
                "provider": "bootstrap",
                "subscription": {"status": "inactive"},
                "entitlements": {
                    "voiceCompanion": True,
                    "familyDashboard": True,
                    "routineReminders": True,
                    "realtimeAvatar": True,
                    "premiumAvatarMinutesMonthly": 0,
                    "familyMembersMax": 2,   # Edward 2026-07-31：免費也給 1 位家人（本人＋1），跟 server.py 的預設同步
                },
                "usageLedger": {
                    "period": time.strftime("%Y-%m"),
                    "voiceMinutesUsed": 0,
                    "voiceMinutesGranted": 5,
                    "avatarMinutesUsed": 0,
                    "avatarMinutesGranted": 0,
                    "familyMembersUsed": 1,
                    "familyMembersGranted": 1,
                },
            })
            self._request(
                "POST",
                "audit_events",
                query={"select": "*"},
                payload={
                    "account_id": account_id,
                    "actor_user_id": auth_user_id,
                    "event_type": "account_bootstrapped",
                    "target_table": "accounts",
                    "target_id": account_id,
                    "details": {"source": "munea-api"},
                },
                prefer="return=representation",
            )
            return self.load_app_profile_store()
        finally:
            self.account_id = previous_account_id
            self.person_id = previous_person_id
            self.family_group_id = previous_family_group_id

    def load_billing_store(self):
        if not self.enabled():
            return None
        subscription_row = self._first(
            "subscription_ledger",
            {
                "account_id": f"eq.{self.account_id}",
                "select": "*",
                "order": "updated_at.desc",
            },
        )
        period = time.strftime("%Y-%m")
        usage_rows = self._select(
            "usage_ledger",
            {
                "account_id": f"eq.{self.account_id}",
                "period": f"eq.{period}",
                "select": "*",
            },
        )
        return self.billing_rows_to_store(subscription_row, usage_rows, period=period)

    def save_billing_store(self, store):
        if not self.enabled():
            return None
        store = store or {}
        self._request(
            "POST",
            "subscription_ledger",
            query={"select": "*"},
            payload=self.billing_store_to_subscription_row(store),
            prefer="return=representation",
        )

        usage = store.get("usageLedger") or store.get("usage_ledger") or {}
        period = usage.get("period") or time.strftime("%Y-%m")
        for metric, used_key in (
            ("voice_minutes", "voiceMinutesUsed"),
            ("avatar_minutes", "avatarMinutesUsed"),
            ("family_members", "familyMembersUsed"),
        ):
            if used_key not in usage:
                continue
            payload = {
                "account_id": self.account_id,
                "period": period,
                "metric": metric,
                "used": usage.get(used_key) or 0,
                "granted": usage.get(self._granted_key_for_metric(metric)) or 0,
                "source": "munea-api",
            }
            rows = self._request(
                "PATCH",
                "usage_ledger",
                query={
                    "account_id": f"eq.{self.account_id}",
                    "period": f"eq.{period}",
                    "metric": f"eq.{metric}",
                    "select": "*",
                },
                payload=payload,
                prefer="return=representation",
            )
            if not rows:
                self._request(
                    "POST",
                    "usage_ledger",
                    query={"select": "*"},
                    payload=payload,
                    prefer="return=representation",
                )
        return self.load_billing_store()

    def load_credits_store(self):
        if not self.enabled():
            return None
        wallets = self._select(
            "credit_wallets",
            {"account_id": f"eq.{self.account_id}", "select": "*", "order": "created_at.asc"},
        )
        transactions = self._newest_credit_rows("credit_transactions")
        if len(transactions) >= self.CREDIT_ROWS_LIMIT:
            # 通話一分鐘一筆，講得多的人很快破 500 筆：買過什麼、發過什麼另外撈，不被扣點紀錄擠掉
            seen = {row.get("id") for row in transactions}
            others = self._newest_credit_rows("credit_transactions", {"transaction_type": "neq.consume"})
            transactions = [row for row in others if row.get("id") not in seen] + transactions
        return self.credits_rows_to_store(wallets, transactions, self._newest_credit_rows("credit_ledger"))

    CREDIT_ROWS_LIMIT = 500

    def _newest_credit_rows(self, table, extra=None):
        """最近 500 筆，舊的在前。"""
        rows = self._select(table, {
            "account_id": f"eq.{self.account_id}", **(extra or {}),
            "select": "*", "order": "created_at.desc", "limit": str(self.CREDIT_ROWS_LIMIT),
        })
        return list(reversed(rows or []))

    def load_account_credit_balances(self, account_ids):
        """一次撈多戶的點數餘額 → {accountId: 餘額}（後台名冊的「持有點數」欄用）。

        既有的 load_credits_store 綁單一帳號（request-scoped），名冊要顯示每一戶的點數時
        用不上——2026-07-29 之前後台就是因此除了當前那一戶之外通通印 0，看起來像每個人都沒點數，
        「快用完名單」那一頁也連帶失去意義。

        只算 status=active 的錢包（closed／過期的不列入可用餘額，跟 credit_wallet_summary 同義），
        一次 in.() 查完不逐戶查。查詢失敗回空 dict，讓呼叫端退回舊行為，不編數字。"""
        ids = [aid for aid in (account_ids or []) if self._is_uuid(str(aid or ""))]
        if not self.configured() or not ids:
            return {}
        rows = self._select(
            "credit_wallets",
            {"account_id": f"in.({','.join(ids)})", "status": "eq.active", "select": "account_id,balance"},
        ) or []
        balances = {}
        for row in rows:
            aid = row.get("account_id")
            if not aid:
                continue
            try:
                balances[aid] = balances.get(aid, 0.0) + float(row.get("balance") or 0)
            except (TypeError, ValueError):
                continue
        return balances

    def load_account_usage_minutes(self, account_ids, month_prefix=None, limit=20000):
        """每一戶的聊聊分鐘：總計 ＋ 本月 → {accountId: {"totalMinutes": n, "monthMinutes": n}}。

        真實來源是 credit_ledger：通話每分鐘扣 1 點記一筆
        （event_type=credits_consumed、feature=realtime_voice_avatar），所以「消耗點數」就是分鐘數。
        不用 voice_sessions（表是空的）也不用 usage_ledger（它的 used 欄一直是 0、沒在累加）。

        ⚠ 現在是一次撈流水回來在記憶體彙總。上線初期資料量小（幾十筆）沒問題，但這張表每分鐘
        長一筆——大約每月幾萬筆之後就該改成資料庫端聚合（RPC）。撈到 limit 上限時回傳
        truncated=True，呼叫端要老實標示數字可能不完整，不要假裝是全部。
        """
        ids = [aid for aid in (account_ids or []) if self._is_uuid(str(aid or ""))]
        if not self.configured() or not ids:
            return {}
        rows = self._select(
            "credit_ledger",
            {
                "account_id": f"in.({','.join(ids)})",
                "event_type": "eq.credits_consumed",
                "select": "account_id,amount,created_at",
                "order": "created_at.desc",
                "limit": str(int(limit)),
            },
        ) or []
        month_prefix = month_prefix or time.strftime("%Y-%m", time.gmtime())
        out = {aid: {"totalMinutes": 0, "monthMinutes": 0} for aid in ids}
        for row in rows:
            aid = row.get("account_id")
            if aid not in out:
                continue
            try:
                minutes = abs(float(row.get("amount") or 0))
            except (TypeError, ValueError):
                continue
            out[aid]["totalMinutes"] += minutes
            if str(row.get("created_at") or "").startswith(month_prefix):
                out[aid]["monthMinutes"] += minutes
        truncated = len(rows) >= int(limit)
        for value in out.values():
            value["totalMinutes"] = round(value["totalMinutes"], 1)
            value["monthMinutes"] = round(value["monthMinutes"], 1)
            value["truncated"] = truncated
        return out

    def load_account_plans(self, account_ids, limit=2000):
        """每一戶目前的方案 → {accountId: "free"|"plus"|"pro"}。

        讀 subscription_ledger 最新一筆——那才是後台改方案／Apple 購買真正寫進去的地方。
        ⚠ 不要從 product_events 的 subscription_purchased 推算：**後台改方案不會產生那種事件**，
        於是名冊會顯示「點數發了 200、會員身分還是免費」（2026-07-30 Edward 抓到；
        同一種病在點數欄與聊聊分鐘也各犯過一次——顯示與執行必須讀同一個來源）。

        status 不是 active 就當免費（過期／降級的 pro 不該還掛著 Pro）。查不到回空 dict。
        """
        ids = [aid for aid in (account_ids or []) if self._is_uuid(str(aid or ""))]
        if not self.configured() or not ids:
            return {}
        rows = self._select(
            "subscription_ledger",
            {
                "account_id": f"in.({','.join(ids)})",
                "select": "account_id,active_plan,status,created_at,updated_at",
                # 排序跟 App 那條路（load_billing_store）用同一個欄位。差一個欄位就可能各取到
                # 不同的紀錄、後台與手機各說各話——顯示與執行連排序都要一致。
                "order": "updated_at.desc",
                "limit": str(int(limit)),
            },
        ) or []
        latest = {}
        for row in rows:
            aid = row.get("account_id")
            if not aid or aid in latest:
                continue  # 已按時間倒序，第一筆就是最新
            latest[aid] = row
        out = {}
        for aid, row in latest.items():
            plan = str(row.get("active_plan") or "free").strip().lower()
            if str(row.get("status") or "").strip().lower() != "active":
                plan = "free"
            out[aid] = plan if plan in ("free", "plus", "pro") else "free"
        return out

    def grant_free_signup_trial(self):
        """Atomically grant the one-time account signup trial in Postgres."""
        result = self._request(
            "POST",
            "rpc/munea_grant_free_signup_trial",
            payload={
                "p_account_id": self.account_id,
                "p_person_id": self.person_id if self._is_uuid(self.person_id) else None,
            },
        )
        return result or {}

    def ensure_free_allowance(self):
        """補建這個週期的免費額度錢包（034 munea_ensure_free_allowance；冪等）。"""
        result = self._request(
            "POST",
            "rpc/munea_ensure_free_allowance",
            payload={"p_account_id": self.account_id},
        )
        return result or {}

    def load_credit_share_status(self):
        """免費額度＋家人圈共用分鐘的狀態（034 munea_credit_share_status）。

        成員只拿得到自己那一列用量；名字不在這裡（由後端從家人圈顯示名補）。
        """
        if not self.enabled():
            return None
        return self._request(
            "POST",
            "rpc/munea_credit_share_status",
            payload={
                "p_account_id": self.account_id,
                "p_person_id": self.person_id if self._is_uuid(self.person_id) else None,
            },
        )

    def save_credits_store(self, store):
        """把這次新增的帳（store["unsaved"]，由 server 記下）寫進雲端，回最新帳本。

        只寫新的那幾筆，錢包只做加減；不拿讀到時的舊餘額整包蓋回去——通話扣分鐘、另一筆入帳
        都可能剛好發生在讀跟寫中間。回傳的 replayedKeys＝別的請求已經先記過的編號。
        """
        if not self.enabled():
            return None
        unsaved = (store or {}).get("unsaved") or {}
        closed = [str(item) for item in unsaved.get("closedWalletIds") or [] if self._is_uuid(item)]
        if closed:
            self._request(
                "PATCH",
                "credit_wallets",
                query={"account_id": f"eq.{self.account_id}", "id": f"in.({','.join(closed)})",
                       "status": "eq.active", "select": "id"},
                payload={"balance": 0, "status": "closed"},
                prefer="return=representation",
            )
        replayed = [entry["tx"].get("idempotencyKey") for entry in unsaved.get("entries") or []
                    if not self._post_credit_entry(entry["tx"], entry.get("wallet") or {})]
        return {**self.load_credits_store(), "replayedKeys": replayed}

    def find_credit_entries(self, key):
        """這個交易編號記過沒有：直接用編號查，不靠最近 500 筆。記到一半斷掉的順手做完。"""
        base = {"account_id": f"eq.{self.account_id}", "select": "*", "order": "created_at.asc", "limit": "20"}
        rows = self._select("credit_transactions", {**base, "idempotency_key": f"eq.{key}"})
        if not rows:
            # 一次動到好幾個錢包的帳，編號是「主編號:序號」
            rows = [row for row in self._select("credit_transactions", {**base, "idempotency_key": f"like.{key}:*"}) or []
                    if str(row.get("idempotency_key") or "").startswith(key + ":")]
        for row in rows:
            self._settle_credit_entry(row)
        return [self.credit_transaction_row_to_transaction(row) for row in rows]

    def _post_credit_entry(self, tx, wallet):
        """記一筆帳：先用交易編號占位，再動錢包。回 True＝這次記的，False＝早就有人記過。

        占位靠 credit_transactions.idempotency_key 的唯一鍵（006）：同一張憑證同時送幾次，只有一個插得進去。
        占位時標 pending，錢包動完才標 done；中途斷線的話，下次重送會接著做完。
        """
        row = self.credit_transaction_to_row(tx)
        wallet_type = wallet.get("type") or "purchased"
        row["balance_after"] = None
        row["metadata"] = {**row["metadata"], "settlement": "pending", "wallet": {
            "id": wallet.get("id"),
            "type": wallet_type,
            "period": wallet.get("period"),
            "expiresAt": wallet.get("expiresAt"),
            "personId": self.person_id if wallet_type == "included_monthly" else None,
        }}
        keys = [row["idempotency_key"]]
        if wallet_type == "included_monthly":
            # 同一支手機換帳號再訂閱，商店給的原始編號會一樣；月額度不能因此領不到，改用帶帳號的編號
            keys.append(f"{keys[0]}:{self.account_id}")
        for key in keys:
            created = self._request(
                "POST",
                "credit_transactions",
                query={"on_conflict": "idempotency_key", "select": "*"},
                payload={**row, "idempotency_key": key},
                prefer="resolution=ignore-duplicates,return=representation",
            )
            claimed = created[0] if created else self._first(
                "credit_transactions", {"idempotency_key": f"eq.{key}", "select": "*"})
            if claimed and claimed.get("account_id") == self.account_id:
                self._settle_credit_entry(claimed)
                return bool(created)
        raise CreditKeyTakenError("credit transaction key is recorded under another account")

    def _settle_credit_entry(self, row):
        """把占了位、還沒動錢包的那筆帳做完；已經做完的（含舊版留下的帳）什麼都不做。"""
        metadata = row.get("metadata") or {}
        if metadata.get("settlement") != "pending":
            return
        spec = metadata.get("wallet") or {}
        wallet, balance = None, None
        if float(row.get("amount") or 0):
            if row.get("transaction_type") == "expire":
                wallet, balance = self._find_credit_wallet(spec), 0
            else:
                wallet = self._move_credit_wallet(row, spec)
                balance = wallet.get("balance")
            self._append_credit_ledger_event(row, wallet, balance)
        wallet_id = (wallet or {}).get("id")
        done = {
            "wallet_id": wallet_id,
            "balance_after": balance,
            "metadata": {**metadata, "settlement": "done", "localWalletId": wallet_id or metadata.get("localWalletId")},
        }
        self._request("PATCH", "credit_transactions", query={"id": f"eq.{row.get('id')}", "select": "id"},
                      payload=done, prefer="return=representation")
        row.update(done)

    def _move_credit_wallet(self, row, spec):
        """錢包加減，保證同一筆帳只動一次。

        只有「錢包跟我讀到的一模一樣」才寫得進去；剛被別人動過就重讀再算。交易編號跟餘額在同一次
        更新裡寫進錢包，所以回覆沒收到、或兩個請求同時接手時，看得出這筆動過沒有。
        """
        key = row.get("idempotency_key")
        for _ in range(12):
            wallet = self._find_credit_wallet(spec) or self._create_credit_wallet(spec)
            if not wallet:
                continue
            metadata = wallet.get("metadata") or {}
            posted = list(metadata.get("postedKeys") or [])
            if key in posted:
                return wallet
            stamp = wallet.get("updated_at")
            changed = self._request(
                "PATCH",
                "credit_wallets",
                query={
                    "id": f"eq.{wallet['id']}",
                    "account_id": f"eq.{self.account_id}",
                    "balance": f"eq.{wallet.get('balance')}",
                    "updated_at": f"eq.{stamp}" if stamp else "is.null",
                    "select": "*",
                },
                payload={**self._credit_wallet_change(row, wallet, spec),
                         "metadata": {**metadata, "postedKeys": (posted + [key])[-40:]}},
                prefer="return=representation",
            )
            if changed:
                return changed[0]
        raise SupabaseRequestError("credit wallet kept changing while posting an entry")

    @staticmethod
    def _credit_wallet_change(row, wallet, spec):
        amount, balance = float(row.get("amount") or 0), float(wallet.get("balance") or 0)
        kind = row.get("transaction_type")
        if kind == "grant" and wallet.get("wallet_type") == "included_monthly":
            # 月額度是「這一期給滿」，不是往上加
            return {"balance": amount, "status": "active", "expires_at": spec.get("expiresAt")}
        if kind == "consume":
            amount = -abs(amount)
        change = {"balance": max(0, round(balance + amount, 4))}
        return {**change, "status": "active"} if amount > 0 else change

    def _find_credit_wallet(self, spec):
        base = {"account_id": f"eq.{self.account_id}", "select": "*"}
        if self._is_uuid(spec.get("id")):
            wallet = self._first("credit_wallets", {**base, "id": f"eq.{spec['id']}"})
            if wallet:
                return wallet
        return self._first("credit_wallets", {
            **base,
            "wallet_type": f"eq.{spec.get('type')}",
            "person_id": f"eq.{spec['personId']}" if spec.get("personId") else "is.null",
            "period": f"eq.{spec['period']}" if spec.get("period") else "is.null",
        })

    def _create_credit_wallet(self, spec):
        """開一個空錢包；別人同時開好了就回 None，讓呼叫端重找。編號由內容算出來，同時開也只會有一個。"""
        payload = {
            **self.credit_wallet_to_row({**spec, "id": None, "balance": 0}),
            "id": str(uuid.uuid5(uuid.NAMESPACE_URL, "munea-credit-wallet:%s:%s:%s:%s" % (
                self.account_id, spec.get("type"), spec.get("personId") or "", spec.get("period") or ""))),
        }
        try:
            rows = self._request("POST", "credit_wallets", query={"select": "*"}, payload=payload,
                                 prefer="return=representation")
        except SupabaseRequestError as error:
            if error.status_code != 409:
                raise
            return None
        return rows[0] if rows else None

    def _append_credit_ledger_event(self, row, wallet, balance):
        existing = self._first("credit_ledger", {
            "account_id": f"eq.{self.account_id}", "source_ref": f"eq.{row.get('id')}", "select": "id"})
        if existing:
            return
        metadata = row.get("metadata") or {}
        event = self.credit_ledger_to_row({
            "eventType": "credits_" + str(metadata.get("typeLabel") or row.get("transaction_type")),
            "personId": row.get("person_id"),
            "walletUuid": (wallet or {}).get("id"),
            "walletId": (wallet or {}).get("id"),
            "creditTransactionUuid": row.get("id"),
            "amount": row.get("amount"),
            "feature": metadata.get("feature"),
            "sourceRef": row.get("id"),
        })
        self._request("POST", "credit_ledger", query={"select": "id"}, payload={**event, "balance_after": balance},
                      prefer="return=representation")

    REVOCATION_REASONS = ("apple_purchase_revoked", "apple_purchase_restored")

    def load_purchase_revocations(self, transaction_id):
        """這個帳號的退款／取消退款紀錄。查不到雲端就丟錯，不當作沒退過。"""
        rows = self._select("credit_transactions", {
            "account_id": f"eq.{self.account_id}",
            "reason": f"in.({','.join(self.REVOCATION_REASONS)})",
            "select": "metadata", "order": "created_at.asc", "limit": "500",
        })
        events = [(row.get("metadata") or {}).get("revocation") for row in rows or []]
        events = [event for event in events if isinstance(event, dict)]
        if any(event.get("transactionId") == transaction_id for event in events):
            return events
        # 舊版處理退款時沒留記號，只在稽核紀錄裡有
        audits = self._select("audit_events", {
            "account_id": f"eq.{self.account_id}",
            "event_type": "eq.apple_server_notification_applied",
            "details->>transactionId": f"eq.{transaction_id}",
            "details->>notificationType": "in.(REFUND,REVOKE,REFUND_REVERSED)",
            "select": "details,created_at", "order": "created_at.asc", "limit": "50",
        })
        return events + [{
            "transactionId": transaction_id,
            "state": "restored" if (row.get("details") or {}).get("notificationType") == "REFUND_REVERSED" else "revoked",
            "at": row.get("created_at"),
        } for row in audits or []]

    def load_privacy_requests_store(self):
        if not self.enabled():
            return None
        rows = self._select(
            "privacy_requests",
            {
                "account_id": f"eq.{self.account_id}",
                "select": "*",
                "order": "requested_at.asc",
            },
        )
        return {
            "schemaVersion": 1,
            "accountId": self.account_id,
            "requests": [self.privacy_row_to_request(row) for row in rows],
            "updatedAt": rows[-1].get("requested_at") if rows else None,
        }

    def load_admin_privacy_requests(self, limit=2000):
        """後台隱私申請：不篩 account_id，跟其他後台跨帳號頁同一套模式。"""
        if not self.enabled():
            return None
        rows = self._select_paged("privacy_requests", {"select": "*", "order": "requested_at.desc"},
                                  max(1, min(5000, int(limit or 2000))))
        return [self.privacy_row_to_request(row) for row in rows or []]

    def append_privacy_request(self, req_type, data=None):
        if not self.enabled():
            return None
        data = data or {}
        payload = {
            "account_id": self.account_id,
            "request_type": req_type,
            "status": data.get("status") or "requested",
            "reason": (data.get("reason") or "")[:120],
            "requires_reauth": bool(data.get("requiresReauth", data.get("requires_reauth", True))),
            "subscription_notice_required": bool(
                data.get("subscriptionNoticeRequired", data.get("subscription_notice_required", req_type == "account_deletion"))
            ),
            "metadata": data.get("metadata") or {},
        }
        if payload["status"] == "completed":
            payload["completed_at"] = data.get("completedAt") or data.get("completed_at") or time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
        rows = self._request(
            "POST",
            "privacy_requests",
            query={"select": "*"},
            payload=payload,
            prefer="return=representation",
        )
        return self.privacy_row_to_request(rows[0]) if rows else None

    def load_routine_reminders(self, person_id=None, status=None, limit=100):
        if not self.enabled():
            return None
        person_id = person_id if self._is_uuid(person_id or "") else self.person_id
        query = {
            "account_id": f"eq.{self.account_id}",
            "person_id": f"eq.{person_id}",
            "select": "*",
            "order": "updated_at.desc",
            "limit": str(limit or 100),
        }
        if status:
            query["status"] = f"eq.{status}"
        rows = self._select("routine_reminders", query)
        return [self.routine_reminder_row_to_item(row) for row in rows or []]

    def save_routine_reminder(self, item):
        if not self.enabled():
            return None
        payload = self.routine_reminder_to_row(item)
        reminder_id = (item or {}).get("id")
        rows = None
        if self._is_uuid(reminder_id or ""):
            rows = self._request(
                "PATCH",
                "routine_reminders",
                # 只認自己帳號的提醒：光靠編號會改到（並搬走）別人的那一筆。
                query={"id": f"eq.{reminder_id}", "account_id": f"eq.{self.account_id}", "select": "*"},
                payload=payload,
                prefer="return=representation",
            )
        elif reminder_id:
            rows = self._request(
                "PATCH",
                "routine_reminders",
                query={
                    "account_id": f"eq.{self.account_id}",
                    "schedule->>originalReminderId": f"eq.{reminder_id}",
                    "select": "*",
                },
                payload=payload,
                prefer="return=representation",
            )
        if not rows:
            rows = self._request(
                "POST",
                "routine_reminders",
                query={"select": "*"},
                payload=payload,
                prefer="return=representation",
            )
        return self.routine_reminder_row_to_item(rows[0]) if rows else None

    def update_routine_reminder(self, reminder_id, patch):
        if not self.enabled() or not reminder_id:
            return None
        # 只認自己帳號的提醒：光靠編號會讀到、改到別人的那一筆。
        query = {"id": f"eq.{reminder_id}", "account_id": f"eq.{self.account_id}", "select": "*"}
        if not self._is_uuid(reminder_id or ""):
            query = {
                "account_id": f"eq.{self.account_id}",
                "schedule->>originalReminderId": f"eq.{reminder_id}",
                "select": "*",
            }
        payload = self.routine_reminder_patch_to_row(patch)
        if not payload:
            return self.routine_reminder_row_to_item(
                self._first("routine_reminders", query)
            )
        if "schedule" in payload:
            current_query = {**query, "select": "schedule"}
            current = self._first("routine_reminders", current_query)
            payload["schedule"] = {**((current or {}).get("schedule") or {}), **(payload.get("schedule") or {})}
        rows = self._request(
            "PATCH",
            "routine_reminders",
            query=query,
            payload=payload,
            prefer="return=representation",
        )
        return self.routine_reminder_row_to_item(rows[0]) if rows else None

    def load_medication_doses(self, person_id=None, start_date=None, end_date=None, limit=1000):
        if not self.enabled():
            return None
        person_id = person_id if self._is_uuid(person_id or "") else self.person_id
        query = {
            "account_id": f"eq.{self.account_id}",
            "person_id": f"eq.{person_id}",
            "select": "*",
            "order": "scheduled_date.desc,updated_at.desc",
            "limit": str(max(1, min(5000, int(limit or 1000)))),
        }
        if start_date:
            query["scheduled_date"] = f"gte.{str(start_date)[:10]}"
        if end_date:
            # PostgREST cannot express both bounds with one dict key, so the
            # upper bound is applied after the account/person-scoped query.
            query["and"] = f"(scheduled_date.lte.{str(end_date)[:10]})"
        rows = self._select("medication_dose_events", query)
        return [self.medication_dose_row_to_item(row) for row in rows or []]

    def save_medication_dose(self, item):
        if not self.enabled():
            return None
        payload = self.medication_dose_to_row(item)
        # 服藥紀錄只掛在自己帳號的提醒底下；不是自己的提醒就不掛（紀錄照存、原編號留在備註）。
        reminder_id = payload.get("routine_reminder_id")
        if reminder_id and not self._first(
            "routine_reminders",
            {"id": f"eq.{reminder_id}", "account_id": f"eq.{self.account_id}", "select": "id"},
        ):
            payload["routine_reminder_id"] = None
            payload["metadata"] = {**(payload.get("metadata") or {}), "originalReminderId": reminder_id}
        rows = self._request(
            "POST",
            "medication_dose_events",
            query={"on_conflict": "account_id,person_id,dose_key", "select": "*"},
            payload=payload,
            prefer="resolution=merge-duplicates,return=representation",
        )
        return self.medication_dose_row_to_item(rows[0]) if rows else None

    def append_product_event(self, event):
        if not self.enabled():
            return None
        rows = self._request(
            "POST",
            "product_events",
            query={"select": "*"},
            payload=self.product_event_to_row(event),
            prefer="return=representation",
        )
        return self.product_event_row_to_event(rows[0]) if rows else None

    def append_audit_event(self, event):
        if not self.enabled():
            return None
        rows = self._request(
            "POST",
            "audit_events",
            query={"select": "*"},
            payload=self.audit_event_to_row(event),
            prefer="return=representation",
        )
        return self.audit_row_to_event(rows[0]) if rows else None

    def load_audit_events(self, limit=100):
        if not self.enabled():
            return None
        rows = self._request(
            "GET",
            "audit_events",
            query={
                "account_id": f"eq.{self.account_id}",
                "select": "*",
                "order": "created_at.desc",
                "limit": str(limit or 100),
            },
        )
        return [self.audit_row_to_event(row) for row in rows or []]

    def load_audit_events_by_type(self, event_types, limit=2000):
        """後台專用：不篩帳號，只撈指定幾種事件（待處理的「處理好了」記號掛在空帳號底下）。"""
        if not self.enabled():
            return None
        names = [str(name) for name in event_types or [] if re.fullmatch(r"[a-z_]+", str(name))]
        if not names:
            return []
        rows = self._select_paged("audit_events", {
            "event_type": f"in.({','.join(names)})",
            "select": "*",
            "order": "created_at.desc",
        }, max(1, min(5000, int(limit or 2000))))
        return [self.audit_row_to_event(row) for row in rows or []]

    def append_org_audit_event(self, event, keep_account=False):
        """機構端稽核專用：account_id 一律寫空值。
        audit_events 的讀取規則讓「帳號成員讀得到自己帳號底下的紀錄」（001）——機構的判定、備註、
        誰看過誰，都不能掛在長輩家或照護人員自己家的帳號底下，否則那家人用自己的登入就讀得到。
        失敗一律往外丟（呼叫端據此判定「寫不進就不算數」）。"""
        if not self.enabled():
            return None
        event = event or {}
        target_id = event.get("targetId") or event.get("target_id")
        actor = event.get("actorUserId") or event.get("actor_user_id")
        account = event.get("accountId") or event.get("account_id")
        row = {
            "account_id": account if (keep_account and self._is_uuid(account)) else None,
            "actor_user_id": actor if self._is_uuid(actor) else None,
            "event_type": event.get("eventType") or event.get("event_type") or "unknown_event",
            "target_table": event.get("targetTable") or event.get("target_table"),
            "target_id": target_id if self._is_uuid(target_id) else None,
            "details": event.get("details") or {},
        }
        rows = self._request("POST", "audit_events", query={"select": "*"}, payload=row, prefer="return=representation")
        if not rows:
            raise SupabaseRequestError("org audit insert returned no row", error_kind="write_failed")
        return self.audit_row_to_event(rows[0])

    def load_org_audit_events(self, client_id, event_types, since_iso=None, limit=5000):
        """機構端稽核（異常提醒的發出／判定、讀取、同意）：照事件種類＋details.clientId 撈。
        給 org_alerts 用；不帶 account_id 過濾（一家機構跨很多帳號）。"""
        if not self.enabled():
            return None
        types = [str(t) for t in (event_types or []) if t]
        if not client_id or not types:
            return []
        query = {
            "select": "*",
            "event_type": "in.(" + ",".join(types) + ")",
            "details->>clientId": f"eq.{client_id}",
            "order": "created_at.asc",
            "limit": str(max(1, min(20000, int(limit or 5000)))),
        }
        if since_iso:
            query["created_at"] = f"gte.{since_iso}"
        rows = self._request("GET", "audit_events", query=query)
        return [self.audit_row_to_event(row) for row in rows or []]

    def load_product_events(self, since_iso=None, limit=500):
        if not self.enabled():
            return None
        query = {
            "account_id": f"eq.{self.account_id}",
            "select": "*",
            "order": "event_time.desc",
            "limit": str(limit or 500),
        }
        if since_iso:
            query["event_time"] = f"gte.{since_iso}"
        rows = self._select("product_events", query)
        return [self.product_event_row_to_event(row) for row in rows]

    def load_admin_product_events(self, limit=20000, since_iso=None, event_name=None):
        """後台看板共用：不篩 account_id，service-role 全表查詢 product_events。

        兩種取法，差別在有沒有時間窗：
        - 『成長與黏著』不帶 since_iso：黏著度／留存／啟用漏斗都要抓到『比某個時間窗更早』的
          資料才能定出每個人的『第 0 天』，所以要由舊到新抓能抓到的全部。
        - 『北極星』帶 since_iso：只看最近 N 天，因此改成由新到舊——萬一撞到上限，要截在
          最舊那端，不能把剛發生的事截掉。

        量體目前還小（表剛開不久），全撈划算；之後量體大了要再依時間分頁，
        這裡先誠實留一個上限，別無限撈。帶 event_name＝只撈這一種事件。"""
        if not self.enabled():
            return None
        limit = max(1, min(50000, int(limit or 20000)))
        query = {
            "select": "*",
            "order": "event_time.desc" if since_iso else "event_time.asc",
            "limit": str(limit),
        }
        if since_iso:
            query["event_time"] = f"gte.{since_iso}"
        if event_name:
            query["event_name"] = f"eq.{event_name}"     # 只撈這一種（例：安全事件頁只要守護事件，#727）
        rows = self._select_paged("product_events", query, limit)
        return [self.product_event_row_to_event(row) for row in rows or []]

    # ── 機構專區（org_portal）批次查詢：一次撈整組帳號，不是每戶一查 ──
    # 機構窗口的彙總只算「這家 active 席次綁定的帳號」，所以用 account_id=in.(...) 一刀切，
    # 跟 enterprise_billing._load_cohort_table_rows 同一個做法。只收 UUID，別的 id 直接略過
    #（本機假帳號 "local-demo-account" 這種丟給 PostgREST 會整句壞掉）。

    @staticmethod
    def _cohort_in_filter(account_ids):
        ids = sorted({str(a) for a in (account_ids or []) if a and UUID_RE.fullmatch(str(a))})
        return f"in.({','.join(ids)})" if ids else None

    def load_org_cohort_product_events(self, account_ids, since_iso=None, limit=20000):
        """機構專區：這群帳號在 since_iso 之後的 product_events（service-role、整組一次撈）。
        沒有任何合法 UUID 就回空陣列，不打資料庫。"""
        if not self.enabled():
            return None
        account_filter = self._cohort_in_filter(account_ids)
        if not account_filter:
            return []
        limit = max(1, min(50000, int(limit or 20000)))
        query = {
            "select": "*",
            "account_id": account_filter,
            "order": "event_time.desc",
            "limit": str(limit),
        }
        if since_iso:
            query["event_time"] = f"gte.{since_iso}"
        rows = self._select("product_events", query)
        return [self.product_event_row_to_event(row) for row in rows or []]

    def load_org_cohort_medication_doses(self, account_ids, since_date=None, limit=5000):
        """機構專區：這群帳號在 since_date 之後的服藥事件（算提醒完成率用）。"""
        if not self.enabled():
            return None
        account_filter = self._cohort_in_filter(account_ids)
        if not account_filter:
            return []
        limit = max(1, min(10000, int(limit or 5000)))
        query = {
            "select": "*",
            "account_id": account_filter,
            "order": "scheduled_date.desc",
            "limit": str(limit),
        }
        if since_date:
            query["scheduled_date"] = f"gte.{str(since_date)[:10]}"
        rows = self._select("medication_dose_events", query)
        return [self.medication_dose_row_to_item(row) for row in rows or []]

    def load_memory_items(self, query=None, limit=200):
        if not self.enabled():
            return None
        query = query or {}
        filters = {
            "account_id": f"eq.{self.account_id}",
            "person_id": f"eq.{query.get('personId') or query.get('person_id') or self.person_id}",
            "deleted_at": "is.null",
            "select": "*",
            "order": "importance.desc,confidence.desc,updated_at.desc",
            "limit": str(limit or 200),
        }
        memory_type = query.get("type") or query.get("memoryType") or query.get("memory_type")
        if memory_type:
            filters["memory_type"] = f"eq.{memory_type}"
        rows = self._select("memory_items", filters)
        return [self.memory_row_to_item(row) for row in rows]

    def save_memory_items(self, items):
        if not self.enabled():
            return None
        rows_payload = [self.memory_item_to_row(item) for item in (items or [])]
        if not rows_payload:
            return []
        rows = self._request(
            "POST",
            "memory_items",
            query={"select": "*"},
            payload=rows_payload,
            prefer="return=representation",
        )
        return [self.memory_row_to_item(row) for row in rows]

    def soft_delete_memory_items(self, item_ids, deleted_at):
        """整理員用：把重複/低價值的記憶標記為隱藏（deleted_at），不真的抹掉、可還原。"""
        if not self.enabled():
            return None
        ids = [str(i) for i in (item_ids or []) if i]
        if not ids:
            return []
        id_list = ",".join(ids)
        return self._request(
            "PATCH",
            "memory_items",
            query={
                "id": f"in.({id_list})",
                "account_id": f"eq.{self.account_id}",
                "select": "id",
            },
            payload={"deleted_at": deleted_at},
            prefer="return=representation",
        )

    def load_conversation_summaries(self, query=None, limit=100):
        if not self.enabled():
            return None
        query = query or {}
        filters = {
            "account_id": f"eq.{self.account_id}",
            "select": "*",
            "order": "created_at.desc",
            "limit": str(limit or 100),
        }
        person_id = query.get("personId") or query.get("person_id")
        if person_id:
            person_id = person_id if self._is_uuid(person_id or "") else self.person_id
            filters["person_id"] = f"eq.{person_id}"
        if not (query.get("includeDeleted") or query.get("include_deleted")):
            filters["deleted_at"] = "is.null"
        rows = self._select("conversation_summaries", filters)
        return [self.conversation_summary_row_to_item(row) for row in rows]

    def save_conversation_summary(self, item):
        if not self.enabled():
            return None
        rows = self._request(
            "POST",
            "conversation_summaries",
            query={"select": "*"},
            payload=self.conversation_summary_to_row(item),
            prefer="return=representation",
        )
        return self.conversation_summary_row_to_item(rows[0]) if rows else None

    def soft_delete_conversation_summary(self, summary_id, deleted_at):
        if not self.enabled():
            return None
        rows = self._request(
            "PATCH",
            "conversation_summaries",
            query={
                "id": f"eq.{summary_id}",
                "account_id": f"eq.{self.account_id}",
                "select": "*",
            },
            payload={"deleted_at": deleted_at},
            prefer="return=representation",
        )
        return self.conversation_summary_row_to_item(rows[0]) if rows else None

    def load_perception_snapshots(self, query=None, limit=100):
        if not self.enabled():
            return None
        query = query or {}
        filters = {
            "account_id": f"eq.{self.account_id}",
            "select": "*",
            "order": "observed_at.desc",
            "limit": str(limit or 100),
        }
        person_id = query.get("personId") or query.get("person_id")
        if person_id:
            filters["person_id"] = f"eq.{person_id}"
        snapshot_type = query.get("snapshotType") or query.get("snapshot_type") or query.get("type")
        if snapshot_type:
            filters["snapshot_type"] = f"eq.{snapshot_type}"
        rows = self._select("perception_snapshots", filters)
        return [self.perception_row_to_snapshot(row) for row in rows]

    def save_perception_snapshots(self, snapshots):
        if not self.enabled():
            return None
        rows_payload = [self.perception_snapshot_to_row(snapshot) for snapshot in (snapshots or [])]
        if not rows_payload:
            return []
        rows = self._request(
            "POST",
            "perception_snapshots",
            query={"select": "*"},
            payload=rows_payload,
            prefer="return=representation",
        )
        return [self.perception_row_to_snapshot(row) for row in rows]

    def load_relationship_states(self, query=None, limit=100):
        if not self.enabled():
            return None
        query = query or {}
        filters = {
            "account_id": f"eq.{self.account_id}",
            "person_id": f"eq.{query.get('personId') or query.get('person_id') or self.person_id}",
            "deleted_at": "is.null",
            "select": "*",
            "order": "updated_at.desc",
            "limit": str(limit or 100),
        }
        template_id = query.get("personaTemplateId") or query.get("persona_template_id") or query.get("templateId")
        if template_id:
            filters["persona_template_id"] = f"eq.{template_id}"
        rows = self._select("companion_relationship_states", filters)
        return [self.relationship_row_to_state(row) for row in rows]

    def save_relationship_state(self, state):
        if not self.enabled():
            return None
        payload = self.relationship_state_to_row(state)
        query = {
            "person_id": f"eq.{payload['person_id']}",
            "persona_template_id": f"eq.{payload['persona_template_id']}",
            "select": "*",
        }
        rows = self._request(
            "PATCH",
            "companion_relationship_states",
            query=query,
            payload=payload,
            prefer="return=representation",
        )
        if not rows:
            rows = self._request(
                "POST",
                "companion_relationship_states",
                query={"select": "*"},
                payload=payload,
                prefer="return=representation",
        )
        return self.relationship_row_to_state(rows[0]) if rows else None

    def load_family_state_store(self, family_group_id=None):
        if not self.enabled():
            return None
        family_group_id = family_group_id or self.family_group_id
        rows = self._select(
            "family_state_entries",
            {
                "family_group_id": f"eq.{family_group_id}",
                "select": "*",
                "order": "updated_at.desc",
            },
        )
        return self.family_state_rows_to_store(rows)

    def save_family_state_entry(self, key, value, family_group_id=None, updated_by_person_id=None):
        if not self.enabled():
            return None
        family_group_id = family_group_id or self.family_group_id
        family_account_id = self.family_group_account_id(family_group_id)
        if not self._is_uuid(family_account_id or ""):
            return None
        payload = {
            "account_id": family_account_id,
            "family_group_id": family_group_id,
            "state_key": key,
            "value": value,
            "updated_by_person_id": updated_by_person_id or self.person_id,
        }
        query = {
            "account_id": f"eq.{payload['account_id']}",
            "family_group_id": f"eq.{payload['family_group_id']}",
            "state_key": f"eq.{payload['state_key']}",
            "select": "*",
        }
        rows = self._request(
            "PATCH",
            "family_state_entries",
            query=query,
            payload=payload,
            prefer="return=representation",
        )
        if not rows:
            rows = self._request(
                "POST",
                "family_state_entries",
                query={"select": "*"},
                payload=payload,
                prefer="return=representation",
            )
        return self.family_state_row_to_entry(rows[0]) if rows else None

    def family_group_account_id(self, family_group_id):
        if not self._is_uuid(family_group_id or ""):
            return None
        if family_group_id == self.family_group_id:
            row = self._first("family_groups", {"id": f"eq.{family_group_id}", "select": "account_id"})
        else:
            row = self._first("family_groups", {"id": f"eq.{family_group_id}", "select": "account_id"})
        return (row or {}).get("account_id")

    def load_family_invitations(self, family_group_id=None, status=None, limit=100):
        if not self.enabled():
            return None
        family_group_id = family_group_id if self._is_uuid(family_group_id or "") else self.family_group_id
        query = {
            "account_id": f"eq.{self.account_id}",
            "family_group_id": f"eq.{family_group_id}",
            "select": "*",
            "order": "created_at.desc",
            "limit": str(limit or 100),
        }
        if status:
            query["status"] = f"eq.{status}"
        rows = self._select("family_invitations", query)
        return [self.family_invitation_row_to_invitation(row) for row in rows or []]

    def find_pending_family_invitation_by_short_code(self, short_code):
        """Server-only lookup for the one-time join-code exchange.

        This deliberately does not use the caller's account scope: the applicant
        belongs to a different account until the exchange succeeds.  It returns
        only an exact, still-pending code and is called only after authentication
        and entitlement checks in server.py.
        """
        if not self.enabled() or not (len(str(short_code or "")) == 6 and str(short_code).isdigit()):
            return None
        rows = self._select("family_invitations", {
            "short_code": f"eq.{short_code}",
            "status": "eq.pending",
            "select": "*",
            "limit": "2",
        })
        if len(rows or []) != 1:
            return None
        return self.family_invitation_row_to_invitation(rows[0])

    def update_family_invitation_by_id_unscoped(self, invitation_id, patch):
        """Server-only mutation paired with exact-code lookup above."""
        if not self.enabled() or not self._is_uuid(invitation_id or ""):
            return None
        payload = self.family_invitation_patch_to_row(patch)
        if not payload:
            return self.family_invitation_row_to_invitation(
                self._first("family_invitations", {"id": f"eq.{invitation_id}", "select": "*"})
            )
        rows = self._request(
            "PATCH",
            "family_invitations",
            query={"id": f"eq.{invitation_id}", "select": "*"},
            payload=payload,
            prefer="return=representation",
        )
        return self.family_invitation_row_to_invitation(rows[0]) if rows else None

    def load_family_circle_unscoped(self, family_group_id):
        """Read the server-owned member roster for a capacity check."""
        if not self.enabled() or not self._is_uuid(family_group_id or ""):
            return None
        rows = self._select("family_state_entries", {
            "family_group_id": f"eq.{family_group_id}",
            "state_key": "eq.circle",
            "select": "*",
            "limit": "1",
        })
        if not rows:
            return []
        value = rows[0].get("value")
        return value if isinstance(value, list) else []

    def count_family_members_unscoped(self, family_group_id):
        if not self.enabled() or not self._is_uuid(family_group_id or ""):
            return None
        rows = self._select("family_memberships", {
            "family_group_id": f"eq.{family_group_id}",
            "select": "id",
            "limit": "100",
        })
        return len(rows or [])

    def family_group_owner_account_unscoped(self, family_group_id):
        """建立這個圈的帳號（family_groups.account_id）。找不到回 None。"""
        if not self.enabled() or not self._is_uuid(family_group_id or ""):
            return None
        group = self._first("family_groups", {"id": f"eq.{family_group_id}", "select": "account_id"}) or {}
        account_id = group.get("account_id")
        return account_id if self._is_uuid(account_id or "") else None

    def delete_family_membership_unscoped(self, family_group_id, person_id):
        """刪掉「某人在某個圈」的成員關係（只刪這一對）。回刪了幾筆。

        誰能刪誰由呼叫端（server.family_membership_response）判斷；這裡只做資料動作。
        伺服器決定誰看得到誰的健康紀錄，看的就是這張表——刪掉才是真的「不再看得到」。"""
        if not self.enabled() or not self._is_uuid(family_group_id or "") or not self._is_uuid(person_id or ""):
            return 0
        rows = self._request(
            "DELETE",
            "family_memberships",
            query={
                "family_group_id": f"eq.{family_group_id}",
                "person_id": f"eq.{person_id}",
                "select": "id",
            },
            prefer="return=representation",
        )
        return len(rows or [])

    def own_family_group_id_unscoped(self):
        """這個帳號自己建立的圈（退出別人的圈之後回到這裡）。"""
        if not self.enabled():
            return None
        group = self._first("family_groups", {"account_id": f"eq.{self.account_id}", "select": "id", "limit": "1"}) or {}
        group_id = group.get("id")
        return group_id if self._is_uuid(group_id or "") else None

    def add_family_member_after_invitation_unscoped(self, family_group_id, person_id):
        """Attach the authenticated invitee to the inviter's group exactly once."""
        if not self.enabled() or not self._is_uuid(family_group_id or "") or not self._is_uuid(person_id or ""):
            return None
        group = self._first("family_groups", {"id": f"eq.{family_group_id}", "select": "account_id"}) or {}
        account_id = group.get("account_id")
        if not self._is_uuid(account_id or ""):
            return None
        existing = self._first("family_memberships", {
            "family_group_id": f"eq.{family_group_id}",
            "person_id": f"eq.{person_id}",
            "select": "*",
        })
        if existing:
            return self.family_membership_row_to_member(existing)
        rows = self._request(
            "POST",
            "family_memberships",
            query={"select": "*"},
            payload={
                "account_id": account_id,
                "family_group_id": family_group_id,
                "person_id": person_id,
                "role": "family_contact",
                "permissions": {"familyCircleMember": True, "view_family_dashboard": True},
            },
            prefer="return=representation",
        )
        return self.family_membership_row_to_member(rows[0]) if rows else None

    def remove_external_family_memberships_for_account_unscoped(self, account_id):
        """Remove an expired subscriber from circles owned by other accounts."""
        if not self.enabled() or not self._is_uuid(account_id or ""):
            return 0
        people = self._select("persons", {"account_id": f"eq.{account_id}", "select": "id"})
        removed = 0
        for person in people or []:
            person_id = person.get("id")
            if not self._is_uuid(person_id or ""):
                continue
            memberships = self._select("family_memberships", {"person_id": f"eq.{person_id}", "select": "*"})
            for membership in memberships or []:
                # Preserve the member's own circle.  Cross-account rows are
                # created only by the accepted-invitation flow.
                if membership.get("account_id") == account_id:
                    continue
                self._request(
                    "DELETE", "family_memberships",
                    query={"id": f"eq.{membership.get('id')}", "select": "id"},
                    prefer="return=representation",
                )
                removed += 1
        return removed

    def create_family_invitation(self, invitation):
        if not self.enabled():
            return None
        payload = self.family_invitation_to_row(invitation)
        rows = self._request(
            "POST",
            "family_invitations",
            query={"select": "*"},
            payload=payload,
            prefer="return=representation",
        )
        return self.family_invitation_row_to_invitation(rows[0]) if rows else None

    def update_family_invitation(self, invitation_id, patch):
        if not self.enabled() or not self._is_uuid(invitation_id or ""):
            return None
        payload = self.family_invitation_patch_to_row(patch)
        if not payload:
            return self.family_invitation_row_to_invitation(
                self._first("family_invitations", {"id": f"eq.{invitation_id}", "select": "*"})
            )
        rows = self._request(
            "PATCH",
            "family_invitations",
            query={"id": f"eq.{invitation_id}", "select": "*"},
            payload=payload,
            prefer="return=representation",
        )
        return self.family_invitation_row_to_invitation(rows[0]) if rows else None

    def load_consent_records(self, person_id=None, consent_type=None, status=None, limit=100):
        if not self.enabled():
            return None
        person_id = person_id if self._is_uuid(person_id or "") else self.person_id
        query = {
            "account_id": f"eq.{self.account_id}",
            "person_id": f"eq.{person_id}",
            "select": "*",
            "order": "created_at.desc",
            "limit": str(limit or 100),
        }
        if consent_type:
            query["consent_type"] = f"eq.{consent_type}"
        if status:
            query["status"] = f"eq.{status}"
        rows = self._select("consent_records", query)
        return [self.consent_record_row_to_record(row) for row in rows or []]

    def append_consent_record(self, record):
        if not self.enabled():
            return None
        payload = self.consent_record_to_row(record)
        rows = self._request(
            "POST",
            "consent_records",
            query={"select": "*"},
            payload=payload,
            prefer="return=representation",
        )
        return self.consent_record_row_to_record(rows[0]) if rows else None

    def revoke_consent_record(self, record_id=None, person_id=None, consent_type=None, patch=None):
        if not self.enabled():
            return None
        target_id = record_id if self._is_uuid(record_id or "") else None
        if not target_id:
            lookup_person_id = person_id if self._is_uuid(person_id or "") else self.person_id
            query = {
                "account_id": f"eq.{self.account_id}",
                "person_id": f"eq.{lookup_person_id}",
                "status": "eq.granted",
                "select": "*",
                "order": "created_at.desc",
                "limit": "1",
            }
            if consent_type:
                query["consent_type"] = f"eq.{consent_type}"
            rows = self._select("consent_records", query)
            target_id = (rows[0] or {}).get("id") if rows else None
        if not target_id:
            return None
        payload = self.consent_record_revoke_patch_to_row(patch or {})
        rows = self._request(
            "PATCH",
            "consent_records",
            # 只能撤回自己帳號的同意紀錄。
            query={"id": f"eq.{target_id}", "account_id": f"eq.{self.account_id}", "select": "*"},
            payload=payload,
            prefer="return=representation",
        )
        return self.consent_record_row_to_record(rows[0]) if rows else None

    def load_wellbeing_signals(self, person_id=None, limit=200):
        if not self.enabled():
            return None
        person_id = person_id if self._is_uuid(person_id or "") else self.person_id
        query = {
            "account_id": f"eq.{self.account_id}",
            "select": "*",
            "order": "observed_at.desc",
            "limit": str(limit or 200),
        }
        query["person_id"] = f"eq.{person_id}"
        rows = self._select("wellbeing_signals", query)
        return [self.wellbeing_row_to_signal(row) for row in reversed(rows or [])]

    def append_wellbeing_signal(self, signal):
        if not self.enabled():
            return None
        payload = self.wellbeing_signal_to_row(signal)
        rows = self._request(
            "POST",
            "wellbeing_signals",
            query={"select": "*"},
            payload=payload,
            prefer="return=representation",
        )
        return self.wellbeing_row_to_signal(rows[0]) if rows else None

    def load_family_activities(self, family_group_id=None, status=None, limit=100):
        if not self.enabled():
            return None
        family_group_id = family_group_id if self._is_uuid(family_group_id or "") else self.family_group_id
        query = {
            "account_id": f"eq.{self.account_id}",
            "family_group_id": f"eq.{family_group_id}",
            "select": "*",
            "order": "updated_at.desc",
            "limit": str(limit or 100),
        }
        if status:
            query["status"] = f"eq.{status}"
        rows = self._select("family_activities", query)
        activities = []
        for row in rows or []:
            participants = self._select(
                "family_activity_participants",
                {
                    "account_id": f"eq.{self.account_id}",
                    "family_activity_id": f"eq.{row.get('id')}",
                    "select": "*",
                    "order": "updated_at.desc",
                },
            )
            activities.append(self.family_activity_row_to_activity(row, participants=participants))
        return activities

    def save_family_activity(self, activity):
        if not self.enabled():
            return None
        payload = self.family_activity_to_row(activity)
        activity_id = (activity or {}).get("id")
        rows = None
        if self._is_uuid(activity_id or ""):
            rows = self._request(
                "PATCH",
                "family_activities",
                # 只能改自己帳號的活動。
                query={"id": f"eq.{activity_id}", "account_id": f"eq.{self.account_id}", "select": "*"},
                payload=payload,
                prefer="return=representation",
            )
        if not rows:
            rows = self._request(
                "POST",
                "family_activities",
                query={"select": "*"},
                payload=payload,
                prefer="return=representation",
            )
        saved = self.family_activity_row_to_activity(rows[0]) if rows else None
        for participant in (activity or {}).get("participants") or []:
            self.save_family_activity_participant((saved or {}).get("id"), participant)
        if saved:
            saved["participants"] = self.load_family_activity_participants(saved["id"])
        return saved

    def load_family_activity_participants(self, activity_id):
        if not self.enabled() or not self._is_uuid(activity_id or ""):
            return []
        rows = self._select(
            "family_activity_participants",
            {
                "account_id": f"eq.{self.account_id}",
                "family_activity_id": f"eq.{activity_id}",
                "select": "*",
                "order": "updated_at.desc",
            },
        )
        return [self.family_activity_participant_row_to_participant(row) for row in rows or []]

    def save_family_activity_participant(self, activity_id, participant):
        if not self.enabled() or not self._is_uuid(activity_id or ""):
            return None
        # 活動要是自己帳號的，才能往裡面加人、改參加狀態。
        if not self._first(
            "family_activities",
            {"id": f"eq.{activity_id}", "account_id": f"eq.{self.account_id}", "select": "id"},
        ):
            return None
        payload = self.family_activity_participant_to_row(activity_id, participant)
        person_id = payload["person_id"]
        rows = self._request(
            "PATCH",
            "family_activity_participants",
            query={
                "family_activity_id": f"eq.{activity_id}",
                "person_id": f"eq.{person_id}",
                "account_id": f"eq.{self.account_id}",
                "select": "*",
            },
            payload=payload,
            prefer="return=representation",
        )
        if not rows:
            rows = self._request(
                "POST",
                "family_activity_participants",
                query={"select": "*"},
                payload=payload,
                prefer="return=representation",
            )
        return self.family_activity_participant_row_to_participant(rows[0]) if rows else None

    def load_family_members(self, family_group_id=None, limit=100):
        if not self.enabled():
            return None
        family_group_id = self._resolve_family_group_id(family_group_id)
        if not self._is_uuid(family_group_id or ""):
            return None
        rows = self._select(
            "family_memberships",
            {
                "family_group_id": f"eq.{family_group_id}",
                "select": "*",
                "order": "updated_at.desc",
                "limit": str(limit or 100),
            },
        )
        return [self.family_membership_row_to_member(row) for row in rows or []]

    def _family_member_exists(self, family_group_id, person_id):
        if not self._is_uuid(family_group_id or "") or not self._is_uuid(person_id or ""):
            return False
        return bool(self._first("family_memberships", {
            "family_group_id": f"eq.{family_group_id}",
            "person_id": f"eq.{person_id}",
            "select": "id",
        }))

    def create_family_relay(self, relay):
        if not self.enabled() or not self.request_scoped:
            return None
        relay = relay or {}
        family_group_id = self._resolve_family_group_id(relay.get("familyGroupId") or relay.get("family_group_id"))
        recipient_person_id = relay.get("recipientPersonId") or relay.get("recipient_person_id")
        if not self.owns_family_group_id(family_group_id):
            raise PermissionError("family_relay_group_forbidden")
        if not self._family_member_exists(family_group_id, self.person_id):
            raise PermissionError("family_relay_sender_not_member")
        if not self._family_member_exists(family_group_id, recipient_person_id):
            raise PermissionError("family_relay_recipient_not_member")
        if recipient_person_id == self.person_id:
            raise ValueError("family_relay_recipient_self")
        sender_person = self._first("persons", {"id": f"eq.{self.person_id}", "select": "display_name,relationship"}) or {}
        recipient_person = self._first("persons", {"id": f"eq.{recipient_person_id}", "select": "display_name,relationship"}) or {}
        payload = self.family_relay_to_row({
            **relay,
            "accountId": self.family_group_account_id(family_group_id),
            "familyGroupId": family_group_id,
            "senderPersonId": self.person_id,
            "senderLabel": sender_person.get("display_name") or sender_person.get("relationship") or "家人",
            "recipientLabel": recipient_person.get("display_name") or recipient_person.get("relationship") or "家人",
            "status": "pending",
        })
        rows = self._request(
            "POST", "family_relay_messages", query={"select": "*"},
            payload=payload, prefer="return=representation",
        )
        return self.family_relay_row_to_relay(rows[0]) if rows else None

    def load_family_relays(self, direction="received", status=None, limit=50):
        if not self.enabled() or not self.request_scoped:
            return None
        query = {
            "family_group_id": f"eq.{self.family_group_id}",
            "select": "*",
            "order": "created_at.desc",
            "limit": str(max(1, min(100, int(limit or 50)))),
        }
        if direction == "sent":
            query["sender_person_id"] = f"eq.{self.person_id}"
        else:
            query["recipient_person_id"] = f"eq.{self.person_id}"
        if status:
            query["status"] = f"eq.{status}"
        rows = self._select("family_relay_messages", query)
        return [self.family_relay_row_to_relay(row) for row in rows or []]

    def claim_next_family_relay(self):
        if not self.enabled() or not self.request_scoped:
            return None
        # A force-quit can prevent the App from sending release. Requeue only
        # this recipient's old claim so one crashed call cannot strand it.
        stale_before = time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime(time.time() - 600))
        self._request(
            "PATCH", "family_relay_messages",
            query={
                "family_group_id": f"eq.{self.family_group_id}",
                "recipient_person_id": f"eq.{self.person_id}",
                "status": "eq.claimed", "claimed_at": f"lt.{stale_before}",
            },
            payload={"status": "pending", "claim_token": None, "claimed_at": None},
        )
        pending = self._select("family_relay_messages", {
            "family_group_id": f"eq.{self.family_group_id}",
            "recipient_person_id": f"eq.{self.person_id}",
            "status": "eq.pending",
            "expires_at": f"gt.{time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime())}",
            "select": "*",
            "order": "created_at.asc",
            "limit": "1",
        })
        if not pending:
            return None
        relay_id = pending[0].get("id")
        token = str(uuid.uuid4())
        rows = self._request(
            "PATCH", "family_relay_messages",
            query={"id": f"eq.{relay_id}", "recipient_person_id": f"eq.{self.person_id}", "status": "eq.pending", "select": "*"},
            payload={"status": "claimed", "claim_token": token, "claimed_at": time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime())},
            prefer="return=representation",
        )
        return self.family_relay_row_to_relay(rows[0]) if rows else None

    def update_family_relay_status(self, relay_id, action, claim_token=None):
        if not self.enabled() or not self.request_scoped or not self._is_uuid(relay_id or ""):
            return None
        current = self._first("family_relay_messages", {"id": f"eq.{relay_id}", "select": "*"})
        if not current:
            return None
        is_sender = current.get("sender_person_id") == self.person_id
        is_recipient = current.get("recipient_person_id") == self.person_id
        if action == "cancel":
            if not is_sender or current.get("status") not in ("pending", "claimed"):
                raise PermissionError("family_relay_cancel_forbidden")
            patch = {"status": "cancelled", "cancelled_at": time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime())}
        elif action == "report":
            if not is_recipient:
                raise PermissionError("family_relay_report_forbidden")
            patch = {"status": "reported"}
        elif action in ("ack", "release"):
            if not is_recipient or current.get("status") != "claimed" or not claim_token or current.get("claim_token") != claim_token:
                raise PermissionError("family_relay_claim_forbidden")
            patch = ({"status": "delivered", "delivered_at": time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime())}
                     if action == "ack" else {"status": "pending", "claim_token": None, "claimed_at": None})
        else:
            raise ValueError("family_relay_action_invalid")
        rows = self._request(
            "PATCH", "family_relay_messages",
            query={"id": f"eq.{relay_id}", "select": "*"}, payload=patch, prefer="return=representation",
        )
        return self.family_relay_row_to_relay(rows[0]) if rows else None

    def load_notification_settings(self, person_id=None):
        """通知中心設定（migration 017）。沒存過回 None（上層套預設值）。"""
        if not self.enabled():
            return None
        person = person_id if self._is_uuid(person_id) else self.person_id
        if not self._is_uuid(person):
            return None
        row = self._first("notification_settings",
                          {"person_id": f"eq.{person}", "select": "*"})
        if not row:
            return None
        return {
            "personId": row.get("person_id"),
            "pushEnabled": bool(row.get("push_enabled")),
            "categories": row.get("categories") or {},
            "updatedAt": row.get("updated_at"),
        }

    def save_notification_settings(self, settings):
        if not self.enabled():
            return None
        settings = settings or {}
        person = settings.get("personId") or settings.get("person_id")
        if not self._is_uuid(person):
            person = self.person_id
        if not self._is_uuid(person):
            return None
        payload = {
            "person_id": person,
            "push_enabled": bool(settings.get("pushEnabled")),
            "categories": settings.get("categories") or {},
            "updated_at": settings.get("updatedAt")
            or time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        }
        rows = self._request(
            "POST", "notification_settings",
            query={"select": "*", "on_conflict": "person_id"},
            payload=payload,
            prefer="resolution=merge-duplicates,return=representation",
        )
        row = rows[0] if rows else payload
        return {
            "personId": row.get("person_id"),
            "pushEnabled": bool(row.get("push_enabled")),
            "categories": row.get("categories") or {},
            "updatedAt": row.get("updated_at"),
        }

    def load_push_devices(self, include_invalid=False, limit=20):
        if not self.enabled() or not self.request_scoped:
            return None
        query = {
            "account_id": f"eq.{self.account_id}",
            "person_id": f"eq.{self.person_id}",
            "select": "*",
            "order": "last_seen_at.desc",
            "limit": str(max(1, min(int(limit or 20), 100))),
        }
        if not include_invalid:
            query["invalidated_at"] = "is.null"
        rows = self._select("push_devices", query)
        return [self.push_device_row_to_device(row) for row in rows or []]

    def upsert_push_device(self, device):
        if not self.enabled() or not self.request_scoped:
            return None
        payload = self.push_device_to_row(device)
        if not payload.get("token") or not payload.get("token_hash"):
            raise ValueError("push_token_invalid")
        existing = self._first("push_devices", {
            "token_hash": f"eq.{payload['token_hash']}",
            "environment": f"eq.{payload['environment']}",
            "bundle_id": f"eq.{payload['bundle_id']}",
            "select": "*",
        })
        rows = None
        if existing:
            if existing.get("person_id") != payload.get("person_id"):
                # 同一支手機換人登入：前一位還沒送出去的通知先作廢，不能跳到這一位的手機上（2026-12-23）
                self._request(
                    "PATCH", "notification_deliveries",
                    query={"device_id": f"eq.{existing.get('id')}", "status": "in.(queued,sending,failed)", "select": "id"},
                    payload={"status": "suppressed", "error_code": "device_changed_owner"},
                    prefer="return=representation",
                )
            rows = self._request(
                "PATCH", "push_devices",
                query={"id": f"eq.{existing.get('id')}", "select": "*"},
                payload={**payload, "invalidated_at": None},
                prefer="return=representation",
            )
        if not rows:
            rows = self._request(
                # 同一支手機的登記可能同時到兩次（開 App 與登入完成各送一次）：晚到的那次改成更新，不要撞成錯誤。
                "POST", "push_devices",
                query={"select": "*", "on_conflict": "token_hash,environment,bundle_id"}, payload=payload,
                prefer="resolution=merge-duplicates,return=representation",
            )
        return self.push_device_row_to_device(rows[0]) if rows else None

    def disable_push_device(self, device_id=None, token_hash=None):
        if not self.enabled() or not self.request_scoped:
            return None
        query = {
            "account_id": f"eq.{self.account_id}",
            "person_id": f"eq.{self.person_id}",
            "select": "*",
        }
        if self._is_uuid(device_id or ""):
            query["id"] = f"eq.{device_id}"
        elif token_hash:
            query["token_hash"] = f"eq.{token_hash}"
        else:
            raise ValueError("push_device_id_required")
        rows = self._request(
            "PATCH", "push_devices", query=query,
            payload={
                "notifications_enabled": False,
                "invalidated_at": time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime()),
            },
            prefer="return=representation",
        )
        return self.push_device_row_to_device(rows[0]) if rows else None

    def disable_push_devices_for_person(self):
        """這個人關掉通知總開關：名下每一支還在收的手機都停。回停了幾支。"""
        if not self.enabled() or not self.request_scoped:
            return 0
        rows = self._request(
            "PATCH", "push_devices",
            query={"account_id": f"eq.{self.account_id}", "person_id": f"eq.{self.person_id}",
                   "invalidated_at": "is.null", "select": "id"},
            payload={"notifications_enabled": False,
                     "invalidated_at": time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime())},
            prefer="return=representation",
        )
        return len(rows or [])

    def family_group_ids_for_person(self, person_id):
        """這個人在的每一個家庭圈，新加入的排前面（跟 resolve_auth_identity 同一個順序）。"""
        if not self.enabled() or not self._is_uuid(person_id or ""):
            return []
        rows = self._select("family_memberships", {
            "person_id": f"eq.{person_id}", "select": "family_group_id", "order": "created_at.desc", "limit": "10",
        })
        return [row["family_group_id"] for row in rows or [] if row.get("family_group_id")]

    def has_overdue_safety_delivery(self, before_iso, after_iso):
        """有沒有給緊急聯絡人的通知，在這段時間內排進去、到現在還沒送出去（手機已經失效的不算）。
        更早的已經過期、不會再送，不算「卡住」，不然一筆舊的會讓告警一直響。"""
        return bool(self._select("notification_deliveries", {
            "status": "in.(queued,sending,failed)",
            "and": f"(created_at.lt.{before_iso},created_at.gte.{after_iso})",
            "select": "id,notification_events!inner(event_type),push_devices!inner(id)",
            "notification_events.event_type": "eq.health_alert",
            "push_devices.invalidated_at": "is.null",
            "push_devices.notifications_enabled": "eq.true",
            "limit": "1",
        }))

    def load_safety_notifications(self, since_iso):
        """後台「安全紀錄」用：聊天警訊給緊急聯絡人的通知有沒有送出去。只回編號、時間、狀態，不回內容。"""
        rows, page = [], 1000
        for offset in range(0, 10 * page, page):
            batch = self._select("notification_events", {
                "event_type": "eq.health_alert",
                "metadata->>category": "eq.guardian",
                "created_at": f"gte.{since_iso}",
                "select": "actor_person_id,recipient_person_id,metadata,created_at,"
                          "notification_deliveries(status,error_code)",
                "order": "created_at.desc,id",
                "limit": str(page), "offset": str(offset),
            }) or []
            rows += batch
            if len(batch) < page:
                break
        return rows

    def person_label(self, person_id):
        """緊急聯絡人通知文案要怎麼稱呼這位長輩——本人填過的稱呼/名稱優先，沒填就退到
        persons.relationship（跟既有 create_family_relay 的 sender_person.get('display_name') or
        sender_person.get('relationship') 同一套退路，差別是這裡優先 profile_name/nickname：
        persons.display_name 實際存的是 AI 陪伴角色名稱、不是本人姓名，不適合拿來叫長輩）。"""
        if not self.enabled() or not self._is_uuid(person_id or ""):
            return ""
        person = self._first("persons", {
            "id": f"eq.{person_id}",
            "select": "profile_name,nickname,display_name,relationship",
        }) or {}
        label = (
            person.get("profile_name") or person.get("nickname")
            or person.get("display_name") or person.get("relationship") or ""
        )
        return str(label).strip()

    def push_readiness_for_persons(self, person_ids):
        """這幾個 person_id 裡誰至少有一台「推播送得到」的手機（notifications_enabled、
        permission 已授權、沒被標失效）——只回 True/False，不回 token／裝置細節。給緊急聯絡人
        選人畫面用的誠實提示（『他的手機還沒開通知』），不是給聯絡人的個資查詢。
        跨帳號查（聯絡人通常是另一個 Supabase 帳號）：service role 本來就不受 RLS 限制，
        push_devices 本身 revoke all from anon/authenticated，只有這條服務端路徑能查。"""
        if not self.enabled() or not person_ids:
            return {}
        ids = [pid for pid in person_ids if self._is_uuid(pid or "")]
        if not ids:
            return {}
        id_str = ",".join(ids)
        try:
            rows = self._select("push_devices", {
                "person_id": f"in.({id_str})",
                "notifications_enabled": "eq.true",
                "permission_status": "in.(authorized,provisional)",
                "invalidated_at": "is.null",
                "select": "person_id",
            })
        except Exception:
            return {}
        ready = {r.get("person_id") for r in (rows or []) if r.get("person_id")}
        return {pid: (pid in ready) for pid in person_ids}

    def enqueue_notification_event(self, event):
        if not self.enabled():
            return None
        payload = self.notification_event_to_rpc(event)
        rows = self._request(
            "POST", "rpc/enqueue_notification_event", payload=payload,
            prefer="return=representation",
        )
        if isinstance(rows, dict):
            return self.notification_event_row_to_event(rows)
        return self.notification_event_row_to_event(rows[0]) if rows else None

    def notification_locale_for_person(self, person_id, requested_locale=None):
        if requested_locale:
            return notification_service.notification_locale(requested_locale)
        if not self.enabled() or not self._is_uuid(person_id or ""):
            return notification_service.notification_locale()
        device = self._first("push_devices", {
            "person_id": f"eq.{person_id}",
            "notifications_enabled": "eq.true",
            "invalidated_at": "is.null",
            "select": "locale,last_seen_at",
            "order": "last_seen_at.desc",
            "limit": "1",
        })
        if device and device.get("locale"):
            return notification_service.notification_locale(device.get("locale"))
        person = self._first("persons", {
            "id": f"eq.{person_id}",
            "select": "account_id,locale",
        })
        account = None
        if person and person.get("account_id"):
            account = self._first("accounts", {
                "id": f"eq.{person.get('account_id')}",
                "select": "locale",
            })
        return notification_service.notification_locale(
            (account or {}).get("locale") or (person or {}).get("locale")
        )

    def load_notification_events(self, unread_only=False, include_archived=False, event_type=None, limit=100):
        if not self.enabled() or not self.request_scoped:
            return None
        query = {
            "account_id": f"eq.{self.account_id}",
            "recipient_person_id": f"eq.{self.person_id}",
            "select": "*",
            "order": "created_at.desc",
            "limit": str(max(1, min(int(limit or 100), 500))),
        }
        if unread_only:
            query["read_at"] = "is.null"
        if not include_archived:
            query["archived_at"] = "is.null"
        if event_type:
            query["event_type"] = f"eq.{event_type}"
        rows = self._select("notification_events", query)
        return [self.notification_event_row_to_event(row) for row in rows or []]

    def mark_notification_event(self, event_id, action):
        if not self.enabled() or not self.request_scoped or not self._is_uuid(event_id or ""):
            return None
        current = self._first("notification_events", {
            "id": f"eq.{event_id}",
            "account_id": f"eq.{self.account_id}",
            "recipient_person_id": f"eq.{self.person_id}",
            "select": "*",
        })
        if not current:
            return None
        now = time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime())
        if action == "read":
            patch = {"read_at": current.get("read_at") or now}
        elif action == "archive":
            patch = {"archived_at": current.get("archived_at") or now}
        elif action == "opened":
            patch = {"read_at": current.get("read_at") or now}
        elif action == "actioned":
            patch = {"read_at": current.get("read_at") or now, "acted_at": current.get("acted_at") or now}
        else:
            raise ValueError("notification_action_invalid")
        rows = self._request(
            "PATCH", "notification_events",
            query={"id": f"eq.{event_id}", "select": "*"},
            payload=patch, prefer="return=representation",
        )
        if action in ("opened", "actioned"):
            delivery_patch = {"status": action, f"{action}_at": now}
            self._request(
                "PATCH", "notification_deliveries",
                query={"event_id": f"eq.{event_id}"}, payload=delivery_patch,
                prefer="return=minimal",
            )
        return self.notification_event_row_to_event(rows[0]) if rows else None

    def claim_notification_deliveries(self, limit=50, channels=("apns",)):
        if not self.enabled():
            return None
        payload = {"p_limit": max(1, min(int(limit or 50), 200))}
        try:
            rows = self._request(
                "POST", "rpc/claim_notification_deliveries",
                payload={**payload, "p_channels": list(channels)},
                prefer="return=representation",
            )
        except SupabaseRequestError as error:
            # 資料庫還沒套 037（不認得 p_channels）：裡面只會有 iPhone 的，照舊領，不能讓 iPhone 的推播跟著停。
            if error.error_code != "PGRST202":
                raise
            if "apns" not in channels:
                return []
            rows = self._request(
                "POST", "rpc/claim_notification_deliveries", payload=payload,
                prefer="return=representation",
            )
        rows = rows or []
        # 領件函式沒帶收件人，分類開關就查不到是誰的設定（2026-12-23 補查一次）。給緊急聯絡人的不看設定，不用查。
        # 查不到就不補，呼叫端一律放行。
        ids = {r.get("event_id") for r in rows if r.get("event_type") != "health_alert" and self._is_uuid(r.get("event_id") or "")}
        if ids:
            try:
                owners = {e.get("id"): e.get("recipient_person_id") for e in self._select("notification_events", {
                    "id": "in.(%s)" % ",".join(sorted(ids)), "select": "id,recipient_person_id"}) or []}
            except Exception:
                owners = {}
            for row in rows:
                if owners.get(row.get("event_id")):
                    row["recipient_person_id"] = owners[row["event_id"]]
        return rows

    def complete_notification_delivery(self, delivery_id, status, apns_id=None,
                                       error_code=None, error_detail=None, retry_after_seconds=None):
        if not self.enabled() or not self._is_uuid(delivery_id or ""):
            return None
        payload = {
            "p_delivery_id": delivery_id,
            "p_status": status,
            "p_apns_id": apns_id,
            "p_error_code": error_code,
            "p_error_detail": error_detail,
            "p_retry_after_seconds": retry_after_seconds,
        }
        rows = self._request(
            "POST", "rpc/complete_notification_delivery", payload=payload,
            prefer="return=representation",
        )
        if isinstance(rows, dict):
            return rows
        return rows[0] if rows else None

    def save_family_member(self, member, family_group_id=None):
        if not self.enabled():
            return None
        member = member or {}
        family_group_id = self._resolve_family_group_id(family_group_id)
        if not self._is_uuid(family_group_id or ""):
            return None
        person_payload = self.family_member_to_person_row(member)
        member_id = member.get("id")
        existing = self._find_family_membership(member_id, family_group_id)
        person_id = (existing or {}).get("person_id")
        # 帶進來的編號要是自己帳號底下的人才認；別的帳號的人不能被改名、更不能被搬進自己的帳號。
        if not person_id and self._is_uuid(member_id or "") and self._first(
            "persons",
            {"id": f"eq.{member_id}", "account_id": f"eq.{self.account_id}", "select": "id"},
        ):
            person_id = member_id
        if person_id:
            person_rows = self._request(
                "PATCH",
                "persons",
                query={"id": f"eq.{person_id}", "account_id": f"eq.{self.account_id}", "select": "*"},
                payload=person_payload,
                prefer="return=representation",
            )
            person = person_rows[0] if person_rows else self._first("persons", {"id": f"eq.{person_id}", "select": "*"})
        else:
            person_rows = self._request(
                "POST",
                "persons",
                query={"select": "*"},
                payload=person_payload,
                prefer="return=representation",
            )
            person = person_rows[0] if person_rows else None
            person_id = (person or {}).get("id")
        if not person_id:
            return None
        payload = self.family_member_to_membership_row(member, family_group_id, person_id)
        rows = None
        if existing:
            rows = self._request(
                "PATCH",
                "family_memberships",
                query={"id": f"eq.{existing.get('id')}", "select": "*"},
                payload=payload,
                prefer="return=representation",
            )
        if not rows:
            rows = self._request(
                "POST",
                "family_memberships",
                query={"select": "*"},
                payload=payload,
                prefer="return=representation",
            )
        return self.family_membership_row_to_member(rows[0], person=person) if rows else None

    def update_family_member(self, member_id, patch, family_group_id=None):
        if not self.enabled() or not member_id:
            return None
        family_group_id = self._resolve_family_group_id(family_group_id)
        existing = self._find_family_membership(member_id, family_group_id)
        if not existing:
            return None
        person_payload, membership_payload = self.family_member_patch_to_rows(patch)
        person = None
        if person_payload:
            person_rows = self._request(
                "PATCH",
                "persons",
                # 家人圈裡別的帳號的人，名字與基本資料只有他自己能改。
                query={
                    "id": f"eq.{existing.get('person_id')}",
                    "account_id": f"eq.{self.account_id}",
                    "select": "*",
                },
                payload=person_payload,
                prefer="return=representation",
            )
            person = person_rows[0] if person_rows else None
        if membership_payload:
            merged_permissions = {**(existing.get("permissions") or {}), **(membership_payload.get("permissions") or {})}
            membership_payload = {**membership_payload, "permissions": merged_permissions}
            rows = self._request(
                "PATCH",
                "family_memberships",
                query={"id": f"eq.{existing.get('id')}", "select": "*"},
                payload=membership_payload,
                prefer="return=representation",
            )
            existing = rows[0] if rows else existing
        return self.family_membership_row_to_member(existing, person=person)

    def remove_family_member(self, member_id, family_group_id=None):
        if not self.enabled() or not member_id:
            return None
        family_group_id = self._resolve_family_group_id(family_group_id)
        existing = self._find_family_membership(member_id, family_group_id)
        if not existing:
            return None
        person = self._first("persons", {"id": f"eq.{existing.get('person_id')}", "select": "*"})
        rows = self._request(
            "DELETE",
            "family_memberships",
            query={"id": f"eq.{existing.get('id')}", "select": "*"},
            prefer="return=representation",
        )
        return self.family_membership_row_to_member((rows or [existing])[0], person=person)

    def _resolve_family_group_id(self, family_group_id=None):
        if self._is_uuid(family_group_id or ""):
            return family_group_id
        if self._is_uuid(self.family_group_id or ""):
            return self.family_group_id
        family_group = self._load_family_group()
        return (family_group or {}).get("id")

    def _find_family_membership(self, member_id, family_group_id):
        if not self._is_uuid(family_group_id or "") or not member_id:
            return None
        query = {
            "account_id": f"eq.{self.account_id}",
            "family_group_id": f"eq.{family_group_id}",
            "select": "*",
            "limit": "1",
        }
        if self._is_uuid(member_id or ""):
            query["person_id"] = f"eq.{member_id}"
        else:
            query["permissions->>originalMemberId"] = f"eq.{member_id}"
        return self._first("family_memberships", query)

    def _load_family_group(self):
        if self._is_uuid(self.family_group_id):
            return self._first("family_groups", {"id": f"eq.{self.family_group_id}", "select": "*"})
        return self._first("family_groups", {"account_id": f"eq.{self.account_id}", "select": "*", "limit": "1"})

    def _load_family_members(self, family_group_id):
        if not self._is_uuid(family_group_id):
            person = self._first("persons", {"id": f"eq.{self.person_id}", "select": "*"})
            return [self.person_row_to_member(person, role="primary_user")]
        memberships = self._select(
            "family_memberships",
            {"family_group_id": f"eq.{family_group_id}", "select": "*"},
        )
        members = []
        for membership in memberships:
            person = self._first("persons", {"id": f"eq.{membership.get('person_id')}", "select": "*"})
            members.append(self.family_membership_row_to_member(membership, person=person))
        return members

    def profile_to_companion_row(self, profile):
        profile = profile or {}
        return {
            "account_id": self.account_id,
            "person_id": self.person_id,
            "template_id": profile.get("templateId") or profile.get("template_id") or "nening-real-female",
            "display_name": profile.get("displayName") or profile.get("display_name") or "Nening",
            "name_touched": bool(profile.get("nameTouched") or profile.get("name_touched")),
        }

    @staticmethod
    def companion_row_to_profile(row):
        row = row or {}
        return {
            "templateId": row.get("template_id") or "nening-real-female",
            "displayName": row.get("display_name") or "Nening",
            "nameTouched": bool(row.get("name_touched")),
            "updatedAt": row.get("updated_at") or row.get("created_at"),
        }

    def admin_account_rows_to_summary(self, account=None, family_group=None, primary_person=None, memberships=None, companion=None):
        account = account or {}
        family_group = family_group or {}
        primary_person = primary_person or {}
        memberships = memberships or []
        companion = companion or {}
        roles = {}
        for membership in memberships:
            role = membership.get("role") or "unknown"
            roles[role] = roles.get(role, 0) + 1
        locale_context = localization.locale_context_from_account(account, primary_person)
        return {
            "accountId": account.get("id") or "",
            "accountName": account.get("name") or "",
            "locale": locale_context["uiLocale"],
            "preferredLanguages": locale_context["preferredLanguages"],
            "localeContext": locale_context,
            "createdAt": account.get("created_at"),
            "updatedAt": account.get("updated_at"),
            # 閒置清理看的是 last_seen_at（App 開機蓋的上線章），跟 usage.lastActiveAt
            # （由使用事件推算）不是同一個東西——60 天自動刪除那條規則認的是這一個。
            "lastSeenAt": account.get("last_seen_at"),
            "retentionWarnedAt": account.get("retention_warned_at"),
            "familyGroup": {
                "id": family_group.get("id") or "",
                "name": family_group.get("name") or "Munea Care Circle",
            },
            "primaryPerson": {
                "id": primary_person.get("id") or "",
                # ⚠ displayName 這一欄存的是「AI 陪伴角色的名字」，不是使用者本人的名字
                # （見 person_row_to_profile 註解）。後台名冊要顯示「這一戶是誰」時要用
                # profileName／nickname——2026-07-29 之前名冊拿 displayName 當人名顯示，
                # 結果十戶用戶會看到十個「寧寧」，分不出誰是誰。
                "displayName": primary_person.get("display_name") or "",
                "profileName": primary_person.get("profile_name") or "",
                "nickname": primary_person.get("nickname") or "",
                "relationship": primary_person.get("relationship") or "self",
                "locale": locale_context["conversationLocale"],
                "timezone": locale_context["timeZone"],
                "regionCode": locale_context["countryCode"],
            },
            "companion": {
                "templateId": companion.get("template_id") or "nening-real-female",
                "displayName": companion.get("display_name") or "Munea",
                "nameTouched": bool(companion.get("name_touched")),
            },
            "familyMembers": {
                "count": len(memberships),
                "byRole": dict(sorted(roles.items())),
            },
        }

    def person_row_to_member(self, row, role=None):
        row = row or {}
        person_id = row.get("id") or self.person_id
        return {
            "id": person_id,
            "role": role or ("primary_user" if person_id == self.person_id else "family_contact"),
            "displayName": row.get("display_name") or "Primary user",
            "relationship": row.get("relationship") or "self",
        }

    @staticmethod
    def _normalize_family_member_role(role):
        allowed = {"primary_user", "family_contact", "caregiver", "viewer"}
        return role if role in allowed else "family_contact"

    def family_member_to_person_row(self, member):
        member = member or {}
        return {
            "account_id": self.payload_account_id(member.get("accountId") or member.get("account_id")),
            "display_name": (member.get("displayName") or member.get("display_name") or "Family member")[:80],
            "relationship": member.get("relationship") or "family",
            "locale": member.get("locale") or "zh-TW",
            "timezone": member.get("timezone") or "Asia/Taipei",
            "is_primary_care_recipient": bool(member.get("isPrimaryCareRecipient") or member.get("is_primary_care_recipient") or False),
        }

    def family_member_to_membership_row(self, member, family_group_id, person_id):
        member = member or {}
        permissions = dict(member.get("permissions") or {})
        member_id = member.get("id")
        if member_id and not self._is_uuid(member_id):
            permissions.setdefault("originalMemberId", member_id)
        return {
            "account_id": self.payload_account_id(member.get("accountId") or member.get("account_id")),
            "family_group_id": family_group_id,
            "person_id": person_id,
            "role": self._normalize_family_member_role(member.get("role")),
            "permissions": permissions,
        }

    def family_member_patch_to_rows(self, patch):
        patch = patch or {}
        person_payload = {}
        membership_payload = {}
        if any(key in patch for key in ("displayName", "display_name")):
            person_payload["display_name"] = (patch.get("displayName") or patch.get("display_name") or "Family member")[:80]
        if "relationship" in patch:
            person_payload["relationship"] = str(patch.get("relationship") or "family").strip()[:40] or "family"
        if "role" in patch:
            membership_payload["role"] = self._normalize_family_member_role(patch.get("role"))
        if "permissions" in patch:
            membership_payload["permissions"] = patch.get("permissions") or {}
        return person_payload, membership_payload

    def family_membership_row_to_member(self, row, person=None):
        row = row or {}
        person = person or self._first("persons", {"id": f"eq.{row.get('person_id')}", "select": "*"}) or {}
        permissions = row.get("permissions") or {}
        return {
            "id": permissions.get("originalMemberId") or row.get("person_id") or person.get("id") or "",
            "personId": row.get("person_id") or person.get("id") or "",
            "role": row.get("role") or "family_contact",
            # display_name 在本人的帳號裡存的是陪伴角色名（開戶時帶的），兩個人都叫寧寧就分不出誰；
            # 名單要顯示本人自己填的名字，沒填才退回去（跟家人傳話同一套順序）。
            "displayName": (person.get("profile_name") or person.get("nickname")
                            or person.get("display_name") or "Family member"),
            "relationship": person.get("relationship") or "family",
            "permissions": permissions,
            "createdAt": row.get("created_at"),
            "updatedAt": row.get("updated_at"),
        }

    def family_relay_to_row(self, relay):
        relay = relay or {}
        return {
            "account_id": relay.get("accountId") or relay.get("account_id"),
            "family_group_id": relay.get("familyGroupId") or relay.get("family_group_id"),
            "sender_person_id": relay.get("senderPersonId") or relay.get("sender_person_id"),
            "recipient_person_id": relay.get("recipientPersonId") or relay.get("recipient_person_id"),
            "sender_label": str(relay.get("senderLabel") or relay.get("sender_label") or "家人")[:40],
            "recipient_label": str(relay.get("recipientLabel") or relay.get("recipient_label") or "家人")[:40],
            "content": str(relay.get("content") or "").strip()[:240],
            "status": relay.get("status") or "pending",
            "source": str(relay.get("source") or "voice-ai")[:40],
            "metadata": relay.get("metadata") if isinstance(relay.get("metadata"), dict) else {},
        }

    @staticmethod
    def family_relay_row_to_relay(row):
        row = row or {}
        return {
            "id": row.get("id"),
            "accountId": row.get("account_id"),
            "familyGroupId": row.get("family_group_id"),
            "senderPersonId": row.get("sender_person_id"),
            "recipientPersonId": row.get("recipient_person_id"),
            "senderLabel": row.get("sender_label") or "家人",
            "recipientLabel": row.get("recipient_label") or "家人",
            "content": row.get("content") or "",
            "status": row.get("status") or "pending",
            "source": row.get("source") or "voice-ai",
            "claimToken": row.get("claim_token"),
            "claimedAt": row.get("claimed_at"),
            "deliveredAt": row.get("delivered_at"),
            "expiresAt": row.get("expires_at"),
            "metadata": row.get("metadata") or {},
            "createdAt": row.get("created_at"),
            "updatedAt": row.get("updated_at"),
        }

    def push_device_to_row(self, device):
        device = device or {}
        token = str(device.get("token") or "").strip().replace(" ", "").replace("<", "").replace(">", "")
        token_hash = str(device.get("tokenHash") or device.get("token_hash") or "").strip()
        if token and not token_hash:
            token_hash = hashlib.sha256(token.encode("utf-8")).hexdigest()
        permission = device.get("permissionStatus") or device.get("permission_status") or "not_determined"
        environment = device.get("environment") if device.get("environment") in ("sandbox", "production") else "production"
        enabled = device.get("notificationsEnabled")
        if enabled is None:
            enabled = device.get("notifications_enabled", permission in ("authorized", "provisional"))
        return {
            "account_id": self.account_id,
            "person_id": self.person_id,
            "auth_user_id": self.auth_user_id,
            "platform": "android" if device.get("platform") == "android" else "ios",
            "environment": environment,
            "bundle_id": str(device.get("bundleId") or device.get("bundle_id") or "net.munea.app")[:160],
            "token": token,
            "token_hash": token_hash,
            "app_version": str(device.get("appVersion") or device.get("app_version") or "")[:40] or None,
            "locale": str(device.get("locale") or "zh-TW")[:40],
            "timezone": str(device.get("timezone") or "Asia/Taipei")[:80],
            "permission_status": permission,
            "notifications_enabled": bool(enabled),
            "show_sensitive_content": bool(device.get("showSensitiveContent") or device.get("show_sensitive_content")),
            "last_seen_at": device.get("lastSeenAt") or device.get("last_seen_at") or time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime()),
            "metadata": device.get("metadata") if isinstance(device.get("metadata"), dict) else {},
        }

    @staticmethod
    def push_device_row_to_device(row):
        row = row or {}
        return {
            "id": row.get("id"),
            "accountId": row.get("account_id"),
            "personId": row.get("person_id"),
            "authUserId": row.get("auth_user_id"),
            "platform": row.get("platform") or "ios",
            "environment": row.get("environment") or "production",
            "bundleId": row.get("bundle_id"),
            "token": row.get("token"),
            "tokenHash": row.get("token_hash"),
            "appVersion": row.get("app_version"),
            "locale": row.get("locale") or "zh-TW",
            "timezone": row.get("timezone") or "Asia/Taipei",
            "permissionStatus": row.get("permission_status") or "not_determined",
            "notificationsEnabled": bool(row.get("notifications_enabled")),
            "showSensitiveContent": bool(row.get("show_sensitive_content")),
            "lastSeenAt": row.get("last_seen_at"),
            "invalidatedAt": row.get("invalidated_at"),
            "metadata": row.get("metadata") or {},
            "createdAt": row.get("created_at"),
            "updatedAt": row.get("updated_at"),
        }

    @staticmethod
    def notification_event_to_rpc(event):
        event = event or {}
        metadata = event.get("metadata") if isinstance(event.get("metadata"), dict) else {}
        copy = notification_service.generic_copy(metadata.get("locale"))
        return {
            "p_recipient_person_id": event.get("recipientPersonId") or event.get("recipient_person_id"),
            "p_event_type": event.get("eventType") or event.get("event_type"),
            "p_title": event.get("title"),
            "p_body": event.get("body"),
            "p_public_title": event.get("publicTitle") or event.get("public_title") or copy["title"],
            "p_public_body": event.get("publicBody") or event.get("public_body") or copy["body"],
            "p_sensitivity": event.get("sensitivity") or "private",
            "p_deep_link": event.get("deepLink") or event.get("deep_link") or "munea://notifications",
            "p_actor_person_id": event.get("actorPersonId") or event.get("actor_person_id"),
            "p_family_group_id": event.get("familyGroupId") or event.get("family_group_id"),
            "p_resource_type": event.get("resourceType") or event.get("resource_type"),
            "p_resource_id": event.get("resourceId") or event.get("resource_id"),
            "p_dedupe_key": event.get("dedupeKey") or event.get("dedupe_key") or None,
            "p_metadata": metadata,
            "p_expires_at": event.get("expiresAt") or event.get("expires_at"),
        }

    @staticmethod
    def notification_event_row_to_event(row):
        row = row or {}
        metadata = row.get("metadata") or {}
        copy = notification_service.generic_copy(metadata.get("locale"))
        return {
            "id": row.get("id"),
            "accountId": row.get("account_id"),
            "recipientPersonId": row.get("recipient_person_id"),
            "actorPersonId": row.get("actor_person_id"),
            "familyGroupId": row.get("family_group_id"),
            "eventType": row.get("event_type"),
            "resourceType": row.get("resource_type"),
            "resourceId": row.get("resource_id"),
            "title": row.get("title") or copy["title"],
            "body": row.get("body") or "",
            "publicTitle": row.get("public_title") or copy["title"],
            "publicBody": row.get("public_body") or copy["body"],
            "sensitivity": row.get("sensitivity") or "private",
            "deepLink": row.get("deep_link") or "munea://notifications",
            "dedupeKey": row.get("dedupe_key"),
            "metadata": metadata,
            "expiresAt": row.get("expires_at"),
            "readAt": row.get("read_at"),
            "archivedAt": row.get("archived_at"),
            "actedAt": row.get("acted_at"),
            "createdAt": row.get("created_at"),
            "updatedAt": row.get("updated_at"),
        }

    def billing_store_to_subscription_row(self, store):
        store = store or {}
        subscription = store.get("subscription") or {}
        return {
            "account_id": self.account_id,
            "platform": store.get("platform") or "ios",
            "provider": store.get("provider") or "storekit2-or-revenuecat",
            "product_id": subscription.get("productId") or subscription.get("product_id"),
            "original_transaction_id": subscription.get("originalTransactionId") or subscription.get("original_transaction_id"),
            "status": subscription.get("status") or "inactive",
            "active_plan": store.get("activePlan") or store.get("active_plan") or "free",
            "entitlements": store.get("entitlements") or {},
            "verified_at": subscription.get("lastVerifiedAt") or subscription.get("last_verified_at"),
            "expires_at": subscription.get("expiresAt") or subscription.get("expires_at"),
            "will_renew": bool(subscription.get("willRenew") or subscription.get("will_renew")),
            "raw_event_ref": store.get("rawEventRef") or store.get("raw_event_ref"),
        }

    # 訂閱還算不算生效的狀態。跟 engine/enterprise_seats.py 的 INDIVIDUAL_ACTIVE_STATUSES 同一組，
    # 兩邊要一起改——一邊認生效、另一邊不認，就會出現「後台說過期、App 還在用付費功能」。
    ACTIVE_SUBSCRIPTION_STATUSES = ("active", "trial", "grace_period")

    def billing_rows_to_store(self, subscription_row=None, usage_rows=None, period=None):
        row = subscription_row or {}
        usage = self.usage_rows_to_usage_ledger(usage_rows or [], period=period)
        # 方案要跟著狀態走。舊版直接讀 active_plan、不管狀態——正式庫現在就有 21 筆
        # 「狀態已失效、方案欄還掛著付費」的紀錄，那種紀錄如果剛好是有效的方案名稱，
        # App 會一直把人當付費會員（企業席次到期收回時第一個會踩到，2026-07-30 補）。
        status = str(row.get("status") or "inactive").strip().lower()
        active_plan = row.get("active_plan") or "free"
        if status not in self.ACTIVE_SUBSCRIPTION_STATUSES:
            active_plan = "free"
        return {
            "schemaVersion": 1,
            "accountId": self.account_id,
            "platform": row.get("platform") or "ios",
            "provider": row.get("provider") or "storekit2-or-revenuecat",
            "activePlan": active_plan,
            "subscription": {
                "status": row.get("status") or "inactive",
                "productId": row.get("product_id"),
                "originalTransactionId": row.get("original_transaction_id"),
                "expiresAt": row.get("expires_at"),
                "willRenew": bool(row.get("will_renew")),
                "lastVerifiedAt": row.get("verified_at"),
            },
            "entitlements": row.get("entitlements") or {},
            "usageLedger": usage,
            "serverVerificationRequired": not bool(row.get("verified_at")),
            "updatedAt": row.get("updated_at") or row.get("created_at"),
        }

    @staticmethod
    def usage_rows_to_usage_ledger(rows, period=None):
        usage = {
            "period": period or time.strftime("%Y-%m"),
            "voiceMinutesUsed": 0,
            "avatarMinutesUsed": 0,
        }
        for row in rows:
            metric = row.get("metric")
            used = float(row.get("used") or 0)
            granted = float(row.get("granted") or 0)
            if metric == "voice_minutes":
                usage["voiceMinutesUsed"] = used
                usage["voiceMinutesGranted"] = granted
            elif metric == "avatar_minutes":
                usage["avatarMinutesUsed"] = used
                usage["avatarMinutesGranted"] = granted
            elif metric == "family_members":
                usage["familyMembersUsed"] = used
                usage["familyMembersGranted"] = granted
        return usage

    def credit_wallet_to_row(self, wallet):
        wallet = wallet or {}
        wallet_type = wallet.get("type") or wallet.get("walletType") or wallet.get("wallet_type") or "purchased"
        # free_allowance＝免費額度錢包（034）。不認得就降成 purchased 的話，存檔時會在 purchased
        # 底下多建一個同餘額的錢包（等於憑空多送點數），所以這裡一定要認得它。
        if wallet_type not in {"included_monthly", "purchased", "free_allowance"}:
            wallet_type = "purchased"
        return {
            "account_id": self.account_id,
            "person_id": wallet.get("personId") or wallet.get("person_id") or (self.person_id if wallet_type == "included_monthly" else None),
            "wallet_type": wallet_type,
            "period": wallet.get("period"),
            "balance": wallet.get("balance") or 0,
            "currency_code": wallet.get("currencyCode") or wallet.get("currency_code") or "MUNEA_CREDIT",
            "status": wallet.get("status") or "active",
            "expires_at": wallet.get("expiresAt") or wallet.get("expires_at"),
            "metadata": wallet.get("metadata") or {},
        }

    # 資料庫 006 的白名單。寫名單外的值整筆會被退回，防重複的編號就留不下來，所以換成最接近的、原名另存。
    CREDIT_TYPES = ("grant", "consume", "expire", "refund", "reversal", "adjustment")
    CREDIT_TYPE_ALIASES = {"refund_reversal": "reversal"}
    CREDIT_SOURCES = ("included_monthly", "apple_iap", "revenuecat", "promo", "admin_adjustment",
                      "refund_reversal", "b2b_contract", "system")
    CREDIT_SOURCE_ALIASES = {"admin_manual": "admin_adjustment", "apple_storekit2": "apple_iap"}

    def credit_transaction_to_row(self, tx):
        tx = tx or {}
        type_label = tx.get("type") or tx.get("transactionType") or tx.get("transaction_type") or "adjustment"
        tx_type = type_label if type_label in self.CREDIT_TYPES else self.CREDIT_TYPE_ALIASES.get(type_label, "adjustment")
        source_label = tx.get("source") or "system"
        source = source_label if source_label in self.CREDIT_SOURCES else self.CREDIT_SOURCE_ALIASES.get(source_label, "system")
        return {
            "account_id": self.payload_account_id(tx.get("accountId") or tx.get("account_id")),
            "person_id": tx.get("personId") or tx.get("person_id") or self.person_id,
            "wallet_id": tx.get("walletUuid") or tx.get("wallet_uuid"),
            "transaction_type": tx_type,
            "source": source,
            "amount": tx.get("amount") or 0,
            "balance_after": tx.get("balanceAfter") or tx.get("balance_after"),
            "provider": tx.get("provider"),
            "provider_transaction_id": tx.get("providerTransactionId") or tx.get("provider_transaction_id"),
            "idempotency_key": tx.get("idempotencyKey") or tx.get("idempotency_key") or tx.get("id") or f"local-{int(time.time() * 1000)}",
            "reason": tx.get("reason") or tx_type,
            "metadata": {
                "localWalletId": tx.get("walletId"),
                "walletType": tx.get("walletType"),
                "feature": tx.get("feature"),
                # 商店收據上的商品／時間／金額（購買紀錄頁用）；沒有就不寫這格
                **({"purchase": tx.get("purchase")} if isinstance(tx.get("purchase"), dict) else {}),
                **({"revocation": tx.get("revocation")} if isinstance(tx.get("revocation"), dict) else {}),
                **({"typeLabel": type_label} if type_label != tx_type else {}),
                **({"sourceLabel": source_label} if source_label != source else {}),
            },
        }

    def credit_ledger_to_row(self, event):
        event = event or {}
        event_type = event.get("eventType") or event.get("event_type") or "admin_adjusted"
        if event_type == "credits_grant":
            event_type = "included_allowance_granted"
        elif event_type == "credits_consume":
            event_type = "credits_consumed"
        elif event_type == "credits_expire":
            event_type = "credits_expired"
        elif event_type == "credits_refund":
            event_type = "credits_refunded"
        elif event_type in ("credits_refund_reversal", "credits_reversal"):
            event_type = "credits_reversed"
        elif event_type == "credits_adjustment":
            event_type = "admin_adjusted"
        return {
            "account_id": self.payload_account_id(event.get("accountId") or event.get("account_id")),
            "person_id": event.get("personId") or event.get("person_id") or self.person_id,
            "wallet_id": event.get("walletUuid") or event.get("wallet_uuid"),
            "credit_transaction_id": event.get("creditTransactionUuid") or event.get("credit_transaction_uuid"),
            "event_type": event_type,
            "amount": event.get("amount") or 0,
            "balance_after": event.get("balanceAfter") or event.get("balance_after"),
            "feature": event.get("feature"),
            "source_ref": event.get("sourceRef") or event.get("source_ref") or event.get("id"),
            "metadata": {"localWalletId": event.get("walletId")},
        }

    def credits_rows_to_store(self, wallet_rows=None, transaction_rows=None, ledger_rows=None):
        return {
            "schemaVersion": 1,
            "accountId": self.account_id,
            "personId": self.person_id,
            "currencyCode": "MUNEA_CREDIT",
            "wallets": [self.credit_wallet_row_to_wallet(row) for row in wallet_rows or []],
            "transactions": [self.credit_transaction_row_to_transaction(row) for row in transaction_rows or []],
            "ledger": [self.credit_ledger_row_to_event(row) for row in ledger_rows or []],
            "updatedAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        }

    @staticmethod
    def credit_wallet_row_to_wallet(row):
        row = row or {}
        return {
            "id": row.get("id") or "",
            "type": row.get("wallet_type") or "purchased",
            "period": row.get("period"),
            "balance": float(row.get("balance") or 0),
            "currencyCode": row.get("currency_code") or "MUNEA_CREDIT",
            "expiresAt": row.get("expires_at"),
            "status": row.get("status") or "active",
            # postedKeys 是入帳防重複用的內部記號，不往外帶
            "metadata": {key: value for key, value in (row.get("metadata") or {}).items() if key != "postedKeys"},
        }

    @staticmethod
    def credit_transaction_row_to_transaction(row):
        row = row or {}
        metadata = row.get("metadata") or {}
        return {
            "id": row.get("id") or "",
            "type": metadata.get("typeLabel") or row.get("transaction_type") or "adjustment",
            "walletId": metadata.get("localWalletId") or row.get("wallet_id"),
            "walletType": metadata.get("walletType"),
            "amount": float(row.get("amount") or 0),
            "balanceAfter": float(row.get("balance_after") or 0),
            "source": metadata.get("sourceLabel") or row.get("source") or "system",
            "reason": row.get("reason") or "",
            "feature": metadata.get("feature"),
            "provider": row.get("provider"),
            "providerTransactionId": row.get("provider_transaction_id"),
            "idempotencyKey": row.get("idempotency_key"),
            "createdAt": row.get("created_at"),
            **({"purchase": metadata.get("purchase")} if isinstance(metadata.get("purchase"), dict) else {}),
            **({"revocation": metadata.get("revocation")} if isinstance(metadata.get("revocation"), dict) else {}),
        }

    @staticmethod
    def credit_ledger_row_to_event(row):
        row = row or {}
        metadata = row.get("metadata") or {}
        return {
            "id": row.get("id") or "",
            "eventType": row.get("event_type") or "admin_adjusted",
            "walletId": metadata.get("localWalletId") or row.get("wallet_id"),
            "amount": float(row.get("amount") or 0),
            "balanceAfter": float(row.get("balance_after") or 0),
            "feature": row.get("feature"),
            "sourceRef": row.get("source_ref"),
            "createdAt": row.get("created_at"),
        }

    @staticmethod
    def privacy_row_to_request(row):
        row = row or {}
        return {
            "id": row.get("id") or "",
            "type": row.get("request_type") or "export",
            "status": row.get("status") or "requested",
            "accountId": row.get("account_id") or "",
            "requestedAt": row.get("requested_at"),
            "completedAt": row.get("completed_at"),
            "reason": row.get("reason") or "",
            "requiresReauth": bool(row.get("requires_reauth", True)),
            "subscriptionNoticeRequired": bool(row.get("subscription_notice_required")),
        }

    def product_event_to_row(self, event):
        event = event or {}
        return {
            "account_id": self.account_id,
            "person_id": event.get("personId") or event.get("person_id") or self.person_id,
            "family_group_id": event.get("familyGroupId") or event.get("family_group_id") or self.family_group_id or None,
            "event_name": event.get("eventName") or event.get("event_name") or "unknown_event",
            "event_time": event.get("eventTime") or event.get("event_time") or time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
            "source": event.get("source") or "munea-api",
            "session_id": event.get("sessionId") or event.get("session_id"),
            "properties": event.get("properties") or {},
        }

    def audit_event_to_row(self, event):
        event = event or {}
        target_id = event.get("targetId") or event.get("target_id")
        if not self._is_uuid(target_id):
            target_id = None
        actor_user_id = event.get("actorUserId") or event.get("actor_user_id")
        if not self._is_uuid(actor_user_id):
            actor_user_id = None
        # 2026-11-21：沒有帳號的系統事件（蘋果伺服器通知被拒、後台補點數…）在 server.normalize_audit_event
        # 會被填成 "local-demo-account"，資料庫的帳號欄只收 uuid → 400 22P02、整筆退本機暫存檔、雲端沒存到。
        # 不是 uuid 的帳號值一律當「沒給」：走原本的預設（請求身分的帳號／服務帳號）；連預設都不是 uuid 才寫空值。
        account_id = event.get("accountId") or event.get("account_id")
        account_id = self.payload_account_id(account_id if self._is_uuid(account_id) else None)
        if not self._is_uuid(account_id):
            account_id = None
        return {
            "account_id": account_id,
            "actor_user_id": actor_user_id,
            "event_type": event.get("eventType") or event.get("event_type") or "unknown_event",
            "target_table": event.get("targetTable") or event.get("target_table"),
            "target_id": target_id,
            "details": event.get("details") or {},
        }

    @staticmethod
    def audit_row_to_event(row):
        row = row or {}
        return {
            "id": row.get("id") or "",
            "accountId": row.get("account_id") or "",
            "actorUserId": row.get("actor_user_id"),
            "eventType": row.get("event_type") or "unknown_event",
            "targetTable": row.get("target_table"),
            "targetId": row.get("target_id"),
            "details": row.get("details") or {},
            "createdAt": row.get("created_at"),
        }

    @staticmethod
    def product_event_row_to_event(row):
        row = row or {}
        return {
            "id": row.get("id") or "",
            "accountId": row.get("account_id") or "",
            "personId": row.get("person_id"),
            "familyGroupId": row.get("family_group_id"),
            "eventName": row.get("event_name") or "unknown_event",
            "eventTime": row.get("event_time") or row.get("created_at"),
            "source": row.get("source") or "munea-api",
            "sessionId": row.get("session_id"),
            "properties": row.get("properties") or {},
            "createdAt": row.get("created_at"),
        }

    def memory_item_to_row(self, item):
        item = item or {}
        memory_type = item.get("type") or item.get("memoryType") or item.get("memory_type") or "temporary_event"
        return {
            "account_id": self.payload_account_id(item.get("accountId") or item.get("account_id")),
            "person_id": item.get("personId") or item.get("person_id") or self.person_id,
            "source_conversation_summary_id": item.get("sourceConversationSummaryId") or item.get("source_conversation_summary_id"),
            "memory_type": memory_type,
            "content": item.get("content") or "",
            "source": item.get("source") or "conversation",
            "confidence": item.get("confidence", 0.5),
            "importance": item.get("importance", 0.5),
            "sensitivity": item.get("sensitivity") or "normal",
            "consent_scope": item.get("consentScope") or item.get("consent_scope") or "user",
            "valid_from": item.get("validFrom") or item.get("valid_from") or item.get("createdAt") or item.get("created_at"),
            "valid_until": item.get("validUntil") or item.get("valid_until"),
            "last_confirmed_at": item.get("lastConfirmedAt") or item.get("last_confirmed_at"),
            "supersedes_memory_id": item.get("supersedesMemoryId") or item.get("supersedes_memory_id"),
            "metadata": item.get("metadata") or {},
        }

    @staticmethod
    def memory_row_to_item(row):
        row = row or {}
        return {
            "id": row.get("id") or "",
            "accountId": row.get("account_id") or "",
            "personId": row.get("person_id") or "",
            "type": row.get("memory_type") or "temporary_event",
            "content": row.get("content") or "",
            "source": row.get("source") or "conversation",
            "confidence": float(row.get("confidence") or 0),
            "importance": float(row.get("importance") or 0),
            "sensitivity": row.get("sensitivity") or "normal",
            "consentScope": row.get("consent_scope") or "user",
            "validFrom": row.get("valid_from"),
            "validUntil": row.get("valid_until"),
            "lastConfirmedAt": row.get("last_confirmed_at"),
            "supersedesMemoryId": row.get("supersedes_memory_id"),
            "metadata": row.get("metadata") or {},
            "createdAt": row.get("created_at"),
            "updatedAt": row.get("updated_at"),
        }

    def conversation_summary_to_row(self, item):
        item = item or {}
        person_id = item.get("personId") or item.get("person_id") or self.person_id
        if person_id and not self._is_uuid(person_id):
            person_id = self.person_id
        voice_session_id = item.get("voiceSessionId") or item.get("voice_session_id")
        if voice_session_id and not self._is_uuid(voice_session_id):
            voice_session_id = None
        return {
            "account_id": self.payload_account_id(item.get("accountId") or item.get("account_id")),
            "person_id": person_id or None,
            "voice_session_id": voice_session_id,
            "summary": item.get("summary") or "",
            "memory_tags": item.get("memoryTags") or item.get("memory_tags") or item.get("tags") or [],
            "safety_relevant": bool(item.get("safetyRelevant") or item.get("safety_relevant")),
        }

    @staticmethod
    def conversation_summary_row_to_item(row):
        row = row or {}
        return {
            "id": row.get("id") or "",
            "accountId": row.get("account_id") or "",
            "personId": row.get("person_id"),
            "voiceSessionId": row.get("voice_session_id"),
            "summary": row.get("summary") or "",
            "memoryTags": row.get("memory_tags") or [],
            "safetyRelevant": bool(row.get("safety_relevant")),
            "createdAt": row.get("created_at"),
            "deletedAt": row.get("deleted_at"),
            "privacy": {
                "storesRawTranscriptByDefault": False,
                "retainedRecord": "summary_only",
            },
        }

    def perception_snapshot_to_row(self, snapshot):
        snapshot = snapshot or {}
        return {
            "account_id": self.payload_account_id(snapshot.get("accountId") or snapshot.get("account_id")),
            "person_id": snapshot.get("personId") or snapshot.get("person_id") or self.person_id,
            "snapshot_type": snapshot.get("snapshotType") or snapshot.get("snapshot_type") or snapshot.get("type") or "current_topic",
            "observed_at": snapshot.get("observedAt") or snapshot.get("observed_at"),
            "expires_at": snapshot.get("expiresAt") or snapshot.get("expires_at"),
            "facts": snapshot.get("facts") or {},
            "source": snapshot.get("source") or "munea",
        }

    @staticmethod
    def perception_row_to_snapshot(row):
        row = row or {}
        return {
            "id": row.get("id") or "",
            "accountId": row.get("account_id") or "",
            "personId": row.get("person_id"),
            "snapshotType": row.get("snapshot_type") or "current_topic",
            "observedAt": row.get("observed_at"),
            "expiresAt": row.get("expires_at"),
            "facts": row.get("facts") or {},
            "source": row.get("source") or "munea",
            "createdAt": row.get("created_at"),
        }

    def relationship_state_to_row(self, state):
        state = state or {}
        return {
            "account_id": self.payload_account_id(state.get("accountId") or state.get("account_id")),
            "person_id": state.get("personId") or state.get("person_id") or self.person_id,
            "companion_profile_id": state.get("companionProfileId") or state.get("companion_profile_id"),
            "persona_template_id": state.get("personaTemplateId") or state.get("persona_template_id") or state.get("templateId") or "nening-real-female",
            "rapport_level": state.get("rapportLevel") or state.get("rapport_level") or "new",
            "preferred_address": state.get("preferredAddress") or state.get("preferred_address"),
            "tone_overrides": state.get("toneOverrides") or state.get("tone_overrides") or {},
            "user_boundaries": state.get("userBoundaries") or state.get("user_boundaries") or {},
            "relationship_memory": state.get("relationshipMemory") or state.get("relationship_memory") or {},
            "updated_by_brain_run_id": state.get("updatedByBrainRunId") or state.get("updated_by_brain_run_id"),
        }

    @staticmethod
    def relationship_row_to_state(row):
        row = row or {}
        return {
            "id": row.get("id") or "",
            "accountId": row.get("account_id") or "",
            "personId": row.get("person_id") or "",
            "companionProfileId": row.get("companion_profile_id"),
            "personaTemplateId": row.get("persona_template_id") or "nening-real-female",
            "rapportLevel": row.get("rapport_level") or "new",
            "preferredAddress": row.get("preferred_address"),
            "toneOverrides": row.get("tone_overrides") or {},
            "userBoundaries": row.get("user_boundaries") or {},
            "relationshipMemory": row.get("relationship_memory") or {},
            "updatedByBrainRunId": row.get("updated_by_brain_run_id"),
            "createdAt": row.get("created_at"),
            "updatedAt": row.get("updated_at"),
            "deletedAt": row.get("deleted_at"),
        }

    @staticmethod
    def family_state_row_to_entry(row):
        row = row or {}
        return {
            "key": row.get("state_key") or "",
            "value": row.get("value"),
            "updatedAt": row.get("updated_at") or row.get("created_at"),
            "updatedByPersonId": row.get("updated_by_person_id"),
            "familyGroupId": row.get("family_group_id"),
        }

    def family_state_rows_to_store(self, rows):
        store = {}
        for row in rows or []:
            entry = self.family_state_row_to_entry(row)
            key = entry.get("key")
            if key:
                store[key] = {
                    "value": entry.get("value"),
                    "updatedAt": entry.get("updatedAt"),
                    "updatedByPersonId": entry.get("updatedByPersonId"),
                    "familyGroupId": entry.get("familyGroupId"),
                }
        return store

    @staticmethod
    def _normalize_family_invitation_status(status):
        allowed = {"pending", "applied", "accepted", "rejected", "revoked", "expired"}
        return status if status in allowed else "pending"

    @staticmethod
    def _hash_invitation_token(token):
        token = token or ("munea_" + uuid.uuid4().hex)
        return hashlib.sha256(token.encode("utf-8")).hexdigest()

    def family_invitation_to_row(self, invitation):
        invitation = invitation or {}
        metadata = dict(invitation.get("metadata") or {})
        family_group_id = invitation.get("familyGroupId") or invitation.get("family_group_id") or self.family_group_id
        inviter_person_id = invitation.get("inviterPersonId") or invitation.get("inviter_person_id") or self.person_id
        invitee_person_id = invitation.get("inviteePersonId") or invitation.get("invitee_person_id")
        if family_group_id and not self._is_uuid(family_group_id):
            metadata.setdefault("originalFamilyGroupId", family_group_id)
            family_group_id = self.family_group_id
        if inviter_person_id and not self._is_uuid(inviter_person_id):
            metadata.setdefault("originalInviterPersonId", inviter_person_id)
            inviter_person_id = self.person_id
        if invitee_person_id and not self._is_uuid(invitee_person_id):
            metadata.setdefault("originalInviteePersonId", invitee_person_id)
            invitee_person_id = None
        short_code = str(invitation.get("shortCode") or invitation.get("short_code") or "").strip()
        if not (len(short_code) == 6 and short_code.isdigit()):
            short_code = str(uuid.uuid4().int % 1_000_000).zfill(6)
        token_hash = invitation.get("tokenHash") or invitation.get("token_hash")
        if not token_hash:
            token_hash = self._hash_invitation_token(
                invitation.get("shareToken") or invitation.get("share_token") or invitation.get("token")
            )
        return {
            "account_id": self.payload_account_id(invitation.get("accountId") or invitation.get("account_id")),
            "family_group_id": family_group_id,
            "inviter_person_id": inviter_person_id or None,
            "invitee_person_id": invitee_person_id or None,
            "token_hash": token_hash,
            "short_code": short_code,
            "delivery_hint": invitation.get("deliveryHint") or invitation.get("delivery_hint"),
            "elder_assisted": bool(invitation.get("elderAssisted") or invitation.get("elder_assisted") or False),
            "status": self._normalize_family_invitation_status(invitation.get("status")),
            "expires_at": invitation.get("expiresAt") or invitation.get("expires_at"),
            "accepted_at": invitation.get("acceptedAt") or invitation.get("accepted_at"),
            "revoked_at": invitation.get("revokedAt") or invitation.get("revoked_at"),
            "metadata": metadata,
        }

    def family_invitation_patch_to_row(self, patch):
        patch = patch or {}
        payload = {}
        if "status" in patch:
            payload["status"] = self._normalize_family_invitation_status(patch.get("status"))
            if payload["status"] == "accepted":
                payload["accepted_at"] = patch.get("acceptedAt") or patch.get("accepted_at") or time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
            if payload["status"] == "revoked":
                payload["revoked_at"] = patch.get("revokedAt") or patch.get("revoked_at") or time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
        if "inviteePersonId" in patch or "invitee_person_id" in patch:
            invitee_person_id = patch.get("inviteePersonId") or patch.get("invitee_person_id")
            payload["invitee_person_id"] = invitee_person_id if self._is_uuid(invitee_person_id or "") else None
        if "metadata" in patch:
            payload["metadata"] = patch.get("metadata") or {}
        if "deliveryHint" in patch or "delivery_hint" in patch:
            payload["delivery_hint"] = patch.get("deliveryHint") or patch.get("delivery_hint")
        return payload

    @staticmethod
    def family_invitation_row_to_invitation(row):
        row = row or {}
        metadata = row.get("metadata") or {}
        return {
            "id": row.get("id") or "",
            "accountId": row.get("account_id") or "",
            "familyGroupId": row.get("family_group_id") or metadata.get("originalFamilyGroupId"),
            "inviterPersonId": row.get("inviter_person_id") or metadata.get("originalInviterPersonId"),
            "inviteePersonId": row.get("invitee_person_id") or metadata.get("originalInviteePersonId"),
            "shortCode": row.get("short_code") or "",
            "deliveryHint": row.get("delivery_hint"),
            "elderAssisted": bool(row.get("elder_assisted", False)),
            "status": row.get("status") or "pending",
            "expiresAt": row.get("expires_at"),
            "acceptedAt": row.get("accepted_at"),
            "revokedAt": row.get("revoked_at"),
            "metadata": metadata,
            "createdAt": row.get("created_at"),
            "updatedAt": row.get("updated_at"),
        }

    @staticmethod
    def _normalize_consent_status(status):
        allowed = {"granted", "revoked", "expired"}
        return status if status in allowed else "granted"

    def consent_record_to_row(self, record):
        record = record or {}
        scope = dict(record.get("scope") or {})
        evidence = dict(record.get("evidence") or {})
        person_id = record.get("personId") or record.get("person_id") or self.person_id
        family_group_id = record.get("familyGroupId") or record.get("family_group_id") or self.family_group_id
        granted_by_person_id = record.get("grantedByPersonId") or record.get("granted_by_person_id") or self.person_id
        if person_id and not self._is_uuid(person_id):
            scope.setdefault("originalPersonId", person_id)
            person_id = self.person_id
        if family_group_id and not self._is_uuid(family_group_id):
            scope.setdefault("originalFamilyGroupId", family_group_id)
            family_group_id = self.family_group_id if self._is_uuid(self.family_group_id) else None
        if granted_by_person_id and not self._is_uuid(granted_by_person_id):
            evidence.setdefault("originalGrantedByPersonId", granted_by_person_id)
            granted_by_person_id = self.person_id
        return {
            "account_id": self.payload_account_id(record.get("accountId") or record.get("account_id")),
            "person_id": person_id,
            "family_group_id": family_group_id or None,
            "consent_type": record.get("consentType") or record.get("consent_type") or "ai_provider_processing",
            "consent_version": record.get("consentVersion") or record.get("consent_version") or "v1",
            "status": self._normalize_consent_status(record.get("status")),
            "granted_by_person_id": granted_by_person_id or None,
            "source": record.get("source") or "munea-api",
            "scope": scope,
            "evidence": evidence,
            "granted_at": record.get("grantedAt") or record.get("granted_at") or record.get("createdAt") or record.get("created_at"),
            "revoked_at": record.get("revokedAt") or record.get("revoked_at"),
            "expires_at": record.get("expiresAt") or record.get("expires_at"),
        }

    def consent_record_revoke_patch_to_row(self, patch):
        patch = patch or {}
        evidence = dict(patch.get("evidence") or {})
        revoked_by_person_id = patch.get("revokedByPersonId") or patch.get("revoked_by_person_id")
        if revoked_by_person_id and not self._is_uuid(revoked_by_person_id):
            evidence.setdefault("originalRevokedByPersonId", revoked_by_person_id)
        elif revoked_by_person_id:
            evidence.setdefault("revokedByPersonId", revoked_by_person_id)
        return {
            "status": "revoked",
            "revoked_at": patch.get("revokedAt") or patch.get("revoked_at") or time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
            "evidence": evidence,
        }

    @staticmethod
    def consent_record_row_to_record(row):
        row = row or {}
        scope = row.get("scope") or {}
        evidence = row.get("evidence") or {}
        return {
            "id": row.get("id") or "",
            "accountId": row.get("account_id") or "",
            "personId": row.get("person_id") or scope.get("originalPersonId"),
            "familyGroupId": row.get("family_group_id") or scope.get("originalFamilyGroupId"),
            "consentType": row.get("consent_type") or "ai_provider_processing",
            "consentVersion": row.get("consent_version") or "v1",
            "status": row.get("status") or "granted",
            "grantedByPersonId": row.get("granted_by_person_id") or evidence.get("originalGrantedByPersonId"),
            "source": row.get("source") or "munea-api",
            "scope": scope,
            "evidence": evidence,
            "grantedAt": row.get("granted_at"),
            "revokedAt": row.get("revoked_at"),
            "expiresAt": row.get("expires_at"),
            "createdAt": row.get("created_at"),
        }

    @staticmethod
    def _normalize_routine_reminder_type(reminder_type):
        allowed = {"medication", "routine", "check_in", "custom"}
        return reminder_type if reminder_type in allowed else "custom"

    @staticmethod
    def _normalize_routine_reminder_status(status):
        allowed = {"active", "paused", "archived"}
        return status if status in allowed else "active"

    def routine_reminder_to_row(self, item):
        item = item or {}
        schedule = dict(item.get("schedule") or {})
        reminder_id = item.get("id")
        person_id = item.get("personId") or item.get("person_id") or self.person_id
        if reminder_id and not self._is_uuid(reminder_id):
            schedule.setdefault("originalReminderId", reminder_id)
        if person_id and not self._is_uuid(person_id):
            schedule.setdefault("originalPersonId", person_id)
            person_id = self.person_id
        for key in ("date", "weekday", "time", "times", "dosage", "note", "repeat"):
            if key in item and item.get(key) is not None:
                schedule.setdefault(key, item.get(key))
        return {
            "account_id": self.payload_account_id(item.get("accountId") or item.get("account_id")),
            "person_id": person_id,
            "title": item.get("title") or item.get("label") or "Routine reminder",
            "reminder_type": self._normalize_routine_reminder_type(item.get("type") or item.get("reminderType") or item.get("reminder_type")),
            "schedule": schedule,
            "status": self._normalize_routine_reminder_status(item.get("status")),
            "deleted_at": item.get("deletedAt") or item.get("deleted_at"),
        }

    def routine_reminder_patch_to_row(self, patch):
        patch = patch or {}
        payload = {}
        if any(key in patch for key in ("title", "label")):
            payload["title"] = patch.get("title") or patch.get("label") or "Routine reminder"
        if any(key in patch for key in ("type", "reminderType", "reminder_type")):
            payload["reminder_type"] = self._normalize_routine_reminder_type(patch.get("type") or patch.get("reminderType") or patch.get("reminder_type"))
        if "status" in patch:
            payload["status"] = self._normalize_routine_reminder_status(patch.get("status"))
            if payload["status"] == "archived":
                payload["deleted_at"] = patch.get("deletedAt") or patch.get("deleted_at") or time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
        if "schedule" in patch:
            payload["schedule"] = patch.get("schedule") or {}
        return payload

    @staticmethod
    def routine_reminder_row_to_item(row):
        row = row or {}
        schedule = row.get("schedule") or {}
        return {
            "id": row.get("id") or schedule.get("originalReminderId") or "",
            "accountId": row.get("account_id") or "",
            "personId": row.get("person_id") or schedule.get("originalPersonId"),
            "title": row.get("title") or "Routine reminder",
            "type": row.get("reminder_type") or "routine",
            "status": row.get("status") or "active",
            "schedule": schedule,
            "createdAt": row.get("created_at"),
            "updatedAt": row.get("updated_at"),
            "deletedAt": row.get("deleted_at"),
        }

    @staticmethod
    def _normalize_medication_dose_status(status):
        allowed = {"scheduled", "taken", "snoozed", "skipped", "missed"}
        return status if status in allowed else "scheduled"

    def medication_dose_to_row(self, item):
        item = item or {}
        metadata = dict(item.get("metadata") or {})
        person_id = item.get("personId") or item.get("person_id") or self.person_id
        reminder_id = item.get("reminderId") or item.get("reminder_id")
        if person_id and not self._is_uuid(person_id):
            metadata.setdefault("originalPersonId", person_id)
            person_id = self.person_id
        if reminder_id and not self._is_uuid(reminder_id):
            metadata.setdefault("originalReminderId", reminder_id)
            reminder_id = None
        return {
            "account_id": self.payload_account_id(item.get("accountId") or item.get("account_id")),
            "person_id": person_id,
            "routine_reminder_id": reminder_id or None,
            "dose_key": str(item.get("doseKey") or item.get("dose_key") or "")[:240],
            "medication_name": str(item.get("medicationName") or item.get("medication_name") or "用藥")[:160],
            "slot_label": str(item.get("slot") or item.get("slotLabel") or item.get("slot_label") or "")[:80],
            "scheduled_date": item.get("scheduledDate") or item.get("scheduled_date"),
            "scheduled_at": item.get("scheduledAt") or item.get("scheduled_at"),
            "expected_count": max(0, min(100, int(item.get("expectedCount") or item.get("expected_count") or 0))),
            "status": self._normalize_medication_dose_status(item.get("status")),
            "taken_at": item.get("takenAt") or item.get("taken_at"),
            "source": str(item.get("source") or "munea-app")[:80],
            "timezone": str(item.get("timezone") or "Asia/Taipei")[:80],
            "metadata": metadata,
        }

    @staticmethod
    def medication_dose_row_to_item(row):
        row = row or {}
        metadata = row.get("metadata") or {}
        return {
            "id": row.get("id") or "",
            "accountId": row.get("account_id") or "",
            "personId": row.get("person_id") or metadata.get("originalPersonId"),
            "reminderId": row.get("routine_reminder_id") or metadata.get("originalReminderId"),
            "doseKey": row.get("dose_key") or "",
            "medicationName": row.get("medication_name") or "用藥",
            "slot": row.get("slot_label") or "",
            "scheduledDate": row.get("scheduled_date"),
            "scheduledAt": row.get("scheduled_at"),
            "expectedCount": row.get("expected_count") or 0,
            "status": row.get("status") or "scheduled",
            "takenAt": row.get("taken_at"),
            "source": row.get("source") or "munea-api",
            "timezone": row.get("timezone") or "Asia/Taipei",
            "metadata": metadata,
            "createdAt": row.get("created_at"),
            "updatedAt": row.get("updated_at"),
        }

    # 中文六類（AI 觀察 perception_engine.MOOD_CATEGORIES／App 手動打卡)→ 英文 mood key 對照。
    # 含常見同義詞（愉悅/平靜/焦慮/生氣，對齊 web/src/app.js FAM_MOOD_NAME 六色編號用字），
    # 寫入路徑（_normalize_wellbeing_mood）跟讀取救援路徑（_recover_admin_wellbeing_mood）共用同一張表，別各寫一份。
    _WELLBEING_MOOD_ENGLISH_KEYS = {"happy", "pleasant", "steady", "tired", "low", "irritated", "mixed"}
    _WELLBEING_MOOD_CHINESE_ALIASES = {
        "開心": "happy",
        "愉快": "pleasant",
        "愉悅": "pleasant",
        "平穩": "steady",
        "平靜": "steady",
        "疲累": "tired",
        "低落": "low",
        "煩躁": "irritated",
        "焦慮": "irritated",
        "生氣": "irritated",
        "混合": "mixed",
    }

    @classmethod
    def _wellbeing_mood_from_text(cls, text):
        """把任何原始 mood 字串（中文六類/同義詞，或已是英文 key）轉成英文 mood key；認不得回 None
        （呼叫端自行決定要不要退 unknown，別在這裡吞掉「換算不出來」這件事）。比對前先 strip()。"""
        t = str(text or "").strip()
        if not t:
            return None
        if t in cls._WELLBEING_MOOD_ENGLISH_KEYS:
            return t
        return cls._WELLBEING_MOOD_CHINESE_ALIASES.get(t)

    @classmethod
    def _normalize_wellbeing_mood(cls, mood):
        """寫入 wellbeing_signals.mood 前的正規化：中文／英文都收，認不得才回 unknown。
        2026-07-20 修：舊版只認英文，AI 寫入的中文一律變 unknown，把後台心情趨勢的資料源污染光了。"""
        return cls._wellbeing_mood_from_text(mood) or "unknown"

    @classmethod
    def _recover_admin_wellbeing_mood(cls, signal):
        """後台心情趨勢救舊帳：wellbeing_row_to_signal 回給 App 的 mood 可能是中文原字（那是對的、App 要
        顯示用，不要動它）；這裡只給後台聚合／_mood_bucket 用，換算成英文 mood key 才能正確歸桶。
        依序試 signal.mood（Supabase 正規化後的英文，或 JSON 備援路徑的中文原字）、
        facts.originalMood、facts.mood；都換算不出來才退 unknown。"""
        facts = signal.get("facts") or {}
        for candidate in (signal.get("mood"), facts.get("originalMood"), facts.get("mood")):
            mapped = cls._wellbeing_mood_from_text(candidate)
            if mapped:
                return mapped
        return "unknown"

    # 英文 mood 詞 → App 六色編號（0開心/1愉悅/2平靜/3低落/4焦慮/5生氣）；mixed/unknown 沒有安全對應、回 None
    _WELLBEING_MOOD_TO_KEY = {"happy": 0, "pleasant": 1, "steady": 2, "tired": 3, "low": 3, "irritated": 4}

    @classmethod
    def _wellbeing_mood_key(cls, facts, row):
        # moodKey=0（開心）是合法值：不能用 `or` 判斷、否則 0 被當成沒有值退回英文字，App 端會拿到字串編號
        key = (facts or {}).get("moodKey")
        if key is not None:
            return key
        return cls._WELLBEING_MOOD_TO_KEY.get((row or {}).get("mood"))

    def wellbeing_signal_to_row(self, signal):
        signal = signal or {}
        mood = signal.get("mood")
        normalized_mood = self._normalize_wellbeing_mood(signal.get("moodKey") or signal.get("mood_key") or mood)
        facts = dict(signal.get("facts") or {})
        person_id = signal.get("personId") or signal.get("person_id") or self.person_id
        family_group_id = signal.get("familyGroupId") or signal.get("family_group_id") or self.family_group_id
        if person_id and not self._is_uuid(person_id):
            facts.setdefault("originalPersonId", person_id)
            person_id = self.person_id
        if family_group_id and not self._is_uuid(family_group_id):
            facts.setdefault("originalFamilyGroupId", family_group_id)
            family_group_id = self.family_group_id or None
        if mood and mood != normalized_mood:
            facts.setdefault("originalMood", mood)
        for source_key, facts_key in [
            ("moodKey", "moodKey"),
            ("moodColor", "moodColor"),
            ("levelLabel", "levelLabel"),
            ("confidence", "confidence"),
            ("modality", "modality"),
            ("isMedicalInference", "isMedicalInference"),
        ]:
            if source_key in signal and signal.get(source_key) is not None:
                facts[facts_key] = signal.get(source_key)
        return {
            "account_id": self.payload_account_id(signal.get("accountId") or signal.get("account_id")),
            "person_id": person_id,
            "family_group_id": family_group_id or None,
            "signal_date": signal.get("date") or signal.get("signalDate") or signal.get("signal_date"),
            "signal_type": signal.get("signalType") or signal.get("signal_type") or "mood",
            "mood": normalized_mood,
            "level": signal.get("level"),
            "visibility": signal.get("visibility") or "family_summary",
            "facts": facts,
            "source": signal.get("source") or "munea-api",
            "observed_at": signal.get("observedAt") or signal.get("observed_at") or signal.get("createdAt") or signal.get("created_at"),
        }

    @staticmethod
    def wellbeing_row_to_signal(row):
        row = row or {}
        facts = row.get("facts") or {}
        mood = facts.get("originalMood") or row.get("mood") or "unknown"
        return {
            "id": row.get("id") or "",
            "accountId": row.get("account_id") or "",
            "personId": row.get("person_id") or "",
            "familyGroupId": row.get("family_group_id"),
            "date": row.get("signal_date"),
            "modality": facts.get("modality"),
            "signalType": row.get("signal_type") or "mood",
            "source": row.get("source") or "munea-api",
            "mood": mood,
            "moodKey": SupabaseAdapter._wellbeing_mood_key(facts, row),
            "moodColor": facts.get("moodColor") or {},
            "level": row.get("level"),
            "levelLabel": facts.get("levelLabel") or mood,
            "confidence": facts.get("confidence", 1.0),
            "isMedicalInference": bool(facts.get("isMedicalInference", False)),
            "createdAt": row.get("created_at"),
            "observedAt": row.get("observed_at"),
            "visibility": row.get("visibility"),
            "facts": facts,
        }

    @staticmethod
    def _normalize_family_activity_type(activity_type):
        allowed = {"walk", "quiz", "event", "vote", "draw", "custom"}
        return activity_type if activity_type in allowed else "custom"

    @staticmethod
    def _normalize_family_activity_status(status):
        allowed = {"draft", "active", "completed", "archived", "cancelled"}
        return status if status in allowed else "active"

    @staticmethod
    def _normalize_family_participant_status(status):
        allowed = {"invited", "accepted", "declined", "completed"}
        return status if status in allowed else "invited"

    def family_activity_to_row(self, activity):
        activity = activity or {}
        payload = dict(activity.get("payload") or {})
        activity_id = activity.get("id")
        owner_person_id = activity.get("ownerPersonId") or activity.get("owner_person_id") or self.person_id
        family_group_id = activity.get("familyGroupId") or activity.get("family_group_id") or self.family_group_id
        if activity_id and not self._is_uuid(activity_id):
            payload.setdefault("originalActivityId", activity_id)
        if owner_person_id and not self._is_uuid(owner_person_id):
            payload.setdefault("originalOwnerPersonId", owner_person_id)
            owner_person_id = self.person_id
        if family_group_id and not self._is_uuid(family_group_id):
            payload.setdefault("originalFamilyGroupId", family_group_id)
            family_group_id = self.family_group_id
        return {
            "account_id": self.payload_account_id(activity.get("accountId") or activity.get("account_id")),
            "family_group_id": family_group_id,
            "owner_person_id": owner_person_id or None,
            "activity_type": self._normalize_family_activity_type(activity.get("type") or activity.get("activityType") or activity.get("activity_type")),
            "title": activity.get("title") or "Family activity",
            "status": self._normalize_family_activity_status(activity.get("status")),
            "starts_at": activity.get("startsAt") or activity.get("starts_at"),
            "ends_at": activity.get("endsAt") or activity.get("ends_at"),
            "payload": payload,
            "result": activity.get("result") or {},
            "archived_at": activity.get("archivedAt") or activity.get("archived_at"),
        }

    def family_activity_row_to_activity(self, row, participants=None):
        row = row or {}
        payload = row.get("payload") or {}
        return {
            "id": row.get("id") or payload.get("originalActivityId") or "",
            "accountId": row.get("account_id") or "",
            "familyGroupId": row.get("family_group_id"),
            "ownerPersonId": row.get("owner_person_id"),
            "type": row.get("activity_type") or "custom",
            "title": row.get("title") or "Family activity",
            "status": row.get("status") or "active",
            "startsAt": row.get("starts_at"),
            "endsAt": row.get("ends_at"),
            "payload": payload,
            "result": row.get("result") or {},
            "participants": [self.family_activity_participant_row_to_participant(p) for p in (participants or [])],
            "createdAt": row.get("created_at"),
            "updatedAt": row.get("updated_at"),
            "archivedAt": row.get("archived_at"),
        }

    def family_activity_participant_to_row(self, activity_id, participant):
        participant = participant or {}
        contribution = dict(participant.get("contribution") or {})
        person_id = participant.get("personId") or participant.get("person_id") or self.person_id
        if person_id and not self._is_uuid(person_id):
            contribution.setdefault("originalPersonId", person_id)
            person_id = self.person_id
        return {
            "account_id": self.payload_account_id(participant.get("accountId") or participant.get("account_id")),
            "family_activity_id": activity_id,
            "person_id": person_id,
            "role": participant.get("role") or "participant",
            "status": self._normalize_family_participant_status(participant.get("status")),
            "contribution": contribution,
            "response": participant.get("response") or {},
        }

    @staticmethod
    def family_activity_participant_row_to_participant(row):
        row = row or {}
        contribution = row.get("contribution") or {}
        return {
            "id": row.get("id") or "",
            "activityId": row.get("family_activity_id"),
            "personId": row.get("person_id") or contribution.get("originalPersonId"),
            "role": row.get("role") or "participant",
            "status": row.get("status") or "invited",
            "contribution": contribution,
            "response": row.get("response") or {},
            "createdAt": row.get("created_at"),
            "updatedAt": row.get("updated_at"),
        }

    @staticmethod
    def _granted_key_for_metric(metric):
        return {
            "voice_minutes": "voiceMinutesGranted",
            "avatar_minutes": "avatarMinutesGranted",
            "family_members": "familyMembersGranted",
        }.get(metric, "granted")

    def _first(self, table, query):
        rows = self._select(table, {**(query or {}), "limit": (query or {}).get("limit", "1")})
        return rows[0] if rows else None

    def _select(self, table, query):
        return self._request("GET", table, query=query)

    # 雲端資料庫一次最多只回 1000 列（PostgREST max-rows），超過的直接被截掉、不報錯。
    # 2026-12-02 查到：後台『成長與黏著』由舊到新撈事件，永遠只拿到最早 1000 筆（停在 7/30），
    # 之後四個月的事件全沒進視野。後台跨帳號的大表一律走這支，一頁一頁撈到 limit 或撈完為止。
    SELECT_PAGE_SIZE = 1000

    def _select_paged(self, table, query, limit):
        limit = max(1, int(limit or self.SELECT_PAGE_SIZE))
        rows = []
        offset = 0
        while len(rows) < limit:
            page_size = min(self.SELECT_PAGE_SIZE, limit - len(rows))
            page_query = dict(query or {})
            page_query["limit"] = str(page_size)
            page_query["offset"] = str(offset)
            page = self._select(table, page_query) or []
            rows.extend(page)
            if len(page) < page_size:
                break
            offset += len(page)
        return rows

    def _request(self, method, table, query=None, payload=None, prefer=None):
        if not self.enabled():
            raise SupabaseRequestError(
                "Supabase adapter is not fully configured",
                error_kind="configuration",
            )
        if (query or {}).get("family_group_id") == "eq.":
            return []   # 沒有家人圈的人：空編號配不到任何一列，送出去資料庫只會回格式錯
        # 斷路器：雲端連不上時，20 秒內同一波後續呼叫直接秒退（走本地備份），
        # 不再每次苦等 4 秒逾時。防「單一請求連問十幾次、累加成數分鐘卡死」。
        if _circuit_open():
            _REQUEST_HEALTH.unreachable = True
            raise SupabaseRequestError(
                "Supabase circuit open: recent connection failure, using local fallback",
                error_kind="unreachable",
            )
        if _table_known_missing(table):
            raise SupabaseRequestError(
                f"Supabase table '{table}' known missing (PGRST205 cached), using local fallback",
                error_kind="missing_table",
                status_code=404,
                error_code="PGRST205",
            )
        query_string = urllib.parse.urlencode(query or {})
        url = f"{self.url}/rest/v1/{table}"
        if query_string:
            url = f"{url}?{query_string}"
        body = json.dumps(payload).encode("utf-8") if payload is not None else None
        headers = self._service_headers()
        if prefer:
            headers["prefer"] = prefer
        req = urllib.request.Request(url, data=body, headers=headers, method=method)
        # 讀取（GET）連線層瞬斷先重試一次再認輸；寫入不盲重試——逾時可能其實已寫入、
        # 重打會變兩筆。寫入失敗的正路＝本機備份＋告警（server.log_cloud_write_fallback）。
        attempts = 2 if method == "GET" else 1
        for attempt in range(attempts):
            try:
                with urllib.request.urlopen(req, timeout=4) as resp:
                    raw = resp.read().decode("utf-8")
                    _reset_circuit()
                    return json.loads(raw) if raw else []
            except urllib.error.HTTPError as e:
                # HTTP 層有明確快速回應（如缺表 404）：不觸發斷路器（本來就快）、也不重試，視為連線成功可用
                _reset_circuit()
                detail = e.read().decode("utf-8", "replace")
                error_code = None
                try:
                    parsed_detail = json.loads(detail)
                    if isinstance(parsed_detail, dict):
                        error_code = parsed_detail.get("code")
                except (TypeError, ValueError):
                    pass
                if e.code == 404 and (error_code == "PGRST205" or "PGRST205" in detail):
                    _mark_table_missing(table)  # 記著這張表缺，30 秒內同批呼叫秒退
                    error_code = "PGRST205"
                if e.code == 401:
                    error_kind = "configuration"
                elif e.code == 403:
                    error_kind = "permission"
                elif e.code == 404 and error_code == "PGRST205":
                    error_kind = "missing_table"
                elif error_code == "42501":
                    error_kind = "permission"
                else:
                    error_kind = "http_error"
                raise SupabaseRequestError(
                    f"Supabase {method} {table} failed: {e.code} {safe_error_detail(detail, error_code)}",
                    error_kind=error_kind,
                    status_code=e.code,
                    error_code=error_code,
                ) from e
            except (urllib.error.URLError, TimeoutError, ConnectionError, OSError) as e:
                if attempt + 1 < attempts:
                    time.sleep(0.4)
                    continue
                # 連線層失敗（逾時 / 連不上 / 被重置）：開啟斷路器，讓同批後續呼叫秒退
                _trip_circuit()
                _REQUEST_HEALTH.unreachable = True
                raise SupabaseRequestError(f"Supabase {method} {table} unreachable: {type(e).__name__}", error_kind="unreachable") from e
        raise SupabaseRequestError(f"Supabase {method} {table} retry loop exhausted", error_kind="unreachable")

    @staticmethod
    def _is_uuid(value):
        # 非字串（數字、dict）直接不是 uuid，別讓 re.match 丟 TypeError
        return bool(isinstance(value, str) and value and UUID_RE.fullmatch(value))


def make_adapter(env=None, identity=None):
    return SupabaseAdapter(env=env, identity=identity)


def recover_admin_wellbeing_mood(item):
    """後台心情訊號 mood 救援共用入口（Supabase 與 JSON 備援兩條讀取路徑共用同一張中文→英文對照表，
    別各寫一份）。item：wellbeing signal dict（有 mood／facts 欄位即可，兩條路徑格式相容）。"""
    return SupabaseAdapter._recover_admin_wellbeing_mood(item)

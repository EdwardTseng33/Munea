# -*- coding: utf-8 -*-
"""Durable Call Control contracts without requiring live Supabase or a GPU."""
import importlib
import os
import sys
import time
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
GATEWAY = ROOT / "deploy" / "gateway"
sys.path.insert(0, str(GATEWAY))

from call_control_store import (  # noqa: E402
    AuthenticatedUser,
    CallControlAuthError,
    CallControlError,
    SupabaseHTTPError,
    SupabaseCallStore,
    issue_call_token,
    verify_call_token,
)


def test_short_lived_call_token():
    secret = "unit-test-secret-with-enough-entropy"
    token = issue_call_token({
        "call_id": "call-1", "worker_id": "worker-a", "slot_id": 2, "lease_version": 7,
    }, secret, ttl_seconds=60)
    payload = verify_call_token(token, secret, worker_id="worker-a", slot_id=2)
    assert payload["call_id"] == "call-1" and payload["lease_version"] == 7
    try:
        verify_call_token(token, secret, worker_id="worker-b")
        raise AssertionError("worker mismatch must fail")
    except CallControlError:
        pass
    try:
        verify_call_token(token + "broken", secret)
        raise AssertionError("tampered token must fail")
    except CallControlError:
        pass


def test_supabase_service_key_headers():
    modern = SupabaseCallStore("https://example.supabase.co", "sb_secret_modern")
    modern_headers = modern._service_headers()
    assert modern_headers["apikey"] == "sb_secret_modern"
    assert "Authorization" not in modern_headers

    legacy = SupabaseCallStore("https://example.supabase.co", "legacy.jwt.service-role")
    legacy_headers = legacy._service_headers()
    assert legacy_headers["Authorization"] == "Bearer legacy.jwt.service-role"


def test_auth_error_classification():
    store = SupabaseCallStore("https://example.supabase.co", "service-role", "publishable")

    def rejected(*_args, **_kwargs):
        raise SupabaseHTTPError(403, '{"error_code":"bad_jwt","msg":"token is expired"}')

    store._json = rejected
    try:
        store.authenticate("expired-secret-token")
        raise AssertionError("expired user JWT must be classified as an auth rejection")
    except CallControlAuthError as exc:
        assert exc.reason == "token_expired"
        assert "expired-secret-token" not in str(exc)

    def unavailable(*_args, **_kwargs):
        raise SupabaseHTTPError(500, "temporary upstream failure")

    store._json = unavailable
    try:
        store.authenticate("otherwise-valid-token")
        raise AssertionError("Supabase 500 must remain a service failure")
    except SupabaseHTTPError as exc:
        assert exc.status_code == 500


def _ready_store(worker_id, worker_url=""):
    store = SupabaseCallStore("https://example.supabase.co", "service-role")
    calls = []

    def fake_json(method, url, body=None, **_kwargs):
        if "/rpc/munea_call_ready" in url:
            calls.append(body["p_component"])
            state = "active" if {"voice", "avatar"} <= set(calls) else "connecting"
            return {"ok": True, "state": state}
        if "/call_leases?" in url:
            assert "call_id=eq.call-1" in url and "lease_version=eq.1" in url
            return [{"worker_id": worker_id}]
        if "/gpu_workers?" in url:
            return [{"worker_id": worker_id, "url": worker_url}]
        raise AssertionError("unexpected URL " + url)

    store._json = fake_json
    return store, calls


def test_on_device_face_call_activates_when_voice_is_ready():
    # 2026-11-05 正式線實錘：臉在手機上畫，沒人回報臉就緒 → 每通卡在 connecting、15 秒後被 App 掛掉。
    store, calls = _ready_store("on-device-face", "phone://on-device-face")
    result = store.ready(call_id="call-1", lease_version=1, component="voice", event_id="voice-1")
    assert result["state"] == "active"
    assert calls == ["voice", "avatar"]

    store, calls = _ready_store("renamed-device-face", "phone://on-device-face")
    assert store.ready(call_id="call-1", lease_version=1, component="voice", event_id="v")["state"] == "active"


def test_cloud_face_call_still_waits_for_real_avatar_ready():
    store, calls = _ready_store("glows-rtx6000ada-tw07", "https://tw-07.access.glows.ai:26969")
    result = store.ready(call_id="call-1", lease_version=1, component="voice", event_id="voice-1")
    assert result["state"] == "connecting"
    assert calls == ["voice"]


def test_call_locale_records_are_scoped_through_verified_lease():
    store = SupabaseCallStore("https://example.supabase.co", "service-role")
    requested_urls = []

    def fake_json(method, url, **_kwargs):
        assert method == "GET"
        requested_urls.append(url)
        if "/call_leases?" in url:
            return [{"account_id": "account-1", "person_id": "person-1"}]
        if "/accounts?" in url:
            return [{"id": "account-1", "locale": "en", "preferred_languages": ["en", "ja"]}]
        if "/persons?" in url:
            return [{
                "id": "person-1",
                "account_id": "account-1",
                "locale": "ja",
                "timezone": "Asia/Tokyo",
                "region_code": "JP",
                "attributes": {},
            }]
        raise AssertionError("unexpected URL " + url)

    store._json = fake_json
    account, person = store.load_call_locale_records(
        call_id="call-1",
        user_id="user-1",
    )
    assert account["locale"] == "en" and person["locale"] == "ja"
    assert "call_id=eq.call-1" in requested_urls[0]
    assert "user_id=eq.user-1" in requested_urls[0]
    assert any("account_id=eq.account-1" in url for url in requested_urls)


class FakeDurable:
    def __init__(self):
        self.requests = []
        self.heartbeats = []
        self.releases = []
        self.ready_events = []
        self.worker_updates = []

    def authenticate(self, bearer):
        assert bearer == "valid-user-token"
        return AuthenticatedUser("00000000-0000-0000-0000-000000000001")

    def request_call(self, **kwargs):
        self.requests.append(kwargs)
        if kwargs["idempotency_key"] == "queued":
            return {"status": "queued", "call_id": "q1", "queue": {"position": 1, "depth": 1, "eta_s": 120}}
        return {
            "status": "connect", "call_id": "11111111-1111-1111-1111-111111111111",
            "lease_version": 1, "slot_id": 2, "state": "reserved",
            "worker": {"worker_id": "glows-primary", "url": "https://avatar.example"},
            "voice": {"shard_id": "voice-1", "url": "wss://voice.example"},
        }

    def load_call_locale_records(self, **kwargs):
        assert kwargs["call_id"] == "11111111-1111-1111-1111-111111111111"
        assert kwargs["user_id"] == "00000000-0000-0000-0000-000000000001"
        return ({
            "id": "account-1",
            "locale": "en",
            "preferred_languages": ["en", "ja"],
        }, {
            "id": "person-1",
            "locale": "ja",
            "timezone": "Asia/Tokyo",
            "region_code": "JP",
            "attributes": {
                "localeContext": {
                    "version": 1,
                    "uiLocale": "en",
                    "conversationLocale": "ja",
                    "preferredLanguages": ["ja", "en"],
                    "countryCode": "JP",
                    "timeZone": "Asia/Tokyo",
                    "units": "metric",
                    "currency": "JPY",
                    "safetyRegion": "JP",
                    "legalRegion": "JP",
                    "dataRegion": "jp-primary",
                },
            },
        })

    def heartbeat(self, **kwargs):
        self.heartbeats.append(kwargs)
        return {"ok": True, "state": "active", "should_end": False}

    def release(self, **kwargs):
        self.releases.append(kwargs)
        return {"ok": True, "state": "ended", "idempotent": False}

    def ready(self, **kwargs):
        self.ready_events.append(kwargs)
        return {"ok": True, "state": "connecting"}

    def call_state(self, **kwargs):
        return "ended" if kwargs["lease_version"] != 1 else "active"

    def snapshot(self):
        return {"active_calls": 1, "queue_depth": 0}

    def reap(self):
        return 2

    def upsert_worker(self, row):
        return row

    def upsert_voice_shard(self, row):
        return row

    def update_worker(self, worker_id, values):
        self.worker_updates.append((worker_id, values))
        return {"worker_id": worker_id, **values}

    def get_worker(self, worker_id):
        return {"worker_id": worker_id, "status": "ready", "active_leases": 0}


def test_http_v2_contract():
    os.environ.setdefault("MUNEA_CALL_TOKEN_SECRET", "unit-test-call-token-secret")
    os.environ.setdefault("MUNEA_GATEWAY_ADMIN_KEY", "unit-admin")
    import gateway_server as gs  # noqa: E402
    from fastapi.testclient import TestClient

    gs.DURABLE = FakeDurable()
    gs._CALL_TOKEN_SECRET = "unit-test-call-token-secret"
    gs._ADMIN_GATE = "unit-admin"
    client = TestClient(gs.app)
    auth = {"Authorization": "Bearer valid-user-token"}

    response = client.post("/v1/calls", headers=auth, json={
        "character_id": "a05", "idempotency_key": "same-request",
    })
    body = response.json()
    assert response.status_code == 200 and body["status"] == "connect"
    assert body["worker"]["url"] == "https://avatar.example"
    assert body["voice"]["url"] == "wss://voice.example"
    token_payload = verify_call_token(
        body["call_token"], gs._CALL_TOKEN_SECRET, worker_id="glows-primary", slot_id=2
    )
    assert token_payload["call_id"] == body["call_id"]
    assert token_payload["locale_context"]["uiLocale"] == "en"
    assert token_payload["locale_context"]["conversationLocale"] == "ja"
    assert token_payload["locale_context"]["safetyRegion"] == "JP"
    assert token_payload["call_protocol"] == 3
    assert body["call_protocol"] == 3
    assert body["gateway_identity"]["call_protocol"] == 3

    queued = client.post("/v1/calls", headers=auth, json={
        "character_id": "a05", "idempotency_key": "queued",
    }).json()
    assert queued["status"] == "queued" and queued["queue"]["position"] == 1

    call_id = body["call_id"]
    heartbeat = client.post(f"/v1/calls/{call_id}/heartbeat", headers=auth, json={
        "lease_version": 1, "event_id": "app-heartbeat-1",
    }).json()
    assert heartbeat["ok"] is True and gs.DURABLE.heartbeats[-1]["user_id"]

    released = client.post(f"/v1/calls/{call_id}/release", headers=auth, json={
        "lease_version": 1, "event_id": "app-release-1", "reason": "user_hangup",
    }).json()
    assert released["state"] == "ended" and gs.DURABLE.releases[-1]["user_id"]

    release_count = len(gs.DURABLE.releases)
    avatar_release = client.post(
        f"/v1/internal/calls/{call_id}/release",
        headers={"Authorization": "Bearer unit-admin"},
        json={
            "lease_version": 1,
            "event_id": "avatar-release:pc-closed",
            "reason": "webrtc_closed",
            "component": "avatar",
        },
    ).json()
    assert avatar_release["call_continues"] is True
    assert len(gs.DURABLE.releases) == release_count

    legacy_voice_release = client.post(
        f"/v1/internal/calls/{call_id}/release",
        headers={"Authorization": "Bearer unit-admin"},
        json={
            "lease_version": 1,
            "event_id": "voice-release-unit",
            "reason": "voice_socket_closed",
        },
    ).json()
    assert legacy_voice_release["component"] == "voice"
    assert len(gs.DURABLE.releases) == release_count

    ready = client.post("/v1/internal/calls/ready", headers={"Authorization": "Bearer unit-admin"}, json={
        "call_id": call_id, "lease_version": 1, "event_id": "avatar-ready-1", "component": "avatar",
    }).json()
    assert ready["ok"] is True
    state_url = f"/v1/internal/calls/{call_id}/state"
    admin = {"Authorization": "Bearer unit-admin"}
    assert client.post(state_url, headers=admin, json={"lease_version": 1}).json() == {"ok": True, "state": "active"}
    assert client.post(state_url, headers=admin, json={"lease_version": 9}).json()["state"] == "ended"
    assert client.post(state_url, headers={"Authorization": "Bearer wrong"}, json={"lease_version": 1}).status_code == 403
    assert client.post("/v1/internal/calls/not-a-call/state", headers=admin, json={"lease_version": 1}).status_code == 422

    store = SupabaseCallStore("https://db.example", "service")
    rows, asked = [{"state": "active"}], []
    store._json = lambda method, url, **_: asked.append(url) or rows
    assert store.call_state(call_id=call_id, lease_version=1) == "active"
    assert "lease_version=eq.1" in asked[0] and call_id in asked[0]
    rows.clear()
    assert store.call_state(call_id=call_id, lease_version=1) == "ended"
    denied = client.post("/v1/internal/reap", headers={"Authorization": "Bearer wrong"})
    assert denied.status_code == 403
    worker_health = client.post(
        "/v1/internal/workers/runpod-test/health",
        headers={"Authorization": "Bearer unit-admin"},
        json={"healthy": True, "active": 0},
    )
    assert worker_health.status_code == 200
    assert "active_leases" not in gs.DURABLE.worker_updates[-1][1]
    assert client.get("/metrics").status_code == 403
    metrics = client.get("/metrics", headers={"Authorization": "Bearer unit-admin"})
    assert metrics.status_code == 200 and "munea_calls_active 1" in metrics.text


def test_sql_contract():
    sql = (ROOT / "supabase" / "sql" / "010_realtime_call_control.sql").read_text(encoding="utf-8")
    required = [
        "call_leases", "call_queue", "gpu_workers", "voice_shards", "provider_operations",
        "pg_advisory_xact_lock", "for update skip locked", "munea_call_request",
        "munea_call_ready", "munea_call_heartbeat", "munea_call_release",
        "call_credit_holds", "lease_version", "idempotency_key",
    ]
    missing = [item for item in required if item.lower() not in sql.lower()]
    assert not missing, "SQL call-control contract missing: " + ", ".join(missing)
    server = (GATEWAY / "gateway_server.py").read_text(encoding="utf-8")
    assert 'allow_origins=["*"]' not in server
    assert "MUNEA_GATEWAY_REQUIRE_DURABLE" in server
    assert "def metrics(authorization:" in server
    assert "_admin_bearer(authorization, x_munea_admin_token)" in server


def main():
    test_short_lived_call_token()
    test_supabase_service_key_headers()
    test_auth_error_classification()
    test_call_locale_records_are_scoped_through_verified_lease()
    test_http_v2_contract()
    test_sql_contract()
    print("Durable Call Control contract: ALL PASS")


if __name__ == "__main__":
    main()

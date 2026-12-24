#!/usr/bin/env python3
"""Probe the Munea call chain and name the first failing service stage.

This checks service readiness without pretending to replace the iPhone media
gate. The installed App's voice-call diagnostics cover microphone, WebRTC,
first frame, first audio, ASR, and playback stages with the same stage names.

For a zero-traffic Voice revision, use --profile production together with
--voice-canary-url. The probe still acquires a real Gateway lease and call token,
routes only the Voice WebSocket to the allowlisted tagged revision, then releases
the lease. It never treats that ready handshake as a real-device media PASS.

2026-07-24 (STATUS 125 defense line 1): production runs now probe the Avatar
worker's /health twice -- once with the legacy universal key= (avatar_health,
"is the box alive at all") and once with the real Gateway call_token=
(avatar_call_token_health, "does the box's own clock still accept a freshly
minted call token"). The 2026-07-23 tw-06 outage passed key= health checks all
day while every real call_token was rejected as expired (the worker's clock
was 4m17s fast); key= silently bypasses call-token verification via the
MUNEA_ALLOW_LEGACY_APP_KEY path, so it can never catch that failure mode on
its own. avatar_call_token_health is now required for a production PASS.
"""

from __future__ import annotations

import argparse
import asyncio
import json
import os
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
from dataclasses import asdict, dataclass, field
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]


@dataclass
class Stage:
    name: str
    status: str
    duration_ms: int
    detail: str = ""
    endpoint: str = ""


@dataclass
class ProbeReport:
    profile: str
    started_at: str
    require_reconnect: bool = False
    require_media: bool = False
    stages: list[Stage] = field(default_factory=list)

    def add(self, name, status, started, detail="", endpoint=""):
        self.stages.append(Stage(
            name=name,
            status=status,
            duration_ms=max(0, round((time.monotonic() - started) * 1000)),
            detail=str(detail or "")[:160],
            endpoint=redact_endpoint(endpoint),
        ))

    @property
    def required_stages(self):
        """Stages that must all report PASS for this profile.

        production adds avatar_call_token_health next to the legacy
        avatar_health (2026-07-24, STATUS 125 defense line 1) -- a probe
        that only ever checked key= would have reported this exact profile
        green all day during the 2026-07-23 clock-skew outage.
        """
        if self.profile == "development":
            return ("voice_ready", "avatar_health")
        required = (
            "gateway_health", "gateway_lease", "voice_ready",
            "avatar_health", "avatar_call_token_health", "gateway_release",
        )
        if self.require_reconnect:
            required = required[:-1] + (
                "gateway_token_refresh", "voice_reconnect_ready", "gateway_release",
            )
        if self.require_media:
            required = required[:-1] + ("voice_media_response", "gateway_release")
        return required

    @property
    def passed(self):
        statuses = {stage.name: stage.status for stage in self.stages}
        return all(statuses.get(name) == "PASS" for name in self.required_stages)

    @property
    def first_failure(self):
        return next((stage.name for stage in self.stages if stage.status == "FAIL"), "")

    @property
    def first_blocker(self):
        statuses = {stage.name: stage.status for stage in self.stages}
        return next((name for name in self.required_stages if statuses.get(name) != "PASS"), "")

    def payload(self):
        return {
            "ok": self.passed,
            "profile": self.profile,
            "startedAt": self.started_at,
            "firstFailure": self.first_failure,
            "firstBlocker": self.first_blocker,
            "stages": [asdict(stage) for stage in self.stages],
            "scope": {
                "serviceReadiness": True,
                "realDeviceMediaGate": False,
                "rawAudioStored": False,
                "credentialsStored": False,
            },
        }


def redact_endpoint(value):
    if not value:
        return ""
    parsed = urllib.parse.urlsplit(str(value))
    if parsed.scheme and parsed.hostname:
        hostname = parsed.hostname
        if ":" in hostname and not hostname.startswith("["):
            hostname = f"[{hostname}]"
        netloc = hostname + (f":{parsed.port}" if parsed.port else "")
        return urllib.parse.urlunsplit((parsed.scheme, netloc, parsed.path.rstrip("/"), "", ""))[:160]
    return str(value).split("?", 1)[0].split("#", 1)[0].split("@", 1)[-1][:160]


def _js_constant(source, name):
    match = re.search(r"(?:const|let|var)\s+" + re.escape(name) + r"\s*=\s*['\"]([^'\"]+)['\"]", source)
    return match.group(1) if match else ""


def load_repo_profile(profile="development", root=ROOT):
    app_source = (Path(root) / "web" / "src" / "app.js").read_text(encoding="utf-8")
    config = {
        "voice_url": _js_constant(app_source, "LIVE_VOICE_URL_DEFAULT"),
        "avatar_url": _js_constant(app_source, "FLASHHEAD_URL_DEFAULT"),
        "gateway_url": _js_constant(app_source, "CALL_CONTROL_URL_DEFAULT"),
        # 2026-12-17（資安檢測 L3）：App 程式裡已經沒有寫死的通行碼，這裡不再從前端檔讀。
        # 要帶舊通行碼探測就用 --app-key 或環境變數 MUNEA_APP_KEY（run_probe 會接）；沒給就是不帶。
        "app_key": "",
    }
    if profile == "development":
        profile_source = (Path(root) / "scripts" / "enable-ios-development-profile.mjs").read_text(encoding="utf-8")
        dev_voice = re.search(r"voiceUrl:\s*['\"]([^'\"]+)['\"]", profile_source)
        if dev_voice:
            config["voice_url"] = dev_voice.group(1)
        config["gateway_url"] = ""
    return config


def with_query(url, **values):
    parsed = urllib.parse.urlsplit(url)
    query = dict(urllib.parse.parse_qsl(parsed.query, keep_blank_values=True))
    for key, value in values.items():
        if value and key not in query:
            query[key] = value
    return urllib.parse.urlunsplit((parsed.scheme, parsed.netloc, parsed.path, urllib.parse.urlencode(query), parsed.fragment))


def validate_voice_canary_url(value):
    """Allow a call token override only to this project's tagged Voice service."""
    value = str(value or "").strip().rstrip("/")
    if not value:
        return ""
    parsed = urllib.parse.urlsplit(value)
    hostname = (parsed.hostname or "").lower()
    allowed_suffixes = (
        "---munea-voice-staging-fiu65jd4da-de.a.run.app",
        "---munea-voice-staging-491603544409.asia-east1.run.app",
        "---munea-voice-fiu65jd4da-de.a.run.app",
    )
    safe = (
        parsed.scheme == "wss"
        and parsed.username is None
        and parsed.password is None
        and parsed.port is None
        and parsed.path in ("", "/")
        and not parsed.query
        and not parsed.fragment
        and hostname.startswith(("canary-", "stg-", "prod-"))
        and any(hostname.endswith(suffix) for suffix in allowed_suffixes)
    )
    if not safe:
        raise ValueError(
            "Voice canary URL must be a query-free wss://canary-*, wss://stg-* or "
            "wss://prod-* tag for this project's Voice services"
        )
    return "wss://" + hostname


def get_json(url, timeout, bearer=""):
    headers = {"Accept": "application/json", "User-Agent": "munea-voice-chain-probe/1"}
    if bearer:
        headers["Authorization"] = "Bearer " + bearer
    request = urllib.request.Request(url, headers=headers)
    with urllib.request.urlopen(request, timeout=timeout) as response:
        body = json.loads(response.read().decode("utf-8"))
        return response.status, body


def post_json(url, payload, timeout, bearer=""):
    headers = {
        "Accept": "application/json",
        "Content-Type": "application/json",
        "User-Agent": "munea-voice-chain-probe/1",
    }
    if bearer:
        headers["Authorization"] = "Bearer " + bearer
    request = urllib.request.Request(
        url,
        data=json.dumps(payload).encode("utf-8"),
        headers=headers,
        method="POST",
    )
    with urllib.request.urlopen(request, timeout=timeout) as response:
        body = json.loads(response.read().decode("utf-8"))
        return response.status, body


async def probe_voice_ready(report, voice_url, app_key, timeout, call_token=""):
    started = time.monotonic()
    if not voice_url:
        report.add("voice_ready", "SKIP", started, "voice URL is not configured")
        return
    try:
        import websockets
        auth = {"token": call_token} if call_token else {"key": app_key}
        url = with_query(voice_url, **auth, char="寧寧", user="自動巡檢", fam="0")
        async with websockets.connect(url, open_timeout=timeout, close_timeout=2, max_size=None) as websocket:
            while True:
                message = await asyncio.wait_for(websocket.recv(), timeout=timeout)
                if not isinstance(message, str):
                    continue
                event = json.loads(message)
                if event.get("type") == "ready":
                    report.add("voice_ready", "PASS", started, "WebSocket opened and Voice reported ready", voice_url)
                    return
    except Exception as error:
        code = getattr(error, "code", "")
        reason = getattr(error, "reason", "")
        detail = type(error).__name__ + (f" code={code}" if code else "") + (f" reason={reason}" if reason else "")
        report.add("voice_ready", "FAIL", started, detail, voice_url)


async def probe_voice_preflight_reconnect(
    report, voice_url, gateway_url, access_token, lease, timeout
):
    """Reproduce the installed App's zero-audio close and token refresh.

    The App used to close a ready Voice socket after five seconds without any
    microphone or assistant packets, then immediately refresh the same Gateway
    lease before reconnecting. Voice must preserve that lease for this exact
    preflight close; otherwise the refresh returns stale_lease and the App shows
    a false busy line.
    """

    import websockets

    async def connect_until_ready(token, stage_name):
        started = time.monotonic()
        try:
            url = with_query(voice_url, token=token, char="撖批祐", user="?芸?撌⊥炎", fam="0")
            async with websockets.connect(
                url, open_timeout=timeout, close_timeout=2, max_size=None
            ) as websocket:
                while True:
                    message = await asyncio.wait_for(websocket.recv(), timeout=timeout)
                    if not isinstance(message, str):
                        continue
                    event = json.loads(message)
                    if event.get("type") == "ready":
                        report.add(
                            stage_name, "PASS", started,
                            "Voice reported ready with zero media packets", voice_url,
                        )
                        return True
        except Exception as error:
            code = getattr(error, "code", "")
            reason = getattr(error, "reason", "")
            detail = type(error).__name__ + (f" code={code}" if code else "") + (
                f" reason={reason}" if reason else ""
            )
            report.add(stage_name, "FAIL", started, detail, voice_url)
            return False

    if not await connect_until_ready(lease["call_token"], "voice_ready"):
        return

    # Let Voice finish its normal-close teardown before exercising the refresh.
    await asyncio.sleep(1.0)
    started = time.monotonic()
    try:
        _, refreshed = await asyncio.to_thread(
            post_json,
            gateway_url.rstrip("/") + "/v1/calls/" + urllib.parse.quote(str(lease["call_id"])) + "/token",
            {"lease_version": lease["lease_version"]},
            timeout,
            access_token,
        )
        if not isinstance(refreshed, dict) or refreshed.get("status") != "connect" or not refreshed.get("call_token"):
            report.add(
                "gateway_token_refresh", "FAIL", started,
                str((refreshed or {}).get("reason") or "malformed refresh response"), gateway_url,
            )
            return
        report.add(
            "gateway_token_refresh", "PASS", started,
            "same lease remained claimable after zero-audio Voice close", gateway_url,
        )
        lease.update(refreshed)
    except urllib.error.HTTPError as error:
        detail = f"HTTP {error.code}"
        try:
            payload = json.loads(error.read().decode("utf-8"))
            detail += " " + str(payload.get("detail") or "")
        except Exception:
            pass
        report.add("gateway_token_refresh", "FAIL", started, detail, gateway_url)
        return
    except Exception as error:
        report.add("gateway_token_refresh", "FAIL", started, type(error).__name__, gateway_url)
        return

    await connect_until_ready(lease["call_token"], "voice_reconnect_ready")


async def refresh_gateway_token(report, gateway_url, access_token, lease, timeout, stage_name):
    started = time.monotonic()
    try:
        _, refreshed = await asyncio.to_thread(
            post_json,
            gateway_url.rstrip("/") + "/v1/calls/" + urllib.parse.quote(str(lease["call_id"])) + "/token",
            {"lease_version": lease["lease_version"]},
            timeout,
            access_token,
        )
        if not isinstance(refreshed, dict) or refreshed.get("status") != "connect" or not refreshed.get("call_token"):
            report.add(stage_name, "FAIL", started, "malformed refresh response", gateway_url)
            return False
        lease.update(refreshed)
        report.add(stage_name, "PASS", started, "same lease issued a fresh call token", gateway_url)
        return True
    except Exception as error:
        report.add(stage_name, "FAIL", started, type(error).__name__, gateway_url)
        return False


async def probe_voice_media_response(report, voice_url, lease, timeout, output_path=""):
    """Send synthetic Mandarin speech and persist the returned PCM for listening."""
    started = time.monotonic()
    try:
        engine_path = str(ROOT / "engine")
        if engine_path not in sys.path:
            sys.path.insert(0, engine_path)
        import voice_s2s_probe as s2s
        import wave

        phrase = "請簡短回答，沒有發燒但有痰，今天應該注意什麼？"
        pcm, source_rate = await asyncio.to_thread(s2s._synthetic_input, phrase)
        pcm = s2s._resample_pcm16(pcm, source_rate)
        url = with_query(
            voice_url, token=lease["call_token"], char="撖批祐", user="自動聲音驗收", fam="0",
        )
        output = bytearray()
        playback = bytearray()
        user_caption = ""
        assistant_caption = ""
        completed = False
        chunks = []
        import websockets
        async with websockets.connect(url, max_size=None, open_timeout=timeout, close_timeout=2) as ws:
            while True:
                message = await asyncio.wait_for(ws.recv(), timeout=timeout)
                if isinstance(message, str) and json.loads(message).get("type") == "ready":
                    break
            sender = asyncio.create_task(s2s._stream_input(ws, pcm))
            try:
                while True:
                    message = await asyncio.wait_for(ws.recv(), timeout=timeout)
                    if isinstance(message, (bytes, bytearray)):
                        output.extend(message)
                        chunks.append((time.monotonic(), bytes(message)))
                        continue
                    event = json.loads(message)
                    if event.get("type") == "caption" and event.get("who") == "user":
                        user_caption += event.get("text") or ""
                    elif event.get("type") == "caption" and event.get("who") == "nening":
                        assistant_caption += event.get("text") or ""
                    elif event.get("type") == "turn_complete":
                        completed = True
                        break
            finally:
                await sender

        underruns_ms = []
        if chunks:
            first_arrival = chunks[0][0]
            for arrived_at, chunk in chunks:
                target_bytes = round((arrived_at - first_arrival) * s2s.OUTPUT_RATE * 2)
                if target_bytes > len(playback):
                    gap_bytes = target_bytes - len(playback)
                    underruns_ms.append(round(gap_bytes / (s2s.OUTPUT_RATE * 2) * 1000))
                    playback.extend(b"\x00" * gap_bytes)
                playback.extend(chunk)
        max_underrun_ms = max(underruns_ms, default=0)
        if output_path and output:
            path = Path(output_path)
            path.parent.mkdir(parents=True, exist_ok=True)
            with wave.open(str(path), "wb") as wav:
                wav.setnchannels(1)
                wav.setsampwidth(2)
                wav.setframerate(s2s.OUTPUT_RATE)
                wav.writeframes(playback or output)
        ok = completed and len(output) >= s2s.OUTPUT_RATE * 2 and bool(user_caption.strip())
        detail = (
            f"pcm_bytes={len(output)} chunks={len(chunks)} max_underrun_ms={max_underrun_ms} "
            f"underruns_over_200ms={sum(1 for gap in underruns_ms if gap > 200)} "
            f"asr_chars={len(user_caption.strip())} reply_chars={len(assistant_caption.strip())} "
            f"audio_saved={bool(output_path and output)}"
        )
        report.add("voice_media_response", "PASS" if ok else "FAIL", started, detail, voice_url)
    except Exception as error:
        report.add("voice_media_response", "FAIL", started, type(error).__name__, voice_url)


def resolve_serving_avatar_url(gateway_url, timeout):
    """問總機「現在哪台臉機真的在服務」，回它的位址；問不到回空字串。

    為什麼要這支（2026-08-01）：沒有租約時，這支工具原本退回 App 原始碼裡的預設臉機位址。
    那份是舊的「記憶體版名單」殘影，通話真正走的是資料庫版 gpu_workers。8/1 凌晨實跑，
    預設值指著早已退役的 tw-07 → 報 FAIL，而真正在服務的 tw-06 心跳好好的＝喊狼來了。
    判準跟通話一致：只認 status=ready、而且心跳沒斷的那台。
    """
    admin_key = os.environ.get("MUNEA_GATEWAY_ADMIN_KEY", "").strip()
    if not admin_key:
        return ""
    req = urllib.request.Request(
        gateway_url.rstrip("/") + "/health",
        headers={"Authorization": "Bearer " + admin_key},
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            data = json.loads(resp.read().decode("utf-8"))
    except Exception:
        return ""
    workers = ((data.get("snapshot") or {}).get("workers") or [])
    for worker in workers:
        if str(worker.get("status") or "").lower() == "ready" and worker.get("url"):
            return str(worker["url"])
    return ""


def acquire_gateway_lease(report, gateway_url, access_token, timeout):
    started = time.monotonic()
    if not gateway_url:
        report.add("gateway_lease", "SKIP", started, "Gateway is not used by this profile")
        return None
    if not access_token:
        report.add("gateway_lease", "SKIP", started, "MUNEA_ACCESS_TOKEN is required for the production lease path", gateway_url)
        return None
    idempotency_key = "probe-" + str(uuid.uuid4())
    deadline = time.monotonic() + timeout
    pending_lease = None
    try:
        while time.monotonic() < deadline:
            _, lease = post_json(
                gateway_url.rstrip("/") + "/v1/calls",
                {"character_id": "寧寧", "idempotency_key": idempotency_key},
                min(timeout, 12),
                bearer=access_token,
            )
            if isinstance(lease, dict) and lease.get("call_id"):
                pending_lease = lease
            if not isinstance(lease, dict):
                report.add("gateway_lease", "FAIL", started, "Gateway returned a malformed lease payload", gateway_url)
                cleanup_failed_gateway_lease(report, gateway_url, access_token, pending_lease, timeout)
                return None
            if lease.get("status") == "connect":
                if not (lease.get("call_token") and (lease.get("voice") or {}).get("url") and (lease.get("worker") or {}).get("url")):
                    report.add("gateway_lease", "FAIL", started, "connect response is missing paired endpoints or call token", gateway_url)
                    cleanup_failed_gateway_lease(report, gateway_url, access_token, pending_lease, timeout)
                    return None
                report.add("gateway_lease", "PASS", started, "paired Voice and Avatar lease assigned", gateway_url)
                return lease
            if lease.get("status") != "queued":
                report.add("gateway_lease", "FAIL", started, lease.get("reason") or "unexpected Gateway response", gateway_url)
                cleanup_failed_gateway_lease(report, gateway_url, access_token, pending_lease, timeout)
                return None
            time.sleep(1.5)
        report.add("gateway_lease", "FAIL", started, "Gateway queue timed out", gateway_url)
        cleanup_failed_gateway_lease(report, gateway_url, access_token, pending_lease, timeout)
    except urllib.error.HTTPError as error:
        report.add("gateway_lease", "FAIL", started, f"HTTP {error.code}", gateway_url)
        cleanup_failed_gateway_lease(report, gateway_url, access_token, pending_lease, timeout)
    except Exception as error:
        report.add("gateway_lease", "FAIL", started, type(error).__name__, gateway_url)
        cleanup_failed_gateway_lease(report, gateway_url, access_token, pending_lease, timeout)
    return None


def cleanup_failed_gateway_lease(report, gateway_url, access_token, lease, timeout):
    """Best-effort cleanup for leases that cannot be returned to run_probe()."""
    if not isinstance(lease, dict) or not lease.get("call_id"):
        return False
    started = time.monotonic()
    call_id = urllib.parse.quote(str(lease["call_id"]))
    try:
        if lease.get("status") == "connect" and lease.get("lease_version") is not None:
            post_json(
                gateway_url.rstrip("/") + "/v1/calls/" + call_id + "/release",
                {
                    "lease_version": lease["lease_version"],
                    "event_id": "probe-abort-" + str(uuid.uuid4()),
                    "reason": "diagnostic_probe_invalid_response",
                },
                timeout,
                bearer=access_token,
            )
            detail = "partial connect lease released"
        else:
            post_json(
                gateway_url.rstrip("/") + "/v1/calls/" + call_id + "/cancel",
                {},
                timeout,
                bearer=access_token,
            )
            detail = "queued diagnostic lease cancelled"
        report.add("gateway_cleanup", "PASS", started, detail, gateway_url)
        return True
    except Exception as error:
        report.add("gateway_cleanup", "FAIL", started, type(error).__name__, gateway_url)
        return False


def release_gateway_lease(report, gateway_url, access_token, lease, timeout):
    started = time.monotonic()
    if not lease:
        return
    try:
        post_json(
            gateway_url.rstrip("/") + "/v1/calls/" + urllib.parse.quote(str(lease["call_id"])) + "/release",
            {
                "lease_version": lease["lease_version"],
                "event_id": "probe-release-" + str(uuid.uuid4()),
                "reason": "diagnostic_probe_complete",
            },
            timeout,
            bearer=access_token,
        )
        report.add("gateway_release", "PASS", started, "diagnostic lease released", gateway_url)
    except Exception as error:
        report.add("gateway_release", "FAIL", started, type(error).__name__, gateway_url)


def probe_http_health(report, name, base_url, app_key, timeout, durable=False, bearer="", call_token=""):
    """Hit an endpoint's /health. Pass call_token to authenticate the same
    way a real call does (Durable Call Control token=); otherwise falls
    back to the legacy universal key= (2026-07-24, STATUS 125 defense line
    1). The two auth paths are NOT interchangeable diagnostically: key=
    only proves the process is up, because MUNEA_ALLOW_LEGACY_APP_KEY lets
    it bypass call-token/clock verification entirely. call_token= exercises
    the exact check that failed during the 2026-07-23 tw-06 clock-skew
    outage, so only it can catch a repeat."""
    started = time.monotonic()
    if not base_url:
        report.add(name, "SKIP", started, "endpoint is not configured")
        return
    try:
        auth = {"token": call_token} if call_token else {"key": app_key}
        status, body = get_json(
            with_query(base_url.rstrip("/") + "/health", **auth), timeout, bearer=bearer
        )
        ok = status == 200 and body.get("ok") is True
        if durable:
            ok = ok and body.get("durable_ready") is True
        detail = "ok" if ok else str(body.get("error") or body.get("durable_error") or "health returned not-ready")
        report.add(name, "PASS" if ok else "FAIL", started, detail, base_url)
    except urllib.error.HTTPError as error:
        report.add(name, "FAIL", started, f"HTTP {error.code}", base_url)
    except Exception as error:
        report.add(name, "FAIL", started, type(error).__name__, base_url)


async def run_probe(args):
    config = load_repo_profile(args.profile, Path(args.root))
    voice_url = args.voice_url or os.environ.get("MUNEA_VOICE_URL") or config["voice_url"]
    avatar_url = args.avatar_url or os.environ.get("MUNEA_AVATAR_URL") or config["avatar_url"]
    gateway_url = args.gateway_url or os.environ.get("MUNEA_GATEWAY_URL") or config["gateway_url"]
    app_key = args.app_key or os.environ.get("MUNEA_APP_KEY") or config["app_key"]
    access_token = os.environ.get("MUNEA_ACCESS_TOKEN") or ""
    voice_canary_url = getattr(args, "voice_canary_url", "") or ""
    report = ProbeReport(
        args.profile,
        time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        require_reconnect=bool(getattr(args, "reconnect_check", False)),
        require_media=bool(getattr(args, "media_check", False)),
    )

    lease = None
    try:
        # 2026-08-01：沒有使用者通行證時，改拿總機管理鑰匙當身分——否則 /health 一律 401，
        # 整支工具第一關就紅，後面全被那個假紅蓋住（8/1 凌晨實跑就是這樣）。
        probe_http_health(
            report, "gateway_health", gateway_url, app_key, args.timeout,
            durable=True,
            bearer=access_token or os.environ.get("MUNEA_GATEWAY_ADMIN_KEY", "").strip(),
        )
        lease = acquire_gateway_lease(report, gateway_url, access_token, args.timeout) if args.profile == "production" else None
        if lease:
            voice_url = voice_canary_url or lease["voice"]["url"]
            avatar_url = lease["worker"]["url"]
            if voice_canary_url:
                started = time.monotonic()
                report.add("voice_route", "PASS", started, "Gateway call token routed to explicit 0% canary", voice_url)
            if getattr(args, "reconnect_check", False):
                await probe_voice_preflight_reconnect(
                    report, voice_url, gateway_url, access_token, lease, args.timeout,
                )
                if args.media_check:
                    await asyncio.sleep(1.0)
                    if await refresh_gateway_token(
                        report, gateway_url, access_token, lease, args.timeout,
                        "gateway_media_token_refresh",
                    ):
                        await probe_voice_media_response(
                            report, voice_url, lease, args.timeout, args.media_output,
                        )
            else:
                await probe_voice_ready(report, voice_url, app_key, args.timeout, call_token=lease["call_token"])
        elif args.profile == "development":
            await probe_voice_ready(report, voice_url, app_key, args.timeout)
        else:
            started = time.monotonic()
            report.add("voice_ready", "SKIP", started, "production Voice needs a Gateway call token")
        # 2026-08-01：沒有租約時，臉機地址原本退回 App 原始碼裡的預設值——那份是「記憶體版
        # 名單」的殘影（memory: 總機有兩份工作機名單）。8/1 凌晨實跑：它指著早就退役的
        # tw-07、報 FAIL，而真正在服務的 tw-06 心跳好好的＝整支工具在喊狼來了。
        # 改成：拿得到總機管理鑰匙時，先問總機「現在誰在服務」（資料庫版名單＝通話真正走的
        # 那份），問不到才退回預設值，並在報告裡標明這個地址沒有驗證過。
        if not lease:
            live_url = resolve_serving_avatar_url(gateway_url, args.timeout)
            if live_url:
                if live_url != avatar_url:
                    report.add("avatar_registry", "PASS", time.monotonic(),
                               "改用總機名單上正在服務的臉機（預設值 %s 已過期）" % avatar_url, live_url)
                avatar_url = live_url
            else:
                report.add("avatar_registry", "SKIP", time.monotonic(),
                           "問不到總機名單（沒有管理鑰匙）——下面用的是原始碼預設值，可能已退役",
                           avatar_url)
        probe_http_health(report, "avatar_health", avatar_url, app_key, args.timeout)
        if lease:
            # STATUS 125 defense line 1: re-probe the same /health with the
            # real call token instead of the legacy key=. This is the only
            # check in this script that would have gone red during the
            # 2026-07-23 tw-06 clock-skew outage (avatar_health above stayed
            # green all day because key= never touches call-token/clock
            # verification at all).
            probe_http_health(
                report, "avatar_call_token_health", avatar_url, "", args.timeout,
                call_token=lease["call_token"],
            )
        else:
            started = time.monotonic()
            report.add(
                "avatar_call_token_health", "SKIP", started,
                "no Gateway call token available (see gateway_lease failure)"
                if args.profile == "production"
                else "no Gateway call token available (development profile has no lease)",
            )
        started = time.monotonic()
        report.add(
            "real_device_media_gate",
            "SKIP",
            started,
            "microphone, WebRTC offer, first frame/audio and ASR are recorded by the installed App trace",
        )
    finally:
        release_gateway_lease(report, gateway_url, access_token, lease, args.timeout)
    return report


def print_report(report):
    for stage in report.stages:
        endpoint = f" {stage.endpoint}" if stage.endpoint else ""
        detail = f" - {stage.detail}" if stage.detail else ""
        print(f"{stage.status} {stage.name} ({stage.duration_ms}ms){endpoint}{detail}")
    print(("PASS" if report.passed else "FAIL") + " voice chain service readiness")
    if report.first_failure:
        print("first_failure=" + report.first_failure)
    elif report.first_blocker:
        print("first_blocker=" + report.first_blocker)
    print("NOTE real-device media Gate remains separate")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--profile", choices=("development", "production"), default="development")
    parser.add_argument("--root", default=str(ROOT))
    parser.add_argument("--gateway-url", default="")
    parser.add_argument("--voice-url", default="")
    parser.add_argument(
        "--voice-canary-url",
        default=os.environ.get("MUNEA_VOICE_CANARY_URL", ""),
        help="Production-only tagged Voice canary URL; still obtains a real Gateway call token first",
    )
    parser.add_argument("--avatar-url", default="")
    parser.add_argument("--app-key", default="")
    parser.add_argument("--timeout", type=float, default=12.0)
    parser.add_argument("--json-output", default="")
    parser.add_argument(
        "--reconnect-check",
        action="store_true",
        help="Close the ready Voice socket with zero media, refresh the same lease, and reconnect",
    )
    parser.add_argument("--media-check", action="store_true", help="Send synthetic Mandarin and require returned PCM")
    parser.add_argument("--media-output", default=os.environ.get("MUNEA_VOICE_PROBE_AUDIO_OUTPUT", ""))
    args = parser.parse_args()
    if args.voice_canary_url and args.profile != "production":
        parser.error("--voice-canary-url requires --profile production")
    if args.media_check and not args.reconnect_check:
        parser.error("--media-check requires --reconnect-check")
    try:
        args.voice_canary_url = validate_voice_canary_url(args.voice_canary_url)
    except ValueError as error:
        parser.error(str(error))
    report = asyncio.run(run_probe(args))
    print_report(report)
    if args.json_output:
        Path(args.json_output).write_text(json.dumps(report.payload(), ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    raise SystemExit(0 if report.passed else 1)


if __name__ == "__main__":
    main()

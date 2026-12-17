"""Observe the durable Gateway capacity and alert Slack on production risks."""

from __future__ import annotations

import argparse
import datetime as dt
import hashlib
import hmac
import json
import math
import os
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from dataclasses import dataclass, field, replace
from pathlib import Path
from typing import Callable, Mapping, Protocol

from slack_notify import DEDUP_SECONDS, SlackNotifier, default_state_path


DEFAULT_INTERVAL_SECONDS = 60.0
DEFAULT_TIMEOUT_SECONDS = 10.0
DEFAULT_STALE_HEARTBEAT_SECONDS = 120.0
# 2026-07-23 STATUS 125 defense line 2: a GPU worker's own clock can drift
# without ever going "unhealthy" or missing a heartbeat -- the Gateway only
# ever sees last_heartbeat_at stamped by ITS OWN clock at receipt time, so
# that signal cannot detect the worker's clock being wrong. tw-06 was
# measured 4m17s (257s) fast; keep the default threshold comfortably below
# that so a repeat trips this alarm well before a fresh 90s call token would
# start looking expired to the worker.
DEFAULT_CLOCK_SKEW_THRESHOLD_SECONDS = 90.0
# 2026-07-29: 7/23-24 the alerts channel flapped CRITICAL/RECOVERED all night
# because dead worker rows (tw-07 after retirement, stale RunPod rescues) sat
# in the registry as "unhealthy" with an ever-stale heartbeat and nobody ever
# marked them terminated. Alerting without a containment mechanism is noise --
# so after a worker has been BOTH unhealthy AND heartbeat-silent for this
# long, the monitor retires it (status=terminated) itself and says so once.
# Healthy/ready workers are never touched; a retired worker can always be
# re-registered. Non-positive disables the behavior.
DEFAULT_AUTO_RETIRE_SECONDS = 1800.0
# 手機自己畫臉的虛擬座位（與 call_control_store.ON_DEVICE_FACE_WORKER_ID 同值）。
ON_DEVICE_FACE_WORKER_ID = "on-device-face"
UTILIZATION_THRESHOLD = 0.80
# 2026-11-17：語音線巡邏——真的接一次 Google。
# 11/8–11/12 正式聊聊四天打不通（工具包自動升版、連線被拒），11/12 晚額度用完又停兩小時，
# 兩次總機都是好的、所有巡邏燈全綠，都是 Edward 自己撥了才知道。
# 語音主機有一個自我檢查門 /selftest/live?mode=light（不帶說明書、幾乎不花錢）：
# 用它自己的鑰匙、自己的模型開一條真的連線，等到第一包聲音才算過。
# 每 30 分鐘打一次；失敗下一輪馬上再打，連兩次都失敗才報（單次網路抖動不吵人）。
DEFAULT_VOICE_SELFTEST_INTERVAL_SECONDS = 1800.0
DEFAULT_VOICE_SELFTEST_TIMEOUT_SECONDS = 30.0
VOICE_SELFTEST_ALERT_AFTER_FAILURES = 2
# 2026-12-17：自我檢查門改認「由總機管理鑰匙算出來的衍生碼」（X-Munea-Selftest-Auth）。
# App 內建的薄門通行碼不該再當伺服器之間的憑證（資安檢測 L3）。原鑰匙本身不送出去。
# engine/live_voice_server.py 有同一行，兩邊要一致。
VOICE_SELFTEST_AUTH_CONTEXT = b"munea-voice-selftest-v1"


def voice_selftest_auth_value(admin_key: str) -> str:
    admin_key = str(admin_key or "").strip()
    if not admin_key:
        return ""
    return hmac.new(admin_key.encode("utf-8"), VOICE_SELFTEST_AUTH_CONTEXT, hashlib.sha256).hexdigest()


# 2026-12-04：文字線巡邏——真的叫一次 Google 文字模型。
# 當天中午預付額度用完約半小時，文字模型一律被拒（通話後的重點整理靜靜退回備援），
# 語音線巡邏那段時間剛好兩次都過，所以完全沒有警報。
# 大腦主機有一個同樣做法的自我檢查門 /selftest/text（一句極短的話、回得出字就算過）。
# 節奏跟語音線一樣：每 30 分鐘一次；失敗下一輪馬上再打，連兩次都失敗才報。
DEFAULT_TEXT_SELFTEST_INTERVAL_SECONDS = 1800.0
# 大腦那邊每顆模型最多等 6 秒、最多兩顆（共 12 秒）；這裡留一點餘裕。
DEFAULT_TEXT_SELFTEST_TIMEOUT_SECONDS = 15.0
# 排程每次叫看門狗只等 60 秒。Google 變慢的時候正是最該報的時候——整輪被砍掉就什麼都發不出去。
# 所以這一輪前面（總機、臉機、語音線）已經用掉這麼久，文字線這一輪就先不打、沿用上次結果，下一輪再打。
TEXT_SELFTEST_SKIP_AFTER_SECONDS = 30.0
SELFTEST_DOOR_MISSING = "selftest_door_missing_or_key_rejected"
TEXT_SELFTEST_ALERT_AFTER_FAILURES = 2
# 「額度用完」要直接講人話，不要讓人自己從錯誤代碼猜。
# 預付額度見底時 Google 回 402 與「Your prepayment credits are depleted」；
# RESOURCE_EXHAUSTED 則是額度或用量上限那一類的統稱。
_PREPAID_DEPLETED_RE = re.compile(
    r"prepay|credits?\s+(?:are|is)\s+depleted|(?<![\w.-])402(?![\w.-])", re.IGNORECASE
)
_QUOTA_EXHAUSTED_RE = re.compile(r"RESOURCE_EXHAUSTED", re.IGNORECASE)
CREDITS_PREPAID = "prepaid"
CREDITS_QUOTA = "quota"
CREDITS_HEADLINES = {
    CREDITS_PREPAID: "Google 模型預付額度用完，要到 AI Studio 帳單頁加值",
    CREDITS_QUOTA: "Google 模型額度用完或用量超過上限，先到 AI Studio 帳單頁看餘額、不夠就加值",
}
CREDITS_NEXT_STEP = "到 AI Studio 帳單頁看餘額並加值；加值後看門狗幾分鐘內會自己報「已恢復」"


class MonitorConfigError(ValueError):
    """Raised when monitor configuration is incomplete or invalid."""


class AlertNotifier(Protocol):
    def send(
        self,
        key: str,
        message: str,
        *,
        fields: Mapping[str, object] | None = None,
    ) -> bool: ...

    def clear(self, key: str) -> None: ...


class ObserveOnlyNotifier:
    """Record alert decisions in logs without contacting Slack."""

    def send(
        self,
        key: str,
        message: str,
        *,
        fields: Mapping[str, object] | None = None,
    ) -> bool:
        return False

    def clear(self, key: str) -> None:
        return None


@dataclass(frozen=True)
class Alert:
    key: str
    severity: str
    summary: str
    fields: Mapping[str, object] = field(default_factory=dict)

    def slack_message(self) -> str:
        # 2026-07-29 Edward: notifications must be readable by a
        # non-engineer at a glance -- plain Chinese, emoji severity, no
        # bracketed English tags.
        emoji = {"critical": "🔴", "warning": "🟡"}.get(self.severity, "⚪")
        return f"{emoji} 沐寧看門狗：{self.summary}"


@dataclass(frozen=True)
class PollResult:
    health: Mapping[str, object] | None = None
    metrics: Mapping[str, float] | None = None
    health_error: str = ""
    metrics_error: str = ""
    # worker_id -> {"skew_seconds": float} or {"error": str}. Populated by
    # GatewayClient.poll() only when a worker health key is configured
    # (STATUS 125 defense line 2); empty dict means "not probed", not
    # "clocks are fine" -- evaluate_alerts() never alerts on an empty dict.
    worker_clock_checks: Mapping[str, Mapping[str, object]] = field(default_factory=dict)
    # 語音線巡邏的最新結果（VoiceSelftestProbe.check()）。None＝沒設定或還沒打過，
    # evaluate_alerts() 對 None 不報——「沒巡」不等於「壞了」，也不等於「沒事」。
    voice_selftest: Mapping[str, object] | None = None
    # 文字線巡邏的最新結果（TextSelftestProbe.check()）。None 的意思同上。
    text_selftest: Mapping[str, object] | None = None


def parse_prometheus_metrics(body: str) -> dict[str, float]:
    """Parse the unlabeled gauges exposed by the Gateway metrics endpoint."""
    metrics: dict[str, float] = {}
    for line_number, raw_line in enumerate(body.splitlines(), start=1):
        line = raw_line.strip()
        if not line or line.startswith("#"):
            continue
        parts = line.split()
        if len(parts) < 2:
            raise ValueError(f"invalid metrics line {line_number}")
        name = parts[0]
        if "{" in name:
            name = name.split("{", 1)[0]
        try:
            metrics[name] = float(parts[1])
        except ValueError as exc:
            raise ValueError(f"invalid metric value on line {line_number}") from exc
    return metrics


def _request(
    url: str,
    admin_key: str,
    timeout_seconds: float,
    opener: Callable[..., object],
) -> tuple[bytes, str]:
    headers = {"Accept": "application/json, text/plain", "User-Agent": "munea-gateway-monitor/1"}
    if admin_key:
        headers["Authorization"] = "Bearer " + admin_key
    request = urllib.request.Request(url, headers=headers, method="GET")
    with opener(request, timeout=timeout_seconds) as response:
        status = getattr(response, "status", response.getcode())
        if status < 200 or status >= 300:
            raise RuntimeError(f"HTTP {status}")
        content_type = response.headers.get("Content-Type", "")
        return response.read(), content_type


class GatewayClient:
    def __init__(
        self,
        base_url: str,
        *,
        admin_key: str = "",
        timeout_seconds: float = DEFAULT_TIMEOUT_SECONDS,
        opener: Callable[..., object] = urllib.request.urlopen,
        worker_health_key: str = "",
        clock: Callable[[], float] = time.time,
    ) -> None:
        if not base_url.strip():
            raise MonitorConfigError("MUNEA_GATEWAY_URL is required")
        self.base_url = base_url.rstrip("/")
        self.admin_key = admin_key.strip()
        self.timeout_seconds = timeout_seconds
        self.opener = opener
        # STATUS 125 defense line 2: the legacy universal key= that probe
        # scripts use against a worker's own /health (see
        # scripts/voice_chain_probe.py). Since 2026-12-17 the App bundle no
        # longer ships this key; here it comes from the Secret Manager binding.
        # Optional and off by default -- unset means "do not probe worker
        # clocks", not "clocks are fine" (see PollResult.worker_clock_checks).
        self.worker_health_key = worker_health_key.strip()
        self.clock = clock

    def poll(self) -> PollResult:
        health: Mapping[str, object] | None = None
        metrics: Mapping[str, float] | None = None
        health_error = ""
        metrics_error = ""

        try:
            body, _ = _request(
                self.base_url + "/health", self.admin_key, self.timeout_seconds, self.opener
            )
            value = json.loads(body.decode("utf-8"))
            if not isinstance(value, dict):
                raise ValueError("health response is not a JSON object")
            health = value
        except Exception as exc:
            health_error = str(exc)

        try:
            body, _ = _request(
                self.base_url + "/metrics", self.admin_key, self.timeout_seconds, self.opener
            )
            metrics = parse_prometheus_metrics(body.decode("utf-8"))
        except Exception as exc:
            metrics_error = str(exc)

        return PollResult(
            health=health,
            metrics=metrics,
            health_error=health_error,
            metrics_error=metrics_error,
            worker_clock_checks=self._probe_worker_clocks(health),
        )

    def retire_worker(self, worker_id: str) -> None:
        """Mark a dead worker terminated so its stale row stops flapping alerts."""
        url = (
            self.base_url + "/v1/internal/workers/"
            + urllib.parse.quote(worker_id, safe="") + "/state"
        )
        headers = {
            "Content-Type": "application/json",
            "Accept": "application/json",
            "User-Agent": "munea-gateway-monitor/1",
        }
        if self.admin_key:
            headers["Authorization"] = "Bearer " + self.admin_key
        request = urllib.request.Request(
            url,
            data=json.dumps({"status": "terminated"}).encode("utf-8"),
            headers=headers,
            method="POST",
        )
        with self.opener(request, timeout=self.timeout_seconds) as response:
            status = getattr(response, "status", response.getcode())
            if status < 200 or status >= 300:
                raise RuntimeError(f"HTTP {status}")

    def _probe_worker_clocks(self, health: Mapping[str, object] | None) -> dict[str, dict[str, object]]:
        """Poll each GPU worker's own /health directly (bypassing the
        Gateway) for its self-reported server_time and diff it against this
        monitor's own clock (2026-07-23 STATUS 125 defense line 2).

        The Gateway's worker registry only ever stamps last_heartbeat_at
        with the GATEWAY's clock at receipt time -- a worker whose own
        clock is wrong looks perfectly fresh from there. Only a direct hit
        on the worker's /health (which now echoes its own wall clock, see
        flashhead_server.py) can surface this.
        """
        if not self.worker_health_key:
            return {}
        workers = None
        if isinstance(health, dict):
            snapshot = health.get("snapshot")
            if isinstance(snapshot, dict):
                workers = snapshot.get("workers")
        if not isinstance(workers, list):
            return {}
        checks: dict[str, dict[str, object]] = {}
        for worker in workers:
            if not isinstance(worker, dict):
                continue
            worker_id = str(worker.get("worker_id") or "").strip()
            url = str(worker.get("url") or "").strip()
            if not worker_id or not url:
                continue
            probe_url = (
                url.rstrip("/") + "/health?key=" + urllib.parse.quote(self.worker_health_key, safe="")
            )
            try:
                body, _ = _request(probe_url, "", self.timeout_seconds, self.opener)
                observed_at = self.clock()
                value = json.loads(body.decode("utf-8"))
                server_time = _number(value.get("server_time")) if isinstance(value, dict) else None
                if server_time is None:
                    checks[worker_id] = {"error": "server_time missing from worker /health"}
                    continue
                checks[worker_id] = {"skew_seconds": round(observed_at - server_time, 1)}
            except Exception as exc:
                checks[worker_id] = {"error": str(exc)}
        return checks


def _number(value: object) -> float | None:
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    return number if math.isfinite(number) else None


def _signal(
    health: Mapping[str, object] | None,
    metrics: Mapping[str, float] | None,
    metric_name: str,
    snapshot_name: str,
) -> float | None:
    if metrics is not None and metric_name in metrics:
        return _number(metrics[metric_name])
    snapshot = health.get("snapshot") if health else None
    if isinstance(snapshot, dict):
        return _number(snapshot.get(snapshot_name))
    return None


def _timestamp(value: object) -> float | None:
    number = _number(value)
    if number is not None:
        return number
    if not isinstance(value, str) or not value.strip():
        return None
    normalized = value.strip()
    if normalized.endswith("Z"):
        normalized = normalized[:-1] + "+00:00"
    try:
        parsed = dt.datetime.fromisoformat(normalized)
    except ValueError:
        return None
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=dt.timezone.utc)
    return parsed.timestamp()


class VoiceSelftestProbe:
    """定時真的接一次 Google 即時語音；兩次檢查之間沿用上一次的結果。

    成功後隔 interval 才再打；失敗則下一輪馬上重打，連續失敗次數記在結果裡，
    由 evaluate_alerts() 決定要不要報。狀態只放記憶體：主機冷啟動後第一輪會立刻打一次。
    """

    DOOR_PATH = "/selftest/live?mode=light"
    URL_ENV = "MUNEA_VOICE_SELFTEST_URL"
    PATROL_NAME = "voice patrol"

    def __init__(
        self,
        base_url: str,
        *,
        key: str = "",
        admin_key: str = "",
        interval_seconds: float = DEFAULT_VOICE_SELFTEST_INTERVAL_SECONDS,
        timeout_seconds: float = DEFAULT_VOICE_SELFTEST_TIMEOUT_SECONDS,
        opener: Callable[..., object] = urllib.request.urlopen,
        clock: Callable[[], float] = time.time,
    ) -> None:
        if not base_url.strip():
            raise MonitorConfigError(f"{self.URL_ENV} is required for the {self.PATROL_NAME}")
        # 新憑證＝總機管理鑰匙的衍生碼；舊憑證＝薄門通行碼（語音主機還沒換新版時靠它）。
        # 兩個都有就兩個都帶，語音主機新舊版都接得住；舊通行碼停用時把 key 那條拿掉。
        self.auth = voice_selftest_auth_value(admin_key)
        self.key = key.strip()
        if not self.auth and not self.key:
            raise MonitorConfigError(
                f"MUNEA_GATEWAY_ADMIN_KEY (or the legacy MUNEA_APP_KEY) is required for the {self.PATROL_NAME}")
        self.url = base_url.rstrip("/") + self.DOOR_PATH
        self.interval_seconds = interval_seconds
        self.timeout_seconds = timeout_seconds
        self.opener = opener
        self.clock = clock
        self._last: dict[str, object] | None = None
        self._next_due = 0.0
        self._failures = 0

    def _run(self) -> dict[str, object]:
        headers = {
            "Accept": "application/json",
            "User-Agent": "munea-gateway-monitor/1",
        }
        if self.auth:
            headers["X-Munea-Selftest-Auth"] = self.auth
        if self.key:
            headers["X-Munea-Selftest-Key"] = self.key
        request = urllib.request.Request(self.url, headers=headers, method="GET")
        outcome: dict[str, object] = {"ok": False}
        try:
            try:
                response = self.opener(request, timeout=self.timeout_seconds)
            except urllib.error.HTTPError as exc:
                # 檢查沒過時主機回 503 並附上原因；404＝鑰匙不對或這一版沒有這個門。
                response = exc
            with response:
                status = getattr(response, "status", None) or response.getcode()
                body = response.read()
            outcome["http_status"] = status
            try:
                payload = json.loads(body.decode("utf-8")) if body else {}
            except ValueError:
                payload = {}
            if isinstance(payload, dict):
                for name in ("model", "sdk", "error", "detail", "first_audio_ms", "total_ms"):
                    if payload.get(name) not in (None, ""):
                        outcome[name] = payload[name]
                outcome["ok"] = status == 200 and payload.get("ok") is True
            if not outcome["ok"] and "error" not in outcome:
                outcome["error"] = SELFTEST_DOOR_MISSING if status == 404 else f"HTTP {status}"
        except Exception as exc:
            outcome["error"] = type(exc).__name__
            outcome["detail"] = str(exc)[:200]
        return outcome

    def check(self) -> dict[str, object]:
        now = self.clock()
        if self._last is not None and now < self._next_due:
            return dict(self._last, fresh=False)
        outcome = self._run()
        if outcome["ok"]:
            self._failures = 0
            self._next_due = now + self.interval_seconds
        else:
            self._failures += 1
            self._next_due = 0.0  # 失敗就下一輪馬上再確認，不等半小時
        outcome["consecutive_failures"] = self._failures
        outcome["checked_at"] = now
        self._last = outcome
        return dict(outcome, fresh=True)

    def last(self) -> dict[str, object] | None:
        """這一輪不打，只拿上一次的結果（還沒打過就是 None）。"""
        return None if self._last is None else dict(self._last, fresh=False)


class TextSelftestProbe(VoiceSelftestProbe):
    """定時真的叫一次 Google 文字模型（大腦主機的 /selftest/text）。節奏與判定同語音線巡邏。"""

    DOOR_PATH = "/selftest/text"
    URL_ENV = "MUNEA_TEXT_SELFTEST_URL"
    PATROL_NAME = "text patrol"

    def __init__(
        self,
        base_url: str,
        *,
        key: str,
        interval_seconds: float = DEFAULT_TEXT_SELFTEST_INTERVAL_SECONDS,
        timeout_seconds: float = DEFAULT_TEXT_SELFTEST_TIMEOUT_SECONDS,
        opener: Callable[..., object] = urllib.request.urlopen,
        clock: Callable[[], float] = time.time,
    ) -> None:
        super().__init__(
            base_url,
            key=key,
            interval_seconds=interval_seconds,
            timeout_seconds=timeout_seconds,
            opener=opener,
            clock=clock,
        )


def credits_exhausted_kind(outcome: Mapping[str, object] | None) -> str:
    """自我檢查的失敗原因是不是「額度用完」。回 CREDITS_PREPAID／CREDITS_QUOTA／空字串。"""
    if not isinstance(outcome, Mapping):
        return ""
    text = " ".join(str(outcome.get(name) or "") for name in ("error", "detail"))
    if _PREPAID_DEPLETED_RE.search(text):
        return CREDITS_PREPAID
    if _QUOTA_EXHAUSTED_RE.search(text):
        return CREDITS_QUOTA
    return ""


def _selftest_alert(
    outcome: Mapping[str, object] | None,
    *,
    key: str,
    threshold: int,
    host: str,
    broken: str,
    impact: str,
) -> Alert | None:
    """自我檢查連續失敗到門檻才報。額度用完的話，第一句直接講額度用完與要做什麼。"""
    if not isinstance(outcome, Mapping) or outcome.get("ok") is True:
        return None
    failures = _number(outcome.get("consecutive_failures")) or 0
    if failures < threshold:
        return None
    fields: dict[str, object] = {"連續失敗次數": int(failures)}
    kind = credits_exhausted_kind(outcome)
    if outcome.get("error") == SELFTEST_DOOR_MISSING:
        # 門進不去不等於模型壞了（例如看門狗比主機早上線）——照實講，不要誤導成模型出事。
        summary = f"看門狗進不了{host}的自我檢查門（正在服務的版本還沒有這個門，或鑰匙不對）——這條線現在沒人巡"
    elif kind:
        summary = f"{CREDITS_HEADLINES[kind]}——{impact}"
        fields["怎麼處理"] = CREDITS_NEXT_STEP
    else:
        summary = f"{broken}——{impact}"
    for label, name in (("原因", "error"), ("細節", "detail"), ("模型", "model"), ("工具包版本", "sdk")):
        if outcome.get(name) not in (None, ""):
            fields[label] = outcome[name]
    return Alert(key, "critical", summary, fields)


def evaluate_alerts(
    result: PollResult,
    *,
    now: float | None = None,
    stale_heartbeat_seconds: float = DEFAULT_STALE_HEARTBEAT_SECONDS,
    clock_skew_threshold_seconds: float = DEFAULT_CLOCK_SKEW_THRESHOLD_SECONDS,
) -> list[Alert]:
    current = time.time() if now is None else now
    health = result.health
    metrics = result.metrics
    alerts: list[Alert] = []

    if result.health_error:
        alerts.append(Alert("health_poll_failed", "critical", "連不上總機（健康檢查失敗）——聊聊可能撥不通", {
            "錯誤訊息": result.health_error,
        }))
    if result.metrics_error:
        alerts.append(Alert("metrics_poll_failed", "critical", "讀不到總機的數字報表（監測部分失明）", {
            "錯誤訊息": result.metrics_error,
        }))

    if health is not None:
        if health.get("durable_ready") is not True or health.get("mode") != "durable":
            alerts.append(Alert("durable_not_ready", "critical", "總機派位系統沒就緒——撥打聊聊會失敗", {
                "錯誤訊息": health.get("durable_error") or "",
                "模式": health.get("mode") or "unknown",
            }))
        if health.get("ok") is not True:
            alerts.append(Alert("gateway_unhealthy", "critical", "總機回報不健康——聊聊服務有風險", {
                "回報值": health.get("ok"),
            }))

    avatar_capacity = _signal(health, metrics, "munea_avatar_capacity", "avatar_capacity")
    avatar_active = _signal(health, metrics, "munea_avatar_active", "avatar_active")
    voice_capacity = _signal(health, metrics, "munea_voice_capacity", "voice_capacity")
    voice_active = _signal(health, metrics, "munea_voice_active", "voice_active")
    queue_depth = _signal(health, metrics, "munea_call_queue_depth", "queue_depth")

    resource_names = {"avatar": "臉的席位", "voice": "聲音線路"}
    for resource, capacity in (("avatar", avatar_capacity), ("voice", voice_capacity)):
        if capacity is not None and capacity <= 0:
            alerts.append(Alert(
                f"{resource}_zero_capacity",
                "critical",
                f"{resource_names[resource]}完全歸零——所有通話都會失敗",
                {"總席位": capacity},
            ))

    if queue_depth is not None and queue_depth > 0:
        alerts.append(Alert("queue_depth_nonzero", "warning", "有客人在排隊等聊聊（正常時會自動開備援卡補位）", {
            "排隊人數": int(queue_depth),
        }))

    for resource, active, capacity in (
        ("avatar", avatar_active, avatar_capacity),
        ("voice", voice_active, voice_capacity),
    ):
        if active is None or capacity is None or capacity <= 0:
            continue
        utilization = active / capacity
        if utilization >= UTILIZATION_THRESHOLD:
            alerts.append(Alert(
                f"{resource}_utilization_high",
                "warning",
                f"{resource_names[resource]}快滿了（{int(active)}/{int(capacity)} 使用中）",
                {
                    "使用中": int(active),
                    "總席位": int(capacity),
                    "使用率%": round(utilization * 100, 1),
                },
            ))

    snapshot = health.get("snapshot") if health else None
    workers = snapshot.get("workers") if isinstance(snapshot, dict) else None
    if isinstance(workers, list):
        for index, worker in enumerate(workers):
            if not isinstance(worker, dict):
                continue
            worker_id = str(worker.get("worker_id") or f"index-{index}")
            status = str(worker.get("status") or "unknown").lower()
            terminal_statuses = {"terminated", "stopped", "exited", "disabled"}
            if status == "unhealthy":
                alerts.append(Alert(
                    f"worker_unhealthy:{worker_id}",
                    "critical",
                    f"臉機 {worker_id} 回報不健康——這台暫時接不了通話",
                    {
                        "供應商": worker.get("provider") or worker.get("kind") or "unknown",
                        "狀態": status,
                    },
                ))
            heartbeat_value = worker.get("last_heartbeat_at")
            heartbeat = _timestamp(heartbeat_value)
            # 2026-11-17：臉改在手機上畫之後，名冊裡的 on-device-face 是一個「虛擬座位」，
            # 沒有任何機器會替它回報心跳。把它當成失聯的臉機＝每次冷啟動都發一則假警報。
            provider = str(worker.get("provider") or worker.get("kind") or "").lower()
            heartbeatless = worker_id == ON_DEVICE_FACE_WORKER_ID or provider == "on-device"
            if (
                not heartbeatless
                and status not in terminal_statuses
                and heartbeat_value not in (None, "")
                and heartbeat is not None
            ):
                age = max(0.0, current - heartbeat)
                if age > stale_heartbeat_seconds:
                    alerts.append(Alert(
                        f"worker_heartbeat_stale:{worker_id}",
                        "critical",
                        f"臉機 {worker_id} 心跳斷了（可能斷線或當機）",
                        {"斷聯秒數": round(age, 1), "狀態": status},
                    ))

    # 2026-07-23 STATUS 125 defense line 2: worker_clock_checks is only ever
    # non-empty when GatewayClient was configured with a worker health key
    # (opt-in). An "error" entry (unreachable, missing server_time on an
    # older build, etc.) is a reachability signal already covered by
    # worker_unhealthy/worker_heartbeat_stale above -- only a measured skew
    # past the threshold raises a new alert here, so this never duplicates
    # those.
    for worker_id, check in (result.worker_clock_checks or {}).items():
        if not isinstance(check, dict):
            continue
        skew = _number(check.get("skew_seconds"))
        if skew is not None and abs(skew) > clock_skew_threshold_seconds:
            alerts.append(Alert(
                f"worker_clock_skew:{worker_id}",
                "critical",
                f"臉機 {worker_id} 的時鐘不準——通話證會被誤判過期、聊聊撥不通（7/23 事故同型）",
                {"時鐘差(秒)": skew, "警戒線(秒)": clock_skew_threshold_seconds},
            ))

    for alert in (
        _selftest_alert(
            result.voice_selftest,
            key="voice_live_selftest_failed",
            threshold=VOICE_SELFTEST_ALERT_AFTER_FAILURES,
            host="語音主機",
            broken="語音線接不上 Google 的即時語音",
            impact="聊聊撥得通，但寧寧不會出聲",
        ),
        _selftest_alert(
            result.text_selftest,
            key="brain_text_selftest_failed",
            threshold=TEXT_SELFTEST_ALERT_AFTER_FAILURES,
            host="大腦",
            broken="大腦叫不動 Google 的文字模型",
            impact="通話後記不住重點、機智問答出不了題",
        ),
    ):
        if alert is not None:
            alerts.append(alert)

    return alerts


class GatewayMonitor:
    def __init__(
        self,
        client: GatewayClient,
        notifier: AlertNotifier,
        *,
        stale_heartbeat_seconds: float = DEFAULT_STALE_HEARTBEAT_SECONDS,
        clock_skew_threshold_seconds: float = DEFAULT_CLOCK_SKEW_THRESHOLD_SECONDS,
        auto_retire_seconds: float = DEFAULT_AUTO_RETIRE_SECONDS,
        clock: Callable[[], float] = time.time,
        lifecycle_state_path: str | os.PathLike[str] | None = None,
        voice_selftest: "VoiceSelftestProbe | None" = None,
        text_selftest: "TextSelftestProbe | None" = None,
        stopwatch: Callable[[], float] = time.monotonic,
    ) -> None:
        self.client = client
        self.notifier = notifier
        self.voice_selftest = voice_selftest
        self.text_selftest = text_selftest
        self.stopwatch = stopwatch
        self.stale_heartbeat_seconds = stale_heartbeat_seconds
        self.clock_skew_threshold_seconds = clock_skew_threshold_seconds
        self.auto_retire_seconds = auto_retire_seconds
        self.clock = clock
        self.lifecycle_state_path = Path(lifecycle_state_path) if lifecycle_state_path else None
        self._active_alerts = self._load_lifecycle_state()

    def _load_lifecycle_state(self) -> dict[str, dict[str, object]]:
        if self.lifecycle_state_path is None:
            return {}
        try:
            raw = json.loads(self.lifecycle_state_path.read_text(encoding="utf-8"))
        except (FileNotFoundError, OSError, ValueError, TypeError):
            return {}
        if not isinstance(raw, dict):
            return {}
        return {
            str(key): dict(value)
            for key, value in raw.items()
            if isinstance(value, dict)
        }

    def _save_lifecycle_state(self) -> None:
        if self.lifecycle_state_path is None:
            return
        self.lifecycle_state_path.parent.mkdir(parents=True, exist_ok=True)
        temporary = self.lifecycle_state_path.with_suffix(
            self.lifecycle_state_path.suffix + ".tmp"
        )
        temporary.write_text(
            json.dumps(self._active_alerts, sort_keys=True, separators=(",", ":")) + "\n",
            encoding="utf-8",
        )
        os.replace(temporary, self.lifecycle_state_path)

    def run_once(self) -> dict[str, object]:
        cycle_started = self.stopwatch()
        result = self.client.poll()
        voice_check: dict[str, object] | None = None
        if self.voice_selftest is not None:
            voice_check = self.voice_selftest.check()
            result = replace(result, voice_selftest=voice_check)
        text_check: dict[str, object] | None = None
        if self.text_selftest is not None:
            if self.stopwatch() - cycle_started > TEXT_SELFTEST_SKIP_AFTER_SECONDS:
                text_check = self.text_selftest.last()  # 這一輪已經太慢：先不打，留時間把警報發出去
            else:
                text_check = self.text_selftest.check()
            result = replace(result, text_selftest=text_check)
        alerts = evaluate_alerts(
            result,
            now=self.clock(),
            stale_heartbeat_seconds=self.stale_heartbeat_seconds,
            clock_skew_threshold_seconds=self.clock_skew_threshold_seconds,
        )
        sent: list[str] = []
        suppressed: list[str] = []
        recovered: list[str] = []
        notification_errors: dict[str, str] = {}
        next_active: dict[str, dict[str, object]] = {}
        for alert in alerts:
            previous = self._active_alerts.get(alert.key) or {}
            alert_state = {
                "severity": alert.severity,
                "summary": alert.summary,
                "fields": dict(alert.fields),
                "notified": bool(previous.get("notified")),
            }
            if alert_state["notified"]:
                suppressed.append(alert.key)
                next_active[alert.key] = alert_state
                continue
            try:
                delivered = self.notifier.send(alert.key, alert.slack_message(), fields=alert.fields)
            except Exception as exc:
                notification_errors[alert.key] = str(exc)
                next_active[alert.key] = alert_state
                continue
            (sent if delivered else suppressed).append(alert.key)
            alert_state["notified"] = True
            next_active[alert.key] = alert_state

        for key in sorted(set(self._active_alerts) - set(next_active)):
            previous = self._active_alerts[key]
            if not previous.get("notified"):
                continue
            recovery_key = "recovered:" + key
            recovery_fields = dict(previous.get("fields") or {})
            try:
                delivered = self.notifier.send(
                    recovery_key,
                    f"🟢 沐寧看門狗：已恢復——{previous.get('summary') or key}",
                    fields=recovery_fields,
                )
                (recovered if delivered else suppressed).append(recovery_key)
                self.notifier.clear(key)
                self.notifier.clear(recovery_key)
            except Exception as exc:
                notification_errors[recovery_key] = str(exc)

        auto_retired, auto_retire_errors = self._auto_retire_dead_workers(result)

        self._active_alerts = next_active
        self._save_lifecycle_state()
        return {
            "alert_keys": [alert.key for alert in alerts],
            "voice_selftest": voice_check,
            "text_selftest": text_check,
            "active_alert_keys": sorted(next_active),
            "auto_retire_errors": auto_retire_errors,
            "auto_retired": auto_retired,
            "notification_errors": notification_errors,
            "recovered": recovered,
            "sent": sent,
            "suppressed": suppressed,
        }

    def _auto_retire_dead_workers(
        self, result: PollResult
    ) -> tuple[list[str], dict[str, str]]:
        """Containment behind the alarm: a worker that has been BOTH marked
        unhealthy AND heartbeat-silent longer than auto_retire_seconds is a
        corpse nobody collected (7/23-24 tw-07 flapped the alerts channel all
        night this way). Mark it terminated so routing, probing, and alerting
        all stop; announce once. Ready/healthy workers are never touched."""
        retired: list[str] = []
        errors: dict[str, str] = {}
        if self.auto_retire_seconds <= 0 or not result.health:
            return retired, errors
        snapshot = result.health.get("snapshot")
        workers = snapshot.get("workers") if isinstance(snapshot, dict) else None
        if not isinstance(workers, list):
            return retired, errors
        now_ts = self.clock()
        for worker in workers:
            if not isinstance(worker, dict):
                continue
            if str(worker.get("status") or "").lower() != "unhealthy":
                continue
            worker_id = str(worker.get("worker_id") or "")
            heartbeat = _timestamp(worker.get("last_heartbeat_at"))
            if not worker_id or heartbeat is None:
                continue
            age = now_ts - heartbeat
            if age <= self.auto_retire_seconds:
                continue
            try:
                self.client.retire_worker(worker_id)
            except Exception as exc:
                errors[worker_id] = str(exc)
                continue
            retired.append(worker_id)
            try:
                self.notifier.send(
                    "worker_auto_retired:" + worker_id,
                    f"🧹 沐寧看門狗：臉機 {worker_id} 斷聯超過 {round(age)} 秒"
                    "且早已標記不健康——已自動移出名冊、相關警報停止。"
                    "這台若要回役，重新登記即可。",
                    fields={"斷聯秒數": round(age, 1)},
                )
            except Exception:
                pass
        return retired, errors


def _positive_float(name: str, value: str) -> float:
    try:
        parsed = float(value)
    except ValueError as exc:
        raise MonitorConfigError(f"{name} must be a number") from exc
    if not math.isfinite(parsed) or parsed <= 0:
        raise MonitorConfigError(f"{name} must be positive")
    return parsed


def _env_bool(name: str) -> bool:
    return os.environ.get(name, "").strip().lower() in {"1", "true", "yes", "on"}


def build_monitor_from_env() -> tuple[GatewayMonitor, float]:
    interval = _positive_float(
        "MUNEA_GATEWAY_MONITOR_INTERVAL_SECONDS",
        os.environ.get("MUNEA_GATEWAY_MONITOR_INTERVAL_SECONDS", str(DEFAULT_INTERVAL_SECONDS)),
    )
    timeout = _positive_float(
        "MUNEA_GATEWAY_MONITOR_HTTP_TIMEOUT_SECONDS",
        os.environ.get("MUNEA_GATEWAY_MONITOR_HTTP_TIMEOUT_SECONDS", str(DEFAULT_TIMEOUT_SECONDS)),
    )
    stale = _positive_float(
        "MUNEA_GATEWAY_HEARTBEAT_STALE_SECONDS",
        os.environ.get("MUNEA_GATEWAY_HEARTBEAT_STALE_SECONDS", str(DEFAULT_STALE_HEARTBEAT_SECONDS)),
    )
    clock_skew_threshold = _positive_float(
        "MUNEA_WORKER_CLOCK_SKEW_THRESHOLD_SECONDS",
        os.environ.get(
            "MUNEA_WORKER_CLOCK_SKEW_THRESHOLD_SECONDS", str(DEFAULT_CLOCK_SKEW_THRESHOLD_SECONDS)
        ),
    )
    gateway_url = os.environ.get("MUNEA_GATEWAY_URL", "")
    notify = _env_bool("MUNEA_GATEWAY_MONITOR_NOTIFY")
    webhook_url = os.environ.get("MUNEA_SLACK_ALERT_WEBHOOK", "")
    if not gateway_url.strip():
        raise MonitorConfigError("MUNEA_GATEWAY_URL is required")
    if notify and not webhook_url.strip():
        raise MonitorConfigError("MUNEA_SLACK_ALERT_WEBHOOK is required")
    state_path = os.environ.get("MUNEA_GATEWAY_MONITOR_STATE_FILE", default_state_path()).strip()
    lifecycle_path = os.environ.get(
        "MUNEA_GATEWAY_MONITOR_LIFECYCLE_FILE",
        os.path.join(os.path.dirname(state_path), "munea-gateway-monitor-lifecycle.json"),
    ).strip()
    # STATUS 125 defense line 2: same shared client key the App and
    # scripts/voice_chain_probe.py already use (MUNEA_APP_KEY). Optional --
    # unset keeps this monitor byte-for-byte the same as before this change
    # (no worker clock probing, no new alerts).
    worker_health_key = os.environ.get("MUNEA_APP_KEY", "").strip()
    auto_retire_raw = os.environ.get(
        "MUNEA_WORKER_AUTO_RETIRE_SECONDS", str(DEFAULT_AUTO_RETIRE_SECONDS)
    ).strip()
    try:
        auto_retire_seconds = float(auto_retire_raw)
    except ValueError as exc:
        raise MonitorConfigError(
            "MUNEA_WORKER_AUTO_RETIRE_SECONDS must be a number"
        ) from exc
    client = GatewayClient(
        gateway_url,
        admin_key=os.environ.get("MUNEA_GATEWAY_ADMIN_KEY", ""),
        timeout_seconds=timeout,
        worker_health_key=worker_health_key,
    )
    voice_url = os.environ.get("MUNEA_VOICE_SELFTEST_URL", "").strip()
    voice_probe: VoiceSelftestProbe | None = None
    if voice_url:
        # 沒設網址＝不巡語音線（跟以前完全一樣）；設了網址卻沒鑰匙＝設定錯，直接講。
        voice_probe = VoiceSelftestProbe(
            voice_url,
            key=worker_health_key,
            admin_key=os.environ.get("MUNEA_GATEWAY_ADMIN_KEY", ""),
            interval_seconds=_positive_float(
                "MUNEA_VOICE_SELFTEST_INTERVAL_SECONDS",
                os.environ.get(
                    "MUNEA_VOICE_SELFTEST_INTERVAL_SECONDS",
                    str(DEFAULT_VOICE_SELFTEST_INTERVAL_SECONDS),
                ),
            ),
        )
    text_url = os.environ.get("MUNEA_TEXT_SELFTEST_URL", "").strip()
    text_probe: TextSelftestProbe | None = None
    if text_url:
        # 規矩同語音線：沒設網址＝不巡；設了網址卻沒鑰匙＝設定錯，直接講。
        text_probe = TextSelftestProbe(
            text_url,
            key=worker_health_key,
            interval_seconds=_positive_float(
                "MUNEA_TEXT_SELFTEST_INTERVAL_SECONDS",
                os.environ.get(
                    "MUNEA_TEXT_SELFTEST_INTERVAL_SECONDS",
                    str(DEFAULT_TEXT_SELFTEST_INTERVAL_SECONDS),
                ),
            ),
        )
    notifier: AlertNotifier
    if notify:
        notifier = SlackNotifier(
            webhook_url,
            timeout_seconds=timeout,
            state_path=state_path or None,
            dedup_seconds=DEDUP_SECONDS,
        )
    else:
        notifier = ObserveOnlyNotifier()
    return GatewayMonitor(
        client,
        notifier,
        stale_heartbeat_seconds=stale,
        clock_skew_threshold_seconds=clock_skew_threshold,
        auto_retire_seconds=auto_retire_seconds,
        lifecycle_state_path=lifecycle_path or None,
        voice_selftest=voice_probe,
        text_selftest=text_probe,
    ), interval


def _parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description="Observe Munea Gateway production capacity")
    parser.add_argument(
        "--once",
        action="store_true",
        help="poll once and exit (also MUNEA_GATEWAY_MONITOR_ONCE=1)",
    )
    parser.add_argument(
        "--interval",
        type=float,
        help="override MUNEA_GATEWAY_MONITOR_INTERVAL_SECONDS",
    )
    return parser


def main(argv: list[str] | None = None) -> int:
    args = _parser().parse_args(argv)
    try:
        monitor, interval = build_monitor_from_env()
        if args.interval is not None:
            interval = _positive_float("--interval", str(args.interval))
    except (MonitorConfigError, ValueError) as exc:
        print(json.dumps({"error": str(exc), "monitor": "munea-gateway"}), file=sys.stderr)
        return 2

    once = args.once or _env_bool("MUNEA_GATEWAY_MONITOR_ONCE")
    while True:
        report = monitor.run_once()
        print(json.dumps(report, sort_keys=True), flush=True)
        if once:
            return 1 if report["notification_errors"] else 0
        time.sleep(interval)


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except KeyboardInterrupt:
        raise SystemExit(130)

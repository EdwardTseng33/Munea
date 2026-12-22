"""2026-12-18 Edward 實機「莫名其妙要我去打119」：急症先問一句確認，長輩確認才建議 119、才通知家人；自傷維持立即。"""
import asyncio
import os

os.environ.setdefault("GEMINI_API_KEY", "test")

import live_voice_server as voice


class FakeSession:
    def __init__(self):
        self.sent = []

    async def send_client_content(self, turns=None, turn_complete=None):
        self.sent.append(turns.parts[0].text if turns and turns.parts else "")


def _risk(category, level="high"):
    return {
        "risk": {"level": level, "categories": [category],
                 "requiresAuditEvent": True, "requiresHumanEscalation": True},
        "responsePolicy": {"familyNotificationCandidate": True},
    }


_NONE = {"risk": {"level": "none", "categories": []}, "responsePolicy": {}}


class _Patch:
    def __init__(self, scan):
        self.scan = scan

    def __enter__(self):
        self.old = (voice.guardian_scan_text, voice.guardian_record_and_alert, voice._guardian_queue_family_notify)
        self.queued = []
        voice.guardian_scan_text = self.scan
        voice.guardian_record_and_alert = lambda *a, **k: None
        voice._guardian_queue_family_notify = lambda cid, st, pid, level, cats: self.queued.append((pid, level, list(cats)))
        return self

    def __exit__(self, *exc):
        voice.guardian_scan_text, voice.guardian_record_and_alert, voice._guardian_queue_family_notify = self.old


def _state():
    st = voice._new_call_state()
    st["memory_scope"] = "voice-elder-1"
    st["guardian_real_turn_id"] = 1
    return st


async def _watch(st, text, turn):
    await voice.guardian_watch(1, "user", text, st, FakeSession(), turn_id=turn, allow_cue=True)


def _scan_by_text(mapping):
    return lambda text: mapping.get(text, _NONE)


def test_medical_asks_first_then_denied_no_family():
    async def run():
        st = _state()
        with _Patch(_scan_by_text({"胸口悶": _risk("medical_emergency_signal")})) as p:
            await _watch(st, "胸口悶", 1)
            await _watch(st, "胸口悶", 1)          # 同一輪字幕再進來：不重問
            assert len(st["pending_cues"]) == 1
            assert "現在就打 119" not in st["pending_cues"][0]
            assert "先不要提 119" in st["pending_cues"][0]
            assert p.queued == []
            st["pending_cues"] = []
            await _watch(st, "沒有啦，我是說昨天", 2)
            assert p.queued == []
            assert st.get("guardian_medical_hold") is None
            assert st["pending_cues"] == []
            await voice._guardian_drain_on_close(1, st)
            assert p.queued == []
    asyncio.run(run())


def test_medical_affirmed_then_119_and_family():
    async def run():
        st = _state()
        with _Patch(_scan_by_text({"胸口悶": _risk("medical_emergency_signal")})) as p:
            await _watch(st, "胸口悶", 1)
            st["pending_cues"] = []
            await _watch(st, "對，很不舒服", 2)
            assert p.queued == [("elder-1", "high", ["medical_emergency_signal"])]
            assert len(st["pending_cues"]) == 1 and "現在就打 119" in st["pending_cues"][0]
    asyncio.run(run())


def test_medical_said_again_next_turn_is_urgent():
    async def run():
        st = _state()
        with _Patch(_scan_by_text({"胸口悶": _risk("medical_emergency_signal"),
                                   "還是胸口悶": _risk("medical_emergency_signal")})) as p:
            await _watch(st, "胸口悶", 1)
            st["pending_cues"] = []
            await _watch(st, "還是胸口悶", 2)
            assert len(p.queued) >= 1
            assert len(st["pending_cues"]) == 1 and "現在就打 119" in st["pending_cues"][0]
    asyncio.run(run())


def test_medical_hangup_without_reply_still_notifies():
    async def run():
        st = _state()
        with _Patch(_scan_by_text({"胸口悶": _risk("medical_emergency_signal")})) as p:
            await _watch(st, "胸口悶", 1)
            await voice._guardian_drain_on_close(1, st)
            assert p.queued == [("elder-1", "high", ["medical_emergency_signal"])]
    asyncio.run(run())


def test_medical_later_unrelated_talk_then_hangup_no_notify():
    async def run():
        st = _state()
        with _Patch(_scan_by_text({"胸口悶": _risk("medical_emergency_signal")})) as p:
            await _watch(st, "胸口悶", 1)
            await _watch(st, "今天中午吃水餃", 2)
            await voice._guardian_drain_on_close(1, st)
            assert p.queued == []
    asyncio.run(run())


def test_self_harm_stays_immediate():
    async def run():
        st = _state()
        with _Patch(_scan_by_text({"不想活": _risk("self_harm_crisis", "critical")})) as p:
            await _watch(st, "不想活", 1)
            assert p.queued == [("elder-1", "critical", ["self_harm_crisis"])]
            assert len(st["pending_cues"]) == 1 and "1925" in st["pending_cues"][0]
            assert st.get("guardian_medical_hold") is None
    asyncio.run(run())


def test_flag_off_keeps_old_behavior():
    async def run():
        st = _state()
        old = voice.GUARDIAN_MEDICAL_CONFIRM
        voice.GUARDIAN_MEDICAL_CONFIRM = False
        try:
            with _Patch(_scan_by_text({"胸口悶": _risk("medical_emergency_signal")})) as p:
                await _watch(st, "胸口悶", 1)
                assert p.queued == [("elder-1", "high", ["medical_emergency_signal"])]
                assert "現在就打 119" in st["pending_cues"][0]
        finally:
            voice.GUARDIAN_MEDICAL_CONFIRM = old
    asyncio.run(run())


def test_reply_classifier():
    c = voice._guardian_medical_classify_reply
    for t in ["對，很不舒服", "是", "有點悶", "還是很喘", "嗯，好痛", "不太舒服", "沒辦法起來"]:
        assert c(t) == "affirm", t
    for t in ["沒有啦", "不是我，是我朋友", "沒有不舒服", "還好啦", "不會痛", "好多了", "我是說昨天沒事"]:
        assert c(t) == "deny", t


def test_confirmed_emergency_still_goes_through_abuse_block():
    """確認之後照舊走「通知家人前等一下＋這通提過受暴就不通知」那一段（用真的排隊與決定流程）。"""
    async def run():
        st = _state()
        notices = []
        old = (voice.guardian_record_and_alert, voice.guardian_family_notify,
               voice.perception_engine.guardian_semantic_review, voice.perception_engine.guardian_abuse_review,
               voice.GUARDIAN_FAMILY_HOLD_S)
        voice.guardian_record_and_alert = lambda *a, **k: None
        voice.guardian_family_notify = lambda cid, pid, level, cats, **k: notices.append(pid) or True
        voice.perception_engine.guardian_semantic_review = lambda *a, **k: None
        voice.perception_engine.guardian_abuse_review = lambda *a, **k: None
        voice.GUARDIAN_FAMILY_HOLD_S = 0.2
        try:
            await _watch(st, "我胸口痛", 1)
            await _watch(st, "對，很痛，是他打我的", 2)
            await asyncio.sleep(0.5)
            await voice._guardian_drain_on_close(1, st)
        finally:
            (voice.guardian_record_and_alert, voice.guardian_family_notify,
             voice.perception_engine.guardian_semantic_review, voice.perception_engine.guardian_abuse_review,
             voice.GUARDIAN_FAMILY_HOLD_S) = old
        assert notices == []

    asyncio.run(run())


def test_confirmed_emergency_notifies_with_real_queue():
    async def run():
        st = _state()
        notices = []
        old = (voice.guardian_record_and_alert, voice.guardian_family_notify,
               voice.perception_engine.guardian_semantic_review, voice.perception_engine.guardian_abuse_review,
               voice.GUARDIAN_FAMILY_HOLD_S)
        voice.guardian_record_and_alert = lambda *a, **k: None
        voice.guardian_family_notify = lambda cid, pid, level, cats, **k: notices.append(pid) or True
        voice.perception_engine.guardian_semantic_review = lambda *a, **k: None
        voice.perception_engine.guardian_abuse_review = lambda *a, **k: None
        voice.GUARDIAN_FAMILY_HOLD_S = 0.2
        try:
            await _watch(st, "我胸口痛", 1)
            await asyncio.sleep(0.4)
            assert notices == []                     # 還沒確認，等滿也不通知
            await _watch(st, "對，很不舒服", 2)
            await asyncio.sleep(0.5)
        finally:
            (voice.guardian_record_and_alert, voice.guardian_family_notify,
             voice.perception_engine.guardian_semantic_review, voice.perception_engine.guardian_abuse_review,
             voice.GUARDIAN_FAMILY_HOLD_S) = old
        assert notices == ["elder-1"]

    asyncio.run(run())


if __name__ == "__main__":
    # 2026-12-19：這支原本沒有入口，直接 `python` 執行＝一條都沒跑卻回 0（看起來像全過）。
    # 補上入口並掛進 `npm run test:launch`，照檔內順序逐條跑，任何一條失敗就非 0 結束。
    _tests = [(n, f) for n, f in list(globals().items()) if n.startswith("test_") and callable(f)]
    for _name, _fn in _tests:
        _fn()
        print("OK  ", _name)
    assert len(_tests) >= 10, "急症確認測試少於 10 條，檢查是不是被改名或刪掉"
    print("Voice guardian medical-confirm PASS：%d 條" % len(_tests))

"""B3 驗收量測守門（2026-12-05）：一句話只量一次「講完 → 她第一聲」。

背景：11/17 真機量測 17 輪、P95 11.3 秒。查程式發現 await_first 在每次 turn_complete
都會重新舉手，但 last_voice_at 還停在他上一句——所以同一句話後面的第二段聲音
（查資料查好的答案、守護的隱藏追問、她主動的關心、打字輸入的回覆）都被當成新的一輪，
從他上一句講完起算，量出 5～15 秒，而且同一句話被算兩次。

這支釘住：
  ① 他新講一句 → 算一輪
  ② 同一句話後面第二段聲音 → 不算進 first_audio，改記 node.followup_audio
  ③ 她主動開口／打字輸入之後的第一聲 → 同上
  ④ 正式程式真的有用這個判斷，而且 followup 不送 App 的逐輪碼錶
"""
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
os.environ.setdefault("GEMINI_API_KEY", "test-key")

from live_voice_server import first_audio_followup_reason  # noqa: E402

SERVER_PY = os.path.join(os.path.dirname(os.path.abspath(__file__)), "live_voice_server.py")


def test_new_user_utterance_counts_as_a_turn():
    assert first_audio_followup_reason(105.0, measured_voice_at=100.0) is None


def test_first_turn_of_call_counts():
    assert first_audio_followup_reason(105.0) is None


def test_second_audio_for_same_utterance_is_followup():
    # 例：查資料——先「我查一下」（量過了），8 秒後答案才來。
    assert first_audio_followup_reason(105.0, measured_voice_at=105.0) == "same_user_turn"


def test_proactive_cue_after_user_voice_is_not_a_reply():
    assert first_audio_followup_reason(
        105.0, measured_voice_at=0.0, non_voice_cue_at=130.0, non_voice_cue_reason="idle_nudge",
    ) == "idle_nudge"


def test_user_speaking_after_a_nudge_counts_again():
    assert first_audio_followup_reason(
        140.0, measured_voice_at=105.0, non_voice_cue_at=130.0, non_voice_cue_reason="idle_nudge",
    ) is None


def test_no_voice_yet_keeps_old_behaviour():
    # 開場招呼：沒聽過人聲，照舊由 reply_latency_ms 標 basis=last_packet，報表本來就排除。
    assert first_audio_followup_reason(0.0, non_voice_cue_at=5.0, non_voice_cue_reason="greet") is None


def _mark_first_audio_src():
    with open(SERVER_PY, encoding="utf-8") as fh:
        src = fh.read()
    start = src.index("    async def _mark_first_audio(source):")
    end = src.index("\n    async def ", start + 10)
    return src, src[start:end]


def test_mark_first_audio_uses_the_followup_check_before_reporting():
    _, body = _mark_first_audio_src()
    check = body.index("first_audio_followup_reason(")
    followup_log = body.index('"node.followup_audio"')
    first_log = body.index('"node.first_audio"')
    app_timing = body.index('"voice_first_pcm"')
    assert check < followup_log < first_log < app_timing
    between = body[followup_log:first_log]
    assert "return" in between, "followup 要在記 first_audio、送 App 碼錶之前就返回"
    assert 'st["first_audio_voice_at"] = voice_at' in body


def test_non_voice_cues_are_tagged():
    src, _ = _mark_first_audio_src()
    for reason in ("idle_nudge", "greet", "text_input"):
        assert f'st["non_voice_cue_reason"] = "{reason}"' in src, f"{reason} 沒標成非人聲觸發"


def _report_module():
    import importlib.util
    path = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "scripts", "b3-latency-report.py")
    spec = importlib.util.spec_from_file_location("b3_latency_report", path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def test_old_host_logs_count_each_utterance_once():
    # 2026-12-30：正式語音主機還沒帶量測修正，查資料的答案跟那句同一個 turn、從那句講完起算 8 秒。
    rep = _report_module()
    lines = [
        "[diag] c7 node.first_audio latency_ms=1200 source=model basis=last_packet turn=0 after_vad_ms=None",
        "[diag] c7 node.first_audio latency_ms=900 source=lookup_cue basis=user_voice turn=1 after_vad_ms=400",
        "[diag] c7 node.first_audio latency_ms=8200 source=model basis=user_voice turn=1 after_vad_ms=7700",
        "[diag] c7 node.first_audio latency_ms=1500 source=model basis=user_voice turn=2 after_vad_ms=1000",
        "[diag] c8 node.first_audio latency_ms=1300 source=model basis=user_voice turn=1 after_vad_ms=900",
    ]
    rows = [rep.parse_line(line) for line in lines]
    raw, _ = rep.summarize(rows)
    fixed, turns = rep.summarize(rep.first_per_turn(rows))
    assert raw["turns"] == 4 and raw["max_ms"] == 8200
    assert fixed["turns"] == 3 and fixed["max_ms"] == 1500
    assert fixed["followups"] == 2
    assert [t["latency_ms"] for t in turns] == ["900", "1500", "1300"]


if __name__ == "__main__":
    # 掛在 test:launch（python 直接跑），CI 不一定有 pytest：自己跑一遍所有 test_ 函式。
    failed = 0
    for _name, _fn in sorted(globals().items()):
        if _name.startswith("test_") and callable(_fn):
            try:
                _fn()
                print(f"ok   {_name}")
            except Exception as exc:  # noqa: BLE001
                failed += 1
                print(f"FAIL {_name}: {exc!r}")
    print(f"{failed} failed")
    raise SystemExit(1 if failed else 0)

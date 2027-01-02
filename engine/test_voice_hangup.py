"""她說要掛電話就真的掛：什麼時候掛、什麼時候不准掛、App 掛不了時老實說。不連網。"""
import asyncio
import json
import os

os.environ.setdefault("GEMINI_API_KEY", "test")

import live_voice_server as voice
import voice_hangup


class App:
    """假的手機：收到 end_call 就照設定回覆"""

    def __init__(self, state, reply):
        self.state, self.reply, self.sent = state, reply, []

    async def send(self, raw):
        message = json.loads(raw)
        self.sent.append(message)
        if self.reply is not None:
            self.state["action_results"][message["id"]].set_result(self.reply)


def hang_up(reply, before=None, said=False, watching=None):
    async def scene():
        state = voice._new_call_state()
        state.update(before or {})
        app = App(state, reply)
        if watching is not None:
            voice._spawn_guardian_watch(state, watching())
        answer = await voice._voice_hang_up(1, state, app, "a1", said=said)
        for task in state["bg_tasks"]:
            task.cancel()
        assert state["action_results"] == {}
        return answer, app.sent, state
    return asyncio.run(scene())


def test_he_says_bye_and_the_phone_hangs_up():
    answer, sent, state = hang_up({"ok": True, "result": {"ok": True}})
    assert answer["status"] == "ok" and "道別" in answer["message"]
    assert sent[0]["action"] == "end_call" and "hangup_turn" in state


def test_old_app_cannot_so_she_says_so():
    answer, _, state = hang_up({"ok": False, "error": "unsupported_action"})
    assert answer["status"] == "error" and "結束" in answer["message"] and "不可以說你會掛" in answer["message"]
    assert "hangup_turn" not in state


def test_she_never_hangs_up_on_someone_in_trouble():
    for flag in ("guardian_crisis_seen", "guardian_protection_seen", "guardian_medical_hold"):
        answer, sent, _ = hang_up({"ok": True}, before={flag: {"x": 1}})
        assert sent == [] and answer["error"] == "stay_on_the_line", flag
    answer, sent, _ = hang_up({"ok": True}, before={"pending_cues": ["1925"]})
    assert sent == [] and answer["error"] == "stay_on_the_line"
    answer, sent, _ = hang_up({"ok": True}, before={"guardian_unjudged": "semantic_err"})
    assert sent == [] and "結束" in answer["message"]                 # 有一句沒判成：拿不準，請他自己按


def test_his_goodbye_is_judged_before_hanging_up():
    """「再見」還在判：等它判完；判完是真的就不掛，判太久也不掛"""
    def turns_out_real(state_box=[]):
        async def judge():
            await asyncio.sleep(0.05)
        return judge()
    answer, sent, _ = hang_up({"ok": True}, watching=turns_out_real)
    assert answer["status"] == "ok" and len(sent) == 1

    async def forever():
        await asyncio.sleep(30)
    keep, voice_hangup.JUDGE_WAIT_S = voice_hangup.JUDGE_WAIT_S, 0.05
    try:
        answer, sent, _ = hang_up({"ok": True}, watching=forever)
    finally:
        voice_hangup.JUDGE_WAIT_S = keep
    assert sent == [] and answer["error"] == "not_judged_yet"


def test_what_counts_as_a_promise():
    for hers in ("好，那我先掛囉。", "那我幫你掛電話，晚安。", "好的，我現在就把電話掛掉。", "那我先掛了，明天再聊！", "我來結束通話。"):
        assert voice_hangup.promised(hers, "好，再見"), hers
    for hers in ("好，再見，早點睡。", "要我先掛嗎？", "那我先掛了好不好？", "你掛電話之前記得喝水。", "我先掛念你一下。", "我幫你把衣服掛好。"):
        assert not voice_hangup.promised(hers, "好，再見"), hers
    for his in ("今天天氣怎麼樣", "你先不要掛，我還有話說", "先別掛，再見之前我問你", ""):
        assert not voice_hangup.promised("那我先掛囉。", his), his


def test_promise_without_the_tool_is_still_kept():
    async def scene(hers, his, **more):
        state = voice._new_call_state()
        state.update(turn_ai_text=hers, user_buf=his, **more)
        app = App(state, {"ok": True})
        voice._hang_up_as_promised(1, state, app)
        await asyncio.gather(*state["bg_tasks"])
        return app.sent
    sent = asyncio.run(scene("好，那我先掛囉，晚安。", "我要去睡了"))
    assert len(sent) == 1 and sent[0]["args"] == {"said": True}
    assert asyncio.run(scene("好，晚安。", "我要去睡了")) == []
    assert len(asyncio.run(scene("那我先掛囉。", "我要去睡了", guardian_real_turn_id=5, hangup_turn=4))) == 1   # 上次他又開口沒掛成，這輪照做
    assert asyncio.run(scene("好，那我先掛囉。", "我要去睡了", guardian_real_turn_id=4, hangup_turn=4)) == []
    # 字幕剛好已經收進整通紀錄：看最後一句他講的
    sent = asyncio.run(scene("那我先掛囉。", "", call_turns=[{"role": "user", "content": "掰掰"}, {"role": "assistant", "content": "好"}]))
    assert len(sent) == 1


def test_tool_is_offered_and_can_be_switched_off():
    names = lambda: [d.name for t in (voice.live_config().tools or []) for d in (getattr(t, "function_declarations", None) or [])]
    assert "end_call" in names()
    assert all(d.behavior for t in voice.live_config().tools for d in (t.function_declarations or []) if d.name == "end_call") or not voice._ENGINE_38_FAMILY
    os.environ["MUNEA_VOICE_HANGUP"] = "0"
    try:
        assert "end_call" not in names()
    finally:
        os.environ.pop("MUNEA_VOICE_HANGUP")


if __name__ == "__main__":
    tests = [(n, f) for n, f in sorted(globals().items()) if n.startswith("test_")]
    for name, fn in tests:
        fn()
        print("ok", name)
    print("%d 項全過" % len(tests))

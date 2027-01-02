"""她說要掛電話就真的掛：什麼時候掛、什麼時候不准掛、App 掛不了時老實說。不連網。"""
import asyncio
import json
import os

os.environ.setdefault("GEMINI_API_KEY", "test")

import live_voice_server as voice
import voice_hangup


class App:
    """假的手機：照設定回答「會不會掛」和「掛」"""

    def __init__(self, state, can=True):
        self.state, self.can, self.sent = state, can, []

    async def send(self, raw):
        message = json.loads(raw)
        assert message["type"] == "action" and message["action"] == "end_call"
        self.sent.append(message["args"])
        if self.can is not None:
            reply = {"ok": True, "result": {"ok": True}} if self.can else {"ok": False, "error": "unsupported_action"}
            self.state["action_results"][message["id"]].set_result(reply)


class Line:
    """假的語音線：記下主機塞給她的話"""

    def __init__(self):
        self.sent = []

    async def send_client_content(self, turns=None, turn_complete=None):
        self.sent.append(turns.parts[0].text)


def goodbye(his="好，再見", hers="那你早點休息，晚安。", tool=True, can=True, judge=None, state=None, rounds=()):
    """他道別 → 她叫工具（或只是嘴上說）→ 她講完。回 (她看到的結果, App 收到什麼, 主機塞給她什麼, 狀態)"""
    async def scene():
        st = voice._new_call_state()
        st.update(state or {})
        app, line, answer = App(st, can), Line(), None
        for his_words, her_words, use_tool in ((his, hers, tool),) + tuple(rounds):
            st.update(user_buf=his_words, turn_ai_text=her_words)
            if judge:
                voice._spawn_guardian_watch(st, judge(st))
            if use_tool:
                answer = await voice._voice_hang_up(1, st, app)
            voice._hang_up_after_turn(1, line, st, app)
            st.update(user_buf="", turn_ai_text="")
            await asyncio.gather(*[t for t in st["bg_tasks"] if not t.done()], return_exceptions=True)
        assert st["action_results"] == {}
        return answer, app.sent, line.sent, st
    keep, voice_hangup.JUDGE_WAIT_S = voice_hangup.JUDGE_WAIT_S, 0.3
    try:
        return asyncio.run(scene())
    finally:
        voice_hangup.JUDGE_WAIT_S = keep


PROBE, HANG = {"probe": True}, {"said": True}


def test_he_says_bye_and_the_phone_hangs_up():
    answer, app, line, _ = goodbye()
    assert answer["status"] == "ok" and "道別" in answer["message"]
    assert app == [PROBE, HANG] and line == []                     # 先問會不會掛；她道別完才真的掛


def test_old_app_cannot_so_she_says_so():
    answer, app, line, _ = goodbye(hers="你按一下結束就好，晚安。", can=False)
    assert answer["status"] == "error" and "結束" in answer["message"] and "不可以說你會掛" in answer["message"]
    assert app == [PROBE] and line == []


def test_old_app_and_she_promised_anyway():
    """舊版 App、她又沒叫工具就說要掛：老實更正一次，一通最多一次"""
    promise = ("掰掰", "那我先掛囉。", False)
    _, app, line, _ = goodbye(*promise[:2], tool=False, can=False, rounds=(promise,))
    assert app == [HANG, HANG] and len(line) == 1 and "結束" in line[0]
    _, app, line, _ = goodbye(*promise[:2], tool=False, can=False)
    assert len(line) == 1
    # 他已經又開口、或她正在講：不插話
    for busy in ({"user_turn_started_at": 1.0}, {"provider_turn_active": True}, {"guardian_closed_at": 1.0}):
        assert goodbye(*promise[:2], tool=False, can=False, state=busy)[2] == [], busy


def test_she_never_hangs_up_on_someone_in_trouble():
    for flag in ("guardian_crisis_seen", "guardian_protection_seen", "guardian_medical_hold"):
        answer, app, _, _ = goodbye(state={flag: {"x": 1}})
        assert app == [] and answer["error"] == "stay_on_the_line", flag
    answer, app, _, _ = goodbye(state={"pending_cues": ["1925"]})
    assert app == [] and answer["error"] == "stay_on_the_line"
    answer, app, _, _ = goodbye(state={"guardian_unjudged": "semantic_err"})
    assert app == [] and "結束" in answer["message"]                 # 有一句沒判成：拿不準，請他自己按


def test_his_last_words_are_judged_before_hanging_up():
    """她已經答應了，他道別那句才判出來是真的：不掛"""
    async def real(st):
        await asyncio.sleep(0.05)
        st["guardian_crisis_seen"] = True
    answer, app, line, _ = goodbye(judge=real)
    assert answer["status"] == "ok" and app == [PROBE] and line == []

    async def fine(st):
        await asyncio.sleep(0.05)
    assert goodbye(judge=fine)[1] == [PROBE, HANG]

    async def forever(st):
        await asyncio.sleep(0.8)
    _, app, line, _ = goodbye(judge=forever)                         # 判不完：拿不準，不掛，請他自己按
    assert app == [PROBE] and len(line) == 1 and "結束" in line[0]


def test_saying_goodbye_back_and_forth():
    """她道別完、他又回一句「掰掰」：不用再叫一次工具，講完照掛；他說的是別的事就繼續聊"""
    assert goodbye(rounds=(("掰掰", "掰掰。", False),))[1] == [PROBE, HANG, HANG]
    assert goodbye(rounds=(("等一下，明天會下雨嗎", "我查一下。", False),))[1] == [PROBE, HANG]
    assert goodbye(rounds=(("先不要掛，晚安之前再講個故事", "好啊。", False),))[1] == [PROBE, HANG]
    assert goodbye(tool=False, rounds=(("掰掰", "掰掰。", False),))[1] == []      # 從來沒答應過要掛：不自己掛


def test_what_counts_as_a_promise():
    for hers in ("好，那我先掛囉。", "那我幫你掛電話，晚安。", "好的，我現在就把電話掛掉。", "那我先掛了，明天再聊！", "我來結束通話。"):
        assert voice_hangup.promised(hers, "好，再見"), hers
    for hers in ("好，再見，早點睡。", "要我先掛嗎？", "那我先掛了好不好？", "你掛電話之前記得喝水。", "我先掛念你一下。", "我幫你把衣服掛好。"):
        assert not voice_hangup.promised(hers, "好，再見"), hers
    for his in ("今天天氣怎麼樣", "你先不要掛，我還有話說", "先別掛，再見之前我問你", ""):
        assert not voice_hangup.promised("那我先掛囉。", his), his


def test_promise_without_the_tool_is_still_kept():
    assert goodbye("我要去睡了", "好，那我先掛囉，晚安。", tool=False)[1] == [HANG]
    assert goodbye("我要去睡了", "好，晚安。", tool=False)[1] == []
    # 字幕剛好已經收進整通紀錄：看最後一句他講的
    turns = [{"role": "user", "content": "掰掰"}, {"role": "assistant", "content": "好"}]
    assert goodbye("", "那我先掛囉。", tool=False, state={"call_turns": turns})[1] == [HANG]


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

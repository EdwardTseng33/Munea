"""她說要掛電話就真的掛：什麼時候掛、什麼時候不准掛、App 掛不了時老實說。不連網。"""
import asyncio
import json
import os
import time

os.environ.setdefault("GEMINI_API_KEY", "test")

import live_voice_server as voice
import voice_hangup


class App:
    """假的手機：照設定回答「會不會掛」和「掛」；「取消」不用回"""

    def __init__(self, state, can=True):
        self.state, self.can, self.log = state, can, []

    async def send(self, raw):
        message = json.loads(raw)
        assert message["type"] == "action" and message["action"] == "end_call"
        self.log.append(next(iter(message["args"])))
        if "cancel" not in message["args"]:
            reply = {"ok": True, "result": {"ok": True}} if self.can else {"ok": False, "error": "unsupported_action"}
            self.state["action_results"][message["id"]].set_result(reply)


class Line:
    """假的語音線：記下主機塞給她的話"""

    def __init__(self):
        self.sent = []

    async def send_client_content(self, turns=None, turn_complete=None):
        self.sent.append(turns.parts[0].text)


class Call:
    """一通假電話，照真的順序：字幕進來 → 她叫工具 → 她講完收一輪"""

    def __init__(self, can=True, state=None):
        self.st = voice._new_call_state()
        self.st.update(state or {})
        self.app, self.line = App(self.st, can), Line()

    def hear(self, words, judge=None):
        """他的字幕到了（judge＝守護腦還在判這句）"""
        self.st["user_buf"] = (self.st["user_buf"] + words)[-200:]
        self.st["guardian_turn_text_at"] = time.monotonic()
        if judge:
            voice._spawn_guardian_watch(self.st, judge(self.st))

    async def she(self, hers="那你早點休息，晚安。", tool=True):
        answer = await voice._voice_hang_up(1, self.st, self.app) if tool else None
        self.st["turn_ai_text"] = hers
        voice._hang_up_after_turn(1, self.line, self.st, self.app)
        voice._capture_call_turns(self.st)
        self.st.update(user_buf="", ai_buf="", turn_ai_text="")
        return answer


# 測試用的短時間：比例跟正式的一樣
FAST = dict(JUDGE_WAIT_S=0.6, CAPTION_WAIT_S=0.25, CAPTION_QUIET_S=0.1, VOICE_QUIET_S=0.12, WATCH_S=2.0)


def play(scene, can=True, state=None):
    keep = {name: getattr(voice_hangup, name) for name in FAST}
    for name, value in FAST.items():
        setattr(voice_hangup, name, value)
    os.environ["MUNEA_VOICE_HANGUP"] = "1"

    async def whole():
        call = Call(can, state)
        call.answer = await scene(call)
        for task in call.st["bg_tasks"]:
            task.cancel()
        assert call.st["action_results"] == {}
        return call
    try:
        return asyncio.run(whole())
    finally:
        os.environ.pop("MUNEA_VOICE_HANGUP", None)
        for name, value in keep.items():
            setattr(voice_hangup, name, value)


def goodbye(his="好，再見", hers="那你早點休息，晚安。", tool=True, can=True, state=None, judge=None, wait=0.35):
    async def scene(call):
        if his:
            call.hear(his, judge)
        answer = await call.she(hers, tool)
        await asyncio.sleep(wait)
        return answer
    return play(scene, can, state)


def test_he_says_bye_and_the_phone_hangs_up():
    call = goodbye()
    assert call.answer["status"] == "ok" and "道別" in call.answer["message"]
    assert call.app.log == ["probe", "said"] and call.line.sent == []      # 先問會不會掛；她道別完才真的掛


def test_her_goodbye_is_finished_before_hanging_up():
    """道別那句被喊錯插話（咳嗽、電視），剩下的還等著接著講：講完才掛，不可以掛掉半句叮嚀"""
    async def scene(call):
        call.hear("好，再見")
        call.st["voice_resume"].waiting = True
        await call.she()
        await asyncio.sleep(0.3)
        before = list(call.app.log)
        call.st["voice_resume"].waiting = False
        await asyncio.sleep(0.2)
        return before
    call = play(scene)
    assert call.answer == ["probe"] and call.app.log == ["probe", "said"]


def test_old_app_cannot_so_she_says_so():
    call = goodbye(hers="你按一下結束就好，晚安。", can=False)
    assert call.answer["status"] == "error" and "結束" in call.answer["message"] and "不可以說你會掛" in call.answer["message"]
    assert call.app.log == ["probe"] and call.line.sent == []


def test_old_app_and_she_promised_anyway():
    """舊版 App、她又沒叫工具就說要掛：老實更正一次，一通最多一次"""
    async def twice(call):
        for _ in range(2):
            call.hear("掰掰")
            await call.she("那我先掛囉。", tool=False)
            await asyncio.sleep(0.3)
    call = play(twice, can=False)
    assert call.app.log == ["said", "said"] and len(call.line.sent) == 1 and "結束" in call.line.sent[0]


def test_she_never_hangs_up_on_someone_in_trouble():
    for flag in ("guardian_crisis_seen", "guardian_protection_seen", "guardian_medical_hold"):
        call = goodbye(state={flag: {"x": 1}})
        assert call.app.log == [] and call.answer["error"] == "stay_on_the_line", flag
    call = goodbye(state={"pending_cues": ["1925"]})
    assert call.app.log == [] and call.answer["error"] == "stay_on_the_line"
    call = goodbye(state={"guardian_unjudged": "semantic_err"})
    assert call.app.log == [] and "結束" in call.answer["message"]          # 有一句沒判成：拿不準，請他自己按


async def real(st):
    await asyncio.sleep(0.15)
    st["guardian_crisis_seen"] = True


def test_his_last_words_are_judged_before_hanging_up():
    """她已經答應了，他道別那句才判出來是真的：不掛"""
    call = goodbye(judge=real)
    assert call.answer["status"] == "ok" and call.app.log == ["probe"] and call.line.sent == []

    async def fine(st):
        await asyncio.sleep(0.05)
    assert goodbye(judge=fine).app.log == ["probe", "said"]

    async def forever(st):
        await asyncio.sleep(5)
    call = goodbye(judge=forever, wait=1.0)                                # 判不完：拿不準，不掛，請他自己按
    assert call.app.log == ["probe"] and len(call.line.sent) == 1 and "結束" in call.line.sent[0]


def late(words, judge=None, after=0.15, wait=0.6, **state):
    """她道別完了，他那句的字幕才到"""
    async def scene(call):
        await call.she()
        await asyncio.sleep(after)
        for piece in words:
            call.hear(piece, judge)
            await asyncio.sleep(0.04)
        await asyncio.sleep(wait)
    return play(scene, state=state)


def test_late_captions_are_waited_for():
    """字幕比她的道別還晚到：沒看到他說什麼以前，不掛"""
    assert late(["我不想活了"], real).app.log == ["probe"]
    assert late(["我想去", "老伴那邊了"]).app.log == ["probe"]                 # 看不出是在道別：不掛
    assert late(["好", "，再見"]).app.log == ["probe", "said"]
    call = late([], wait=1.0)                                               # 一直沒有字幕：不掛，請他自己按
    assert call.app.log == ["probe"] and len(call.line.sent) == 1


def test_an_old_goodbye_is_never_used_again():
    """上一輪的「掰掰」不能拿來用：他這一輪說的是別的，字幕還沒到"""
    async def scene(call):
        call.hear("掰掰")
        await call.she()
        await asyncio.sleep(0.2)
        await call.she("我在，你慢慢說。", tool=False)
        await asyncio.sleep(0.15)
        call.hear("其實我真的不想撐了", real)
        await asyncio.sleep(0.8)
    log = play(scene).app.log
    assert log == ["probe", "said", "cancel"], log


def test_he_changes_the_subject_while_we_wait():
    async def slow(st):
        await asyncio.sleep(0.3)

    async def scene(call):
        call.hear("好，再見", slow)
        await call.she()
        await asyncio.sleep(0.05)
        call.hear("啊對了，我兒子都不接我電話")
        await asyncio.sleep(0.8)
    call = play(scene)
    assert call.app.log == ["probe"] and call.line.sent == []


def after_sent(change, wait=0.5):
    """已經叫 App 掛了（App 還在等她放完），情況變了"""
    async def scene(call):
        call.hear("好，再見")
        await call.she()
        await asyncio.sleep(0.15)
        assert call.app.log == ["probe", "said"]
        change(call)
        await asyncio.sleep(wait)
    return play(scene)


def test_hanging_up_can_be_taken_back():
    assert after_sent(lambda c: c.hear("等一下，我還有話說")).app.log[2:] == ["cancel"]
    assert after_sent(lambda c: c.st.update(guardian_crisis_seen=True)).app.log[2:] == ["cancel"]
    assert after_sent(lambda c: c.st.update(provider_turn_active=True)).app.log[2:] == ["cancel"]
    # 他出了聲、字幕還沒到：先收回來；後來什麼都沒有＝雜音，再掛
    assert after_sent(lambda c: c.st.update(last_voice_at=time.monotonic()), wait=0.15).app.log[2:] == ["cancel"]
    assert after_sent(lambda c: c.st.update(last_voice_at=time.monotonic())).app.log[2:] == ["cancel", "said"]
    # 他只是回一聲「掰掰」：照掛
    assert after_sent(lambda c: c.hear("掰掰")).app.log[2:] == []


def test_saying_goodbye_back_and_forth():
    """她道別完、他又回一句「掰掰」，她也回：不用再叫一次工具，照掛；他說的是別的就繼續聊"""
    def rounds(his, hers, tool=True):
        async def scene(call):
            call.hear("好，再見")
            await call.she(tool=tool)
            await asyncio.sleep(0.15)
            call.hear(his)
            await call.she(hers, tool=False)
            await asyncio.sleep(0.3)
        return [x for x in play(scene).app.log if x != "cancel"]
    assert rounds("掰掰", "掰掰。") == ["probe", "said", "said"]
    for his in ("等一下，明天會下雨嗎", "先不要掛，晚安之前再講個故事", "幫我跟女兒說再見", "講個晚安故事"):
        assert rounds(his, "好啊。") == ["probe", "said"], his
    assert rounds("掰掰", "掰掰。", tool=False) == []                        # 從來沒答應過要掛：不自己掛


def test_what_counts_as_a_promise():
    for hers in ("好，那我先掛囉。", "那我幫你掛電話，晚安。", "好的，我現在就把電話掛掉。", "那我先掛了，明天再聊！", "我來結束通話。"):
        assert voice_hangup.promised(hers, "好，再見"), hers
    for hers in ("好，再見，早點睡。", "要我先掛嗎？", "那我先掛了好不好？", "你掛電話之前記得喝水。", "我先掛念你一下。", "我幫你把衣服掛好。"):
        assert not voice_hangup.promised(hers, "好，再見"), hers
    for his in ("今天天氣怎麼樣", "你先不要掛，我還有話說", "先別掛，再見之前我問你", ""):
        assert not voice_hangup.promised("那我先掛囉。", his), his


def test_promise_without_the_tool_is_still_kept():
    assert goodbye("我要去睡了", "好，那我先掛囉，晚安。", tool=False).app.log == ["said"]
    assert goodbye("我要去睡了", "好，晚安。", tool=False).app.log == []


def test_tool_is_offered_only_when_switched_on():
    """真機驗過以前預設關"""
    names = lambda: [d.name for t in (voice.live_config().tools or []) for d in (getattr(t, "function_declarations", None) or [])]
    os.environ.pop("MUNEA_VOICE_HANGUP", None)
    assert "end_call" not in names()
    os.environ["MUNEA_VOICE_HANGUP"] = "1"
    try:
        assert "end_call" in names()
    finally:
        os.environ.pop("MUNEA_VOICE_HANGUP")


def test_a_reminder_that_fails_to_send_is_kept():
    """送安全提醒時剛好換線：放回去，下一個空檔再送"""
    class Dead:
        async def send_client_content(self, **k):
            raise ConnectionError("closed")

    async def scene(call):
        call.st["pending_cues"] = ["請打 1925"]
        await voice.guardian_flush_pending_cue(1, Dead(), call.st)
    assert play(scene).st["pending_cues"] == ["請打 1925"]


if __name__ == "__main__":
    tests = [(n, f) for n, f in sorted(globals().items()) if n.startswith("test_")]
    for name, fn in tests:
        fn()
        print("ok", name)
    print("%d 項全過" % len(tests))

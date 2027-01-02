"""她說要掛電話，就真的掛（2027-01-02 Edward 真機：「他說他會掛掉電話結果也沒掛」）。

她以前沒有掛電話的能力，卻會答應。現在兩條路都收得到：
① 他說要掛／道別 → 她叫 end_call，App 等她把道別講完才掛，跟他自己按「結束」走同一條路。
② 她嘴上說了「那我先掛囉」卻忘了叫工具 → 這一輪講完由主機補叫。要他這一輪真的有道別，兩邊都成立才算。

這通亮過危機燈、或還有話沒判完，就不准掛：人要留在線上。
舊版 App 不會掛，會回「不支援」——她就老實說，請他自己按畫面上的「結束」。關掉：MUNEA_VOICE_HANGUP=0
"""
import os
import re

TOOL_NAME = "end_call"
JUDGE_WAIT_S = 3.0      # 他道別那句還在做安全判讀：最多等這麼久

DESCRIPTION = (
    "掛掉這通電話。他明確說要掛、要結束，或已經在跟你道別（「再見」「先這樣」「我要去忙了」）時呼叫；"
    "呼叫成功後講一句短短的道別，講完電話就會掛掉。"
    "他只是停下來想、換話題、身體不舒服、心情很低，或你不確定他是不是要掛，都不要呼叫。"
    "沒有呼叫成功以前，不可以說「我幫你掛」「我先掛了」。"
)
OK_MESSAGE = "可以掛了。現在講一句短短的道別就好，不要再問問題；你講完電話會自己掛掉。"
STAY_MESSAGE = "先不要掛。他剛剛講的話要有人陪著，留在線上，慢慢聽他說。他堅持要掛，就請他自己按畫面上的「結束」。不要說你會掛電話。"
UNSUPPORTED_MESSAGE = "你掛不了這通電話。老實說，請他按一下畫面上的「結束」就好。不可以說你會掛或已經掛了。"

_SHE_SAYS = re.compile(r"我(?:這邊|現在|就|先|來|幫[你您妳]|把)*(?:把?(?:電話|通話))?(?:掛(?:斷|掉|電話|了|囉|喔|啦|上)|結束(?:通話|電話|這通))")
_HE_SAYS = re.compile(r"再見|掰|拜拜|bye|晚安|掛(?:電話|斷|掉|了|吧)|(?:先|就)這樣|聊到這|結束(?:通話|電話)|(?:要|先)去(?:睡|忙)|不聊了|下次再聊", re.I)
_NOT_NOW = re.compile(r"不要掛|別掛|先別|不用掛|不想掛|等一下再掛|還沒要掛")


def enabled():
    return os.environ.get("MUNEA_VOICE_HANGUP", "1").strip() != "0"


def tool(types):
    return types.Tool(function_declarations=[types.FunctionDeclaration(
        name=TOOL_NAME, description=DESCRIPTION,
        parameters=types.Schema(type=types.Type.OBJECT, properties={}))])


def blocked(st):
    """不由她掛的兩種情形，回要給她看的結果；可以掛回 None。
    這通有過危機燈、正在確認急症＝留在線上陪他；有話還沒判完、沒判成＝拿不準，請他自己按「結束」。"""
    if (st.get("guardian_crisis_seen") or st.get("guardian_protection_seen") or st.get("guardian_medical_hold")
            or st.get("pending_cues")):
        return {"status": "error", "error": "stay_on_the_line", "message": STAY_MESSAGE, "retryable": False}
    if st.get("guardian_unjudged") or any(not task.done() for task in list(st.get("guardian_watch_tasks") or ())):
        return answer({"ok": False, "error": "not_judged_yet"})
    return None


def promised(her_words, his_words):
    """她這一輪說了要掛（問句不算），他這一輪也真的在道別、沒有說先別掛。"""
    if not _HE_SAYS.search(his_words or "") or _NOT_NOW.search(his_words or ""):
        return False
    for sentence in re.findall(r"[^。！？!?\n]+[。！？!?]?", her_words or ""):
        if sentence[-1] not in "？?" and not re.search(r"(?:嗎|好不好|可以嗎)[。！!]?$", sentence) and _SHE_SAYS.search(sentence):
            return True
    return False


def answer(app_result):
    """App 的回覆 → 給她看的結果。app_result＝None 代表等不到。"""
    if app_result and app_result.get("ok"):
        return {"status": "ok", "message": OK_MESSAGE, "retryable": False}
    error = str((app_result or {}).get("error") or "app_timeout")[:60]
    return {"status": "error", "error": error, "message": UNSUPPORTED_MESSAGE, "retryable": False}

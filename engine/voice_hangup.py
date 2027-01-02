"""她說要掛電話，就真的掛（2027-01-02 Edward 真機：「他說他會掛掉電話結果也沒掛」）。

她以前沒有掛電話的能力，卻會答應。現在分兩步：
① 他說要掛／道別 → 她叫 end_call → 主機問 App 會不會掛。會＝她講一句道別；不會（舊版 App）＝老實請他按「結束」。
② 她這一輪講完 → 等他最後那句的安全判讀判完、沒有危機 → 才叫 App 掛。App 等喇叭放完、安靜一下再掛；他又開口就不掛。
③ 叫了之後主機還是一路盯著：他出聲、他講了別的、她又開口、亮了危機燈 → 立刻叫 App 取消。
她嘴上說了「那我先掛囉」卻忘了叫工具：要他也真的有道別，一樣走第 ② 步。

只看「這一輪」他說的話；字幕還沒到就等，等不到＝拿不準，不掛，請他自己按（信任關卡 2027-01-02：字幕晚到的
往往就是最後那句真的）。這通亮過危機燈就不准掛，人要留在線上。
真機驗過以前預設關；打開：MUNEA_VOICE_HANGUP=1
"""
import os
import re

TOOL_NAME = "end_call"
JUDGE_WAIT_S = 6.0      # 她道別完，等他最後那句的字幕和安全判讀：最多這麼久
CAPTION_WAIT_S = 2.5    # 他出過聲：字幕最多晚這麼久到，沒到就當作是雜音
CAPTION_QUIET_S = 1.0   # 字幕一段一段來：停了這麼久才算講完
VOICE_QUIET_S = 1.2     # 主機這麼久沒聽到人聲才算安靜
WATCH_S = 20.0          # 叫 App 掛了之後盯著的時間（App 那邊也是 20 秒放棄）
AGAIN_S = 30.0          # 互道再見：答應掛之後這段時間內，他又回一句「掰掰」，講完照掛

DESCRIPTION = (
    "掛掉這通電話。他明確說要掛、要結束，或已經在跟你道別（「再見」「先這樣」「我要去忙了」）時呼叫；"
    "呼叫成功後講一句短短的道別，講完電話就會掛掉。"
    "他只是停下來想、換話題、身體不舒服、心情很低，或你不確定他是不是要掛，都不要呼叫。"
    "沒有呼叫成功以前，不可以說「我幫你掛」「我先掛了」。"
)
OK_MESSAGE = "可以掛了。現在講一句短短的道別就好，不要再問問題；你講完電話會自己掛掉。"
STAY_MESSAGE = "先不要掛。他剛剛講的話要有人陪著，留在線上，慢慢聽他說。他堅持要掛，就請他自己按畫面上的「結束」。不要說你會掛電話。"
CANNOT_CUE = (
    "（系統提示，不要唸出來：你剛剛說要掛電話，但這通你掛不了。用一句話老實說，"
    "請他按一下畫面上的「結束」就好；不要道歉很久、不要再問問題。）"
)
UNSUPPORTED_MESSAGE = "你掛不了這通電話。老實說，請他按一下畫面上的「結束」就好。不可以說你會掛或已經掛了。"

_SHE_SAYS = re.compile(r"我(?:這邊|現在|就|先|來|幫[你您妳]|把)*(?:把?(?:電話|通話))?(?:掛(?:斷|掉|電話|了|囉|喔|啦|上)|結束(?:通話|電話|這通))")
_HE_SAYS = re.compile(r"再見|掰|拜拜|bye|晚安|掛(?:電話|斷|掉|了|吧)|(?:先|就)這樣|聊到這|結束(?:通話|電話)|(?:要|先)去(?:睡|忙)|不聊了|下次再聊", re.I)
_PLEASANTRY = re.compile(
    r"再見|掰|拜拜|bye|晚安|午安|早點(?:睡|休息)|(?:先|就)這樣|聊到這|下次再聊|明天見|謝謝|寧寧|那|好|嗯|喔|哦|啊|啦|囉|了|你|妳|也|吧|[\s，。！、～~!,.]", re.I)
_NOT_NOW = re.compile(r"不要掛|別掛|先別|不用掛|不想掛|等一下再掛|還沒要掛")


def enabled():
    return os.environ.get("MUNEA_VOICE_HANGUP", "0").strip() == "1"


def tool(types):
    return types.Tool(function_declarations=[types.FunctionDeclaration(
        name=TOOL_NAME, description=DESCRIPTION,
        parameters=types.Schema(type=types.Type.OBJECT, properties={}))])


def blocked(st):
    """不由她掛的兩種情形，回要給她看的結果；可以掛回 None。
    這通有過危機燈、正在確認急症＝留在線上陪他；有話沒判成＝拿不準，請他自己按「結束」。"""
    if (st.get("guardian_crisis_seen") or st.get("guardian_protection_seen") or st.get("guardian_medical_hold")
            or st.get("pending_cues")):
        return {"status": "error", "error": "stay_on_the_line", "message": STAY_MESSAGE, "retryable": False}
    if st.get("guardian_unjudged"):
        return answer({"ok": False, "error": "not_judged"})
    return None


def still_judging(st):
    return any(not task.done() for task in list(st.get("guardian_watch_tasks") or ()))


def only_goodbye(his_words):
    """他這句只是回一聲再見：把道別的字和客氣話拿掉，幾乎沒有剩。「幫我跟女兒說再見」「講個晚安故事」都不算。"""
    words = str(his_words or "").strip()
    return bool(_HE_SAYS.search(words) and not _NOT_NOW.search(words) and len(_PLEASANTRY.sub("", words)) <= 1)


def leaving(his_words):
    """字幕晚到的那句：看得出是在道別、要走，才算數。"""
    words = str(his_words or "")
    return bool(_HE_SAYS.search(words) and not _NOT_NOW.search(words) and not re.search(r"[？?]|嗎", words))


def says_hang_up(her_words):
    """她這一輪有沒有說要掛（問句不算）。"""
    for sentence in re.findall(r"[^。！？!?\n]+[。！？!?]?", her_words or ""):
        if sentence[-1] not in "？?" and not re.search(r"(?:嗎|好不好|可以嗎)[。！!]?$", sentence) and _SHE_SAYS.search(sentence):
            return True
    return False


def promised(her_words, his_words):
    """她這一輪說了要掛，他這一輪也真的在道別、沒有說先別掛。"""
    return bool(_HE_SAYS.search(his_words or "") and not _NOT_NOW.search(his_words or "") and says_hang_up(her_words))


def answer(app_result):
    """App 的回覆 → 給她看的結果。app_result＝None 代表等不到。"""
    if app_result and app_result.get("ok"):
        return {"status": "ok", "message": OK_MESSAGE, "retryable": False}
    error = str((app_result or {}).get("error") or "app_timeout")[:60]
    return {"status": "error", "error": error, "message": UNSUPPORTED_MESSAGE, "retryable": False}

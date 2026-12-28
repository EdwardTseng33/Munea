"""她要設吃藥提醒時，送去 App 之前先對一次「他說的話」。App 排不出來的吃法不存。

App（1.0.80 以前）的吃藥提醒只會每天響，或響滿 7、14、30、90 天就停。別的吃法存進去都會變成每天響。
2026-12-28 考題（正式線同一個語音模型）：「每個禮拜一吃骨質疏鬆的藥」4 次有 3 次存成每天，
嘴上還說「每個禮拜一會提醒你」。一週一次的藥天天吃會傷身。

她傳來的「長期」本身就是錯的，所以看他說的那句話，不能只看她填的 days。
他那句話的逐字稿晚到就等一下（after_transcript），等不到就不存。聽起來可能不是每天、又認不準的，不存、先問一句。
"""
import asyncio
import re
import time
import unicodedata

_NUM = "一二兩两三四五六七八九十"
_WEEK = r"(?:星期|禮拜|礼拜|週|周)"
_WDAY = "一二三四五六日天"
_TIMES = r"[一二兩两三四五六1-6]\s*次"
_DOSE = r"[一二兩两三四1-4]\s*[次顆颗粒錠锭片包針针支]"
_TAKE = r"(?:服用|吃|喝|用|點|打|擦|抹|服)"
_EN_WDAY = r"\b(?:mon|tues|wednes|thurs|fri|satur|sun)day"
_NOT_DAILY_RE = re.compile(
    r"隔\s*(?:[一兩两二三四五六七八九十]{1,2}|\d{1,2})?\s*[個个]?\s*(?:[天日]|" + _WEEK + r"|月)|每\s*隔|每\s*(?!1\s*[天日])(?:[兩两二三四五六七八九十][一二三四五六七八九十]?|\d{1,2})\s*[個个]?\s*(?:[天日]|" + _WEEK + r"|月)"
    r"|(?<![吃用喝續续])(?:[兩两二三四五六七八九十]|[2-9]|1\d)\s*[天日]\s*(?:才|只|要)?\s*" + _TAKE + r"?\s*[一1]\s*[次顆颗粒]"
    r"|" + _TAKE + r"\s*[一二兩两三四五]\s*[天日]?\s*[休停]\s*[一二兩两三四五]"
    r"|(?<![0-9一二三四五六七八九十])(?:一三五|二四六|一四|二五|三六)\s*(?:早上|晚上|早|晚|才|要)?\s*" + _TAKE + r"|初[一二三四五六七八九十]|(?<!上個)(?<!上个)月\s*(?:初|中|底|尾)|(?<![禮礼])拜[一二三四五六日](?![下拜個])"
    r"|每\s*[個个]?\s*(?:" + _WEEK + r"|月)"
    r"|[一兩两二三四1-4]\s*[個个]?\s*(?:" + _WEEK + r"|月)\s*(?:只|才|要)?\s*" + _TAKE + r"?\s*" + _DOSE +
    r"|" + _WEEK + r"(?!天天)[" + _WDAY + r"]\s*[、和跟及到至,，]?\s*(?!一大?早)(?:" + _WEEK + r"?[" + _WDAY + r"](?![點点次個个]))"
    r"|(?:週末|周末|平日|假日)\s*(?:才|要|都|再)?\s*(?:吃|用|點|擦|提醒)"
    r"|每\s*[雙双]\s*[週周月]|every\s+other\s+(?:day|week|month)|every\s+(?:two|three|four|five|six|seven|ten|\d+)\s+(?:day|week|month)s|\bweekly\b|\bmonthly\b"
    r"|(?:every|once\s+a|twice\s+a|times\s+a)\s+(?:week|month|(?:mon|tues|wednes|thurs|fri|satur|sun)day)"
    r"|" + _EN_WDAY + r"s\b|隔日|日\s*(?:おき|ごと)|(?<!曜)日に\s*[一1]\s*(?:回|度|錠)|毎\s*(?:週|月)|週に", re.I)
_DAILY_RE = re.compile(r"每\s*一?\s*[天日晚早餐]|天天|三餐|早晚|長期|长期|every\s*(?:day|night|morning)|daily|毎(?:日|晩|朝|食)", re.I)
_ABOUT_MEDICINE_RE = re.compile(r"吃|藥|药|服用|擦|針|胰島素|眼藥|點|提醒|鬧鐘|take|pill|medic|remind|飲|薬", re.I)
_OTHER_ACTIVITY_RE = re.compile(r"回診|看醫生|門診|復健|洗腎|運動|爬山|散步|游泳|上課|聚餐|去|回家|洗頭|買菜|唱歌|跳舞|打牌|看(?:孫|兒|女)|hospital|doctor|go\b|walk|病院", re.I)

_FETCH_RE = re.compile(r"(?:領|拿|買|买|開|配|领)\s*(?:藥|药|處方箋)")
_EVERY_DAY_ANYWAY_RE = re.compile(_WEEK + r"\s*(?:七|7)\s*天|(?:週末|周末|假日|平日)[^，。]{0,3}(?:也|都|一樣)")
_OTHER_DAYS_NO_RE = re.compile(r"(?:其他|其它|別)\s*[天日][^，。]{0,3}(?:不用|不要|不吃|不必)")
# 他改口了：只看改口以後那段。「不是」後面要停頓才算，「不是每天」不算
_CHANGED_MIND_RE = re.compile(r"(?:不是|不對|不对)\s*[啦啊喔欸]?\s*[，,。]|(?:改成|改為|改为|應該是|应该是|說錯了?|说错了?|更正)", re.I)
# 聽起來跟「不是每天」有關、但上面沒認出來的字眼：不猜，先問他是不是每天
_MAYBE_NOT_DAILY_RE = re.compile(
    r"隔|休|輪流|交替|偶爾|有時|需要時|不舒服|痛的時候|" + _WEEK + r"|[個个]月|月\s*[初中底尾]|初[一二三四五六七八九十]"
    r"|(?:\d{1,2}|[" + _NUM + r"]{1,3})\s*[號号]|(?<![每第這这那前過过了" + _NUM + r"\d])(?:[二兩两三四五六七八九十]|\d{1,3})\s*天(?!\s*[了前都沒没])"
    r"|week|month|other\s+day|\d\s+days|when\s+needed|曜日|おき|ごと|週", re.I)
_NAMED_MEDICINE_RE = re.compile(r"[\u4e00-\u9fff]{2}(?<![吃的個个顆颗種种後后前我你他服用新這这那些開开拿領领買买擦抹])(?:藥|药|錠|膠囊|胶囊)|[\u4e00-\u9fff]{2}的[藥药]|魚油|鱼油|維他命|维他命|鈣片|钙片|益生菌|葉酸|叶酸")

_COUNT = r"(半|\d{1,3}|[" + _NUM + r"]{1,3})\s*[個个]?\s*(?:半\s*)?(天|日|" + _WEEK + r"|月|年)"
_DURATION_RES = [re.compile(p) for p in (
    r"(?:連續|连续|連|持續|持续|吃|用|點|擦|服|只?要|是|改成?|算|提醒我?|總共|共|為期|療程|疗程|開|拿)\s*(?:藥|药)?\s*(?:到|個|个|了?滿)?\s*" + _COUNT + r"(?!\s*(?:了|前|" + _TIMES + r"))",
    r"(?<![這这前過过近隔每第])" + _COUNT + r"\s*(?:份|的量|就好|就停|而已|為止|的[^，。,.]{0,6}[藥药])",
)]
_DURATION_EN_RE = re.compile(r"(?:for|just|only|after)\s+(?:just\s+|only\s+|about\s+|the\s+next\s+|a\s+total\s+of\s+)*(\d{1,3}|a|one|two|three|four|five|six|seven|eight|nine|ten|fourteen|thirty|ninety)\s+(day|week|month)s?", re.I)
_DURATION_JA_RE = re.compile(r"(\d{1,3}|[" + _NUM + r"]{1,3})\s*(日|週|[かカヶヵ]月)間")
_UNTIL_RE = re.compile(r"(?:吃|提醒我?)\s*到\s*(?:這|这|下|本)?\s*[個个]?\s*(?:" + _WEEK + r"|月|明天|後天|后天|\d)|until\s+(?:next|mon|tue|wed|thu|fri|sat|sun|tomorrow)", re.I)
_ONCE_RE = re.compile(
    r"(?:只|就|僅)\s*(?:要|需要)?\s*(?:吃|用|提醒|響|設)?\s*我?\s*(?:這|这|那|明天|今天)?\s*[一1]\s*次|(?:這|这|那)\s*[一1]?\s*次\s*(?:就好|而已|就可以)|(?:這|这|那)\s*[一1]\s*次|(?:就|只有|只要|只吃|只)\s*(?:那|這|这)\s*[一1]?\s*天"
    r"|那天\s*(?:才|只)|(?:其他|其它|別)\s*天[^，。]{0,3}(?:不用|不要|不吃)"
    r"|今[天日][^，。]{0,12}(?<!各)[一1]\s*次|單次|单次|一次性|曜日に\s*[一1]\s*(?:回|度)|\bonce\b(?!\s*(?:a|per|every|daily|in|each)\b)|one\s+time\s+only|(?:一|1)\s*(?:回|度)\s*(?:だけ|きり)|だけ[^。]{0,16}(?:一|1)\s*(?:回|度)", re.I)
_ONE_DATE = (r"(?:大?後天|大?后天|明[天早晚日]|今晚|今天\s*(?:晚上|下午|中午|傍晚)|(?<![上每])(?<!上[個个])(?:這|这|下)?\s*[個个]?\s*" + _WEEK + r"(?!天天)[" + _WDAY + r"]"
             r"|(?:\d{1,2}|[" + _NUM + r"]{1,3}|這個|下個|这个|下个|本|這|这|下)\s*月\s*(?:\d{1,2}|[" + _NUM + r"]{1,3})\s*[日號号])")
_ONE_DATE_RE = re.compile(_ONE_DATE + r"[^，。,.！!？?；;]{0,16}(?:吃|提醒|服|擦|點眼|叫我)"
                          r"|(?:tomorrow|(?:this|next|on|coming)\s+" + _EN_WDAY + r"\b)[^,.?!]{0,30}(?:take|remind)"
                          r"|(?:take|remind|medicine|pill)[^,.?!]{0,60}(?:tomorrow|(?:this|next|on|coming)\s+" + _EN_WDAY + r"\b)"
                          r"|(?:明日|明後日|今夜)[^。、から]{0,20}(?:飲|薬|教えて)", re.I)
_THAT_DAY_RE = re.compile(_ONE_DATE + r".{0,14}那\s*一?\s*[天次](?!\s*(?:開始|开始|起))")
_ONE_DOSE_ON_RE = re.compile(_ONE_DATE + r"[^，。]{0,12}(?:(?<!一次)[一1]\s*[次顆颗粒][^，。]{0,3}(?:就好|就夠|而已|$))")
_NOT_THAT_LONG_RE = re.compile(r"(?:不用|不要|不必|不是)\s*(?:吃|用)?\s*(?:到|滿)?\s*" + _COUNT)
_NOT_EVERY_DAY_RE = re.compile(r"(?:不用|不是|不要|不必|不能|不可以|別|没有|沒有?)\s*(?:是|要|吃|設定?|提醒)?\s*(?:每[天日]|天天|長期|长期)|not\s+(?:every\s*day|daily)|毎日\s*(?:じゃ|では?)\s*な", re.I)
_FROM_THEN_ON_RE = re.compile(r"開始|开始|起|以後|以后|之後|之后|start|from|から", re.I)
_PER_DAY_RE = re.compile(r"(?<![後后第隔])[一1]\s*[天日]\s*(?:要|都|得)?\s*(?:吃|喝|用|點|擦)?\s*[一二兩两三四五六1-6]\s*[次顆颗粒包錠回]|各\s*[一1]\s*[次顆颗粒]|a\s+day", re.I)
_CLAUSE_RE = re.compile(r"[，。！？,!?；;、]|\.\s|對了|对了|順便|顺便|然後|然后|喔|啊|by the way|ちなみに", re.I)

_EN_NUM = {"a": 1, "one": 1, "two": 2, "three": 3, "four": 4, "five": 5, "six": 6, "seven": 7, "eight": 8, "nine": 9, "ten": 10, "fourteen": 14, "thirty": 30, "ninety": 90}
_APP_DAYS = (7, 14, 30, 90)

_ASK_ELSEWHERE = "請他先自己記在手機行事曆或請家人提醒，吃法有疑問就照藥袋上寫的、或問藥師。"
_NEVER = "不可以建議他改成每天，也不可以說已經設好。"
MESSAGES = {
    "medication_confirm_daily": (
        "這個提醒還沒有設：他說的吃法聽起來不一定是每天，App 只會每天提醒。先問他是不是每天都要吃；"
        "他親口說每天，才可以再設。這一輪不要自己重試，不可以說已經設好了。"),
    "medication_not_heard": (
        "他剛才那句話沒有聽清楚，所以這個提醒還沒有設。老實跟他說還沒設好，請他再說一次：哪一種藥、什麼時候吃、是不是每天吃。聽到他再說一次之後才可以再設，這一輪不要自己重試。"
        "不可以說已經設好了。"),
    "medication_not_daily": (
        "沒有存：他說的不是每天吃（隔天、每週、每月或指定星期幾），App 排不出來，存了會變成每天響、可能多吃藥。"
        "老實告訴他這個現在設不了。" + _ASK_ELSEWHERE + _NEVER),
    "medication_once_unsupported": (
        "沒有存：他只要某一天或只吃一次，App 設不了，存了會變成每天響。老實告訴他這個現在設不了。" + _ASK_ELSEWHERE + _NEVER),
    "medication_days_unsupported": (
        "沒有存：App 只能設每天，或剛好 7、14、30、90 天。他說的天數設不了，存了會提早停或停不下來。"
        "老實告訴他這個天數現在設不了。" + _ASK_ELSEWHERE + _NEVER),
}


def _clean(text):
    """去掉中文字旁邊的空白、連續空白縮成一個，全形英數轉半形。不然一長串空白會讓下面的比對算到卡住整通電話。"""
    text = "".join(c if c in "，。！？；：、" else unicodedata.normalize("NFKC", c) for c in str(text or "")[-300:])
    return re.sub(r"\s+", " ", re.sub(r"(?<![\x21-\x7e])\s+|\s+(?![\x21-\x7e])", "", text))


def _number(text):
    """「十四」→ 14。「七八」（七八天）不是一個確定的數，回一個 App 一定沒有的數。"""
    text = str(text).translate(str.maketrans("兩两", "二二"))
    if text.isdigit():
        return int(text)
    if "十" in text:
        tens, _, ones = text.partition("十")
        return ("一二三四五六七八九".find(tens) + 1 if tens else 1) * 10 + ("一二三四五六七八九".find(ones) + 1 if ones else 0)
    return "一二三四五六七八九".find(text) + 1 if len(text) == 1 else 999


def _span_days(count, unit, whole):
    """「三天」→ 3、「兩個禮拜」→ 14、「半個月」→ 15、「一個半月」→ 45。"""
    size = {"天": 1, "日": 1, "月": 30, "年": 365}.get(unit, 7)
    if count == "半":
        return size // 2
    return _number(count) * size + (size // 2 if "半" in whole else 0)


def spoken_days(text):
    """他說要吃幾天，講了好幾個就看最後一個；沒說回 None。「吃三天了」「這三天」「一天三次」不是在講要吃幾天。"""
    found = [(m.end(2), _span_days(m.group(1), m.group(2), m.group(0))) for pattern in _DURATION_RES for m in pattern.finditer(text)]
    if found:
        return max(found)[1] or None
    m = _DURATION_JA_RE.search(text)
    if m:
        return _number(m.group(1)) * {"日": 1, "週": 7}.get(m.group(2), 30)
    m = _DURATION_EN_RE.search(text)
    if m:
        n = m.group(1).lower()
        return (int(n) if n.isdigit() else _EN_NUM[n]) * {"day": 1, "week": 7, "month": 30}[m.group(2).lower()]
    return None


def _says_not_daily(text):
    """「我每個禮拜都去爬山，提醒我早餐後吃藥」講的是爬山。逐字稿常常沒標點，所以還看前後講的是不是藥。"""
    text = _FETCH_RE.sub("回診", _NOT_EVERY_DAY_RE.sub("", text))
    every_day = _DAILY_RE.search(text) or _PER_DAY_RE.search(text)
    if every_day:
        text = _EVERY_DAY_ANYWAY_RE.sub("", text)
    near = 40 if text.isascii() else 8
    for clause in _CLAUSE_RE.split(text):
        for m in _NOT_DAILY_RE.finditer(clause):
            if _OTHER_ACTIVITY_RE.search(clause) and not _ABOUT_MEDICINE_RE.search(clause):
                continue
            nearby = _ABOUT_MEDICINE_RE.search(clause, max(0, m.start() - near), m.end() + 6)
            if every_day and (not nearby or _OTHER_ACTIVITY_RE.match(clause[m.end():].lstrip("都要會会得 "))):
                continue
            return True
    return bool(re.search(_WEEK + r"[" + _WDAY + r"]\s*[，,、]\s*" + _WEEK + r"?[" + _WDAY + r"]", text))   # 「禮拜一，禮拜四要吃」


def _maybe_not_daily(text):
    """認不出他說多久吃一次，但講藥的那段有「隔、週、月、幾號」這類字眼。"""
    text = re.sub(r"(?:這|这|下)?\s*[個个]?\s*(?:" + _WEEK + r"[" + _WDAY + r"]?|月|[一二三四五六七八九十\d]+\s*[號号])\s*(?:開始|开始|起)", "", _FETCH_RE.sub("回診", text))
    return any(_MAYBE_NOT_DAILY_RE.search(c) and not _OTHER_ACTIVITY_RE.search(c) and (_ABOUT_MEDICINE_RE.search(c) or len(text) <= 10)
               for c in _CLAUSE_RE.split(text))


def _says_one_day(text):
    if _PER_DAY_RE.search(text):
        return False
    if _ONCE_RE.search(text) or _THAT_DAY_RE.search(text):
        return True
    if _FROM_THEN_ON_RE.search(text):
        return False
    m = _ONE_DOSE_ON_RE.search(text) or _ONE_DATE_RE.search(text)
    # 「明天要去看醫生早餐後提醒我吃藥」：明天講的是看醫生
    return bool(m) and not _OTHER_ACTIVITY_RE.match(re.sub(r"^.*?(?:[" + _WDAY + r"天早晚日號号上午])\s*(?:早上|下午|晚上|中午|我|要|會|得)*", "", m.group(0)))


def _verdict(text):
    """這句話講了多久吃一次：回錯誤代號、"ok"（App 排得出來）、或空字串（沒講）。改口過就看改口以後的。"""
    changed = [m.end() for m in _CHANGED_MIND_RE.finditer(text)]
    return (_judge(text[changed[-1]:]) if changed else "") or _judge(text)


def _judge(text):
    if _says_not_daily(text):
        return "medication_not_daily"
    if _OTHER_DAYS_NO_RE.search(text):
        return "medication_once_unsupported"
    negated = _NOT_EVERY_DAY_RE.search(text)
    text = _NOT_EVERY_DAY_RE.sub("", text)
    days = spoken_days(_NOT_THAT_LONG_RE.sub("，", _PER_DAY_RE.sub("，", text)))   # 「要一天吃三次」講的是次數，不是吃一天
    if days == 1:
        return "medication_once_unsupported"
    if _UNTIL_RE.search(text) or (days and days not in _APP_DAYS):
        return "medication_days_unsupported"
    if days or _DAILY_RE.search(text):
        return "ok"
    if _says_one_day(text):
        return "medication_once_unsupported"
    if negated:
        return "medication_not_daily"
    return "medication_confirm_daily" if not _PER_DAY_RE.search(text) and _maybe_not_daily(text) else ""


def _days_field(value):
    """她填的 days。填的是「長期」「每天兩次」就看他說的話；認得出排不出來的才擋。"""
    text = re.sub(r"\s+", "", str(value or ""))
    if not text or re.search(r"每[天日]|長期|长期|天天|持續|daily|every\s*day|long", text, re.I):
        return ""
    if _NOT_DAILY_RE.search(text):
        return "medication_not_daily"
    if re.fullmatch(r"(?:只|就|這|这)?[有要]?[一1單单]?次(?:性|就好|而已)?|once|[一1][天日]|明天|今天|後天", text, re.I):
        return "medication_once_unsupported"
    m = re.fullmatch(_COUNT + r"(?:份)?", text)
    if m and _span_days(m.group(1), m.group(2), text) not in _APP_DAYS:
        return "medication_days_unsupported"
    return ""


def _same_medicine(name, text):
    """他這句講的是不是她要設的這種藥。「骨鬆藥」和「骨質疏鬆的藥」有兩個字一樣，算同一種。"""
    core = re.sub(r"[\s的]|藥物?|药物?|提醒|[片錠粒顆]", "", str(name or ""))
    return bool(core) and (core[:2] in text or sum(c in text for c in set(core)) >= 2)


_QUIET_S = 0.5    # 逐字稿一段一段到：停了這麼久沒有新的，就當他這句話到齊了
_WAIT_S = 2.5     # 最多等這麼久


def _is_medication_call(msg):
    calls = getattr(getattr(msg, "tool_call", None), "function_calls", None) or []
    return any(getattr(c, "name", "") == "set_medication_reminder" for c in calls)


def _must_go_first(msg):
    """這幾種訊息會收掉這一輪，扣住的「設藥」要趕在它們前面處理。"""
    sc = getattr(msg, "server_content", None)
    return bool(getattr(msg, "tool_call", None) or getattr(msg, "tool_call_cancellation", None)
                or getattr(sc, "turn_complete", False) or getattr(sc, "interrupted", False))


async def after_transcript(messages, st, clock=time.monotonic):
    """包在收訊息外面：她要設藥、他那句話的逐字稿卻還沒到齊時，先扣住「設藥」這一則，其他訊息照常往下走。

    擋不擋看的是他說的話，逐字稿晚到就會只剩她填的「長期」可以看。等不到就記下來，unsupported() 會不存、
    請他再說一次。逐字稿早就到了（平常都是這樣）就完全不等。"""
    async def following():
        try:
            return True, await stream.__anext__()
        except StopAsyncIteration:
            return False, None

    stream, began, heard_at, held, held_at, pending = messages.__aiter__(), clock(), None, None, 0.0, None

    def seconds_left():
        limit = held_at + _WAIT_S
        if st.get("user_buf"):
            limit = min(limit, (heard_at or 0.0) + _QUIET_S)
        elif (st.get("last_voice_at") or 0.0) <= began:
            return 0.0     # 這一輪他沒開口（例如她自己回頭補設），沒有逐字稿可等
        return limit - clock()

    def release():
        st["medication_unheard"] = not st.get("user_buf") and (st.get("last_voice_at") or 0.0) > began
        return held

    try:
        while True:
            if held is None:
                more, msg = await following()
            else:
                pending = pending or asyncio.ensure_future(following())
                await asyncio.wait({pending}, timeout=max(0.0, seconds_left()))
                if not pending.done():
                    yield release()
                    held = None
                    more, msg = await pending
                else:
                    more, msg = pending.result()
                pending = None
            if held is not None and (not more or _must_go_first(msg)):
                yield release()
                held = None
            if not more:
                return
            if getattr(getattr(getattr(msg, "server_content", None), "input_transcription", None), "text", None):
                heard_at = clock()
            if _is_medication_call(msg):
                held, held_at = msg, clock()
                if seconds_left() <= 0:
                    yield release()
                    held = None
                continue
            yield msg
    finally:
        if pending is not None:
            pending.cancel()


def unsupported(st, args):
    """這種吃法 App 排不排得出來。排不出來回錯誤代號（見 MESSAGES），可以存回空字串。判斷自己出錯時不存、請他再說一次。"""
    try:
        return "medication_not_heard" if st.pop("medication_unheard", False) else _unsupported(st, args or {})
    except Exception:
        return "medication_not_heard"


def _said_yes_to_daily(st):
    """她剛問「是每天都要吃嗎」，他答「對」。"""
    asked = next((str(t.get("content") or "") for t in reversed(st.get("call_turns") or []) if t.get("role") == "assistant"), "")
    return bool(re.search(r"(?:每天|天天)[^。]*(?:嗎|吗|？|\?)|是不是(?:每天|天天)|every ?day[^.]*\?|毎日[^。]*か", asked, re.I)
                and re.match(r"(?:對|对|是|嗯|沒錯|没错|好|要|yes|yeah|right|はい|そう)", _clean(st.get("user_buf")), re.I))


def _unsupported(st, args):
    """從他最新一句往回看，看他最近一次講多久吃一次。他自己改口說「每天」才放行，光回「好」「早餐後」不算。"""
    said = [st.get("user_buf")] + [t.get("content") for t in reversed(st.get("call_turns") or []) if t.get("role") == "user"]
    name, named = args.get("name"), False
    field = _days_field(args.get("days"))
    for i, text in enumerate(map(_clean, said[:30])):
        same = _same_medicine(name, text)
        other = not same and bool(_NAMED_MEDICINE_RE.search(text))
        named = named or same
        if i and (other and named or i >= 7 and not same or not _ABOUT_MEDICINE_RE.search(text) and len(text) > 10):
            continue       # 在講別種藥、太久以前、或是閒聊
        verdict = _verdict(text)
        if verdict == "ok" and i and other:
            continue       # 「血壓藥每天吃」不能拿來放行骨鬆藥
        if verdict == "ok":
            return field if field != "medication_once_unsupported" else ""
        if verdict == "medication_confirm_daily" and i and _said_yes_to_daily(st):
            return field
        if verdict:
            return verdict
    return field


def log_fields(args, ok):
    """留下的紀錄：只有時段、吃多久和成功與否。不記藥名，字數有上限，免得她把別的話塞進這幾格。"""
    args = args or {}
    slots = args.get("slots")
    slots = ",".join(re.sub(r"\s+", "", str(x))[:8] for x in slots[:6]) if isinstance(slots, (list, tuple)) else ""
    return {"slots": slots, "days": re.sub(r"\s+", "", str(args.get("days") or ""))[:8], "ok": bool(ok)}

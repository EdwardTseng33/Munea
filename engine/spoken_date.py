"""她的時鐘：說明書最前面的台灣時間，和存日期之前跟「他說的話」對一次。

2026-12-29 凌晨真的語音模型考了 8 次「今天星期幾」，她 7 次答成前一天、還說「傍晚快六點」——
說明書裡的台灣時間是對的，只是埋在九千多字後面，她用了自己的世界時間（比台灣慢 8 小時）。
台灣 00:00～08:00 世界時間還是前一天，這時說「明天回診」，她會填成今天，App 也收得下。

所以兩道：
1. 時間寫在最前面，並直接寫出今天、明天、後天是幾號。
2. 她存日期時，要連他說的原話（「明天」「下禮拜三」）一起填。主機照台灣日曆換算，對不上就不存、請她先問。
   聽懂他說哪一天是她的事，算出幾號是主機的事。試過讓主機自己讀整段對話找日期，公車號碼、改口、「是嗎？」都會認錯。
"""
import datetime
import re

SAID = "dateSaid"
SAID_HELP = "他說的是哪一天，照他的原話填，不要換算，例如「明天」「下禮拜三」「1月5號」。只填最後說定的那一天；他沒說日子就留空。"
_WD = "一二三四五六日"
_EN_WD = ("Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday")


def taiwan_now():
    return datetime.datetime.now(datetime.timezone.utc).replace(tzinfo=None) + datetime.timedelta(hours=8)


def _period(hour):
    for end, zh, en in ((5, "凌晨", "before dawn"), (11, "早上", "morning"), (13, "中午", "midday"), (17, "下午", "afternoon"),
                        (19, "傍晚", "early evening"), (22, "晚上", "evening"), (24, "深夜", "late night")):
        if hour < end:
            return zh, en


def _say(day, zh=True):
    return f"{day.month}月{day.day}日星期{_WD[day.weekday()]}" if zh else f"{_EN_WD[day.weekday()]} {day.isoformat()}"


def clock_line(now=None, locale="zh-TW"):
    """說明書的第一句。明天、後天直接寫出來，不讓她自己從世界時間推。"""
    now = now or taiwan_now()
    zh = str(locale or "zh-TW").startswith("zh")
    today, tomorrow, after = (_say(now.date() + datetime.timedelta(days=n), zh) for n in range(3))
    period = _period(now.hour)[0 if zh else 1]
    if zh:
        return (f"現在是台灣時間 {now.year}年{today}，{period} {now:%H:%M}。明天{tomorrow}，後天{after}。\n"
                "你以為的是世界標準時間，慢 8 小時，不要用；招呼、星期幾、「明天／兩小時後」都照這裡算。\n")
    return (f"[Current time]\nIt is {now:%H:%M} ({period}) in Taiwan, today is {today}. Tomorrow is {tomorrow}, the day after is {after}.\n"
            "The user is in Taiwan: use only this time. Any other clock you have is UTC, 8 hours behind, with the wrong date and time of day. "
            "Greetings, today's date, and words like tomorrow, tonight, next Wednesday or in two hours all count from here.\n")


def greeting_note(now=None):
    """接在請她開口的那段指令後面：她照這一句打招呼，不用回頭找說明書。"""
    now = now or taiwan_now()
    return f"（系統提示，不要唸出來：現在是台灣{_period(now.hour)[0]} {now:%H:%M}，{_say(now.date())}。）"


_NUM = {c: i for i, c in enumerate("零一二三四五六七八九十")} | {"兩": 2, "两": 2}
_CN = "零一二三四五六七八九十百兩两"
_N = r"(?<![\d" + _CN + r"])(\d{1,3}|[" + _CN + r"]{1,6})"
_WEEK = r"(?:星期|禮拜|礼拜|週|周)"
_RELATIVE = ((3, r"大[後后][天日]|明々後日|しあさって"), (2, r"(?<!大)[後后][天日]|明後日|あさって|day after tomorrow"),
             (1, r"明[天早晚仔兩两]|明日|(?<!after )tomorrow"), (0, r"今[天早晚日明]|today|tonight"))
_AFTER_DAYS = re.compile(_N + r"\s*[天日]\s*[之以]?[後后]|再過?\s*" + _N + r"\s*[天日]|in (\d{1,3}) days")
_AFTER_WEEKS = re.compile(_N + r"\s*[個个]?\s*" + _WEEK + r"\s*[之以]?[後后]|in (\d{1,2}) weeks")
_WEEKDAY = re.compile(r"(下下|下|[這这本])?\s*[個个]?\s*的?" + _WEEK + r"\s*([一二三四五六日天])(?!\s*[次個个])")
_EN_WEEKDAY = re.compile(r"\b(" + "|".join(d.lower() for d in _EN_WD) + r")\b")
_MONTH_DAY = re.compile(r"(?:(下下|下|[這这本])\s*[個个]?|" + _N + r")\s*月\s*的?\s*" + _N)
_DAY_ONLY = re.compile(r"(?<!月)" + _N + r"\s*[號号]")
_SLASH = re.compile(r"(?<!\d)(1[0-2]|0?[1-9])[/-](3[01]|[12]\d|0?[1-9])(?!\d)")
_YEAR = re.compile(r"(?:民國|民国)?\s*(\d{3,4}|[" + _CN + r"]{3,6})\s*年|(\d{4})[/-]")
_NEXT_YEARS = ((2, r"(?<!大)[後后]年"), (1, "明年"), (0, "今年"))
_CANNOT = re.compile(r"農曆|农历|陰曆|阴历|初[一二三四五六七八九十]|年|[個个]月\s*[之以]?[後后]")     # 這幾種不自己算
_EITHER = re.compile(r"明[後后]天|或|還是|还是")


def _number(text):
    if text.isdigit():
        return int(text)
    hundreds, has, rest = text.rpartition("百")
    tens, ten, ones = rest.lstrip("零").partition("十")
    if has or ten:
        return (_NUM.get(hundreds, 1) * 100 if has else 0) + (_NUM.get(tens, 1) * 10 + _NUM.get(ones, 0) if ten else _NUM.get(tens, 0))
    return int("".join(str(_NUM[c]) for c in text))      # 二零二七


def _date(year, month, day):
    try:
        return datetime.date(year, month, day)
    except ValueError:
        return None


def days_meant(said, today):
    """他說的原話是哪幾天。看不懂回 None；定不下來（「明後天」）或自己打架（「明天星期五」但明天是星期三）回空的。"""
    text = str(said or "").lower().replace("元月", "1月").replace("元旦", "1月1日")
    year = _YEAR.search(text)
    text = _SLASH.sub(r"\1月\2日", _YEAR.sub(" ", text))
    if year:
        year = _number(year.group(1) or year.group(2))
        year += 1911 if year < 1000 else 0
    for later, pattern in _NEXT_YEARS:
        if re.search(pattern, text):
            year, text = today.year + later, re.sub(pattern, " ", text)
    if _CANNOT.search(text) or (_AFTER_WEEKS.search(text) and _WEEKDAY.search(text)):
        return None
    if _EITHER.search(text):
        return set()
    after = {days for days, pattern in _RELATIVE if re.search(pattern, text)}
    after |= {_number(next(filter(None, m.groups()))) for m in _AFTER_DAYS.finditer(text)}
    after |= {7 * _number(next(filter(None, m.groups()))) for m in _AFTER_WEEKS.finditer(text)}
    weekdays, dates, monday = set(), set(), today - datetime.timedelta(days=today.weekday())
    names = [(which, _WD.index("日" if name == "天" else name)) for which, name in _WEEKDAY.findall(text)]
    for which, index in names + [("", [d.lower() for d in _EN_WD].index(name)) for name in _EN_WEEKDAY.findall(text)]:
        first = today + datetime.timedelta(days=(index - today.weekday()) % 7)
        weeks = {"下": 1, "下下": 2, "這": 0, "这": 0, "本": 0}.get(which)
        choices = [first, first + datetime.timedelta(days=7)] if weeks is None else [monday + datetime.timedelta(days=7 * weeks + index)]
        if weeks and today.weekday() == 6:      # 星期日說下禮拜，兩種算法都有人用
            choices.append(choices[0] + datetime.timedelta(days=7))
        weekdays.update(choices)
    for following, month, day in _MONTH_DAY.findall(text):
        if following:
            ahead = today.month - 1 + {"下": 1, "下下": 2}.get(following, 0)
            dates.add(_date(today.year + ahead // 12, ahead % 12 + 1, _number(day)))
            continue
        month, day = _number(month), _number(day)
        dates.add(_date(year or today.year + ((month, day) < (today.month, today.day)), month, day))
    if not dates:
        for day in map(_number, _DAY_ONLY.findall(text)):
            passed = day < today.day
            dates.add(_date(today.year + (passed and today.month == 12), today.month % 12 + 1 if passed else today.month, day))
    kinds = [k for k in ({today + datetime.timedelta(days=n) for n in after if n >= 0}, weekdays, dates - {None}) if k]
    return set.intersection(*kinds) if kinds else None


def problem(st, args, field="date", now=None):
    """存之前核對。對得上回空字串；對不上、或清晨分不清楚，回一段請她先問他的話。"""
    now = now or taiwan_now()
    today, said = now.date(), str(args.get(SAID) or "").strip()[:40]
    try:
        day = datetime.date.fromisoformat(str(args.get(field) or "").strip())
    except ValueError:
        return ""       # 沒填、格式不對：App 自己會擋
    meant = days_meant(said, today)
    key = day
    if meant is not None and day not in meant:
        times, hint = 2, (f"他說「{said}」，那是{'或'.join(map(_say, sorted(meant)[:2]))}。" if meant else f"他說「{said}」，還不能確定是哪一天。")
    elif now.hour < 5 and meant == {today + datetime.timedelta(days=1)} and not re.search(_WEEK + r"|[月號号]", said):
        key = said         # 「明天」是哪一天，剛剛若已經跟他確認過就不再問
        times, hint = 1, f"現在是半夜，他說「{said}」可能是睡醒後的今天，也可能是{_say(day)}。"
    elif now.hour < 8 and (meant is None or (day == today and not re.search(r"今|today|tonight", said, re.I))):
        times, hint = 1, ""        # 世界時間還是前一天，她最會少算一天：沒寫他的原話、或直接寫成今天的日期，都先問一次
    else:
        return ""
    # 問過他（她說了一輪話）才算一次；同一口氣連送三次不算。問過還是這一天，就照他的意思存，不要一直擋
    asked, turn = st.setdefault("date_asked", {}), (st.get("call_turns") or [None])[-1]      # 紀錄只留最近 120 段，不能數段數
    count, last = asked.get(key, (0, ""))
    if count >= times and turn is not last:
        return ""
    asked[day] = asked[said] = (count + (turn is not last), turn)
    return (f"還沒有存。台灣現在是{_say(today)}{_period(now.hour)[0]} {now:%H:%M}。{hint}你填的是{_say(day)}。"
            "請用一句話問他是哪一天，幾月幾號和星期幾都要說出來，他說對了再設。")

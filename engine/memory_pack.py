"""她手上的記憶：接通時帶哪十條、每條怎麼寫；通話中他提到更早的事，怎麼翻。

為什麼要有這支（2027-01-02 Edward：「要有記憶深度」）。讀程式查到三個洞：
  1. 每通帶的都是同樣十條。排序只看「重要」，新鮮度那一分因為資料庫沒把層級帶回來，永遠是 0。
  2. 每條只有英文類別加一句話，沒有日期。「孫子下個月結婚」存了三個月，她還以為是下個月。
  3. 十條以外的事，她整通都翻不到，只能說「怕我記錯，你再說一次」。

三條界線：
  1. 危機的事不拿來當日常話題：安全訊號、危機那通電話裡記下的、句子本身就像危機的，都不帶、也翻不到。
  2. 只整理他說過的，不推論、不補細節；日期是程式算的，不讓她自己算。
  3. 內容不寫進紀錄。

全是純函式，不碰網路；大腦（server.py）挑好，語音主機（live_voice_server.py）拿去用。
"""
import datetime
import os
import re
import unicodedata

TAIWAN = datetime.timezone(datetime.timedelta(hours=8))
OPENING = 10            # 說明書每一輪都要重算錢，帶多了又貴又稀釋重點
POOL = 60               # 通話中可以翻的，最多這麼多條
MAX_TEXT = 120
SAFETY_MARK = "fromSafetyCall"

EVENT_AHEAD_DAYS = 30   # 這麼久以內要發生的事，值得先記著
EVENT_AFTER_DAYS = 14   # 剛過去兩週內，還能問一句「後來怎麼樣」
STALE_DAYS = {"today": 2, "recent": 30}
ONE_OFF_DAYS = 14       # 沒有日期的一次性小事

LABELS = {
    "identity": "他是誰", "relationship": "家人朋友", "preference": "喜好", "routine": "習慣",
    "health_context": "身體", "emotion": "心情", "topic_interest": "愛聊的", "temporary_event": "近況",
    "call": "那通電話聊到",
}
TIERS = ("core", "long", "recent", "today")
_RECENT_TYPES = {"emotion", "temporary_event", "call"}

USAGE = (
    "用法：①話題相關時自然用上，讓你的話「只對這個人成立」、不要給通用建議；"
    "②他問你記不記得之前（上次、昨天、前幾天）講過什麼，就從上面挑相關的直接回答，"
    "不要說不記得、也不要請他再講一次；③上面沒寫的細節你不知道、不准補；"
    "④他交代過不要再提的事，他沒先開口就不提；"
    "⑤開場照舊只打招呼。他回話之後沒有別的事要說，就從有日期、或最近說的那幾條挑一件，具體問一句"
    "（例：「你禮拜三去看膝蓋，醫生怎麼說？」），一通最多主動問一件；"
    "⑥括號裡的日期是給你算時間用的，不用念出來；很久以前說的，別當成現在還是這樣。"
)


def _day(value):
    """時間戳或日期 → 台灣的那一天；看不懂就 None。"""
    text = str(value or "").strip()
    if not text:
        return None
    try:
        if len(text) == 10:
            return datetime.date.fromisoformat(text)
        moment = datetime.datetime.fromisoformat(text.replace("Z", "+00:00"))
    except ValueError:
        return None
    if moment.tzinfo is None:
        moment = moment.replace(tzinfo=datetime.timezone.utc)
    return moment.astimezone(TAIWAN).date()


def today():
    return datetime.datetime.now(TAIWAN).date()


def _meta(item):
    meta = item.get("metadata")
    return meta if isinstance(meta, dict) else {}


def tier(item):
    """層級：新存的有寫；舊的沒有，心情和近況當「最近」，其他當「長期」。"""
    found = item.get("tier") or _meta(item).get("tier")
    if found in TIERS:
        return found
    return "recent" if item.get("type") in _RECENT_TYPES else "long"


def heard_day(item):
    """他最後一次說起這件事是哪一天。"""
    return _day(item.get("lastConfirmedAt")) or _day(item.get("createdAt")) or _day(item.get("updatedAt"))


def event_day(item):
    return _day(_meta(item).get("eventDate"))


def _sounds_like_crisis(text):
    import model_router
    level = ((model_router.guardian_evaluate_response({"text": text}) or {}).get("risk") or {}).get("level")
    return level in ("high", "critical")


def usable(item):
    """能不能拿來聊。危機的事一律不行（跟「上一通重點」同一套規矩）。"""
    text = str((item or {}).get("content") or "").strip()
    return bool(text) and item.get("type") != "safety_signal" and not _meta(item).get(SAFETY_MARK) \
        and not _sounds_like_crisis(text)


def fresh(item, now):
    """還算數嗎：過了的約會、兩週前的小事，不再主動帶著（他問起時照樣翻得到）。"""
    event = event_day(item)
    if event:
        return (now - event).days <= EVENT_AFTER_DAYS
    heard = heard_day(item)
    if heard is None:
        return True
    age = (now - heard).days
    limit = STALE_DAYS.get(tier(item))
    if item.get("type") == "temporary_event":
        limit = min(limit or ONE_OFF_DAYS, ONE_OFF_DAYS)
    return limit is None or age <= limit


def _date_words(day, now):
    return (f"{day.year} 年 " if day.year != now.year else "") + f"{day.month} 月 {day.day} 日"


def _when_heard(day, now):
    age = (now - day).days
    if age <= 0:
        return "今天說的"
    if age == 1:
        return "昨天說的"
    if age <= 6:
        return f"{age} 天前說的"
    return _date_words(day, now) + "說的"


def _when_event(day, now):
    gap = (day - now).days
    near = {0: "就是今天", 1: "明天", 2: "後天", -1: "昨天剛過", -2: "前天剛過"}.get(gap)
    # 只給日期，她會自己推禮拜幾，推錯就講錯；前後一週才寫，再遠的沒有人用禮拜幾講
    week = "禮拜" + "一二三四五六天"[day.weekday()] if abs(gap) <= 7 else ""
    return f"{_date_words(day, now)}{week}，" + (near or (f"還有 {gap} 天" if gap > 0 else f"已經過了 {-gap} 天"))


def line(item, now):
    """一條記憶寫成一行：類別、什麼時候、內容。"""
    text = " ".join(str(item.get("content") or "").split())[:MAX_TEXT]
    when = []
    event, heard = event_day(item), heard_day(item)
    if event:
        when.append(_when_event(event, now))
    if heard and tier(item) != "core":
        when.append(_when_heard(heard, now))
    label = LABELS.get(item.get("type"), "他說過")
    return f"- {label}" + (f"（{'；'.join(when)}）" if when else "") + f"：{text}"


def _weight(item):
    def number(key):
        try:
            return float(item.get(key) or 0)
        except (TypeError, ValueError):
            return 0.0
    return number("importance") + 0.5 * number("confidence")


def _unique(items):
    seen, out = set(), []
    for item in items:
        key = re.sub(r"\W+", "", str(item.get("content") or ""))
        if key and key not in seen:
            seen.add(key)
            out.append(item)
    return out


def opening(items, now=None, limit=OPENING):
    """接通時帶的十條：有日期的三條、他是誰三條、最近說的兩條，剩下的每天換一批。"""
    now = now or today()
    pool = _unique(sorted((i for i in items or [] if isinstance(i, dict) and usable(i) and fresh(i, now)),
                          key=_weight, reverse=True))
    picked = []

    def take(candidates, count):
        for item in candidates:
            if count <= 0 or len(picked) >= limit:
                return
            if not any(item is p for p in picked):
                picked.append(item)
                count -= 1

    dated = [i for i in pool if event_day(i) and (event_day(i) - now).days <= EVENT_AHEAD_DAYS]
    take(sorted(dated, key=lambda i: abs((event_day(i) - now).days)), 3)
    take([i for i in pool if tier(i) in ("core", "long")
          and i.get("type") in ("identity", "relationship", "health_context")], 3)
    spoken = [i for i in pool if heard_day(i) and (now - heard_day(i)).days <= ONE_OFF_DAYS]
    take(sorted(spoken, key=heard_day, reverse=True), 2)
    left = [i for i in pool if not any(i is p for p in picked)]
    if left:
        room = max(1, limit - len(picked))
        start = (now.toordinal() * room) % len(left) if len(left) > room else 0
        take(left[start:] + left[:start], room)
    return picked


def rest(items, picked, now=None, limit=POOL):
    """沒帶上的，寫成一行一行給語音主機放著：他提到時再翻。過時的也留著（日期寫在上面）。"""
    now = now or today()
    others = [i for i in _unique([i for i in items or [] if isinstance(i, dict) and usable(i)])
              if not any(i is p for p in picked or [])]
    others.sort(key=lambda i: (heard_day(i) or datetime.date.min, _weight(i)), reverse=True)
    return [line(i, now) for i in others[:limit]]


def recall_enabled():
    """通話中讓她自己翻。真的通話驗過以前預設關；打開：MUNEA_VOICE_RECALL=1"""
    return os.environ.get("MUNEA_VOICE_RECALL", "0").strip() == "1"


def accept(raw):
    """語音主機收大腦給的那一包：只收字串、只收這麼多。"""
    if not isinstance(raw, (list, tuple)):
        return []
    lines = [" ".join(x.split())[:MAX_TEXT + 60] for x in raw if isinstance(x, str) and x.strip()]
    return list(dict.fromkeys(lines))[:POOL]        # 換線重連會再收一次，同一行只留一份


TOOL_NAME = "recall_memory"
TOOL_DESCRIPTION = (
    "翻你記得的、他以前告訴過你的事。說明書上那十條沒有寫到，而他提起以前講過的人、事、地方"
    "（「上次那個」「我之前跟你說的」「你還記得嗎」），就先翻再回答。"
    "不確定記不記得也先翻，翻不到才老實說。說明書上已經有的、跟他過去無關的，不要呼叫。"
)
FOUND = "這些是他以前親口告訴你的。挑跟他現在說的有關的那一條自然接話，不要整串念出來；沒寫到的細節不准補。"
CLOSEST = "沒有直接講到這件事的。下面是他最近說過的，有關才用；無關就老實說這件事你沒記到，請他說給你聽。"
NOTHING = "沒有記到這件事。老實說你沒記到，請他說給你聽，不要猜。"


def _pairs(text):
    """中文切兩個字一組，英文數字整個詞。"""
    text = unicodedata.normalize("NFKC", str(text or "")).lower()
    found = set(re.findall(r"[a-z0-9]{2,}", text))
    for run in re.findall(r"[\u3040-\u30ff\u3400-\u9fff]+", text):
        found.update(run[i:i + 2] for i in range(len(run) - 1))
        if len(run) == 1:
            found.add(run)
    return found


def find(query, pool, limit=8):
    """在那一包裡找：回（哪幾行, 是不是真的有對到字）。在記憶體裡比，不連網、不等。"""
    wanted = _pairs(query)
    scored = []
    for order, text in enumerate(pool or []):
        body = text.split("：", 1)[-1]
        hit = len(wanted & _pairs(body))
        if hit:
            scored.append((-hit, order, text))
    if scored:
        best = -min(scored)[0]
        return [t for score, _, t in sorted(scored) if -score * 2 >= best][:limit], True
    return list(pool or [])[:5], False


def answer(query, pool):
    """給她的工具結果。"""
    lines, matched = find(query, pool)
    return {
        "status": "ok", "found": matched, "memories": lines, "retryable": False,
        "message": FOUND if matched else (CLOSEST if lines else NOTHING),
    }


def tool(types):
    return types.Tool(function_declarations=[types.FunctionDeclaration(
        name=TOOL_NAME, description=TOOL_DESCRIPTION,
        parameters=types.Schema(type=types.Type.OBJECT, required=["about"], properties={
            "about": types.Schema(type=types.Type.STRING,
                                  description="要翻的人、事、地方，用他自己的講法，例如「膝蓋回診」「小雯的工作」")}))])

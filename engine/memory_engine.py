"""沐寧記憶引擎 · 真萃取（取代關鍵字 mock 與「整句兜底」）

只從「長輩(使用者)說的話」萃取『關於這位長輩的事實』，寫進我們自己的四層/類型 schema。
- 絕不把 AI/寧寧自己講的話當成記憶（修掉「存到哈囉」的 bug）。
- 空泛招呼、沒資訊的閒聊 → 不記。
- 借鏡 Mem0 的「萃取→分類→打分」做法，但用我們自己的設計（`AI設計期待` 四層記憶）。

獨立模組，可被 server / butler 呼叫；也可單獨自測：GEMINI_API_KEY=... python engine/memory_engine.py
"""

import os
import json
import math
import re
import datetime

from google import genai
from google.genai import types

_KEY = os.environ.get("GEMINI_API_KEY")
_client = genai.Client(api_key=_KEY) if _KEY else None
import gemini_models

MODEL = gemini_models.TEXT_MODEL  # 2.5-flash 12/1 停用（見 gemini_models.py）

TIERS = {"core", "long", "recent", "today"}
TYPES = {
    "identity", "preference", "relationship", "routine", "health_context",
    "emotion", "topic_interest", "temporary_event", "safety_signal",
}
SENSITIVE = {"health_context", "emotion", "safety_signal"}

# 哪些事不可以變成下次的話題。寫重點的模型（server.py）跟萃取記憶的模型用同一份，兩邊才不會一個收、一個放。
HEAVY_EVENTS = ("想死、不想活、覺得活著沒意思、想傷害自己或別人、胸痛喘不過氣、昏倒、吃藥後很不舒服、"
                "被打被罵被威脅、被關著或不准出門、錢或存摺證件被拿走、被騙錢、不給吃飯不給看病")

_SYS = """你是沐寧的記憶萃取員。從「長輩（使用者）說的話」裡，抽出「值得長期記住、關於這位長輩的事實」。
硬規則：
- 只從使用者的話萃取；**絕對不要**把 AI／寧寧自己講的話、招呼語當成記憶。
- 只記「關於這個人的事實」：身份、家人關係、喜好、習慣、健康、心情、興趣、近期事件、安全訊號。
- 空泛招呼、沒有資訊的閒聊、AI 的回話 → 一律不記（回空陣列 []）。
- 標「寧寧問」的那幾句只是讓你看懂他在回答什麼，不是事實來源；他沒有回答、或回答「不是」的，不要記。
- 一條只講一件事。content 用「他」當主詞，40 字以內，把人名、地點、東西的名字留下來（例：「孫子小寶 2027 年 2 月結婚」「膝蓋不好，在台大骨科看」「晚上追韓劇」）。
- 「明天」「禮拜三」「下個月」這種說法，照給你的今天日期換算成日期再寫，不可以照抄。算不出是哪一天就照他的說法寫、eventDate 留空，不要猜。
欄位（每一欄都要填）：
- content：那件事實，寫成一句話
- type：identity / preference / relationship / routine / health_context / emotion / topic_interest / temporary_event / safety_signal
  safety_signal＝""" + HEAVY_EVENTS + """。對他做這些事的是家人也一樣，只要是這些事就填 safety_signal，不要填 emotion 或 relationship。一般的心情不好、跟家人拌嘴、慢性病、看醫生不算。
- tier：core（定義你是誰：名字/家人/慢性病/喪偶，永久）、long（重要事件/長期喜好）、recent（近 1-2 週近況心情）、today（當天一次性）
- importance 0-1：情感重量高、健康相關、會重複的 → 高分；一次性閒聊 → 低分。
- confidence 0-1：這條事實有多確定。
- eventDate：這件事發生（或將要發生）在哪一天，寫 YYYY-MM-DD；不是某一天的事、或他沒講清楚，就填 ""。
只回 JSON 陣列：[{"type":..,"tier":..,"content":..,"importance":..,"confidence":..,"eventDate":..}]；沒有可記的就回 []。"""

# 2027-01-02 實測：只在文字裡說欄位，四次有四次漏掉 content（只剩類別和日期），整段等於沒記。改成規定格式。
_ITEM_SCHEMA = types.Schema(type=types.Type.ARRAY, items=types.Schema(
    type=types.Type.OBJECT,
    required=["content", "type", "tier", "importance", "confidence", "eventDate"],
    property_ordering=["content", "type", "tier", "importance", "confidence", "eventDate"],
    properties={
        "content": types.Schema(type=types.Type.STRING),
        "type": types.Schema(type=types.Type.STRING, enum=sorted(TYPES)),
        "tier": types.Schema(type=types.Type.STRING, enum=sorted(TIERS)),
        "importance": types.Schema(type=types.Type.NUMBER),
        "confidence": types.Schema(type=types.Type.NUMBER),
        "eventDate": types.Schema(type=types.Type.STRING),
    }))

_WEEKDAYS = "一二三四五六日"
_JUST_A_SOUND = re.compile(r"[\W嗯恩喔哦噢啊呀好是]*")       # 只有「嗯」「好」「是喔」：在聽，不等於同意
# 替家人帶的話、轉述家人說的：問的人不是她，他一句「好啊」不等於他自己講了這件事
_RELAYED = re.compile(r"(?:要|叫|請|託|拜託)我(?:跟你|問你|轉|告訴你)|轉告|帶話|留言|給你的話"
                      r"|(?:兒子|女兒|媳婦|女婿|孫子|孫女|先生|太太|家人|哥哥|弟弟|姊姊|妹妹)[^，。？！]{0,6}[說講]")
SHORT_ANSWER = 12       # 「小雯」「對啊，上禮拜」：這麼短的回答，少了她問的那句就看不懂
EVENT_RANGE_DAYS = 800  # 換算出來離今天兩年多以上的，多半是算錯，不收


def _user_text(history):
    return "\n".join(
        h.get("text", "") for h in (history or [])
        if h.get("role") == "user" and h.get("text")
    )


def _spoken(history):
    """給萃取員看的那一段：他說的每一句；他答得很短時，前面補她問的那句當前後文。"""
    lines, asked = [], ""
    for turn in history or []:
        text = " ".join(str((turn or {}).get("text") or "").split())
        if not text:
            continue
        if turn.get("role") == "user":
            if asked and len(text) <= SHORT_ANSWER and not _JUST_A_SOUND.fullmatch(text) and not _RELAYED.search(asked):
                lines.append(f"（寧寧問：{asked[-60:]}）")
            lines.append(f"他說：{text}")
            asked = ""
        else:
            asked = text if ("？" in text or "?" in text) else ""
    return "\n".join(lines)


def _today_line(today):
    today = today or datetime.datetime.now(datetime.timezone(datetime.timedelta(hours=8))).date()
    return f"今天是 {today.isoformat()}（星期{_WEEKDAYS[today.weekday()]}）。\n"


def _event_date(value, today=None):
    """模型給的日期先驗過：看不懂、或離今天太遠，就當作沒有。"""
    try:
        day = datetime.date.fromisoformat(str(value or "").strip()[:10])
    except ValueError:
        return ""
    today = today or datetime.datetime.now(datetime.timezone(datetime.timedelta(hours=8))).date()
    return day.isoformat() if abs((day - today).days) <= EVENT_RANGE_DAYS else ""


class ExtractResult(list):
    """萃取結果（照樣當 list 用），多帶一個 ran_ok：
    True＝模型有好好回答（包含「這通沒有值得記的事」→ 空清單）；False＝沒跑成（沒有鑰匙、兩次都失敗）。
    為什麼要分：2026-12-15 成對通話考題抓到——以前兩種都回空清單，呼叫端分不出來，一律退回關鍵字版，
    而關鍵字版是把「整段對話原文」當一條記憶存。結果只要一通電話沒講到新鮮事（早安、還好），
    整通逐字稿（連她自己講的話）就被存成一條記憶，還可能把真的那條蓋掉。"""

    def __init__(self, items=(), ran_ok=True):
        super().__init__(items)
        self.ran_ok = ran_ok


def extract(history, today=None):
    """history: [{'role':'user'|'model','text':..}] → 記憶候選 list（只含長輩的事實）。
    回傳 ExtractResult：空清單時看 .ran_ok 分辨「沒有值得記的」還是「沒跑成」。"""
    if not _client:
        return ExtractResult(ran_ok=False)
    user_text = _user_text(history)
    if not user_text.strip():
        return ExtractResult(ran_ok=True)   # 對方整通沒說話：沒有東西可記，不是失敗
    items = None
    # 記憶萃取失敗＝長輩講的話沒被記住，值得重試一次再放棄。
    # 2026-11-18：3.5-flash-lite 只設 JSON 回傳格式時，約 1.5% 回來的 JSON 是壞的（另一工作階段實測）——
    # 第二次改用備援模型重問，不是同一顆再丟一次。
    for model in (gemini_models.TEXT_MODELS * 2)[:2]:
        try:
            r = _client.models.generate_content(
                model=model,
                contents=[types.Content(role="user", parts=[types.Part(text=_today_line(today) + "這通他說的話：\n" + _spoken(history))])],
                config=types.GenerateContentConfig(
                    system_instruction=_SYS, response_mime_type="application/json",
                    response_schema=_ITEM_SCHEMA,
                ),
            )
            items = json.loads(r.text)
            if items and not any(isinstance(it, dict) and str(it.get("content") or "").strip() for it in items):
                raise ValueError("no content")      # 有回東西、卻沒有一條寫得出內容：當作沒跑成，換一顆重問
            break
        except Exception:
            items = None
    if items is None:
        return ExtractResult(ran_ok=False)
    out = ExtractResult(ran_ok=True)
    for it in (items if isinstance(items, list) else []):
        content = str((it or {}).get("content") or "").strip() if isinstance(it, dict) else ""
        if not content:
            continue
        t = it.get("type") if it.get("type") in TYPES else "temporary_event"
        tier = it.get("tier") if it.get("tier") in TIERS else "recent"
        out.append({
            "type": t,
            "tier": tier,
            "content": content[:200],
            "importance": round(float(it.get("importance", 0.5) or 0.5), 2),
            "confidence": round(float(it.get("confidence", 0.6) or 0.6), 2),
            "sensitivity": "sensitive" if t in SENSITIVE else "normal",
            "eventDate": _event_date(it.get("eventDate"), today),
        })
    return out


EMBED_MODEL = "gemini-embedding-001"
_embed_cache = {}


def _embed(text, task_type="RETRIEVAL_DOCUMENT"):
    text = (text or "").strip()
    if not text or not _client:
        return None
    key = (task_type, text)
    if key in _embed_cache:
        return _embed_cache[key]
    try:
        r = _client.models.embed_content(
            model=EMBED_MODEL, contents=text,
            config=types.EmbedContentConfig(task_type=task_type),
        )
        vec = list(r.embeddings[0].values)
    except Exception:
        return None
    _embed_cache[key] = vec
    return vec


def _cosine(a, b):
    if not a or not b:
        return 0.0
    dot = sum(x * y for x, y in zip(a, b))
    na = math.sqrt(sum(x * x for x in a))
    nb = math.sqrt(sum(y * y for y in b))
    return dot / (na * nb) if na and nb else 0.0


def _age_days(ts, now):
    """一筆記憶距今幾天（沒有時間戳就回 None）。"""
    if not ts:
        return None
    try:
        t = datetime.datetime.fromisoformat(str(ts).replace("Z", "+00:00"))
        if t.tzinfo is None:
            t = t.replace(tzinfo=datetime.timezone.utc)
        return max(0.0, (now - t).total_seconds() / 86400.0)
    except Exception:
        return None


RETRIEVE_EMBED_WORKERS = int(os.environ.get("MUNEA_RETRIEVE_EMBED_WORKERS", "8"))
RETRIEVE_EMBED_BUDGET_S = float(os.environ.get("MUNEA_RETRIEVE_EMBED_BUDGET_S", "5"))


def _prefetch_embeddings(texts, budget_s=None):
    """把還沒算過的記憶一起送去算（同時 8 條），最多等 budget_s 秒。
    12/04 正式線：主機剛換版時快取是空的，200 條記憶一條等完才送下一條＝29 秒。
    沒趕上的這次就不參與比對（下次快取暖了就有）；不會讓整個請求卡住。"""
    if not _client:
        return
    budget_s = RETRIEVE_EMBED_BUDGET_S if budget_s is None else budget_s
    missing = []
    seen = set()
    for text in texts:
        text = (text or "").strip()
        if not text or text in seen or ("RETRIEVAL_DOCUMENT", text) in _embed_cache:
            continue
        seen.add(text)
        missing.append(text)
    if not missing:
        return
    from concurrent.futures import ThreadPoolExecutor, wait
    pool = ThreadPoolExecutor(max_workers=max(1, min(RETRIEVE_EMBED_WORKERS, len(missing))))
    try:
        futures = [pool.submit(_embed, text) for text in missing]
        wait(futures, timeout=budget_s)
    finally:
        pool.shutdown(wait=False, cancel_futures=True)


def retrieve(query, items, limit=5):
    """語意召回：用「意思」找回相關記憶（本機版，之後一鍵換 pgvector）。
    分數 = 語意相似度 × 重要性加權。回傳 top-K，含 _score/_sim 供驗證。"""
    qv = _embed(query, task_type="RETRIEVAL_QUERY")
    if qv is None:
        return []
    items = list(items or [])
    _prefetch_embeddings([it.get("content") for it in items])
    now = datetime.datetime.now(datetime.timezone.utc)
    scored = []
    for it in items:
        # 只用已經算好的；沒趕上的跳過，不在這裡一條條補算（那正是 29 秒的來源）。
        vec = _embed_cache.get(("RETRIEVAL_DOCUMENT", (it.get("content") or "").strip()))
        if vec is None:
            continue
        sim = _cosine(qv, vec)
        imp = float(it.get("importance", 0.5) or 0.5)
        rec = 0.0
        # 近況/當天：越新分越高（兩週尺度）。永久核心（core/long）不受時間影響、不因年久被埋。
        if it.get("tier") in ("recent", "today"):
            age = _age_days(it.get("updatedAt") or it.get("createdAt"), now)
            if age is not None:
                rec = math.exp(-age / 14.0)
        score = sim + 0.05 * imp + 0.05 * rec  # 以語意為主；重要性、近況各只做微幅加權
        scored.append((score, sim, it))
    scored.sort(key=lambda x: x[0], reverse=True)
    out = []
    for score, sim, it in scored[:limit]:
        row = dict(it)
        row["_score"] = round(score, 3)
        row["_sim"] = round(sim, 3)
        out.append(row)
    return out


_RECONCILE_SYS = """你是沐寧的記憶對帳員。給你一批「新萃取的候選事實」和一批「既有記憶」。
對每一條候選，判斷它跟既有記憶的關係，選一個動作：
- ADD：全新的事實，既有記憶沒有涵蓋 → 新增。
- NOOP：既有記憶已經幾乎一樣、涵蓋了 → 不動。
- SUPERSEDE：候選跟某條既有記憶「講的是同一件事，但內容變了或相反了」→ 用新的取代舊的。
  （例：住台南→搬台北；女兒叫美華→其實叫美玲；婚期下個月→改後年；血壓正常→最近偏高；還在上班→退休了）
只回 JSON：{"decisions":[{"i":0,"action":"ADD|NOOP|SUPERSEDE","targetId":"","reason":"一句話"}]}
- i = 候選的編號。
- targetId：SUPERSEDE 填被取代的那條、NOOP 填已經涵蓋它的那條（都是既有記憶的 id），ADD 留空字串。
判斷重點：SUPERSEDE 是「同一主題的事實更新」，不是「兩件不同的事」。住哪、家人姓名、婚喪嫁娶、
健康狀況、居住安排、工作狀態這類「會變的事實」特別要抓；抓不準時寧可 ADD，不要亂 SUPERSEDE。"""


def reconcile(candidates, existing):
    """寫入即對帳（借鏡 Mem0 的 ADD/UPDATE/DELETE，但只填我們自己 schema 的 supersedes 欄位）。
    對每條新候選判斷：新增 / 已知不動 / 取代某條舊記憶。
    回 {"add":[cand...], "supersede":[{"new":cand,"oldId":id}...], "noop":[cand...], "confirmed":[id...]}。
    confirmed＝他又說了一次的那幾條舊記憶：日期要更新成今天，不然她會說「你三個月前說膝蓋痛」，其實昨天才講過。
    無 client 或無既有記憶時，全部當 ADD（跟舊行為相容）。"""
    candidates = list(candidates or [])
    if not candidates:
        return {"add": [], "supersede": [], "noop": []}
    if not _client or not existing:
        return {"add": candidates, "supersede": [], "noop": []}

    # 只挑「跟候選語意相近」的既有記憶當對帳對象，控 token（不是整包塞）
    relevant = {}
    for cand in candidates:
        for it in retrieve(cand.get("content", ""), existing, limit=5):
            if it.get("id"):
                relevant.setdefault(it["id"], it)
    if not relevant:
        return {"add": candidates, "supersede": [], "noop": []}

    cand_txt = "\n".join(f"[{i}] ({c.get('type')}) {c.get('content')}" for i, c in enumerate(candidates))
    exist_txt = "\n".join(
        f"- id={it.get('id')} ({it.get('type')}) {it.get('content')}" for it in relevant.values()
    )
    prompt = f"新萃取的候選事實：\n{cand_txt}\n\n既有記憶：\n{exist_txt}"
    decisions = None
    for model in gemini_models.TEXT_MODELS:  # JSON 偶爾壞掉：換備援模型再問一次
        try:
            r = _client.models.generate_content(
                model=model,
                contents=[types.Content(role="user", parts=[types.Part(text=prompt)])],
                config=types.GenerateContentConfig(
                    system_instruction=_RECONCILE_SYS, response_mime_type="application/json"
                ),
            )
            decisions = (json.loads(r.text) or {}).get("decisions", [])
            break
        except Exception:
            decisions = None
    if decisions is None:
        return {"add": candidates, "supersede": [], "noop": []}

    add, supersede, noop, confirmed = [], [], [], []
    handled = set()
    valid_ids = set(relevant.keys())
    for d in decisions if isinstance(decisions, list) else []:
        try:
            i = int(d.get("i"))
        except (TypeError, ValueError):
            continue
        if i < 0 or i >= len(candidates) or i in handled:
            continue
        action = (d.get("action") or "ADD").upper()
        target = d.get("targetId") or ""
        if action == "SUPERSEDE" and target in valid_ids:
            supersede.append({"new": candidates[i], "oldId": target})
        elif action == "NOOP":
            noop.append(candidates[i])
            if target in valid_ids:
                confirmed.append(target)
        else:
            add.append(candidates[i])
        handled.add(i)
    # 沒被 LLM 提到的候選 → 保底當 ADD（絕不因對帳失誤而漏記）
    for i, c in enumerate(candidates):
        if i not in handled:
            add.append(c)
    return {"add": add, "supersede": supersede, "noop": noop, "confirmed": confirmed}


def consolidate(items, sim_threshold=0.9):
    """整理員：① 剪掉低價值（一次性閒聊、低分）② 合併重複／語意近重複（同類、意思幾乎一樣，留較優的）。
    回傳 (整理後清單, 報告)。之後由背景管家腦定期呼叫。"""
    items = [dict(it) for it in (items or [])]

    def keepscore(it):
        return (float(it.get("importance", 0.5) or 0.5), float(it.get("confidence", 0.5) or 0.5))

    now = datetime.datetime.now(datetime.timezone.utc)
    pruned, kept = [], []
    for it in items:
        imp = float(it.get("importance", 0.5) or 0.5)
        age = _age_days(it.get("updatedAt") or it.get("createdAt"), now)
        expired = False
        if age is not None:
            vd = it.get("validDays")
            if vd:  # 明訂壽命的、過期就忘
                try:
                    expired = age > float(vd)
                except (TypeError, ValueError):
                    expired = False
            elif it.get("tier") == "today" and age > 2:  # 當天狀態：隔天就該淡出
                expired = True
            elif it.get("type") == "temporary_event" and age > 14 and imp < 0.5:  # 兩週前的一次性閒事、又不重要
                expired = True
        if expired or (it.get("type") == "temporary_event" and imp < 0.3):
            pruned.append(it)
        else:
            kept.append(it)

    kept.sort(key=keepscore, reverse=True)  # 較優的排前、優先保留
    result, merged, vecs = [], [], {}
    for it in kept:
        content = it.get("content", "")
        vec = _embed(content)
        dup_of = None
        for idx, r in enumerate(result):
            if r.get("type") != it.get("type"):
                continue
            if content and content == r.get("content"):
                dup_of = r
                break
            rv = vecs.get(idx)
            if vec and rv and _cosine(vec, rv) >= sim_threshold:
                dup_of = r
                break
        if dup_of is None:
            vecs[len(result)] = vec
            result.append(it)
        else:
            merged.append(it)

    report = {
        "before": len(items),
        "after": len(result),
        "prunedLowValue": len(pruned),
        "mergedDuplicates": len(merged),
    }
    return result, report


_PROFILE_SYS = """你是沐寧的側寫員。讀「關於這位長輩的所有記憶」，合成一張『這個人現在是誰』的側寫，
給陪伴 AI（寧寧）主動關心時用。要溫暖、具體、講當下的他，不要條列一堆流水帳。
只回 JSON 物件，欄位：
- who：一句話核心（名字／家人／慢性病／喪偶等定義他的事）
- recent：近況（最近在幹嘛、生活發生什麼）
- moodTrend：心情走向（最近偏什麼情緒；沒線索就寫「平穩」）
- caresAbout：最在乎的 2-3 件事（陣列）
- intoLately：最近迷什麼／喜歡什麼 2-3 個（陣列）
- openingIdeas：寧寧可以主動開口關心／聊的 2-3 個點子（陣列，親切口語，像家人問候）
- livesIn：他自己講過的居住地，照他講的原話寫（例：「台北市南港區」「南港區興南街」「高雄跟兒子住」）。
  ⚠ 只寫「他現在住哪」——去過、想去、家人住哪都不算。他從沒講過就留空字串，不要從姓氏、口音或任何線索猜。
沒有足夠資訊的欄位就給空字串或空陣列，不要瞎編。"""


def build_living_profile(items):
    """活的側寫：讀所有記憶 → 合成一張「這位長輩現在是誰」（近況／心情走向／最在乎／最近迷什麼／可主動開口的點子）。
    餵給主動開口與人格。回 dict。"""
    if not _client or not items:
        return {}
    by_tier = {"core": [], "long": [], "recent": [], "today": []}
    for it in items:
        tier = it.get("tier") if it.get("tier") in by_tier else "recent"
        by_tier[tier].append(it.get("content", ""))
    lines = []
    for tier, label in (("core", "核心（你是誰）"), ("long", "長期（重要事件/喜好）"),
                        ("recent", "近況"), ("today", "今天")):
        if by_tier[tier]:
            lines.append(f"【{label}】\n" + "\n".join(f"- {c}" for c in by_tier[tier] if c))
    digest = "\n\n".join(lines)
    if not digest.strip():
        return {}
    profile = None
    for model in gemini_models.TEXT_MODELS:  # JSON 偶爾壞掉：換備援模型再問一次
        try:
            r = _client.models.generate_content(
                model=model,
                contents=[types.Content(role="user", parts=[types.Part(text="這位長輩的記憶：\n" + digest)])],
                config=types.GenerateContentConfig(
                    system_instruction=_PROFILE_SYS, response_mime_type="application/json"
                ),
            )
            profile = json.loads(r.text)
            break
        except Exception:
            profile = None
    if profile is None:
        return {}
    if not isinstance(profile, dict):
        return {}
    return {
        "who": (profile.get("who") or "").strip(),
        "recent": (profile.get("recent") or "").strip(),
        "moodTrend": (profile.get("moodTrend") or "").strip(),
        "caresAbout": [str(x).strip() for x in (profile.get("caresAbout") or []) if str(x).strip()][:3],
        "intoLately": [str(x).strip() for x in (profile.get("intoLately") or []) if str(x).strip()][:3],
        "openingIdeas": [str(x).strip() for x in (profile.get("openingIdeas") or []) if str(x).strip()][:3],
        "basedOnMemories": len(items),
    }


def migrate_profile(profile):
    """收斂：把舊的中文側寫 `user_profile`（稱呼/年紀/住在/喜好/回憶/興趣權重）
    轉成新記憶候選，之後併進 `memory_items`（單一來源）。"""
    profile = profile or {}
    out = []
    call = (profile.get("稱呼") or "").strip()
    age = str(profile.get("年紀") or "").strip()
    live = (profile.get("住在") or "").strip()
    bits = []
    if call:
        bits.append(f"稱呼「{call}」")
    if age:
        bits.append(f"{age}歲")
    if live:
        bits.append(f"住在{live}")
    if bits:
        out.append({"type": "identity", "tier": "core", "content": "長輩" + "、".join(bits),
                    "importance": 0.9, "confidence": 0.8, "sensitivity": "normal"})
    for like in (profile.get("喜好") or []):
        if str(like).strip():
            out.append({"type": "preference", "tier": "long", "content": f"長輩喜歡{str(like).strip()}",
                        "importance": 0.6, "confidence": 0.75, "sensitivity": "normal"})
    for mem in (profile.get("回憶") or []):
        if str(mem).strip():
            out.append({"type": "relationship", "tier": "long", "content": f"長輩說過：{str(mem).strip()}",
                        "importance": 0.75, "confidence": 0.7, "sensitivity": "normal"})
    for topic, w in (profile.get("興趣權重") or {}).items():
        try:
            imp = max(0.3, min(1.0, 0.5 + float(w) * 0.1))
        except Exception:
            imp = 0.5
        out.append({"type": "topic_interest", "tier": "long", "content": f"長輩對「{topic}」有興趣（權重 {w}）",
                    "importance": round(imp, 2), "confidence": 0.7, "sensitivity": "normal"})
    return out


if __name__ == "__main__":
    demo = [
        {"role": "user", "text": "寧寧，我孫子小寶下個月要結婚了，我最近膝蓋不太好，晚上都在追韓劇"},
        {"role": "model", "text": "哈囉，我聽見了，你慢慢說，我都在。"},
        {"role": "user", "text": "嗯今天天氣不錯"},
    ]
    print("萃取結果（應有孫子結婚/膝蓋/韓劇，不該有『哈囉』）：")
    for m in extract(demo):
        print(" -", m)

# -*- coding: utf-8 -*-
"""接通前先把「他自己的藥名、醫院」交給聽寫，讓她聽得懂。

為什麼要有這支（2027-01-01）：
  藥名和醫院是最難聽對的字。12/24 用正式設定實測（合成聲）：「脈優、冠脂妥、昀蓁」這類詞
  18 個只聽對 6 個（脈優→麥優、冠脂妥→關之託），她回話也跟著念錯；先給名字之後 18 個全對。
  出處：EdwardTseng33/Munea#912。

四條界線：
  1. 只收他自己設的用藥與回診，而且只給 1.0.75 以後的 App：那一版起的同意畫面才寫明「用藥、回診…
     聊天時會交給 Google 的 AI 處理」（沒按同意進不了 App）。更早的版本沒寫到，不帶。
     家人的名字到現在都沒有寫到，不收。
  2. 只放進聽寫提示，不放進她的說明書：她不會因此主動念出藥名，外面也塞不進一句指令。
  3. 每個詞先洗過：只留文字，去掉劑量與符號，太長的整個不要（那是備註，不是名字）。
  4. 詞本身不寫進紀錄，只寫幾個。

全是純函式，不碰網路；大腦（server.py）撈資料，語音主機（live_voice_server.py）拿去用。
"""
import os
import re
import unicodedata
from datetime import date, timedelta

MAX_TERMS = 12          # 一個人同時吃的藥加上近期回診，十二個夠用；多了會稀釋重點
MAX_LEN = 16            # 「亞東紀念醫院心臟血管內科」12 個字；再長多半是備註
KEEP_PAST_VISIT_DAYS = 30   # 剛看完的醫院，這一個月還常會聊到
CONSENT_SINCE = (1, 0, 75)

# 光講「藥」「回診」聽寫本來就會，佔位子沒有用
_GENERIC = {
    "藥", "用藥", "吃藥", "藥品", "藥物", "回診", "看診", "看醫生", "門診", "複診", "醫院", "診所",
    "routine reminder", "medicine", "medication", "visit", "doctor", "appointment",
    "薬", "お薬", "通院", "受診", "病院",
}
_SPLIT = re.compile(r"[()\[\]{}<>（）【】「」『』《》〈〉、,，;；/／\\|｜\n\r\t:：+＋&＆]+")
_DOSE = re.compile(
    r"(?<![A-Za-z0-9])\d+(?:\.\d+)?\s*"
    r"(?:mcg|mg|ml|iu|cc|g|毫克|微克|公克|毫升|單位|顆|錠|粒|片|包|匙|滴|次|天|日|週|%)"
    r"(?![A-Za-z])", re.I)
_VISIT_TAIL = re.compile(r"(?:回診|看診|複診|門診|掛號|看醫生)+$")
_HOSPITAL = re.compile(r"^(.{2,12}?(?:醫院|診所|衛生所|醫學中心))(.*)$")


def enabled():
    """出事時一個設定就能關掉，不必重新上線程式。"""
    return os.environ.get("MUNEA_VOICE_CALL_TERMS", "1").strip() != "0"


def consented(client_release):
    """這通的 App（"1.0.80+578"）是不是問過新版同意。看不懂版本就當作沒有。"""
    found = re.match(r"(\d{1,4})\.(\d{1,4})\.(\d{1,4})(?!\d)", str(client_release or ""))
    return bool(found) and tuple(map(int, found.groups())) >= CONSENT_SINCE


def _clean(raw):
    """一段文字 → 一個乾淨的詞；不像名字就回空字串。"""
    text = "".join(ch if (ch.isalnum() or ch in " -") else " " for ch in str(raw or ""))
    text = re.sub(r"\s+", " ", text).strip(" -")
    if not 2 <= len(text) <= MAX_LEN or text.casefold() in _GENERIC:
        return ""
    if not any(ch.isalpha() for ch in text):      # 只剩數字
        return ""
    return text


def _pieces(title):
    """「脈優（血壓藥）5mg」→ 脈優、血壓藥。"""
    text = unicodedata.normalize("NFKC", str(title or ""))[:120]
    return [_DOSE.sub(" ", part) for part in _SPLIT.split(text)]


def _visit_pieces(title):
    """「亞東醫院心臟科回診」→ 亞東醫院、心臟科。"""
    out = []
    for part in _pieces(title):
        part = _VISIT_TAIL.sub("", part.strip())
        found = _HOSPITAL.match(part)
        out.extend(found.groups() if found else (part,))
    return out


def _dedupe(values):
    seen, out = set(), []
    for value in values:
        term = _clean(value)
        if term and term.casefold() not in seen:
            seen.add(term.casefold())
            out.append(term)
        if len(out) >= MAX_TERMS:
            break
    return out


def from_reminders(reminders, today):
    """大腦用：他自己設的提醒 → 名字清單。藥排前面，回診照離今天的遠近排。

    today＝"YYYY-MM-DD"（台灣日期）。過了一個月以上的回診不收。
    """
    meds, visits = [], []
    try:
        day = date.fromisoformat(str(today)[:10])
    except ValueError:
        day = None
    for item in reminders or []:
        if not isinstance(item, dict) or item.get("status") not in (None, "active"):
            continue
        if item.get("type") == "medication":
            meds.extend(_pieces(item.get("title")))
        elif item.get("type") == "check_in":
            try:
                when = date.fromisoformat(str((item.get("schedule") or {}).get("date"))[:10])
            except ValueError:
                continue                          # 沒有日期＝不是回診
            if day and when < day - timedelta(days=KEEP_PAST_VISIT_DAYS):
                continue
            visits.append((abs((when - day).days) if day else 0, item.get("title")))
    visits.sort(key=lambda pair: pair[0])
    return _dedupe(meds + [piece for _, title in visits for piece in _visit_pieces(title)])


def accept(raw):
    """語音主機用：大腦送來的清單再洗一次。格式不對就當作沒有。"""
    if not enabled() or not isinstance(raw, list):
        return []
    return _dedupe(value for value in raw[:MAX_TERMS * 2] if isinstance(value, str))

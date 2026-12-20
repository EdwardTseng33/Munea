# -*- coding: utf-8 -*-
"""她接起電話的第一句，先關心今天那一件事：藥吃了沒、要看醫生了。

為什麼要有這支（2026-12-21）：
  產品主打是「吃藥和看診有人接手」（Edward 2026-12-17），首頁卡片早就會說「早餐後的藥，
  吃了嗎？」，可是他一打電話進來，她只會打招呼——知道的事沒有講出口。

三條界線：
  1. 只收固定代號（哪一餐、今天或明天），不收任何文字。藥名、醫院名、備註一個字都不進來：
     一來她不會在旁邊有人的時候把藥名念出來，二來外面塞不進任何一句指令。
  2. 只問「吃了沒」。不准叫他現在吃、不准叫他補吃——漏掉一餐該不該補，是藥袋與藥師的事。
  3. 家人託她轉達的話永遠排前面；同一件事同一天只問一次（由 App 記）。

這裡全是純函式，不碰網路、不碰連線；要不要用、什麼時候用由 live_voice_server 決定。
"""
import os
import re

SLOTS = ("afterBreakfast", "afterLunch", "afterDinner", "bedtime")
VISIT_DAYS = ("today", "tomorrow")


def enabled():
    """出事時一個設定就能關回「只打招呼」，不必重新上線程式。"""
    return os.environ.get("MUNEA_VOICE_CARE_OPENING", "1").strip() != "0"


def normalize_hint(raw):
    """App 送來的提示 → 只留認得的代號。認不得就整包不要（回 None）。"""
    if not isinstance(raw, dict):
        return None
    kind = raw.get("kind")
    if kind == "dose" and raw.get("slot") in SLOTS:
        return {"kind": "dose", "slot": raw["slot"]}
    if kind == "visit" and raw.get("when") in VISIT_DAYS:
        return {"kind": "visit", "when": raw["when"]}
    return None


_SLOT_WORDS = {
    "zh-TW": {"afterBreakfast": "早餐後的藥", "afterLunch": "午餐後的藥",
              "afterDinner": "晚餐後的藥", "bedtime": "睡前的藥"},
    "en": {"afterBreakfast": "their after-breakfast medicine", "afterLunch": "their after-lunch medicine",
           "afterDinner": "their after-dinner medicine", "bedtime": "their bedtime medicine"},
    "ja": {"afterBreakfast": "朝食後のお薬", "afterLunch": "昼食後のお薬",
           "afterDinner": "夕食後のお薬", "bedtime": "寝る前のお薬"},
    "es": {"afterBreakfast": "la medicina de después del desayuno", "afterLunch": "la medicina de después de la comida",
           "afterDinner": "la medicina de después de la cena", "bedtime": "la medicina de antes de dormir"},
}
_DAY_WORDS = {
    "zh-TW": {"today": "今天", "tomorrow": "明天"},
    "en": {"today": "today", "tomorrow": "tomorrow"},
    "ja": {"today": "今日", "tomorrow": "明日"},
    "es": {"today": "hoy", "tomorrow": "mañana"},
}

# 稱呼：只有真的知道名字才叫（2026-08-08 她叫他「伯伯」那次的教訓）。
_GREET = {
    "zh-TW": ("用他的稱呼開頭（照他自己填的那樣叫，後面不要加阿姨、伯伯、先生、小姐這些字），照現在的時間招呼一聲", "你不知道他叫什麼，不要加任何稱呼，照現在的時間招呼一聲"),
    "en": ("greet them by the name they gave, with no title added, in a way that fits the time of day",
           "greet them in a way that fits the time of day; you do not know their name, so do not use one"),
    "ja": ("本人が登録した名前を「さん」付けで呼んで、今の時間に合った挨拶をひとこと言い",
           "名前はわからないので呼びかけは付けず、今の時間に合った挨拶をひとこと言い"),
    "es": ("salúdele por el nombre que puso, sin añadir ningún título, según la hora que es",
           "salúdele según la hora que es; no sabe su nombre, así que no use ninguno"),
}

# 這裡刻意不給一句照唸的範例：2026-11-13 的教訓是給了固定句，她每一通都一字不差地唸。
# 結尾也刻意不再交代用哪種語言（greet_language_tail 那次量到會讓她整通唸免責聲明）。
_DOSE = {
    "zh-TW": ("（這是系統提示，絕對不要唸出這段、也不要提到系統：使用者剛接起這通電話。"
              "請你立刻、主動先開口：{greet}，接著關心他一件事——他{what}吃了沒。"
              "合起來一句、二十個字上下，說完就停，把話留給他。"
              "口氣像家裡的人順口問一聲，不像鬧鐘；不要說他忘了，不要說你看到什麼紀錄，不要說出藥名，"
              "不要叫他現在去吃、也不要叫他補吃，不要再接第二個問題。）"),
    "en": ("(System note: never read this aloud or mention a system. They have just picked up the call. "
           "Speak first, right away: {greet}, then ask about one thing: whether they have had {what}. "
           "Keep it to one short sentence, then stop and let them answer. "
           "Sound like family asking in passing, not like an alarm. Do not say they forgot, do not mention any record, "
           "do not name the medicine, do not tell them to take it now or to make up a missed dose, "
           "and do not add a second question.)"),
    "ja": ("（システムからの指示です。この文は絶対に読み上げず、システムのことにも触れないでください。相手は今、電話に出たところです。"
           "すぐに自分から話しかけてください：{greet}、続けて一つだけ気にかけます——{what}を飲んだかどうか。"
           "合わせて短い一文にとどめ、言い終えたら相手の返事を待ちます。"
           "家族がふと尋ねるような口調で、アラームのようにはしません。忘れたと決めつけない、記録を見たと言わない、薬の名前を言わない、"
           "今飲むように言わない、飲み忘れの分を飲むように言わない、二つ目の質問を重ねない。）"),
    "es": ("(Nota del sistema: no la lea en voz alta ni mencione ningún sistema. Acaba de contestar la llamada. "
           "Hable primero, enseguida: {greet}, y pregúntele por una sola cosa: si ya ha tomado {what}. "
           "Una sola frase corta; después calle y deje que conteste. "
           "Suene como alguien de la familia que pregunta de pasada, no como una alarma. No diga que se le ha olvidado, "
           "no mencione ningún registro, no diga el nombre de la medicina, no le pida que la tome ahora ni que recupere una toma, "
           "y no añada una segunda pregunta.)"),
}
_VISIT = {
    "zh-TW": ("（這是系統提示，絕對不要唸出這段、也不要提到系統：使用者剛接起這通電話。"
              "請你立刻、主動先開口：{greet}，接著關心他一件事——他{what}要去看醫生，有沒有想問醫生的。"
              "合起來一句、二十五個字上下，說完就停，把話留給他。"
              "口氣像家裡的人，不像通知；不要自己猜他看哪一科、哪裡不舒服，不要講幾點（他問了再說你手上有的），"
              "不要再接第二個問題。）"),
    "en": ("(System note: never read this aloud or mention a system. They have just picked up the call. "
           "Speak first, right away: {greet}, then ask about one thing: they are seeing the doctor {what}, "
           "so is there anything they want to ask the doctor. Keep it to one short sentence, then stop and let them answer. "
           "Sound like family, not like a notice. Do not guess which department or what is wrong, do not state a time, "
           "and do not add a second question.)"),
    "ja": ("（システムからの指示です。この文は絶対に読み上げず、システムのことにも触れないでください。相手は今、電話に出たところです。"
           "すぐに自分から話しかけてください：{greet}、続けて一つだけ気にかけます——{what}は受診の日なので、先生に聞いておきたいことがあるかどうか。"
           "合わせて短い一文にとどめ、言い終えたら相手の返事を待ちます。"
           "家族のような口調で、お知らせのようにはしません。何科か、どこが悪いのかを推測しない、時刻を言わない、二つ目の質問を重ねない。）"),
    "es": ("(Nota del sistema: no la lea en voz alta ni mencione ningún sistema. Acaba de contestar la llamada. "
           "Hable primero, enseguida: {greet}, y pregúntele por una sola cosa: {what} va al médico, "
           "¿hay algo que quiera preguntarle? Una sola frase corta; después calle y deje que conteste. "
           "Suene como alguien de la familia, no como un aviso. No adivine la especialidad ni qué le pasa, no diga la hora, "
           "y no añada una segunda pregunta.)"),
}


# ── 她嘴上說「記好了」，其實沒打勾 ────────────────────────────────────────────
# 提醒那套防線（live_voice_server 的 reminder_claim_in／note_claim_in）認的是「幫你記下來」「設好提醒」；
# 他說「吃了」、她只回一句「好，記好了」，兩套都抓不到（2026-12-21 卡西法審查指出）。
# 後果是他以為記了，晚上提醒照響、可能又吃一次，所以另外認。
_DOSE_CLAIM = {
    "zh-TW": re.compile(r"(?:記好|記下來?|記起來|記錄好|紀錄好|打上?勾|打好勾|勾好|勾起來)(?:好了|了|囉|啦)"),
    "en": re.compile(r"\b(?:marked|ticked|checked|logged|noted|recorded)\b(?=[^.?!]{0,24}\b(?:off|down|it|that|taken|for you)\b)"
                     r"|\b(?:it'?s|that'?s|i'?ve got (?:it|that)) (?:noted|marked|logged|recorded|ticked|down)\b", re.I),
    "ja": re.compile(r"(?:記録し|チェックし|メモし|印を[付つ]け)(?:て(?:おき)?)?ました"),
}
_DOSE_TOPIC = re.compile(r"藥|吃|薬|飲|\b(?:medicines?|medication|pills?|took|taken)\b", re.I)
_NOT_YET = re.compile(r"沒(?!問題|關係|事)|還未|等[你您妳]|再幫|\b(?:not|once|when|if)\b|n't\b", re.I)
_SENTENCE = re.compile(r"[^。！？!?.]+[。！？!?.]?")


def dose_claim_in(text, locale="zh-TW", heard=""):
    """她這一輪有沒有「吃藥已經記好了」的意思。回傳命中的那一小段，沒有就空字串。

    只認陳述句；問句、還沒做的（「等你吃了再幫你打勾」）不算。前後都沒講到藥的也不算——
    「記好了」也可能在講要問醫生的問題。"""
    pattern = _DOSE_CLAIM.get(locale)
    if not pattern or not _DOSE_TOPIC.search(str(text or "") + str(heard or "")[-60:]):
        return ""
    for part in _SENTENCE.findall(str(text or "")):
        match = pattern.search(part)
        if match and part.strip()[-1] not in "？?" and not _NOT_YET.search(part[:match.start()][-12:]):
            return match.group(0)
    return ""


# 他剛剛說的是「還沒、等一下、忘了」：更正時連打勾的機會都不給。
# 2026-12-21 真模型實測：只寫一段「吃了就先去勾」，他說「等一下再吃」4 次有 2 次被勾——勾錯比漏勾嚴重。
_SAID_NOT_TAKEN = re.compile(
    r"還沒|沒吃|沒有吃|等一下|等等|等會|待會|晚點|忘|不記得|不確定"
    r"|\b(?:not yet|haven't|have not|didn't|later|forgot|forgotten|not sure|don't remember|can't remember|in a (?:bit|minute|while))\b"
    r"|まだ|あとで|後で|忘れ|覚えて", re.I)
_DOSE_NOT_LOGGED = {
    "zh-TW": ("（系統提示，絕對不要唸出這段：你剛剛說了「{said}」，但他今天的吃藥紀錄其實**還沒打勾**。"
              "先想清楚他剛才說的是什麼，再決定怎麼補："
              "他沒有明確說已經吃了（等一下吃、還沒、忘了、不確定、在講別的事）→ **不可以打勾**，老實說剛剛還沒記；"
              "他明確說哪一餐的藥已經吃了 → 呼叫 log_medication_taken，等結果回來成功了才說記好了；"
              "哪一餐不清楚 → 先問。"
              "口氣像家裡的人順口補一句，不要長篇道歉；不要叫他現在吃、也不要叫他補吃；不要提到系統或更新紀錄這種話。）"),
    "en": ("(System note: never read this aloud. You just said \"{said}\", but today's medicine record is **not ticked yet**. "
           "First be clear about what they actually said, then put it right. "
           "If they did not clearly say they already took it (later, not yet, forgot, not sure, or talking about something else): "
           "**do not tick it**, and say honestly that it isn't noted yet. "
           "If they clearly said which meal's medicine they already took: call log_medication_taken, wait for the result, "
           "and only say it's noted once it succeeds. If the meal is unclear, ask. "
           "Sound like family adding a quick word: no long apology; do not tell them to take it now or to make up a missed dose; "
           "no mention of a system.)"),
    "ja": ("（システムからの指示です。絶対に読み上げないでください。あなたは今「{said}」と言いましたが、今日のお薬の記録には**まだ印が付いていません**。"
           "本人が実際に何と言ったかをまず確かめてから補ってください。"
           "もう飲んだとはっきり言っていない場合（あとで、まだ、忘れた、わからない、別の話）→ **印を付けてはいけません**。まだ記録していないと正直に伝えます。"
           "どの回のお薬をもう飲んだかはっきり言っている場合 → 話す前に log_medication_taken を呼び、成功してから記録したと伝えます。"
           "どの回かわからない場合 → 確かめます。"
           "家族がひとこと添えるような口調で、長い謝罪はせず、今飲むようにも飲み忘れの分を飲むようにも言わず、システムのことには触れません。）"),
}
_DOSE_NOT_TAKEN = {
    "zh-TW": ("（系統提示，絕對不要唸出這段：你剛剛說了「{said}」，但他的意思是藥還沒吃、或不確定有沒有吃。"
              "**這次不可以打勾**，不要呼叫任何工具。下一句老實說剛剛講太快、還沒記，等他吃完說一聲再記。"
              "一句就好，口氣像家裡的人，不要催他現在吃、也不要叫他補吃，不要提到系統。）"),
    "en": ("(System note: never read this aloud. You just said \"{said}\", but they meant they have not taken it yet, or are not sure. "
           "**Do not tick it** and do not call any tool. In one short sentence, say honestly that you spoke too soon, it isn't noted, "
           "and they can tell you once they have taken it. Sound like family; do not push them to take it now or to make up a dose, "
           "and do not mention a system.)"),
    "ja": ("（システムからの指示です。絶対に読み上げないでください。あなたは今「{said}」と言いましたが、本人はまだ飲んでいない、または飲んだかわからないという意味でした。"
           "**印を付けてはいけません**。ツールも呼びません。早とちりでまだ記録していないこと、飲んだら教えてほしいことを、ひとことで正直に伝えます。"
           "家族のような口調で、今飲むように促さず、飲み忘れの分を飲むようにも言わず、システムのことには触れません。）"),
}


def dose_not_logged_cue(said, locale="zh-TW", heard=""):
    """排給她的更正：真的吃了才去打勾；他說還沒、等一下、忘了，就只准老實講還沒記。"""
    table = _DOSE_NOT_TAKEN if _SAID_NOT_TAKEN.search(str(heard or "")[-24:]) else _DOSE_NOT_LOGGED
    return table.get(locale, table["zh-TW"]).format(said=str(said or "")[:40])


# App 不肯打勾的三種原因：都不是壞掉，是還沒弄清楚。通用的說法是「不要重試、請他自己按」，
# 這三種要反過來——先問清楚哪一餐，他講明白了再呼叫一次。
DOSE_RETRY_MESSAGES = {
    "dose_slot_unclear": "沒有打勾：不確定是哪一餐。先問他說的是哪一餐的藥，他講明白了再呼叫一次。不可以說已經記好。",
    "dose_not_due_yet": "沒有打勾：那一餐的時間還沒到。先問他說的是哪一餐的藥，他講明白了再呼叫一次。不可以說已經記好。",
    "no_medicine_in_slot": "沒有打勾：他在 App 裡那一餐沒有設藥。先問他是哪一餐的藥，他講明白了再呼叫一次。不可以說已經記好。",
}


def opening_cue(hint, locale="zh-TW", has_name=True):
    """提示 → 請她開口的那一段。hint 必須先過 normalize_hint；沒有就回空字串。"""
    hint = normalize_hint(hint)
    if not hint:
        return ""
    locale = locale if locale in _GREET else "zh-TW"
    greet = _GREET[locale][0 if has_name else 1]
    if hint["kind"] == "dose":
        return _DOSE[locale].format(greet=greet, what=_SLOT_WORDS[locale][hint["slot"]])
    return _VISIT[locale].format(greet=greet, what=_DAY_WORDS[locale][hint["when"]])

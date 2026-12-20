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

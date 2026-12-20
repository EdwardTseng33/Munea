"""Small, testable helpers for Voice's controlled current-information lookup."""

import re


TOOL_NAME = "search_current_information"
CUE_TEXT = "我幫你查一下"
MAX_QUERY_CHARS = 320
MAX_RESULT_CHARS = 1200
SUPPORTED_LOCALES = ("zh-TW", "en", "ja", "es")

_MARKDOWN_LINK_RE = re.compile(r"\[([^\]]+)\]\(https?://[^)]+\)", re.IGNORECASE)
_URL_RE = re.compile(r"https?://\S+", re.IGNORECASE)
_CITATION_RE = re.compile(r"\[(?:\d+(?:\s*[-,]\s*\d+)*|cite[^\]]*)\]", re.IGNORECASE)


def normalize_query(value):
    return " ".join(str(value or "").split())[:MAX_QUERY_CHARS]


def normalize_locale(locale):
    raw = str(locale or "").strip().replace("_", "-")
    if raw in SUPPORTED_LOCALES:
        return raw
    lowered = raw.lower()
    if lowered.startswith("zh"):
        return "zh-TW"
    if lowered.startswith("ja"):
        return "ja"
    if lowered.startswith("es"):
        return "es"
    if lowered.startswith("en"):
        return "en"
    return "zh-TW"


_REQUEST_TEMPLATES = {
    "zh-TW": {
        "location": "使用者所在地脈絡：{location}\n",
        "question": "問題：{query}\n",
        "intro": "請使用 Google Search 查證下列問題，整理成可交給語音助理回答的繁體中文材料。\n",
        "rules": (
            "規則：只寫查得到的資訊；地點或店家問題優先核對名稱、區域與近期營業狀態；"
            "最多五個重點、不要附網址、不要寫成對使用者說話的開場，也不要捏造親身經驗；"
            "每個重點都寫成口語、可以直接照著念出來的完整句子，不要用條列符號（一、二、-、•），"
            "也不要用書面體或報告用語（例如「綜上所述」「根據查詢結果」「以下」）。"
        ),
    },
    "en": {
        "location": "User location context: {location}\n",
        "question": "Question: {query}\n",
        "intro": (
            "Use Google Search to verify the question below and prepare clear English material "
            "that a voice assistant can say naturally.\n"
        ),
        "rules": (
            "Rules: include only verified information. For places or businesses, prioritize the exact name, "
            "area, and recent operating status. Use at most five concise points, omit URLs, do not add a "
            "user-facing opening, and never invent personal experience. Write complete, conversational "
            "sentences that can be spoken aloud. Do not use bullets or report-style phrases."
        ),
    },
    "ja": {
        "location": "ユーザーの所在地情報：{location}\n",
        "question": "質問：{query}\n",
        "intro": (
            "Google Search で次の質問を確認し、音声アシスタントが自然に話せる日本語の材料にまとめてください。\n"
        ),
        "rules": (
            "ルール：確認できた情報だけを書いてください。場所や店舗については、正式名称、地域、"
            "最近の営業状況を優先して確認してください。内容は五つ以内に絞り、URL、ユーザーへの前置き、"
            "架空の体験談は入れないでください。箇条書きや報告書調ではなく、そのまま声に出せる自然な"
            "会話文で書いてください。"
        ),
    },
    "es": {
        "location": "Contexto de ubicación del usuario: {location}\n",
        "question": "Pregunta: {query}\n",
        "intro": (
            "Usa Google Search para verificar la siguiente pregunta y prepara información clara en español "
            "que un asistente de voz pueda decir de forma natural.\n"
        ),
        "rules": (
            "Reglas: incluye solo información verificada. Para lugares o negocios, comprueba primero el nombre "
            "exacto, la zona y el estado de apertura reciente. Resume en un máximo de cinco ideas, omite URL, "
            "no añadas una introducción dirigida al usuario ni inventes experiencias personales. Escribe frases "
            "completas y conversacionales que se puedan decir en voz alta, sin viñetas ni tono de informe."
        ),
    },
}


def build_request(query, location=None, locale="zh-TW"):
    clean_query = normalize_query(query)
    clean_location = " ".join(str(location or "").split())[:80]
    template = _REQUEST_TEMPLATES[normalize_locale(locale)]
    location_line = (
        template["location"].format(location=clean_location)
        if clean_location else ""
    )
    return (
        template["intro"]
        + location_line
        + template["question"].format(query=clean_query)
        + template["rules"]
    )


# 過場句去罐頭化（2026-07-25 · 語音優化週包）：先判斷問的是哪一類（天氣／新聞／
# 店家景點／其他），再從對應句庫挑一句——貼題、也不會每次都聽到同一句「我幫你查一下」。
CUE_CATEGORY_WEATHER = "weather"
CUE_CATEGORY_NEWS = "news"
CUE_CATEGORY_STORE = "store"
CUE_CATEGORY_OTHER = "other"

_TOPIC_KEYWORDS = {
    "zh-TW": {
        CUE_CATEGORY_WEATHER: (
            "天氣", "氣溫", "下雨", "會不會冷", "會不會熱", "颱風", "紫外線",
            "空氣品質", "空品", "濕度",
        ),
        CUE_CATEGORY_NEWS: ("新聞", "時事", "最近發生", "頭條", "選舉", "疫情", "股市", "股票"),
        CUE_CATEGORY_STORE: (
            "店", "餐廳", "小吃", "美食", "景點", "好玩", "推薦", "營業", "還開嗎",
            "開了嗎", "電影", "影城", "上映", "活動", "檔期", "門票", "旅遊", "玩什麼",
        ),
    },
    "en": {
        CUE_CATEGORY_WEATHER: (
            "weather", "temperature", "forecast", "rain", "cold", "hot", "storm",
            "air quality", "humidity",
        ),
        CUE_CATEGORY_NEWS: (
            "news", "headline", "latest update", "election", "outbreak", "stock market", "stocks",
        ),
        CUE_CATEGORY_STORE: (
            "restaurant", "cafe", "shop", "store", "food", "attraction", "recommend",
            "open now", "opening hours", "movie", "cinema", "event", "ticket", "travel",
        ),
    },
    "ja": {
        CUE_CATEGORY_WEATHER: (
            "天気", "気温", "予報", "雨", "寒い", "暑い", "台風", "紫外線", "空気質", "湿度",
        ),
        CUE_CATEGORY_NEWS: ("ニュース", "時事", "最新情報", "見出し", "選挙", "感染症", "株式市場", "株価"),
        CUE_CATEGORY_STORE: (
            "お店", "店舗", "レストラン", "カフェ", "グルメ", "観光", "おすすめ", "営業時間",
            "営業中", "映画", "映画館", "イベント", "チケット", "旅行",
        ),
    },
    "es": {
        CUE_CATEGORY_WEATHER: (
            "tiempo", "clima", "temperatura", "pronóstico", "lluvia", "frío", "calor",
            "tormenta", "calidad del aire", "humedad",
        ),
        CUE_CATEGORY_NEWS: (
            "noticias", "titular", "última hora", "elecciones", "brote", "bolsa", "acciones",
        ),
        CUE_CATEGORY_STORE: (
            "restaurante", "cafetería", "tienda", "comida", "atracción", "recomienda",
            "abierto", "horario", "cine", "película", "evento", "entrada", "viaje",
        ),
    },
}


def classify_query_topic(query, locale="zh-TW"):
    """粗略的關鍵字分類，只用來挑一句貼題的過場話，不影響實際查詢邏輯。
    順序有意義：天氣／新聞先判，店家／景點這個較寬的桶子放最後——
    避免「最近天氣新聞」這種句子先被店家關鍵字打到。"""
    text = str(query or "").casefold()
    preferred = normalize_locale(locale)
    locale_order = (preferred,) + tuple(
        candidate for candidate in SUPPORTED_LOCALES if candidate != preferred
    )
    for candidate in locale_order:
        keyword_groups = _TOPIC_KEYWORDS[candidate]
        for category in (
            CUE_CATEGORY_WEATHER,
            CUE_CATEGORY_NEWS,
            CUE_CATEGORY_STORE,
        ):
            if any(keyword.casefold() in text for keyword in keyword_groups[category]):
                return category
    return CUE_CATEGORY_OTHER


# 每類 2-3 句：短、口語、跟她的角色分寸一致（不裝熱情、不加語助詞）。CUE_TEXT 保留在
# other 池首位，向後相容任何還在直接引用這個常數當預設值的呼叫端。
CUE_PHRASES_BY_LOCALE = {
    "zh-TW": {
        CUE_CATEGORY_WEATHER: (
            "我幫你看一下天氣喔",
            "等我一下，我查查外面天氣",
            "好，我看一下天氣怎麼樣",
        ),
        CUE_CATEGORY_NEWS: (
            "我幫你看一下新聞",
            "等我一下，我查查看",
            "好，我看一下最近的消息",
        ),
        CUE_CATEGORY_STORE: (
            "好，我幫你看看",
            "我查一下這個喔",
            "等我一下，我看看",
        ),
        CUE_CATEGORY_OTHER: (
            CUE_TEXT,
            "等我一下，我查查看",
            "好，我看一下喔",
        ),
    },
    "en": {
        CUE_CATEGORY_WEATHER: (
            "Let me check the weather for you.",
            "One moment, I will check the weather.",
            "Okay, let me see what the weather is like.",
        ),
        CUE_CATEGORY_NEWS: (
            "Let me check the latest news.",
            "One moment, I will look that up.",
            "Okay, let me check the latest update.",
        ),
        CUE_CATEGORY_STORE: (
            "Okay, let me check that for you.",
            "I will look that up.",
            "One moment, let me take a look.",
        ),
        CUE_CATEGORY_OTHER: (
            "Let me check that for you.",
            "One moment, I will look that up.",
            "Okay, let me take a look.",
        ),
    },
    "ja": {
        CUE_CATEGORY_WEATHER: (
            "天気を確認しますね。",
            "少し待ってくださいね。天気を調べます。",
            "はい、今の天気を見てみます。",
        ),
        CUE_CATEGORY_NEWS: (
            "最新のニュースを確認しますね。",
            "少し待ってくださいね。調べてみます。",
            "はい、最近の情報を見てみます。",
        ),
        CUE_CATEGORY_STORE: (
            "はい、確認してみますね。",
            "その情報を調べますね。",
            "少し待ってくださいね。見てみます。",
        ),
        CUE_CATEGORY_OTHER: (
            "確認してみますね。",
            "少し待ってくださいね。調べてみます。",
            "はい、見てみますね。",
        ),
    },
    "es": {
        CUE_CATEGORY_WEATHER: (
            "Déjame consultar el tiempo.",
            "Un momento, voy a revisar el tiempo.",
            "De acuerdo, voy a ver qué tiempo hace.",
        ),
        CUE_CATEGORY_NEWS: (
            "Déjame consultar las últimas noticias.",
            "Un momento, voy a buscarlo.",
            "De acuerdo, voy a revisar la información más reciente.",
        ),
        CUE_CATEGORY_STORE: (
            "De acuerdo, voy a comprobarlo.",
            "Voy a buscar esa información.",
            "Un momento, déjame revisarlo.",
        ),
        CUE_CATEGORY_OTHER: (
            "Déjame comprobarlo.",
            "Un momento, voy a buscarlo.",
            "De acuerdo, déjame revisarlo.",
        ),
    },
}
CUE_PHRASES = CUE_PHRASES_BY_LOCALE["zh-TW"]


def cue_phrase(category, index=0, locale="zh-TW"):
    """挑一句貼題的過場話。用 index 而不是隨機——同一支電話裡連問兩次同類問題，
    輪到下一句而不是每次重骰；也讓這個函式維持純函式、好單元測試。"""
    locale_phrases = CUE_PHRASES_BY_LOCALE[normalize_locale(locale)]
    pool = locale_phrases.get(category) or locale_phrases[CUE_CATEGORY_OTHER]
    if not pool:
        return locale_phrases[CUE_CATEGORY_OTHER][0]
    return pool[index % len(pool)]


# 查太久（5.5 秒安撫句）同樣去罐頭化：原本固定一句，現在跟過場句一樣輪替。
WAIT_PHRASES_BY_LOCALE = {
    "zh-TW": (
        "還在幫你找喔，再等我一下。",
        "資料有點多，我再看一下喔。",
        "快好了，再等我幾秒喔。",
    ),
    "en": (
        "I am still looking. Give me another moment.",
        "There is a little more to check. I am still looking.",
        "Almost there. Give me a few more seconds.",
    ),
    "ja": (
        "まだ調べています。もう少し待ってくださいね。",
        "確認する情報が少し多いので、もう少し見ていますね。",
        "もうすぐです。あと少しだけ待ってくださいね。",
    ),
    "es": (
        "Todavía estoy buscando. Dame un momento más.",
        "Hay un poco más que revisar. Sigo buscando.",
        "Casi está. Dame unos segundos más.",
    ),
}
WAIT_PHRASES = WAIT_PHRASES_BY_LOCALE["zh-TW"]


def wait_phrase(index=0, locale="zh-TW"):
    pool = WAIT_PHRASES_BY_LOCALE[normalize_locale(locale)]
    return pool[index % len(pool)]


_FAILURE_INSTRUCTIONS = {
    "zh-TW": {
        "unavailable": "查詢服務暫時沒有回應。請直接用一句話跟用戶說現在查不到、建議晚點再問，然後繼續原本的聊天。不要再呼叫查詢工具。",
        "timeout": "查詢沒有回應。請用一句話跟用戶說現在查不到、之後再幫忙看，除非用戶再次主動要求，不要再呼叫查詢工具。",
        "failed": "查詢出了點狀況。請用一句話跟用戶說現在查不到、之後再幫忙看，除非用戶再次主動要求，不要再呼叫查詢工具。",
    },
    "en": {
        "unavailable": "The lookup service is temporarily unavailable. Tell the user in one sentence that you cannot check it right now, suggest trying later, then continue the conversation. Do not call the lookup tool again.",
        "timeout": "The lookup did not respond. Tell the user in one sentence that you cannot check it right now and can try again later. Do not call the lookup tool again unless the user asks.",
        "failed": "The lookup ran into a problem. Tell the user in one sentence that you cannot check it right now and can try again later. Do not call the lookup tool again unless the user asks.",
    },
    "ja": {
        "unavailable": "検索サービスが一時的に応答していません。今は確認できないことと、後でもう一度試せることを日本語で一文だけ伝え、そのまま会話を続けてください。検索ツールを再度呼び出さないでください。",
        "timeout": "検索から応答がありません。今は確認できず、後でもう一度調べられることを日本語で一文だけ伝えてください。ユーザーが改めて頼まない限り、検索ツールを再度呼び出さないでください。",
        "failed": "検索中に問題が起きました。今は確認できず、後でもう一度調べられることを日本語で一文だけ伝えてください。ユーザーが改めて頼まない限り、検索ツールを再度呼び出さないでください。",
    },
    "es": {
        "unavailable": "El servicio de búsqueda no responde temporalmente. Dile al usuario en una sola frase que no puedes comprobarlo ahora y que puede intentarlo más tarde; después continúa la conversación. No vuelvas a llamar a la herramienta de búsqueda.",
        "timeout": "La búsqueda no respondió. Dile al usuario en una sola frase que no puedes comprobarlo ahora y que podrás intentarlo más tarde. No vuelvas a llamar a la herramienta salvo que el usuario lo pida.",
        "failed": "La búsqueda tuvo un problema. Dile al usuario en una sola frase que no puedes comprobarlo ahora y que podrás intentarlo más tarde. No vuelvas a llamar a la herramienta salvo que el usuario lo pida.",
    },
}


def failure_instruction(reason, locale="zh-TW"):
    instructions = _FAILURE_INSTRUCTIONS[normalize_locale(locale)]
    return instructions.get(reason) or instructions["failed"]


_USER_RESUMED_INSTRUCTIONS = {
    "zh-TW": "使用者已經繼續說話。不要回答剛才的查詢，也不要說查詢失敗；直接聽最新一句，依最新內容自然接話。",
    "en": "The user has resumed speaking. Do not answer the earlier lookup or announce a failure; listen to the latest utterance and respond to that instead.",
    "ja": "ユーザーが話を再開しました。先ほどの検索には答えず、検索失敗とも言わず、最新の発話を聴いて自然に応じてください。",
    "es": "El usuario ha vuelto a hablar. No respondas a la búsqueda anterior ni anuncies un fallo; escucha lo último que ha dicho y responde a eso.",
}


def user_resumed_instruction(locale="zh-TW"):
    return _USER_RESUMED_INSTRUCTIONS[normalize_locale(locale)]


def _grounding_metadata(response):
    candidates = getattr(response, "candidates", None) or []
    if not candidates:
        return None
    return getattr(candidates[0], "grounding_metadata", None)


def source_count(response):
    grounding = _grounding_metadata(response)
    chunks = getattr(grounding, "grounding_chunks", None) if grounding is not None else None
    return len(chunks or [])


def sanitize_result(value):
    text = _MARKDOWN_LINK_RE.sub(r"\1", str(value or ""))
    text = _URL_RE.sub("", text)
    text = _CITATION_RE.sub("", text)
    text = re.sub(r"[ \t]{2,}", " ", text)
    text = re.sub(r"\n{3,}", "\n\n", text).strip()
    return text[:MAX_RESULT_CHARS]


def extract_result(response):
    text = sanitize_result(getattr(response, "text", ""))
    if not text:
        raise ValueError("lookup returned no answer material")
    sources = source_count(response)
    if sources < 1:
        raise ValueError("lookup returned no grounded sources")
    return {"text": text, "sources": sources}


# ── 系統代查（2026-12-04）──────────────────────────────────────────────────
# 「要不要查」改由伺服器聽字幕決定，不再交給語音模型自己判斷（3.8 常常沒查就照印象講）。
# 判斷寧可保守：誤查的代價是她突然講一段他沒問的東西；漏查還有第二道——她自己說了
# 「我查一下」，伺服器聽到也會補查（model_announced_lookup）。
CUE_CATEGORY_FOLLOWUP = "followup"   # 「還有沒有其他的」——要不一樣的
CUE_CATEGORY_DEEPER = "deeper"       # 「第二則多講一點」——同一件事要更細

# 前面不能接這些字，「檢查一下」「調查」「查房」不是要上網查。
_ZH_EXPLICIT_RE = re.compile(
    r"(?<![檢調審巡抽普盤追稽偵勘])(?:幫我查|查一下|查查|查看看|上網查|去查|查到)|搜尋|搜一下|google|估狗",
    re.IGNORECASE,
)
_ZH_TOPIC_RES = (
    (CUE_CATEGORY_NEWS, re.compile(r"新聞|時事|頭條|發生(?:了)?什麼(?:大)?事|有什麼大事")),
    (CUE_CATEGORY_WEATHER, re.compile(
        r"天氣|氣溫|氣象|幾度|會不會下雨|有沒有下雨|下雨嗎|要下雨|颱風|寒流|冷不冷|熱不熱|空氣品質|紫外線")),
    (CUE_CATEGORY_STORE, re.compile(
        r"電影|上映|院線|影城|片子|演唱會|展覽|有什麼活動|活動嗎|營業|幾點開|幾點關|有沒有開|還開嗎|開了嗎|門票|票價"
        r"|股價|股市|匯率|油價|金價|開獎|比分|賽程|比賽結果"
        r"|(?:附近|哪裡|哪家|推薦|有什麼|有沒有)[^，。？！\s]{0,8}(?:好吃|吃的|餐廳|小吃|美食|咖啡|景點|好玩|玩的)")),
)
_ZH_FOLLOWUP_RE = re.compile(r"還有(?:沒有|嗎|呢|別的|其他|哪)|其他的|別的呢|再(?:多)?(?:講|說|查)幾|更多")
_ZH_DEEPER_RE = re.compile(r"第[一二三四五六1-6][則個件條部家]|詳細|深入|多(?:講|說|聊)一點|講清楚|怎麼回事|為什麼會這樣")
_ZH_HEALTH_RE = re.compile(r"藥|醫生|醫院|血壓|血糖|症狀|副作用|保健|吃什麼補|病|痛|疼")

_EN_EXPLICIT_RE = re.compile(r"\b(?:look (?:it |that )?up|search|google|check online)\b", re.IGNORECASE)
_EN_TOPIC_RES = (
    (CUE_CATEGORY_NEWS, re.compile(r"\bnews\b|\bheadlines?\b|what(?:'s| is) happening", re.IGNORECASE)),
    (CUE_CATEGORY_WEATHER, re.compile(r"\bweather\b|\bforecast\b|\btemperature\b|going to rain|\btyphoon\b", re.IGNORECASE)),
    (CUE_CATEGORY_STORE, re.compile(
        r"\bmovies?\b|\bshowtimes?\b|\bcinema\b|\bconcerts?\b|\bexhibitions?\b|opening hours|\bopen (?:now|today)\b"
        r"|\brestaurants?\b|\bstock price\b|exchange rate", re.IGNORECASE)),
)
_EN_FOLLOWUP_RE = re.compile(r"\bany(?:thing| more| others?)\b|\bwhat else\b|\bmore of them\b", re.IGNORECASE)
_EN_DEEPER_RE = re.compile(r"\btell me more\b|\bmore about\b|\bthe (?:first|second|third|fourth|fifth|last) one\b|\bin detail\b", re.IGNORECASE)
_EN_HEALTH_RE = re.compile(r"\bmedicine|\bdrug|\bdoctor|\bsymptom|\bblood pressure|\bpain\b", re.IGNORECASE)

_JA_EXPLICIT_RE = re.compile(r"調べて|調べる|検索|ググ")
_JA_TOPIC_RES = (
    (CUE_CATEGORY_NEWS, re.compile(r"ニュース|時事|見出し")),
    (CUE_CATEGORY_WEATHER, re.compile(r"天気|気温|予報|雨降|台風")),
    (CUE_CATEGORY_STORE, re.compile(r"映画|上映|コンサート|展覧会|営業時間|開いて|レストラン|株価|為替")),
)
_JA_FOLLOWUP_RE = re.compile(r"ほかに|他に|もっと")
_JA_DEEPER_RE = re.compile(r"詳しく|もっと教えて|[一二三四五1-5]つ目|[一二三四五1-5]番目")
_JA_HEALTH_RE = re.compile(r"薬|医者|病院|血圧|症状|痛")

_INTENT_RULES = {
    "zh-TW": (_ZH_EXPLICIT_RE, _ZH_TOPIC_RES, _ZH_FOLLOWUP_RE, _ZH_HEALTH_RE, _ZH_DEEPER_RE),
    "en": (_EN_EXPLICIT_RE, _EN_TOPIC_RES, _EN_FOLLOWUP_RE, _EN_HEALTH_RE, _EN_DEEPER_RE),
    "es": (_EN_EXPLICIT_RE, _EN_TOPIC_RES, _EN_FOLLOWUP_RE, _EN_HEALTH_RE, _EN_DEEPER_RE),
    "ja": (_JA_EXPLICIT_RE, _JA_TOPIC_RES, _JA_FOLLOWUP_RE, _JA_HEALTH_RE, _JA_DEEPER_RE),
}


def detect_lookup_intent(text, locale="zh-TW", recent_lookup=False):
    """這句話是不是在問「會變動、講錯會誤導人」的事。回傳類別或 None。

    健康問題一律不查（說明書硬規矩：健康不准用網路內容回答）。
    「還有沒有」這種追問只有在剛查過（recent_lookup）時才算，否則是一般聊天。"""
    clean = " ".join(str(text or "").split())
    if not clean:
        return None
    explicit_re, topic_res, followup_re, health_re, deeper_re = _INTENT_RULES[normalize_locale(locale)]
    if health_re.search(clean):
        return None
    for category, pattern in topic_res:
        if pattern.search(clean):
            return category
    if explicit_re.search(clean):
        return CUE_CATEGORY_OTHER
    if recent_lookup and followup_re.search(clean):
        return CUE_CATEGORY_FOLLOWUP
    if recent_lookup and deeper_re.search(clean):
        return CUE_CATEGORY_DEEPER
    return None


_ANNOUNCE_RE = re.compile(
    r"(?<![檢調審])查一下|幫你查|我查查|查查看|我找一下|我找找|上網看一下"
    r"|let me (?:check|look)|i'?ll (?:check|look it up)|調べ(?:て|る)ね|調べてみ",
    re.IGNORECASE,
)


def model_announced_lookup(text):
    """她自己說了「我查一下」——伺服器沒判到也要補查，不能讓她承諾完就沒下文。"""
    return bool(_ANNOUNCE_RE.search(str(text or "")))


_FOLLOWUP_HINT = {
    "zh-TW": "（還有其他的嗎？請找跟這些不一樣的：{said}）",
    "en": " (Any others? Find ones different from: {said})",
    "ja": "（ほかには？これとは別のものを：{said}）",
    "es": " (¿Hay más? Busca otros distintos de: {said})",
}
_DEEPER_HINT = {
    "zh-TW": "（他指的是剛剛講到的這些裡面的其中一件，請查那一件的詳細內容：{said}）",
    "en": " (They mean one of the items just mentioned; look up the details of that one: {said})",
    "ja": "（さっき話したこの中の一つのことです。その詳しい内容を調べてください：{said}）",
    "es": " (Se refiere a uno de estos que se acaban de mencionar; busca los detalles de ese: {said})",
}
_DATE_LINE = {
    "zh-TW": "今天是 {date}。",
    "en": "Today is {date}. ",
    "ja": "今日は {date}。",
    "es": "Hoy es {date}. ",
}


def server_query(text, category, today="", previous=None, locale="zh-TW"):
    """把他這輪說的話整理成交給查詢模型的問題。previous＝(上次問題, 上次結果) 供追問用。

    只帶「今天日期＋他的原話」：12/4 實測在問題後面加「請整理三到五則」這類指示，
    查詢模型反而常常不去查、直接用印象答（被出處檢查擋下＝查不到），新聞 0/3；
    只帶日期＋原話 3/3。怎麼講（幾則、先講幾個）交給塞回通話那段去管。"""
    loc = normalize_locale(locale)
    said = " ".join(str(text or "").split())
    parts = [_DATE_LINE[loc].format(date=today)] if today else []
    if category == CUE_CATEGORY_FOLLOWUP and previous:
        prev_q, prev_result = previous
        parts.append(" ".join(str(prev_q or "").split())[:80])
        parts.append(_FOLLOWUP_HINT[loc].format(
            said=" ".join(str(prev_result or "").split())[:120],
        ))
    elif category == CUE_CATEGORY_DEEPER and previous:
        # 「第二則多講一點」：查詢模型要看得到剛剛講了哪幾則，才知道第二則是哪一則。
        parts.append(said)
        parts.append(_DEEPER_HINT[loc].format(
            said=" ".join(str(previous[1] or "").split())[:200],
        ))
    else:
        parts.append(said)
    return normalize_query("".join(parts))


_RESULT_INJECTION = {
    "zh-TW": (
        "（查詢結果，這是系統剛替你上網查到的，不要唸出這段說明、不要提到系統或查詢：\n{result}\n"
        "現在用自然口語把這些告訴他：先講結論；新聞整理三到五則、每則一兩句，再問他想深入哪一則；"
        "清單類先講五六個再問要不要聽其他的。只講這裡面有的，不要補自己的印象。"
        "如果你剛剛講的跟這裡不一樣，用一句話自然更正。）"
    ),
    "en": (
        "(Lookup result — the system just looked this up for you. Don't read this note aloud and don't mention the system or a lookup:\n{result}\n"
        "Now tell them naturally: conclusion first; for news, three to five stories in a sentence or two each, then ask which one to go deeper on; "
        "for lists, five or six first, then ask if they want the rest. Only say what is here, nothing from memory. "
        "If what you said a moment ago differs from this, correct it in one natural sentence.)"
    ),
    "ja": (
        "（検索結果。システムが今調べたものです。この説明は読み上げず、システムや検索には触れないでください：\n{result}\n"
        "自然な話し言葉で伝えてください。結論から話し、ニュースは三〜五件を一、二文ずつ、どれを詳しく聞きたいか尋ねる。"
        "一覧はまず五、六件話してから残りも聞きたいか尋ねる。ここにあることだけを話し、印象で補わない。"
        "さっき話した内容と違っていたら、一言で自然に訂正してください。）"
    ),
    "es": (
        "(Resultado de la búsqueda: el sistema acaba de buscarlo. No lea esta nota en voz alta ni mencione el sistema ni la búsqueda:\n{result}\n"
        "Cuénteselo de forma natural: primero la conclusión; con noticias, de tres a cinco en una o dos frases cada una y pregunte cuál quiere ampliar; "
        "con listas, cinco o seis primero y pregunte si quiere el resto. Diga solo lo que hay aquí. "
        "Si lo que dijo hace un momento no coincide, corríjalo en una frase natural.)"
    ),
}
_FAILURE_INJECTION = {
    "zh-TW": "（系統剛剛替你上網查，但這次沒查到可靠的資料。不要唸出這段、不要提到系統。用一句話老實跟他說這次沒查到，不要用印象補，然後照樣接著聊。）",
    "en": "(The system tried to look this up but found nothing reliable this time. Don't read this aloud or mention the system. Tell them in one sentence you couldn't find it this time, don't fill in from memory, then carry on.)",
    "ja": "（システムが調べましたが、今回は確かな情報が見つかりませんでした。これは読み上げず、システムにも触れないでください。今回は見つからなかったと一言正直に伝え、印象で補わずに会話を続けてください。）",
    "es": "(El sistema intentó buscarlo pero esta vez no encontró nada fiable. No lea esto en voz alta ni mencione el sistema. Dígale en una frase que esta vez no lo encontró, sin rellenar de memoria, y siga la conversación.)",
}


def result_injection(result_text, locale="zh-TW"):
    return _RESULT_INJECTION[normalize_locale(locale)].format(result=sanitize_result(result_text))


def failure_injection(locale="zh-TW"):
    return _FAILURE_INJECTION[normalize_locale(locale)]


_HOLD_CUE = {
    "zh-TW": "（系統提示，絕對不要唸出來：他問的這件事系統正在替你上網查，幾秒後會把結果給你。現在只用一句很短的話讓他知道你在查（例如「我查一下喔」），說完就停，不要講任何內容、不要猜。）",
    "en": "(System note, never read aloud: the system is looking this up for you and will hand you the result in a few seconds. Say only one very short line so they know you're checking, such as \"Let me check\", then stop — no content, no guessing.)",
    "ja": "（システムからの注意、絶対に読み上げないこと：いまシステムが代わりに調べていて、数秒後に結果を渡します。「ちょっと調べるね」のような短い一言だけ伝えて止め、中身や推測は話さないでください。）",
    "es": "(Nota del sistema, no la lea en voz alta: el sistema lo está buscando y le dará el resultado en unos segundos. Diga solo una frase muy corta para que sepa que lo está mirando, como \"Déjeme mirarlo\", y pare: sin contenido ni suposiciones.)",
}


def hold_cue(locale="zh-TW"):
    """伺服器判斷要查的那一刻送進通話：打斷她正要照印象講的那段，改成只說一句「我查一下」。
    12/4 實測：她開口後才送這句，原本那段立刻中斷（interrupted），接著只講「我查一下喔。」3/3。"""
    return _HOLD_CUE[normalize_locale(locale)]


def is_health_question(text, locale="zh-TW"):
    return bool(_INTENT_RULES[normalize_locale(locale)][3].search(str(text or "")))

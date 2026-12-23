"""營運後台的報表：用量、會員、訂閱、用藥、心情、家人圈、安全事件、通話診斷…（只讀）

2026-12-23 從 server.py 整群搬出來：server.py 只留「誰能進、走哪一條路」，算數字的放這裡。
程式內容沒有改，只是換地方；server.py 把名字接回去，路由與測試照舊用 server.admin_xxx。

還跟 server.py 共用的讀檔、讀資料庫、整理格式的小工具，一律透過 core 在「被呼叫時」才拿：
測試換掉 server.xxx 一樣生效，也不會兩個檔互相匯入。下一步把那些共用工具也獨立成檔，
core 就能拿掉。
"""

import urllib.request
from datetime import datetime, timedelta, timezone

import care_week
import credit_allowance
import localization
import supabase_adapter
from admin_data_quality import latest_record_timestamp, record_admin_data_source


class _ServerTools:
    """server.py 的共用小工具，用到才去拿。"""

    module = None

    def __getattr__(self, name):
        return getattr(self.module, name)


core = _ServerTools()


def bind(module):
    """server.py 載入時把自己交進來。"""
    core.module = module


# 家庭圈健康度：家人「看過」的訊號（跟 product_events 的 eventName 對應，不含長輩自己的動作）
FAMILY_ENGAGEMENT_EVENT_NAMES = ("family_dashboard_viewed", "family_message_viewed")


def is_admin_row_excluded(row, excluded_ids=None):
    """後台跨帳號小工具列（用藥／心情／關係深度／安全事件摘要等，沒有 properties 旗標可讀，
    只有 accountId／personId）的測試帳號排除判準——跟事件排除共用同一份 ID 集合／同一份快取，
    2026-07-24 稽核補：這五頁原本完全沒接測試帳號排除，示範／QA 帳號會混進真實營運數字。"""
    if not isinstance(row, dict):
        return False
    ids = excluded_ids if excluded_ids is not None else core.analytics_excluded_id_set()
    account_id = row.get("accountId") or row.get("account_id")
    person_id = row.get("personId") or row.get("person_id")
    return (account_id is not None and account_id in ids) or (person_id is not None and person_id in ids)


def _event_minutes(props):
    minutes = core.safe_number(props.get("durationMinutes") or props.get("duration_minutes"))
    if not minutes:
        minutes = core.safe_number(props.get("durationMs") or props.get("duration_ms")) / 60000
    return minutes


ADMIN_FAMILY_ACTION_EVENT_NAMES = {
    "family_interaction_sent", "family_message_sent", "family_message_viewed", "family_dashboard_viewed", "activity_created",
}


def _admin_window_start(days, now=None):
    """後台時間窗的起點：台灣的「今天往前 days-1 天」零點，換回世界標準時間。
    每日圖以台灣日期分格，起點也要用台灣零點，第一根長條才不會只有半天。"""
    import health_context
    local_now = (now or datetime.now(timezone.utc)).astimezone(health_context.TW_TZ)
    start = local_now.replace(hour=0, minute=0, second=0, microsecond=0) - timedelta(days=max(1, int(days)) - 1)
    return start.astimezone(timezone.utc)


def _new_usage_day():
    return {
        "events": 0, "meaningfulEvents": 0, "voiceMinutes": 0, "avatarMinutes": 0,
        "callsStarted": 0, "callsCompleted": 0, "callsFailed": 0,
        "activePeople": 0, "reminders": 0, "familyActions": 0,
    }


def admin_usage_summary(data=None):
    """後台使用量：跨全部真實帳號（2026-12-22 修——以前用 load_product_events 只讀得到示範帳號那一戶，
    跟 7/30 北極星全 0 是同一個原因）。每日以台灣日期分格；callsFailed＝App 回報「沒接成」的通話數。"""
    import health_context
    data = data or {}
    days = max(1, min(90, int(data.get("days") or 30)))
    since_day = _admin_window_start(days)
    event_limit = 20000
    all_events = core.load_all_accounts_product_events(
        limit=event_limit, since_iso=since_day.strftime("%Y-%m-%dT%H:%M:%SZ"), fallback_on_error=True)
    events = [event for event in all_events if not core.is_analytics_excluded_event(event)]
    event_counts = {}
    daily = {}
    people_by_day = {}
    voice_minutes = 0.0
    avatar_minutes = 0.0
    voice_started = 0
    voice_completed = 0
    for event in events:
        name = event.get("eventName") or "unknown_event"
        props = event.get("properties") or {}
        event_counts[name] = event_counts.get(name, 0) + 1
        event_day = health_context.local_day_text(event.get("eventTime"))
        bucket = daily.setdefault(event_day, _new_usage_day())
        bucket["events"] += 1
        if event.get("personId"):
            people_by_day.setdefault(event_day, set()).add(event["personId"])
        if core.is_meaningful_product_event(event):
            bucket["meaningfulEvents"] += 1
        if name == "voice_session_started":
            voice_started += 1
            bucket["callsStarted"] += 1
        elif name == "voice_session_completed":
            voice_completed += 1
            minutes = _event_minutes(props)
            voice_minutes += minutes
            bucket["callsCompleted"] += 1
            bucket["voiceMinutes"] = round(bucket["voiceMinutes"] + minutes, 2)
        elif name == "avatar_session_completed":
            minutes = _event_minutes(props)
            avatar_minutes += minutes
            bucket["avatarMinutes"] = round(bucket["avatarMinutes"] + minutes, 2)
        elif name == "voice_call_diagnostic" and props.get("outcome") == "failed":
            bucket["callsFailed"] += 1
        elif name == "routine_reminder_completed":
            bucket["reminders"] += 1
        if name in ADMIN_FAMILY_ACTION_EVENT_NAMES:
            bucket["familyActions"] += 1
    for event_day, people in people_by_day.items():
        daily[event_day]["activePeople"] = len(people)
    return {
        "ok": True,
        "windowDays": days,
        "since": since_day.strftime("%Y-%m-%dT%H:%M:%SZ"),
        "today": health_context.local_day_text(datetime.now(timezone.utc).isoformat()),
        "northStar": core.north_star_summary({"days": min(days, 30)}),
        "totals": {
            "events": len(events),
            "excludedEvents": len(all_events) - len(events),
            "voiceMinutes": round(voice_minutes, 2),
            "avatarMinutes": round(avatar_minutes, 2),
            "voiceSessionSuccessRate": round(voice_completed / voice_started, 4) if voice_started else None,
            "callsFailed": sum(bucket["callsFailed"] for bucket in daily.values()),
        },
        "eventCounts": dict(sorted(event_counts.items())),
        "daily": [{"date": date, **daily[date]} for date in sorted(daily.keys())],
        "truncated": len(all_events) >= event_limit,
        "backend": core.data_backend_status(),
    }


def _normalize_account_enterprise(enterprise=None):
    """名冊的「這一戶是哪一家企業的席次」。不是企業席次就回 None——
    前端拿到 None 就完全不顯示企業字樣，不要印一個空白的公司名讓人以為抓不到資料。"""
    if not isinstance(enterprise, dict) or not enterprise:
        return None
    seat_id = str(enterprise.get("seatId") or enterprise.get("seat_id") or "")
    if not seat_id:
        return None
    return {
        "seatId": seat_id,
        "seatStatus": str(enterprise.get("seatStatus") or enterprise.get("seat_status") or ""),
        "clientId": str(enterprise.get("clientId") or enterprise.get("client_id") or ""),
        "clientName": str(enterprise.get("clientName") or enterprise.get("client_name") or ""),
        "planTier": str(enterprise.get("planTier") or enterprise.get("plan_tier") or ""),
        "contractEnd": enterprise.get("contractEnd") or enterprise.get("contract_end"),
        "graceUntil": enterprise.get("graceUntil") or enterprise.get("grace_until"),
        "waitingUntil": enterprise.get("waitingUntil") or enterprise.get("waiting_until"),
    }


def _normalize_account_owner(owner=None):
    """名冊的「這一戶是誰登入的」：登入方式／信箱／註冊與最後登入時間。

    查不到登入身分（例如演習腳本留下的孤兒帳號列）就回空殼，讓前端顯示「查無登入身分」，
    不要整個欄位消失讓人以為後台壞了。"""
    owner = owner or {}
    email = str(owner.get("email") or "").strip()
    return {
        "authUserId": str(owner.get("authUserId") or owner.get("auth_user_id") or ""),
        "email": email,
        "emailIsPrivateRelay": bool(owner.get("emailIsPrivateRelay")
                                    or email.lower().endswith("@privaterelay.appleid.com")),
        "signInMethod": str(owner.get("signInMethod") or owner.get("sign_in_method") or ""),
        "signInName": str(owner.get("signInName") or owner.get("sign_in_name") or ""),
        "signedUpAt": owner.get("signedUpAt") or owner.get("signed_up_at"),
        "lastSignInAt": owner.get("lastSignInAt") or owner.get("last_sign_in_at"),
    }


def normalize_admin_account_summary(item=None):
    item = item or {}
    family_group = item.get("familyGroup") or item.get("family_group") or {}
    primary_person = item.get("primaryPerson") or item.get("primary_person") or {}
    companion = item.get("companion") or {}
    family_members = item.get("familyMembers") or item.get("family_members") or {}
    roles = family_members.get("byRole") or family_members.get("by_role") or {}
    locale_context = localization.locale_context_from_account(item, primary_person)
    return {
        "accountId": str(item.get("accountId") or item.get("account_id") or ""),
        "accountName": str(item.get("accountName") or item.get("account_name") or ""),
        "locale": locale_context["uiLocale"],
        "preferredLanguages": locale_context["preferredLanguages"],
        "localeContext": locale_context,
        "createdAt": item.get("createdAt") or item.get("created_at"),
        "updatedAt": item.get("updatedAt") or item.get("updated_at"),
        # 60 天閒置自動刪除那條規則認的欄位——名冊要顯示「離自動清除還有幾天」就靠它
        "lastSeenAt": item.get("lastSeenAt") or item.get("last_seen_at"),
        "retentionWarnedAt": item.get("retentionWarnedAt") or item.get("retention_warned_at"),
        "familyGroup": {
            "id": str(family_group.get("id") or ""),
            "name": str(family_group.get("name") or "Munea Care Circle"),
        },
        "primaryPerson": {
            "id": str(primary_person.get("id") or ""),
            # displayName 存的是 AI 陪伴角色名；profileName／nickname 才是使用者本人的名字
            # （見 supabase_adapter.person_row_to_profile）。這一層是名冊回應的最後把關，
            # 漏掉哪個欄位前端就永遠拿不到——2026-07-29 owner 與 profileName 就是漏在這裡。
            "displayName": str(primary_person.get("displayName") or primary_person.get("display_name") or ""),
            "profileName": str(primary_person.get("profileName") or primary_person.get("profile_name") or ""),
            "nickname": str(primary_person.get("nickname") or ""),
            "relationship": str(primary_person.get("relationship") or "self"),
            "locale": locale_context["conversationLocale"],
            "timezone": locale_context["timeZone"],
            "regionCode": locale_context["countryCode"],
        },
        "owner": _normalize_account_owner(item.get("owner")),
        "companion": {
            "templateId": str(companion.get("templateId") or companion.get("template_id") or "nening-real-female"),
            "displayName": str(companion.get("displayName") or companion.get("display_name") or "Munea"),
            "nameTouched": bool(companion.get("nameTouched") or companion.get("name_touched")),
        },
        "familyMembers": {
            "count": int(family_members.get("count") or 0),
            "byRole": dict(sorted(roles.items())),
        },
        "isTestAccount": bool(item.get("isTestAccount") or item.get("is_test_account") or False),
        # 企業席次資訊（沒有就是 None）。這一層逐欄重建、漏列就等於沒有——
        # 2026-07-29 的 owner 跟 profileName 都是漏在這裡才發現（部署後打接口才看得到）。
        "enterprise": _normalize_account_enterprise(item.get("enterprise")),
    }


def local_admin_account_summary():
    store = core.load_app_profile_store()
    account = store.get("account") or {}
    family_group = store.get("familyGroup") or {}
    primary_id = store.get("primaryCareRecipientId") or core.PRIMARY_CARE_RECIPIENT_ID
    members = [core.normalize_family_member(member) for member in family_group.get("members", [])]
    primary_member = next((member for member in members if member.get("id") == primary_id), None) or {}
    roles = {}
    for member in members:
        role = member.get("role") or "unknown"
        roles[role] = roles.get(role, 0) + 1
    companion = (store.get("companionProfiles") or {}).get(primary_id) or core.active_companion_profile(store)
    locale_context = localization.locale_context_from_account(account)
    return normalize_admin_account_summary({
        "accountId": account.get("id"),
        "accountName": account.get("name") or account.get("id") or "local-demo-account",
        "locale": account.get("locale"),
        "preferredLanguages": account.get("preferredLanguages"),
        "localeContext": locale_context,
        "createdAt": account.get("createdAt"),
        "updatedAt": store.get("updatedAt"),
        "familyGroup": {
            "id": family_group.get("id"),
            "name": family_group.get("name"),
        },
        "primaryPerson": {
            "id": primary_id,
            "displayName": primary_member.get("displayName") or "Primary user",
            "relationship": primary_member.get("relationship") or "self",
            "locale": locale_context["conversationLocale"],
            "timezone": locale_context["timeZone"],
            "regionCode": locale_context["countryCode"],
        },
        "companion": companion,
        "familyMembers": {
            "count": len(members),
            "byRole": roles,
        },
    })


def load_admin_accounts(query=None, limit=50):
    backend = core.data_backend()
    fallback_reason = "primary_disabled" if not backend.enabled() else "primary_unavailable"
    try:
        remote_accounts = backend.load_admin_accounts(query=query, limit=limit)
        if remote_accounts is not None:
            normalized_remote = [normalize_admin_account_summary(account) for account in remote_accounts]
            record_admin_data_source(
                "accounts",
                "supabase",
                record_count=len(normalized_remote),
                data_as_of=latest_record_timestamp(normalized_remote),
            )
            return normalized_remote
    except Exception as e:
        core.log_fallback_exception("load admin accounts from Supabase", e)
    local_accounts = [local_admin_account_summary()]
    record_admin_data_source(
        "accounts",
        "json",
        record_count=len(local_accounts),
        data_as_of=latest_record_timestamp(local_accounts),
        authority="fallback",
        degraded=True,
        degradation_reason=fallback_reason,
    )
    return local_accounts


def admin_accounts_summary(data=None):
    data = data or {}
    limit = max(1, min(200, int(data.get("limit") or 50)))
    query = str(data.get("query") or "").strip()
    account_id = data.get("accountId") or data.get("account_id")
    family_group_id = data.get("familyGroupId") or data.get("family_group_id")
    person_id = data.get("personId") or data.get("person_id")
    # 測試帳號預設隱藏（2026-07-21 補）。單一 accountId 查找（例如既有會員維運操作
    # _resolve_admin_target_identity）視同「已知道要哪個帳號」，一律不隱藏——不然標記過測試帳號
    # 之後，發點數／改方案／延長天數這幾支既有管理操作會找不到那個帳號。
    include_test = core.truthy(data.get("includeTest") if data.get("includeTest") is not None else data.get("include_test")) or bool(account_id)
    # 隱藏測試帳號會讓回傳筆數少於 limit，多拉一點緩衝避免「隱藏後不夠 limit」；
    # 早期規模小，這個緩衝量已足夠、成本可控。
    fetch_limit = limit if include_test else min(200, limit + 50)
    accounts = load_admin_accounts(query=query, limit=fetch_limit)
    if account_id:
        accounts = [account for account in accounts if account.get("accountId") == account_id]
    if family_group_id:
        accounts = [account for account in accounts if (account.get("familyGroup") or {}).get("id") == family_group_id]
    if person_id:
        accounts = [account for account in accounts if (account.get("primaryPerson") or {}).get("id") == person_id]
    if query:
        q = query.lower()
        accounts = [
            account for account in accounts
            if q in (account.get("accountId") or "").lower()
            or q in (account.get("accountName") or "").lower()
            or q in ((account.get("familyGroup") or {}).get("name") or "").lower()
            or q in ((account.get("primaryPerson") or {}).get("displayName") or "").lower()
        ]
    hidden_test_account_count = 0
    if not include_test:
        visible = [account for account in accounts if not account.get("isTestAccount")]
        hidden_test_account_count = len(accounts) - len(visible)
        accounts = visible
    accounts = core._enrich_accounts_with_activity(accounts[:limit], days=int(data.get("days") or 30))
    return {
        "ok": True,
        "count": len(accounts),
        "filters": {
            "query": query,
            "accountId": account_id,
            "familyGroupId": family_group_id,
            "personId": person_id,
            "limit": limit,
            "includeTest": include_test,
        },
        "accounts": accounts,
        "hiddenTestAccountCount": hidden_test_account_count,
        "privacy": {
            "surface": "admin_account_lookup",
            "rawTranscriptRecords": 0,
            # 2026-07-29：名冊多帶了 owner（登入信箱／登入方式／註冊與最後登入時間），
            # 這是個人資料，老實標出來——後台走管理鑰匙、只給維運端看，不進任何對外回應。
            "includesOwnerContact": True,
        },
        "backend": core.data_backend_status(),
    }


def admin_credits_summary(data=None):
    """點數組成與最近異動：讀的是目前 request context 這一個帳號（本機示範帳號／單一登入身分），
    不是跨帳號聚合查詢——跟其他用 load_admin_* 全表查詢的後台頁不同，用 scope 欄位老實標出來，
    前端未來要顯示提醒可以認這個欄位（2026-07-24 稽核補；本次不動 web/admin.js）。"""
    data = data or {}
    limit = max(1, min(100, int(data.get("limit") or 25)))
    billing = core.load_billing_store()
    credits = core.load_credits_store()
    return {
        "ok": True,
        "scope": "single_demo_account",
        "accountId": billing.get("accountId") or credits.get("accountId"),
        "activePlan": billing.get("activePlan"),
        "subscription": billing.get("subscription"),
        "entitlements": billing.get("entitlements"),
        "usageLedger": billing.get("usageLedger"),
        "walletSummary": core.credit_wallet_summary(credits),
        "wallets": credits.get("wallets", []),
        "recentTransactions": credits.get("transactions", [])[:limit],
        "recentLedger": credits.get("ledger", [])[:limit],
        "serverVerificationRequired": bool(billing.get("serverVerificationRequired", True)),
        "backend": core.data_backend_status(),
    }


# 訂閱 MRR 換算用的方案月費：跟 web/src/app.js 的 SUB_PRICE、supabase/sql/019_pricing_plus100_pro200.sql
# 說明欄位（Plus NT$599／月、Pro NT$1,199／月）同一組數字——只有這一個地方該存這組數字，
# 價格異動要三處一起改，不在這裡另外發明新價格。
ADMIN_SUBSCRIPTION_MONTHLY_PRICE_NTD = {"plus": 599, "pro": 1199}


def is_unpaid_grant_ledger_row(row):
    """這筆方案不是本人付的錢：企業席次（公司付，算在企業請款）或後台手動送的。
    2026-12-22：以前全部照個人牌價算進每月收入，會把沒收到的錢講成收入。"""
    provider = str((row or {}).get("provider") or "").strip().lower()
    return provider == "enterprise" or provider == "manual-admin-grant"


def _latest_admin_ledger_row_per_account(rows):
    """依 accountId 只留『目前最新一筆』（updatedAt 沒有就退 createdAt），跟
    get_latest_subscription_ledger 的『最新一筆』定義一致——避免歷史上任何一筆 active
    就被誤算成『現在還在付費』（subscription_ledger 是逐筆異動的帳本，不是目前狀態表）。"""
    latest = {}
    stamps = {}
    for row in rows or []:
        acc = row.get("accountId")
        if not acc:
            continue
        stamp = str(row.get("updatedAt") or row.get("createdAt") or "")
        if acc not in stamps or stamp >= stamps[acc]:
            stamps[acc] = stamp
            latest[acc] = row
    return list(latest.values())


def admin_subscription_metrics(data=None):
    """訂閱營運聚合：從 product_events 算能算的真數字（新增訂閱/點數/註冊/轉換率）；
    MRR＝目前有效訂閱（subscription_ledger 每帳號最新一筆）× 方案月費，跟『成長與黏著』頁
    的付費判定共用同一張表；流失率需要 subscription_cancelled／downgraded 事件，尚未具備，
    誠實回 None（2026-07-24 稽核補：MRR 之前一律回 None，底層資料其實已經存在）。"""
    data = data or {}
    days = max(1, min(90, int(data.get("days") or 30)))
    now = datetime.now(timezone.utc)
    since = now - timedelta(days=days - 1)
    since_day = datetime(since.year, since.month, since.day, tzinfo=timezone.utc)
    all_events = core.load_all_accounts_product_events(
        limit=20000, since_iso=since_day.strftime("%Y-%m-%dT%H:%M:%SZ"), fallback_on_error=True)
    events = [event for event in all_events if not core.is_analytics_excluded_event(event)]
    new_subs = 0
    subs_by_plan = {}
    points_purchases = 0
    points_total = 0.0
    registrations = 0
    for event in events:
        name = event.get("eventName")
        props = event.get("properties") or {}
        if name == "subscription_purchased":
            new_subs += 1
            plan = str(props.get("plan") or props.get("productId") or "unknown")
            subs_by_plan[plan] = subs_by_plan.get(plan, 0) + 1
        elif name == "points_purchased":
            points_purchases += 1
            points_total += core.safe_number(props.get("points"))
        elif name == "onboarding_completed":
            registrations += 1
    conversion = round(new_subs / registrations, 4) if registrations else None

    excluded_ids = core.analytics_excluded_id_set()
    ledger_rows = core.load_admin_growth_subscription_rows(limit=20000)
    ledger_rows = [row for row in ledger_rows if not is_admin_row_excluded(row, excluded_ids)]
    latest_ledger_rows = _latest_admin_ledger_row_per_account(ledger_rows)
    active_subscribers_by_plan = {}
    unpaid_grants = {"enterprise": 0, "admin": 0}
    for row in latest_ledger_rows:
        status = str(row.get("status") or "").strip().lower()
        plan = str(row.get("activePlan") or "").strip().lower()
        if status == "active" and plan in ADMIN_SUBSCRIPTION_MONTHLY_PRICE_NTD:
            if is_unpaid_grant_ledger_row(row):
                unpaid_grants["enterprise" if str(row.get("provider")).strip().lower() == "enterprise" else "admin"] += 1
                continue
            active_subscribers_by_plan[plan] = active_subscribers_by_plan.get(plan, 0) + 1
    mrr = sum(
        count * ADMIN_SUBSCRIPTION_MONTHLY_PRICE_NTD[plan]
        for plan, count in active_subscribers_by_plan.items()
    )

    return {
        "ok": True,
        "windowDays": days,
        "since": since_day.strftime("%Y-%m-%dT%H:%M:%SZ"),
        "newSubscriptions": new_subs,
        "newSubscriptionsByPlan": dict(sorted(subs_by_plan.items())),
        "pointsPurchases": points_purchases,
        "pointsTotal": round(points_total),
        "registrations": registrations,
        "freeToPaidConversion": conversion,
        "mrr": mrr,
        "activeSubscribersByPlan": dict(sorted(active_subscribers_by_plan.items())),
        "unpaidGrants": unpaid_grants,
        "churnRate": None,
        "pending": {
            "churnRate": "需要 subscription_cancelled / subscription_downgraded 事件（目前只記進、不記出）",
        },
        "backend": core.data_backend_status(),
    }


def admin_conversation_summaries(data=None):
    data = data or {}
    limit = max(1, min(200, int(data.get("limit") or 50)))
    include_deleted = bool(data.get("includeDeleted") or data.get("include_deleted"))
    person_id = data.get("personId") or data.get("person_id")
    summaries = core.load_conversation_summaries(
        person_id=person_id,
        limit=limit,
        include_deleted=include_deleted,
    )
    tag_counts = {}
    safety_relevant = 0
    deleted = 0
    for summary in summaries:
        if summary.get("safetyRelevant"):
            safety_relevant += 1
        if summary.get("deletedAt"):
            deleted += 1
        for tag in summary.get("memoryTags") or []:
            tag_counts[tag] = tag_counts.get(tag, 0) + 1
    top_tags = [
        {"tag": tag, "count": count}
        for tag, count in sorted(tag_counts.items(), key=lambda item: (-item[1], item[0]))[:12]
    ]
    recent = [
        {
            "id": summary.get("id"),
            "personId": summary.get("personId"),
            "createdAt": summary.get("createdAt"),
            "deletedAt": summary.get("deletedAt"),
            "memoryTags": summary.get("memoryTags") or [],
            "safetyRelevant": summary.get("safetyRelevant") is True,
            "summary": summary.get("summary") or "",
            "privacy": summary.get("privacy") or {"storesRawTranscriptByDefault": False},
        }
        for summary in summaries[:limit]
    ]
    return {
        "ok": True,
        "count": len(summaries),
        "filters": {
            "personId": person_id,
            "limit": limit,
            "includeDeleted": include_deleted,
        },
        "totals": {
            "safetyRelevant": safety_relevant,
            "deleted": deleted,
            "rawTranscriptRecords": 0,
        },
        "topTags": top_tags,
        "recent": recent,
        "privacy": {
            "storesRawTranscriptByDefault": False,
            "surface": "admin_summary_only",
        },
        "backend": core.data_backend_status(),
    }


def load_admin_privacy_requests():
    """跨全部帳號的隱私申請（以前只讀得到示範帳號那一戶，真實用戶送的申請在後台看不到）。測試帳號濾掉。"""
    backend = core.data_backend()
    if not backend.enabled():
        return core.load_privacy_requests_store()
    try:
        rows = backend.load_admin_privacy_requests(limit=2000) or []
    except Exception as e:
        core.log_fallback_exception("load admin privacy requests from Supabase", e)
        return core.load_privacy_requests_store()
    excluded_ids = core.analytics_excluded_id_set()
    rows = [row for row in rows if not is_admin_row_excluded(row, excluded_ids)]
    record_admin_data_source("privacy_requests", "supabase", record_count=len(rows),
                             data_as_of=latest_record_timestamp(rows))
    return core.normalize_privacy_requests_store({"requests": rows})


def admin_privacy_requests_summary(data=None):
    data = data or {}
    limit = max(1, min(200, int(data.get("limit") or 50)))
    request_type = data.get("type") or data.get("requestType") or data.get("request_type")
    status_filter = data.get("status")
    account_id = data.get("accountId") or data.get("account_id")
    store = load_admin_privacy_requests()
    marks = core.load_admin_inbox_marks()
    requests = store.get("requests") or []
    if request_type:
        requests = [req for req in requests if req.get("type") == request_type]
    if status_filter:
        requests = [req for req in requests if req.get("status") == status_filter]
    if account_id:
        requests = [req for req in requests if req.get("accountId") == account_id]
    requests = sorted(requests, key=lambda req: req.get("requestedAt") or "", reverse=True)
    # 還沒處理的排前面再截斷，舊申請不會被新的擠掉
    requests.sort(key=lambda req: bool(marks.get(("privacy", str(req.get("id") or "")))) or req.get("status") in ("completed", "cancelled"))
    type_counts = {}
    status_counts = {}
    reauth_required = 0
    subscription_notice_required = 0
    for req in requests:
        req_type = req.get("type") or "unknown"
        req_status = req.get("status") or "unknown"
        type_counts[req_type] = type_counts.get(req_type, 0) + 1
        status_counts[req_status] = status_counts.get(req_status, 0) + 1
        if req.get("requiresReauth"):
            reauth_required += 1
        if req.get("subscriptionNoticeRequired"):
            subscription_notice_required += 1
    recent = [
        {
            "id": req.get("id"),
            "type": req.get("type"),
            "status": req.get("status"),
            "accountId": req.get("accountId"),
            "requestedAt": req.get("requestedAt"),
            "completedAt": req.get("completedAt"),
            "reason": req.get("reason") or "",
            "requiresReauth": req.get("requiresReauth") is True,
            "subscriptionNoticeRequired": req.get("subscriptionNoticeRequired") is True,
            "handledAt": marks.get(("privacy", str(req.get("id") or ""))),
        }
        for req in requests[:limit]
    ]
    return {
        "ok": True,
        "count": len(requests),
        "filters": {
            "accountId": account_id,
            "type": request_type,
            "status": status_filter,
            "limit": limit,
        },
        "totals": {
            "byType": dict(sorted(type_counts.items())),
            "byStatus": dict(sorted(status_counts.items())),
            "reauthRequired": reauth_required,
            "subscriptionNoticeRequired": subscription_notice_required,
        },
        "recent": recent,
        "retentionPolicy": store.get("retentionPolicy") or {},
        "privacy": {
            "surface": "admin_privacy_request_review",
            "rawTranscriptRecords": 0,
        },
        "backend": core.data_backend_status(),
    }


SAFETY_PHONE_SIDE_CODES = {"push_disabled_by_settings", "device_changed_owner"}


def _safety_delivery_state(deliveries, expired=False):
    """一位聯絡人的那則通知走到哪：opened 已打開｜sent Apple／Google 收下、送往他手機｜sending 還在送｜failed 沒送出去｜
    unreachable 他沒有收得到推播的手機（沒開通知、移除了 App、或自己關掉）。有好幾支手機時取最好的那個結果。"""
    states = {str(d.get("status") or "") for d in deliveries or []}
    if states & {"opened", "actioned"}:
        return "opened"
    if "accepted" in states:
        return "sent"
    if states & {"queued", "sending", "failed"}:
        return "failed" if expired else "sending"
    if any(d.get("status") == "suppressed" and d.get("error_code") not in SAFETY_PHONE_SIDE_CODES for d in deliveries or []):
        return "failed"
    return "unreachable"


def attach_safety_notifications(safety_events, since_iso):
    """每筆安全紀錄補上「通知聯絡人的結果」（2026-12-23 Edward：我們的義務是通知真的送到緊急聯絡人的手機）。
    同一個人、那件事前 30 分到後 10 分之間發的算同一次（派送有 30 分鐘去重、通話中會等幾十秒才決定）。
    讀不到就不補，回 False，後台要寫「讀不到」，不能寫成沒通知。"""
    if not core.data_backend().enabled():
        return False
    try:
        rows = core.data_backend().load_safety_notifications(since_iso)
    except Exception as e:
        core.log_fallback_exception("load safety notifications", e)
        return False
    by_elder, too_old = {}, datetime.now(timezone.utc) - timedelta(hours=core.SAFETY_ALERT_EXPIRES_HOURS)
    for row in rows or []:
        if (row.get("metadata") or {}).get("category") == "guardian":
            by_elder.setdefault(str(row.get("actor_person_id") or ""), []).append(row)
    for event in safety_events:
        at = core.parse_iso_datetime(event.get("eventTime")) if event.get("eventTime") else None
        if event.get("source") != "guardian" or not at:
            continue
        contacts = {}
        for row in by_elder.get(str(event.get("personId") or ""), []):
            sent_at = core.parse_iso_datetime(row.get("created_at"))
            if at - core.SAFETY_NOTIFY_WINDOW[0] <= sent_at <= at + core.SAFETY_NOTIFY_WINDOW[1]:
                contacts.setdefault(row.get("recipient_person_id"), _safety_delivery_state(row.get("notification_deliveries"), sent_at < too_old))
        event["notified"] = {state: list(contacts.values()).count(state) for state in sorted(set(contacts.values()))}
    return True


def admin_safety_events_summary(data=None):
    data = data or {}
    limit = max(1, min(200, int(data.get("limit") or 50)))
    days = max(1, min(365, int(data.get("days") or 30)))
    level_filter = data.get("level") or data.get("riskLevel") or data.get("risk_level")
    category_filter = data.get("category")
    now = datetime.now(timezone.utc)
    since = now - timedelta(days=days - 1)
    since_day = datetime(since.year, since.month, since.day, tzinfo=timezone.utc)
    # 跨全部帳號讀（2026-11-18 #717 第二張）：以前用 load_product_events＝只讀得到示範帳號那一戶（後台路徑不綁登入身分，
    # 帳號退回 demo），真實長輩的亮燈、受暴事件在這頁從來看不到。跟北極星看板同一個修法（見 load_all_accounts_product_events）。
    source = {}
    events = core.load_all_accounts_product_events(limit=20000, since_iso=since_day.strftime("%Y-%m-%dT%H:%M:%SZ"),
                                              fallback_on_error=True, event_name="guardian_risk_evaluated",
                                              source_out=source)
    # 2026-07-24 補：這頁原本沒接測試帳號排除。注意：不能借用 is_analytics_excluded_event，
    # 那支連 analyticsExcluded/developerMode 這類「不算進互動指標」的事件級旗標都會濾掉——
    # guardian_evaluate_response 對每一筆守護風險評估都固定寫 analyticsExcluded=True（避免
    # 系統自動觸發的評估污染「有意義互動天數」等成長指標），這是跟帳號是不是測試帳號無關的
    # 另一件事。這裡只用帳號／長輩層級的測試判準（is_admin_row_excluded），安全守護警示頁
    # 才不會把真實帳號的正常風險事件也一起濾掉（2026-07-24 smoke 紅燈實測抓到）。
    excluded_ids = core.analytics_excluded_id_set()
    events = [event for event in events if not is_admin_row_excluded(event, excluded_ids)]
    safety_events = []
    # 同一通只要有一筆提到受暴（或 AI 判過受暴），那通每一筆都照受暴處理——前半句「胸口好痛」那筆單看沒帶受暴標記，
    # 以前會照一般步驟叫營運聯絡家庭圈（#729 信任關卡）。跟家人週摘要、機構讀取同一套規則；沒有 callId 的舊紀錄照舊逐筆判。
    abuse_calls = care_week.guardian_abuse_call_ids(
        [e for e in events if e.get("eventName") == "guardian_risk_evaluated"])
    for event in events:
        if event.get("eventName") != "guardian_risk_evaluated":
            continue
        props = event.get("properties") or {}
        abuse = core._guardian_mentions_abuse(props) or (bool(props.get("callId")) and str(props.get("callId")) in abuse_calls)
        categories = props.get("categories") or []
        if isinstance(categories, str):
            categories = [categories]
        risk_level = props.get("riskLevel") or props.get("risk_level") or "unknown"
        if level_filter and risk_level != level_filter:
            continue
        if category_filter and category_filter not in categories:
            continue
        safety_events.append({
            "id": event.get("id"),
            "source": "guardian",
            "riskLevel": risk_level,
            "categories": categories,
            "personId": event.get("personId"),
            "familyGroupId": event.get("familyGroupId"),
            "eventTime": event.get("eventTime") or event.get("createdAt"),
            "requiresHumanEscalation": risk_level in {"high", "crisis"},
            "analyticsExcluded": bool(props.get("analyticsExcluded")),
            # 受暴類要有人接（#717 第二張）：家人週摘要、機構畫面都不給，只有這頁與內部告警看得到
            "protectionMentioned": core._guardian_mentions_abuse(props),
            "abuseConfirmed": bool(props.get("abuseConfirmed")),
            "who": props.get("who"),
            # 處理方式：受暴類不要聯絡家人或家庭圈的人（加害人可能就是家人）——後台照這欄顯示那一筆的步驟（#727 複審）
            "handling": "abuse" if abuse else "standard",
        })
    summaries = core.load_conversation_summaries(limit=500, include_deleted=False)
    for summary in summaries:
        if not summary.get("safetyRelevant"):
            continue
        if is_admin_row_excluded(summary, excluded_ids):
            continue
        tags = summary.get("memoryTags") or []
        if category_filter and category_filter not in tags:
            continue
        safety_events.append({
            "id": summary.get("id"),
            "source": "conversation_summary",
            "riskLevel": "review",
            "categories": tags,
            "personId": summary.get("personId"),
            "familyGroupId": summary.get("familyGroupId"),
            "eventTime": summary.get("createdAt"),
            "requiresHumanEscalation": False,
            "analyticsExcluded": False,
            # 摘要的標籤裡有受暴類（protection_event）也套受暴的處理步驟（#728 複審）
            "handling": "abuse" if core._guardian_mentions_abuse({"categories": tags}) else "standard",
        })
    if level_filter:
        safety_events = [event for event in safety_events if event.get("riskLevel") == level_filter]
    safety_events = sorted(safety_events, key=lambda event: event.get("eventTime") or "", reverse=True)
    marks = core.load_admin_inbox_marks()
    for event in safety_events:
        event["handledAt"] = marks.get(("safety", str(event.get("id") or "")))
    notified_known = attach_safety_notifications(
        safety_events, (since_day - core.SAFETY_NOTIFY_WINDOW[0]).strftime("%Y-%m-%dT%H:%M:%SZ"))
    # 只送前 limit 筆：還沒處理、而且不是低風險的排前面再截斷，低風險紀錄一多也不會把沒處理的警訊擠出清單
    shown = sorted(safety_events, key=lambda event: bool(event.get("handledAt")) or (
        event.get("riskLevel") in ("low", "none") and event.get("handling") != "abuse"))[:limit]
    level_counts = {}
    category_counts = {}
    escalation_count = 0
    for event in safety_events:
        level = event.get("riskLevel") or "unknown"
        level_counts[level] = level_counts.get(level, 0) + 1
        if event.get("requiresHumanEscalation"):
            escalation_count += 1
        for category in event.get("categories") or []:
            category_counts[category] = category_counts.get(category, 0) + 1
    top_categories = [
        {"category": category, "count": count}
        for category, count in sorted(category_counts.items(), key=lambda item: (-item[1], item[0]))[:12]
    ]
    return {
        "ok": True,
        "count": len(safety_events),
        "filters": {
            "days": days,
            "since": since_day.strftime("%Y-%m-%dT%H:%M:%SZ"),
            "level": level_filter,
            "category": category_filter,
            "limit": limit,
        },
        "totals": {
            "byRiskLevel": dict(sorted(level_counts.items())),
            "requiresHumanEscalation": escalation_count,
            "open": sum(1 for event in safety_events if not event.get("handledAt")),
            "summaryReviewRecords": sum(1 for event in safety_events if event.get("source") == "conversation_summary"),
            "rawTranscriptRecords": 0,
        },
        "topCategories": top_categories,
        "recent": shown,
        "notifiedKnown": notified_known,
        # 資料庫讀不到、改顯示這台主機上的備份檔時要標出來：備份可能少了真實長輩的警訊，「沒有警訊」不代表沒事（#727）
        "source": {"events": "database" if source.get("provider") == "supabase" else "local_backup",
                   "degraded": bool(source.get("degraded", True)), "reason": source.get("reason")},
        "privacy": {
            "surface": "admin_safety_event_review",
            "storesRawTranscriptByDefault": False,
        },
        "backend": core.data_backend_status(),
    }


def _dose_adherence_rate(taken, skipped, missed):
    """依從率＝做到 ÷（做到＋跳過＋漏服）；分母 0（還沒有結果）誠實回 None，不冒充 0。"""
    denom = taken + skipped + missed
    if denom <= 0:
        return None
    return round(taken / denom, 4)


def load_admin_medication_dose_events(days=30, limit=3000):
    """後台跨帳號用藥事件：Supabase service-role 全表查詢（不篩 account_id），失敗退回本地 JSON。"""
    days = max(1, min(180, int(days or 30)))
    limit = max(1, min(5000, int(limit or 3000)))
    now = datetime.now(timezone.utc)
    since = now - timedelta(days=days - 1)
    since_date = since.strftime("%Y-%m-%d")
    backend = core.data_backend()
    fallback_reason = "primary_disabled" if not backend.enabled() else "primary_unavailable"
    try:
        remote_items = backend.load_admin_medication_doses(since_date=since_date, limit=limit)
        if remote_items is not None:
            normalized_remote = [core.normalize_medication_dose(item) for item in remote_items]
            record_admin_data_source(
                "medication_dose_events",
                "supabase",
                record_count=len(normalized_remote),
                data_as_of=latest_record_timestamp(normalized_remote),
            )
            return normalized_remote, since_date
    except Exception as e:
        if backend.enabled() and not core.is_missing_table_error(e):
            raise e
        core.log_fallback_exception("load admin medication doses from Supabase", e)
    items = core.read_json_file(core.MEDICATION_DOSES_PATH, [])
    if not isinstance(items, list):
        items = []
    items = [core.normalize_medication_dose(item) for item in items]
    items = [item for item in items if (item.get("scheduledDate") or "") >= since_date]
    items = items[:limit]
    record_admin_data_source(
        "medication_dose_events",
        "json",
        record_count=len(items),
        data_as_of=latest_record_timestamp(items),
        authority="fallback",
        degraded=True,
        degradation_reason=fallback_reason,
    )
    return items, since_date


def admin_medication_adherence(data=None):
    """用藥與回診：依從率＋每日趨勢＋需要關心的人（連續漏服）。
    只講『有沒有照提醒做到』，不做診斷或醫療建議——真正的健康判讀交給家人與醫療團隊。"""
    data = data or {}
    days = max(1, min(180, int(data.get("days") or 30)))
    limit = max(1, min(200, int(data.get("limit") or 50)))
    items, since_date = load_admin_medication_dose_events(days=days, limit=3000)
    excluded_ids = core.analytics_excluded_id_set()  # 2026-07-24 補：這頁原本沒接測試帳號排除
    items = [item for item in items if not is_admin_row_excluded(item, excluded_ids)]

    totals = {"scheduled": 0, "taken": 0, "snoozed": 0, "skipped": 0, "missed": 0}
    daily = {}
    people = {}

    for item in items:
        status = item.get("status") or "scheduled"
        if status in totals:
            totals[status] += 1
        date = str(item.get("scheduledDate") or "")[:10]
        if date:
            bucket = daily.setdefault(date, {"date": date, "taken": 0, "missed": 0, "skipped": 0})
            if status in bucket:
                bucket[status] += 1
        person_id = item.get("personId") or ""
        account_id = item.get("accountId") or ""
        key = person_id or (("account:" + account_id) if account_id else "unknown")
        person = people.setdefault(key, {
            "personId": person_id or None,
            "accountId": account_id or None,
            "taken": 0, "missed": 0, "skipped": 0,
            "_days": {},
        })
        if status in ("taken", "missed", "skipped"):
            person[status] += 1
        if date:
            day = person["_days"].setdefault(date, {"taken": 0, "missed": 0, "skipped": 0})
            if status in day:
                day[status] += 1

    daily_list = [daily[d] for d in sorted(daily.keys())]

    person_ids = [p.get("personId") for p in people.values() if p.get("personId")]
    display_names = {}
    try:
        backend = core.data_backend()
        if backend.enabled() and person_ids:
            display_names = backend.load_persons_by_ids(person_ids) or {}
    except Exception as e:
        core.log_fallback_exception("load person display names for medication adherence", e)

    people_list = []
    for entry in people.values():
        day_map = entry.pop("_days")
        streak = 0
        for dt in sorted(day_map.keys(), reverse=True):
            day = day_map[dt]
            if day["taken"] > 0 or day["skipped"] > 0:
                break
            if day["missed"] > 0:
                streak += 1
                continue
            # 全是還沒到期的 scheduled/snoozed：不算、也不打斷連續漏服計算
        entry["missedStreak"] = streak
        entry["adherenceRate"] = _dose_adherence_rate(entry["taken"], entry["skipped"], entry["missed"])
        pid = entry.get("personId")
        if pid and display_names.get(pid):
            entry["displayName"] = display_names.get(pid)
        people_list.append(entry)

    def sort_key(p):
        rate = p.get("adherenceRate")
        return (-(p.get("missedStreak") or 0), rate if rate is not None else 2)

    people_list.sort(key=sort_key)
    people_list = people_list[:limit]

    return {
        "ok": True,
        "windowDays": days,
        "since": since_date,
        "totals": totals,
        "adherenceRate": _dose_adherence_rate(totals["taken"], totals["skipped"], totals["missed"]),
        "daily": daily_list,
        "people": people_list,
        "principle": "這裡只看『有沒有照提醒做到』，不做診斷或醫療建議；需要關心請家人直接跟長輩確認或聯繫醫療團隊。",
        "backend": core.data_backend_status(),
    }


# 心情趨勢：只用 wellbeing_signals（每輪對話後真寫的心情觀察）。
# perception_snapshots 是情境感知快照、不是心情資料，這裡不用；系統也沒有記錄「孤獨」這種心情。
MOOD_POSITIVE = ("happy", "pleasant")
MOOD_STEADY = ("steady",)
MOOD_LOW = ("low", "tired", "irritated")


def _mood_bucket(mood):
    """英文心情詞歸桶：正向／平穩／低落／其他（mixed、unknown、或任何對不上的怪值都算其他）。"""
    m = str(mood or "").strip().lower()
    if m in MOOD_POSITIVE:
        return "positive"
    if m in MOOD_STEADY:
        return "steady"
    if m in MOOD_LOW:
        return "low"
    return "other"


def _low_mood_streak(day_map):
    """連續低落天數：從『有心情訊號的最近一天』回推，要求日曆日真的相鄰（中間斷一天就不算連續），
    且該天至少有 1 筆低落類心情，才算連續中的一天。day_map: {"YYYY-MM-DD": {"low": 次數}}。"""
    if not day_map:
        return 0
    streak = 0
    anchor = None
    for dt in sorted(day_map.keys(), reverse=True):
        try:
            d = datetime.strptime(dt, "%Y-%m-%d").date()
        except ValueError:
            break
        if anchor is not None and (anchor - d).days != 1:
            break
        if day_map[dt]["low"] <= 0:
            break
        streak += 1
        anchor = d
    return streak


def load_admin_wellbeing_signal_rows(days=30, limit=5000):
    """後台跨帳號心情訊號：Supabase service-role 全表查詢近 N 天（不篩 account_id），失敗退回本地 JSON。"""
    days = max(1, min(180, int(days or 30)))
    limit = max(1, min(10000, int(limit or 5000)))
    now = datetime.now(timezone.utc)
    since_day = datetime(now.year, now.month, now.day, tzinfo=timezone.utc) - timedelta(days=days - 1)
    since_iso = since_day.strftime("%Y-%m-%dT%H:%M:%SZ")
    since_date = since_day.strftime("%Y-%m-%d")
    backend = core.data_backend()
    fallback_reason = "primary_disabled" if not backend.enabled() else "primary_unavailable"
    try:
        remote_items = backend.load_admin_wellbeing_signals(since_iso=since_iso, limit=limit)
        if remote_items is not None:
            record_admin_data_source(
                "wellbeing_signals",
                "supabase",
                record_count=len(remote_items),
                data_as_of=latest_record_timestamp(remote_items),
            )
            return remote_items, since_date
    except Exception as e:
        if backend.enabled() and not core.is_missing_table_error(e):
            raise e
        core.log_fallback_exception("load admin wellbeing signals from Supabase", e)
    items = core.read_json_file(core.WELLBEING_PATH, [])
    if not isinstance(items, list):
        items = []
    items = [item for item in items if (item.get("date") or "") >= since_date]
    items = items[:limit]
    # JSON 備援路徑存的是原始 signal dict（mood 常是中文原字）：跟 Supabase 路徑共用同一張換算表，
    # 讓兩條讀取路徑對 _mood_bucket 而言看起來一樣，不會因為退到本地檔案就整批變回 other。
    for item in items:
        item["mood"] = supabase_adapter.recover_admin_wellbeing_mood(item)
    record_admin_data_source(
        "wellbeing_signals",
        "json",
        record_count=len(items),
        data_as_of=latest_record_timestamp(items),
        authority="fallback",
        degraded=True,
        degradation_reason=fallback_reason,
    )
    return items, since_date


def admin_mood_trend(data=None):
    """心情趨勢：跨帳號心情訊號趨勢＋需要關心名單。
    這是陪伴聊天時的心情紀錄，由 AI 依對話內容推測，不是醫療診斷、也不是健康建議——
    只聚合次數與分數，絕不把聊天內容或任何原始對話文字帶進這支回應；異常請由真人關心確認。"""
    data = data or {}
    days = max(1, min(180, int(data.get("days") or 30)))
    limit = max(1, min(200, int(data.get("limit") or 50)))
    items, since_date = load_admin_wellbeing_signal_rows(days=days, limit=5000)
    excluded_ids = core.analytics_excluded_id_set()  # 2026-07-24 補：這頁原本沒接測試帳號排除
    items = [item for item in items if not is_admin_row_excluded(item, excluded_ids)]

    totals = {"signals": 0, "positive": 0, "steady": 0, "low": 0, "other": 0}
    level_sum, level_count = 0.0, 0
    daily = {}
    people = {}
    seven_days_ago = (datetime.now(timezone.utc) - timedelta(days=6)).strftime("%Y-%m-%d")

    for item in items:
        bucket = _mood_bucket(item.get("mood"))
        totals["signals"] += 1
        totals[bucket] += 1
        level = item.get("level")
        is_number = isinstance(level, (int, float)) and not isinstance(level, bool)
        if is_number:
            level_sum += level
            level_count += 1
        date = str(item.get("date") or "")[:10]
        if date:
            bucket_day = daily.setdefault(date, {"date": date, "positive": 0, "low": 0, "_levelSum": 0.0, "_levelCount": 0})
            if bucket == "positive":
                bucket_day["positive"] += 1
            elif bucket == "low":
                bucket_day["low"] += 1
            if is_number:
                bucket_day["_levelSum"] += level
                bucket_day["_levelCount"] += 1
        person_id = item.get("personId") or ""
        account_id = item.get("accountId") or ""
        key = person_id or (("account:" + account_id) if account_id else "unknown")
        person = people.setdefault(key, {"personId": person_id or None, "accountId": account_id or None, "lastSignalAt": None, "_days": {}})
        observed_at = item.get("observedAt") or item.get("createdAt")
        if observed_at and (person["lastSignalAt"] is None or str(observed_at) > str(person["lastSignalAt"])):
            person["lastSignalAt"] = observed_at
        if date:
            day = person["_days"].setdefault(date, {"low": 0})
            if bucket == "low":
                day["low"] += 1

    daily_list = []
    for d in sorted(daily.keys()):
        b = daily[d]
        avg_level = round(b["_levelSum"] / b["_levelCount"], 1) if b["_levelCount"] else None
        daily_list.append({"date": d, "positive": b["positive"], "low": b["low"], "avgLevel": avg_level})

    average_level = round(level_sum / level_count, 2) if level_count else None
    denom = totals["positive"] + totals["steady"] + totals["low"]
    positive_rate = round(totals["positive"] / denom, 4) if denom else None
    low_rate = round(totals["low"] / denom, 4) if denom else None

    person_ids = [p.get("personId") for p in people.values() if p.get("personId")]
    display_names = {}
    try:
        backend = core.data_backend()
        if backend.enabled() and person_ids:
            display_names = backend.load_persons_by_ids(person_ids) or {}
    except Exception as e:
        core.log_fallback_exception("load person display names for mood trend", e)

    watchlist = []
    for entry in people.values():
        day_map = entry.pop("_days")
        low_count_7d = sum(day["low"] for dt, day in day_map.items() if dt >= seven_days_ago)
        low_streak = _low_mood_streak(day_map)
        if low_count_7d < 3 and low_streak < 3:
            continue
        pid = entry.get("personId")
        watch_entry = {
            "personId": pid,
            "accountId": entry.get("accountId"),
            "lowCount": low_count_7d,
            "lowStreak": low_streak,
            "lastSignalAt": entry.get("lastSignalAt"),
        }
        if pid and display_names.get(pid):
            watch_entry["displayName"] = display_names.get(pid)
        watchlist.append(watch_entry)

    watchlist.sort(key=lambda p: (-(p.get("lowStreak") or 0), -(p.get("lowCount") or 0)))
    watchlist = watchlist[:limit]

    principle_text = (
        "這是陪伴聊天時的心情紀錄，由 AI 依對話內容推測，不是醫療診斷、也不是健康建議；異常請由真人關心確認。"
        "「需要關心」＝近 7 天內出現 3 次以上低落類心情，或連續 3 天都有低落類心情。"
    )

    return {
        "ok": True,
        "windowDays": days,
        "since": since_date,
        "totals": totals,
        "averageLevel": average_level,
        "positiveRate": positive_rate,
        "lowRate": low_rate,
        "daily": daily_list,
        "watchlist": watchlist,
        "principle": principle_text,
        "backend": core.data_backend_status(),
    }


def _family_health_since(days):
    now = datetime.now(timezone.utc)
    since_day = datetime(now.year, now.month, now.day, tzinfo=timezone.utc) - timedelta(days=max(1, int(days or 30)) - 1)
    return since_day.strftime("%Y-%m-%dT%H:%M:%SZ")


def load_admin_family_relay_rows(days=30, limit=5000):
    """後台跨帳號家人傳話：近 N 天，Supabase 全表查詢，失敗退回本地備份。"""
    days = max(1, min(180, int(days or 30)))
    limit = max(1, min(10000, int(limit or 5000)))
    since_iso = _family_health_since(days)
    backend = core.data_backend()
    fallback_reason = "primary_disabled" if not backend.enabled() else "primary_unavailable"
    try:
        remote_items = backend.load_admin_family_relay_messages(since_iso=since_iso, limit=limit)
        if remote_items is not None:
            record_admin_data_source(
                "family_relay_messages",
                "supabase",
                record_count=len(remote_items),
                data_as_of=latest_record_timestamp(remote_items),
            )
            return remote_items, since_iso
    except Exception as e:
        if backend.enabled() and not core.is_missing_table_error(e):
            raise e
        core.log_fallback_exception("load admin family relay messages from Supabase", e)
    items = core.read_json_file(core.FAMILY_RELAYS_PATH, [])
    if not isinstance(items, list):
        items = []
    items = [core.normalize_family_relay(item) for item in items]
    items = [item for item in items if (item.get("createdAt") or "") >= since_iso]
    items = items[:limit]
    record_admin_data_source(
        "family_relay_messages",
        "json",
        record_count=len(items),
        data_as_of=latest_record_timestamp(items),
        authority="fallback",
        degraded=True,
        degradation_reason=fallback_reason,
    )
    return items, since_iso


def load_admin_family_activity_rows(days=30, limit=3000):
    """後台跨帳號家庭活動＋參與者：近 N 天，Supabase 全表查詢，失敗退回本地備份。"""
    days = max(1, min(180, int(days or 30)))
    limit = max(1, min(5000, int(limit or 3000)))
    since_iso = _family_health_since(days)
    backend = core.data_backend()
    fallback_reason = "primary_disabled" if not backend.enabled() else "primary_unavailable"
    try:
        remote_activities = backend.load_admin_family_activities(since_iso=since_iso, limit=limit)
        if remote_activities is not None:
            remote_participants = backend.load_admin_family_activity_participants(since_iso=since_iso, limit=limit * 4) or []
            record_admin_data_source(
                "family_activities", "supabase",
                record_count=len(remote_activities), data_as_of=latest_record_timestamp(remote_activities),
            )
            record_admin_data_source(
                "family_activity_participants", "supabase",
                record_count=len(remote_participants), data_as_of=latest_record_timestamp(remote_participants),
            )
            return remote_activities, remote_participants, since_iso
    except Exception as e:
        if backend.enabled() and not core.is_missing_table_error(e):
            raise e
        core.log_fallback_exception("load admin family activities from Supabase", e)
    activities_raw = core.read_json_file(core.FAMILY_ACTIVITIES_PATH, [])
    if not isinstance(activities_raw, list):
        activities_raw = []
    activities = [core.normalize_family_activity(a) for a in activities_raw]
    activities = [a for a in activities if (a.get("updatedAt") or "") >= since_iso]
    participants = []
    for a in activities:
        for p in a.get("participants") or []:
            participants.append({**p, "activityId": a.get("id")})
    activities = activities[:limit]
    record_admin_data_source(
        "family_activities", "json",
        record_count=len(activities), data_as_of=latest_record_timestamp(activities),
        authority="fallback", degraded=True, degradation_reason=fallback_reason,
    )
    record_admin_data_source(
        "family_activity_participants", "json",
        record_count=len(participants), data_as_of=None,
        authority="fallback", degraded=True, degradation_reason=fallback_reason,
    )
    return activities, participants, since_iso


def load_admin_family_engagement_rows(days=30, limit=5000):
    """後台跨帳號『看家庭看板／看家人訊息』：近 N 天，Supabase 全表查詢，失敗退回本地備份。"""
    days = max(1, min(180, int(days or 30)))
    limit = max(1, min(10000, int(limit or 5000)))
    since_iso = _family_health_since(days)
    backend = core.data_backend()
    fallback_reason = "primary_disabled" if not backend.enabled() else "primary_unavailable"
    try:
        remote_events = backend.load_admin_family_engagement_events(FAMILY_ENGAGEMENT_EVENT_NAMES, since_iso=since_iso, limit=limit)
        if remote_events is not None:
            record_admin_data_source(
                "family_engagement_events", "supabase",
                record_count=len(remote_events), data_as_of=latest_record_timestamp(remote_events),
            )
            return remote_events, since_iso
    except Exception as e:
        if backend.enabled() and not core.is_missing_table_error(e):
            raise e
        core.log_fallback_exception("load admin family engagement events from Supabase", e)
    raw_store = core.read_json_file(core.PRODUCT_EVENTS_PATH, core.default_product_events_store())
    raw_events = raw_store.get("events", []) if isinstance(raw_store, dict) else []
    events = [core.normalize_product_event(e) for e in raw_events]
    events = [e for e in events if e.get("eventName") in FAMILY_ENGAGEMENT_EVENT_NAMES and (e.get("eventTime") or "") >= since_iso]
    events = events[:limit]
    record_admin_data_source(
        "family_engagement_events", "json",
        record_count=len(events), data_as_of=latest_record_timestamp(events),
        authority="fallback", degraded=True, degradation_reason=fallback_reason,
    )
    return events, since_iso


def load_admin_family_invitation_rows(days=30, limit=3000):
    """後台跨帳號邀請成效：近 N 天建立的邀請，Supabase 全表查詢，失敗退回本地備份。"""
    days = max(1, min(180, int(days or 30)))
    limit = max(1, min(5000, int(limit or 3000)))
    since_iso = _family_health_since(days)
    backend = core.data_backend()
    fallback_reason = "primary_disabled" if not backend.enabled() else "primary_unavailable"
    try:
        remote_items = backend.load_admin_family_invitations(since_iso=since_iso, limit=limit)
        if remote_items is not None:
            record_admin_data_source(
                "family_invitations", "supabase",
                record_count=len(remote_items), data_as_of=latest_record_timestamp(remote_items),
            )
            return remote_items
    except Exception as e:
        if backend.enabled() and not core.is_missing_table_error(e):
            raise e
        core.log_fallback_exception("load admin family invitations from Supabase", e)
    items = core.read_json_file(core.FAMILY_INVITATIONS_PATH, [])
    if not isinstance(items, list):
        items = []
    items = [core.normalize_family_invitation(item) for item in items]
    items = [item for item in items if (item.get("createdAt") or "") >= since_iso]
    items = items[:limit]
    record_admin_data_source(
        "family_invitations", "json",
        record_count=len(items), data_as_of=latest_record_timestamp(items),
        authority="fallback", degraded=True, degradation_reason=fallback_reason,
    )
    return items


def admin_family_health(data=None):
    """家庭圈健康度：有沒有家人在關心長輩——傳話、看家庭看板或家人訊息、參與家庭活動，任一都算『有人顧』。
    長輩自己的動作不算；這裡只看『有沒有動作』，不評斷家人感情好不好、也不做關係品質判讀。"""
    import health_context  # 每日圖的日期要算台灣的（資料庫存世界標準時間）
    data = data or {}
    days = max(1, min(180, int(data.get("days") or 30)))
    limit = max(1, min(200, int(data.get("limit") or 50)))

    membership_rows = core.load_admin_family_membership_rows(limit=5000)
    relay_rows, since_iso = load_admin_family_relay_rows(days=days, limit=5000)
    activity_rows, participant_rows, _ = load_admin_family_activity_rows(days=days, limit=3000)
    engagement_events, _ = load_admin_family_engagement_rows(days=days, limit=5000)
    invitations = load_admin_family_invitation_rows(days=days, limit=3000)

    excluded_ids = core.analytics_excluded_id_set()  # 2026-07-24 補：這頁原本沒接測試帳號排除
    membership_rows = [row for row in membership_rows if not is_admin_row_excluded(row, excluded_ids)]
    relay_rows = [row for row in relay_rows if not is_admin_row_excluded(row, excluded_ids)]
    activity_rows = [row for row in activity_rows if not is_admin_row_excluded(row, excluded_ids)]
    participant_rows = [row for row in participant_rows if not is_admin_row_excluded(row, excluded_ids)]
    engagement_events = [event for event in engagement_events if not core.is_analytics_excluded_event(event)]
    invitations = [row for row in invitations if not is_admin_row_excluded(row, excluded_ids)]

    households = {}
    for row in membership_rows:
        fg = row.get("familyGroupId")
        if not fg:
            continue
        h = households.setdefault(fg, {"accountId": None, "elderPersonId": None, "memberIds": set()})
        role = row.get("role") or "family_contact"
        person_id = row.get("personId")
        if role == "primary_user":
            h["elderPersonId"] = person_id
            h["accountId"] = row.get("accountId") or h["accountId"]
        elif person_id:
            h["memberIds"].add(person_id)
        if not h["accountId"]:
            h["accountId"] = row.get("accountId") or h["accountId"]

    active = {fg: set() for fg in households}

    def mark_active(fg, person_id):
        if not fg or not person_id:
            return
        h = households.get(fg)
        if h is None:
            return
        if person_id == h.get("elderPersonId"):
            return
        active.setdefault(fg, set()).add(person_id)

    daily_messages = {}
    daily_views = {}

    for row in relay_rows:
        fg = row.get("familyGroupId")
        day = health_context.local_day_text(row.get("createdAt"))
        if day:
            daily_messages[day] = daily_messages.get(day, 0) + 1
        mark_active(fg, row.get("senderPersonId"))
        mark_active(fg, row.get("recipientPersonId"))

    activity_family = {}
    for a in activity_rows:
        aid = a.get("id")
        if aid:
            activity_family[aid] = a.get("familyGroupId")
    for p in participant_rows:
        aid = p.get("activityId") or p.get("family_activity_id")
        fg = activity_family.get(aid)
        mark_active(fg, p.get("personId") or p.get("person_id"))

    viewer_people = set()
    for ev in engagement_events:
        fg = ev.get("familyGroupId")
        person_id = ev.get("personId")
        day = health_context.local_day_text(ev.get("eventTime"))
        if day:
            daily_views[day] = daily_views.get(day, 0) + 1
        if person_id:
            viewer_people.add(person_id)
        mark_active(fg, person_id)

    household_ids = list(households.keys())
    total_households = len(household_ids)
    members_total = sum(len(h["memberIds"]) for h in households.values())
    with_active_guardian = sum(1 for fg in household_ids if active.get(fg))
    multi_guardian = sum(1 for fg in household_ids if len(active.get(fg) or set()) >= 2)
    unwatched_fgs = [fg for fg in household_ids if not active.get(fg)]

    guarded_rate = round(with_active_guardian / total_households, 4) if total_households else None

    sent = len(invitations)
    accepted = sum(1 for i in invitations if i.get("status") == "accepted")
    pending_invites = sum(1 for i in invitations if i.get("status") == "pending")
    accept_rate = round(accepted / sent, 4) if sent else None

    all_days = sorted(set(daily_messages) | set(daily_views))
    daily = [{"date": d, "messages": daily_messages.get(d, 0), "views": daily_views.get(d, 0)} for d in all_days]

    last_action = {}
    try:
        backend = core.data_backend()
        if backend.enabled() and unwatched_fgs:
            last_action = backend.load_admin_family_last_action(unwatched_fgs, FAMILY_ENGAGEMENT_EVENT_NAMES, limit=2000) or {}
    except Exception as e:
        core.log_fallback_exception("load admin family last action", e)

    person_ids_needed = {households[fg]["elderPersonId"] for fg in unwatched_fgs if households[fg].get("elderPersonId")}
    display_names = {}
    family_names = {}
    try:
        backend = core.data_backend()
        if backend.enabled():
            if person_ids_needed:
                display_names = backend.load_persons_by_ids(list(person_ids_needed)) or {}
            if unwatched_fgs:
                family_names = backend.load_family_groups_by_ids(unwatched_fgs) or {}
    except Exception as e:
        core.log_fallback_exception("load person/family display names for family health", e)

    unwatched_list = []
    for fg in unwatched_fgs:
        h = households[fg]
        elder_id = h.get("elderPersonId")
        unwatched_list.append({
            "accountId": h.get("accountId"),
            "familyName": family_names.get(fg) or "Munea Care Circle",
            "elderName": (elder_id and display_names.get(elder_id)) or "長輩",
            "memberCount": len(h["memberIds"]),
            "lastFamilyActionAt": last_action.get(fg),
        })
    unwatched_list.sort(key=lambda item: item.get("lastFamilyActionAt") or "")
    unwatched_list = unwatched_list[:limit]

    principle_text = (
        "『有人顧』的算法：近 " + str(days) + " 天內，家人只要有傳話、看過家庭看板或家人訊息、"
        "或參與家庭活動任一動作，就算這家有人在顧；長輩自己的動作不算。"
        "這裡只看『有沒有動作』，不評斷家人感情好不好。"
    )

    return {
        "ok": True,
        "windowDays": days,
        "since": since_iso,
        "totals": {
            "households": total_households,
            "membersTotal": members_total,
            "withActiveGuardian": with_active_guardian,
            "multiGuardian": multi_guardian,
            "unwatched": len(unwatched_fgs),
        },
        "guardedRate": guarded_rate,
        "invites": {
            "sent": sent,
            "accepted": accepted,
            "pending": pending_invites,
            "acceptRate": accept_rate,
        },
        "relay": {
            "messages": len(relay_rows),
            "viewers": len(viewer_people),
        },
        "daily": daily,
        "unwatchedList": unwatched_list,
        "principle": principle_text,
        "backend": core.data_backend_status(),
    }


def load_admin_relationship_state_rows(limit=5000):
    """後台跨帳號關係深度：Supabase service-role 全表查詢目前關係狀態（現況快照，不分時間窗），
    失敗退回本地 JSON。只留 person/account/等級/時間，不帶 tone/boundaries/relationshipMemory 內容。"""
    limit = max(1, min(10000, int(limit or 5000)))
    backend = core.data_backend()
    fallback_reason = "primary_disabled" if not backend.enabled() else "primary_unavailable"
    try:
        remote_rows = backend.load_admin_relationship_states(limit=limit)
        if remote_rows is not None:
            record_admin_data_source(
                "companion_relationship_states",
                "supabase",
                record_count=len(remote_rows),
                data_as_of=latest_record_timestamp(remote_rows),
            )
            return remote_rows
    except Exception as e:
        if backend.enabled() and not core.is_missing_table_error(e):
            raise e
        core.log_fallback_exception("load admin relationship states from Supabase", e)
    states = core.load_relationship_states(limit=limit)
    rows = [{
        "personId": s.get("personId"),
        "accountId": s.get("accountId"),
        "rapportLevel": s.get("rapportLevel") or "new",
        "createdAt": s.get("createdAt"),
        "updatedAt": s.get("updatedAt"),
    } for s in states]
    record_admin_data_source(
        "companion_relationship_states",
        "json",
        record_count=len(rows),
        data_as_of=latest_record_timestamp(rows),
        authority="fallback",
        degraded=True,
        degradation_reason=fallback_reason,
    )
    return rows


def load_admin_memory_item_count_rows(limit=20000):
    """後台跨帳號記憶筆數：Supabase service-role 全表查詢（不篩 account_id），失敗退回本地 JSON。
    只留 person/account/建立時間，內容一律不進這支——後台『關係深度』頁只算幾筆，不碰記憶內容。"""
    limit = max(1, min(50000, int(limit or 20000)))
    backend = core.data_backend()
    fallback_reason = "primary_disabled" if not backend.enabled() else "primary_unavailable"
    try:
        remote_rows = backend.load_admin_memory_item_counts(limit=limit)
        if remote_rows is not None:
            record_admin_data_source(
                "memory_items",
                "supabase",
                record_count=len(remote_rows),
                data_as_of=latest_record_timestamp(remote_rows),
            )
            return remote_rows
    except Exception as e:
        if backend.enabled() and not core.is_missing_table_error(e):
            raise e
        core.log_fallback_exception("load admin memory item counts from Supabase", e)
    items = core.read_json_file(core.MEMORY_ITEMS_PATH, [])
    if not isinstance(items, list):
        items = []
    rows = [{
        "personId": it.get("personId"),
        "accountId": it.get("accountId"),
        "createdAt": it.get("createdAt"),
    } for it in items if it.get("personId")][:limit]
    record_admin_data_source(
        "memory_items",
        "json",
        record_count=len(rows),
        data_as_of=latest_record_timestamp(rows),
        authority="fallback",
        degraded=True,
        degradation_reason=fallback_reason,
    )
    return rows


def admin_bond_depth(data=None):
    """關係深度：沐寧跟每位長輩處得多熟——新認識／熟悉／信任／親近四階，加上記住幾件事。
    量的是黏著度／護城河：關係養越深越不會退訂，卡在淺層的最可能默默流失。
    只看筆數與階段，記憶內容一律不進這支回應；卡住名單抓『用了很久卻還沒熟起來』的人，建議真人多關心。"""
    data = data or {}
    days = max(1, min(180, int(data.get("days") or 30)))
    limit = max(1, min(200, int(data.get("limit") or 50)))
    stuck_days = max(1, min(365, int(data.get("stuckDays") or 14)))

    relationship_rows = load_admin_relationship_state_rows(limit=10000)
    memory_rows = load_admin_memory_item_count_rows(limit=50000)

    excluded_ids = core.analytics_excluded_id_set()  # 2026-07-24 補：這頁原本沒接測試帳號排除
    relationship_rows = [row for row in relationship_rows if not is_admin_row_excluded(row, excluded_ids)]
    memory_rows = [row for row in memory_rows if not is_admin_row_excluded(row, excluded_ids)]

    now = datetime.now(timezone.utc)
    since_iso = (now - timedelta(days=days)).strftime("%Y-%m-%dT%H:%M:%SZ")

    people = {}
    for row in relationship_rows:
        pid = row.get("personId")
        if not pid:
            continue
        prev = people.get(pid)
        if not prev or str(row.get("updatedAt") or "") > str(prev.get("updatedAt") or ""):
            people[pid] = row

    memory_counts = {}
    for row in memory_rows:
        pid = row.get("personId")
        if not pid:
            continue
        memory_counts[pid] = memory_counts.get(pid, 0) + 1

    totals = {"people": 0, "newly": 0, "familiar": 0, "trusted": 0, "close": 0}
    active_person_ids = []
    for pid, row in people.items():
        level = row.get("rapportLevel") or "new"
        if level not in ("new", "familiar", "trusted", "close"):
            level = "new"
        updated_at = str(row.get("updatedAt") or "")
        if updated_at and updated_at >= since_iso:
            totals["people"] += 1
            totals["newly" if level == "new" else level] += 1
            active_person_ids.append(pid)

    if active_person_ids:
        avg_memories = round(sum(memory_counts.get(pid, 0) for pid in active_person_ids) / len(active_person_ids), 1)
    else:
        avg_memories = None

    # 升級速度：目前系統只存『現在』的等級，沒留『何時從新認識變熟悉』的歷史時間點，
    # 算不出來就誠實回 null——不瞎猜，等之後加了升級事件紀錄才補這個數字。
    upgrade_days = None

    person_ids_for_names = list(people.keys())
    account_ids_for_names = sorted({row.get("accountId") for row in people.values() if row.get("accountId")})
    display_names = {}
    family_names_by_account = {}
    try:
        backend = core.data_backend()
        if backend.enabled():
            if person_ids_for_names:
                display_names = backend.load_persons_by_ids(person_ids_for_names) or {}
            if account_ids_for_names:
                family_names_by_account = backend.load_family_groups_by_account_ids(account_ids_for_names) or {}
    except Exception as e:
        core.log_fallback_exception("load person/family display names for bond depth", e)

    stuck_list = []
    for pid, row in people.items():
        level = row.get("rapportLevel") or "new"
        if level != "new":
            continue
        created_dt = core.parse_optional_iso_datetime(row.get("createdAt"))
        if created_dt is None:
            continue
        days_since_join = (now - created_dt).days
        if days_since_join <= stuck_days:
            continue
        account_id = row.get("accountId")
        stuck_list.append({
            "personId": pid,
            "accountId": account_id,
            "displayName": display_names.get(pid) or "長輩",
            "familyName": family_names_by_account.get(account_id) or "Munea Care Circle",
            "memories": memory_counts.get(pid, 0),
            "level": "newly",
            "daysSinceJoin": days_since_join,
            "lastTalkAt": row.get("updatedAt"),
        })

    stuck_list.sort(key=lambda item: -(item.get("daysSinceJoin") or 0))
    stuck_total = len(stuck_list)
    stuck_list = stuck_list[:limit]
    totals["stuck"] = stuck_total

    principle_text = (
        "看每位長輩跟寧寧有多熟，分四階：新認識、熟悉、信任、親近。只算近 " + str(days) + " 天內有互動的人；"
        "記憶只算記住幾件事，不看內容。用了超過 " + str(stuck_days) + " 天還停在「新認識」的人最容易悄悄離開，"
        "所以最近沒聊的也會列出來。"
    )

    return {
        "ok": True,
        "windowDays": days,
        "stuckDays": stuck_days,
        "totals": totals,
        "avgMemories": avg_memories,
        "upgradeDays": upgrade_days,
        "stuckList": stuck_list,
        "principle": principle_text,
        "backend": core.data_backend_status(),
    }


def free_minutes_funnel(wallet_rows, paid_accounts, excluded_ids=None):
    """新規則漏斗（2026-11-26 起：註冊送一次 5 分鐘，用完要訂閱或加買）：
    拿到送的分鐘 → 開始用 → 用完 → 付費。以『拿到送的分鐘』那群帳號為分母一路往下看，
    每一關的比例都是『相對上一關』。測試帳號排除；11/26 以前的帳號那 5 點放在購買錢包，
    分不出是送的還是買的，不算進這條線（誠實標在 note）。"""
    excluded_ids = excluded_ids if excluded_ids is not None else set()
    default_grant = float(credit_allowance.DEFAULT_FREE_ONCE_MINUTES)
    received, started, used_up = set(), set(), set()
    for row in wallet_rows or []:
        acc = row.get("accountId")
        if not acc or acc in excluded_ids:
            continue
        try:
            grant = float(row.get("grant")) if row.get("grant") is not None else default_grant
        except (TypeError, ValueError):
            grant = default_grant
        try:
            balance = float(row.get("balance") or 0)
        except (TypeError, ValueError):
            balance = 0.0
        received.add(acc)
        if grant > 0 and balance < grant - 1e-9:
            started.add(acc)
        if balance <= 1e-9:
            used_up.add(acc)
    paid = {acc for acc in received if acc in (paid_accounts or set())}
    paid_after_used = paid & used_up
    steps = [
        ("received", "拿到送的 5 分鐘", len(received)),
        ("started", "開始用", len(started)),
        ("usedUp", "5 分鐘用完", len(used_up)),
        ("paid", "付費", len(paid_after_used)),
    ]
    out = []
    prev = None
    for step, label, count in steps:
        out.append({"step": step, "label": label, "count": count,
                    "rate": round(count / prev, 4) if prev else None})
        prev = count
    return {
        "steps": out,
        "paidWithoutUsingUp": len(paid - used_up),
        "note": "從 11/26 新規則上線後註冊的帳號算起；之前的帳號送的 5 點放在購買錢包、分不出來，不算進這條線。",
    }


def admin_growth_metrics(data=None):
    """成長與黏著（PMF 先行指標）：App 還沒上架，營收類必為 0；但留不住人，上架也不會有營收，
    所以先看『有沒有回來』而不是『有沒有付錢』。
    黏著度＝近 N 天內，平均每位長輩有幾天發生過『有意義互動』——跟其他頁同一套判準
    （is_meaningful_product_event，不另立標準）。
    留存 D1/D7/D14/D30＝每個人自己『第一次有意義互動』那天算第 0 天，看第 N 天『當天』
    （不是『N 天內任一天』）還有沒有互動；分母只算『已經滿 N 天』的人，剛加入還沒滿的人
    不算，避免低估——算不出來就誠實回 null，不拿 0 充數。
    啟用漏斗（註冊→撥出第一通→第一次聊上→付費）用『帳號』貫穿全程（付費本來就是帳號層級
    的事，且每筆事件都保證有 accountId，用帳號當同一條線最穩）；看的是全部歷史，不受上面
    『近 N 天』限制——『近 N 天』只影響黏著度那段。
    『付費』用 subscription_ledger 判斷（狀態 active 且方案不是 free），不是用戶端自己送的
    subscription_purchased 分析事件——分析事件可能漏送或重送，帳本更可信；個人訂閱與企業
    席次授予都算，免費體驗贈點不會出現在這張表，不會被誤算成付費。"""
    data = data or {}
    days = max(1, min(90, int(data.get("days") or 30)))
    now = datetime.now(timezone.utc)
    today_date = now.date()
    since_iso = _family_health_since(days)
    since_date_str = since_iso[:10]

    all_events = core.load_admin_growth_product_events(limit=20000)
    events = [event for event in all_events if not core.is_analytics_excluded_event(event)]
    sub_rows = core.load_admin_growth_subscription_rows(limit=20000)

    notes = []

    earliest_event_at = None
    for event in events:
        et = event.get("eventTime")
        if et and (earliest_event_at is None or et < earliest_event_at):
            earliest_event_at = et
    earliest_dt = core.parse_optional_iso_datetime(earliest_event_at)
    data_range_days = (now - earliest_dt).days if earliest_dt else None
    if earliest_event_at is None:
        notes.append("目前完全沒有任何互動紀錄，成長與黏著這頁的數字都還算不出來。")

    person_meaningful_dates = {}  # personId -> set(date_str)，全部歷史
    no_person_meaningful_count = 0
    account_first_bootstrap = {}
    account_first_call = {}
    account_first_meaningful = {}

    for event in events:
        acc = event.get("accountId")
        name = event.get("eventName")
        et_raw = event.get("eventTime") or ""
        if acc and et_raw and name == "account_bootstrapped":
            if acc not in account_first_bootstrap or et_raw < account_first_bootstrap[acc]:
                account_first_bootstrap[acc] = et_raw
        if acc and et_raw and name == "voice_session_started":
            if acc not in account_first_call or et_raw < account_first_call[acc]:
                account_first_call[acc] = et_raw
        if not core.is_meaningful_product_event(event):
            continue
        if acc and et_raw and (acc not in account_first_meaningful or et_raw < account_first_meaningful[acc]):
            account_first_meaningful[acc] = et_raw
        pid = event.get("personId")
        if not pid:
            no_person_meaningful_count += 1
            continue
        day_str = et_raw[:10] if et_raw else None
        if not day_str:
            continue
        person_meaningful_dates.setdefault(pid, set()).add(day_str)

    if no_person_meaningful_count:
        notes.append(
            f"有 {no_person_meaningful_count} 筆有意義互動事件沒有帶長輩身分，"
            "沒辦法歸到特定人身上——黏著度／留存先誠實不計這些，不硬湊。"
        )

    # 黏著度：近 windowDays 天
    active_people = 0
    meaningful_person_days = 0
    for day_set in person_meaningful_dates.values():
        in_window = [d for d in day_set if d >= since_date_str]
        if in_window:
            active_people += 1
            meaningful_person_days += len(in_window)
    avg_active_days = round(meaningful_person_days / active_people, 2) if active_people else None
    stickiness_rate = round(avg_active_days / days, 4) if avg_active_days is not None else None
    if not active_people:
        notes.append(f"近 {days} 天內還沒有任何長輩有『有意義互動』，黏著度先誠實回 null，不是 0。")

    stickiness = {
        "activePeople": active_people,
        "meaningfulPersonDays": meaningful_person_days,
        "avgActiveDays": avg_active_days,
        "rate": stickiness_rate,
    }

    # 留存：D1/D7/D14/D30（全部歷史，每人自己的第 0 天）
    retention = {}
    for offset, key in ((1, "d1"), (7, "d7"), (14, "d14"), (30, "d30")):
        cohort = 0
        retained = 0
        for day_set in person_meaningful_dates.values():
            day0_str = min(day_set)
            day0 = datetime.strptime(day0_str, "%Y-%m-%d").date()
            elapsed = (today_date - day0).days
            if elapsed < offset:
                continue
            cohort += 1
            target_day = (day0 + timedelta(days=offset)).strftime("%Y-%m-%d")
            if target_day in day_set:
                retained += 1
        rate = round(retained / cohort, 4) if cohort else None
        retention[key] = {"cohort": cohort, "retained": retained, "rate": rate}
        if not cohort:
            notes.append(
                f"D{offset} 留存目前分母是 0——還沒有人滿 {offset} 天可以算，"
                "不是沒人回來，等資料再多留一陣子就會有數字。"
            )

    # 啟用漏斗：註冊→撥出第一通→第一次聊上→付費（帳號層級、全部歷史）
    # 2026-12-02 修：「註冊」原本只數 App 送的 account_bootstrapped 事件（事件常漏送，正式 8 戶只數到 1），
    # 「付費」讀訂閱帳本卻沒排除測試帳號（數到 2 戶全是測試帳號）→ 出現「註冊 1、付費 2」。
    # 改成：註冊＝帳號表（加上有註冊事件的帳號）扣掉測試帳號；付費也扣測試帳號，
    # 帳號表讀得到時只算帳號表裡還在的帳號（刪掉的帳號留下的訂閱紀錄不算）。
    excluded_ids = core.analytics_excluded_id_set()
    try:
        table_account_ids = core.load_admin_growth_account_ids()
    except Exception as e:
        core.log_fallback_exception("load admin account ids for growth funnel", e)
        table_account_ids = None
    registered_accounts = set(account_first_bootstrap)
    if table_account_ids is not None:
        registered_accounts |= set(table_account_ids)
    else:
        notes.append("這次讀不到帳號表，『註冊』先只數 App 回傳的註冊紀錄，可能偏少。")
    registered_accounts -= excluded_ids
    paid_accounts = set()
    for row in sub_rows:
        acc = row.get("accountId")
        if not acc or acc in excluded_ids:
            continue
        if table_account_ids is not None and acc not in registered_accounts:
            continue
        status = str(row.get("status") or "").strip().lower()
        plan = str(row.get("activePlan") or "").strip().lower()
        if status == "active" and plan not in ("", "free") and not is_unpaid_grant_ledger_row(row):
            paid_accounts.add(acc)

    funnel_steps = [
        ("registered", "註冊", len(registered_accounts)),
        ("firstCall", "撥出第一通", len(account_first_call)),
        ("firstChat", "第一次真的聊上", len(account_first_meaningful)),
        ("paid", "付費", len(paid_accounts)),
    ]
    funnel = []
    prev_count = None
    for step, label, count in funnel_steps:
        rate = round(count / prev_count, 4) if prev_count else None
        funnel.append({"step": step, "label": label, "count": count, "rate": rate})
        prev_count = count
    if not sub_rows:
        notes.append(
            "目前查不到任何 subscription_ledger 紀錄，『付費』這關先誠實顯示 0，"
            "不代表系統壞了——App 還沒上架，這是預期中的狀態。"
        )

    try:
        free_funnel = free_minutes_funnel(core.load_admin_free_once_wallet_rows(), paid_accounts, core.analytics_excluded_id_set())
    except Exception as e:
        core.log_fallback_exception("free minutes funnel", e)
        free_funnel = None
        notes.append("新規則漏斗這次讀不到送分鐘的紀錄，先不顯示，不拿 0 充數。")

    principle_text = (
        "黏著度＝近 " + str(days) + " 天內，平均每個人有幾天真的用到"
        "（通話滿 1 分鐘或說了 3 句以上、做到提醒、家人傳話或看家庭看板，任一項就算）。"
        "「隔幾天還會回來」看第 1、7、14、30 天當天有沒有再用到，還沒滿那個天數的人不算。"
        "從註冊到付費看的是上架以來全部帳號；付費只算本人付的，企業席次和後台送的不算。"
    )

    return {
        "ok": True,
        "windowDays": days,
        "stickiness": stickiness,
        "retention": retention,
        "funnel": funnel,
        "freeMinutesFunnel": free_funnel,
        "dataRange": {"earliestEventAt": earliest_event_at, "days": data_range_days},
        "notes": notes,
        "principle": principle_text,
        "backend": core.data_backend_status(),
    }


def admin_feedback_summary(data=None):
    """後台整理：按類型/分類統計＋最新清單＋NPS 計算（推薦者9-10/中立7-8/批評者0-6）。
    優先讀 Supabase feedback_items（跨副本合併後的真資料）；026 沒跑或雲端不可用時退回本機
    備援檔（單一容器本地檔、多副本會分裂，誠實標成 degraded，2026-07-24 稽核補）。"""
    data = data or {}
    backend = core.data_backend()
    fallback_reason = "primary_disabled" if not backend.enabled() else "primary_unavailable"
    items = None
    try:
        remote_items = backend.load_admin_feedback_items(limit=5000)
        if remote_items is not None:
            items = remote_items
            record_admin_data_source(
                "feedback",
                "supabase",
                record_count=len(items),
                data_as_of=latest_record_timestamp(items),
            )
    except Exception as e:
        if backend.enabled() and not core.is_missing_table_error(e):
            raise e
        core.log_fallback_exception("load admin feedback items from Supabase", e)
    if items is None:
        items = core.read_json_file(core.FEEDBACK_PATH, [])
        if not isinstance(items, list):
            items = []
        record_admin_data_source(
            "feedback",
            "json",
            record_count=len(items),
            data_as_of=latest_record_timestamp(items),
            authority="fallback",
            degraded=True,
            degradation_reason=fallback_reason,
        )
    by_type, by_cat = {}, {}
    nps_scores = []
    for it in items:
        by_type[it.get("type") or "?"] = by_type.get(it.get("type") or "?", 0) + 1
        if it.get("category"):
            by_cat[it["category"]] = by_cat.get(it["category"], 0) + 1
        if it.get("type") == "nps" and isinstance(it.get("score"), int):
            nps_scores.append(it["score"])
    nps = None
    if nps_scores:
        promoters = sum(1 for x in nps_scores if x >= 9)
        detractors = sum(1 for x in nps_scores if x <= 6)
        nps = round((promoters - detractors) / len(nps_scores) * 100)
    limit = max(1, min(200, int(data.get("limit") or 50)))
    ftype = data.get("type")
    # 資料庫那條已經是新到舊、本機備援檔是舊到新：一律照時間排，最新的在前面
    marks = core.load_admin_inbox_marks()
    latest = sorted((it for it in items if not ftype or it.get("type") == ftype),
                    key=lambda it: it.get("createdAt") or "", reverse=True)
    latest = sorted(latest, key=lambda it: bool(marks.get(("feedback", str(it.get("id") or "")))))[:limit]  # 還沒看的先
    latest = [{**it, "handledAt": marks.get(("feedback", str(it.get("id") or "")))} for it in latest]
    return {"ok": True, "totals": by_type, "byCategory": by_cat, "nps": nps, "npsCount": len(nps_scores), "latest": latest}


def safe_diagnostic_duration_ms(value):
    try:
        return max(0, int(float(value or 0)))
    except (TypeError, ValueError, OverflowError):
        return 0


def safe_diagnostic_metric_ms(value, maximum=10000):
    """Return a bounded positive millisecond metric or None when malformed."""
    try:
        parsed = float(value)
    except (TypeError, ValueError, OverflowError):
        return None
    if parsed != parsed or parsed <= 0 or parsed > maximum:
        return None
    return int(round(parsed))


def safe_diagnostic_endpoint(value):
    raw = str(value or "").strip()[:512]
    if not raw:
        return ""
    try:
        parsed = urllib.parse.urlsplit(raw)
        if not parsed.scheme or not parsed.hostname:
            return raw.split("?", 1)[0].split("#", 1)[0][:160]
        hostname = parsed.hostname
        if ":" in hostname and not hostname.startswith("["):
            hostname = f"[{hostname}]"
        netloc = hostname
        if parsed.port:
            netloc = f"{netloc}:{parsed.port}"
        return urllib.parse.urlunsplit((parsed.scheme, netloc, parsed.path, "", ""))[:160]
    except (TypeError, ValueError):
        return raw.split("?", 1)[0].split("#", 1)[0].split("@", 1)[-1][:160]


def admin_voice_diagnostics_summary(data=None):
    """Summarize call traces without exposing audio, captions, tokens, or SDP."""
    data = data or {}
    days = max(1, min(90, int(data.get("days") or 7)))
    limit = max(1, min(200, int(data.get("limit") or 50)))
    # 跟 /admin/usage 同一個時間窗、同一套測試帳號排除，「卡在哪一步」加起來才會等於那邊的沒接成通數
    all_events = core.load_all_accounts_product_events(
        limit=20000, since_iso=_admin_window_start(days).strftime("%Y-%m-%dT%H:%M:%SZ"),
        fallback_on_error=True, event_name="voice_call_diagnostic")
    events = [event for event in all_events if not core.is_analytics_excluded_event(event)]
    failed_by_stage = {}
    traces = []
    by_outcome = {}
    by_failed_stage = {}
    by_last_success = {}
    total_ms = []
    barge_local_stop_ms = []
    barge_accepted = 0
    barge_rejected = 0
    for event in events:
        if event.get("eventName") != "voice_call_diagnostic":
            continue
        props = event.get("properties") if isinstance(event.get("properties"), dict) else {}
        outcome = str(props.get("outcome") or "unknown")[:40]
        failed_stage = str(props.get("firstFailedStage") or "")[:80]
        last_success = str(props.get("lastSuccessfulStage") or "")[:80]
        duration_ms = safe_diagnostic_duration_ms(props.get("totalMs"))
        context = props.get("context") if isinstance(props.get("context"), dict) else {}
        trace_barge_stop_ms = []
        stages = props.get("stages") if isinstance(props.get("stages"), list) else []
        for stage in stages:
            if not isinstance(stage, dict):
                continue
            stage_name = str(stage.get("stage") or "")
            details = stage.get("details") if isinstance(stage.get("details"), dict) else {}
            if stage_name == "barge_in_local_stop":
                stop_ms = safe_diagnostic_metric_ms(details.get("localStopMs"))
                if stop_ms is not None:
                    trace_barge_stop_ms.append(stop_ms)
                    barge_local_stop_ms.append(stop_ms)
            elif stage_name == "barge_in_server_ack":
                if details.get("accepted") is True:
                    barge_accepted += 1
                elif details.get("accepted") is False:
                    barge_rejected += 1
        by_outcome[outcome] = by_outcome.get(outcome, 0) + 1
        if failed_stage:
            by_failed_stage[failed_stage] = by_failed_stage.get(failed_stage, 0) + 1
        if outcome == "failed":
            failed_by_stage[failed_stage or "unknown"] = failed_by_stage.get(failed_stage or "unknown", 0) + 1
        if last_success:
            by_last_success[last_success] = by_last_success.get(last_success, 0) + 1
        total_ms.append(duration_ms)
        traces.append({
            "callId": str(props.get("callId") or event.get("sessionId") or "")[:96],
            "eventTime": event.get("eventTime") or event.get("createdAt"),
            "outcome": outcome,
            "reason": str(props.get("reason") or "")[:96],
            "firstFailedStage": failed_stage,
            "lastSuccessfulStage": last_success,
            "totalMs": duration_ms,
            "appVersion": str(context.get("appVersion") or "")[:24],
            "routeMode": str(context.get("routeMode") or "")[:40],
            "voiceEndpoint": safe_diagnostic_endpoint(context.get("voiceEndpoint")),
            "avatarEndpoint": safe_diagnostic_endpoint(context.get("avatarEndpoint")),
            "bargeInCount": len(trace_barge_stop_ms),
            "bargeInMaxLocalStopMs": max(trace_barge_stop_ms) if trace_barge_stop_ms else None,
        })
    traces.sort(key=lambda item: item.get("eventTime") or "", reverse=True)
    successful = sum(by_outcome.get(name, 0) for name in ("connected", "completed"))
    sorted_barge_ms = sorted(barge_local_stop_ms)
    p95_index = max(0, ((95 * len(sorted_barge_ms) + 99) // 100) - 1) if sorted_barge_ms else 0
    return {
        "ok": True,
        "windowDays": days,
        "count": len(traces),
        "successRate": round(successful / len(traces), 4) if traces else None,
        "totals": {
            "byOutcome": dict(sorted(by_outcome.items())),
            "byFailedStage": dict(sorted(by_failed_stage.items(), key=lambda item: (-item[1], item[0]))),
            # 只數「沒接成」的那些通；byFailedStage 連接通後才出狀況的也算進去
            "failedCallsByStage": dict(sorted(failed_by_stage.items(), key=lambda item: (-item[1], item[0]))),
            "byLastSuccessfulStage": dict(sorted(by_last_success.items(), key=lambda item: (-item[1], item[0]))),
            "averageTotalMs": round(sum(total_ms) / len(total_ms)) if total_ms else None,
            "bargeIn": {
                "count": len(sorted_barge_ms),
                "accepted": barge_accepted,
                "rejected": barge_rejected,
                "averageLocalStopMs": round(sum(sorted_barge_ms) / len(sorted_barge_ms)) if sorted_barge_ms else None,
                "p95LocalStopMs": sorted_barge_ms[p95_index] if sorted_barge_ms else None,
                "within300Rate": round(
                    sum(1 for value in sorted_barge_ms if value <= 300) / len(sorted_barge_ms),
                    4,
                ) if sorted_barge_ms else None,
            },
        },
        "recent": traces[:limit],
        "privacy": {
            "rawAudioStored": False,
            "rawTranscriptStored": False,
            "credentialsStored": False,
        },
        "backend": core.data_backend_status(),
    }

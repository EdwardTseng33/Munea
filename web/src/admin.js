(function () {
  "use strict";

  // ══════════ 選單：只保留「有真資料源」的頁（上線就緒·無假數據） ══════════
  const NAV = [
    { group: "營運總覽", items: [
      { id: "overview", label: "總覽儀表板" },
    ]},
    { group: "用戶與守護", items: [
      { id: "users", label: "用戶管理" },
      { id: "safety", label: "安全守護警示", badge: "safety" },
      { id: "medication", label: "用藥與回診" },
      { id: "familyHealth", label: "家庭圈健康度" },
      { id: "moodTrend", label: "心情趨勢" },
      { id: "bondDepth", label: "關係深度" },
      { id: "growth", label: "成長與黏著" },
    ]},
    { group: "營收", items: [
      { id: "subscription", label: "訂閱與分鐘" },
    ]},
    { group: "企業客戶", items: [
      { id: "enterpriseClients", label: "客戶列表", badge: "entOverdue" },
      { id: "enterprisePayments", label: "收款登記" },
      { id: "enterpriseBillingSettings", label: "開票與收款設定", badge: "entBillingMissing" },
    ]},
    { group: "服務與紀錄", items: [
      { id: "feedback", label: "用戶意見", badge: "feedback" },
      { id: "records", label: "系統紀錄" },
    ]},
  ];
  const CRUMB = {}, TITLE = {};
  NAV.forEach((g) => g.items.forEach((it) => { CRUMB[it.id] = g.group; TITLE[it.id] = it.label; }));
  // 單一公司明細不放側欄（跟「用戶明細」一樣靠列表列「查看」進入），但要能吃 hash 路由
  TITLE.enterpriseClientDetail = "企業客戶明細"; CRUMB.enterpriseClientDetail = "企業客戶";

  const ICON_PATHS = {
    overview: '<rect x="3" y="3" width="7" height="9" rx="1.5"/><rect x="14" y="3" width="7" height="5" rx="1.5"/><rect x="14" y="12" width="7" height="9" rx="1.5"/><rect x="3" y="16" width="7" height="5" rx="1.5"/>',
    users: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M17 3.13a4 4 0 0 1 0 7.75"/>',
    safety: '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>',
    subscription: '<rect x="2" y="5" width="20" height="14" rx="2.5"/><path d="M2 10h20"/>',
    feedback: '<path d="M22 12h-6l-2 3h-4l-2-3H2"/><path d="M5.5 5.1L2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.5-6.9A2 2 0 0 0 16.8 4H7.2a2 2 0 0 0-1.7 1.1z"/>',
    records: '<rect x="3" y="3" width="18" height="18" rx="2"/><path d="M8 8h8M8 12h8M8 16h5"/>',
    medication: '<path d="m10.5 20.5 10-10a4.95 4.95 0 1 0-7-7l-10 10a4.95 4.95 0 1 0 7 7Z"/><path d="m8.5 8.5 7 7"/>',
    familyHealth: '<path d="m3 9.5 9-7.5 9 7.5"/><path d="M5 8.5V21h14V8.5"/><path d="M9 21v-6h6v6"/>',
    moodTrend: '<circle cx="12" cy="12" r="9"/><path d="M8 14s1.5 2 4 2 4-2 4-2"/><path d="M9 9h.01M15 9h.01"/>',
    bondDepth: '<path d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.29 1.51 4.04 3 5.5l7 7Z"/>',
    growth: '<path d="M3 3v18h18"/><path d="M18.7 8 12 14.7l-3.5-3.5L3 16.7"/>',
    settings: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 0 1-4 0v-.1A1.7 1.7 0 0 0 9 19.4a1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 0 1 0-4h.1A1.7 1.7 0 0 0 4.6 9a1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 0 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 0 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>',
    calendar: '<rect x="3" y="4" width="18" height="18" rx="2"/><path d="M16 2v4M8 2v4M3 10h18"/>',
    enterpriseClients: '<rect x="2" y="7" width="20" height="14" rx="2"/><path d="M16 21V5a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v16"/>',
    enterprisePayments: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/>',
    enterpriseBillingSettings: '<rect x="2" y="6" width="20" height="12" rx="2"/><circle cx="12" cy="12" r="2.5"/><path d="M6 12h.01M18 12h.01"/>',
  };
  function icon(id, cls){ return `<svg class="${cls||"nav-ico"}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICON_PATHS[id]||""}</svg>`; }

  // ══════════ 狀態 ══════════
  const ADMIN_BASE_KEY = "munea.admin.apiBaseUrl";
  const ADMIN_TOKEN_KEY = "munea.admin.token";
  const ASSUME_KEY = "munea.admin.assumptions";
  const DEFAULT_LOCAL_API = "http://127.0.0.1:8200";
  const REQUEST_TIMEOUT_MS = 15000;
  const ADMIN_DATA_META_SCHEMA = "munea.admin-data-meta.v1";
  // 2026-10-26 Edward 拍板後台正式網址 admin.munea.net（Cloud Run 網域綁定、設定單 docs/後台網址-admin.munea.net-設定單-2026-10-26.md）
  const KNOWN_ADMIN_HOSTS = ["munea-brain-staging-491603544409.asia-east1.run.app", "admin.munea.net"];
  // 相容目前已部署的薄門；它不是管理憑證。部署端可在載入本檔前設定
  // window.MUNEA_ADMIN_APP_KEY，下一步即可把這個相容值從靜態資產移除。
  const LEGACY_APP_KEY = "mnk_03d3a1545a3c5215b924c162c54e83f2ecd059e5";
  const state = { data: null, errors: {}, connected: false, loading: false, page: "overview", tabs: {}, base: "", token: "", mobileNavOpen: false };
  // 開頁時若記得上次登入，先別閃出登入框——等自動連線結果出來再決定
  let autoLoginInFlight = false;

  const EP_LIST = {
    northStar: ["/admin/north-star", { days: 30 }],
    usage: ["/admin/usage", { days: 30 }],
    accounts: ["/admin/accounts", { limit: 50 }],
    subscriptionMetrics: ["/admin/subscription-metrics", { days: 30 }],
    credits: ["/admin/credits", { limit: 25 }],
    feedback: ["/admin/feedback", { limit: 20 }],
    safety: ["/admin/safety-events", { days: 30, limit: 30 }],
    privacy: ["/admin/privacy-requests", { limit: 20 }],
    summaries: ["/admin/conversation-summaries", { limit: 20 }],
    audit: ["/admin/audit-events", { limit: 20 }],
    medication: ["/admin/medication-adherence", { days: 30, limit: 50 }],
    familyHealth: ["/admin/family-health", { days: 30, limit: 50 }],
    moodTrend: ["/admin/mood-trend", { days: 30, limit: 50 }],
    bondDepth: ["/admin/bond-depth", { days: 30, limit: 50, stuckDays: 14 }],
    growth: ["/admin/growth-metrics", { days: 30 }],
    voiceDiagnostics: ["/admin/voice-diagnostics", { days: 7, limit: 20 }],
  };

  // ══ 每一頁要吃哪幾份資料（2026-10-26 登入提速）══
  // 以前登入成功就一口氣打滿 EP_LIST 全部 15 支、全部回來才畫畫面——最慢那支（通常是關係深度／家庭圈）
  // 決定整頁要等多久；伺服器剛睡醒時 15 支一起逾時，整頁空白還得重打一輪。
  // 現在：登入只抓「現在這一頁要的」＋側欄紅點要的（通常 3–5 支），其它頁進場才抓（ensurePageData）。
  // EP_LIST 本身不動（scripts/admin-smoke.ps1 跟它有 1:1 契約測試）。
  const PAGE_DATA = {
    overview: ["northStar", "usage", "subscriptionMetrics", "voiceDiagnostics"],
    users: ["accounts", "safety"],
    safety: ["safety"],
    medication: ["medication", "accounts"],
    familyHealth: ["familyHealth"],
    moodTrend: ["moodTrend", "accounts"],
    bondDepth: ["bondDepth"],
    growth: ["growth", "subscriptionMetrics"],
    subscription: ["subscriptionMetrics", "credits", "accounts"],
    feedback: ["feedback", "privacy"],
    records: ["summaries", "audit"],
  };
  const BADGE_DATA = ["safety", "feedback"]; // 側欄「需人工跟進」「新意見」紅點要的
  function pageDataKeys(id){ return (PAGE_DATA[id]||[]).concat(BADGE_DATA); }

  const CHART = { teal: "#3AA8A0", coral: "#E08B45", gold: "#E0B354", prev: "#C9C0B0", grid: "#ECE6DA", ink: "#33403D", muted: "#5E6D68" }; // muted 跟 admin.css --muted 同步（2026-10-28 對比 5.09:1）
  const cc = { teal: CHART.teal, coral: CHART.coral, gold: CHART.gold, prev: CHART.prev };
  const ADMIN_FORMAT_LOCALE = (window.MuneaAdminI18n && window.MuneaAdminI18n.current()) || "zh-TW";
  const ADMIN_FORMAT_TIME_ZONE = String(window.MUNEA_ADMIN_TIME_ZONE || Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC");
  // 手機圖表軸字鎖 14px（2026-07-22 女巫 Gate2 · bondDepth/growth 反映最明顯，其餘圖表共用同一套函式一併受益）
  function axisFontPx(){ try{ return window.innerWidth<=880?14:11; }catch(e){ return 11; } }
  const $ = (id) => document.getElementById(id);
  const esc = (v) => String(v ?? "").replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;").replace(/'/g,"&#39;");
  const n = (v) => (v==null||v===""||isNaN(v))?"–":Number(v).toLocaleString("en-US");
  function storageGet(store,key){ try{ return store.getItem(key)||""; }catch(e){ return ""; } }
  function storageSet(store,key,value){ try{ store.setItem(key,value); return true; }catch(e){ return false; } }
  function storageRemove(store,key){ try{ store.removeItem(key); }catch(e){} }

  // ══════════ 登入鑰匙的存放（統一走這三個口，之後要換存法只改這裡） ══════════
  // 目前刻意只存 sessionStorage：後台通行碼等同萬能鑰匙、伺服器端不會換，
  // 所以不留在 localStorage（2026-07-16 #114 安全加固立的規矩）。
  // 代價是關掉分頁就要重登——要解需要伺服器端改發「有期限的臨時通行證」。
  function saveAdminToken(token){ if(token) storageSet(sessionStorage,ADMIN_TOKEN_KEY,token); }
  function readAdminToken(){ return storageGet(sessionStorage,ADMIN_TOKEN_KEY); }
  function clearAdminToken(){ storageRemove(sessionStorage,ADMIN_TOKEN_KEY); }
  // 錯誤訊息是不是「鑰匙不對」——只有這種才該把人請回登入畫面；
  // 連不到伺服器 / 超時只是暫時的，重登也沒用，不要打斷他。
  function isAuthError(m){ return /invalid_admin_token|admin_token_not_configured|http_40[13]/.test(String(m||"")); }
  function runtimeAppKey(){ return String(window.MUNEA_ADMIN_APP_KEY||LEGACY_APP_KEY||"").trim(); }
  function requestHeaders(extra){
    const headers=Object.assign({},extra||{}),key=runtimeAppKey();
    if(key) headers["X-Munea-Key"]=key;
    return headers;
  }
  function normalizeAdminBaseUrl(raw){
    let url;
    try{ url=new URL(String(raw||""),location.href); }catch(e){ throw new Error("invalid_admin_url"); }
    if(!/^https?:$/.test(url.protocol)) throw new Error("invalid_admin_url");
    const local=/^(localhost|127\.0\.0\.1|\[?::1\]?)$/i.test(url.hostname);
    if(url.protocol!=="https:"&&!local) throw new Error("insecure_admin_url");
    const injected=Array.isArray(window.MUNEA_ADMIN_ALLOWED_HOSTS)?window.MUNEA_ADMIN_ALLOWED_HOSTS:[];
    const allowed=local||url.origin===location.origin||KNOWN_ADMIN_HOSTS.concat(injected).includes(url.hostname);
    if(!allowed) throw new Error("untrusted_admin_host");
    return url.origin;
  }

  // 真資料取用（沒連線/沒資料一律空，不編）
  const D = () => state.data || {};
  const northStar = () => D().northStar || {};
  const usage = () => D().usage || {};
  const subM = () => D().subscriptionMetrics || {};
  const creditsSummary = () => D().credits || {};
  const daily = () => usage().daily || [];
  const ecount = () => usage().eventCounts || {};
  const medication = () => D().medication || {};
  const familyHealth = () => D().familyHealth || {};
  const moodTrend = () => D().moodTrend || {};
  const bondDepth = () => D().bondDepth || {};
  const growth = () => D().growth || {};
  // 企業客戶（B2B 席次）：各頁進場才現查，不掛進 loadAll 的 EP_LIST（那張表跟
  // scripts/admin-smoke.ps1 有 1:1 契約測試，後端路由還沒接好前先不碰）
  function entClients(){ return ((state.tabs.entClientsList && state.tabs.entClientsList.data) || {}).clients || []; }
  function entInvoices(){ return ((state.tabs.entInvoicesList && state.tabs.entInvoicesList.data) || {}).invoices || []; }

  function missingDataMeta(endpointKey){
    return {schema:ADMIN_DATA_META_SCHEMA,metricVersion:"unknown",generatedAt:null,dataAsOf:null,status:"unverified",degraded:true,degradationReasons:["metadata_missing"],freshness:{status:"unknown",reason:"metadata_missing"},sources:[],endpointKey};
  }
  function normalizeDataMeta(payload,endpointKey){
    const meta=payload&&payload.meta;
    if(!meta||meta.schema!==ADMIN_DATA_META_SCHEMA) return missingDataMeta(endpointKey);
    return Object.assign(missingDataMeta(endpointKey),meta,{endpointKey});
  }
  function dataQualitySummary(){
    const entries=Object.entries(state.data||{}),metas=entries.map(([key,payload])=>normalizeDataMeta(payload,key));
    const degraded=metas.filter((meta)=>meta.degraded===true);
    const missing=metas.filter((meta)=>(meta.degradationReasons||[]).includes("metadata_missing"));
    const empty=metas.filter((meta)=>meta.status==="empty");
    const timestamps=metas.map((meta)=>meta.dataAsOf).filter(Boolean).sort();
    return {total:metas.length,degraded:degraded.length,missing:missing.length,empty:empty.length,dataAsOf:timestamps.length?timestamps[timestamps.length-1]:null};
  }

  function fmtMoney(v){ return (v==null||isNaN(v))?"–":"NT$"+Math.round(Number(v)).toLocaleString("en-US"); }
  function pct(v){ return (v==null||isNaN(v))?"–":Math.round(Number(v)*100)+"%"; }
  function shortDate(iso){ const p=String(iso).split("-"); return p.length===3?`${+p[1]}/${+p[2]}`:iso; }
  function fmtTime(v){ if(!v)return "–"; const d=new Date(v); if(isNaN(d))return String(v); try{ return new Intl.DateTimeFormat(ADMIN_FORMAT_LOCALE,{timeZone:ADMIN_FORMAT_TIME_ZONE,month:"numeric",day:"numeric",hour:"2-digit",minute:"2-digit",hour12:false}).format(d);}catch(e){return String(v);} }
  function fmtDate(v){ if(!v)return "–"; const d=new Date(v); if(isNaN(d))return String(v); try{ return new Intl.DateTimeFormat(ADMIN_FORMAT_LOCALE,{timeZone:ADMIN_FORMAT_TIME_ZONE,year:"numeric",month:"numeric",day:"numeric"}).format(d);}catch(e){return String(v);} }
  function zh(map,v,f){ if(v==null||v==="")return f||"–"; return map[String(v).toLowerCase()]||String(v); }
  const RISK_LABEL_BY_LOCALE = {
    "zh-TW": { crisis:"危機", critical:"危機", high:"高風險", medium:"中風險", moderate:"中風險", low:"低風險", none:"低" },
    en: { crisis:"Crisis", critical:"Crisis", high:"High risk", medium:"Medium risk", moderate:"Medium risk", low:"Low risk", none:"Low" },
    ja: { crisis:"危機", critical:"危機", high:"高リスク", medium:"中リスク", moderate:"中リスク", low:"低リスク", none:"低" },
    es: { crisis:"Crisis", critical:"Crisis", high:"Riesgo alto", medium:"Riesgo medio", moderate:"Riesgo medio", low:"Riesgo bajo", none:"Bajo" },
  };
  const RISK_ZH = RISK_LABEL_BY_LOCALE[ADMIN_FORMAT_LOCALE] || RISK_LABEL_BY_LOCALE["zh-TW"];
  const FB_ZH = { bug:"問題回報", idea:"功能許願", praise:"稱讚", nps:"打分數", survey:"問卷" };
  const FB_TONE = { bug:"warn", idea:"gold", praise:"ok", nps:"mute", survey:"mute" };
  const PV_ZH = { account_deletion:"刪除帳號", deletion:"刪除帳號", export:"資料副本", data_export:"資料副本", correction:"資料更正" };
  const ST_ZH = { pending:"待處理", open:"待處理", received:"已收到", processing:"處理中", done:"已完成", completed:"已完成", closed:"已結案" };
  const CREDIT_ZH = { subscription_monthly_allowance:"每月方案分鐘", credit_grant:"後台發放分鐘", credit_consume:"使用分鐘", free_signup_voice_avatar_trial:"註冊送的分鐘", apple_purchase:"加買分鐘", apple_purchase_refunded:"加購退款", apple_refund_reversed:"退款回沖", call_consume:"通話用掉" };
  const LOCALE_LABEL = { "zh-TW":"\u7e41\u9ad4\u4e2d\u6587", en:"English", ja:"日本語", es:"Español" };
  const MARKET_TEXT_BY_LOCALE = {
    "zh-TW": { chat:"聊天", tableHeader:"地區／語言", country:"國家／地區", appLanguage:"App 操作語言", conversationLanguage:"陪伴聊天語言", timeZone:"時區", policyRegions:"安全／法律區域", dataRegion:"資料區域" },
    en: { chat:"conversation", tableHeader:"Region / language", country:"Country / region", appLanguage:"App UI language", conversationLanguage:"Companion conversation language", timeZone:"Time zone", policyRegions:"Safety / legal region", dataRegion:"Data region" },
    ja: { chat:"会話", tableHeader:"地域／言語", country:"国／地域", appLanguage:"Appの表示言語", conversationLanguage:"会話言語", timeZone:"タイムゾーン", policyRegions:"安全／法務地域", dataRegion:"データ地域" },
    es: { chat:"conversación", tableHeader:"Región / idioma", country:"País / región", appLanguage:"Idioma de la interfaz", conversationLanguage:"Idioma de conversación", timeZone:"Zona horaria", policyRegions:"Región de seguridad / legal", dataRegion:"Región de datos" },
  };
  const MARKET_TEXT = MARKET_TEXT_BY_LOCALE[ADMIN_FORMAT_LOCALE] || MARKET_TEXT_BY_LOCALE["zh-TW"];
  function accountLocaleContext(account){
    const a=account||{},p=a.primaryPerson||{},ctx=a.localeContext||{};
    return {
      uiLocale:ctx.uiLocale||a.locale||"—",
      conversationLocale:ctx.conversationLocale||p.locale||a.locale||"—",
      countryCode:ctx.countryCode||p.regionCode||"—",
      timeZone:ctx.timeZone||p.timezone||"—",
      safetyRegion:ctx.safetyRegion||"—",
      legalRegion:ctx.legalRegion||"—",
      dataRegion:ctx.dataRegion||"—",
    };
  }
  function localeLabel(locale){
    const raw=String(locale||"—"), normalized=/^zh/i.test(raw)?"zh-TW":(/^en/i.test(raw)?"en":(/^ja/i.test(raw)?"ja":(/^es/i.test(raw)?"es":"")));
    return LOCALE_LABEL[normalized]||raw;
  }
  function accountMarketSearchText(account){
    const ctx=accountLocaleContext(account);
    return [ctx.countryCode,ctx.uiLocale,localeLabel(ctx.uiLocale),ctx.conversationLocale,localeLabel(ctx.conversationLocale),ctx.timeZone,ctx.safetyRegion,ctx.legalRegion,ctx.dataRegion].join(" ").toLowerCase();
  }
  function accountMarketCell(account){
    const ctx=accountLocaleContext(account);
    const language=ctx.uiLocale===ctx.conversationLocale
      ?localeLabel(ctx.uiLocale)
      :`${localeLabel(ctx.uiLocale)} UI · ${localeLabel(ctx.conversationLocale)} ${MARKET_TEXT.chat}`;
    return `<span class="market-cell"><b>${esc(ctx.countryCode)}</b><span class="muted small">${esc(language)}</span></span>`;
  }

  // ══════════ 元件 ══════════
  function kpiRow(items){
    return `<div class="kpi-row">${items.map((k,i)=>`
      <div class="kpi ${k.star?(k.tone==="alert"?"kpi-accent-alert":"kpi-accent"):""}">
        <div class="kpi-top"><span class="kpi-label">${esc(k.label)}${k.info?` <span class="kpi-info" title="${esc(k.info)}">ⓘ</span>`:""}</span></div>
        <div class="kpi-value">${esc(k.value)}${k.unit?`<span class="unit">${esc(k.unit)}</span>`:""}</div>
        ${k.sub?`<div class="kpi-sub">${esc(k.sub)}</div>`:""}
        ${k.extra||""}
      </div>`).join("")}</div>`;
  }
  function card(title, note, body, headRight){
    return `<div class="card"><div class="card-head"><div><h3>${esc(title)}</h3>${note?`<div class="card-note">${esc(note)}</div>`:""}</div>${headRight||""}</div>${body}</div>`;
  }
  function principle(text){ return `<div class="principle">${text.indexOf("<")>-1?text:esc(text)}</div>`; }
  function emptyBox(text){ return `<div class="empty-note">${esc(text)}</div>`; }
  // 讀取中骨架（2026-10-28）：三條會呼吸的灰條取代一行「讀取中…」，文字留給螢幕閱讀器（i18n 仍翻得到）
  function skeletonBox(text){ return `<div class="skeleton-box" role="status" aria-live="polite"><span class="sr-only">${esc(text)}</span><i></i><i></i><i></i></div>`; }
  function chartMount(id){ return `<div class="chart-box" id="${id}"></div>`; }
  const pending = [];

  // ══════════ 圖表（純 SVG） ══════════
  const NS = "http://www.w3.org/2000/svg";
  function svg(tag,a){ const e=document.createElementNS(NS,tag); for(const k in a) e.setAttribute(k,a[k]); return e; }
  function niceMax(v){ if(!v||v<=0) return 4; const raw=v*1.12, mag=Math.pow(10,Math.floor(Math.log10(raw))); for(const m of [1,2,2.5,4,5,8,10]) if(m*mag>=raw) return m*mag; return 10*mag; }
  function tip(html,x,y){ const t=$("chartTip"); t.innerHTML=html; t.hidden=false; const r=t.getBoundingClientRect(); let px=x+14,py=y+14; if(px+r.width>innerWidth-8)px=x-r.width-14; if(py+r.height>innerHeight-8)py=y-r.height-14; t.style.left=px+"px"; t.style.top=py+"px"; }
  function hideTip(){ $("chartTip").hidden=true; }
  function allZero(series){ return series.every((s)=>s.values.every((v)=>!v)); }
  // 圖表 viewBox 寬度＝容器實際渲染寬度（1 SVG 單位＝1 CSS px），font-size 才會是「宣告多少、畫面就是多少」
  // （2026-07-22 女巫 Gate2 抓到：舊碼 viewBox 寫死 760、CSS width:100% 縮放進卡片後，字級被整體乘上縮放係數，
  //   手機卡寬 ~305px 時 declared 14px 只剩約 5.6px 真實渲染——不只手機，桌面不同卡寬也各自被乘出不同真實字級）
  function chartRenderWidth(box, fallback){
    try{ const w=Math.round(box.getBoundingClientRect().width); return w>40?w:fallback; }
    catch(e){ return fallback; }
  }

  function columnChart(box, labels, series, opts){
    opts=opts||{};
    if(!labels.length || allZero(series)){ box.innerHTML=emptyBox(opts.empty||"還沒有資料——有用戶互動後就會長出來。"); return; }
    const W=chartRenderWidth(box,760),H=190,L=44,R=14,T=14,B=28, pw=W-L-R, ph=H-T-B;
    const max=niceMax(Math.max(1,...series.flatMap((s)=>s.values))), y=(v)=>T+ph-(v/max)*ph;
    const chartLabel=series.map((se)=>se.name).join("、")+`，${labels.length} 個期間`;
    const s=svg("svg",{viewBox:`0 0 ${W} ${H}`,role:"img","aria-label":chartLabel});
    for(let t=0;t<=4;t++){ const val=max/4*t,gy=y(val); s.appendChild(svg("line",{x1:L,x2:W-R,y1:gy,y2:gy,stroke:CHART.grid,"stroke-width":1})); const tx=svg("text",{x:L-8,y:gy+4,"text-anchor":"end","font-size":axisFontPx(),fill:CHART.muted}); tx.textContent=n(Math.round(val)); s.appendChild(tx); }
    const band=pw/labels.length, groupW=Math.min(band*0.62,series.length*20+(series.length-1)*4), barW=Math.min(22,(groupW-(series.length-1)*4)/series.length);
    const lstep=Math.max(1,Math.ceil(labels.length/8));
    labels.forEach((lb,i)=>{ const cx=L+band*i+band/2,startX=cx-groupW/2;
      series.forEach((se,si)=>{ const v=se.values[i],top=y(v),x=startX+si*(barW+4),h=Math.max(0,T+ph-top);
        const path=svg("path",{d:h<=0.5?`M ${x} ${T+ph} h ${barW}`:`M ${x} ${T+ph} V ${top+4} Q ${x} ${top} ${x+4} ${top} H ${x+barW-4} Q ${x+barW} ${top} ${x+barW} ${top+4} V ${T+ph} Z`,fill:se.color});
        path.addEventListener("mousemove",(e)=>tip(`<div>${esc(lb)}${series.length>1?" · "+esc(se.name):""}</div><b>${n(v)}</b>${opts.unit?" "+opts.unit:""}`,e.clientX,e.clientY));
        path.addEventListener("mouseleave",hideTip); s.appendChild(path); });
      if(i%lstep===0||(i===labels.length-1&&(labels.length-1)%lstep>=Math.ceil(lstep/2))){ const tl=svg("text",{x:cx,y:H-8,"text-anchor":"middle","font-size":axisFontPx(),fill:CHART.muted}); tl.textContent=lb; s.appendChild(tl); } });
    box.innerHTML=""; box.appendChild(s);
    if(series.length>1){ const lg=document.createElement("div"); lg.className="legend"; lg.innerHTML=series.map((se)=>`<span class="key"><span class="swatch" style="background:${se.color}"></span>${esc(se.name)}</span>`).join(""); box.appendChild(lg); }
  }

  function lineChart(box, labels, series, opts){
    opts=opts||{};
    if(!labels.length || allZero(series)){ box.innerHTML=emptyBox(opts.empty||"還沒有資料。"); return; }
    const W=chartRenderWidth(box,760),H=180,L=44,R=16,T=14,B=26, pw=W-L-R, ph=H-T-B;
    const maxV=opts.maxY||niceMax(Math.max(1,...series.flatMap((s)=>s.values))), minV=opts.minY||0;
    const nP=labels.length, x=(i)=>L+(nP<=1?pw/2:(i/(nP-1))*pw), y=(v)=>T+ph-((v-minV)/(maxV-minV))*ph;
    const chartLabel=series.map((se)=>se.name).join("、")+`，${labels.length} 個期間`;
    const s=svg("svg",{viewBox:`0 0 ${W} ${H}`,role:"img","aria-label":chartLabel});
    for(let t=0;t<=4;t++){ const val=minV+(maxV-minV)/4*t,gy=y(val); s.appendChild(svg("line",{x1:L,x2:W-R,y1:gy,y2:gy,stroke:CHART.grid,"stroke-width":1})); const tx=svg("text",{x:L-8,y:gy+4,"text-anchor":"end","font-size":axisFontPx(),fill:CHART.muted}); tx.textContent=n(Math.round(val)); s.appendChild(tx); }
    const step=Math.max(1,Math.ceil(nP/7));
    for(let i=0;i<nP;i+=step){ const tx=svg("text",{x:x(i),y:H-6,"text-anchor":"middle","font-size":axisFontPx(),fill:CHART.muted}); tx.textContent=labels[i]; s.appendChild(tx); }
    series.forEach((se)=>{ const pts=se.values.map((v,i)=>`${x(i)},${y(v)}`).join(" ");
      if(se.wash) s.appendChild(svg("polygon",{points:`${L},${T+ph} ${pts} ${x(nP-1)},${T+ph}`,fill:se.color,opacity:.1}));
      s.appendChild(svg("polyline",{points:pts,fill:"none",stroke:se.color,"stroke-width":2,"stroke-linejoin":"round","stroke-linecap":"round"}));
      const lv=se.values[nP-1]; s.appendChild(svg("circle",{cx:x(nP-1),cy:y(lv),r:4.5,fill:se.color,stroke:"#fff","stroke-width":2})); });
    const overlay=svg("rect",{x:L,y:T,width:pw,height:ph,fill:"transparent"});
    const cross=svg("line",{x1:0,x2:0,y1:T,y2:T+ph,stroke:CHART.muted,"stroke-width":1,opacity:0}); s.appendChild(cross);
    const dots=series.map((se)=>{ const d=svg("circle",{r:5,fill:se.color,stroke:"#fff","stroke-width":2,opacity:0}); s.appendChild(d); return d; });
    overlay.addEventListener("mousemove",(e)=>{ const r=s.getBoundingClientRect(); const px=(e.clientX-r.left)/r.width*W; const i=Math.max(0,Math.min(nP-1,Math.round((px-L)/pw*(nP-1)))); cross.setAttribute("x1",x(i)); cross.setAttribute("x2",x(i)); cross.setAttribute("opacity",.4); const rows=series.map((se,si)=>{dots[si].setAttribute("cx",x(i));dots[si].setAttribute("cy",y(se.values[i]));dots[si].setAttribute("opacity",1);return `<span style="color:#c9d6cf">${esc(se.name)}</span> <b>${se.values[i]}</b>`;}); tip(`<div>${esc(labels[i])}</div>${rows.join("<br>")}`,e.clientX,e.clientY); });
    overlay.addEventListener("mouseleave",()=>{ cross.setAttribute("opacity",0); dots.forEach((d)=>d.setAttribute("opacity",0)); hideTip(); });
    s.appendChild(overlay); box.innerHTML=""; box.appendChild(s);
    if(series.length>1){ const lg=document.createElement("div"); lg.className="legend"; lg.innerHTML=series.map((se)=>`<span class="key"><span class="swatch" style="background:${se.color}"></span>${esc(se.name)}</span>`).join(""); box.appendChild(lg); }
  }

  // 留存專用折線圖：留存要看的是「掉多快」，用長條看不出趨勢。
  // 算不出來的節點（例如資料還沒滿 30 天）畫成虛線空心點＋說明，不畫成 0——0 會被誤讀成「沒人回來」。
  function retentionChart(box, pts){
    const W=chartRenderWidth(box,760),H=230,L=48,R=24,T=26,B=44, pw=W-L-R, ph=H-T-B;
    const nP=pts.length;
    const x=(i)=>L+(nP<=1?pw/2:(i/(nP-1))*pw), y=(v)=>T+ph-(v/100)*ph;
    const s=svg("svg",{viewBox:`0 0 ${W} ${H}`,role:"img","aria-label":"留存曲線"});
    for(let t=0;t<=4;t++){
      const val=25*t, gy=y(val);
      s.appendChild(svg("line",{x1:L,x2:W-R,y1:gy,y2:gy,stroke:CHART.grid,"stroke-width":1}));
      const tx=svg("text",{x:L-10,y:gy+4,"text-anchor":"end","font-size":axisFontPx(),fill:CHART.muted}); tx.textContent=val+"%"; s.appendChild(tx);
    }
    const known=pts.map((p,i)=>({...p,i})).filter((p)=>p.rate!=null);
    if(known.length>1){
      s.appendChild(svg("polyline",{points:known.map((p)=>`${x(p.i)},${y(p.rate*100)}`).join(" "),
        fill:"none",stroke:cc.teal,"stroke-width":2.5,"stroke-linejoin":"round","stroke-linecap":"round"}));
    }
    pts.forEach((p,i)=>{
      const lb=svg("text",{x:x(i),y:H-16,"text-anchor":"middle","font-size":axisFontPx(),fill:p.rate==null?CHART.muted:CHART.ink,"font-weight":p.rate==null?"400":"600"});
      lb.textContent=p.label; s.appendChild(lb);
      if(p.rate==null){
        // 尚未到期：虛線空心點＋「還要 N 天」，明白區分「還沒到」與「掉到 0」
        s.appendChild(svg("circle",{cx:x(i),cy:y(0)-ph/2,r:6,fill:"#fff",stroke:CHART.muted,"stroke-width":1.5,"stroke-dasharray":"3 3"}));
        const w=svg("text",{x:x(i),y:y(0)-ph/2-14,"text-anchor":"middle","font-size":axisFontPx(),fill:CHART.muted});
        w.textContent=p.wait||"還沒到"; s.appendChild(w);
        return;
      }
      const cy=y(p.rate*100);
      s.appendChild(svg("circle",{cx:x(i),cy,r:5,fill:cc.teal,stroke:"#fff","stroke-width":2}));
      // 第一個點的數值往右挪一點，免得跟左側刻度字黏在一起
      const anch=i===0?"start":(i===nP-1?"end":"middle");
      const vx=i===0?x(i)+8:(i===nP-1?x(i)-8:x(i));
      const v=svg("text",{x:vx,y:cy-13,"text-anchor":anch,"font-size":Math.max(13,axisFontPx()),fill:CHART.ink,"font-weight":"700"});
      v.textContent=Math.round(p.rate*100)+"%"; s.appendChild(v);
      if(p.cohort){
        const c=svg("text",{x:x(i),y:H-2,"text-anchor":"middle","font-size":axisFontPx(),fill:CHART.muted});
        c.textContent=`${p.retained}／${p.cohort} 人`; s.appendChild(c);
      }
    });
    box.innerHTML=""; box.appendChild(s);
  }

  // ══════════ 頁面渲染（只吃真資料） ══════════
  function connectionNoticeHTML(){
    const failed=Object.keys(state.errors||{});
    if(!failed.length) return "";
    const paths=failed.map((key)=>EP_LIST[key]?.[0]||key).join("、");
    if(state.connected){
      return `<div class="ops-notice warn" role="status"><strong>部分資料暫時讀不到</strong>${esc(paths)}。畫面保留已成功載入的資料，請稍後重新整理。</div>`;
    }
    const first=state.errors[failed[0]];
    return `<div class="ops-notice error" role="alert"><strong>營運資料載入失敗</strong>${esc(explainErr(first))}。請稍後重試；若一直失敗請重新登入。 <button type="button" class="btn-ghost" data-retry>重新整理</button> <button type="button" class="btn-ghost" data-relogin>重新登入</button></div>`;
  }
  function dataQualityNoticeHTML(){
    if(!state.connected||state.page!=="overview") return "";
    const q=dataQualitySummary();
    const asof=q.dataAsOf?`資料更新到 ${esc(fmtTime(q.dataAsOf))}`:"資料更新時間待確認";
    if(q.missing){
      return `<div class="ops-notice warn" role="status"><strong>部分數字還沒標明來源</strong>有 ${q.missing} 個區塊還沒回報數字是從哪來、算到哪一刻；可以先看，但別當成已確認的最新值。</div>`;
    }
    if(q.degraded){
      return `<div class="ops-notice warn" role="status"><strong>部分數字目前是暫代資料</strong>有 ${q.degraded} 個區塊用的是測試／備援資料，顯示 0 不代表真的是 0。${q.dataAsOf?` ${asof}。`:""}</div>`;
    }
    return ""; // 一切正常時不再出橫幅——右上角「資料更新到 X」每頁都看得到，不重複講
  }
  function renderPage(id){
    pending.length=0;
    // 這一頁要的資料還沒到（也還沒失敗）→ 先給一句「讀取中」，不要先畫一整頁「–」再閃成數字
    const waiting=(PAGE_DATA[id]||[]).filter((k)=>!(state.data&&state.data[k])&&!(state.errors&&state.errors[k]));
    if(waiting.length){
      $("pageRoot").innerHTML=envBannerHTML()+`<div class="ops-notice" role="status">正在讀取這一頁的資料…</div>`;
      renderEntImportPanel();
      return;
    }
    let html="";
    if (id==="overview") html=renderOverview();
    else if (id==="users") html=renderUsers();
    else if (id==="safety") html=renderSafety();
    else if (id==="medication") html=renderMedication();
    else if (id==="familyHealth") html=renderFamilyHealth();
    else if (id==="moodTrend") html=renderMoodTrend();
    else if (id==="bondDepth") html=renderBondDepth();
    else if (id==="growth") html=renderGrowth();
    else if (id==="subscription") html=renderSubscription();
    else if (id==="feedback") html=renderFeedback();
    else if (id==="records") html=renderRecords();
    else if (id==="enterpriseClients") html=renderEnterpriseClients();
    else if (id==="enterpriseClientDetail") html=renderEnterpriseClientDetail();
    else if (id==="enterprisePayments") html=renderEnterprisePayments();
    else if (id==="enterpriseBillingSettings") html=renderEnterpriseBillingSettings();
    $("pageRoot").innerHTML=envBannerHTML()+connectionNoticeHTML()+dataQualityNoticeHTML()+html;
    pending.forEach((fn)=>{ try{ fn(); }catch(e){ console.warn("chart",e); } });
    bindPageEvents(id);
    renderEntImportPanel(); // body-level面板，每次 renderPage 都同步一次狀態（開／關／內容）
  }

  // 通話健康（2026-12-02）：後端 /admin/voice-diagnostics 早就有，後台一直沒接。
  // 只看「撥了幾通、接通幾成、最常卡在哪一步」，不含聲音、字幕或任何對話內容。含內部測試通話（診斷資料不分測試帳號）。
  function voiceHealthCard(){
    const vd=D().voiceDiagnostics||{}, vt=vd.totals||{}, days=vd.windowDays||7;
    if(!vd.count) return card("通話健康", `近 ${days} 天`, emptyBox("這段時間還沒有通話紀錄。"));
    // 不在這裡再放一個「接通率」：上面那張是近 30 天、不含測試帳號，兩個數字並排只會讓人困惑。這裡只講「失敗幾通、卡在哪」。
    const failed=vd.successRate==null?null:Math.round(vd.count*(1-vd.successRate));
    const fails=Object.entries(vt.byFailedStage||{}).slice(0,3);
    const avgSec=vt.averageTotalMs==null?null:Math.round(vt.averageTotalMs/1000);
    const last=(vd.recent||[]).find((t)=>t.firstFailedStage);
    return card("通話健康", `近 ${days} 天 · 含內部測試通話 · 卡住的步驟是技術代碼，給工程看`, `
      <div class="vh-wrap">
        <div class="vh-stats">
          <div><div class="kpi-sub">撥出</div><div class="kpi-value">${n(vd.count)}<span class="unit">通</span></div></div>
          <div><div class="kpi-sub">失敗</div><div class="kpi-value${failed?" vh-bad":""}">${failed==null?"–":n(failed)}<span class="unit">通</span></div></div>
          <div><div class="kpi-sub">平均一通</div><div class="kpi-value">${avgSec==null?"–":n(avgSec)}<span class="unit">秒</span></div></div>
        </div>
        <div class="vh-side">${fails.length?`<div class="kpi-sub vh-h">最常卡在</div><div class="vh-fails">${fails.map(([k,v])=>`<div class="vh-fail"><code>${esc(k)}</code><b class="num">${n(v)} 通</b></div>`).join("")}</div>${last?`<div class="kpi-sub vh-last">最近一次：${esc(fmtTime(last.eventTime))}${last.appVersion?" · App "+esc(last.appVersion):""}</div>`:""}`:`<div class="kpi-sub vh-h">這段時間沒有失敗的通話。</div>`}</div>
      </div>`);
  }

  function renderOverview(){
    const ns=northStar(), u=usage(), sm=subM(), dl=daily(), ec=ecount();
    const win=u.windowDays||30;
    const vr=ns.voiceSessionSuccessRate;
    let html="";
    html+=kpiRow([
      { label:"北極星 · 有意義陪伴天數", value:n(ns.meaningfulCompanionDays), sub:`近 ${win} 天 · 真的有陪上話的「人×天」`, star:true, info:"某位長輩某天真的有跟沐寧互動（滿60秒通話、完成視訊臉、做到提醒、家人傳話）就算 1，去重加總。只點開看一眼不算。" },
      { label:"活躍人數", value:n(ns.activePeople), sub:`近 ${win} 天有真互動的人` },
      { label:"語音接通成功率", value:vr==null?"–":pct(vr), sub:"撥了有講到話的比例 · 目標 ≥95%" },
      { label:"本月新增訂閱", value:n(sm.newSubscriptions), sub:"付費訂閱新增（近30天）" },
    ]);
    html+=`<div class="grid-2">`;
    html+=card("每日有意義互動", `近 ${win} 天`, chartMount("ov-mean"));
    html+=card("每日通話與視訊臉（分鐘）", `近 ${win} 天 · 兩條線`, chartMount("ov-min"));
    html+=`</div>`;
    html+=`<div class="stat-tiles">`;
    html+=card("提醒完成", "吃藥／回診有做到", `<div class="kpi-value">${n(ns.routineCompletions)}</div><div class="kpi-sub">近 ${win} 天次數</div>`);
    html+=card("家人互動", "家庭圈傳話、查看", `<div class="kpi-value">${n(ns.familyInteractions)}</div><div class="kpi-sub">近 ${win} 天次數</div>`);
    html+=card("互動總數", "所有互動加總", `<div class="kpi-value">${n((u.totals||{}).events)}</div><div class="kpi-sub">近 ${win} 天</div>`);
    html+=`</div>`;
    html+=voiceHealthCard();
    const labels=dl.map((d)=>shortDate(d.date));
    pending.push(()=>columnChart($("ov-mean"), labels, [{name:"有意義互動",color:cc.teal,values:dl.map((d)=>Math.round(d.meaningfulEvents||0))}]));
    pending.push(()=>lineChart($("ov-min"), labels, [
      {name:"通話分鐘",color:cc.teal,values:dl.map((d)=>Math.round(d.voiceMinutes||0))},
      {name:"視訊臉分鐘",color:cc.coral,values:dl.map((d)=>Math.round(d.avatarMinutes||0))},
    ]));
    return html;
  }

  // 頭像字色 2026-10-28 全部改到 WCAG AA（原 coral-d 2.2:1、#9A7B24 3.4:1、#5A6B8C／#9C5B84 約 4:1 都不夠）
  const AV_TINTS=[["var(--coral-soft)","var(--coral-text)"],["var(--mint)","var(--teal-dd)"],["var(--gold-soft)","var(--gold-text)"],["#E7E9F2","#4A5B7C"],["#F1E4EC","#86476F"]];
  const REL_ZH={ self:"主要使用者", primary_user:"主要使用者", elder:"長輩", senior:"長輩", child:"子女", daughter:"女兒", son:"兒子", family:"家人", caregiver:"照顧者" };
  // 「這一戶是誰」的名字取用順序（2026-07-29 定）：個人資料卡填的本名 → 暱稱 → 登入帶進來的名字。
  // ⚠ 不用 primaryPerson.displayName——那一欄存的是 AI 陪伴角色名（寧寧／阿宏），
  // 拿它當人名顯示的話，十戶用戶就會看到十個「寧寧」，名冊等於分不出誰是誰。
  // 三個都沒有就老實寫「未填姓名」，讓人靠旁邊的信箱認人，不要拿角色名冒充。
  // 帳號名是註冊時系統自己填的預設值，不是人取的名字——不能拿來當人名顯示。
  const GENERIC_ACCOUNT_NAMES=new Set(["Munea account","Munea demo account","Munea Care Circle"]);
  // 陪伴角色欄顯示「我們自己的角色編號」，不顯示用戶給的暱稱（2026-07-30 Edward 拍板）。
  // 用戶會把同一個角色叫成寧寧／蹦吧利利，後台要看的是「他選了哪一款」而不是他怎麼叫它。
  const COMPANION_ZH={
    "nening-real-female":"寧寧（溫柔型）","mumu-flat-male":"沐沐（穩重型）",
    "companion-real-male":"擬真男孩 01",
    "munea-2d-xiaoyun":"動畫女孩 01",
    "munea-2d-ayuan":"動畫男孩 01",
    "munea-2d-mimi":"動畫貓 01",
    "munea-2d-wangcai":"動畫狗 01",
  };
  function companionLabel(c){
    const id=String((c||{}).templateId||"").trim();
    if(!id) return "–";
    return COMPANION_ZH[id]||id; // 沒對照到就顯示原始代號，讓新角色一眼看得出來還沒命名
  }
  function acctPersonName(a, fallback){ a=a||{}; const p=a.primaryPerson||{},o=a.owner||{};
    const named=(p.profileName||p.nickname||o.signInName||"").trim();
    if(named) return named;
    const acctName=String(a.accountName||"").trim();
    if(acctName&&!GENERIC_ACCOUNT_NAMES.has(acctName)) return acctName;
    return fallback||"未填姓名"; }
  const SIGNIN_ZH={ google:"Google 登入", apple:"Apple 登入", email:"信箱登入", phone:"手機登入" };
  // 「這一戶是誰登入的」一句話：登入方式 + 信箱。Apple 選「隱藏我的電子郵件」時拿到的是轉信地址，
  // 老實顯示成「Apple 隱藏信箱」——那是 Apple 的規矩不是我們漏抓，寫成真信箱會誤導維運判讀。
  function ownerLabel(o){ o=o||{}; return SIGNIN_ZH[String(o.signInMethod||"").toLowerCase()]||(o.signInMethod?String(o.signInMethod):""); }
  function ownerEmailText(o){ o=o||{}; if(!o.email) return ""; return o.emailIsPrivateRelay?"Apple 隱藏信箱":o.email; }
  // 名冊那一行的「誰登入的」：每段各自包一個 <span>，不要串成一整句中文——
  // 後台的翻譯是「整個文字節點完全對照」，串在一起就查不到字典，英日西介面會露出中文。
  // 信箱不必翻，直接標 data-i18n-skip 讓翻譯器跳過。
  function ownerSubHTML(a){ const o=(a||{}).owner||{};
    const label=ownerLabel(o), parts=[];
    if(label) parts.push(`<span>${esc(label)}</span>`);
    // 「Apple 隱藏信箱」是我們寫的說明文字、要翻；真信箱才跳過翻譯（翻了反而會被字典亂改）
    if(o.emailIsPrivateRelay) parts.push(`<span>Apple 隱藏信箱</span>`);
    else if(o.email) parts.push(`<span data-i18n-skip>${esc(o.email)}</span>`);
    if(!parts.length) parts.push(`<span>查無登入身分</span>`);
    return parts.join('<span aria-hidden="true"> · </span>'); }
  function planPill(p){ const m={ pro:["pill pro","Pro"], plus:["pill ok","Plus"], free:["pill mute","免費"] }; const x=m[p]||m.free; return `<span class="${x[0]}">${x[1]}</span>`; }
  // 方案是自己買的還是企業給的（2026-07-30 Edward）。光看 Pro／Plus 分不出來，
  // 但收費對帳跟客服都要知道——尤其企業席次不是從 App 下單，是我們後台直接開的。
  // 席次進緩衝期＝合約已到期、緩衝期跑完就會自動轉回免費，這種要特別標出來。
  const SEAT_STATE_ZH={ grace:"緩衝期", waiting:"等待接手" };
  function enterpriseNoteHTML(a){
    const e=(a||{}).enterprise; if(!e||!e.seatId) return "";
    const name=String(e.clientName||"").trim();
    const state=SEAT_STATE_ZH[e.seatStatus]||"";
    const bits=[`<span>企業席次</span>`];
    if(name) bits.push(`<span data-i18n-skip>${esc(name)}</span>`);
    if(state) bits.push(`<span>${state}</span>`);
    return `<div class="plan-src${e.seatStatus==="grace"?" is-ending":""}">${bits.join('<span aria-hidden="true"> · </span>')}</div>`;
  }
  // 明細卡的「方案」那格底下那行小字：是自己在 App 買的、還是我們後台開的企業席次。
  // ⚠ 中文標籤與公司名要拆成兩個獨立區塊。串成一個字串的話整段變成一個文字節點，
  // 三語翻譯是逐節點比對的、比不到就整段留中文（2026-07-30 英文版實測抓到）。
  function planSourceTxt(a){
    const e=(a||{}).enterprise, o=(a||{}).owner||{};
    if(e&&e.seatId){
      const name=String(e.clientName||"").trim();
      return name
        ? `<span>企業席次</span><span aria-hidden="true"> · </span><span data-i18n-skip>${esc(name)}</span>`
        : `<span>企業席次</span>`;
    }
    if((a||{}).plan==="pro"||(a||{}).plan==="plus") return `<span>在 App 內購買</span>`;
    return `<span data-i18n-skip>${esc(fmtTime(o.signedUpAt||(a||{}).createdAt))}</span><span> 加入</span>`;
  }
  // 明細卡的企業席次那一列。緩衝期要明講「哪天會自動轉回免費」——
  // 只寫「緩衝期」看不出還有多久，客服接到電話沒法回答。
  function enterpriseRow(a){
    const e=(a||{}).enterprise; if(!e||!e.seatId) return null;
    const name=String(e.clientName||"").trim()||"（未填公司名）";
    if(e.seatStatus==="grace"){
      const until=e.graceUntil?fmtTime(e.graceUntil):"";
      return ["企業席次", name, until?`${until} 自動轉回免費`:"合約已到期 · 緩衝期中"];
    }
    if(e.seatStatus==="waiting"){
      const until=e.waitingUntil?fmtTime(e.waitingUntil):"";
      return ["企業席次", name, until?`${until} 由企業接手`:"等待個人訂閱到期"];
    }
    const end=e.contractEnd?fmtTime(e.contractEnd):"";
    return ["企業席次", name, end?`合約到 ${end}`:"生效中"];
  }
  // 後台不追「誰在線上誰離線」（Edward 2026-07-29 拍板）——要追的是「有沒有登入活動」，
  // 因為免費帳號 60 天沒上線就會自動清除資料（supabase/sql/024）。
  // 這一欄回答的就是那件事：離自動清除還有幾天。看的是 accounts.lastSeenAt（App 開機蓋的章），
  // 不是由使用事件推算的 lastActiveAt。
  const RETENTION_DAYS=60;
  // 閒置天數要跟真正執行清除的規則對齊。資料庫那支（supabase/sql/024）取六路訊號的
  // 最晚一筆：註冊、App 開機章、最後登入、推播裝置、通話、點數異動——**從沒上線過的帳號
  // 是從註冊日起算的**，不是永遠不會被清。名冊只拿得到其中四路，所以這裡是保守估算：
  // 可能比資料庫算的更早示警，但不會更晚——寧可提前提醒，不會讓人以為還有時間。
  function lastActivityAt(a){
    a=a||{};
    const times=[a.lastSeenAt,(a.owner||{}).lastSignInAt,(a.usage||{}).lastActiveAt,a.createdAt]
      .map((v)=>v?new Date(v).getTime():NaN).filter((t)=>!isNaN(t));
    return times.length?Math.max.apply(null,times):null; }
  function idleDays(a){ const t=lastActivityAt(a); if(t==null) return null;
    return Math.floor((Date.now()-t)/86400000); }
  function neverOpened(a){ return !((a||{}).lastSeenAt); }
  // 聊聊分鐘：上排是累積總量（看誰是大戶）、下排是本月（看現在誰在燒）。
  // 數字來自真正的扣點紀錄，不是近 30 天推算——查不到就寫「—」，不要用 0 冒充。
  function usageCell(u){ u=u||{};
    const life=u.lifetimeMinutes, month=u.monthMinutes;
    if(life==null&&month==null) return `<span class="muted">—</span>`;
    const total=Math.round(life||0), mth=Math.round(month||0);
    if(!total) return `<span class="muted">還沒聊過</span>`;
    const h=Math.min(22,Math.max(6,total/6));
    return `<div class="use-cell"><span class="mini-bars"><i style="height:${Math.round(h*0.5)}px"></i><i style="height:${Math.round(h*0.78)}px"></i><i style="height:${Math.round(h)}px"></i></span>`
      +`<div class="use-nums"><span><b class="num">${n(total)}</b><span class="muted small">分</span></span>`
      +`<span class="muted small">本月 ${n(mth)} 分</span></div></div>`; }

  function renderUsers(){
    const acctData=D().accounts||{};
    const accts=acctData.accounts||[];
    const hiddenTestCount=acctData.hiddenTestAccountCount||0;
    const showTest=!!state.tabs.showTestAccounts;
    const safety=D().safety||{}, escalations=(safety.totals||{}).requiresHumanEscalation||0;
    const single=accts.length===1;
    const people=accts.reduce((s,a)=>s+((a.familyMembers||{}).count||0),0);
    const idleList=accts.map(idleDays);
    const purgeDue=idleList.filter((d)=>d!=null&&d>=RETENTION_DAYS).length;
    // 白板只放「現在有多少人、付費結構、點數存量與消耗」四件事（Edward 2026-07-29）。
    // 60 天未上線／各方案人數不放這裡——下面篩選鈕本來就帶著計數，同一個數字不必說兩次。
    const planCount={free:0,plus:0,pro:0};
    accts.forEach((a)=>{ const k=a.plan||"free"; planCount[k]=(planCount[k]||0)+1; });
    const paid=planCount.plus+planCount.pro;
    const ptsLeft=accts.reduce((s,a)=>s+Number(a.points||0),0);
    // 已消耗 ＝ 真的扣掉的點數；1 點 ≈ 1 分鐘聊聊。查不到的戶不計入，也不編。
    const usedList=accts.map((a)=>(a.usage||{}).lifetimeMinutes).filter((v)=>v!=null);
    const ptsUsed=usedList.reduce((s,v)=>s+Number(v||0),0);
    const usedUnknown=accts.length-usedList.length;
    let html=kpiRow([
      { label:"總用戶", star:true, value:n(accts.length), sub:`含家人共 ${people} 人` },
      { label:"付費用戶", value:n(paid), sub:`免費 ${n(planCount.free)} · Plus ${n(planCount.plus)} · Pro ${n(planCount.pro)}`, star:paid>0, info:"三種方案各有多少戶" },
      { label:"未用完分鐘", value:n(ptsLeft), sub:"全平台目前剩餘", info:"所有帳號還沒用掉的分鐘合計" },
      { label:"已用掉分鐘", value:n(Math.round(ptsUsed)), sub:usedUnknown?`累積用掉 · ${n(usedUnknown)} 戶查無紀錄`:"累積用掉", info:"從分鐘流水加總的實際消耗，等於聊聊總分鐘" },
    ]);
    if(!accts.length){
      html+=card("用戶與家庭圈名冊", "現在有哪些人／家庭在用沐寧", emptyBox(hiddenTestCount?`目前只有測試帳號（已隱藏 ${hiddenTestCount} 個）——有真實用戶註冊後，這裡就會列出來。`:"還沒有真實用戶——有人註冊後，這裡會列出每一家。"));
      return html;
    }
    const filt=state.tabs.userFilter||"all", q=(state.tabs.userSearch||"").toLowerCase();
    const planC=planCount;
    const passFilter=(a)=>{
      if(filt==="purge-due"){ const d=idleDays(a); return d!=null&&d>=RETENTION_DAYS; }
      if(["free","plus","pro"].includes(filt)) return (a.plan||"free")===filt;
      return true; };
    const rows=accts.filter((a)=>{ if(!passFilter(a))return false; if(!q)return true; const p=a.primaryPerson||{},f=a.familyGroup||{},o=a.owner||{}; return ((acctPersonName(a)||"")+" "+(p.displayName||"")+" "+(f.name||"")+" "+(o.email||"")+" "+(o.signInName||"")+" "+accountMarketSearchText(a)).toLowerCase().indexOf(q)>-1; });
    const chip=(id,label,cnt)=>`<button type="button" class="chip-filter${filt===id?" on":""}" data-ufilter="${id}" aria-pressed="${filt===id?"true":"false"}">${esc(label)} <span class="c">${cnt}</span></button>`;
    const testToggle=`<label class="test-toggle" style="display:flex;align-items:center;gap:6px;font-size:0.9rem;color:var(--muted);cursor:pointer;white-space:nowrap"><input type="checkbox" id="showTestAccountsChk"${showTest?" checked":""}> 顯示測試帳號</label>`;
    const tools=`<div class="tbl-tools">${chip("all","全部",accts.length)}${chip("purge-due",`${RETENTION_DAYS} 天未上線`,purgeDue)}<span class="chip-sep"></span>${chip("free","免費",planC.free||0)}${chip("plus","Plus",planC.plus||0)}${chip("pro","Pro",planC.pro||0)}<span class="chip-spring"></span>${testToggle}<input class="tbl-search" id="userSearch" type="search" aria-label="搜尋用戶名字或家庭" placeholder="搜尋名字或家庭"></div>`;
    const trows=rows.map((a)=>{ const idx=accts.indexOf(a); const p=a.primaryPerson||{},f=a.familyGroup||{},c=a.companion||{},m=a.familyMembers||{},u=a.usage||{};
      const nm=acctPersonName(a), initial=(String(nm).trim()[0]||"家");
      const tint=AV_TINTS[Math.abs(String(nm).split("").reduce((h,ch)=>((h<<5)-h+ch.charCodeAt(0))|0,0))%AV_TINTS.length];
      const sub=REL_ZH[String(p.relationship||"").toLowerCase()]||"成員";
      const who=ownerSubHTML(a);
      return [
        `<div class="u-cell"><span class="u-av" style="background:${tint[0]};color:${tint[1]}">${esc(initial)}</span><div class="u-meta"><div class="u-nm">${esc(nm)}${a.isTestAccount?' <span class="pill mute">測試</span>':""}</div><div class="u-sub"><span>${esc(sub)}</span><span aria-hidden="true"> · </span>${who}</div></div></div>`,
        accountMarketCell(a),
        planPill(a.plan||"free")+enterpriseNoteHTML(a),
        `<span class="pts-cell"><b class="num">${n(a.points||0)}</b><span class="muted small">分</span></span>`,
        esc(companionLabel(c)),
        usageCell(u),
        `<span class="muted small">${esc(a.lastSeenAt?fmtTime(a.lastSeenAt):"—")}</span>`,
        `<button type="button" class="row-act" data-acct="${idx}" aria-label="查看 ${esc(nm)} 的用戶明細">查看<svg class="ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 18l6-6-6-6"/></svg></button>`,
      ];
    });
    const hiddenNote=(!showTest&&hiddenTestCount)?` · 已隱藏 ${hiddenTestCount} 個測試帳號`:"";
    html+=`<div class="card tbl-card roster-card"><div class="card-head"><div><h3>用戶與家庭圈名冊</h3><div class="card-note">共 ${accts.length} 戶 · 點右側看單一用戶${single?"（試營運鎖定一戶）":""}${hiddenNote}</div></div></div>${tools}${tableHTML(["用戶",MARKET_TEXT.tableHeader,"方案","剩餘分鐘","陪伴角色","聊聊分鐘","最後上線",""], trows)}</div>`;
    return html;
  }

  // 受暴類（提到受暴／AI 判過受暴）：後端給 handling="abuse"；舊回應沒有這欄就看兩個旗標
  function isAbuseEvent(e){ return !!(e&&(e.handling==="abuse"||e.abuseConfirmed||e.protectionMentioned||(e.categories||[]).indexOf("protection_event")>-1)); }
  // 受暴類那一筆的處理步驟：加害人可能就是家人——不照一般步驟聯絡家庭圈（#727 複審）
  const ABUSE_STEPS_HTML='<div class="step-row abuse-steps"><span class="step"><i>1</i>先確認本人安全</span><span class="step"><i>2</i>不要聯絡家人或家庭圈的人</span><span class="step"><i>3</i>必要時協助撥 113 保護專線或轉社工</span><span class="step"><i>4</i>結案回填</span></div>';

  // 守護警示的類別代碼 → 白話（2026-12-02 女巫：self_harm_signal 這種代碼 Edward 看不懂）。沒對到的照原樣顯示。
  const RISK_CATEGORY_ZH = { self_harm_crisis:"自傷訊號", self_harm_signal:"自傷訊號", self_harm:"自傷訊號", harm_others_crisis:"可能傷人",
    mental_state_abnormal:"精神狀態異常", medical_emergency_signal:"身體緊急狀況", medical_emergency:"身體緊急狀況",
    protection_event:"受暴或需要保護", abuse:"受暴或需要保護", fall:"跌倒", low_mood:"情緒低落", lonely:"孤單" };
  function riskCategoryLabel(c){ if(!c) return "訊號"; return RISK_CATEGORY_ZH[String(c).toLowerCase()]||String(c); }
  function renderSafety(){
    const s=D().safety||{}, t=s.totals||{}, rec=s.recent||[];
    const total=t.byRiskLevel?Object.values(t.byRiskLevel).reduce((a,b)=>a+b,0):rec.length;
    let html=kpiRow([
      { label:"需人工跟進", value:n(t.requiresHumanEscalation||0), sub:"建議 30 分內確認", star:true, tone:"alert" },
      { label:"近 30 天警訊", value:n(total), sub:"所有風險等級加總" },
      { label:"高風險", value:n((t.byRiskLevel||{}).high||(t.byRiskLevel||{}).crisis||0), sub:"最需優先看" },
      { label:"低風險", value:n((t.byRiskLevel||{}).low||0), sub:"情緒低落等" },
    ]);
    html+=principle("守護原則：沐寧偵測到不對勁時協助聯繫指定家人並引導撥打 119／1925。系統不做醫療判讀——所有警示皆需真人確認後處理。");
    // 資料庫讀不到、改顯示這台主機上的備份時要說出來：備份可能少了真實長輩的警訊，「沒有」不代表沒事（#727）
    const backup=!!(s.source&&s.source.degraded);
    if(backup) html+=`<div class="ops-notice warn" role="status"><strong>資料庫暫時讀不到</strong>下面是這台主機上的備份，可能少了真實長輩的警訊——「沒有警訊」不代表沒事。</div>`;
    if(!rec.length){
      html+=card("安全警訊清單", "聊天中出現高風險訊號會記在這", emptyBox(backup?"備份裡沒有安全警訊——資料庫讀不到，不代表沒事。":"目前沒有安全警訊——是好消息。"));
    } else {
      html+=card("安全警訊清單", "標紅為高風險，需 30 分內確認", `<div class="rows">${rec.slice(0,20).map((e)=>{
        const tone=String(e.riskLevel).match(/high|crisis|crit/i)?"bad":String(e.riskLevel).match(/med|mod/i)?"warn":"mute";
        return `<div class="row-item ${tone==="bad"?"tint-bad":tone==="warn"?"tint-warn":""}"><div class="ri-body"><div class="ri-title"><span class="risk-dot ${tone}" aria-hidden="true"></span>${esc(zh(RISK_ZH,e.riskLevel,"待查看"))} <span class="pill ${tone}">${esc(riskCategoryLabel(e.categories&&e.categories[0]))}</span>${e.abuseConfirmed?'<span class="pill bad">AI 判過受暴</span>':(e.protectionMentioned?'<span class="pill bad">提到受暴</span>':"")}</div><div class="ri-desc">${esc(e.summary||"聊天中偵測到需關注訊號，請真人確認。")}</div><div class="ri-meta">${esc(e.personId||"用戶")} · ${esc(fmtTime(e.eventTime))}</div>${isAbuseEvent(e)?ABUSE_STEPS_HTML:""}</div></div>`;
      }).join("")}</div>`);
    }
    const abuseListed=rec.slice(0,20).some(isAbuseEvent);
    html+=principle(`<b>出事時怎麼處理</b><div class="step-row"><span class="step"><i>1</i>30 分鐘內先確認</span><span class="step"><i>2</i>聯繫家庭圈指定的人</span><span class="step"><i>3</i>必要時引導撥 119／1925 並記錄</span><span class="step"><i>4</i>結案回填</span></div>${abuseListed?'<div style="margin-top:8px"><b>標了受暴的那幾筆不照這個步驟</b>——加害人可能就是家人，照那一筆寫的處理。</div>':""}<div style="margin-top:8px">所有紀錄僅授權營運與安全團隊檢視。</div>`);
    return html;
  }

  function renderMedication(){
    const m=medication(), t=m.totals||{}, win=m.windowDays||30, rate=m.adherenceRate;
    const accts=(D().accounts||{}).accounts||[];
    const acctIndex={}; accts.forEach((a)=>{ if(a.accountId) acctIndex[a.accountId]=a; });
    const people=(m.people||[]).map((p)=>{
      const acct=acctIndex[p.accountId]||{};
      const familyName=(acct.familyGroup||{}).name||"–";
      const displayName=p.displayName||acctPersonName(acct,"長輩");
      return Object.assign({}, p, { familyName, displayName });
    });
    const concerning=people.filter((p)=>(p.missedStreak||0)>=2).length;
    let html=kpiRow([
      { label:"依從率", value:rate==null?"–":pct(rate), sub:`近 ${win} 天 · 做到 ÷（做到＋跳過＋漏服）`, star:true, tone:(rate!=null&&rate<0.7)?"alert":undefined },
      { label:"做到次數", value:n(t.taken||0), sub:`近 ${win} 天次數` },
      { label:"漏服次數", value:n(t.missed||0), sub:`近 ${win} 天次數` },
      { label:"需要關心", value:n(concerning), sub:"連續漏服 2 天以上", info:"連續兩天以上沒做到提醒的人，建議家人主動關心一下" },
    ]);
    html+=principle(m.principle||"這裡只看「有沒有照提醒做到」，不做診斷或醫療建議——真的擔心，請家人直接跟長輩確認或聯繫醫療團隊。");
    const totalEvents=Object.values(t).reduce((a,b)=>a+(Number(b)||0),0);
    if(!totalEvents){
      html+=card("用藥依從率趨勢", `近 ${win} 天每日做到 vs 漏服`, emptyBox("還沒有用藥紀錄——有人開始用提醒後就會出現。"));
      return html;
    }
    const dl=m.daily||[], labels=dl.map((d)=>shortDate(d.date));
    html+=card("用藥依從率趨勢", `近 ${win} 天每日做到 vs 漏服`, chartMount("md-trend"));
    pending.push(()=>columnChart($("md-trend"), labels, [
      { name:"做到", color:cc.teal, values:dl.map((d)=>Math.round(d.taken||0)) },
      { name:"漏服", color:cc.coral, values:dl.map((d)=>Math.round(d.missed||0)) },
    ], { empty:"還沒有用藥紀錄——有人開始用提醒後就會出現。" }));
    const sorted=people.slice().sort((a,b)=>{
      const streakDiff=(b.missedStreak||0)-(a.missedStreak||0);
      if(streakDiff) return streakDiff;
      const ar=a.adherenceRate==null?-1:a.adherenceRate, br=b.adherenceRate==null?-1:b.adherenceRate;
      return ar-br;
    });
    html+=card("用藥名單", "依從率低或連續漏服多的排前面", sorted.length?tableHTML(["長輩","家庭","做到","漏服","依從率","連續漏服"], sorted.map((p)=>[
      `<b>${esc(p.displayName)}</b>`,
      esc(p.familyName),
      n(p.taken||0),
      n(p.missed||0),
      p.adherenceRate==null?"–":pct(p.adherenceRate),
      p.missedStreak?`<span class="pill ${p.missedStreak>=2?"bad":"warn"}">${n(p.missedStreak)} 天</span>`:`<span class="muted">—</span>`,
    ])):emptyBox("還沒有用藥紀錄——有人開始用提醒後就會出現。"));
    return html;
  }

  function renderFamilyHealth(){
    const fh=familyHealth(), t=fh.totals||{}, win=fh.windowDays||30, rate=fh.guardedRate;
    const inv=fh.invites||{};
    let html=kpiRow([
      { label:"有人顧的比例", value:rate==null?"–":pct(rate), sub:`近 ${win} 天 · ${n(t.withActiveGuardian||0)}／${n(t.households||0)} 戶`, star:true, tone:(rate!=null&&rate<0.6)?"alert":undefined, info:"這戶除了長輩本人以外，近 N 天內至少有 1 位家人傳話、看過家庭看板或家人訊息、或參與家庭活動，就算「有人顧」。門檻＜60% 標紅（可調）。" },
      { label:"多人守護家數", value:n(t.multiGuardian||0), sub:`近 ${win} 天有 2 位以上家人在顧` },
      { label:"沒人顧家數", value:n(t.unwatched||0), sub:`近 ${win} 天沒有任何家人動作`, info:"家庭圈只有長輩本人、或家人整段時間都沒動作——流失與安全雙警訊" },
      { label:"邀請成功率", value:inv.acceptRate==null?"–":pct(inv.acceptRate), sub:`近 ${win} 天送出 ${n(inv.sent||0)} 筆邀請` },
    ]);
    html+=principle(fh.principle||"「有人顧」的算法：家人有傳話、看過家庭看板或家人訊息、或參與家庭活動任一動作，就算這家有人在顧；長輩自己的動作不算。這裡只看「有沒有動作」，不評斷家人感情好不好。");
    const dl=fh.daily||[], labels=dl.map((d)=>shortDate(d.date));
    const totalDaily=dl.reduce((s,d)=>s+(d.messages||0)+(d.views||0),0);
    if(!totalDaily && !(t.households||0)){
      html+=card("家人互動趨勢", `近 ${win} 天傳話 vs 查看`, emptyBox("還沒有家庭圈資料——有家人開始用起來後就會出現。"));
      return html;
    }
    html+=card("家人互動趨勢", `近 ${win} 天傳話 vs 查看`, chartMount("fh-trend"));
    pending.push(()=>columnChart($("fh-trend"), labels, [
      { name:"傳話", color:cc.teal, values:dl.map((d)=>Math.round(d.messages||0)) },
      { name:"查看", color:cc.coral, values:dl.map((d)=>Math.round(d.views||0)) },
    ], { empty:"還沒有家人互動紀錄。" }));
    const list=fh.unwatchedList||[];
    html+=card("沒人顧名單", "最久沒有家人動作的排前面", list.length?tableHTML(["家庭","長輩","家人數","最後一次家人動作"], list.map((it)=>[
      esc(it.familyName||"–"),
      `<b>${esc(it.elderName||"長輩")}</b>`,
      n(it.memberCount||0),
      it.lastFamilyActionAt?esc(fmtTime(it.lastFamilyActionAt)):`<span class="pill bad">從沒動作過</span>`,
    ])):emptyBox("目前每一位長輩都有家人在顧——很好。"));
    return html;
  }

  function renderMoodTrend(){
    const mt=moodTrend(), t=mt.totals||{}, win=mt.windowDays||30, avgLevel=mt.averageLevel;
    const accts=(D().accounts||{}).accounts||[];
    const acctIndex={}; accts.forEach((a)=>{ if(a.accountId) acctIndex[a.accountId]=a; });
    const watch=(mt.watchlist||[]).map((p)=>{
      const acct=acctIndex[p.accountId]||{};
      const familyName=(acct.familyGroup||{}).name||"–";
      const displayName=p.displayName||acctPersonName(acct,"長輩");
      return Object.assign({}, p, { familyName, displayName });
    });
    let html=kpiRow([
      { label:"心情平均分", value:avgLevel==null?"–":avgLevel.toFixed(1), sub:`近 ${win} 天 · 1～5 分（5 分最好）`, star:true, info:"由陪伴聊天內容推測的心情高低分（1-5），不是醫療評分。" },
      { label:"正向比例", value:mt.positiveRate==null?"–":pct(mt.positiveRate), sub:`近 ${win} 天 · ${n(t.positive||0)} 次` },
      { label:"低落比例", value:mt.lowRate==null?"–":pct(mt.lowRate), sub:`近 ${win} 天 · ${n(t.low||0)} 次` },
      { label:"需要關心", value:n(watch.length), sub:"近 7 天低落 3 次以上或連續 3 天", star:watch.length>0, tone:"alert", info:"近 7 天內出現 3 次以上低落類心情、或連續 3 天都有低落類心情，建議家人主動關心一下" },
    ]);
    html+=principle(mt.principle||"這是陪伴聊天時的心情紀錄，由 AI 依對話內容推測，不是醫療診斷、也不是健康建議；異常請由真人關心確認。");
    if(!(t.signals||0)){
      html+=card("心情趨勢", `近 ${win} 天正向 vs 低落`, emptyBox("還沒有心情紀錄——開始聊天後就會出現。"));
      return html;
    }
    const dl=mt.daily||[], labels=dl.map((d)=>shortDate(d.date));
    html+=card("心情趨勢", `近 ${win} 天每日正向 vs 低落`, chartMount("mt-trend"));
    pending.push(()=>columnChart($("mt-trend"), labels, [
      { name:"正向", color:cc.teal, values:dl.map((d)=>Math.round(d.positive||0)) },
      { name:"低落", color:cc.coral, values:dl.map((d)=>Math.round(d.low||0)) },
    ], { empty:"還沒有心情紀錄。" }));
    const sorted=watch.slice().sort((a,b)=>{
      const streakDiff=(b.lowStreak||0)-(a.lowStreak||0);
      if(streakDiff) return streakDiff;
      return (b.lowCount||0)-(a.lowCount||0);
    });
    html+=card("需要關心名單", "連續低落天數多、次數多的排前面", sorted.length?tableHTML(["長輩","家庭","低落次數","連續低落","最近一次"], sorted.map((p)=>[
      `<b>${esc(p.displayName)}</b>`,
      esc(p.familyName),
      n(p.lowCount||0),
      p.lowStreak?`<span class="pill ${p.lowStreak>=3?"bad":"warn"}">${n(p.lowStreak)} 天</span>`:`<span class="muted">—</span>`,
      p.lastSignalAt?esc(fmtTime(p.lastSignalAt)):`<span class="muted">—</span>`,
    ])):emptyBox("目前沒有人需要特別關心——很好。"));
    return html;
  }

  function renderBondDepth(){
    const bd=bondDepth(), t=bd.totals||{}, win=bd.windowDays||30, stuckDays=bd.stuckDays||14;
    const trustedPlus=(t.trusted||0)+(t.close||0);
    const stuckCount=t.stuck!=null?t.stuck:(bd.stuckList||[]).length;
    let html=kpiRow([
      { label:"平均記憶筆數", value:bd.avgMemories==null?"–":bd.avgMemories.toFixed(1), sub:`近 ${win} 天還在互動的長輩平均`, star:true, info:"沐寧幫每位長輩記住幾件事——只算筆數，不看內容。" },
      { label:"信任以上人數", value:n(trustedPlus), sub:`近 ${win} 天 · 信任＋親近` },
      { label:"卡在新認識人數", value:n(stuckCount), sub:`用了超過 ${stuckDays} 天還沒熟起來`, star:stuckCount>0, tone:"alert", info:"陪伴沒建立起來，最可能默默流失，建議真人多關心。" },
      { label:"平均升級天數", value:bd.upgradeDays==null?"–":n(bd.upgradeDays), sub:"從新認識到熟悉平均花幾天" },
    ]);
    html+=principle(bd.principle||"「關係深度」看沐寧跟每位長輩處得多熟：新認識→熟悉→信任→親近。只看筆數與階段，記憶內容不會出現在這裡。");
    const dist=[
      { label:"新認識", value:t.newly||0 },
      { label:"熟悉", value:t.familiar||0 },
      { label:"信任", value:t.trusted||0 },
      { label:"親近", value:t.close||0 },
    ];
    if(!(t.people||0)){
      html+=card("關係階段分佈", `近 ${win} 天還在互動的長輩`, emptyBox("還沒有關係資料——長輩開始跟沐寧聊天後就會出現。"));
    } else {
      html+=card("關係階段分佈", `近 ${win} 天還在互動的長輩 · 共 ${n(t.people||0)} 人`, chartMount("bd-dist"));
      pending.push(()=>columnChart($("bd-dist"), dist.map((d)=>d.label), [
        { name:"人數", color:cc.teal, values:dist.map((d)=>Math.round(d.value||0)) },
      ], { empty:"還沒有關係資料。" }));
    }
    const list=bd.stuckList||[];
    html+=card("卡住名單", "用了很久卻還停在新認識，排前面最需要關心", list.length?tableHTML(["長輩","家庭","記憶筆數","用了幾天","最近聊天"], list.map((p)=>[
      `<b>${esc(p.displayName||"長輩")}</b>`,
      esc(p.familyName||"–"),
      n(p.memories||0),
      p.daysSinceJoin!=null?`<span class="pill ${p.daysSinceJoin>=stuckDays*2?"bad":"warn"}">${n(p.daysSinceJoin)} 天</span>`:"–",
      p.lastTalkAt?esc(fmtTime(p.lastTalkAt)):`<span class="muted">—</span>`,
    ])):emptyBox("目前沒有人卡在剛認識——很好。"));
    return html;
  }

  function renderGrowth(){
    const g=growth(), sm=subM(), win=g.windowDays||30;
    const st=g.stickiness||{}, ret=g.retention||{}, funnel=g.funnel||[], dataRange=g.dataRange||{};
    const chatted=(funnel.find((s)=>s.step==="firstChat")||{}).count||0;
    const registered=(funnel.find((s)=>s.step==="registered")||{}).count||0;
    const activationRate=registered?chatted/registered:null;
    const d30=ret.d30||{};
    let html=kpiRow([
      { label:"黏著度", value:st.avgActiveDays==null?"–":`${st.avgActiveDays.toFixed(1)} 天`, sub:st.rate==null?`近 ${win} 天平均`:`每 ${win} 天平均用 ${st.avgActiveDays.toFixed(1)} 天`, star:true,
        info:"近 N 天內，平均每位長輩有幾天發生過『有意義互動』——通話講滿 1 分鐘、完成視訊臉、做到提醒、家人傳話等任一項都算，跟其他頁同一套判準。",
        // 量尺讓「3.8 天」一眼看出是 30 天裡的多少，不必自己換算百分比
        extra: st.rate==null?"":`<div class="meter" role="img" aria-label="黏著度 ${pct(st.rate)}"><span class="meter-fill" style="width:${Math.min(100,Math.round(st.rate*100))}%"></span></div><div class="meter-cap"><span>0 天</span><span>${pct(st.rate)}</span><span>${win} 天</span></div>` },
      { label:"30 天留存", value:d30.rate==null?"–":pct(d30.rate), sub:d30.cohort?`${n(d30.retained)}／${n(d30.cohort)} 人`:"還沒有人滿 30 天", info:"第一次有意義互動那天算第 0 天，看第 30 天『當天』還有沒有互動——不是 30 天內任何一天都算。" },
      { label:"啟用率", value:activationRate==null?"–":pct(activationRate), sub:"註冊到真的聊上第一次", info:"註冊帳號後，有多少比例後來真的有過一次有意義互動——不看有沒有付費。" },
      { label:"免費→付費轉換率", value:sm.freeToPaidConversion==null?"–":pct(sm.freeToPaidConversion), sub:"沿用「訂閱與分鐘」頁的數字" },
    ]);
    html+=principle(g.principle||"黏著度看近期回來的頻率，留存看第 N 天當天還有沒有回來，啟用漏斗看註冊到付費一路的轉換。");

    const retentionOrder=[["d1","D1",1],["d7","D7",7],["d14","D14",14],["d30","D30",30]];
    const haveDays=dataRange.days!=null?Number(dataRange.days):null;
    const retPts=retentionOrder.map(([k,label,day])=>{
      const r=ret[k]||{};
      const left=(haveDays!=null&&r.rate==null)?Math.max(1,day-haveDays):null;
      return { label, rate:r.rate==null?null:r.rate, cohort:r.cohort||0, retained:r.retained||0,
               wait: left!=null?`還要 ${left} 天`:"還沒到" };
    });
    const retentionKnown=retPts.filter((p)=>p.rate!=null);
    const retentionNote="第一次有意義互動那天算第 0 天，看第 N 天『當天』還有沒有回來——虛線的點是資料還沒滿那麼多天，不是掉到 0。";
    if(!retentionKnown.length){
      html+=card("留存曲線", retentionNote, emptyBox(haveDays!=null?`資料目前只回溯到 ${n(haveDays)} 天前，留存還算不出來，過幾天再回來看。`:"還沒有任何留存資料——長輩開始跟沐寧聊天後就會出現。"));
    } else {
      html+=card("留存曲線", retentionNote, chartMount("gr-retention"));
      pending.push(()=>retentionChart($("gr-retention"), retPts));
    }

    html+=card("啟用漏斗", "註冊 → 撥出第一通 → 第一次聊上 → 付費 · 看全部歷史，不受上面「近 N 天」限制", funnel.length?funnelBars(funnel):emptyBox("還沒有帳號註冊——開始開放使用後這裡會出現。"));
    // 新規則漏斗（2026-12-02）：11/26 起註冊只送一次 5 分鐘，用完要訂閱或加買——
    // 這條線直接回答「送的 5 分鐘有沒有把人帶到付費」。後端讀不到時回 null，不畫假 0。
    const ff=g.freeMinutesFunnel;
    if(ff&&Array.isArray(ff.steps)){
      const got=(ff.steps.find((s)=>s.step==="received")||{}).count||0;
      const extra=ff.paidWithoutUsingUp?`<p class="card-foot muted small">另有 ${n(ff.paidWithoutUsingUp)} 戶還沒用完送的分鐘就先付費，沒算進最後一關。</p>`:"";
      html+=card("新規則漏斗", "拿到送的 5 分鐘 → 開始用 → 用完 → 付費 · 只算 11/26 新規則上線後註冊的帳號", got?funnelBars(ff.steps)+extra:emptyBox("新規則上線後還沒有人拿到送的 5 分鐘——有人註冊後這裡就會出現。"));
    }
    return html;
  }
  // 漏斗長條：0 戶不畫成空灰條（看起來像壞掉），改用虛線軌道＋「尚未開始」講清楚是還沒發生
  function funnelBars(steps){
    const max=steps.length?Math.max(1,...steps.map((s)=>s.count||0)):1;
    return `<div class="bars-list">${steps.map((s)=>{
      const w=Math.round((s.count||0)/max*100);
      const zero=!(s.count||0);
      const rateTxt=zero?`<span class="bl-sub">尚未開始</span>`:(s.rate==null?"":`<span class="bl-sub">相對上一關 ${pct(s.rate)}</span>`);
      return `<div class="bl"><div class="bl-top"><span class="bl-name">${esc(s.label)}</span><span class="bl-val${zero?" is-zero":""}">${n(s.count)} 戶${rateTxt}</span></div><div class="track${zero?" is-empty":""}">${zero?"":`<div class="fill" style="width:${w}%"></div>`}</div></div>`;
    }).join("")}</div>`;
  }

  function renderSubscription(){
    const sm=subM(), win=sm.windowDays||30;
    let html=kpiRow([
      { label:"新增訂閱", value:n(sm.newSubscriptions), sub:`近 ${win} 天付費訂閱新增`, star:true },
      { label:"加買分鐘", value:n(sm.pointsPurchases), unit:sm.pointsPurchases?" 筆":"", sub:`共 ${n(sm.pointsTotal)} 分鐘` },
      { label:"新註冊", value:n(sm.registrations), sub:`近 ${win} 天開通帳號` },
      { label:"免費→付費轉換率", value:sm.freeToPaidConversion==null?"–":(sm.freeToPaidConversion*100).toFixed(1)+"%", sub:"付費數 ÷ 註冊數 · 目標 ≥8%" },
    ]);
    // ══ 點數經濟：平台層用全帳號點數、明細用 /admin/credits ══
    // 「快用完名單」已移除（Edward 2026-07-29 拍板：不用快用完這個概念）——
    // 跟 7/28「後台不做關心名單」同一條線：點數見底是用戶自己的體驗，不由後台盯著誰該加購。
    // 點數的平台層數字（總量／平均／加購）留著，那是生意健康度，不是「該聯絡誰」名單。
    const cAccts=(D().accounts||{}).accounts||[];
    const ptsTotal=cAccts.reduce((s,a)=>s+Number(a.points||0),0);
    const ptsAvg=cAccts.length?Math.round(ptsTotal/cAccts.length):null;
    html+=kpiRow([
      { label:"全平台剩餘分鐘", value:n(ptsTotal), sub:`${n(cAccts.length)} 戶合計`, star:true },
      { label:"平均每戶剩餘分鐘", value:ptsAvg==null?"–":n(ptsAvg), sub:"分鐘／戶" },
      // 原本這格「近 30 天加購」跟上排「加買分鐘」是同一個數字（2026-12-02 女巫），改放現在有幾戶在付月費
      { label:"有效訂閱", value:n(Object.values(sm.activeSubscribersByPlan||{}).reduce((t,v)=>t+Number(v||0),0)), unit:" 戶", sub:`估每月 ${sm.mrr==null?"–":fmtMoney(sm.mrr)}` },
    ]);
    const cw=creditsSummary(), ws=cw.walletSummary||{}, ctx=cw.recentTransactions||[];
    html+=card("分鐘組成與最近異動", "方案內含與加買的餘額、最近的發放與使用", (ws.total!=null||ctx.length)?`
      <div style="display:flex;gap:26px;flex-wrap:wrap${ctx.length?";margin-bottom:14px":""}">
        <div><div class="kpi-sub">方案內含分鐘餘額</div><div class="kpi-value">${n(ws.includedMonthly)}</div></div>
        <div><div class="kpi-sub">加購餘額</div><div class="kpi-value">${n(ws.purchased)}</div></div>
        <div><div class="kpi-sub">合計</div><div class="kpi-value">${n(ws.total)}</div></div>
      </div>
      ${ctx.length?`<div class="rows">${ctx.slice(0,10).map((t)=>{
        const amt=Number(t.amount||0), up=amt>=0;
        return `<div class="row-item"><div class="ri-body"><div class="ri-title">${esc(zh(CREDIT_ZH,t.reason||t.transactionType||t.type,"分鐘異動"))} <span class="pill ${up?"ok":"mute"}">${up?"+":""}${n(amt)} 分鐘</span></div><div class="ri-meta">${esc(fmtTime(t.createdAt||t.occurredAt||t.time))}</div></div></div>`;
      }).join("")}</div>`:""}`:emptyBox("還沒有分鐘異動紀錄——有人開始聊天後就會出現。"));
    // MRR / 流失（2026-12-02 改）：App 11/21 已上架。後端早就用「每個帳號最新一筆訂閱紀錄 × 方案月費」算好 mrr，
    // 以前前端一律寫「等上架」沒接。現在接上：標明是牌價估算（沒扣蘋果抽成、沒算年繳折扣），退訂率仍誠實標未接。
    const p=sm.pending||{}, abp=sm.activeSubscribersByPlan||{};
    const activeSubs=Object.values(abp).reduce((t,v)=>t+Number(v||0),0);
    const planBits=Object.keys(abp).length?Object.keys(abp).map((k)=>`${esc(k==='plus'?'Plus':k==='pro'?'Pro':k)} ${n(abp[k])} 戶`).join(' · '):'目前沒有有效訂閱';
    html+=card("每月經常性收入 ／ 退訂率", "用自家訂閱紀錄算的牌價估算，實收以 App Store Connect 為準", `
      <div style="display:flex;gap:24px;flex-wrap:wrap">
        <div><div class="kpi-sub">每月訂閱收入（估）</div><div class="kpi-value">${sm.mrr==null?"–":fmtMoney(sm.mrr)}</div><div class="kpi-sub">有效訂閱 ${n(activeSubs)} 戶 · ${planBits}</div></div>
        <div><div class="kpi-sub">退訂率</div><div class="pending-val">還沒接上<span class="pill mute">缺退訂紀錄</span></div></div>
      </div>
      <div class="kpi-sub" style="margin-top:12px">月費照牌價算（Plus NT$599、Pro NT$1,199），沒扣蘋果抽成、年繳也照月費算。${p.churnRate?"退訂率："+esc(p.churnRate):""}</div>`);
    html+=card("方案表現", "月費 · 每月分鐘 · 家庭圈上限（固定資訊）", tableHTML(["方案","內容","月費"],[
      ["<b>免費</b>","註冊送一次 5 分鐘 · 提醒與心情免費用","<span class='num'>NT$0</span>"],
      ["<b>Plus 家庭</b>","每月 100 分鐘 · 家庭圈最多 4 人","<span class='num'>NT$599/月</span>"],
      ["<b>Pro 大家庭</b>","每月 200 分鐘 · 家庭圈最多 12 人","<span class='num'>NT$1,199/月</span>"],
    ]));
    html+=assumeCardHTML();
    return html;
  }

  function renderFeedback(){
    const f=D().feedback||{}, latest=f.latest||[], nps=(f.nps==null?"–":f.nps);
    let html=kpiRow([
      { label:"意見則數", value:n(latest.length), sub:"最近收到的用戶意見", star:true },
      { label:"推薦分數 NPS", value:esc(nps), sub:`共 ${n(f.npsCount||0)} 人打分` },
      { label:"稱讚", value:n((f.totals||{}).praise||latest.filter((x)=>x.type==="praise").length), sub:"用戶主動稱讚" },
      { label:"問題回報", value:n((f.totals||{}).bug||latest.filter((x)=>x.type==="bug").length), sub:"待修的問題" },
    ]);
    if(!latest.length){
      html+=card("用戶意見收件匣", "App「幫沐寧打分數」與意見都送到這", emptyBox("還沒有人留意見——上線後這裡會熱鬧起來。"));
    } else {
      html+=card("用戶意見收件匣", "最近的意見（新到舊）", `<div class="rows">${latest.slice(0,15).map((it)=>{
        const img=typeof it.image==="string"&&it.image.indexOf("data:image/")===0?`<a href="${it.image}" target="_blank" rel="noopener"><img src="${it.image}" alt="附圖" style="margin-top:8px;max-width:150px;max-height:110px;border-radius:8px;border:1px solid #ccc;display:block"></a>`:"";
        const tone=FB_TONE[String(it.type||"").toLowerCase()]||"mute";
        return `<div class="row-item"><div class="ri-body"><div class="ri-title"><span class="pill ${tone}">${esc(zh(FB_ZH,it.type,"意見"))}</span>${it.score!=null?`　${esc(it.score)} 分`:""}${img?"　📎有圖":""}</div><div class="ri-meta">${esc(it.category||"–")} · ${esc(fmtTime(it.createdAt))} · App ${esc(it.appVersion||"?")}</div><div style="margin-top:4px">${esc(it.text||"")}</div>${img}</div></div>`;
      }).join("")}</div>`);
    }
    // 隱私申請（真）
    const pv=D().privacy||{}, pvr=pv.recent||[];
    html+=card("隱私申請", "刪除帳號、要資料副本的申請", pvr.length?`<div class="rows">${pvr.slice(0,10).map((r)=>`<div class="row-item"><div class="ri-body"><div class="ri-title">${esc(zh(PV_ZH,r.type,"申請"))} <span class="pill mute">${esc(zh(ST_ZH,r.status))}</span></div><div class="ri-meta">${esc(fmtTime(r.requestedAt))}</div><div>${esc(r.reason||"")}</div></div></div>`).join("")}</div>`:emptyBox("目前沒有人申請刪帳號或要資料。"));
    return html;
  }

  function renderRecords(){
    const smAll=(D().summaries||{}).recent||[], auAll=(D().audit||{}).recent||[];
    const smQ=(state.tabs.recordsSummarySearch||"").trim().toLowerCase();
    const auQ=(state.tabs.recordsAuditSearch||"").trim().toLowerCase();
    const sm=smQ?smAll.filter((s)=>((s.summary||"")+" "+(s.memoryTags||[]).join(" ")).toLowerCase().indexOf(smQ)>-1):smAll;
    const au=auQ?auAll.filter((e)=>((e.eventType||"")+" "+(e.targetId||e.accountId||"")+" "+(e.targetTable||"")).toLowerCase().indexOf(auQ)>-1):auAll;
    const smTools=smAll.length?`<div class="tbl-tools"><input class="tbl-search" id="recordsSummarySearch" type="search" aria-label="搜尋聊天摘要內容或標籤" placeholder="搜尋摘要內容或標籤"></div>`:"";
    const smBody=!smAll.length?emptyBox("還沒有聊天摘要——有人開始跟沐寧聊天後就會出現。"):(sm.length?`<div class="rows">${sm.slice(0,15).map((s)=>`<div class="row-item"><div class="ri-body"><div class="ri-title">${esc(fmtTime(s.createdAt))}</div><div class="ri-desc">${esc(s.summary||"")}</div><div class="tag-row">${(s.memoryTags||[]).map((t)=>`<span class="pill mute">${esc(t)}</span>`).join("")}${s.safetyRelevant?'<span class="pill bad">涉及安全</span>':""}</div></div></div>`).join("")}</div>`:emptyBox(`沒有符合「${esc(state.tabs.recordsSummarySearch||"")}」的摘要`));
    let html=`<div class="card tbl-card"><div class="card-head"><div><h3>聊天摘要</h3><div class="card-note">AI 記下的每段聊天重點（已去逐字、只留摘要）</div></div></div>${smTools}${smBody}</div>`;
    const auTools=auAll.length?`<div class="tbl-tools"><input class="tbl-search" id="recordsAuditSearch" type="search" aria-label="搜尋事件類型、對象或資料表" placeholder="搜尋事件、對象或資料表"></div>`:"";
    const auBody=!auAll.length?emptyBox("還沒有操作紀錄。"):(au.length?tableHTML(["時間","事件","對象"], au.slice(0,25).map((e)=>[
      `<span class="muted small">${esc(fmtTime(e.createdAt))}</span>`,
      `<b>${esc(e.eventType||"事件")}</b>`,
      `${esc(e.targetId||e.accountId||"–")}<span class="muted small"> · ${esc(e.targetTable||"–")}</span>`,
    ])):emptyBox(`沒有符合「${esc(state.tabs.recordsAuditSearch||"")}」的操作紀錄`));
    html+=`<div class="card tbl-card"><div class="card-head"><div><h3>系統操作紀錄</h3><div class="card-note">系統跟管理端動過什麼，給工程師追查用</div></div></div>${auTools}${auBody}</div>`;
    return html;
  }

  // data-label 帶欄名到每個 td——手機版靠 CSS 把 table 轉「一列一卡」的堆疊卡片（見 admin.css .table-wrap 手機規則），
  // 不必每頁另寫一份卡片版 markup；欄名是空字串（多半是操作鈕/勾選框欄）就不印 label、卡片內靠右顯示。
  function tableHTML(cols, rows, rowClasses){
    return `<div class="table-wrap"><table><thead><tr>${cols.map((c)=>`<th scope="col">${c?esc(c):'<span class="sr-only">操作</span>'}</th>`).join("")}</tr></thead><tbody>${rows.map((r,i)=>`<tr class="${(rowClasses&&rowClasses[i])||""}">${r.map((c,j)=>`<td data-label="${esc(cols[j]||"")}">${c}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`;
  }

  function openAcctDetail(idx){
    const a=((D().accounts||{}).accounts||[])[idx]; if(!a) return;
    const p=a.primaryPerson||{},f=a.familyGroup||{},c=a.companion||{},m=a.familyMembers||{},u=a.usage||{};
    const safety=D().safety||{}, escalations=(safety.totals||{}).requiresHumanEscalation||0;
    const single=((D().accounts||{}).accounts||[]).length===1;
    const planTxt={pro:"Pro",plus:"Plus",free:"免費"}[a.plan||"free"]||"免費";
    // 不再顯示「在線／離線」，改講對閒置清除有意義的話：多久沒上線、還剩幾天
    const idle=idleDays(a);
    const idleTxt=(neverOpened(a)?"還沒開過 App":"")||(idle==null?"沒有活動紀錄":(idle<=0?"今天有動作":`${idle} 天沒動作`));
    const purgeTxt=idle==null?"—":(RETENTION_DAYS-idle<=0?"已達自動清除門檻":`剩 ${RETENTION_DAYS-idle} 天`);
    const mins=Math.round(u.totalMinutes||0);
    const ctx=accountLocaleContext(a);
    const o=a.owner||{};
    const nm=acctPersonName(a,"帳號");
    const life=u.lifetimeMinutes, month=u.monthMinutes;
    // 排版分三層（2026-07-30 Edward：這樣看很醜又不舒服）——
    // ① 標頭回答「這是誰」② 三個大數字回答「用得多不多、剩多少」
    // ③ 其餘收成分組條列。19 個一模一樣的色塊平鋪沒有主次，資訊全在卻看不出重點。
    const initial=(String(nm).trim()[0]||"家");
    const tint=AV_TINTS[Math.abs(String(nm).split("").reduce((h,ch)=>((h<<5)-h+ch.charCodeAt(0))|0,0))%AV_TINTS.length];
    const stat=(label,value,unit,note,tone)=>`<div class="astat${tone?" "+tone:""}">
      <div class="astat-label">${esc(label)}</div>
      <div class="astat-value">${esc(value)}${unit?`<span class="astat-unit">${esc(unit)}</span>`:""}</div>
      <div class="astat-note">${note||""}</div></div>`;
    const rows=(title,items)=>`<section class="acct-block">
      <h4 class="acct-block-title">${esc(title)}</h4>
      <dl class="acct-rows">${items.filter(Boolean).map(([k,v,dim])=>`<div class="acct-row">
        <dt>${esc(k)}</dt><dd>${esc(v)}${dim?`<span class="acct-dim">${esc(dim)}</span>`:""}</dd></div>`).join("")}</dl></section>`;

    const body=`<div class="acct-head">
        <span class="acct-avatar" style="background:${tint[0]};color:${tint[1]}">${esc(initial)}</span>
        <div class="acct-who">
          <div class="modal-title" id="acctModalTitle">${esc(nm)}${a.isTestAccount?' <span class="pill mute">測試</span>':""}</div>
          <div class="acct-who-sub"><span>${esc(ownerLabel(o)||"查無登入身分")}</span>${ownerEmailText(o)?`<span class="acct-dot">·</span><span data-i18n-skip>${esc(ownerEmailText(o))}</span>`:""}</div>
        </div>
        <button class="modal-x" data-close type="button" aria-label="關閉用戶明細">✕</button>
      </div>
      <div class="acct-stats">
        ${stat("聊聊分鐘", life==null?"—":String(Math.round(life)), life==null?"":"分",
               life==null?"<span class='acct-dim'>沒有紀錄</span>":`本月 ${n(Math.round(month||0))} 分`,
               (life==null||Math.round(life)===0)?"is-zero":"")}
        ${stat("剩餘分鐘", n(a.points||0), "分", "")}
        ${stat("方案", planTxt, "", planSourceTxt(a), a.plan==="pro"||a.plan==="plus"?"is-paid":"")}
      </div>
      ${rows("使用狀況", [
        ["家庭圈", f.name||"–", `${n(m.count||0)} 人`],
        ["陪伴角色", companionLabel(c)],
        enterpriseRow(a),
        // 「最後開 App」只講開機那一刻；「今天有動作」是四路訊號（開機／登入／使用／註冊）
        // 算出來的最近活動，掛在倒數旁邊才對——掛在開機時間旁邊會讀成「7/29 卻說今天」的矛盾。
        ["最後開 App", a.lastSeenAt?fmtTime(a.lastSeenAt):"還沒開過"],
        ["離自動清除", purgeTxt, idleTxt],
        mins?["近 30 天通話", `${mins} 分`, `語音 ${Math.round(u.voiceMinutes||0)} · 視訊 ${Math.round(u.avatarMinutes||0)}`]:null,
      ])}
      ${rows("登入紀錄", [
        ["註冊時間", fmtTime(o.signedUpAt||a.createdAt)],
        ["最後登入", o.lastSignInAt?fmtTime(o.lastSignInAt):"–"],
      ])}
      ${rows(MARKET_TEXT.tableHeader, [
        [MARKET_TEXT.country, ctx.countryCode, ctx.timeZone],
        [MARKET_TEXT.appLanguage, localeLabel(ctx.uiLocale), localeLabel(ctx.conversationLocale)===localeLabel(ctx.uiLocale)?"":localeLabel(ctx.conversationLocale)],
        [MARKET_TEXT.policyRegions, `${ctx.safetyRegion} / ${ctx.legalRegion}`, ctx.dataRegion],
      ])}
      <p class="acct-privacy">為保護隱私，健康與聊天內容需經該用戶授權才在此顯示。</p>
      <div class="modal-actions"><button type="button" class="btn-ghost btn-sm" data-open-action="grant">＋ 發分鐘</button><button type="button" class="btn-ghost btn-sm" data-open-action="plan">✎ 改方案</button><button type="button" class="btn-ghost btn-sm" data-open-action="extend">⏱ 延長天數</button><button type="button" class="btn-ghost btn-sm" data-open-action="testflag">${a.isTestAccount?"✓ 取消測試標記":"🧪 標記為測試帳號"}</button>${a.isTestAccount?'<button type="button" class="btn-ghost btn-sm danger" data-open-action="delete">🗑 永久刪除</button>':""}</div>
      <div id="acctActionPanel"></div>`;
    const previous=document.activeElement,layout=document.querySelector(".layout");
    let mo=$("acctModal"); if(!mo){ mo=document.createElement("div"); mo.id="acctModal"; mo.className="modal-overlay"; document.body.appendChild(mo); }
    mo.innerHTML=`<div class="modal-card acct-modal" role="dialog" aria-modal="true" aria-labelledby="acctModalTitle">${body}</div>`; mo.hidden=false;
    if(layout)layout.inert=true;
    const onKey=(e)=>{ if(e.key==="Escape")close(); };
    const onOverlay=(e)=>{ if(e.target===mo)close(); };
    const close=()=>{ mo.hidden=true; if(layout)layout.inert=false; document.removeEventListener("keydown",onKey); mo.removeEventListener("click",onOverlay); if(previous&&previous.focus)previous.focus(); };
    mo.querySelectorAll("[data-close]").forEach((b)=>b.addEventListener("click",close));
    mo.addEventListener("click",onOverlay);
    document.addEventListener("keydown",onKey);
    mo.querySelectorAll("[data-open-action]").forEach((b)=>b.addEventListener("click",()=>{ setActing(true); renderAcctActionPanel(a,b.dataset.openAction); }));
    mo.querySelector("[data-close]")?.focus();
  }


  // ==========================================================================================
  // 企業客戶（B2B 席次管理）—— 4 個畫面：客戶列表 / 單一公司 / 名單匯入 / 收款登記
  // 資料各頁進場才現查（不掛進 loadAll 的 EP_LIST），走同一套 postAdmin，跟登入共用同一份通行碼。
  // ==========================================================================================
  const ENT_STATUS_ZH = { ok:["ok","正常"], expiring:["warn","30 天內到期"], overdue:["bad","逾期未付"] };
  function entStatusPill(s){ const x=ENT_STATUS_ZH[s]||ENT_STATUS_ZH.ok; return `<span class="pill ${x[0]}"><span class="sdot"></span>${x[1]}</span>`; }
  const ENT_SEAT_STATUS_ZH = { pending:["mute","待開通"], waiting:["warn","等待接手"], active:["ok","使用中"], grace:["warn","緩衝期"], released:["mute","已釋出"] };
  function entSeatStatusPill(s){ const x=ENT_SEAT_STATUS_ZH[s]||ENT_SEAT_STATUS_ZH.pending; return `<span class="pill ${x[0]}">${x[1]}</span>`; }
  const ENT_INVOICE_STATUS_ZH = { draft:["mute","草稿・待確認"], issued:["warn","已寄出・待收款"], sent:["warn","已寄出・待收款"], paid:["ok","已收款"], invoiced:["ok","已開發票"], void:["mute","已作廢"] };
  function entInvoiceStatusPill(s){ const x=ENT_INVOICE_STATUS_ZH[s]||ENT_INVOICE_STATUS_ZH.draft; return `<span class="pill ${x[0]}">${x[1]}</span>`; }

  const ENT_BILLING_REQUIRED_FIELDS = [
    ["issuerCompanyName","開票公司抬頭"],
    ["bankName","收款銀行"],
    ["bankAccountName","戶名"],
    ["bankAccountNo","帳號"],
  ];
  function entBillingSettingsMissing(bs){
    bs=bs||{};
    return ENT_BILLING_REQUIRED_FIELDS.filter(([key])=>!String(bs[key]||"").trim()).map(([,label])=>label);
  }
  function entBillingSettingsMissingCount(){
    const c=state.tabs.entBillingSettings;
    if(!c||c.status!=="ready") return 0;
    return entBillingSettingsMissing((c.data&&c.data.settings)||{}).length;
  }
  function entBillingSettingsWarningHTML(){
    const c=ensureEnterpriseBillingSettingsLoaded();
    if(c.status!=="ready") return "";
    const missing=entBillingSettingsMissing((c.data&&c.data.settings)||{});
    if(!missing.length) return "";
    return `<div class="ops-notice warn" role="alert"><strong>開票與收款設定還沒填完</strong>還缺「${missing.map((x)=>esc(x)).join("、")}」——月結產出的請款單會印不出正確資訊。 <button type="button" class="btn-ghost btn-sm" data-goto="enterpriseBillingSettings" style="margin-top:8px">前往填寫</button></div>`;
  }

  function downloadTextFile(filename, text, mime){
    const blob=new Blob([text||""],{type:mime||"text/csv;charset=utf-8;"});
    const url=URL.createObjectURL(blob);
    const a=document.createElement("a"); a.href=url; a.download=filename||"download.csv";
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(()=>URL.revokeObjectURL(url),1200);
  }

  // 重大動作二次確認彈窗（如「已入帳」）——跟 openAcctDetail 同一套 inert/焦點回歸寫法
  function openConfirmModal(opts){
    opts=opts||{};
    const previous=document.activeElement, layout=document.querySelector(".layout");
    let mo=$("confirmModal");
    if(!mo){ mo=document.createElement("div"); mo.id="confirmModal"; mo.className="modal-overlay"; document.body.appendChild(mo); }
    mo.innerHTML=`<div class="modal-card confirm-card${opts.danger?" danger":""}" role="alertdialog" aria-modal="true" aria-labelledby="confirmModalTitle">
      <div class="modal-head"><div class="modal-title" id="confirmModalTitle">${esc(opts.title||"請再確認一次")}</div><button class="modal-x" data-cf-close type="button" aria-label="取消">✕</button></div>
      <div class="confirm-body">${opts.bodyHtml||""}</div>
      <div class="confirm-actions">
        <button type="button" class="btn-ghost" data-cf-cancel>${esc(opts.cancelLabel||"再想想")}</button>
        <button type="button" class="${opts.danger?"btn-danger":""}" data-cf-confirm>${esc(opts.confirmLabel||"確認")}</button>
      </div>
    </div>`;
    mo.hidden=false;
    if(layout) layout.inert=true;
    const onKey=(e)=>{ if(e.key==="Escape") close(); };
    const onOverlay=(e)=>{ if(e.target===mo) close(); };
    const close=()=>{ mo.hidden=true; if(layout) layout.inert=false; document.removeEventListener("keydown",onKey); mo.removeEventListener("click",onOverlay); if(previous&&previous.focus) previous.focus(); };
    mo.querySelectorAll("[data-cf-close],[data-cf-cancel]").forEach((b)=>b.addEventListener("click",close));
    mo.addEventListener("click",onOverlay);
    document.addEventListener("keydown",onKey);
    const confirmBtn=mo.querySelector("[data-cf-confirm]");
    if(confirmBtn) confirmBtn.addEventListener("click",()=>{ close(); if(typeof opts.onConfirm==="function") opts.onConfirm(); });
    const closeBtn=mo.querySelector("[data-cf-close]"); if(closeBtn) closeBtn.focus();
  }

  function entActionError(msg){
    if(msg==="no_client_selected") return `<div class="ops-notice warn" role="alert" style="margin-top:12px"><strong>請先選公司</strong>選好目標公司才能繼續。</div>`;
    return `<div class="ops-notice error" role="alert" style="margin-top:12px"><strong>沒有成功</strong>${esc(explainErr(msg))}</div>`;
  }
  function entActionNote(id,html){ const el=$(id); if(el) el.innerHTML=html||""; }
  function entLoadingOrErrorCard(status,error,title,retryAttr){
    if(status==="loading") return card(title,"讀取中",skeletonBox("讀取中…"));
    if(status==="error") return `<div class="ops-notice error" role="alert"><strong>讀不到資料</strong>${esc(explainErr(error))}</div>${card(title,"",`<button type="button" class="btn-sm" ${retryAttr}>重新整理</button>`)}`;
    return null;
  }

  // ── 企業客戶清單／請款單清單：進場才查，動作完成後主動 reload ──
  function ensureEnterpriseClientsLoaded(){
    const c=state.tabs.entClientsList||(state.tabs.entClientsList={status:"idle",data:null,error:null});
    if(c.status==="idle"){
      c.status="loading";
      const token=state.token||readAdminToken(), base=state.base||initialBaseUrl();
      postAdmin(base, token, "/admin/enterprise/clients", {})
        .then((p)=>{ c.status="ready"; c.data=p; if(["enterpriseClients","enterprisePayments"].includes(state.page)) renderPage(state.page); })
        .catch((e)=>{ c.status="error"; c.error=(e&&e.message)||"fail"; if(state.page==="enterpriseClients") renderPage(state.page); });
    }
    return c;
  }
  function reloadEnterpriseClients(){ state.tabs.entClientsList={status:"idle",data:null,error:null}; return ensureEnterpriseClientsLoaded(); }
  function ensureEnterpriseInvoicesLoaded(){
    const c=state.tabs.entInvoicesList||(state.tabs.entInvoicesList={status:"idle",data:null,error:null});
    if(c.status==="idle"){
      c.status="loading";
      const token=state.token||readAdminToken(), base=state.base||initialBaseUrl();
      postAdmin(base, token, "/admin/enterprise/invoices", {})
        .then((p)=>{ c.status="ready"; c.data=p; if(state.page==="enterprisePayments") renderPage(state.page); })
        .catch((e)=>{ c.status="error"; c.error=(e&&e.message)||"fail"; if(state.page==="enterprisePayments") renderPage(state.page); });
    }
    return c;
  }
  function reloadEnterpriseInvoices(){ state.tabs.entInvoicesList={status:"idle",data:null,error:null}; return ensureEnterpriseInvoicesLoaded(); }
  function ensureEnterpriseBillingSettingsLoaded(){
    const c=state.tabs.entBillingSettings||(state.tabs.entBillingSettings={status:"idle",data:null,error:null});
    if(c.status==="idle"){
      c.status="loading";
      const token=state.token||readAdminToken(), base=state.base||initialBaseUrl();
      postAdmin(base, token, "/admin/enterprise/billing-settings", {})
        .then((p)=>{ c.status="ready"; c.data=p; if(["enterpriseClients","enterprisePayments","enterpriseBillingSettings"].includes(state.page)) renderPage(state.page); })
        .catch((e)=>{ c.status="error"; c.error=(e&&e.message)||"fail"; if(state.page==="enterpriseBillingSettings") renderPage(state.page); });
    }
    return c;
  }
  function reloadEnterpriseBillingSettings(){ state.tabs.entBillingSettings={status:"idle",data:null,error:null}; return ensureEnterpriseBillingSettingsLoaded(); }

  // ── 畫面 1・企業客戶列表（2026-07-22 併入「名單匯入」為滑出面板，側欄少一項、操作留在同一頁）──
  function renderEnterpriseClients(){
    const c=ensureEnterpriseClientsLoaded();
    const guard=entLoadingOrErrorCard(c.status,c.error,"企業客戶列表","data-ent-retry-clients");
    if(guard) return guard;
    const clients=entClients();
    const activeSeats=clients.reduce((s,x)=>s+Number(x.activeSeats||0),0);
    const monthly=clients.reduce((s,x)=>s+Number(x.estimatedMonthlyTwd||0),0);
    const overdue=clients.filter((x)=>x.statusLight==="overdue");
    let html=entBillingSettingsWarningHTML();
    html+=kpiRow([
      { label:"企業客戶數", value:n(clients.length), sub:"目前合作中的公司", star:true },
      { label:"累計啟用席次", value:n(activeSeats), sub:"所有公司加總" },
      { label:"本月預估金額", value:fmtMoney(monthly), sub:"依目前啟用席次估算" },
      { label:"逾期未付", value:n(overdue.length), sub:overdue.length?"要優先催收":"目前沒有", star:overdue.length>0, tone:"alert" },
    ]);
    const addBtn=`<div class="card-head-actions"><button type="button" class="btn-ghost btn-sm" data-ent-import-open>＋ 匯入名單</button><button type="button" class="btn-sm" data-ent-new-client>＋ 新增企業客戶</button></div>`;
    if(!clients.length){
      html+=card("企業客戶列表","公司名、合約期間、席次、狀態、金額",emptyBox("還沒有企業客戶——談成第一家公司後，這裡會列出來。"),addBtn);
    } else {
      const rowClasses=clients.map((x)=>x.statusLight==="overdue"?"tr-overdue":"");
      const rows=clients.map((x)=>{
        const seatTxt=`<b class="num">${n(x.activeSeats||0)}</b><span class="muted small"> ／ 上限 ${n(x.seatQuota||0)}</span>${x.waitingSeats?`<div class="muted small">等待接手 ${n(x.waitingSeats)}</div>`:""}${x.graceSeats?`<div class="muted small">緩衝期 ${n(x.graceSeats)}</div>`:""}`;
        const overdueTxt=Number(x.outstandingTwd||0)>0
          ? `<b style="color:var(--danger)">${fmtMoney(x.outstandingTwd)}</b>${x.overdueDays?`<div class="small" style="color:var(--danger);font-weight:700">逾期 ${n(x.overdueDays)} 天</div>`:""}`
          : `<span class="muted">—</span>`;
        return [
          `<b>${esc(x.name||"–")}</b>${x.taxId?`<div class="muted small">統編 ${esc(x.taxId)}</div>`:""}`,
          `<span class="small">${esc(fmtDate(x.contractStart))} － ${esc(fmtDate(x.contractEnd))}</span>`,
          seatTxt,
          entStatusPill(x.statusLight),
          fmtMoney(x.estimatedMonthlyTwd),
          overdueTxt,
          `<button type="button" class="row-act" data-ent-view="${esc(x.id)}" aria-label="查看 ${esc(x.name||"")} 明細">查看<svg class="ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 18l6-6-6-6"/></svg></button>`,
        ];
      });
      html+=`<div class="card tbl-card"><div class="card-head"><div><h3>企業客戶列表</h3><div class="card-note">共 ${clients.length} 家 · 逾期未付以紅色標示</div></div>${addBtn}</div>${tableHTML(["公司","合約期間","席次(已啟用／上限)","狀態","本月預估","累計欠款",""], rows, rowClasses)}</div>`;
      html+=`<div id="entClientActionNote"></div>`;
      html+=entCodesOverviewCard(clients, (c.data||{}).codesOverview);
    }
    return html;
  }
  // 開通碼總覽（2026-12-02）：全平台一眼看出「碼發出去了、有沒有人真的打開」。
  // 只顯示公司、據點、時間、碼的末兩碼——長輩姓名電話與完整開通碼不上這張卡。
  function entCodesOverviewCard(clients, ov){
    const withCodes=clients.filter((x)=>Number((x.codes||{}).issued||0)>0);
    const t=(ov&&ov.totals)||{issued:0,redeemed:0,unused:0,released:0};
    if(!withCodes.length) return card("開通碼總覽","每家機構的開通碼發了幾組、幾組有人開通",emptyBox("還沒有發過開通碼——在機構明細頁按「產生開通碼」後，這裡會統計用了幾組。"));
    const live=Number(t.issued||0)-Number(t.released||0);
    const rate=live>0?Number(t.redeemed||0)/live:null;
    let html="";
    const rows=withCodes.map((x)=>{
      const k=x.codes||{};
      return [
        `<b>${esc(x.name||"–")}</b>`,
        `<b class="num">${n(k.issued||0)}</b>`,
        `<b class="num">${n(k.redeemed||0)}</b>`,
        `<span class="num${Number(k.unused||0)?" warn-text":""}">${n(k.unused||0)}</span>`,
        k.lastRedeemedAt?`<span class="small">${esc(fmtTime(k.lastRedeemedAt))}</span>`:`<span class="muted small">還沒有人開通</span>`,
      ];
    });
    html+=`<div class="card tbl-card"><div class="card-head"><div><h3>開通碼總覽</h3><div class="card-note">${esc(`已發 ${n(t.issued||0)} 組 · 已開通 ${n(t.redeemed||0)} 組${rate==null?"":`（${pct(rate)}）`} · 還沒人用 ${n(t.unused||0)} 組 · 已收回 ${n(t.released||0)} 組`)}</div><div class="card-note">只算開通碼發的席次，Email 邀請的不算</div></div></div>${tableHTML(["機構","已發","已開通","還沒人用","最近一次開通"], rows)}</div>`;
    const recent=(ov&&ov.recentRedemptions)||[];
    if(recent.length){
      html+=card("最近開通","全平台最近幾次有人輸入開通碼",`<div class="rows">${recent.map((r)=>`<div class="row-item"><div class="ri-body"><div class="ri-title">${esc(r.clientName||"–")}${r.siteLabel?` <span class="muted small">· ${esc(r.siteLabel)}</span>`:""}</div><div class="ri-meta">${esc(fmtTime(r.redeemedAt))}${r.codeTail?` · 碼尾 ${esc(r.codeTail)}`:""}</div></div></div>`).join("")}</div>`);
    }
    return html;
  }
  // 名單匯入滑出面板：跟 openAcctDetail／openConfirmModal 一樣掛在 document.body（不是 #pageRoot 裡）。
  // 2026-07-22 踩過一次真的坑：原本把面板字串併進 renderEnterpriseClients() 回傳的 html、面板就長在 .layout 底下；
  // 面板開啟時 bindPageEvents 把 .layout 設 inert 想鎖住背景，結果連面板自己的按鈕也一起被鎖到完全點不動。
  // 面板獨立掛在 body，鎖 .layout inert 才只鎖背景、不會鎖到自己。
  function renderEntImportPanel(){
    const layout=document.querySelector(".layout");
    if(!state.tabs.entImportPanelOpen){
      const old=$("entImportPanelRoot"); if(old) old.remove();
      if(layout) layout.inert=false;
      return;
    }
    if(layout) layout.inert=true;
    let root=$("entImportPanelRoot");
    if(!root){ root=document.createElement("div"); root.id="entImportPanelRoot"; document.body.appendChild(root); }
    root.innerHTML=`<div class="slideover-overlay" id="entImportOverlay"><div class="slideover-panel" role="dialog" aria-modal="true" aria-labelledby="entImportPanelTitle">
      <div class="slideover-head"><h2 id="entImportPanelTitle">匯入名單</h2><button type="button" class="modal-x" id="entImportPanelClose" aria-label="關閉匯入名單面板">✕</button></div>
      <div class="slideover-body">${renderEnterpriseImportBody()}</div>
      ${entImportPanelFooterHTML()}
    </div></div>`;
    bindEntImportPanelEvents(root);
  }
  function bindEntImportPanelEvents(root){
    const close=root.querySelector("#entImportPanelClose"); if(close) close.addEventListener("click",closeEntImportPanel);
    const overlay=root.querySelector("#entImportOverlay"); if(overlay) overlay.addEventListener("click",(e)=>{ if(e.target===overlay) closeEntImportPanel(); });
    const eic=root.querySelector("#entImportClient"); if(eic){ eic.value=(state.tabs.entImport&&state.tabs.entImport.clientId)||""; eic.addEventListener("change",()=>{ (state.tabs.entImport||(state.tabs.entImport={})).clientId=eic.value; }); }
    root.querySelectorAll("[data-ent-template]").forEach((b)=>b.addEventListener("click",entDownloadTemplate));
    const eif=root.querySelector("#entImportFile"); if(eif){ eif.addEventListener("change",()=>{
      const f=eif.files&&eif.files[0]; if(!f) return;
      const im=state.tabs.entImport||(state.tabs.entImport={});
      im.fileName=f.name; im.result=null;
      const reader=new FileReader();
      reader.onload=()=>{ im.fileText=String(reader.result||""); entRunImportPreview(); };
      reader.readAsText(f);
    }); }
    root.querySelectorAll("[data-ent-import-commit]").forEach((b)=>b.addEventListener("click",entRunImportCommit));
    root.querySelectorAll("[data-ent-import-download]").forEach((b)=>b.addEventListener("click",entDownloadImportResult));
    root.querySelectorAll("[data-ent-import-cancel]").forEach((b)=>b.addEventListener("click",entCancelImportPreview));
    root.querySelectorAll("[data-ent-import-close]").forEach((b)=>b.addEventListener("click",closeEntImportPanel));
  }
  // Sticky footer：取消／確認匯入、下載結果／完成關閉——手機版常駐畫面底部，不必滑到最底才摸得到（2026-07-22 女巫 Gate2 P0）
  function entImportPanelFooterHTML(){
    const im=state.tabs.entImport||{};
    if(im.result){
      return `<div class="slideover-footer"><div class="slideover-footer-actions"><button type="button" class="btn-ghost btn-sm" data-ent-import-download>下載結果清單</button><button type="button" class="btn-sm" data-ent-import-close>完成，關閉</button></div></div>`;
    }
    if(im.preview){
      const hasOverQuota=(im.preview.overQuota||[]).length>0;
      return `<div class="slideover-footer"><div class="slideover-footer-note" id="entImportCommitNote">${hasOverQuota?"含超過席次上限的筆數，匯入前會再確認一次":"確認後才會真的寫入名單"}</div><div class="slideover-footer-actions"><button type="button" class="btn-ghost btn-sm" data-ent-import-cancel>取消</button><button type="button" class="btn-sm" data-ent-import-commit ${im.committing?"disabled":""}>${im.committing?"匯入中…":"確認匯入"}</button></div></div>`;
    }
    return "";
  }
  function entCancelImportPreview(){
    const im=state.tabs.entImport||(state.tabs.entImport={});
    im.preview=null; im.fileText=""; im.fileName="";
    renderPage(state.page);
  }
  let entImportPrevFocus=null;
  function openEntImportPanel(){
    entImportPrevFocus=document.activeElement;
    if(!state.tabs.entImport) state.tabs.entImport={ clientId:"", fileName:"", fileText:"", previewing:false, preview:null, committing:false, result:null, error:null };
    state.tabs.entImportPanelOpen=true;
    renderPage(state.page);
    const cb=$("entImportPanelClose"); if(cb) cb.focus();
  }
  function closeEntImportPanel(){
    state.tabs.entImportPanelOpen=false;
    renderPage(state.page);
    if(entImportPrevFocus&&entImportPrevFocus.focus) entImportPrevFocus.focus();
    entImportPrevFocus=null;
  }

  // ── 畫面 2・單一公司（從列表「查看」進來）──
  function loadEnterpriseClientDetail(clientId){
    const token=state.token||readAdminToken(), base=state.base||initialBaseUrl();
    state.tabs.entDetail={ clientId, status:"loading", data:null, error:null };
    renderPage(state.page);
    postAdmin(base, token, "/admin/enterprise/client/detail", { clientId })
      .then((p)=>{ if(state.tabs.entClientId!==clientId) return; state.tabs.entDetail={ clientId, status:"ready", data:p, error:null }; renderPage(state.page); })
      .catch((e)=>{ if(state.tabs.entClientId!==clientId) return; state.tabs.entDetail={ clientId, status:"error", data:null, error:(e&&e.message)||"fail" }; renderPage(state.page); });
  }
  function renderEnterpriseClientDetail(){
    const clientId=state.tabs.entClientId;
    const back=`<button type="button" class="btn-ghost btn-sm" data-goto="enterpriseClients">← 返回企業客戶列表</button>`;
    if(!clientId) return `${back}${card("企業客戶明細","",emptyBox("請先從列表選擇一家公司。"))}`;
    const ed=state.tabs.entDetail||{};
    if(ed.clientId!==clientId || ed.status==="loading") return `${back}${card("企業客戶明細","讀取中",skeletonBox("讀取這家公司的資料中…"))}`;
    if(ed.status==="error") return `${back}${card("企業客戶明細","",`<div class="ops-notice error" role="alert"><strong>讀不到這家公司的資料</strong>${esc(explainErr(ed.error))}</div><button type="button" class="btn-sm" style="margin-top:10px" data-ent-retry-detail="${esc(clientId)}">重新整理</button>`)}`;
    const data=ed.data||{}, c=data.client||{}, seats=data.seats||[], invoices=data.invoices||[], reports=data.reports||data.downloads||[];
    let html=back;
    html+=card("基本資料", "可直接修改後儲存", `
      <div class="ent-form-grid">
        <label class="field"><span>公司名稱</span><input type="text" id="efName" value="${esc(c.name||"")}"></label>
        <label class="field"><span>統一編號</span><input type="text" id="efTaxId" value="${esc(c.taxId||"")}"></label>
        <label class="field field-wide"><span>帳單地址</span><input type="text" id="efBillingAddress" value="${esc(c.billingAddress||"")}"></label>
        <label class="field"><span>窗口姓名</span><input type="text" id="efContactName" value="${esc(c.contactName||"")}"></label>
        <label class="field"><span>窗口 Email</span><input type="email" id="efContactEmail" value="${esc(c.contactEmail||"")}"></label>
        <label class="field"><span>窗口電話</span><input type="text" id="efContactPhone" value="${esc(c.contactPhone||"")}"></label>
        <label class="field"><span>授予等級</span><select id="efPlanTier"><option value="plus"${c.planTier==="plus"?" selected":""}>Plus</option><option value="pro"${c.planTier==="pro"?" selected":""}>Pro</option></select></label>
        <label class="field"><span>每席月費 (NT$)</span><input type="number" id="efUnitPrice" value="${esc(c.unitPriceTwd||0)}"></label>
        <label class="field"><span>合約開始</span><input type="date" id="efContractStart" value="${esc(String(c.contractStart||"").slice(0,10))}"></label>
        <label class="field"><span>合約結束</span><input type="date" id="efContractEnd" value="${esc(String(c.contractEnd||"").slice(0,10))}"></label>
        <label class="field"><span>席次上限</span><input type="number" id="efSeatQuota" value="${esc(c.seatQuota||0)}"></label>
        <label class="field field-wide"><span>月報＋請款單收件人（可多位，逗號分隔）</span><input type="text" id="efReportRecipients" value="${esc(Array.isArray(c.reportRecipients)?c.reportRecipients.join(","):(c.reportRecipients||""))}"></label>
      </div>
      <label class="field field-wide"><span>備註</span><input type="text" id="efNotes" value="${esc(c.notes||"")}"></label>
      <button type="button" class="btn-sm" data-ent-save-client="${esc(clientId)}">儲存變更</button>
      <div id="entSaveNote"></div>
    `);
    html+=`<div class="ops-notice info" role="status"><strong>內部限定・不可外流</strong>這一頁列出每個席次綁定的 email／狀態，只有我們自己看；企業客戶只會拿到月報上的彙總數字，永遠看不到這一頁。</div>`;
    const seatRows=seats.map((s)=>[
      `<input type="checkbox" class="ent-seat-chk" value="${esc(s.id)}" ${["active","waiting","grace"].includes(s.status)?"":"disabled"}>`,
      entSeatWhoHTML(s),
      entSeatCodeHTML(s),
      entSeatStatusPill(s.status),
      s.activatedAt?esc(fmtDate(s.activatedAt)):`<span class="muted">—</span>`,
      s.graceUntil?esc(fmtDate(s.graceUntil)):`<span class="muted">—</span>`,
      s.usageMinutes!=null?n(s.usageMinutes)+" 分":`<span class="muted">—</span>`,
    ]);
    html+=card("席次明細", `共 ${seats.length} 席 · 勾選「使用中／等待接手／緩衝期」的席次可批次授予（待開通表示還沒有人輸入開通碼、或 email 還沒比對到帳號，還不能授予）`, (seats.length?`
      ${tableHTML(["","對象","開通碼","狀態","綁定時間","緩衝期至","本月用量"], seatRows)}
      <button type="button" class="btn-sm" data-ent-grant="${esc(clientId)}" style="margin-top:10px">批次授予</button>
      <div id="entGrantNote"></div>
    `:emptyBox("這家公司還沒有任何席次——用下面「產生開通碼」開一批，或回企業客戶列表按「＋ 匯入名單」上傳 email 名單。"))+entCodeGeneratorHTML(clientId, seats));
    const invRows=invoices.map((iv)=>[
      esc(iv.invoiceNo||iv.id||"–"),
      `${esc(fmtDate(iv.periodStart))} － ${esc(fmtDate(iv.periodEnd))}`,
      fmtMoney(iv.totalTwd),
      entInvoiceStatusPill(iv.status),
      iv.paidAt?esc(fmtDate(iv.paidAt)):`<span class="muted">未收款</span>`,
    ]);
    html+=card("收款紀錄", "這家公司歷次請款與收款", invoices.length?tableHTML(["單號","期間","金額","狀態","實際入帳日"], invRows):emptyBox("這家公司還沒有請款紀錄——跑過月結後會出現。"));
    const dlItems=reports.map((r,i)=>`<div class="row-item"><div class="ri-body"><div class="ri-title">${esc(r.label||r.title||("文件 "+(i+1)))}</div><div class="ri-meta">${esc(r.period||"")}</div></div><div class="ri-actions"><button type="button" class="btn-ghost btn-sm" data-ent-download="${i}" data-ent-client="${esc(clientId)}">下載</button></div></div>`).join("");
    html+=card("月報與請款單下載", "自動產出的 ESG 成效月報＋請款單", reports.length?`<div class="rows">${dlItems}</div><div id="entDownloadNote"></div>`:emptyBox("還沒有可下載的月報或請款單——跑過月結後會出現。"));
    return html;
  }
  function entDownloadReport(clientId, idx){
    const ed=state.tabs.entDetail||{};
    const reports=(ed.data&&(ed.data.reports||ed.data.downloads))||[];
    const r=reports[idx]; if(!r) return;
    if(r.url){ window.open(r.url,"_blank","noopener"); return; }
    if(r.html){ downloadTextFile((r.label||"report")+".html", r.html, "text/html;charset=utf-8;"); return; }
    if(r.csv){ downloadTextFile((r.label||"report")+".csv", r.csv, "text/csv;charset=utf-8;"); return; }
    entActionNote("entDownloadNote", `<div class="ops-notice warn" role="alert" style="margin-top:10px"><strong>這份文件目前沒有可下載的內容</strong>後端還沒提供檔案，等接好再試一次。</div>`);
  }

  function entCollectClientForm(p){
    const g=(suffix)=>{ const el=$(p+suffix); return el?el.value:""; };
    return {
      name:g("Name").trim(), taxId:g("TaxId").trim(), billingAddress:g("BillingAddress").trim(),
      contactName:g("ContactName").trim(), contactEmail:g("ContactEmail").trim(), contactPhone:g("ContactPhone").trim(),
      planTier:g("PlanTier")||"plus", unitPriceTwd:Number(g("UnitPrice"))||0,
      contractStart:g("ContractStart"), contractEnd:g("ContractEnd"), seatQuota:Number(g("SeatQuota"))||0,
      reportRecipients:g("ReportRecipients").split(",").map((s)=>s.trim()).filter(Boolean),
      notes:g("Notes").trim(),
    };
  }
  function entSaveClient(clientId){
    const body=entCollectClientForm("ef");
    if(!body.name){ entActionNote("entSaveNote", `<div class="ops-notice warn" role="alert" style="margin-top:10px"><strong>請填公司名稱</strong></div>`); return; }
    if(clientId) body.id=clientId;
    const token=state.token||readAdminToken(), base=state.base||initialBaseUrl();
    postAdmin(base, token, "/admin/enterprise/client/save", body)
      .then(()=>{ entActionNote("entSaveNote", `<div class="ops-notice info" role="status" style="margin-top:10px"><strong>已儲存</strong></div>`); reloadEnterpriseClients(); if(clientId) setTimeout(()=>loadEnterpriseClientDetail(clientId),1500); })
      .catch((e)=>entActionNote("entSaveNote", entActionError((e&&e.message)||"fail")));
  }
  function openNewClientModal(){
    const previous=document.activeElement, layout=document.querySelector(".layout");
    let mo=$("newClientModal");
    if(!mo){ mo=document.createElement("div"); mo.id="newClientModal"; mo.className="modal-overlay"; document.body.appendChild(mo); }
    mo.innerHTML=`<div class="modal-card" role="dialog" aria-modal="true" aria-labelledby="newClientTitle" style="width:min(640px,100%)">
      <div class="modal-head"><div class="modal-title" id="newClientTitle">新增企業客戶</div><button class="modal-x" data-nc-close type="button" aria-label="關閉">✕</button></div>
      <div class="ent-form-grid">
        <label class="field"><span>公司名稱</span><input type="text" id="ncName"></label>
        <label class="field"><span>統一編號</span><input type="text" id="ncTaxId"></label>
        <label class="field field-wide"><span>帳單地址</span><input type="text" id="ncBillingAddress"></label>
        <label class="field"><span>窗口姓名</span><input type="text" id="ncContactName"></label>
        <label class="field"><span>窗口 Email</span><input type="email" id="ncContactEmail"></label>
        <label class="field"><span>窗口電話</span><input type="text" id="ncContactPhone"></label>
        <label class="field"><span>授予等級</span><select id="ncPlanTier"><option value="plus">Plus</option><option value="pro">Pro</option></select></label>
        <label class="field"><span>每席月費 (NT$)</span><input type="number" id="ncUnitPrice" value="599"></label>
        <label class="field"><span>合約開始</span><input type="date" id="ncContractStart"></label>
        <label class="field"><span>合約結束</span><input type="date" id="ncContractEnd"></label>
        <label class="field"><span>席次上限</span><input type="number" id="ncSeatQuota" value="0"></label>
        <label class="field field-wide"><span>月報＋請款單收件人（逗號分隔）</span><input type="text" id="ncReportRecipients"></label>
      </div>
      <label class="field field-wide"><span>備註</span><input type="text" id="ncNotes"></label>
      <button type="button" class="btn-sm" data-nc-submit>建立公司</button>
      <div id="newClientNote"></div>
    </div>`;
    mo.hidden=false;
    if(layout) layout.inert=true;
    const onKey=(e)=>{ if(e.key==="Escape") close(); };
    const onOverlay=(e)=>{ if(e.target===mo) close(); };
    const close=()=>{ mo.hidden=true; if(layout) layout.inert=false; document.removeEventListener("keydown",onKey); mo.removeEventListener("click",onOverlay); if(previous&&previous.focus) previous.focus(); };
    mo.querySelectorAll("[data-nc-close]").forEach((b)=>b.addEventListener("click",close));
    mo.addEventListener("click",onOverlay);
    document.addEventListener("keydown",onKey);
    const submitBtn=mo.querySelector("[data-nc-submit]");
    if(submitBtn) submitBtn.addEventListener("click",()=>{
      const body=entCollectClientForm("nc");
      if(!body.name){ entActionNote("newClientNote", `<div class="ops-notice warn" role="alert" style="margin-top:10px"><strong>請填公司名稱</strong></div>`); return; }
      const token=state.token||readAdminToken(), base=state.base||initialBaseUrl();
      postAdmin(base, token, "/admin/enterprise/client/save", body)
        .then(()=>{ close(); reloadEnterpriseClients(); renderPage(state.page); })
        .catch((e)=>entActionNote("newClientNote", entActionError((e&&e.message)||"fail")));
    });
    const closeBtn=mo.querySelector("[data-nc-close]"); if(closeBtn) closeBtn.focus();
  }
  // ── 開通碼（2026-11-17）：每席一組 8 位數字，長輩登入 App 後輸入就綁到自己的帳號 ──
  // 為什麼要有：席次原本只認 email 對人，但用 Apple 登入的人多半是蘋果隱藏信箱，機構名單對不上。
  function entFormatCode(code){ const c=String(code||""); return c.length===8 ? c.slice(0,4)+"-"+c.slice(4) : c; }
  function entSeatWhoHTML(s){
    const name=s.memberName?`<b>${esc(s.memberName)}</b>`:"", phone=s.memberPhone?`<span class="muted">${esc(s.memberPhone)}</span>`:"";
    const email=s.inviteEmail?esc(s.inviteEmail):"";
    const parts=[name,phone,email].filter(Boolean);
    return parts.length?parts.join(" · "):`<span class="muted">（未填對象）</span>`;
  }
  function entSeatCodeHTML(s){
    if(!s.redeemCode) return `<span class="muted">—</span>`;
    const used=!!(s.accountId||s.redeemedAt);
    return `<span class="ent-code">${esc(entFormatCode(s.redeemCode))}</span> <span class="pill ${used?"ok":"mute"}">${used?"已使用":"未使用"}</span>`;
  }
  function entCodeGeneratorHTML(clientId, seats){
    const codeSeats=(seats||[]).filter((s)=>s.redeemCode), unused=codeSeats.filter((s)=>!(s.accountId||s.redeemedAt));
    return `<details class="ent-code-gen" style="margin-top:14px"${(seats||[]).length?"":" open"}>
      <summary><b>產生開通碼</b> <span class="muted">每席一組 8 位數字，發給長輩；他登入 App 後到「設定 → 機構開通碼」輸入，就算是這家機構的席次。</span></summary>
      <div style="margin-top:10px">
        <label class="field field-wide"><span>名冊（每行一位：稱呼,手機,備註——都可以不填，只是讓我們和機構認得出誰是誰）</span>
          <textarea id="entCodeRoster" rows="5" placeholder="王奶奶,0912345678,A 棟&#10;李爺爺,0987654321"></textarea></label>
        <label class="field"><span>或者不給名冊，只要幾組空白的碼</span><input type="number" id="entCodeCount" min="1" max="500" placeholder="例如 10"></label>
        <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:10px">
          <button type="button" class="btn-sm" data-ent-create-codes="${esc(clientId)}">產生開通碼</button>
          ${codeSeats.length?`<button type="button" class="btn-ghost btn-sm" data-ent-codes-download="${esc(clientId)}">下載開通碼清單（${codeSeats.length}）</button>`:""}
          ${unused.length?`<button type="button" class="btn-ghost btn-sm" data-ent-codes-cards="${esc(clientId)}">下載開通小卡（未使用 ${unused.length} 張，可列印）</button>`:""}
        </div>
        <div id="entCodeNote"></div>
      </div>
    </details>`;
  }
  const ENT_CODE_ERROR_ZH = {
    code_seat_rows_required: "請貼上名冊，或填要幾組空白的碼",
    code_seat_batch_too_large: "一次最多 500 組，請分批產生",
    enterprise_client_ended: "這家公司合約已結束，不能再產生開通碼",
    enterprise_client_not_found: "找不到這家公司",
    code_seat_create_failed: "開通碼建不起來——最可能是正式資料庫還沒執行 033 那支更新",
  };
  function entParseCodeRoster(text){
    return String(text||"").split(/\r?\n/).map((line)=>line.trim()).filter(Boolean).map((line)=>{
      const cells=line.split(/[,，\t]/).map((c)=>c.trim());
      return { name:cells[0]||"", phone:cells[1]||"", note:cells.slice(2).join("，") };
    });
  }
  function entCurrentSeats(clientId){
    const ed=state.tabs.entDetail||{};
    return ed.clientId===clientId && ed.data ? { seats:ed.data.seats||[], client:ed.data.client||{} } : { seats:[], client:{} };
  }
  function entCreateCodes(clientId, confirmOverQuota){
    const rosterEl=$("entCodeRoster"), countEl=$("entCodeCount");
    const rows=entParseCodeRoster(rosterEl?rosterEl.value:""), count=Number(countEl&&countEl.value)||0;
    if(!rows.length && !count){ entActionNote("entCodeNote", `<div class="ops-notice warn" role="alert" style="margin-top:10px"><strong>${esc(ENT_CODE_ERROR_ZH.code_seat_rows_required)}</strong></div>`); return; }
    const token=state.token||readAdminToken(), base=state.base||initialBaseUrl();
    const body=rows.length?{ clientId, rows }:{ clientId, count };
    if(confirmOverQuota) body.confirmOverQuota=true;
    entActionNote("entCodeNote", `<div class="ops-notice info" role="status" style="margin-top:10px"><strong>產生中…</strong></div>`);
    postAdmin(base, token, "/admin/enterprise/seats/create-codes", body)
      .then((p)=>{
        const made=(p&&p.seats)||[], failed=(p&&p.failedCount)||0;
        state.tabs.entCodeFlash={ clientId, html:`<div class="ops-notice info" role="status" style="margin-top:10px"><strong>已產生 ${made.length} 組開通碼</strong>${failed?`・${failed} 組沒建成，請再產生一次補上`:""}　席次明細已更新，可以下載清單或小卡發給機構。</div>` };
        reloadEnterpriseClients(); loadEnterpriseClientDetail(clientId);
      })
      .catch((e)=>{
        // postAdmin 遇到 ok:false 會丟例外，伺服器回的細節掛在 e.payload 上
        const err=(e&&e.payload&&typeof e.payload.error==="object"&&e.payload.error)||{ code:(e&&e.message)||"fail" };
        if(err.code==="over_quota"){
          entActionNote("entCodeNote","");
          openConfirmModal({
            title:"會超過合約席次上限",
            bodyHtml:`<p>合約上限 <b>${n(err.quota)}</b> 席，目前已佔 <b>${n(err.occupied)}</b> 席；這次要產生 <b>${n(err.requested)}</b> 組，會超過 <b>${n(err.overBy)}</b> 席。</p><p>超過的部分要另外跟客戶確認並請款，確定要照樣產生嗎？</p>`,
            confirmLabel:"照樣產生", danger:true, onConfirm:()=>entCreateCodes(clientId,true),
          });
          return;
        }
        if(ENT_CODE_ERROR_ZH[err.code]){
          const detail=err.detail?`<div class="muted" style="margin-top:4px">${esc(err.detail)}</div>`:"";
          entActionNote("entCodeNote", `<div class="ops-notice error" role="alert" style="margin-top:10px"><strong>${esc(ENT_CODE_ERROR_ZH[err.code])}</strong>${detail}</div>`);
          return;
        }
        entActionNote("entCodeNote", entActionError(err.code));
      });
  }
  function entCsvCell(v){ const s=String(v==null?"":v); return /[",\n]/.test(s)?`"${s.replace(/"/g,'""')}"`:s; }
  function entDownloadCodeList(clientId){
    const cur=entCurrentSeats(clientId), rows=cur.seats.filter((s)=>s.redeemCode);
    const lines=[["稱呼","手機","開通碼","狀態","使用時間","備註"].join(",")];
    rows.forEach((s)=>lines.push([s.memberName||"", s.memberPhone||"", entFormatCode(s.redeemCode), (s.accountId||s.redeemedAt)?"已使用":"未使用", s.redeemedAt||"", s.notes||""].map(entCsvCell).join(",")));
    // 檔頭加 BOM：Excel 直接點開中文才不會變亂碼
    downloadTextFile(`munea-開通碼清單-${(cur.client.name||clientId)}.csv`, "\ufeff"+lines.join("\n"), "text/csv;charset=utf-8;");
  }
  // 開通小卡：一個可以直接列印的網頁檔（A4 一頁 8 張）。做成下載檔而不是另開視窗，
  // 是因為後台頁有內容安全政策，另開視窗寫內容進去樣式會被擋。
  function entDownloadCodeCards(clientId){
    const cur=entCurrentSeats(clientId), rows=cur.seats.filter((s)=>s.redeemCode && !(s.accountId||s.redeemedAt));
    const org=esc(cur.client.name||"");
    const cards=rows.map((s)=>`<div class="card">
      <div class="brand">沐寧 Munea　機構開通碼</div>
      <div class="org">${org}</div>
      <div class="who">${s.memberName?esc(s.memberName):"&nbsp;"}</div>
      <div class="code">${esc(entFormatCode(s.redeemCode))}</div>
      <ol><li>到 App Store 下載「沐寧 Munea」</li><li>用 Google 或 Apple 帳號登入</li><li>點「設定」→「機構開通碼」，輸入上面 8 個數字</li></ol>
      <div class="foot">這組號碼只能用一次，請不要給別人。</div>
    </div>`).join("");
    const html=`<!doctype html><html lang="zh-Hant"><head><meta charset="utf-8"><title>沐寧開通小卡 ${org}</title><style>
      @page{size:A4;margin:10mm} *{box-sizing:border-box} body{margin:0;font-family:"Noto Sans TC","Microsoft JhengHei",sans-serif;color:#2D3A36}
      .sheet{display:grid;grid-template-columns:1fr 1fr;gap:6mm}
      .card{border:1.5px dashed #9BB5B0;border-radius:4mm;padding:6mm 7mm;break-inside:avoid;min-height:62mm}
      .brand{font-size:11pt;color:#2E8A83;font-weight:700} .org{font-size:11pt;margin-top:1mm} .who{font-size:15pt;font-weight:700;margin-top:2mm}
      .code{font-size:30pt;font-weight:700;letter-spacing:.08em;margin:2mm 0 3mm;font-variant-numeric:tabular-nums}
      ol{margin:0;padding-left:1.4em;font-size:11pt;line-height:1.6} .foot{font-size:9.5pt;color:#6B7A76;margin-top:2mm}
    </style></head><body><div class="sheet">${cards}</div></body></html>`;
    downloadTextFile(`munea-開通小卡-${(cur.client.name||clientId)}.html`, html, "text/html;charset=utf-8;");
  }

  const ENT_GRANT_REASON_ZH = {
    enterprise_invoice_not_paid: "這家公司還沒有已收款的請款單，付款確認前不能開通",
    seat_has_no_bound_account: "這個席次還沒有綁定帳號（還沒有人輸入開通碼，或 email 還沒比對到帳號）",
    seat_must_be_active_or_waiting_to_grant_membership: "這個席次狀態還不能授予",
    enterprise_seat_not_found: "找不到這個席次",
    enterprise_client_not_found: "找不到這家公司",
  };
  function entGrantReasonZh(code){ return ENT_GRANT_REASON_ZH[code] || code || "原因不明"; }
  function entGrantSeats(clientId){
    const boxes=[...$("pageRoot").querySelectorAll(".ent-seat-chk:checked")].map((b)=>b.value);
    if(!boxes.length){ entActionNote("entGrantNote", `<div class="ops-notice warn" role="alert" style="margin-top:10px"><strong>請先勾選席次</strong></div>`); return; }
    const token=state.token||readAdminToken(), base=state.base||initialBaseUrl();
    postAdmin(base, token, "/admin/enterprise/seats/grant", { clientId, seatIds:boxes })
      .then((p)=>{
        const sm=p.summary||{}, blocked=(p.results||[]).filter((x)=>!x.ok);
        let msg=`<div class="ops-notice info" role="status" style="margin-top:10px"><strong>已處理 ${sm.total!=null?sm.total:boxes.length} 筆</strong>開通 ${sm.granted||0}${sm.waiting?`・轉為等待 ${sm.waiting}`:""}${sm.blocked?`・被擋下 ${sm.blocked}`:""}</div>`;
        if(blocked.length) msg+=`<div class="ops-notice warn" role="alert" style="margin-top:8px"><strong>被擋下的原因</strong>${blocked.map((x)=>esc(entGrantReasonZh(x.error))).join("；")}</div>`;
        entActionNote("entGrantNote", msg);
        reloadEnterpriseClients(); setTimeout(()=>loadEnterpriseClientDetail(clientId),1800);
      })
      .catch((e)=>entActionNote("entGrantNote", entActionError((e&&e.message)||"fail")));
  }

  // ── 名單匯入（企業客戶列表頁內滑出面板的內容，見 entImportPanelHTML）──
  function renderEnterpriseImportBody(){
    const clients=entClients();
    const im=state.tabs.entImport||(state.tabs.entImport={ clientId:"", fileName:"", fileText:"", previewing:false, preview:null, committing:false, result:null, error:null });
    if(!im.clientId && clients.length===1) im.clientId=String(clients[0].id);
    const clientOpts=clients.map((x)=>`<option value="${esc(x.id)}"${String(im.clientId)===String(x.id)?" selected":""}>${esc(x.name)}</option>`).join("");
    let html=card("選擇公司與檔案","先選公司，下載範本填好 email 清單，再上傳預檢", `
      <div class="ent-form-grid">
        <label class="field"><span>目標公司</span><select id="entImportClient">${clients.length?`<option value="">請選擇</option>${clientOpts}`:`<option value="">還沒有企業客戶</option>`}</select></label>
      </div>
      <div class="rowflex" style="margin-top:6px">
        <button type="button" class="btn-ghost btn-sm" data-ent-template>下載範本 CSV</button>
        <label class="btn-sm" style="display:inline-flex;align-items:center;cursor:pointer" for="entImportFile">上傳名單 CSV</label>
        <input type="file" id="entImportFile" accept=".csv,text/csv" style="display:none">
        <span class="muted small">${im.fileName?esc(im.fileName):"尚未選擇檔案"}</span>
      </div>
      <div id="entImportNote"></div>
    `);
    if(im.previewing){ html+=card("預檢結果","讀取中",skeletonBox("正在比對名單…")); return html; }
    if(im.preview){
      const p=im.preview;
      const groups=[["newSeats","新增"],["alreadyRegistered","已註冊・匯入後直接生效"],["duplicates","重複・會跳過"],["ownedByOtherClient","屬於其他公司・已擋下"],["overQuota","超過席次上限"]];
      // 重點先行：擋下／超額這兩種需要真人決定的情況，有筆數時給 alert 強調，不要跟正常新增筆數平等排列
      const ALERT_KEYS=["ownedByOtherClient","overQuota"];
      html+=`<div class="kpi-row">${groups.map(([key,label])=>{ const cnt=(p[key]||[]).length; const accent=(ALERT_KEYS.indexOf(key)>-1&&cnt>0)?" kpi-accent-alert":""; return `<div class="kpi${accent}"><div class="kpi-top"><span class="kpi-label">${esc(label)}</span></div><div class="kpi-value">${n(cnt)}</div></div>`; }).join("")}</div>`;
      html+=groups.map(([key,label])=>{
        const list=p[key]||[];
        if(!list.length) return "";
        const rows=list.map((r)=>[esc(r.email||r),esc(r.note||r.reason||"")]);
        return card(`${label}（${list.length} 筆）`,"",tableHTML(["Email","備註／原因"],rows));
      }).join("");
      // 「確認匯入」動作與備註移到滑出面板的 sticky footer（entImportPanelFooterHTML）——
      // 手機版原本要滑到最底才摸得到按鈕，footer 常駐後拇指可及（2026-07-22 女巫 Gate2 P0）
    }
    if(im.result){
      const r=im.result, created=r.created||[], activated=r.activated||[], skipped=r.skipped||[], fail=r.failed||[];
      const okCount=r.summary?(r.summary.createdCount||0)+(r.summary.activatedCount||0):created.length+activated.length;
      html+=card("匯入結果", `成功 ${okCount} 筆（新增 ${created.length}・已註冊直接生效 ${activated.length}）・跳過 ${skipped.length} 筆・失敗 ${fail.length} 筆`, `
        ${fail.length?tableHTML(["Email","失敗原因"],fail.map((x)=>[esc(x.email||x),esc(x.error||x.reason||"")])):""}
        ${skipped.length?tableHTML(["Email","跳過原因"],skipped.map((x)=>[esc(x.email||x),esc(entSkipReasonZh(x.skipReason))])):""}
        ${(!fail.length&&!skipped.length)?emptyBox("全部成功，沒有跳過或失敗的筆數。"):""}
      `);
      // 「下載結果清單／完成關閉」也移到 sticky footer
    }
    return html;
  }
  function entDownloadTemplate(){
    const im=state.tabs.entImport||{};
    const token=state.token||readAdminToken(), base=state.base||initialBaseUrl();
    postAdmin(base, token, "/admin/enterprise/seats/export", { clientId: im.clientId||"", template:true })
      .then((p)=>downloadTextFile(p.filename||"munea-enterprise-seat-template.csv", p.csv||"email,備註\n", "text/csv;charset=utf-8;"))
      .catch((e)=>entActionNote("entImportNote", entActionError((e&&e.message)||"fail")));
  }
  function entRunImportPreview(){
    const im=state.tabs.entImport||(state.tabs.entImport={});
    if(!im.clientId){ entActionNote("entImportNote", entActionError("no_client_selected")); return; }
    im.previewing=true; im.preview=null; im.result=null;
    renderPage(state.page);
    const token=state.token||readAdminToken(), base=state.base||initialBaseUrl();
    postAdmin(base, token, "/admin/enterprise/seats/import-preview", { clientId: im.clientId, csv: im.fileText })
      .then((p)=>{ im.previewing=false; im.preview=p; renderPage(state.page); })
      .catch((e)=>{ im.previewing=false; renderPage(state.page); entActionNote("entImportNote", entActionError((e&&e.message)||"fail")); });
  }
  function entRunImportCommit(){
    const im=state.tabs.entImport||{};
    const doCommit=()=>{
      im.committing=true; renderPage(state.page);
      const token=state.token||readAdminToken(), base=state.base||initialBaseUrl();
      const overQuotaList=(im.preview&&im.preview.overQuota)||[];
      postAdmin(base, token, "/admin/enterprise/seats/import-commit", { clientId: im.clientId, csv: im.fileText, confirmOverQuota: overQuotaList.length>0 })
        .then((p)=>{ im.committing=false; im.result=p; im.preview=null; reloadEnterpriseClients(); renderPage(state.page); })
        .catch((e)=>{ im.committing=false; renderPage(state.page); entActionNote("entImportCommitNote", entActionError((e&&e.message)||"fail")); });
    };
    const overQuota=(im.preview&&im.preview.overQuota)||[];
    if(overQuota.length){
      openConfirmModal({
        title:"這批名單會超過合約席次上限",
        bodyHtml:`<p>其中 <b>${overQuota.length}</b> 筆會讓已啟用席次超過合約上限，確定要照樣匯入嗎？超過的部分需要額外跟客戶確認加購。</p>`,
        confirmLabel:"照樣匯入", danger:true, onConfirm:doCommit,
      });
    } else { doCommit(); }
  }
  const ENT_SKIP_REASON_ZH = { duplicate:"重複", over_quota:"超過席次上限（未確認匯入）", owned_by_other_client:"屬於其他公司" };
  function entSkipReasonZh(code){ return ENT_SKIP_REASON_ZH[code] || code || "跳過"; }
  function entDownloadImportResult(){
    const im=state.tabs.entImport||{}, r=im.result||{};
    const created=r.created||[], activated=r.activated||[], skipped=r.skipped||[], fail=r.failed||[];
    const lines=["email,結果,原因"];
    created.forEach((x)=>lines.push(`${x.email||x},新增,`));
    activated.forEach((x)=>lines.push(`${x.email||x},已註冊直接生效,`));
    skipped.forEach((x)=>lines.push(`${x.email||x},跳過,${entSkipReasonZh(x.skipReason)}`));
    fail.forEach((x)=>lines.push(`${x.email||x},失敗,${String(x.error||x.reason||"").replace(/,/g," ")}`));
    downloadTextFile("munea-enterprise-import-result.csv", lines.join("\n"), "text/csv;charset=utf-8;");
  }

  // ── 畫面 4・收款登記 ──
  function entClientNameOf(clientId){
    const list=entClients(); const hit=list.find((c)=>String(c.id)===String(clientId));
    return hit?hit.name:(clientId||"–");
  }
  function renderEnterprisePayments(){
    const iv0=ensureEnterpriseInvoicesLoaded();
    const guard=entLoadingOrErrorCard(iv0.status,iv0.error,"收款登記","data-ent-retry-invoices");
    if(guard) return guard;
    ensureEnterpriseClientsLoaded(); // 請款單只存 enterpriseClientId，借企業客戶清單對照公司名（非阻擋、背景載入完自動重繪）
    const invoices=entInvoices();
    const filt=state.tabs.entPayFilter||"all";
    const counts={ all:invoices.length, draft:0, issued:0, paid:0, overdue:0 };
    invoices.forEach((iv)=>{
      if(iv.status==="draft") counts.draft++;
      else if(["issued","sent"].includes(iv.status)) counts.issued++;
      else if(["paid","invoiced"].includes(iv.status)) counts.paid++;
      if(Number(iv.overdueDays||0)>0 && !["paid","invoiced","void"].includes(iv.status)) counts.overdue++;
    });
    // 逾期 chip 沒選中時也要看得出來要注意，不然要點過才知道要催收（重點先行）
    const chip=(id,label,cnt)=>{ const danger=(id==="overdue"&&cnt>0&&filt!==id); return `<button type="button" class="chip-filter${filt===id?" on":""}${danger?" chip-filter-danger":""}" data-ent-pay-filter="${id}" aria-pressed="${filt===id?"true":"false"}">${esc(label)} <span class="c">${cnt}</span></button>`; };
    const tools=`<div class="tbl-tools">${chip("all","全部",counts.all)}${chip("draft","草稿・待確認",counts.draft)}${chip("issued","已寄出・待收款",counts.issued)}${chip("paid","已收款",counts.paid)}<span class="chip-sep"></span>${chip("overdue","逾期",counts.overdue)}<span class="chip-spring"></span><button type="button" class="btn-sm" data-ent-monthly-close>跑月結（產生本月請款單）</button></div>`;
    let html=entBillingSettingsWarningHTML();
    if(!invoices.length){
      html+=card("請款單列表","登記收款、標記已入帳", `${tools}${emptyBox("還沒有請款單——跑過月結後會出現。")}`);
      html+=`<div id="entPayActionNote"></div>`;
      return html;
    }
    const filtered=invoices.filter((iv)=>{
      if(filt==="overdue") return Number(iv.overdueDays||0)>0 && !["paid","invoiced","void"].includes(iv.status);
      if(filt==="draft") return iv.status==="draft";
      if(filt==="issued") return ["issued","sent"].includes(iv.status);
      if(filt==="paid") return ["paid","invoiced"].includes(iv.status);
      return true;
    });
    const openId=state.tabs.entPayOpenId;
    const rowsHtml=filtered.map((iv)=>{
      const overdue=Number(iv.overdueDays||0)>0 && !["paid","invoiced","void"].includes(iv.status);
      const isOpen=String(openId)===String(iv.id);
      let actions="";
      if(iv.status==="draft") actions=`<button type="button" class="btn-ghost btn-sm" data-ent-mark-sent="${esc(iv.id)}">已寄出</button>`;
      else if(["issued","sent"].includes(iv.status)) actions=`<button type="button" class="btn-ghost btn-sm" data-ent-pay-toggle="${esc(iv.id)}">${isOpen?"收合":"登記收款"}</button>`;
      else actions=`<span class="pill ok">已入帳</span>`;
      const payForm=isOpen?`
        <tr class="ent-pay-form-row"><td colspan="7">
          <div class="ent-form-grid">
            <label class="field"><span>實際入帳日</span><input type="date" id="epPaidAt-${esc(iv.id)}"></label>
            <label class="field"><span>實收金額 (NT$)</span><input type="number" id="epPaidAmount-${esc(iv.id)}" value="${esc(iv.totalTwd||0)}"></label>
            <label class="field"><span>匯款備註（末五碼等）</span><input type="text" id="epPaidNote-${esc(iv.id)}" placeholder="對帳用"></label>
          </div>
          <button type="button" class="btn-danger btn-sm" data-ent-mark-paid="${esc(iv.id)}">已入帳</button>
          <div id="entPayNote-${esc(iv.id)}"></div>
        </td></tr>`:"";
      return `<tr class="${overdue?"tr-overdue":""}">
        <td><b>${esc(iv.invoiceNo||iv.id||"–")}</b></td>
        <td>${esc(iv.clientName||entClientNameOf(iv.enterpriseClientId))}</td>
        <td>${esc(fmtDate(iv.periodStart))} － ${esc(fmtDate(iv.periodEnd))}</td>
        <td>${fmtMoney(iv.totalTwd)}</td>
        <td>${entInvoiceStatusPill(iv.status)}</td>
        <td>${overdue?`<b style="color:var(--danger)">逾期 ${n(iv.overdueDays)} 天</b><div class="small" style="color:var(--danger)">欠 ${fmtMoney(iv.totalTwd)}</div>`:`<span class="muted">—</span>`}</td>
        <td>${actions}</td>
      </tr>${payForm}`;
    }).join("");
    html+=`<div class="card tbl-card"><div class="card-head"><div><h3>請款單列表</h3><div class="card-note">按「已寄出」記寄出日、按「登記收款」填入帳資料後「已入帳」＝開通開關</div></div></div>${tools}<div class="table-wrap"><table><thead><tr><th>單號</th><th>公司</th><th>期間</th><th>金額</th><th>狀態</th><th>逾期</th><th></th></tr></thead><tbody>${rowsHtml}</tbody></table></div></div>`;
    html+=`<div id="entPayActionNote"></div>`;
    return html;
  }
  function entMarkSent(invoiceId){
    const token=state.token||readAdminToken(), base=state.base||initialBaseUrl();
    postAdmin(base, token, "/admin/enterprise/invoice/mark-sent", { invoiceId })
      .then(()=>{ reloadEnterpriseInvoices(); })
      .catch((e)=>entActionNote("entPayActionNote", entActionError((e&&e.message)||"fail")));
  }
  function entMarkPaid(invoiceId){
    const invoices=entInvoices();
    const iv=invoices.find((x)=>String(x.id)===String(invoiceId));
    const paidAtEl=$("epPaidAt-"+invoiceId), paidAmountEl=$("epPaidAmount-"+invoiceId), paidNoteEl=$("epPaidNote-"+invoiceId);
    const paidAt=paidAtEl?paidAtEl.value:"";
    const paidAmount=Number(paidAmountEl?paidAmountEl.value:0)||0;
    const paymentNote=paidNoteEl?paidNoteEl.value:"";
    if(!paidAt){ entActionNote("entPayNote-"+invoiceId, `<div class="ops-notice warn" role="alert" style="margin-top:10px"><strong>請填入帳日</strong>刷本子看到入帳的那一天。</div>`); return; }
    const seats=iv&&(iv.billableSeats!=null?iv.billableSeats:iv.activeSeats);
    openConfirmModal({
      title:"確定要標記已入帳嗎？",
      bodyHtml:`<p><b>即將開通 ${seats!=null?n(seats):"這批"} 個席次</b>，這個動作沒有辦法復原，請先確認款項真的已經入帳再按。</p><p class="muted small">公司：${esc(iv?(iv.clientName||entClientNameOf(iv.enterpriseClientId)):"–")}・單號：${esc((iv&&iv.invoiceNo)||invoiceId)}・入帳日：${esc(paidAt)}・實收：${fmtMoney(paidAmount)}</p>`,
      confirmLabel:"確定已入帳，開通", danger:true,
      onConfirm:()=>{
        const token=state.token||readAdminToken(), base=state.base||initialBaseUrl();
        postAdmin(base, token, "/admin/enterprise/invoice/mark-paid", { invoiceId, paidAt, paidAmountTwd:paidAmount, paymentNote })
          .then(()=>{ state.tabs.entPayOpenId=null; reloadEnterpriseInvoices(); reloadEnterpriseClients(); })
          .catch((e)=>entActionNote("entPayNote-"+invoiceId, entActionError((e&&e.message)||"fail")));
      },
    });
  }
  function entRunMonthlyClose(){
    openConfirmModal({
      title:"要跑這個月的月結嗎？",
      bodyHtml:`<p>會依目前每家公司「月底仍為使用中」的席次數，自動產出<b>請款單（草稿）</b>與 <b>ESG 成效月報</b>。請款單產出後還是草稿，需要人工確認才會轉成正式寄出。</p>`,
      confirmLabel:"開始跑月結",
      onConfirm:()=>{
        const token=state.token||readAdminToken(), base=state.base||initialBaseUrl();
        postAdmin(base, token, "/admin/enterprise/monthly-close", {})
          .then(()=>reloadEnterpriseInvoices())
          .catch((e)=>entActionNote("entPayActionNote", entActionError((e&&e.message)||"fail")));
      },
    });
  }

  function ENT_BS_COMPANY_FORM_HTML(bs){
    return `
      <div class="ent-form-grid">
        <label class="field"><span>開票公司抬頭</span><input type="text" id="bsIssuerCompanyName" value="${esc(bs.issuerCompanyName||"")}" placeholder="例：沐寧股份有限公司"></label>
        <label class="field"><span>統一編號</span><input type="text" id="bsIssuerTaxId" value="${esc(bs.issuerTaxId||"")}"></label>
        <label class="field field-wide"><span>公司地址</span><input type="text" id="bsIssuerAddress" value="${esc(bs.issuerAddress||"")}"></label>
        <label class="field"><span>聯絡電話</span><input type="text" id="bsIssuerPhone" value="${esc(bs.issuerPhone||"")}"></label>
        <label class="field"><span>聯絡人</span><input type="text" id="bsIssuerContactName" value="${esc(bs.issuerContactName||"")}"></label>
      </div>
    `;
  }
  function ENT_BS_BANK_FORM_HTML(bs){
    return `
      <div class="ops-notice warn" role="alert" style="margin-bottom:14px"><strong>帳號是敏感資料</strong>畫面上預設遮蔽，按「顯示」才會露出完整號碼，避免截圖外流。</div>
      <div class="ent-form-grid">
        <label class="field"><span>收款銀行</span><input type="text" id="bsBankName" value="${esc(bs.bankName||"")}"></label>
        <label class="field"><span>分行</span><input type="text" id="bsBankBranch" value="${esc(bs.bankBranch||"")}"></label>
        <label class="field"><span>戶名</span><input type="text" id="bsBankAccountName" value="${esc(bs.bankAccountName||"")}"></label>
        <label class="field"><span>帳號</span>
          <div class="token-wrap">
            <input type="password" id="bsBankAccountNo" value="${esc(bs.bankAccountNo||"")}" autocomplete="off">
            <button type="button" class="eye-btn" data-ent-toggle-mask="bsBankAccountNo">顯示</button>
          </div>
        </label>
      </div>
    `;
  }
  function ENT_BS_OTHER_FORM_HTML(bs){
    return `
      <div class="ent-form-grid">
        <label class="field"><span>付款期限天數</span><input type="number" id="bsPaymentTermsDays" value="${esc(bs.paymentTermsDays!=null?bs.paymentTermsDays:15)}"><small class="muted">對應需求單「次月 15 日前」——從帳單期間結束日起算天數，預設 15 天，可調</small></label>
        <label class="field field-wide"><span>請款單備註</span><input type="text" id="bsInvoiceFooterNote" value="${esc(bs.invoiceFooterNote||"")}" placeholder="例：請於匯款後回傳水單"></label>
      </div>
      <button type="button" class="btn-sm" data-ent-save-billing-settings>儲存變更</button>${bs.updatedAt?`<span class="muted small" style="margin-left:10px">上次更新：${esc(fmtTime(bs.updatedAt))}${bs.updatedBy?("（"+esc(bs.updatedBy)+"）"):""}</span>`:""}
      <div id="entBillingSaveNote"></div>
    `;
  }
  function renderEnterpriseBillingSettings(){
    const c=ensureEnterpriseBillingSettingsLoaded();
    const guard=entLoadingOrErrorCard(c.status,c.error,"開票與收款設定","data-ent-retry-billing-settings");
    if(guard) return guard;
    const bs=(c.data&&c.data.settings)||{};
    const missing=entBillingSettingsMissing(bs);
    let html=missing.length?("<div class=\"ops-notice warn\" role=\"alert\"><strong>還沒填完</strong>還缺「"+missing.map((x)=>esc(x)).join("、")+"」——沒填的欄位，月結產出的請款單會印不出正確資訊。</div>"):"";
    html+=card("開票資訊","印在請款單抬頭的公司資料", ENT_BS_COMPANY_FORM_HTML(bs));
    html+=card("收款資訊","印在請款單上的匯款帳戶", ENT_BS_BANK_FORM_HTML(bs));
    html+=card("其他","付款期限與請款單上的備註", ENT_BS_OTHER_FORM_HTML(bs));
    return html;
  }
  function entCollectBillingSettingsForm(){
    const g=(id)=>{ const el=$(id); return el?el.value:""; };
    return {
      issuerCompanyName:g("bsIssuerCompanyName").trim(), issuerTaxId:g("bsIssuerTaxId").trim(), issuerAddress:g("bsIssuerAddress").trim(),
      issuerPhone:g("bsIssuerPhone").trim(), issuerContactName:g("bsIssuerContactName").trim(),
      bankName:g("bsBankName").trim(), bankBranch:g("bsBankBranch").trim(),
      bankAccountName:g("bsBankAccountName").trim(), bankAccountNo:g("bsBankAccountNo").trim(),
      paymentTermsDays:Number(g("bsPaymentTermsDays"))||15, invoiceFooterNote:g("bsInvoiceFooterNote").trim(),
    };
  }
  function entSaveBillingSettings(){
    const body=entCollectBillingSettingsForm();
    if(!body.issuerCompanyName){ entActionNote("entBillingSaveNote", `<div class="ops-notice warn" role="alert" style="margin-top:10px"><strong>請填開票公司抬頭</strong></div>`); return; }
    const token=state.token||readAdminToken(), base=state.base||initialBaseUrl();
    postAdmin(base, token, "/admin/enterprise/billing-settings/save", body)
      .then(()=>{
        entActionNote("entBillingSaveNote", `<div class="ops-notice info" role="status" style="margin-top:10px"><strong>已儲存</strong>之後產出的請款單會套用這份資料。</div>`);
        setTimeout(reloadEnterpriseBillingSettings, 1600);
      })
      .catch((e)=>entActionNote("entBillingSaveNote", entActionError((e&&e.message)||"fail")));
  }

  // 用戶明細彈窗內的「發點數／改方案」動作面板（2026-07-20 補）。
  // 兩支都要求二次確認（window.confirm 明講對象＋內容）才送出，符合後台維運安全底線。
  // 開面板＝整張卡進入「操作中」：按鈕列讓位給面板（不然面板接在按鈕列下方會被卡片底緣切掉）
  function setActing(on){
    const card=document.querySelector("#acctModal .acct-modal");
    if(card) card.classList.toggle("is-acting", !!on);
  }
  function closeAcctActionPanel(){
    const panel=$("acctActionPanel"); if(panel) panel.innerHTML="";
    setActing(false);
  }
  function renderAcctActionPanel(a, mode){
    const panel=$("acctActionPanel"); if(!panel) return;
    const nm=acctPersonName(a,"用戶");
    if(mode==="grant"){
      panel.innerHTML=`<div class="modal-subpanel">
        <div class="modal-subtitle">發分鐘給「${esc(nm)}」</div>
        <label class="field"><span>分鐘（1～2000）</span><input type="number" id="grantAmount" min="1" max="2000" step="1" placeholder="例如 100"></label>
        <label class="field"><span>原因（會記錄在稽核紀錄，選填）</span><input type="text" id="grantReason" placeholder="例如：客服補償／測試用" maxlength="120"></label>
        <div class="modal-subactions"><button type="button" class="btn-ghost btn-sm" data-cancel-action>取消</button><button type="button" class="btn-sm" id="grantSubmitBtn">確認發送</button></div>
        <div class="modal-subhint" id="acctActionHint" role="status" aria-live="polite"></div>
      </div>`;
      panel.querySelector("[data-cancel-action]")?.addEventListener("click",closeAcctActionPanel);
      panel.querySelector("#grantSubmitBtn")?.addEventListener("click",()=>submitGrantCredits(a));
    } else if(mode==="plan"){
      const cur=a.plan||"free";
      const curTxt={pro:"Pro",plus:"Plus",free:"免費"}[cur]||"免費";
      panel.innerHTML=`<div class="modal-subpanel">
        <div class="modal-subtitle">改「${esc(nm)}」的方案（目前：${esc(curTxt)}）</div>
        <label class="field"><span>新方案</span>
          <select id="planSelect">
            <option value="free"${cur==="free"?" selected":""}>免費</option>
            <option value="plus"${cur==="plus"?" selected":""}>Plus</option>
            <option value="pro"${cur==="pro"?" selected":""}>Pro</option>
          </select>
        </label>
        <div class="modal-subactions"><button type="button" class="btn-ghost btn-sm" data-cancel-action>取消</button><button type="button" class="btn-sm" id="planSubmitBtn">確認更新</button></div>
        <div class="modal-subhint" id="acctActionHint" role="status" aria-live="polite"></div>
      </div>`;
      panel.querySelector("[data-cancel-action]")?.addEventListener("click",closeAcctActionPanel);
      panel.querySelector("#planSubmitBtn")?.addEventListener("click",()=>submitSetPlan(a));
    } else if(mode==="extend"){
      if((a.plan||"free")==="free"){
        panel.innerHTML=`<div class="modal-subpanel">
          <div class="modal-subtitle">延長「${esc(nm)}」的訂閱天數</div>
          <div class="modal-subhint err">免費帳號沒有到期日，請先用「改方案」升成 Plus 或 Pro，才能延長天數。</div>
        </div>`;
        return;
      }
      panel.innerHTML=`<div class="modal-subpanel"><div class="modal-subtitle">延長「${esc(nm)}」的訂閱天數</div><div class="modal-subhint" id="acctActionHint">讀取目前到期日…</div></div>`;
      loadExtendPreview(a);
    } else if(mode==="testflag"){
      const willMark=!a.isTestAccount;
      panel.innerHTML=`<div class="modal-subpanel">
        <div class="modal-subtitle">${willMark?"標記":"取消標記"}「${esc(nm)}」為測試帳號</div>
        <div class="kpi-sub" style="margin-bottom:10px">標記後這個帳號預設會從用戶名冊與營運數據（北極星、活躍人數、訂閱指標等）中隱藏／排除，不影響帳號本身的方案、分鐘或聊天資料，也可以隨時取消標記。</div>
        <div class="modal-subactions"><button type="button" class="btn-ghost btn-sm" data-cancel-action>取消</button><button type="button" class="btn-sm" id="testFlagSubmitBtn">${willMark?"確認標記":"確認取消標記"}</button></div>
        <div class="modal-subhint" id="acctActionHint" role="status" aria-live="polite"></div>
      </div>`;
      panel.querySelector("[data-cancel-action]")?.addEventListener("click",closeAcctActionPanel);
      panel.querySelector("#testFlagSubmitBtn")?.addEventListener("click",()=>submitSetTestFlag(a,willMark));
    } else if(mode==="delete"){
      // 永久刪除（2026-07-29 補）：只對已標記測試的帳號開放（後端也再擋一次）。
      // 除了勾選標記這道閘，這裡再要求手打「刪除」兩個字——不可逆的動作不給一鍵誤觸。
      panel.innerHTML=`<div class="modal-subpanel">
        <div class="modal-subtitle">永久刪除測試帳號「${esc(nm)}」</div>
        <div class="kpi-sub" style="margin-bottom:10px">會一併刪掉這個帳號的家庭圈、個人資料、分鐘錢包、聊天摘要與登入身分，<b>刪掉就回不來</b>。只有已標記為測試的帳號刪得掉；真實用戶要刪帳號請走 App 內的帳號刪除或隱私請求。</div>
        <label class="del-confirm"><input type="checkbox" id="deleteConfirmChk"> 我知道刪掉就回不來了</label>
        <div class="modal-subactions"><button type="button" class="btn-ghost btn-sm" data-cancel-action>取消</button><button type="button" class="btn-sm danger" id="deleteSubmitBtn">永久刪除</button></div>
        <div class="modal-subhint" id="acctActionHint" role="status" aria-live="polite"></div>
      </div>`;
      panel.querySelector("[data-cancel-action]")?.addEventListener("click",closeAcctActionPanel);
      panel.querySelector("#deleteSubmitBtn")?.addEventListener("click",()=>submitDeleteAccount(a));
    }
  }

  async function submitDeleteAccount(a){
    const nm=acctPersonName(a,"帳號");
    const hint=$("acctActionHint");
    // 勾選框而不是「打特定字確認」：後台有四個語系，要人打中文字在英日西介面下根本按不下去
    // （守門測試也會擋含中文的譯文）。勾選一樣有摩擦、但不綁語言。
    if(!$("deleteConfirmChk")?.checked){ if(hint){ hint.textContent="請先勾選確認"; hint.className="modal-subhint err"; } return; }
    if(!a.isTestAccount){ if(hint){ hint.textContent="這個帳號沒有標記為測試帳號，不能從後台刪除"; hint.className="modal-subhint err"; } return; }
    if(!window.confirm("要永久刪除測試帳號「"+nm+"」嗎？\n\n這個動作無法復原。")) return;
    const btn=$("deleteSubmitBtn"); if(btn) btn.disabled=true;
    if(hint){ hint.textContent="刪除中…"; hint.className="modal-subhint"; }
    try{
      const res=await postAdmin(state.base,state.token,"/admin/accounts/delete",{accountId:a.accountId});
      // 登入身分刪不掉時後端會回 cleanupRequired，老實講出來，不要顯示成完全乾淨。
      if(res&&res.cleanupRequired){
        if(hint){ hint.textContent="帳號已刪除，但登入身分沒清乾淨，請工程師確認"; hint.className="modal-subhint err"; }
      }else if(hint){ hint.textContent="已永久刪除"; hint.className="modal-subhint ok"; }
      await refreshData();
      if(!res||!res.cleanupRequired){ const mo=$("acctModal"); if(mo){ mo.hidden=true; const layout=document.querySelector(".layout"); if(layout)layout.inert=false; } }
    }catch(e){
      if(hint){ hint.textContent=explainErr(e&&e.message); hint.className="modal-subhint err"; }
    }finally{ if(btn) btn.disabled=false; }
  }

  async function submitGrantCredits(a){
    const nm=acctPersonName(a,"用戶");
    const hint=$("acctActionHint");
    const raw=($("grantAmount")?.value||"").trim();
    const amount=Number(raw);
    const reason=($("grantReason")?.value||"").trim();
    if(!raw||!Number.isFinite(amount)||amount<=0){ if(hint){ hint.textContent="請輸入 1～2000 的分鐘數"; hint.className="modal-subhint err"; } return; }
    if(amount>2000){ if(hint){ hint.textContent="單次最多發 2000 分鐘，請分批發送"; hint.className="modal-subhint err"; } return; }
    const msg="要幫「"+nm+"」加 "+amount+" 分鐘嗎？\n原因："+(reason||"（未填）")+"\n\n確定送出後無法收回，請再次確認。";
    if(!window.confirm(msg)) return;
    const btn=$("grantSubmitBtn"); if(btn) btn.disabled=true;
    if(hint){ hint.textContent="送出中…"; hint.className="modal-subhint"; }
    try{
      const res=await postAdmin(state.base,state.token,"/admin/credits/grant",{accountId:a.accountId,amount:amount,reason:reason});
      const total=(res.walletSummary||{}).total;
      if(hint){ hint.textContent="已發送 "+amount+" 分鐘，最新剩餘："+(total==null?"–":n(total))+" 分鐘"; hint.className="modal-subhint ok"; }
      await refreshData();
      const list=(D().accounts||{}).accounts||[];
      const idx=list.findIndex((x)=>x.accountId===a.accountId);
      if(idx>-1) openAcctDetail(idx);
    }catch(e){
      if(hint){ hint.textContent=explainErr(e&&e.message); hint.className="modal-subhint err"; }
    }finally{ if(btn) btn.disabled=false; }
  }

  async function submitSetPlan(a){
    const nm=acctPersonName(a,"用戶");
    const hint=$("acctActionHint");
    const plan=$("planSelect")?.value||"free";
    const planTxt={pro:"Pro",plus:"Plus",free:"免費"}[plan]||plan;
    const curTxt={pro:"Pro",plus:"Plus",free:"免費"}[a.plan||"free"]||"免費";
    if(plan===(a.plan||"free")){ if(hint){ hint.textContent="跟目前方案一樣，沒有要改的"; hint.className="modal-subhint"; } return; }
    const msg="要把「"+nm+"」的方案從 "+curTxt+" 改成 "+planTxt+" 嗎？\n\n確定送出後立即生效，請再次確認。";
    if(!window.confirm(msg)) return;
    const btn=$("planSubmitBtn"); if(btn) btn.disabled=true;
    if(hint){ hint.textContent="送出中…"; hint.className="modal-subhint"; }
    try{
      await postAdmin(state.base,state.token,"/admin/subscription/set-plan",{accountId:a.accountId,plan:plan});
      if(hint){ hint.textContent="已更新為 "+planTxt; hint.className="modal-subhint ok"; }
      await refreshData();
      const list=(D().accounts||{}).accounts||[];
      const idx=list.findIndex((x)=>x.accountId===a.accountId);
      if(idx>-1) openAcctDetail(idx);
    }catch(e){
      if(hint){ hint.textContent=explainErr(e&&e.message); hint.className="modal-subhint err"; }
    }finally{ if(btn) btn.disabled=false; }
  }

  // 延長訂閱天數（2026-07-21 補）：先打 dryRun 拿目前到期日／是否符合資格，
  // 再讓操作的人邊打天數邊看「延長後到期日」預覽，最後才是真正送出。
  async function loadExtendPreview(a){
    const panel=$("acctActionPanel");
    try{
      const info=await postAdmin(state.base,state.token,"/admin/subscription/extend-days",{accountId:a.accountId,dryRun:true});
      renderExtendForm(a,info);
    }catch(e){
      if(panel) panel.innerHTML=`<div class="modal-subpanel"><div class="modal-subtitle">延長「${esc(acctPersonName(a,"用戶"))}」的訂閱天數</div><div class="modal-subhint err">${esc(explainErr(e&&e.message))}</div></div>`;
    }
  }

  function renderExtendForm(a,info){
    const panel=$("acctActionPanel"); if(!panel) return;
    const nm=acctPersonName(a,"用戶");
    if(!info||!info.ok){
      const code=(info&&info.error&&info.error.code)||"";
      const msg=code==="plan_not_eligible_for_extension"?"免費帳號沒有到期日，請先用「改方案」升成 Plus 或 Pro，才能延長天數。":explainErr(code);
      panel.innerHTML=`<div class="modal-subpanel"><div class="modal-subtitle">延長「${esc(nm)}」的訂閱天數</div><div class="modal-subhint err">${esc(msg)}</div></div>`;
      return;
    }
    const planTxt={pro:"Pro",plus:"Plus"}[info.activePlan]||info.activePlan;
    const baseline=info.wasLapsedOrMissing?"今天（目前沒有到期日或已過期）":fmtTime(info.previousExpiresAt);
    const appleNote=info.appleManagedSubscription?`<div class="modal-subhint" style="margin-bottom:6px">這是真實 Apple 訂閱，下次蘋果同步（自動續訂或重新驗證）時到期日會被蘋果的值覆蓋，這次延長屆時可能不會保留。</div>`:"";
    panel.innerHTML=`<div class="modal-subpanel">
      <div class="modal-subtitle">延長「${esc(nm)}」的訂閱天數（目前方案：${esc(planTxt)}）</div>
      <div class="kpi-sub" style="margin-bottom:10px">目前到期基準：${esc(baseline)}${info.appleManagedSubscription?' <span class="pill warn">真實 Apple 訂閱</span>':""}</div>
      ${appleNote}
      <label class="field"><span>延長天數（1～365）</span><input type="number" id="extendDays" min="1" max="365" step="1" placeholder="例如 30"></label>
      <label class="field"><span>原因（會記錄在稽核紀錄，選填）</span><input type="text" id="extendReason" placeholder="例如：客訴補償／行銷體驗" maxlength="120"></label>
      <div class="kpi-sub" id="extendPreviewLine"></div>
      <div class="modal-subactions"><button type="button" class="btn-ghost btn-sm" data-cancel-action>取消</button><button type="button" class="btn-sm" id="extendSubmitBtn">確認延長</button></div>
      <div class="modal-subhint" id="acctActionHint" role="status" aria-live="polite"></div>
    </div>`;
    panel.querySelector("[data-cancel-action]")?.addEventListener("click",closeAcctActionPanel);
    const baseMs=info.wasLapsedOrMissing?Date.now():new Date(info.previousExpiresAt).getTime();
    const updatePreview=()=>{
      const d=Number($("extendDays")?.value||0);
      const line=$("extendPreviewLine");
      if(!line) return;
      if(!d||d<=0){ line.textContent=""; return; }
      line.textContent="延長後到期日約："+fmtTime(new Date(baseMs+d*86400000).toISOString());
    };
    $("extendDays")?.addEventListener("input",updatePreview);
    panel.querySelector("#extendSubmitBtn")?.addEventListener("click",()=>submitExtendDays(a,info));
  }

  async function submitExtendDays(a,info){
    const nm=acctPersonName(a,"用戶");
    const hint=$("acctActionHint");
    const raw=($("extendDays")?.value||"").trim();
    const days=Number(raw);
    const reason=($("extendReason")?.value||"").trim();
    if(!raw||!Number.isFinite(days)||days<=0){ if(hint){ hint.textContent="請輸入 1～365 的天數"; hint.className="modal-subhint err"; } return; }
    if(days>365){ if(hint){ hint.textContent="單次最多延長 365 天，請分批操作"; hint.className="modal-subhint err"; } return; }
    const baseMs=info.wasLapsedOrMissing?Date.now():new Date(info.previousExpiresAt).getTime();
    const newDate=new Date(baseMs+days*86400000);
    const appleNote=info.appleManagedSubscription?"\n\n注意：這是真實 Apple 訂閱，下次蘋果同步可能覆蓋這次延長。":"";
    const msg="要把「"+nm+"」的訂閱延長 "+days+" 天嗎？\n"+(info.wasLapsedOrMissing?"目前沒有到期日或已過期，從今天起算":"目前到期日："+fmtTime(info.previousExpiresAt))+" → 延長後約："+fmtTime(newDate.toISOString())+appleNote+"\n\n確定送出後立即生效，請再次確認。";
    if(!window.confirm(msg)) return;
    const btn=$("extendSubmitBtn"); if(btn) btn.disabled=true;
    if(hint){ hint.textContent="送出中…"; hint.className="modal-subhint"; }
    try{
      const res=await postAdmin(state.base,state.token,"/admin/subscription/extend-days",{accountId:a.accountId,days:days,reason:reason});
      if(hint){ hint.textContent="已延長，新到期日："+fmtTime(res.newExpiresAt); hint.className="modal-subhint ok"; }
      await refreshData();
      const list=(D().accounts||{}).accounts||[];
      const idx=list.findIndex((x)=>x.accountId===a.accountId);
      if(idx>-1) openAcctDetail(idx);
    }catch(e){
      if(hint){ hint.textContent=explainErr(e&&e.message); hint.className="modal-subhint err"; }
    }finally{ if(btn) btn.disabled=false; }
  }

  // 測試帳號人工標記（2026-07-21 補）：只改「名冊隱藏／分析排除」判準，不動帳務資料。
  async function submitSetTestFlag(a,willMark){
    const nm=acctPersonName(a,"用戶");
    const hint=$("acctActionHint");
    const msg=willMark
      ? "要把「"+nm+"」標記為測試帳號嗎？標記後預設會從用戶名冊與營運數據中隱藏，不影響帳號本身的方案、分鐘或聊天資料。"
      : "要取消「"+nm+"」的測試帳號標記嗎？取消後會恢復顯示在名冊與數據中。";
    if(!window.confirm(msg)) return;
    const btn=$("testFlagSubmitBtn"); if(btn) btn.disabled=true;
    if(hint){ hint.textContent="送出中…"; hint.className="modal-subhint"; }
    try{
      await postAdmin(state.base,state.token,"/admin/accounts/set-test-flag",{accountId:a.accountId,isTestAccount:willMark});
      a.isTestAccount=willMark;
      if(hint){ hint.textContent=willMark?"已標記為測試帳號":"已取消測試帳號標記"; hint.className="modal-subhint ok"; }
      toggleShowTestAccounts(!!state.tabs.showTestAccounts);
    }catch(e){
      if(hint){ hint.textContent=explainErr(e&&e.message); hint.className="modal-subhint err"; }
    }finally{ if(btn) btn.disabled=false; }
  }

  // 「顯示測試帳號」開關：只重打 /admin/accounts（帶 includeTest），不用整頁 refreshData，
  // 失敗就悄悄退回原狀態，不打斷正在看的畫面。
  async function toggleShowTestAccounts(show){
    const previous=!!state.tabs.showTestAccounts;
    state.tabs.showTestAccounts=!!show;
    const token=state.token||readAdminToken(), base=state.base||initialBaseUrl();
    try{
      const res=await postAdmin(base,token,"/admin/accounts",{limit:50,includeTest:!!show});
      state.data=state.data||{};
      state.data.accounts=res;
      if(state.page==="users") renderPage("users");
    }catch(e){
      state.tabs.showTestAccounts=previous;
    }
  }

  // ══════════ 設定頁 ══════════
  // 訂閱試算（規劃計算機）——原本埋在「連線設定」頁，2026-07-20 併入「訂閱與分鐘」頁
  function assumeCardHTML(){
    const a=loadAssume();
    return `
    ${card("訂閱試算（規劃工具·不是真數字）", "填你的預期值，即時算 LTV／CAC／回本。這是規劃用的計算機，不是後台的真實數據。", `
      <div class="assume-grid">
        <label class="field"><span>Plus 月費 (NT$)</span><input type="number" id="aPlusPrice" value="${a.plusPrice}"></label>
        <label class="field"><span>Pro 月費 (NT$)</span><input type="number" id="aProPrice" value="${a.proPrice}"></label>
        <label class="field"><span>目前 Plus 訂閱數</span><input type="number" id="aPlusCount" value="${a.plusCount}"></label>
        <label class="field"><span>目前 Pro 訂閱數</span><input type="number" id="aProCount" value="${a.proCount}"></label>
        <label class="field"><span>本月新增付費</span><input type="number" id="aNewPaid" value="${a.newPaid}"></label>
        <label class="field"><span>當月行銷花費 (NT$)</span><input type="number" id="aMarketing" value="${a.marketing}"></label>
        <label class="field"><span>預估平均訂閱月數</span><input type="number" id="aLifeMonths" value="${a.lifeMonths}"></label>
      </div>
      <div id="assumeOut" class="kpi-sub" style="margin-top:12px"></div>
    `)}`;
  }

  // ══════════ 連線 ══════════
  // 2026-07-30 修：原本優先用瀏覽器記著的「上次連過的網址」，於是會出現
  // 「打開的是雲端後台、資料卻去連本機或別台」的錯配——畫面看起來正常，數字卻是另一台的，
  // 而且左下角的環境標記跟著錯，非常難查（Edward 就是這樣看到舊版）。
  // 規則改成：頁面自己在雲端 → 一律連同源；只有本機開發才吃記住的網址。
  function initialBaseUrl(){
    const onCloud=location.protocol.startsWith("http")&&!/^(localhost|127\.0\.0\.1|\[?::1\]?)$/i.test(location.hostname);
    if(onCloud) return location.origin;
    const s=storageGet(localStorage,ADMIN_BASE_KEY); if(s) return s;
    if(location.protocol.startsWith("http")) return location.origin;
    return DEFAULT_LOCAL_API; }
  function envLabelFor(u){ if(/admin\.munea\.net/.test(u))return "正式後台"; if(/munea-brain-staging/.test(u))return "雲端試營運"; if(/127\.0\.0\.1|localhost/.test(u))return "這台電腦（本機）"; if(/run\.app/.test(u))return "雲端伺服器"; return u.replace(/^https?:\/\//,"")||"–"; }
  // 開錯台防呆：頁面在測試機時頂部掛一條明顯橫幅。兩台的網址只差一個字（brain 與 brain-staging），
  // 左下角那行小字不夠醒目——Edward 花了三輪才發現自己看的是測試機。
  function envBannerHTML(){
    const host=location.hostname;
    if(/munea-brain-staging/.test(host)) return `<div class="env-banner" role="status">這裡是<b>測試機</b>——數字不是正式營運資料。要看正式後台請改開 <code data-i18n-skip>munea-brain-491603544409.asia-east1.run.app</code></div>`;
    if(/^(localhost|127\.0\.0\.1)/.test(host)) return `<div class="env-banner" role="status">這裡是<b>本機預覽</b>——資料不是正式營運資料。</div>`;
    return ""; }
  function setStatus(t,k){
    const sp=$("statusPill"); if(sp){ sp.textContent=t; sp.className="status-pill"+(k?" "+k:""); }
    const r=$("envRole"); if(r) r.textContent=state.connected?envLabelFor(state.base||initialBaseUrl()):(t||"");
    const out=$("logoutBtn"); if(out) out.hidden=!state.connected;
  }
  function setBusy(on){
    state.loading=!!on;
    const root=$("pageRoot"); if(root) root.setAttribute("aria-busy",on?"true":"false");
    const refresh=$("refreshBtn"); if(refresh) refresh.disabled=!!on;
  }

  async function timedFetch(url,options){
    const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),REQUEST_TIMEOUT_MS);
    try{ return await fetch(url,Object.assign({},options||{},{signal:controller.signal})); }
    catch(e){ if(e&&e.name==="AbortError") throw new Error("request_timeout"); throw e; }
    finally{ clearTimeout(timer); }
  }
  async function postAdmin(base, token, path, body){
    const safeBase=normalizeAdminBaseUrl(base);
    const res=await timedFetch(safeBase+path,{method:"POST",headers:requestHeaders({"Content-Type":"application/json; charset=utf-8","X-Munea-Admin-Token":token}),body:JSON.stringify(body||{})});
    const txt=await res.text(); let p={}; try{ p=txt?JSON.parse(txt):{}; }catch(e){ p={ok:false,error:{code:"invalid_json"}}; }
    if(!res.ok||p.ok===false){ const code=typeof p.error==="string"?p.error:(p.error&&p.error.code); const err=new Error(code||("http_"+res.status)); err.payload=p; throw err; }
    return p;
  }
  function explainErr(m){ m=String(m||""); if(/invalid_admin_token/.test(m))return "通行碼已失效或不正確"; if(/admin_token_not_configured/.test(m))return "伺服器還沒設通行碼"; if(/invalid_admin_url/.test(m))return "伺服器網址格式不正確"; if(/insecure_admin_url/.test(m))return "遠端伺服器必須使用 HTTPS"; if(/untrusted_admin_host/.test(m))return "這個伺服器不在後台允許清單內"; if(/request_timeout/.test(m))return "伺服器超過 15 秒沒有回應"; if(/invalid_json/.test(m))return "伺服器回應格式異常"; if(/http_40[13]/.test(m))return "被大門擋住（權限／通行碼）"; if(/account_id_required/.test(m))return "沒有選到帳號"; if(/invalid_credit_amount/.test(m))return "分鐘數格式不正確"; if(/amount_exceeds_admin_limit/.test(m))return "單次最多發 2000 分鐘，請分批發送"; if(/account_not_found/.test(m))return "查無此帳號"; if(/invalid_plan/.test(m))return "方案代碼不正確"; if(/plan_not_eligible_for_extension/.test(m))return "免費帳號沒有到期日，請先改方案"; if(/invalid_days/.test(m))return "天數格式不正確"; if(/days_out_of_range/.test(m))return "單次最多延長 365 天，請分批操作"; if(/days_required/.test(m))return "請輸入延長天數"; if(/account_deletion_requires_test_flag/.test(m))return "只有標記為測試的帳號才能從後台刪除"; if(/account_deletion_not_configured/.test(m))return "這台伺服器沒接上資料庫，不能刪帳號"; if(/account_deletion_failed/.test(m))return "刪除沒有成功，請看系統操作紀錄"; if(/Failed to fetch|NetworkError|load failed/i.test(m))return "連不到伺服器"; return "服務暫時異常（"+m.slice(0,80)+"）"; }

  // 抓所有真資料（登入成功、貼通行碼、開頁自動連線 三處共用）
  // 整批重讀時，每支接口該帶什麼參數。名冊要看當下「顯示測試帳號」開著沒有。
  function endpointParams(key,fresh){
    const base=EP_LIST[key][1]||{};
    const params=key==="accounts"?Object.assign({},base,{includeTest:!!(state.tabs||{}).showTestAccounts}):Object.assign({},base);
    if(fresh) params.fresh=true; // 按「重新整理」＝要伺服器現算，不拿 60 秒內的快取
    return params;
  }

  // keys 沒給＝「現在這一頁要的＋側欄紅點要的＋已經載過的」；opts.fresh＝叫伺服器現算
  async function loadAll(base, token, keys, opts){
    const safeBase=normalizeAdminBaseUrl(base);
    const wanted=Array.isArray(keys)&&keys.length?keys:pageDataKeys(state.page).concat(Object.keys(state.data||{}));
    keys=Array.from(new Set(wanted)).filter((k)=>EP_LIST[k]);
    const fresh=!!(opts&&opts.fresh);
    state.base=safeBase; state.token=token; setBusy(true);
    try{
      // 「顯示測試帳號」的開關要跟著整批重讀走。少帶這個參數，任何一次 refreshData()
      // 都會把名冊換成隱藏測試帳號的版本——正在看的那戶會從清單裡消失，
      // 於是改完方案／發完點數之後找不到它、彈窗停在舊數字上（2026-07-30 Edward 抓到）。
      const rs=await Promise.allSettled(keys.map((k)=>postAdmin(safeBase,token,EP_LIST[k][0],endpointParams(k,fresh))));
      // 併進既有資料：這次沒抓的頁保留原樣；這次抓的，成功就換新、失敗就拿掉＋記錯
      const data=Object.assign({},state.data||{}),errors=Object.assign({},state.errors||{});
      delete errors.connection;
      rs.forEach((r,i)=>{
        if(r.status==="fulfilled"){
          const payload=r.value||{};
          payload.meta=normalizeDataMeta(payload,keys[i]);
          data[keys[i]]=payload; delete errors[keys[i]];
        }else{ errors[keys[i]]=(r.reason&&r.reason.message)||"fail"; delete data[keys[i]]; }
      });
      state.data=data; state.errors=errors; state.connected=Object.keys(data).length>0;
      const errValues=Object.values(errors);
      if(!state.connected&&errValues.length&&errValues.every(isAuthError)){ clearAdminToken(); state.token=""; }
      if($("rawOut")) $("rawOut").textContent=JSON.stringify({data,errors},null,2);
      if($("lastUpdated")){
        const q=dataQualitySummary();
        $("lastUpdated").textContent=state.connected?(q.dataAsOf?`資料更新到 ${fmtTime(q.dataAsOf)}`:`剛剛抓的（${fmtTime(new Date().toISOString())}）`):"";
      }
      renderSide(); renderPage(state.page);
      return { ok: state.connected, failed: errValues.length, total: keys.length, firstErr: errValues[0] };
    }finally{ setBusy(false); }
  }

  // 切頁時：這一頁要的資料還沒載過（也不在路上）才去抓；抓完 loadAll 會自己重畫目前這一頁
  const inflightKeys=new Set();
  async function ensurePageData(id){
    const need=pageDataKeys(id).filter((k)=>EP_LIST[k]&&!(state.data&&state.data[k])&&!inflightKeys.has(k));
    if(!need.length) return;
    const token=state.token||readAdminToken(),base=state.base||initialBaseUrl();
    if(!token) return;
    need.forEach((k)=>inflightKeys.add(k));
    try{ await loadAll(base,token,need); }
    catch(e){
      // 連 fetch 都沒發出去（例如網址不合法）：記成錯誤讓畫面顯示，不要卡在「讀取中」
      const msg=(e&&e.message)||"fail"; state.errors=state.errors||{}; need.forEach((k)=>{ state.errors[k]=msg; });
      renderPage(state.page);
    }
    finally{ need.forEach((k)=>inflightKeys.delete(k)); }
  }

  async function refreshData(){
    const token=state.token||readAdminToken(),base=state.base||initialBaseUrl();
    if(!token){ state.connected=false; setStatus("需要重新登入","error"); showLoginGate(); return; }
    setStatus("讀取中…","");
    try{
      const r=await loadAll(base,token,null,{fresh:true});
      if(r.failed===0) setStatus("已連線","ok");
      else if(r.failed===r.total){
        if(!state.token){ setStatus("需要重新登入","error"); showLoginGate(); } // 鑰匙真的不對（loadAll 已清掉）
        else setStatus("連不到伺服器","error"); // 只是連不上、登入還在——不要把人請回登入畫面
      }
      else setStatus("有 "+r.failed+" 區讀不到","warn");
    }catch(e){ setStatus("連線失敗","error"); state.errors={connection:(e&&e.message)||"fail"}; renderPage(state.page); }
  }

  // ══════════ 登入門（帳密 → 換後台通行碼） ══════════
  function loginGateHTML(){
    return `<form class="login-card" id="loginForm" aria-labelledby="loginTitle">
      <img class="login-logo" src="icons/munea-logo.png" alt="" aria-hidden="true">
      <div class="login-brand">Mu<b>nea</b><span class="login-zh">沐寧</span></div>
      <div class="login-title" id="loginTitle">營運後台</div>
      <p class="login-sub">請輸入帳號與密碼登入</p>
      <label class="login-field"><span>帳號（Email）</span><input id="loginEmail" type="email" autocomplete="username" placeholder="you@example.com" spellcheck="false"></label>
      <label class="login-field"><span>密碼</span><input id="loginPassword" type="password" autocomplete="current-password" placeholder="密碼"></label>
      <button type="submit" class="login-btn" id="loginBtn">登入</button>
      <div class="login-hint" id="loginHint" role="status" aria-live="polite"></div>
    </form>`;
  }
  function removeLoginGate(){ const g=$("loginGate"); if(g) g.remove(); const layout=document.querySelector(".layout"); if(layout){ layout.inert=false; layout.removeAttribute("aria-hidden"); } }
  function showLoginGate(){
    if($("loginGate")) return;
    const layout=document.querySelector(".layout"); if(layout){ layout.inert=true; layout.setAttribute("aria-hidden","true"); }
    const g=document.createElement("div"); g.id="loginGate"; g.className="login-gate"; g.setAttribute("role","dialog"); g.setAttribute("aria-modal","true"); g.innerHTML=loginGateHTML();
    document.body.appendChild(g);
    $("loginForm")?.addEventListener("submit",(e)=>{ e.preventDefault(); doLogin(); });
    setTimeout(()=>$("loginEmail")?.focus(),50);
  }
  async function doLogin(){
    const email=($("loginEmail")?.value||"").trim();
    const password=($("loginPassword")?.value||"");
    const hint=$("loginHint");
    if(!email||!password){ if(hint){ hint.textContent="請輸入帳號和密碼"; hint.className="login-hint err"; } return; }
    if(hint){ hint.textContent="登入中…"; hint.className="login-hint"; }
    if($("loginBtn")) $("loginBtn").disabled=true;
    let base;
    try{
      base=normalizeAdminBaseUrl(initialBaseUrl());
      const res=await timedFetch(base+"/admin/login",{method:"POST",headers:requestHeaders({"Content-Type":"application/json; charset=utf-8"}),body:JSON.stringify({email,password})});
      const p=await res.json().catch(()=>({}));
      if(p&&p.ok&&p.token){
        saveAdminToken(p.token);
        try{ localStorage.setItem(ADMIN_BASE_KEY,base); }catch(e){}
        state.token=p.token; state.base=base;
        removeLoginGate();
        setStatus("讀取中…","");
        renderSide(); renderPage(state.page); // 先畫殼：側欄立刻能點、頁面先說「讀取中」
        let r=await loadAll(base, p.token);
        // 2026-07-29 修：伺服器沒人用的時候會睡著，登入成功後第一批十幾個查詢常常一起逾時。
        // 舊版只要讀不到資料就 showLoginGate()，把已經登入成功的人趕回登入框重打密碼——
        // 這就是「要登入兩三次才進得去」的真正原因（第二次伺服器醒了就通）。
        // 鑰匙不對時 loadAll 會自己清掉 state.token；token 還在＝登入是好的，先自動再試一次。
        if(!r.ok && state.token){
          setStatus("伺服器喚醒中，再試一次…","warn");
          await new Promise((done)=>setTimeout(done,1500));  // 給睡著的伺服器一點起床時間再打第二輪
          r=await loadAll(base, p.token);
        }
        if(r.ok){ setStatus(r.failed?"部分資料異常":"已連線", r.failed?"warn":"ok"); }
        else if(!state.token){ setStatus("需要重新登入","error"); showLoginGate(); }
        else { setStatus("連不到伺服器","error"); showConnectionTrouble(r.firstErr); }
      } else {
        const map={too_many_attempts:"錯太多次了，先等 10 分鐘再試",invalid_credentials:"帳號或密碼不對",login_not_configured:"伺服器還沒設定登入（跟蘇菲說一聲）"};
        if(hint){ hint.textContent=map[p&&p.error]||"登入失敗，再試一次"; hint.className="login-hint err"; }
      }
    }catch(e){ if(hint){ hint.textContent=explainErr(e&&e.message); hint.className="login-hint err"; } }
    finally{ if($("loginBtn")) $("loginBtn").disabled=false; }
  }
  function logout(){
    clearAdminToken();
    state.token=""; state.data=null; state.errors={}; state.connected=false;
    if($("lastUpdated")) $("lastUpdated").textContent="";
    setStatus("已登出",""); renderSide(); show(); showLoginGate();
  }

  // ══════════ 訂閱試算（計算機·設定頁） ══════════
  const ASSUME_DEF={plusPrice:599,proPrice:1199,plusCount:0,proCount:0,newPaid:0,marketing:0,lifeMonths:12};
  function loadAssume(){ try{ return {...ASSUME_DEF, ...JSON.parse(localStorage.getItem(ASSUME_KEY)||"{}")}; }catch(e){ return {...ASSUME_DEF}; } }
  function calcAssume(){
    const g=(id)=>Number($(id)?.value)||0;
    const a={plusPrice:g("aPlusPrice"),proPrice:g("aProPrice"),plusCount:g("aPlusCount"),proCount:g("aProCount"),newPaid:g("aNewPaid"),marketing:g("aMarketing"),lifeMonths:Math.max(1,g("aLifeMonths"))};
    localStorage.setItem(ASSUME_KEY,JSON.stringify(a));
    const paid=a.plusCount+a.proCount, mrr=a.plusCount*a.plusPrice+a.proCount*a.proPrice;
    const arpu=paid?mrr/paid:null, ltv=arpu!=null?arpu*a.lifeMonths:null, cac=a.newPaid?a.marketing/a.newPaid:null, ratio=(ltv!=null&&cac)?ltv/cac:null;
    const emptyCac={ "zh-TW":"填新增付費+行銷花費", en:"enter paid users + marketing spend", ja:"新規有料数と広告費を入力", es:"introduce usuarios de pago y gasto de marketing" }[ADMIN_FORMAT_LOCALE]||"填新增付費+行銷花費";
    if($("assumeOut")) $("assumeOut").innerHTML=`MRR <b>${fmtMoney(mrr)}</b> · ARPU ${arpu!=null?fmtMoney(arpu):"–"} · LTV ${ltv!=null?fmtMoney(ltv):"–"} · CAC ${cac!=null?fmtMoney(cac):emptyCac} · <b>LTV:CAC ${ratio!=null?ratio.toFixed(1)+":1"+(ratio>=3?" 🟢":ratio>=1?" 🟡":" 🔴"):"–"}</b>`;
  }

  // ══════════ 導覽 ══════════
  function renderSide(){
    const badges={ safety: state.connected?String((D().safety||{}).totals?.requiresHumanEscalation||0):"", feedback: state.connected?String(((D().feedback||{}).latest||[]).length||0):"", entOverdue: state.connected?String(entClients().filter((c)=>c.statusLight==="overdue").length||0):"", entBillingMissing: state.connected?String(entBillingSettingsMissingCount()):"" };
    $("sideNav").innerHTML=NAV.map((g)=>`<div class="nav-group"><div class="nav-group-label">${esc(g.group)}</div><div class="side-nav">${g.items.map((it)=>{
      const bv=badges[it.badge]; const b= it.badge&&bv&&bv!=="0"?`<span class="nav-badge">${esc(bv)}</span>`:"";
      return `<a href="#${it.id}" data-page="${it.id}">${icon(it.id)}<span class="nav-label">${esc(it.label)}</span>${b}</a>`;
    }).join("")}</div></div>`).join("")
      // 隱私權指向本服務自帶的 /privacy.html：munea.net 仍掛在舊 Vercel 部署、/privacy 為 404（2026-07-20 實測）
      + `<div class="side-links"><a href="/" target="_blank" rel="noopener">App 本體</a><a href="/selftest.html" target="_blank" rel="noopener">自動巡檢</a><a href="https://munea.net" target="_blank" rel="noopener">官網</a><a href="/privacy.html" target="_blank" rel="noopener">隱私權</a></div>`;
    document.querySelectorAll("#sideNav a[data-page]").forEach((a)=>{ const on=a.dataset.page===state.page; a.classList.toggle("on",on); if(on)a.setAttribute("aria-current","page"); else a.removeAttribute("aria-current"); });
    updateNavScrollHint();
  }
  // 手機抽屜「還可以往下捲」底部漸層提示：15 個項目常比視窗高，捲到底就自動收起提示
  // （不是修 bug——項目本來就都在、可捲動——只是加視覺線索，不然使用者會以為選單只有這些）
  function updateNavScrollHint(){
    const nav=$("sideNav"), hint=$("navScrollHint");
    if(!nav||!hint) return;
    const canScrollMore = nav.scrollHeight - nav.scrollTop - nav.clientHeight > 4;
    hint.classList.toggle("show", canScrollMore);
  }
  function go(id,arg){ if(!TITLE[id]) id="overview"; state.page=id; location.hash="#"+id+(arg?":"+arg:""); }
  // 手機導覽抽屜：切頁就收起來，不必使用者自己點掉（2026-07-22 女巫 Gate2）
  function setMobileNavOpen(open){
    state.mobileNavOpen=!!open;
    const sb=document.querySelector(".sidebar"), ov=$("mobileNavOverlay"), btn=$("mobileNavBtn");
    if(sb) sb.classList.toggle("is-open", state.mobileNavOpen);
    if(ov) ov.hidden=!state.mobileNavOpen;
    if(btn) btn.setAttribute("aria-expanded", state.mobileNavOpen?"true":"false");
    document.body.classList.toggle("mobile-nav-locked", state.mobileNavOpen);
    if(state.mobileNavOpen) setTimeout(updateNavScrollHint,50); // 抽屜滑入動畫跑完後量測才準
  }
  function show(){
    setMobileNavOpen(false);
    const raw=(location.hash||"#overview").slice(1), sep=raw.indexOf(":");
    const id=sep>-1?raw.slice(0,sep):raw, arg=sep>-1?raw.slice(sep+1):"";
    state.page=TITLE[id]?id:"overview";
    if(arg) state.tabs.entClientId=arg;
    if($("crumb")) $("crumb").textContent=CRUMB[state.page]||"";
    if($("pageTitle")) $("pageTitle").textContent=TITLE[state.page]||"";
    document.querySelectorAll("#sideNav a[data-page]").forEach((a)=>{ const on=a.dataset.page===state.page; a.classList.toggle("on",on); if(on)a.setAttribute("aria-current","page"); else a.removeAttribute("aria-current"); });
    if(state.connected){ renderPage(state.page); ensurePageData(state.page); }
    else if(autoLoginInFlight){ $("pageRoot").innerHTML=`<div class="ops-notice" role="status">正在用上次的登入自動連線…</div>`; }
    else { $("pageRoot").innerHTML=""; showLoginGate(); }
  }
  function bindPageEvents(id){
    $("pageRoot").querySelectorAll("[data-goto]").forEach((b)=>b.addEventListener("click",()=>go(b.dataset.goto)));
    $("pageRoot").querySelectorAll("[data-retry]").forEach((b)=>b.addEventListener("click",refreshData));
    $("pageRoot").querySelectorAll("[data-relogin]").forEach((b)=>b.addEventListener("click",logout));
    $("pageRoot").querySelectorAll("[data-acct]").forEach((b)=>b.addEventListener("click",()=>openAcctDetail(+b.dataset.acct)));
    const us=$("userSearch"); if(us){ us.value=state.tabs.userSearch||""; us.addEventListener("input",()=>{ state.tabs.userSearch=us.value.trim(); renderPage("users"); const el=$("userSearch"); if(el){ el.focus(); el.setSelectionRange(el.value.length,el.value.length);} }); }
    $("pageRoot").querySelectorAll("[data-ufilter]").forEach((b)=>b.addEventListener("click",()=>{ state.tabs.userFilter=b.dataset.ufilter; renderPage("users"); }));
    const stc=$("showTestAccountsChk"); if(stc){ stc.addEventListener("change",()=>toggleShowTestAccounts(stc.checked)); }
    const rss=$("recordsSummarySearch"); if(rss){ rss.value=state.tabs.recordsSummarySearch||""; rss.addEventListener("input",()=>{ state.tabs.recordsSummarySearch=rss.value.trim(); renderPage("records"); const el=$("recordsSummarySearch"); if(el){ el.focus(); el.setSelectionRange(el.value.length,el.value.length);} }); }
    const ras=$("recordsAuditSearch"); if(ras){ ras.value=state.tabs.recordsAuditSearch||""; ras.addEventListener("input",()=>{ state.tabs.recordsAuditSearch=ras.value.trim(); renderPage("records"); const el=$("recordsAuditSearch"); if(el){ el.focus(); el.setSelectionRange(el.value.length,el.value.length);} }); }
    // ══ 企業客戶（B2B 席次）══
    $("pageRoot").querySelectorAll("[data-ent-view]").forEach((b)=>b.addEventListener("click",()=>{ const cid=b.dataset.entView; state.tabs.entDetail=null; go("enterpriseClientDetail",cid); loadEnterpriseClientDetail(cid); }));
    $("pageRoot").querySelectorAll("[data-ent-new-client]").forEach((b)=>b.addEventListener("click",openNewClientModal));
    $("pageRoot").querySelectorAll("[data-ent-import-open]").forEach((b)=>b.addEventListener("click",openEntImportPanel));
    // 面板自己的關閉／遮罩／表單／取消／確認匯入綁定都搬進 bindEntImportPanelEvents（面板現在掛在 body，不在 #pageRoot 裡）
    $("pageRoot").querySelectorAll("[data-ent-retry-clients]").forEach((b)=>b.addEventListener("click",()=>{ reloadEnterpriseClients(); renderPage(state.page); }));
    $("pageRoot").querySelectorAll("[data-ent-retry-invoices]").forEach((b)=>b.addEventListener("click",()=>{ reloadEnterpriseInvoices(); renderPage(state.page); }));
    $("pageRoot").querySelectorAll("[data-ent-retry-detail]").forEach((b)=>b.addEventListener("click",()=>loadEnterpriseClientDetail(b.dataset.entRetryDetail)));
    $("pageRoot").querySelectorAll("[data-ent-save-client]").forEach((b)=>b.addEventListener("click",()=>entSaveClient(b.dataset.entSaveClient)));
    $("pageRoot").querySelectorAll("[data-ent-grant]").forEach((b)=>b.addEventListener("click",()=>entGrantSeats(b.dataset.entGrant)));
    $("pageRoot").querySelectorAll("[data-ent-create-codes]").forEach((b)=>b.addEventListener("click",()=>entCreateCodes(b.dataset.entCreateCodes,false)));
    $("pageRoot").querySelectorAll("[data-ent-codes-download]").forEach((b)=>b.addEventListener("click",()=>entDownloadCodeList(b.dataset.entCodesDownload)));
    $("pageRoot").querySelectorAll("[data-ent-codes-cards]").forEach((b)=>b.addEventListener("click",()=>entDownloadCodeCards(b.dataset.entCodesCards)));
    // 剛產生完開通碼、畫面重畫之後，把「已產生 N 組」那句補回去（重畫會把原本的提示洗掉）
    { const flash=state.tabs.entCodeFlash; if(flash && flash.clientId===state.tabs.entClientId && $("entCodeNote")){ const gen=$("pageRoot").querySelector(".ent-code-gen"); if(gen) gen.open=true; entActionNote("entCodeNote", flash.html); state.tabs.entCodeFlash=null; } }
    $("pageRoot").querySelectorAll("[data-ent-download]").forEach((b)=>b.addEventListener("click",()=>entDownloadReport(b.dataset.entClient, +b.dataset.entDownload)));
    $("pageRoot").querySelectorAll("[data-ent-pay-filter]").forEach((b)=>b.addEventListener("click",()=>{ state.tabs.entPayFilter=b.dataset.entPayFilter; renderPage("enterprisePayments"); }));
    $("pageRoot").querySelectorAll("[data-ent-mark-sent]").forEach((b)=>b.addEventListener("click",()=>entMarkSent(b.dataset.entMarkSent)));
    $("pageRoot").querySelectorAll("[data-ent-pay-toggle]").forEach((b)=>b.addEventListener("click",()=>{ const idv=b.dataset.entPayToggle; state.tabs.entPayOpenId=(String(state.tabs.entPayOpenId)===String(idv))?null:idv; renderPage("enterprisePayments"); }));
    $("pageRoot").querySelectorAll("[data-ent-mark-paid]").forEach((b)=>b.addEventListener("click",()=>entMarkPaid(b.dataset.entMarkPaid)));
    $("pageRoot").querySelectorAll("[data-ent-monthly-close]").forEach((b)=>b.addEventListener("click",entRunMonthlyClose));
    $("pageRoot").querySelectorAll("[data-ent-retry-billing-settings]").forEach((b)=>b.addEventListener("click",()=>{ reloadEnterpriseBillingSettings(); renderPage(state.page); }));
    $("pageRoot").querySelectorAll("[data-ent-save-billing-settings]").forEach((b)=>b.addEventListener("click",entSaveBillingSettings));
    $("pageRoot").querySelectorAll("[data-ent-toggle-mask]").forEach((b)=>b.addEventListener("click",()=>{
      const fid=b.dataset.entToggleMask, el=$(fid); if(!el) return;
      const showing=el.type==="text";
      el.type=showing?"password":"text";
      b.textContent=showing?"顯示":"隱藏";
    }));
    if(id==="subscription"){
      ["aPlusPrice","aProPrice","aPlusCount","aProCount","aNewPaid","aMarketing","aLifeMonths"].forEach((i)=>$(i)?.addEventListener("input",calcAssume));
      calcAssume();
    }
  }

  function init(){
    if(window.MuneaVersion && $("appVer")) $("appVer").textContent="v"+window.MuneaVersion.current;
    renderSide();
    $("refreshBtn")?.addEventListener("click",()=>{ if(state.connected||state.token||readAdminToken()) refreshData(); else showLoginGate(); });
    $("logoutBtn")?.addEventListener("click",logout);
    // 手機漢堡選單：開／關／點遮罩關／點任一導覽連結就關（#sideNav 本身不會被 renderSide() 整個換掉，掛在它身上安全）
    $("mobileNavBtn")?.addEventListener("click",()=>setMobileNavOpen(!state.mobileNavOpen));
    $("mobileNavOverlay")?.addEventListener("click",()=>setMobileNavOpen(false));
    $("sideNav")?.addEventListener("click",(e)=>{ if(e.target.closest("a[data-page]")) setMobileNavOpen(false); });
    $("sideNav")?.addEventListener("scroll",updateNavScrollHint,{passive:true});
    window.addEventListener("hashchange",show);
    window.addEventListener("keydown",(e)=>{ if(e.key!=="Escape") return; if(state.tabs.entImportPanelOpen) closeEntImportPanel(); else if(state.mobileNavOpen) setMobileNavOpen(false); });
    const st=readAdminToken();
    autoLoginInFlight=!!st;
    setStatus(st?"讀取中…":"尚未連線","");
    show();
    if(!st){ showLoginGate(); return; }
    state.token=st;
    (async()=>{
      try{
        let r=await loadAll(initialBaseUrl(),st);
        // 同 doLogin：伺服器睡著時第一批查詢會一起逾時，鑰匙還在就自動再試一次，
        // 不要一開頁就丟一張「連不到伺服器」讓人自己按重新整理。
        if(!r.ok && state.token){
          setStatus("伺服器喚醒中，再試一次…","warn");
          await new Promise((done)=>setTimeout(done,1500));
          r=await loadAll(initialBaseUrl(),st);
        }
        if(r.ok){ removeLoginGate(); setStatus(r.failed?"部分資料異常":"已連線",r.failed?"warn":"ok"); return; }
        // 讀不到：分清楚是「鑰匙不對」還是「連不到伺服器」——後者請他重登也沒用
        if(!state.token){ setStatus("需要重新登入","error"); showLoginGate(); }
        else { setStatus("連不到伺服器","error"); showConnectionTrouble(r.firstErr); }
      }catch(e){
        const msg=(e&&e.message)||"";
        if(isAuthError(msg)){ clearAdminToken(); state.token=""; setStatus("需要重新登入","error"); showLoginGate(); }
        else { setStatus("連不到伺服器","error"); showConnectionTrouble(msg); }
      }finally{ autoLoginInFlight=false; }
    })();
  }
  // 連不到伺服器時：留在畫面上講清楚不是密碼問題，給一個「再試一次」，不要把人趕回登入框
  function showConnectionTrouble(err){
    const root=$("pageRoot"); if(!root) return;
    const detail=explainErr(err), extra=(detail&&detail!=="連不到伺服器")?esc(detail)+"。":"";
    root.innerHTML=`<div class="ops-notice warn" role="status"><strong>連不到伺服器</strong>${extra}這不是密碼問題，你的登入還在——稍後按右上角「重新整理」再試一次。</div>`;
    bindPageEvents(state.page);
  }
  function boot(){
    Promise.resolve(window.MuneaAdminI18n && window.MuneaAdminI18n.ready)
      .finally(init);
  }
  if(document.readyState==="loading") document.addEventListener("DOMContentLoaded",boot);
  else boot();
})();

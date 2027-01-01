(function () {
  "use strict";

  // ══════════ 選單：六個入口（2026-12-22 改版，原本左側十四頁） ══════════
  // 每個入口底下的分頁沿用舊頁的代號，舊網址（#medication、#growth…）照樣打得開。
  const NAV = [
    { id: "overview", label: "總覽", pages: [["overview", "總覽"]] },
    { id: "users", label: "用戶", pages: [["users", "用戶"]] },
    { id: "use", label: "使用", pages: [["talk", "聊聊"], ["medication", "用藥"], ["familyHealth", "家人"], ["moodTrend", "心情"], ["bondDepth", "熟悉度"]] },
    { id: "money", label: "營收", pages: [["subscription", "收入"], ["growth", "從註冊到付費"]] },
    { id: "biz", label: "企業", pages: [["enterpriseClients", "客戶"], ["enterprisePayments", "收款"], ["enterpriseBillingSettings", "開票設定"]] },
    { id: "todo", label: "待處理", pages: [["todo", "待處理"]] },
  ];
  const SECTION = Object.create(null), TITLE = Object.create(null); // 頁名來自網址：不帶內建屬性，亂打的頁名才不會被當成有這一頁
  NAV.forEach((s) => s.pages.forEach(([id, label]) => { SECTION[id] = s; TITLE[id] = label; }));
  // 不在選單上、但吃得到網址的兩頁：單一公司明細（從企業卡片進去）、系統紀錄（右上角圖示進去）
  TITLE.enterpriseClientDetail = "企業客戶明細"; SECTION.enterpriseClientDetail = NAV[4];
  TITLE.records = "系統紀錄"; SECTION.records = null;
  // 舊網址與入口代號 → 現在的分頁；用戶意見併進「待處理」，順便幫他選好那一類；安全的事只留紀錄，在「系統紀錄」
  const ALIAS = { use: "talk", money: "subscription", biz: "enterpriseClients", safety: "records", feedback: "todo" };
  const ALIAS_KIND = { feedback: "feedback" };

  const ICON_PATHS = {
    arrow: '<path d="M9 18l6-6-6-6"/>',
    close: '<path d="M6 6l12 12M18 6L6 18"/>',
  };
  function icon(id){ return `<svg class="ic" viewBox="0 0 24 24" aria-hidden="true">${ICON_PATHS[id]||""}</svg>`; }

  // ══════════ 狀態 ══════════
  const ADMIN_BASE_KEY = "munea.admin.apiBaseUrl";
  const ADMIN_TOKEN_KEY = "munea.admin.token";
  const ASSUME_KEY = "munea.admin.assumptions";
  const DEFAULT_LOCAL_API = "http://127.0.0.1:8200";
  const REQUEST_TIMEOUT_MS = 15000;
  const ADMIN_DATA_META_SCHEMA = "munea.admin-data-meta.v1";
  // 2026-10-26 Edward 拍板後台正式網址 admin.munea.net（Cloud Run 網域綁定、設定單 docs/後台網址-admin.munea.net-設定單-2026-10-26.md）
  const KNOWN_ADMIN_HOSTS = ["munea-brain-staging-491603544409.asia-east1.run.app", "admin.munea.net"];
  // 2026-12-17（資安檢測 L3）：寫死的薄門通行碼已從這個檔拿掉。後台登入是公開接口（有來源限流＋
  // 猜密碼次數上限），登入後每個請求帶的是管理憑證，雲端大門認那個。部署端仍可在載入本檔前設定
  // window.MUNEA_ADMIN_APP_KEY（沒設就是不帶）。
  const state = { data: null, errors: {}, connected: false, loading: false, page: "overview", range: 30, wantRange: 0, tabs: {}, base: "", token: "" };
  const rangeCache = {}; // 「資料:天數」→ 已經抓過的那一份，切回去不用再等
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
    costs: ["/admin/costs", {}],
  };

  // ══ 每一頁要吃哪幾份資料（2026-10-26 登入提速）══
  // 登入只抓「現在這一頁非有不可的」＋「待處理」要的；其它頁進場才抓（ensurePageData）。
  // EP_LIST 本身不動（scripts/admin-smoke.ps1 跟它有 1:1 契約測試）。
  const PAGE_DATA = {
    overview: ["usage", "subscriptionMetrics"],
    users: ["accounts"],
    talk: ["usage", "northStar", "voiceDiagnostics"],
    medication: ["medication", "accounts"],
    familyHealth: ["familyHealth", "accounts"],
    moodTrend: ["moodTrend", "accounts"],
    bondDepth: ["bondDepth", "accounts"],
    growth: ["growth", "subscriptionMetrics", "usage", "voiceDiagnostics", "accounts"],
    subscription: ["subscriptionMetrics", "accounts", "costs"],
    todo: ["feedback", "privacy", "accounts"],
    records: ["safety", "accounts", "summaries", "audit", "credits"],
  };
  // 少了這幾份就下不了結論的頁：讀失敗時整頁說「讀不到」，絕不能把讀不到畫成 0（2026-12-22 卡西法抓到）
  const MUST_HAVE = { users: ["accounts"], talk: ["usage"], medication: ["medication"], familyHealth: ["familyHealth"], moodTrend: ["moodTrend"], bondDepth: ["bondDepth"],
    growth: ["growth", "subscriptionMetrics", "usage", "accounts"], subscription: ["subscriptionMetrics", "accounts"] };
  const LATER_DATA = { overview: ["growth"], subscription: ["growth"] }; // 比較慢的那格晚點再補，不要讓整頁等它
  const TODO_DATA = ["feedback", "privacy"]; // 「待處理」的數字要的
  function pageDataKeys(id){ return (PAGE_DATA[id]||[]).concat(TODO_DATA); }
  // 跟著「看多久」走的資料；usage 一律抓 90 天，切 7／30／90 天在畫面上切就好，也才比得出前一段
  const RANGES = [7, 30, 90];
  const RANGED = ["northStar", "subscriptionMetrics", "medication", "familyHealth", "moodTrend", "bondDepth", "growth", "voiceDiagnostics"];

  const ADMIN_FORMAT_LOCALE = (window.MuneaAdminI18n && window.MuneaAdminI18n.current()) || "zh-TW";
  const ADMIN_FORMAT_TIME_ZONE = String(window.MUNEA_ADMIN_TIME_ZONE || Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC");
  const calmMotion = window.matchMedia ? window.matchMedia("(prefers-reduced-motion: reduce)") : { matches: false };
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
  function runtimeAppKey(){ return String(window.MUNEA_ADMIN_APP_KEY||"").trim(); }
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
  function fmtTime(v){ if(!v)return "–"; const d=new Date(v); if(isNaN(d))return String(v); try{ return new Intl.DateTimeFormat(ADMIN_FORMAT_LOCALE,{timeZone:ADMIN_FORMAT_TIME_ZONE,month:"numeric",day:"numeric",hour:"2-digit",minute:"2-digit",hour12:false}).format(d);}catch(e){return String(v);} }
  function fmtDay(v){ const d=new Date(v||""); return isNaN(d)?"–":new Intl.DateTimeFormat(ADMIN_FORMAT_LOCALE,{timeZone:"Asia/Taipei",month:"numeric",day:"numeric"}).format(d); }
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
  function card(title, note, body, headRight){
    return `<section class="card"><div class="card-head"><div><h2>${esc(title)}</h2>${note?`<div class="card-note">${esc(note)}</div>`:""}</div>${headRight||""}</div>${body}</section>`;
  }
  function principle(text){ return `<div class="foot-note">${text.indexOf("<")>-1?text:esc(text)}</div>`; }
  function emptyBox(text){ return `<p class="empty-note">${esc(text)}</p>`; }
  // 讀取中：幾塊會呼吸的灰，文字留給螢幕閱讀器（翻譯照樣翻得到）
  function skeletonBox(text){ return `<div class="skeleton-box" role="status" aria-live="polite"><span class="sr-only">${esc(text)}</span><i></i><i></i><i></i></div>`; }
  function skeletonPage(text){ return `<div class="skeleton-page" role="status" aria-live="polite"><p class="sub">${esc(text)}</p><div class="grid"><i class="c6"></i><i class="c3"></i><i class="c3"></i><i class="c4"></i><i class="c4"></i><i class="c4"></i></div></div>`; }
  // 頁首先講結論：第一句黑、第二句灰。兩句各自一個節點，翻譯才對得到。
  function head(lines, right){
    return `<div class="head"><h1 aria-live="polite"><span id="h1a">${esc(lines[0])}</span><span class="h1b" id="h1b">${esc(lines[1]||"")}</span></h1>${right?`<div class="scrollx">${right}</div>`:""}</div>`;
  }
  function seg(id, items, on, label){
    return `<div class="pillbar small" id="${id}" role="group" aria-label="${esc(label)}"><span class="cap" aria-hidden="true"></span>${items.map(([v,t])=>`<button type="button" data-seg="${id}" data-v="${esc(v)}" aria-pressed="${String(v)===String(on)}">${esc(t)}</button>`).join("")}</div>`;
  }
  function rangeSeg(){ return seg("rangeSeg", RANGES.map((r)=>[r,`${r} 天`]), state.wantRange||state.range, "看多久"); }
  function sectionTabs(id){
    const s=SECTION[id]; if(!s||s.pages.length<2) return "";
    const on=id==="enterpriseClientDetail"?"enterpriseClients":id;
    return `<div class="scrollx subnav"><nav class="pillbar small" id="tabs-${s.id}" aria-label="${esc(s.label)}"><span class="cap" aria-hidden="true"></span>${s.pages.map(([v,t])=>`<a href="#${v}"${v===on?' aria-current="page"':""}>${esc(t)}</a>`).join("")}</nav></div>`;
  }
  // 一排不搶戲的數字：名稱、值、一句說明
  function facts(items, cls){
    return `<section class="card facts ${cls||"c12"}">${items.filter(Boolean).map((k)=>`<div><span class="sub">${esc(k.label)}</span><b class="fact"><span>${esc(k.value)}</span>${k.unit?`<small>${esc(k.unit)}</small>`:""}</b>${k.sub?`<span class="sub small">${esc(k.sub)}</span>`:""}</div>`).join("")}</section>`;
  }
  // 橫條：rows＝[名稱, 數字, 說明?]；比例跟最大的那條比
  function meters(rows, unit){
    const max=Math.max(1,...rows.map((r)=>Number(r[1])||0));
    return `<div class="meters">${rows.map(([t,v,note])=>`<div><div class="t"><span>${esc(t)}</span><span class="nowrap"><span>${n(v)}</span> <span>${esc(unit)}</span></span></div><div class="meter"><i style="width:${(Number(v)||0)/max*100}%"></i></div>${note?`<span class="sub small">${esc(note)}</span>`:""}</div>`).join("")}</div>`;
  }
  function ring(v, tone, label){
    if(v==null) return emptyBox("有資料以後，這裡會出現比例。");
    const C=2*Math.PI*78, p=Math.max(0,Math.min(1,Number(v)));
    return `<svg class="ring" viewBox="0 0 200 200" role="img" aria-label="${esc(label)} ${pct(p)}"><circle cx="100" cy="100" r="78" stroke="var(--mute)"/>${p>0?`<circle cx="100" cy="100" r="78" stroke="var(--${tone}-d)" stroke-linecap="round" stroke-dasharray="${C*p} ${C}" transform="rotate(-90 100 100)"/>`:""}<text x="100" y="114" text-anchor="middle">${pct(p)}</text></svg>`;
  }

  // ══════════ 每天一根的長條 ══════════
  // 一頁共用一組日期（board）：指到哪一天，這頁所有長條、數字、頁首那句話一起換成那一天。
  const DAY_MS = 86400000;
  let board = { dates: [], series: {} }, hoverDay = null, hoverBars = null;
  function boardToday(){
    return usage().today || new Intl.DateTimeFormat("en-CA",{timeZone:"Asia/Taipei",year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date());
  }
  function windowDates(range, back){
    const end=Date.parse(boardToday()+"T00:00:00Z")-(back||0)*range*DAY_MS;
    return Array.from({length:range},(_,i)=>new Date(end-(range-1-i)*DAY_MS).toISOString().slice(0,10));
  }
  // 沒有紀錄的那天補 0（次數）或 null（平均分數，沒有就是沒有，不能當 0 分）
  function pickDays(rows, dates, key, missing){
    const m=new Map((rows||[]).map((d)=>[String(d.date).slice(0,10),d]));
    return dates.map((d)=>{ const x=m.get(d), v=x?x[key]:undefined; return v==null?(missing===undefined?0:missing):Number(v); });
  }
  function setBoard(rows, defs){
    const dates=windowDates(state.range); board={ dates, series:{} };
    Object.entries(defs).forEach(([k,d])=>{ board.series[k]=Object.assign({ values:rows||d.rows?pickDays(d.rows||rows,dates,d.key||k,d.avg?null:0):dates.map(()=>null) },d,rows||d.rows?{}:{ avg:true, missing:true }); });
  }
  const sumOf=(a)=>a.reduce((s,v)=>s+(Number(v)||0),0);
  function seriesValue(k){
    const s=board.series[k]; if(!s) return 0;
    if(hoverDay!=null) return s.values[hoverDay];
    if(!s.avg) return sumOf(s.values);
    const known=s.values.filter((v)=>v!=null); return known.length?sumOf(known)/known.length:null;
  }
  function seriesText(s,v){ return v==null?"–":s.avg?Number(v).toFixed(1):n(Math.round(v)); }
  function dayLabel(iso, weekday){
    const d=new Date(iso+"T00:00:00Z"); if(isNaN(d)) return iso;
    const md=new Intl.DateTimeFormat(ADMIN_FORMAT_LOCALE,{timeZone:"UTC",month:"numeric",day:"numeric"}).format(d);
    return weekday?`${md} ${new Intl.DateTimeFormat(ADMIN_FORMAT_LOCALE,{timeZone:"UTC",weekday:"long"}).format(d)}`:md;
  }
  function bars(k, height, opts){
    const o=opts||{}, s=board.series[k], max=o.max||Math.max(1,...s.values.map((v)=>v||0)), many=s.values.length>60, some=s.values.length>7&&height<170;
    return `<div class="bars${o.dots?" dots":""}" data-bars="${k}" style="--h:${height}px${many?";--g:2px":some?";--g:3px":""}" role="img" tabindex="0" aria-label="${esc(s.name)}" aria-describedby="barsHelp">${s.values.map((v)=>{
      if(o.dots) return `<i>${v==null?"":`<b style="bottom:calc(${(v-1)/4} * (100% - var(--dot)))"></b>`}</i>`;
      return `<i${v?"":' class="z"'}><b style="height:${(v||0)/max*100}%"></b></i>`; }).join("")}</div>`;
  }
  function axis(){ return `<div class="axis"><span>${esc(dayLabel(board.dates[0]||""))}</span><b>今天</b></div>`; }
  function num(k){ return `<div class="big"><span data-num="${k}">–</span><small>${esc(board.series[k].unit)}</small></div>`; }
  function dayCard(k, cls, title, height, link){
    const plot=board.series[k].missing?`<p class="sub">暫時讀不到</p>`:bars(k,height)+axis(); // 讀不到不能畫成一排 0
    return `<section class="card ${cls}">${cardTitle(title,link)}${num(k)}<div class="push">${plot}</div></section>`;
  }
  function cardTitle(title, link){ return link?`<h2 class="t"><a href="#${link}">${esc(title)}${icon("arrow")}</a></h2>`:`<h2 class="t">${esc(title)}</h2>`; }

  const rolling=new WeakMap();
  function rollNumber(el, to, fmt, instant){
    const from=Number(el.dataset.v||0); cancelAnimationFrame(rolling.get(el));
    if(to==null){ el.textContent="–"; el.dataset.v="0"; return; }
    el.dataset.v=String(to);
    if(instant||calmMotion.matches||document.hidden||from===to){ el.textContent=fmt(to); return; }
    const t0=performance.now(), step=(t)=>{ const u=Math.min(1,(t-t0)/320), q=1-Math.pow(1-u,3); el.textContent=fmt(from+(to-from)*q); if(u<1) rolling.set(el,requestAnimationFrame(step)); };
    rolling.set(el,requestAnimationFrame(step));
  }
  // 把數字、黑色那根、頁首那句話、小提示一起對到「現在指的那一天」（沒指就是整段）
  function paintDay(instant){
    const root=$("pageRoot"); if(!root) return;
    root.querySelectorAll("[data-num]").forEach((el)=>{ const s=board.series[el.dataset.num]; if(s) rollNumber(el,seriesValue(el.dataset.num),(v)=>seriesText(s,v),instant); });
    root.querySelectorAll(".bars").forEach((b)=>{ const last=b.children.length-1; Array.from(b.children).forEach((c,i)=>c.classList.toggle("on",i===(hoverDay==null?last:hoverDay))); });
    if(board.headline&&$("h1a")){ const [a,b]=board.headline(); $("h1a").textContent=a; $("h1b").textContent=b; }
    const tip=$("chartTip"), bar=hoverDay!=null&&hoverBars&&hoverBars.isConnected?hoverBars.children[hoverDay]:null;
    tip.hidden=!bar; if(!bar) return;
    const s=board.series[hoverBars.dataset.bars], mark=(bar.querySelector("b")||bar).getBoundingClientRect(), col=bar.getBoundingClientRect();
    tip.innerHTML=`<b><span>${esc(seriesText(s,s.values[hoverDay]))}</span> <span>${esc(s.unit)}</span></b><span>${esc(dayLabel(board.dates[hoverDay],true))}</span>`;
    const half=tip.offsetWidth/2+8;
    tip.style.left=Math.max(half,Math.min(window.innerWidth-half,col.left+col.width/2))+"px"; tip.style.top=Math.max(72,mark.top-10)+"px";
  }
  function clearDay(){ if(hoverDay==null) return; hoverDay=null; paintDay(); }
  function growBars(){
    if(calmMotion.matches) return;
    const all=Array.from($("pageRoot").querySelectorAll(".bars:not(.dots) b")), h=all.map((b)=>b.style.height);
    all.forEach((b)=>{ b.style.height="0%"; }); void document.body.offsetWidth; all.forEach((b,i)=>{ b.style.height=h[i]; });
  }
  // 膠囊：記得上次停在哪，重畫之後從那裡滑過去，不是憑空跳
  const capMemory={};
  function placeCap(bar, jump){
    const on=bar.querySelector('[aria-pressed="true"],[aria-current="page"]'), cap=bar.querySelector(".cap"); if(!cap) return;
    cap.style.opacity=on?"1":"0"; if(!on) return;
    const old=capMemory[bar.id], next={ w:on.offsetWidth+"px", x:`translateX(${on.offsetLeft}px)` };
    if(!cap.style.width||jump){ cap.style.transition="none"; const from=jump||!old?next:old; cap.style.width=from.w; cap.style.transform=from.x; void cap.offsetWidth; cap.style.transition=""; }
    cap.style.width=next.w; cap.style.transform=next.x; capMemory[bar.id]=next;
  }
  function placeCaps(jump){
    const all=()=>document.querySelectorAll(".pillbar").forEach((b)=>placeCap(b,jump));
    all(); requestAnimationFrame(all); // 外語的字是畫完才換上去的，寬度會變，所以下一格再量一次
  }
  let toastTimer=0;
  function toast(text, action){
    let el=$("toast"); if(!el){ el=document.createElement("div"); el.id="toast"; el.className="toast"; el.setAttribute("role","status"); document.body.appendChild(el); }
    el.innerHTML=`<span>${esc(text)}</span>${action?`<button type="button">${esc(action.label)}</button>`:""}`;
    if(action) el.querySelector("button").addEventListener("click",()=>{ el.classList.remove("on"); action.run(); });
    el.classList.add("on"); clearTimeout(toastTimer); toastTimer=setTimeout(()=>el.classList.remove("on"),action?6000:2600);
  }

  const DATA_ZH={ northStar:"陪伴天數", usage:"用量", accounts:"用戶名冊", subscriptionMetrics:"收入", credits:"分鐘進出", feedback:"意見", safety:"安全紀錄", privacy:"隱私申請",
    summaries:"聊天摘要", audit:"操作紀錄", medication:"用藥", familyHealth:"家人", moodTrend:"心情", bondDepth:"熟悉度", growth:"從註冊到付費", voiceDiagnostics:"通話紀錄", costs:"花費" };
  function connectionNoticeHTML(){
    const failed=Object.keys(state.errors||{});
    if(!failed.length) return "";
    const names=failed.map((key)=>`<span>${esc(DATA_ZH[key]||key)}</span>`).join(" · ");
    if(state.connected){
      return `<div class="ops-notice warn" role="status"><strong>部分資料暫時讀不到</strong>${names}<br><span>其他資料照常顯示，請稍後重新整理。</span></div>`;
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
  const VIEWS = {
    overview: () => renderOverview(), users: () => renderUsers(), talk: () => renderTalk(),
    medication: () => renderMedication(), familyHealth: () => renderFamilyHealth(), moodTrend: () => renderMoodTrend(), bondDepth: () => renderBondDepth(),
    subscription: () => renderSubscription(), growth: () => renderGrowth(), todo: () => renderTodo(), records: () => renderRecords(),
    enterpriseClients: () => renderEnterpriseClients(), enterpriseClientDetail: () => renderEnterpriseClientDetail(),
    enterprisePayments: () => renderEnterprisePayments(), enterpriseBillingSettings: () => renderEnterpriseBillingSettings(),
  };
  let paintedPage = "";
  const unread=(k)=>!(D()[k])&&!!(state.errors||{})[k];
  // 頁名來自網址，只認自己列的那幾頁
  function drawView(id){
    const known=Object.entries(VIEWS).find(([name])=>name===id);
    return known?known[1]():renderOverview();
  }
  function unreadPage(){ return head(["這一頁暫時讀不到。","不代表沒有資料，按重新整理再試一次。"])+`<div><button type="button" class="btn" data-retry>重新整理</button></div>`; }
  function renderPage(id){
    const root=$("pageRoot"), again=paintedPage===id; // 同一頁重畫（打字搜尋、背景補資料）不重播進場、數字不重跑
    const focusId=again&&document.activeElement&&root.contains(document.activeElement)?document.activeElement.id:"";
    hoverDay=null; board={ dates:[], series:{} };
    // 這一頁要的資料還沒到（也還沒失敗）→ 先說「讀取中」，不要先畫一整頁「–」再閃成數字
    const waiting=(PAGE_DATA[id]||[]).filter((k)=>!(state.data&&state.data[k])&&!(state.errors&&state.errors[k]));
    if(waiting.length){
      root.innerHTML=envBannerHTML()+sectionTabs(id)+skeletonPage("正在讀取這一頁的資料…");
      paintedPage=""; placeCaps(); renderEntImportPanel(); return;
    }
    root.classList.toggle("still",again);
    root.innerHTML=envBannerHTML()+connectionNoticeHTML()+dataQualityNoticeHTML()+sectionTabs(id)+((MUST_HAVE[id]||[]).some(unread)?unreadPage():drawView(id));
    paintedPage=id;
    placeCaps(); paintDay(again);
    if(!again) growBars();
    drawRoad();
    bindPageEvents(id);
    renderEntImportPanel(); // body-level面板，每次 renderPage 都同步一次狀態（開／關／內容）
    if(focusId&&$(focusId)&&document.activeElement!==$(focusId)) $(focusId).focus({preventScroll:true});
    // 直接開公司明細的網址、或在那一頁重新整理：沒有人按過「查看」，要自己去抓，不然永遠停在讀取中
    const cid=state.tabs.entClientId; if(id==="enterpriseClientDetail"&&cid&&state.connected&&(state.tabs.entDetail||{}).clientId!==cid) loadEnterpriseClientDetail(cid);
  }

  // ══════════ 總覽：便當盒 ══════════
  const activeSubs=()=>{ const by=subM().activeSubscribersByPlan||{}; return { plus:Number(by.plus||0), pro:Number(by.pro||0) }; };
  function talkSeries(){
    return {
      talk:{ key:"voiceMinutes", name:"聊聊", unit:"分鐘" }, calls:{ key:"callsStarted", name:"撥出", unit:"通" },
      fail:{ key:"callsFailed", name:"沒接成的通話", unit:"通" }, remind:{ key:"reminders", name:"提醒做到", unit:"次" },
      family:{ key:"familyActions", name:"家人互動", unit:"次" },
    };
  }
  function talkHeadline(){
    const r=state.range, talk=seriesValue("talk"), calls=seriesValue("calls"), fail=seriesValue("fail");
    if(hoverDay!=null){
      const placed=Math.max(calls,fail);
      return [`${dayLabel(board.dates[hoverDay],true)}，聊了 ${n(Math.round(talk))} 分鐘。`,
        !placed?"這天沒有人打給寧寧。":fail?`撥了 ${n(placed)} 通，${n(fail)} 通沒接成。`:`撥了 ${n(placed)} 通，沒有失敗的。`];
    }
    if(unread("usage")) return ["用量暫時讀不到。","不代表沒有人用，按右上角重新整理。"];
    const paid=activeSubs().plus+activeSubs().pro, noPay=unread("subscriptionMetrics")?"付費戶數暫時讀不到。":"還沒有人付月費。", talkDays=board.series.talk.values.filter((v)=>v>0).length;
    if(!talkDays) return [`近 ${r} 天還沒有人聊聊。`, paid?`有 ${n(paid)} 戶付月費。`:noPay];
    // 用的人還少的時候，「有幾天有人聊」比「多了百分之幾」有意義
    if(talkDays<r/2) return [`近 ${r} 天有 ${talkDays} 天有人聊聊。`, paid?`一共 ${n(calls)} 通、${n(Math.round(talk))} 分鐘，有 ${n(paid)} 戶付月費。`:`一共 ${n(calls)} 通、${n(Math.round(talk))} 分鐘。`];
    const before=r<90?sumOf(pickDays(usage().daily,windowDates(r,1),"voiceMinutes")):0;
    const diff=before?Math.round((talk-before)/before*100):null;
    return [`近 ${r} 天聊了 ${n(Math.round(talk))} 分鐘。`, diff==null?`平均一天 ${n(Math.round(talk/r))} 分鐘。`:diff>0?`比前 ${r} 天多 ${n(diff)}%。`:diff<0?`比前 ${r} 天少 ${n(-diff)}%。`:`跟前 ${r} 天一樣多。`];
  }
  function retentionBars(detail){
    const g=D().growth;
    if(!g) return (state.errors||{}).growth?emptyBox("這一格暫時讀不到。"):skeletonBox("讀取中…");
    const ret=g.retention||{}, have=(g.dataRange||{}).days;
    return `<div class="ret push">${[["d1",1],["d7",7],["d14",14],["d30",30]].map(([k,day])=>{
      const r=ret[k]||{}, wait=have!=null&&day>have?`還要 ${Math.max(1,day-have)} 天`:"還沒到";
      return `<div><b>${r.rate==null?esc(detail?wait:"還沒到"):pct(r.rate)}</b><i style="height:${r.rate==null?0:r.rate*150}px"></i><span>${esc(`第 ${day} 天`)}</span>${detail?`<span class="ret-n">${r.cohort?`${n(r.retained)}／${n(r.cohort)}`:"—"}</span>`:""}</div>`;
    }).join("")}</div>`;
  }
  function planBar(){
    const s=activeSubs(); if(!(s.plus+s.pro)) return `<span class="sub push">${unread("subscriptionMetrics")?"暫時讀不到":"還沒有人付月費"}</span>`;
    return `<span class="push two">${[["Plus",s.plus,""],["Pro",s.pro,"pro"]].filter((x)=>x[1]).map(([t,v,c])=>`<span style="flex:${v}"><i class="${c}"></i><span>${t}</span> <span>${n(v)}</span> <span>戶</span></span>`).join("")}</span>`;
  }
  function moneyBig(v){ return `<span class="big"><small class="pre">NT$</small>${v==null?"–":n(Math.round(v))}</span>`; }
  function todoCard(cls){
    const list=openInbox(), kinds=Object.entries(INBOX_KIND).map(([k,x])=>[k,x,list.filter((it)=>it.kind===k).length]).filter((x)=>x[2]);
    const known=TODO_DATA.every((k)=>D()[k])&&!inboxUnread().length;
    return `<a class="card dark ${cls}" id="todoCard" href="#todo"><span class="t"><span class="lead"><span>等你處理</span>${icon("arrow")}</span></span><span class="big">${known||list.length?n(list.length):"–"}<small>件</small></span>${inboxUnread().map((k)=>`<b class="gap12">${esc(`${INBOX_KIND[k].label}這一類讀不到`)}</b>`).join("")}<span class="push kinds">${kinds.length?kinds.map(([,x,c])=>`<span class="${x.cls}"><span>${esc(x.label)}</span> <b>${n(c)}</b></span>`).join(""):`<span class="none">${known?"都處理好了":"暫時讀不到"}</span>`}</span></a>`;
  }
  // 一筆都沒有的頁：一張淡色卡講「第一筆什麼時候會出現」，不留一整片空白
  const firstOne=(tint,t,rows)=>`<div class="grid enter"><section class="card ${tint} c12 first-one">${rows?`<div class="ghost-rows" aria-hidden="true"><i></i><i></i><i></i></div>`:`<div class="ghost-bars" aria-hidden="true">${[34,52,40,66,48,78,60,88].map((h)=>`<i style="height:${h}%"></i>`).join("")}</div>`}<p>${t}</p></section></div>`;
  function renderOverview(){
    setBoard(unread("usage")?null:usage().daily||[],talkSeries()); board.headline=talkHeadline;
    const sm=subM();
    return head(talkHeadline(),rangeSeg())+`<div class="grid enter tint">
      ${dayCard("talk","talk c6 tall","聊聊",190,"talk")}
      ${dayCard("remind","med c3","提醒做到",130,"medication")}
      ${dayCard("family","fam c3","家人互動",130,"familyHealth")}
      <a class="card pay c3 mid" href="#subscription"><span class="t"><span class="lead"><span>每月收入</span>${icon("arrow")}</span></span>${moneyBig(sm.mrr)}${planBar()}</a>
      <section class="card grow c3">${cardTitle("隔幾天還會回來","growth")}${retentionBars(true)}</section>
      ${dayCard("fail","risk c3","沒接成的通話",76,"talk")}
      ${todoCard("c3")}</div>`;
  }

  // ══════════ 使用・聊聊 ══════════
  // App 記的是技術代碼，這裡併成看得懂的幾類；認不得的照原樣顯示，才知道有新的還沒命名
  const CALL_STEP = [[/^mic_permission|^microphone_requested/,"沒開麥克風權限"],[/^mic|^opening_/,"麥克風收不到聲音"],[/^voice_/,"連不上寧寧的語音"],[/^gateway_/,"通話排不進去"],[/^credits_/,"分鐘用完了"],[/^avatar_|^face_/,"寧寧的畫面出不來"],[/^audio_/,"手機聲音沒有打開"],[/^greeting/,"接通了但寧寧沒開口"],[/^unknown$|^$/,"沒回報卡在哪"]];
  function callStepLabel(code){ const hit=CALL_STEP.find(([re])=>re.test(String(code||""))); return hit?hit[1]:String(code); }
  function failedSteps(){
    const by={}, src=((D().voiceDiagnostics||{}).totals||{}).failedCallsByStage||{};
    Object.entries(src).forEach(([k,v])=>{ const t=callStepLabel(k); by[t]=(by[t]||0)+Number(v||0); });
    return Object.entries(by).sort((a,b)=>b[1]-a[1]);
  }
  function failedCard(cls){
    const steps=failedSteps(), last=((D().voiceDiagnostics||{}).recent||[]).find((t)=>t.outcome==="failed");
    return `<section class="card risk ${cls}">${cardTitle("沒接成，卡在哪一步")}${num("fail")}${steps.length?meters(steps,"通"):`<p class="empty-note">${unread("voiceDiagnostics")?"這一格暫時讀不到。":"這段時間沒有失敗的通話。"}</p>`}${last?`<p class="sub small push padtop"><span>${esc(`最近一次：${fmtTime(last.eventTime)}`)}</span>${last.appVersion?` <span data-i18n-skip>App ${esc(last.appVersion)}</span>`:""}</p>`:""}</section>`;
  }
  function renderTalk(){
    const u=usage(), ns=northStar(), dates=windowDates(state.range), all=(k)=>sumOf(pickDays(u.daily,dates,k));
    setBoard(u.daily,talkSeries()); board.headline=()=>{ if(hoverDay!=null) return talkHeadline(); const done=all("callsCompleted"), m=seriesValue("talk");
      const placed=Math.max(seriesValue("calls"),seriesValue("fail")), fail=seriesValue("fail");
      return [!placed?`近 ${state.range} 天沒有人撥電話。`:fail?`近 ${state.range} 天撥了 ${n(placed)} 通，${n(fail)} 通沒接成。`:`近 ${state.range} 天撥了 ${n(placed)} 通，沒有失敗的。`, done?`平均一通 ${(m/done).toFixed(1)} 分鐘。`:"還沒有講完的通話。"]; };
    const win=ns.windowDays||30;
    return head(board.headline(),rangeSeg())+`<div class="grid enter tint">
      ${dayCard("talk","talk c8 taller","每天聊多久",230)}
      ${failedCard("c4")}
      ${facts([
        { label:"撥了有講到話", value:ns.voiceSessionSuccessRate==null?"–":pct(ns.voiceSessionSuccessRate), sub:"目標 95% 以上" },
        { label:"真的陪上話", value:n(ns.meaningfulCompanionDays), unit:"人天", sub:`近 ${win} 天，一個人一天算一次` },
        { label:"有互動的人", value:n(ns.activePeople), unit:"人", sub:`近 ${win} 天` },
        { label:"看著寧寧的臉聊", value:n(Math.round(all("avatarMinutes"))), unit:"分鐘", sub:`近 ${state.range} 天` },
        { label:"所有互動", value:n(all("events")), unit:"次", sub:`近 ${state.range} 天` },
      ])}</div>`+(u.truncated?principle("紀錄太多，最早的幾天可能沒算完整。"):"");
  }

  const AV_TINTS=["talk","med","fam","risk","grow"];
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
  function planPill(p){ const m={ pro:["pill pro","Pro"], plus:["pill warn","Plus"], free:["pill mute","免費"] }; const x=m[p]||m.free; return `<span class="${x[0]}">${x[1]}</span>`; }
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
    const end=e.contractEnd?fmtDate(e.contractEnd):"";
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
  // 只有免費帳號會被自動清除（supabase/sql/024 排除有訂閱的），付費的不能算進來嚇人
  function dueForPurge(a){ const d=idleDays(a); return (a.plan||"free")==="free"&&d!=null&&d>=RETENTION_DAYS; }
  function neverOpened(a){ return !((a||{}).lastSeenAt); }
  // 聊聊分鐘：上排是累積總量（看誰是大戶）、下排是本月（看現在誰在用），長條跟名冊裡最多的那戶比。
  // 數字來自真正的扣點紀錄，不是近 30 天推算——查不到就寫「—」，不要用 0 冒充。
  function usageCell(u,most){ u=u||{};
    const life=u.lifetimeMinutes, month=u.monthMinutes;
    if(life==null&&month==null) return dash;
    const total=Math.round(life||0);
    if(!total) return `<span class="sub">還沒聊過</span>`;
    return `<div class="use-cell"><div><span>${n(total)}</span> <span>分</span> <span class="sub">${esc(`本月 ${n(Math.round(month||0))} 分`)}</span></div><div class="meter thin"><i style="width:${total/most*100}%"></i></div></div>`; }

  // ══ 每一戶走到哪一步（2026-12-28 Edward：「有沒有聊過、分鐘用完沒、隔天有沒有回來、停在哪裡」）══
  // 有月費方案的不分有沒有聊過，都算走到最後一步；分鐘查不到就說讀不到，不能當成還沒聊過。
  const STEPS=[["silent","還沒聊過","mute","mute"],["talking","聊過，還有分鐘","talk","pro"],["used","分鐘用完，沒再買","risk","hot"],["plan","有月費方案","pay","warn"]];
  function userStep(a){
    const spent=(a.usage||{}).lifetimeMinutes;
    if((a.plan||"free")!=="free") return "plan";
    if(spent==null) return "unread";
    return !(spent>0)?"silent":Number(a.points)>0?"talking":"used";
  }
  const taipeiDay=(v)=>{ const d=new Date(v||""); return isNaN(d)?null:Math.floor((d.getTime()+8*3600000)/86400000); };
  // 註冊以後最晚一次出現是第幾天（0＝只有註冊那天）；看 App 開機章、登入與使用紀錄，都沒有就是 null
  function lastSeenOffset(a){
    const born=taipeiDay(a.createdAt), days=[a.lastSeenAt,(a.owner||{}).lastSignInAt,(a.usage||{}).lastActiveAt].map(taipeiDay).filter((d)=>d!=null);
    return born==null||!days.length?null:Math.max(0,Math.max(...days)-born);
  }
  function stepCell(a){
    const step=STEPS.find(([k])=>k===userStep(a)), day=lastSeenOffset(a), age=taipeiDay(Date.now())-taipeiDay(a.createdAt);
    const back=day==null?"還沒開過 App":age<=0?"今天剛註冊":day===0?"之後沒再來":day===1?"隔天有回來":`第 ${n(day)} 天還有來`;
    return `<div class="step-cell"><span class="pill ${step?step[3]:"mute"}">${step?step[1]:"聊聊分鐘讀不到"}</span><span class="sub small"><span>${esc(`${fmtDay(a.createdAt)} 註冊`)}</span><span aria-hidden="true"> · </span><span>${esc(back)}</span></span></div>`;
  }
  function stepSplit(accts, on){
    const parts=accts.some((a)=>userStep(a)==="unread")?[...STEPS,["unread","聊聊分鐘讀不到","mute"]]:STEPS; // 讀不到的也要算進來，不然加起來對不上註冊戶數
    return `<div class="split walk" role="group" aria-label="走到哪一步">${parts.map(([k,t,c])=>{ const v=accts.filter((a)=>userStep(a)===k).length;
      return `<button type="button" data-ufilter="${k}" aria-pressed="${on===k}" class="part ${c}${parts.some(([x])=>x===on)&&on!==k?" dim":""}" style="--w:${Math.max(v,accts.length*0.04,0.5)}"><span>${t}</span><b class="nowrap"><span>${n(v)}</span> <span>戶</span></b></button>`; }).join("")}</div>`;
  }
  function acctInitial(nm){ return (String(nm).trim()[0]||"家"); }
  function acctTint(nm){ return AV_TINTS[Math.abs(String(nm).split("").reduce((h,ch)=>((h<<5)-h+ch.charCodeAt(0))|0,0))%AV_TINTS.length]; }
  function planCounts(list){ const c={free:0,plus:0,pro:0}; list.forEach((a)=>{ const k=a.plan||"free"; c[k]=(c[k]||0)+1; }); return c; }
  function renderUsers(){
    const acctData=D().accounts||{}, accts=acctData.accounts||[], hidden=acctData.hiddenTestAccountCount||0, showTest=!!state.tabs.showTestAccounts;
    const people=sumOf(accts.map((a)=>(a.familyMembers||{}).count));
    const usedList=accts.map((a)=>(a.usage||{}).lifetimeMinutes).filter((v)=>v!=null), unknown=accts.length-usedList.length;
    const purge=accts.filter(dueForPurge).length, stuck=(k)=>accts.filter((a)=>userStep(a)===k).length, cameBack=accts.filter((a)=>lastSeenOffset(a)>0).length;
    const testToggle=`<label class="test-toggle"><input type="checkbox" id="showTestAccountsChk"${showTest?" checked":""}> <span>顯示測試帳號</span></label>`;
    if(!accts.length){
      return head(["還沒有真實用戶。",hidden?`有 ${n(hidden)} 個測試帳號先藏起來了。`:"有人註冊後，這裡會列出每一家。"],testToggle)+firstOne("fam","第一位用戶登入 App 之後，名字、方案和用掉的分鐘會列在這裡。",true);
    }
    const filt=state.tabs.userFilter||"all", q=(state.tabs.userSearch||"").toLowerCase();
    const pass=(a)=>filt==="purge-due"?dueForPurge(a):filt==="all"||userStep(a)===filt;
    // 最新註冊的排最上面：要看的是新用戶走到哪裡
    const rows=accts.slice().sort((a,b)=>String(b.createdAt||"").localeCompare(String(a.createdAt||""))).filter((a)=>{ if(!pass(a)) return false; if(!q) return true; const p=a.primaryPerson||{},f=a.familyGroup||{},o=a.owner||{};
      return [acctPersonName(a),p.displayName,f.name,o.email,o.signInName,accountMarketSearchText(a)].join(" ").toLowerCase().indexOf(q)>-1; });
    const most=Math.max(1,...accts.map((a)=>Number((a.usage||{}).lifetimeMinutes)||0));
    const trows=rows.map((a)=>{ const nm=acctPersonName(a), p=a.primaryPerson||{}, u=a.usage||{}, tint=acctTint(nm);
      return [
        `<div class="who"><span class="av" style="background:var(--${tint})" aria-hidden="true">${esc(acctInitial(nm))}</span><div class="u-meta"><div class="u-nm"><span>${esc(nm)}</span>${a.isTestAccount?' <span class="pill mute">測試</span>':""}</div><div class="u-sub"><span>${esc(REL_ZH[String(p.relationship||"").toLowerCase()]||"成員")}</span><span aria-hidden="true"> · </span>${ownerSubHTML(a)}</div></div></div>`,
        stepCell(a),
        accountMarketCell(a),
        planPill(a.plan||"free")+enterpriseNoteHTML(a),
        `<span class="pts-cell"><span>${n(a.points||0)}</span> <span>分</span></span>`,
        usageCell(u,most),
        `<span class="sub">${esc(a.lastSeenAt?fmtTime(a.lastSeenAt):"—")}</span>`,
        `<button type="button" class="btn-ghost btn-sm" data-acct="${accts.indexOf(a)}" aria-label="查看 ${esc(nm)} 的用戶明細">查看</button>`,
      ]; });
    const chip=(id,label,c)=>`<button type="button" class="chip-filter${filt===id?" on":""}" data-ufilter="${id}" aria-pressed="${filt===id}"><span>${esc(label)}</span> <span class="c">${n(c)}</span></button>`;
    return head([`${n(accts.length)} 戶註冊，${n(cameBack)} 戶之後有再回來。`,`${n(stuck("silent"))} 戶還沒聊過，${n(stuck("used"))} 戶分鐘用完。`])+`<div class="grid enter">
      <div class="c12">${stepSplit(accts,filt)}</div>
      ${facts([
        { label:"連家人一起算", value:n(people), unit:"人" },
        { label:"已用掉分鐘", value:n(Math.round(sumOf(usedList))), unit:"分", sub:unknown?`累積用掉，${n(unknown)} 戶查無紀錄`:"累積用掉" },
        { label:`${RETENTION_DAYS} 天未上線`, value:n(purge), unit:"戶", sub:"免費帳號滿 60 天會自動清除" },
      ])}
      <section class="card c12 tbl-card roster-card"><div class="card-head"><div><h2>用戶與家庭圈名冊</h2><div class="card-note">${esc(`列出 ${n(rows.length)} 戶`)}${!showTest&&hidden?` <span>${esc(`已隱藏 ${n(hidden)} 個測試帳號`)}</span>`:""}</div></div><input class="tbl-search" id="userSearch" type="search" aria-label="搜尋用戶名字或家庭" placeholder="搜尋名字或家庭"></div>
      <div class="tbl-tools">${chip("all","全部",accts.length)}${chip("purge-due",`${RETENTION_DAYS} 天未上線`,purge)}<span class="chip-spring"></span>${testToggle}</div>
      ${rows.length?tableHTML(["用戶","走到哪一步",MARKET_TEXT.tableHeader,"方案","剩餘分鐘","聊聊分鐘","最後上線",""],trows,rows.map(()=>"can-open")):emptyBox("沒有符合的人。")}</section></div>`;
  }

  // 受暴類（提到受暴／AI 判過受暴）：後端給 handling="abuse"；舊回應沒有這欄就看兩個旗標
  function isAbuseEvent(e){ return !!(e&&(e.handling==="abuse"||e.abuseConfirmed||e.protectionMentioned||(e.categories||[]).indexOf("protection_event")>-1)); }
  function stepsHTML(list){ return `<ol class="do">${list.map((s)=>`<li>${esc(s)}</li>`).join("")}</ol>`; }
  // 守護警示的類別代碼 → 白話（2026-12-02 女巫：self_harm_signal 這種代碼 Edward 看不懂）。沒對到的照原樣顯示。
  const RISK_CATEGORY_ZH = { self_harm_crisis:"自傷訊號", self_harm_signal:"自傷訊號", self_harm:"自傷訊號", harm_others_crisis:"可能傷人",
    mental_state_abnormal:"精神狀態異常", medical_emergency_signal:"身體緊急狀況", medical_emergency:"身體緊急狀況",
    protection_event:"受暴或需要保護", abuse:"受暴或需要保護", medical_boundary:"問到醫療判斷", emotional_distress:"心情很難受", fall:"跌倒", low_mood:"情緒低落", lonely:"孤單" };
  function riskCategoryLabel(c){ if(!c) return "訊號"; return RISK_CATEGORY_ZH[String(c).toLowerCase()]||String(c); }
  // 只留紀錄（2026-12-23 Edward：沒有承攬緊急呼叫中心的能力與責任）：不排待辦、不寫處理步驟與時限。
  // 受暴那幾件一定要提醒「不要轉告家人」——加害人可能就是家人（#727）。
  // 通知聯絡人的結果：opened 已打開｜sent 已送到手機｜sending 還在送｜failed 沒送出去｜unreachable 手機收不到
  const NOTIFIED = { opened:["已打開","ok"], sent:["已送出","ok"], sending:["正在送","warn"], failed:["沒送出去","bad"], unreachable:["手機收不到","warn"] };
  function safetyNotifiedHTML(e){
    if((D().safety||{}).notifiedKnown===false) return '<span class="sub">讀不到</span>';
    const got=e.notified||{}, parts=Object.keys(NOTIFIED).filter((k)=>got[k]);
    return parts.length?`<div class="tag-row">${parts.map((k)=>`<span class="pill ${NOTIFIED[k][1]}"><span>${NOTIFIED[k][0]}</span><span>${n(got[k])} 位</span></span>`).join("")}</div>`:'<span class="sub">沒有發</span>';
  }
  function safetyRow(e){
    const tone=/high|crisis|crit/i.test(String(e.riskLevel))?"bad":/med|mod/i.test(String(e.riskLevel))?"warn":"mute", summary=e.source==="conversation_summary", i=acctByPerson(e.personId,e.familyGroupId), a=((D().accounts||{}).accounts||[])[i];
    const names=(summary?["聊天摘要標了「涉及安全」"]:(e.categories||[]).slice(0,4).map(riskCategoryLabel)), kinds=Array.from(new Set(names.length?names:[riskCategoryLabel("")]));
    return [`<span class="sub">${esc(fmtTime(e.eventTime))}</span>`,
      `<b>${kinds.map((k)=>`<span>${esc(k)}</span>`).join("、")}</b>${e.abuseConfirmed?' <span class="pill bad">AI 判過受暴</span>':""}${isAbuseEvent(e)?'<div class="sub">加害人可能就是家人，不要轉告家人。</div>':""}`,
      summary?dash:`<span class="pill ${tone}">${esc(zh(RISK_ZH,e.riskLevel,"待查看"))}</span>`,
      summary?dash:safetyNotifiedHTML(e),
      a?`<span data-i18n-skip>${esc(acctPersonName(a))}</span>`:dash,
      a?`<button type="button" class="btn-ghost btn-sm" data-acct="${i}">查看</button>`:""];
  }
  function safetyRecordHTML(){
    const s=D().safety||{}, list=(s.recent||[]).slice().sort((a,b)=>String(b.eventTime||"").localeCompare(String(a.eventTime||""))), backup=!!(s.source&&s.source.degraded);
    return `<section class="card c12 tbl-card" id="safetyRecord"><div class="card-head"><div><h2>安全紀錄</h2><div class="card-note">寧寧當下會引導撥 119／1925，必要時通知用戶自己選的聯絡人。沐寧不是緊急服務，這裡只留紀錄。</div></div></div>${safetyBackupNotice(s)}${list.length?tableHTML(["時間","類型","程度","通知聯絡人","用戶",""],list.map(safetyRow)):emptyBox(unread("safety")?"這一格暫時讀不到，不代表沒有。":backup?"備份裡沒有紀錄，不代表沒有。":"近 90 天沒有安全紀錄。")}</section>`;
  }
  // 資料庫讀不到、改顯示這台主機上的備份時要說出來：備份可能少了真實長輩的警訊，所以沒看到不等於沒有（#727）
  function safetyBackupNotice(s){
    if(!(s&&s.source&&s.source.degraded)) return "";
    return `<div class="ops-notice warn" role="status"><strong>資料庫暫時讀不到</strong><span>下面是這台主機上的備份，可能少了幾筆。</span></div>`;
  }

  // ══════════ 待處理：收款、隱私、意見併成一個收件匣 ══════════
  const INBOX_KIND = {
    money:{ label:"收款", cls:"pay" }, privacy:{ label:"隱私", cls:"talk" }, feedback:{ label:"意見", cls:"fam" },
  };
  const DONE_STATUS = new Set(["done","completed","closed","cancelled","canceled"]);
  function inboxItems(){
    const out=[], d=D();
    ((d.feedback||{}).latest||[]).forEach((f)=>{ const text=String(f.text||"").trim(), type=String(f.type||"").toLowerCase();
      // 稱讚、只打了分數沒寫字的：看過就好，不算「等你處理」
      const readOnly=type==="praise"||(!text&&!f.image);
      out.push({ kind:"feedback", id:f.id, time:f.createdAt, done:f.handledAt||"", readOnly, raw:f, title:text||zh(FB_ZH,f.type,"意見"), quote:!!text }); });
    ((d.privacy||{}).recent||[]).forEach((p)=>out.push({ kind:"privacy", id:p.id, time:p.requestedAt, done:p.handledAt||(DONE_STATUS.has(String(p.status||"").toLowerCase())?(p.completedAt||p.requestedAt):""), raw:p, title:`申請${zh(PV_ZH,p.type,"隱私處理")}` }));
    entInvoices().filter((iv)=>Number(iv.overdueDays||0)>0&&!["paid","invoiced","void"].includes(iv.status)).forEach((iv)=>out.push({ kind:"money", id:iv.id, time:iv.dueDate||iv.periodEnd, done:"", raw:iv, title:iv.clientName||entClientNameOf(iv.enterpriseClientId), quote:true, invoice:true }));
    if(entClients().length&&entBillingSettingsMissingCount()) out.push({ kind:"money", id:"billing-settings", time:"", done:"", raw:{}, title:"開票與收款設定還沒填完", settings:true });
    const rank=(x)=>["privacy","money","feedback"].indexOf(x.kind);
    return out.sort((a,b)=>rank(a)-rank(b)||String(b.time||"").localeCompare(String(a.time||"")));
  }
  const openInbox=()=>inboxItems().filter((x)=>!x.done&&!x.readOnly);
  // 哪幾種讀失敗了：這幾種不能說「沒有」或「都處理好了」
  function inboxUnread(){
    const bad=TODO_DATA.filter(unread);
    if([state.tabs.entClientsList,state.tabs.entInvoicesList,state.tabs.entBillingSettings].some((c)=>c&&c.status==="error")) bad.push("money");
    return bad;
  }
  const inboxKey=(x)=>x.kind+":"+x.id;
  function acctByPerson(personId, familyGroupId){
    const list=(D().accounts||{}).accounts||[];
    return list.findIndex((a)=>(personId&&(a.primaryPerson||{}).id===personId)||(familyGroupId&&(a.familyGroup||{}).id===familyGroupId));
  }
  function privacyWhoHTML(r){
    const list=(D().accounts||{}).accounts||[], i=r.accountId?list.findIndex((a)=>a.accountId===r.accountId):-1, a=list[i];
    if(!a) return { who:`<p class="gap12"><b>名冊裡找不到這個帳號</b></p><p class="sub small" data-i18n-skip>${esc(r.accountId||"–")}</p>`, go:"" };
    return { who:`<p class="gap12"><b data-i18n-skip>${esc(acctPersonName(a))}</b></p><p class="sub" data-i18n-skip>${esc((a.owner||{}).email||r.accountId)}</p>`, go:`<button type="button" class="btn-ghost" data-acct="${i}">看這位用戶</button>` };
  }
  function inboxDetailHTML(x){
    const r=x.raw, when=x.time?`<span>${esc(x.invoice?fmtDate(x.time):fmtTime(x.time))}</span>`:""; let body="", go="";
    if(x.kind==="feedback"){
      body=`<div class="tag-row"><span class="pill mute">${esc(zh(FB_ZH,r.type,"意見"))}</span>${r.category?`<span class="pill mute">${esc(r.category)}</span>`:""}${r.score!=null?`<span class="pill mute"><span>${esc(r.score)}</span> <span>分</span></span>`:""}</div>
        ${typeof r.image==="string"&&r.image.indexOf("data:image/")===0?`<a class="shot" href="${esc(r.image)}" target="_blank" rel="noopener"><img src="${esc(r.image)}" alt="附圖"></a>`:""}<p class="sub small gap12" data-i18n-skip>App ${esc(r.appVersion||"?")}</p>`;
    }else if(x.kind==="privacy"){
      const w=privacyWhoHTML(r); go=w.go;
      body=`<div class="tag-row"><span class="pill mute">${esc(zh(ST_ZH,r.status))}</span></div>${w.who}${r.reason?`<p class="gap12" data-i18n-skip>${esc(r.reason)}</p>`:""}${stepsHTML(["核對是本人送出","刪除後不能復原，先再看一次","標成處理好了"])}`;
    }else if(x.invoice){
      body=`<p class="gap12"><span>${fmtMoney(r.totalTwd)}</span> <span>${esc(`逾期 ${n(r.overdueDays)} 天`)}</span></p><p class="sub" data-i18n-skip>${esc(r.invoiceNo||r.id||"")}</p>${stepsHTML(["對銀行帳，看有沒有入帳","收到了就登記收款","還沒收到就提醒對方"])}`;
      go=`<button type="button" class="btn" data-open-invoice="${esc(r.id)}">去登記收款</button>`;
    }else{
      body=`<p class="gap12">還有欄位沒填，月結產出的請款單會印不出正確資訊。</p>`; go=`<a class="btn" href="#enterpriseBillingSettings">前往填寫</a>`;
    }
    const canMark=x.kind!=="money"&&x.id&&!x.readOnly;
    return `<section class="card detail ${INBOX_KIND[x.kind].cls}" id="inboxDetail" aria-label="明細"><p class="sub"><span>${esc(INBOX_KIND[x.kind].label)}</span>${when?' <span aria-hidden="true">·</span> '+when:""}</p><h2${x.quote?" data-i18n-skip":""}>${esc(x.title)}</h2>${body}<div class="push actions">${canMark?(x.done?`${r.handledAt?`<button type="button" class="btn-ghost" data-inbox-reopen="${esc(inboxKey(x))}">改回還沒處理</button>`:""}<span class="sub">${esc(`${fmtTime(x.done)} 處理好了`)}</span>`:`<button type="button" class="btn" data-inbox-done="${esc(inboxKey(x))}">處理好了</button>`):x.readOnly?'<span class="sub">看過就好，不用處理。</span>':""}${go}</div></section>`;
  }
  function renderTodo(){
    const all=inboxItems(), open=all.filter((x)=>!x.done&&!x.readOnly), past=!!state.tabs.todoPast, kind=INBOX_KIND[state.tabs.todoKind]?state.tabs.todoKind:"";
    const pool=past?all:open, list=pool.filter((x)=>!kind||x.kind===kind), cur=list.find((x)=>inboxKey(x)===state.tabs.todoPick)||list[0];
    const failed=inboxUnread(), fb=D().feedback||{};
    let lines;
    if(kind&&failed.includes(kind)) lines=[`${INBOX_KIND[kind].label}這一類暫時讀不到。`,"不代表沒事，按右上角重新整理。"];
    else if(kind==="feedback"&&fb.npsCount) lines=[`${n(open.filter((x)=>x.kind==="feedback").length)} 則意見等你看。`,`${n(fb.npsCount)} 個人打過分數，推薦分數 ${fb.nps==null?"–":fb.nps}。`];
    else lines=open.length?[`${n(open.length)} 件事等你處理。`,failed.length?"還有一部分讀不到，按右上角重新整理。":"都不急，照順序來。"]:failed.length?["有一部分讀不到。","先按右上角重新整理。"]:["都處理好了。","有新的事會出現在這裡。"];
    const kinds=Object.entries(INBOX_KIND).filter(([k])=>k===kind||pool.some((x)=>x.kind===k)).map(([k,x])=>[k,x.label]);
    return head(lines,seg("todoWhen",[["open","還沒處理"],["past","全部"]],past?"past":"open","看哪些"))
      +(kinds.length>1||kind?`<div class="scrollx subnav2">${seg("todoKind",[["","全部"]].concat(kinds),kind,"看哪一種")}</div>`:"")
      +(list.length?`<div class="inbox enter"><section class="card list" aria-label="待處理清單">${list.map((x)=>`<button type="button" class="item" data-item="${esc(inboxKey(x))}" aria-pressed="${x===cur}"><span class="dot ${INBOX_KIND[x.kind].cls}" aria-hidden="true">${esc(INBOX_KIND[x.kind].label[0])}</span><span class="gr"><b${x.quote?" data-i18n-skip":""}>${esc(x.title)}</b><span class="sub"><span>${esc(INBOX_KIND[x.kind].label)}</span> <span>${esc(x.time?(x.invoice?fmtDate(x.time):fmtTime(x.time)):"")}</span></span></span></button>`).join("")}</section>${inboxDetailHTML(cur)}</div>`
        :`<section class="card enter">${emptyBox((kind?failed.includes(kind):failed.length)?"暫時讀不到，不代表沒事。":past?"還沒有任何紀錄。":"目前沒有待處理的事。")}</section>`);
  }
  // 有背景資料進來時，只更新「待處理」的數字，不重畫整頁
  function refreshTodo(){
    renderSide();
    if(state.page==="todo") renderPage("todo");
    else if(state.page==="overview"&&$("todoCard")) { $("todoCard").outerHTML=todoCard("c3"); paintDay(true); }
  }
  function ensureInboxMoney(){ if(!state.connected) return; ensureEnterpriseClientsLoaded(); ensureEnterpriseInvoicesLoaded(); ensureEnterpriseBillingSettingsLoaded(); }
  async function markInbox(key, handled){
    const at=key.indexOf(":"), kind=key.slice(0,at), id=key.slice(at+1), item=inboxItems().find((x)=>inboxKey(x)===key); if(!item) return;
    const btn=$("inboxDetail")?.querySelector("[data-inbox-done],[data-inbox-reopen]"); if(btn) btn.disabled=true;
    try{
      const res=await postAdmin(state.base||initialBaseUrl(),state.token||readAdminToken(),"/admin/inbox/mark",{ kind, itemId:id, handled });
      const row=Array.from(document.querySelectorAll(".item")).find((el)=>el.dataset.item===key);
      if(row&&!calmMotion.matches){ row.classList.add("go"); await new Promise((done)=>setTimeout(done,360)); }
      item.raw.handledAt=handled?(res.handledAt||new Date().toISOString()):null; state.tabs.todoPick="";
      refreshTodo();
      if(handled) toast("處理好了，已經記下時間",{ label:"復原", run:()=>markInbox(key,false) }); else toast("改回還沒處理了");
    }catch(e){ if(btn) btn.disabled=false; toast("沒有存起來，再試一次"); console.warn("inbox mark",e&&e.message); }
  }

  // ══════════ 使用・用藥／家人／心情／熟悉度 ══════════
  function acctById(){ const m={}; ((D().accounts||{}).accounts||[]).forEach((a)=>{ if(a.accountId) m[a.accountId]=a; }); return m; }
  function withNames(list){
    const idx=acctById();
    return (list||[]).map((p)=>{ const a=idx[p.accountId]||{}; return Object.assign({},p,{ familyName:p.familyName||(a.familyGroup||{}).name||"–", displayName:p.displayName||acctPersonName(a,"長輩") }); });
  }
  const strong=(t)=>`<b>${esc(t)}</b>`, dash='<span class="sub">—</span>';
  const daysPill=(v,bad)=>v?`<span class="pill ${v>=bad?"hot":"warn"}">${esc(`${n(v)} 天`)}</span>`:dash;
  const dayHead=()=>`${dayLabel(board.dates[hoverDay],true)}：`;

  function renderMedication(){
    const m=medication(), t=m.totals||{}, rate=m.adherenceRate, any=sumOf(Object.values(t))>0;
    const people=withNames(m.people).sort((a,b)=>(b.missedStreak||0)-(a.missedStreak||0)||(a.adherenceRate==null?-1:a.adherenceRate)-(b.adherenceRate==null?-1:b.adherenceRate));
    const care=people.filter((p)=>(p.missedStreak||0)>=2).length;
    if(!any) return head(["還沒有人用吃藥提醒。","有人開始打卡，這裡就會長出來。"],rangeSeg())+firstOne("med","長輩在 App 設好吃藥時間，按下第一次「吃了」，這裡就會有第一根長條。")+principle(m.principle||"");
    setBoard(m.daily,{ taken:{ name:"做到", unit:"次做到" }, missed:{ name:"漏掉", unit:"次漏掉" } });
    board.headline=()=>hoverDay!=null?[`${dayHead()}做到 ${n(seriesValue("taken"))} 次。`,`漏掉 ${n(seriesValue("missed"))} 次。`]
      :[`提醒做到 ${n(t.taken||0)} 次，漏掉 ${n(t.missed||0)} 次。`,care?`${n(care)} 位長輩連續漏掉 2 天以上。`:"沒有人連續漏掉。"];
    const top=Math.max(1,...board.series.taken.values);
    return head(board.headline(),rangeSeg())+`<div class="grid enter tint">
      <section class="card med c12 taller"><h2 class="t">往上是做到，往下是漏掉</h2>${num("taken")}<div class="push">${bars("taken",170,{max:top})}<div class="down">${bars("missed",40,{max:Math.max(top*40/170,Math.max(...board.series.missed.values))})}</div>${axis()}</div></section>
      ${facts([{ label:"做到的比例", value:rate==null?"–":pct(rate), sub:"做到 ÷（做到＋跳過＋漏掉）" },{ label:"跳過", value:n(t.skipped||0), unit:"次" },{ label:"需要關心", value:n(care), unit:"人", sub:"連續漏掉 2 天以上" }])}
      <section class="card c12 tbl-card"><div class="card-head"><div><h2>每個人的狀況</h2><div class="card-note">連續漏掉的排前面</div></div></div>${people.length?tableHTML(["長輩","家庭","做到","漏掉","做到的比例","連續漏掉"],people.map((p)=>[strong(p.displayName),esc(p.familyName),n(p.taken||0),n(p.missed||0),p.adherenceRate==null?"–":pct(p.adherenceRate),daysPill(p.missedStreak,2)])):emptyBox("還沒有用藥紀錄。")}</section></div>`+principle(m.principle||"");
  }

  function renderFamilyHealth(){
    const fh=familyHealth(), t=fh.totals||{}, inv=fh.invites||{}, homes=t.households||0, kept=t.withActiveGuardian||0, list=fh.unwatchedList||[];
    if(!homes&&!(fh.daily||[]).length) return head(["還沒有家庭圈。","有家人開始用，這裡就會長出來。"],rangeSeg())+firstOne("fam","家人加入家庭圈，傳第一句話或看一次家庭看板，這裡就會開始記。")+principle(fh.principle||"");
    setBoard(fh.daily,{ msg:{ key:"messages", name:"傳話", unit:"則" }, view:{ key:"views", name:"看家庭看板", unit:"次" } });
    board.headline=()=>hoverDay!=null?[`${dayHead()}傳話 ${n(seriesValue("msg"))} 則。`,`看了 ${n(seriesValue("view"))} 次家庭看板。`]
      :[`${n(kept)} 戶有家人在顧。`,homes-kept?`其他 ${n(homes-kept)} 戶，家人還沒有動作。`:"每一戶都有人在顧。"];
    return head(board.headline(),rangeSeg())+`<div class="grid enter tint">
      ${dayCard("msg","fam c4 taller","傳話",170)}${dayCard("view","talk c4","看家庭看板",170)}
      <section class="card c4"><h2 class="t">有家人在顧的比例</h2>${ring(fh.guardedRate,"fam","有家人在顧的比例")}</section>
      ${facts([{ label:"兩位以上家人在顧", value:n(t.multiGuardian||0), unit:"戶" },{ label:"沒有家人在顧", value:n(t.unwatched||0), unit:"戶" },{ label:"邀請成功", value:inv.acceptRate==null?"–":pct(inv.acceptRate), sub:`送出 ${n(inv.sent||0)} 份邀請` }])}
      <section class="card c12 tbl-card"><div class="card-head"><div><h2>還沒有家人在顧的</h2><div class="card-note">最久沒有家人動作的排前面</div></div></div>${list.length?tableHTML(["家庭","長輩","家人數","最後一次家人動作"],list.map((it)=>[strong(it.familyName||"–"),esc(it.elderName||"長輩"),n(it.memberCount||0),it.lastFamilyActionAt?esc(fmtTime(it.lastFamilyActionAt)):'<span class="sub">還沒有過</span>'])):emptyBox("每一位長輩都有家人在顧。")}</section></div>`+principle(fh.principle||"");
  }

  function renderMoodTrend(){
    const mt=moodTrend(), t=mt.totals||{}, avg=mt.averageLevel, watch=withNames(mt.watchlist).sort((a,b)=>(b.lowStreak||0)-(a.lowStreak||0)||(b.lowCount||0)-(a.lowCount||0));
    if(!(t.signals||0)&&avg==null) return head(["還沒有心情紀錄。","開始聊天以後，這裡就會長出來。"],rangeSeg())+firstOne("pay","有人跟寧寧聊過一次，聽得出心情的那天就會出現一個圓點。")+principle(mt.principle||"");
    setBoard(mt.daily,{ mood:{ key:"avgLevel", name:"每一天的平均心情", unit:"分", avg:true } });
    board.headline=()=>{ if(hoverDay==null) return [avg==null?"還算不出平均心情。":`心情平均 ${Number(avg).toFixed(1)} 分。`,"滿分 5 分，從聊天推測，不是醫療評分。"];
      const v=seriesValue("mood"); return v==null?[`${dayHead()}沒有心情紀錄。`,"沒有人聊聊的日子就不會有。"]:[`${dayHead()}平均 ${v.toFixed(1)} 分。`,"滿分 5 分，從聊天推測，不是醫療評分。"]; };
    return head(board.headline(),rangeSeg())+`<div class="grid enter tint">
      <section class="card pay c12 taller"><h2 class="t">每一天的平均心情</h2>${num("mood")}<div class="push mood"><div class="scale" aria-hidden="true"><span>5 好</span><span>3</span><span>1 低</span></div>${bars("mood",210,{dots:true})}</div>${axis()}</section>
      ${facts([{ label:"心情好的比例", value:mt.positiveRate==null?"–":pct(mt.positiveRate), sub:`${n(t.positive||0)} 次` },{ label:"心情低落的比例", value:mt.lowRate==null?"–":pct(mt.lowRate), sub:`${n(t.low||0)} 次` },{ label:"需要關心", value:n(watch.length), unit:"人", sub:"7 天內低落 3 次，或連續 3 天" }])}
      <section class="card c12 tbl-card"><div class="card-head"><div><h2>需要關心的人</h2><div class="card-note">連續低落的排前面</div></div></div>${watch.length?tableHTML(["長輩","家庭","低落次數","連續低落","最近一次"],watch.map((p)=>[strong(p.displayName),esc(p.familyName),n(p.lowCount||0),daysPill(p.lowStreak,3),p.lastSignalAt?esc(fmtTime(p.lastSignalAt)):dash])):emptyBox("目前沒有人需要特別關心。")}</section></div>`+principle(mt.principle||"");
  }

  function renderBondDepth(){
    const bd=bondDepth(), t=bd.totals||{}, stuckDays=bd.stuckDays||14, list=bd.stuckList||[], known=(t.trusted||0)+(t.close||0), stuck=t.stuck!=null?t.stuck:list.length;
    const steps=[["新認識",t.newly||0],["熟悉",t.familiar||0],["信任",t.trusted||0],["親近",t.close||0]], per=Math.max(1,Math.ceil(Math.max(...steps.map((s)=>s[1]))/72));
    const lines=!(t.people||0)?["還沒有人跟寧寧變熟。","開始聊天以後，這裡就會長出來。"]:known?[`${n(known)} 個人已經信任寧寧。`,`${n(t.newly||0)} 個人還在剛認識。`]:[`${n(t.people)} 個人正在認識寧寧。`,"還沒有人走到信任。"];
    return head(lines,rangeSeg())+`<div class="grid enter">
      ${steps.map(([label,c],i)=>`<section class="card c3 mid"><h2 class="t">${label}</h2><div class="big"><span>${n(c)}</span><small>人</small></div><div class="dots push" aria-hidden="true">${Array.from({length:Math.ceil(c/per)},(_,k)=>`<i style="--i:${k};opacity:${(0.4+i*0.2).toFixed(1)}"></i>`).join("")}</div>${per>1?`<span class="sub small">${esc(`一個圓點是 ${per} 個人`)}</span>`:""}</section>`).join("")}
      ${facts([{ label:"平均記得幾件事", value:bd.avgMemories==null?"–":Number(bd.avgMemories).toFixed(1), unit:"件", sub:"只算件數，不看內容" },{ label:"停在剛認識", value:n(stuck), unit:"人", sub:`用了超過 ${stuckDays} 天` },{ label:"多久變熟", value:bd.upgradeDays==null?"–":n(bd.upgradeDays), unit:bd.upgradeDays==null?"":"天", sub:bd.upgradeDays==null?"還沒有記錄這個時間":"從新認識到熟悉" }])}
      <section class="card c12 tbl-card"><div class="card-head"><div><h2>一直停在剛認識的</h2><div class="card-note">用得最久的排前面</div></div></div>${list.length?tableHTML(["長輩","家庭","記得幾件事","用了幾天","最近聊天"],withNames(list).map((p)=>[strong(p.displayName),esc(p.familyName),n(p.memories||0),daysPill(p.daysSinceJoin,stuckDays*2),p.lastTalkAt?esc(fmtTime(p.lastTalkAt)):dash])):emptyBox("沒有人停在剛認識。")}</section></div>`+principle(bd.principle||"");
  }

  // ══════════ 營收・花費（2026-12-28）══════════
  // 每週一從 Google 帳單抄進來的數字。沒有紀錄、讀不到、太久沒更新三種都要講出來，不能畫成 0。
  const COST_LOW=500, COST_STALE_DAYS=10, COST_BAR=120, AI_BILLING_URL="https://aistudio.google.com/billing";
  const costMonth=(row,size)=>new Intl.DateTimeFormat(ADMIN_FORMAT_LOCALE,{timeZone:"UTC",month:size||"long"}).format(new Date(`${row.month}-01T00:00:00Z`));
  const costDay=(d)=>fmtDay(`${d}T04:00:00Z`);
  const costNow=()=>((D().costs||{}).months||[])[0]||null;
  const costOpen=(row)=>row.asOf.slice(0,7)===row.month&&new Date(Date.parse(row.asOf)+86400000).getUTCDate()!==1; // 這個月還沒過完
  const costDate=(row)=>costOpen(row)?`${costMonth(row)}（到 ${costDay(row.asOf)}）`:costMonth(row);
  const signedMoney=(v)=>v<0?`−${fmtMoney(-v)}`:fmtMoney(v);
  // AI 的錢：gone＝照之前的用量應該已經用完；low＝快用完
  function aiMoney(){
    const left=(D().costs||{}).aiBalance; if(!left) return "";
    if(left.amountTwd<=0||(left.lastsUntil&&taipeiDay(`${left.lastsUntil}T04:00:00Z`)<taipeiDay(Date.now()))) return "gone";
    return left.amountTwd<COST_LOW?"low":"";
  }
  function costHeadline(){
    if(unread("costs")) return "花費暫時讀不到。";
    if(aiMoney()) return aiMoney()==="gone"?"AI 的錢可能已經用完了。":`AI 只剩 ${fmtMoney(D().costs.aiBalance.amountTwd)}，該儲值了。`;
    const now=costNow();
    if(!now) return "還沒有花費紀錄。";
    return costOpen(now)?`${costMonth(now)}到 ${costDay(now.asOf)} 花了 ${fmtMoney(now.totalTwd)}。`:`${costMonth(now)}花了 ${fmtMoney(now.totalTwd)}。`;
  }
  function costCards(){
    const c=D().costs||{}, months=c.months||[], now=costNow(), left=c.aiBalance, db=c.database;
    if(unread("costs")||!now) return `<section class="card c12"><h2 class="t">每個月花多少</h2>${emptyBox(unread("costs")?"這一格暫時讀不到。":"還沒有花費紀錄，每週一會自動記一次。")}</section>`;
    const max=Math.max(1,...months.map((m)=>m.totalTwd)), ageOf=(d)=>taipeiDay(Date.now())-taipeiDay(`${d}T04:00:00Z`), age=ageOf(now.asOf), money=aiMoney(), net=(Number(subM().mrr)||0)-now.totalTwd;
    const key=(cls,name,v)=>`<span><i class="${cls}" aria-hidden="true"></i><span>${name}</span> <span>${n(Math.round(v))}</span></span>`;
    // 由舊到新，左到右；一個月一根，紫＝AI、灰＝雲端主機
    const cols=months.slice().reverse().map((m)=>`<li><b>${n(Math.round(m.totalTwd))}</b><i class="cloud" style="height:${m.cloudTwd/max*COST_BAR}px"></i><i class="ai" style="height:${m.aiTwd/max*COST_BAR}px"></i><span>${esc(costOpen(m)?`到 ${costDay(m.asOf)}`:costMonth(m,"short"))}</span><span class="sr-only"><span>AI</span> ${n(Math.round(m.aiTwd))} <span>雲端主機</span> ${n(Math.round(m.cloudTwd))}</span></li>`).join("");
    const until=money==="gone"?"可能已經用完了，該儲值了。":money&&left.lastsUntil?`快用完了，大約用到 ${costDay(left.lastsUntil)}。`:money?"快用完了，該儲值了。":left&&left.lastsUntil?`照最近的用量，大約用到 ${costDay(left.lastsUntil)}`:"還算不出能用多久。";
    const spend=`<section class="card c8 mid"><h2 class="t">每個月花多少</h2>
        <div class="cost"><div class="cost-now"><div><div class="big">${esc(fmtMoney(now.totalTwd))}</div><span class="sub">${esc(costDate(now))}</span></div><div class="cost-key">${key("ai","AI",now.aiTwd)}${key("cloud","雲端主機",now.cloudTwd)}</div>
          <div><b class="fact">${esc(`${net<0?"賠":"賺"} ${fmtMoney(Math.abs(net))}`)}</b><span class="sub">每月收入減掉這段花費，沒扣蘋果抽成</span></div></div><ol class="cost-cols">${cols}</ol></div>
        <p class="sub small push padtop">${age>COST_STALE_DAYS?`<span class="danger-text">${esc(`已經 ${n(age)} 天沒更新。`)}</span> `:""}<span>${esc(`Google 帳單的數字，${costDay(now.asOf)} 記的，每週一更新。`)}</span>${db?` <span>${esc(`資料庫月費 US$${db.amountUsd} 另外算。`)}</span>`:""}</p></section>`;
    const wallet=`<section class="card ${money?"risk":"talk"} c4"><h2 class="t">AI 還剩多少錢</h2>${left?`<div class="big gap12">${esc(signedMoney(left.amountTwd))}</div><p class="gap12">${esc(until)}</p>`:emptyBox("還沒有餘額紀錄。")}
        <div class="push padtop"><p class="sub small">${left?(ageOf(left.asOf)>COST_STALE_DAYS?`<span class="danger-text">${esc(`已經 ${n(ageOf(left.asOf))} 天沒更新，可能剩更少。`)}</span> `:`<span>${esc(`${costDay(left.asOf)} 記的。`)}</span> `):""}<span>用完的話，聊聊會整個停掉。</span></p><a class="btn gap12" href="${AI_BILLING_URL}" target="_blank" rel="noopener">去儲值</a></div></section>`;
    return money?wallet+spend:spend+wallet; // 快沒錢時先講錢，手機上才看得到
  }

  // ══════════ 營收・收入 ══════════
  function renderSubscription(){
    const sm=subM(), s=activeSubs(), accts=(D().accounts||{}).accounts||[], left=sumOf(accts.map((a)=>a.points)), count=planCounts(accts), win=sm.windowDays||state.range, road=roadCounts(), gifts=sm.unpaidGrants||{};
    const lines=s.plus+s.pro?[`每月收入 ${fmtMoney(sm.mrr)}。`,!s.pro?`${n(s.plus)} 戶 Plus，照牌價估。`:!s.plus?`${n(s.pro)} 戶 Pro，照牌價估。`:`${n(s.plus)} 戶 Plus、${n(s.pro)} 戶 Pro，照牌價估。`]:["還沒有月費收入。"];
    lines[1]=costHeadline();
    const slider=(id,label,v)=>`<label><span class="t"><span>${label}</span><span class="nowrap"><span id="${id}Out"></span> <span>戶</span></span></span><input type="range" id="${id}" min="0" max="${Math.max(300,v*2)}" value="${v}"></label>`;
    const a=loadAssume(), field=(id,label,v)=>`<label class="field"><span>${label}</span><input type="number" min="0" id="${id}" value="${v}"></label>`;
    return head(lines,rangeSeg())+`<div class="grid enter tint">
      ${costCards()}
      <section class="card pay c8 mid"><div class="t wraps"><h2 class="t">試算：再多幾戶會怎樣</h2><span class="sub nowrap">${esc(`現在 ${fmtMoney(sm.mrr||0)}`)}</span></div><div class="big sim"><small class="pre">NT$</small><span id="simOut">–</span><small>每月</small></div>
        <div class="pair push">${slider("aPlusCount",`Plus ${n(a.plusPrice)} 元`,s.plus)}${slider("aProCount",`Pro ${n(a.proPrice)} 元`,s.pro)}</div></section>
      <section class="card c4"><h2 class="t">還沒用完的分鐘</h2><div class="big"><span>${n(left)}</span><small>分鐘</small></div><p class="sub push">${esc(accts.length?`${n(accts.length)} 戶合計，平均一戶 ${n(Math.round(left/accts.length))} 分鐘`:"還沒有真實用戶")}</p></section>
      ${facts([
        { label:"新增訂閱", value:n(sm.newSubscriptions), unit:"戶", sub:`近 ${win} 天` },
        { label:"加買分鐘", value:n(sm.pointsPurchases), unit:"筆", sub:`共 ${n(sm.pointsTotal)} 分鐘` },
        { label:"新註冊", value:n(sm.registrations), unit:"戶", sub:`近 ${win} 天` },
        { label:"註冊後付費", value:road[0]?pct(road[3]/road[0]):"–", sub:road[0]?`${n(road[0])} 戶裡有 ${n(road[3])} 戶，目標 8% 以上`:"目標 8% 以上" },
        { label:"退訂", value:"–", sub:"還沒接上退訂紀錄" },
      ])}
      ${[["免費","mute",count.free,"NT$0","註冊送一次 5 分鐘","提醒與心情免費用"],["Plus","pay",count.plus,"NT$599","每月 100 分鐘","家庭圈最多 4 人"],["Pro","talk",count.pro,"NT$1,199","每月 200 分鐘","家庭圈最多 12 人"]].map(([t,c,v,price,x,y])=>`<section class="card ${c} c4 third"><h2 class="t"><span>${t}</span><span class="nowrap"><span>${n(v)}</span> <span>戶</span></span></h2><p class="fact gap12"><span>${price}</span><small>每月</small></p><p class="gap12">${x}<br>${y}</p></section>`).join("")}
      <details class="card c12 more"><summary>算一算，花多少錢找客人划算</summary><p class="sub gap12">這裡是規劃用的試算，不是真的營運數字。</p>
        <div class="assume-grid gap20">${field("aPlusPrice","Plus 月費（NT$）",a.plusPrice)}${field("aProPrice","Pro 月費（NT$）",a.proPrice)}${field("aNewPaid","這個月新增付費（戶）",a.newPaid)}${field("aMarketing","這個月行銷花費（NT$）",a.marketing)}${field("aLifeMonths","平均會訂幾個月",a.lifeMonths)}</div>
        <div id="assumeOut" class="facts gap20" role="status"></div></details>
    </div>`+(gifts.enterprise||gifts.admin?`<p class="foot-note">${esc(`每月收入只算本人付的月費。企業席次 ${n(gifts.enterprise)} 戶、後台送的 ${n(gifts.admin)} 戶不算在內。`)}</p>`:"")+principle("月費照牌價算，沒扣蘋果抽成，年繳也照月費算。實際入帳以 App Store Connect 為準。免費、Plus、Pro 的戶數含企業席次。");
  }

  // ══════════ 營收・從註冊到付費：一條路 ══════════
  const ROAD = [["registered","註冊"],["firstCall","撥第一通"],["firstChat","真的聊上"],["paid","付費"]];
  const ROAD_TITLE = ["註冊的是誰","第一通打得通嗎","聊上以後會不會回來","誰付了錢"];
  function roadCounts(){ const f=growth().funnel||[]; return ROAD.map(([k])=>Number((f.find((s)=>s.step===k)||{}).count)||0); }
  // 最該看的一步＝走不下去的「比例」最高的那步（看戶數會被第一步的大人數蓋過去）
  function worstStage(){ const c=roadCounts(), rate=[0,1,2].map((k)=>c[k]?Math.max(0,c[k]-c[k+1])/c[k]:0), top=Math.max(...rate); return top>0?rate.lastIndexOf(top):-1; }
  function roadStage(){ const v=state.tabs.roadStage; return v==null?Math.max(0,worstStage()):v; }
  function stageBody(){
    const i=roadStage(), g=growth(), sm=subM(), st=g.stickiness||{}, accts=(D().accounts||{}).accounts||[], c=roadCounts();
    if(i===0){
      const by={}; accts.forEach((a)=>{ const l=localeLabel(accountLocaleContext(a).conversationLocale); by[l]=(by[l]||0)+1; });
      const rows=Object.entries(by).sort((a,b)=>b[1]-a[1]);
      return `<section class="card fam c7 mid"><h2 class="t">用哪一種語言聊</h2><div class="push">${rows.length?meters(rows,"戶"):emptyBox("還沒有真實用戶。")}</div></section>
        <section class="card grow c5"><h2 class="t">新註冊</h2><div class="big"><span>${n(sm.registrations)}</span><small>戶</small></div><p class="sub push">${esc(`近 ${sm.windowDays||state.range} 天`)}</p></section>`;
    }
    if(i===1) return dayCard("calls","talk c7 mid","撥出",150)+failedCard("c5");
    if(i===2) return dayCard("talk","talk c5 mid","聊聊",150,"talk")+`<section class="card grow c4"><h2 class="t">隔幾天還會回來</h2>${retentionBars(true)}</section>
        <section class="card c3"><h2 class="t">平均用幾天</h2><div class="big"><span>${st.avgActiveDays==null?"–":Number(st.avgActiveDays).toFixed(1)}</span><small>天</small></div><div class="push"><div class="meter"><i style="width:${Math.min(100,Math.round((st.rate||0)*100))}%"></i></div><p class="sub small gap12">${esc(`近 ${g.windowDays||state.range} 天裡，每個人有幾天真的用到`)}</p></div></section>`;
    const ff=g.freeMinutesFunnel, steps=ff&&Array.isArray(ff.steps)?ff.steps:[], names={ received:"拿到", started:"開始用", usedUp:"用完", paid:"其中付費的" }, got=(steps.find((s)=>s.step==="received")||{}).count||0;
    return `<section class="card med c7 mid"><h2 class="t">送的 5 分鐘，帶來多少人付費</h2><div class="push">${got?meters(steps.map((s)=>[names[s.step]||s.label,s.count||0]),"戶"):emptyBox("還沒有人拿到送的 5 分鐘。")}</div>${ff&&ff.paidWithoutUsingUp?`<p class="sub small gap12">${esc(`另外 ${n(ff.paidWithoutUsingUp)} 戶還沒用完就先付費`)}</p>`:""}</section>
        <a class="card pay c5" href="#subscription"><span class="t"><span class="lead"><span>每月收入</span>${icon("arrow")}</span></span>${moneyBig(sm.mrr)}${planBar()}<span class="sub gap20">${esc(c[0]?`註冊的人有 ${pct(c[3]/c[0])} 付費`:"還沒有人註冊")}</span></a>`;
  }
  function renderGrowth(){
    const g=growth(), c=roadCounts(), i=roadStage(), worst=worstStage(), gone=worst<0?0:c[worst]-c[worst+1];
    if(!c[0]) return head(["還沒有人註冊。","有人註冊，這條路就會長出來。"])+firstOne("talk","第一戶註冊以後，會從左邊開始往右走：撥電話、聊上、付費。")+principle(g.principle||"");
    setBoard(usage().daily,talkSeries());
    return head([`${n(c[0])} 戶註冊，${n(c[3])} 戶付費。`,worst===0?`註冊的 ${n(c[0])} 戶裡，${n(gone)} 戶還沒撥第一通。`:worst===1?`撥過的 ${n(c[1])} 戶裡，${n(gone)} 戶還沒真的聊上。`:worst===2?`聊上的 ${n(c[2])} 戶裡，${n(gone)} 戶還沒付費。`:"沒有人停在半路。"])+`<div class="grid enter"><section class="card road c12">
      <div class="steps" role="group" aria-label="走到哪一步">${ROAD.map(([,t],k)=>`<button type="button" data-stage="${k}" aria-pressed="${k===i}"><span class="nm">${t}</span><span class="big"><span>${n(c[k])}</span><small>戶</small></span><span class="sub small">${esc(k?(c[k-1]?`上一步的 ${pct(c[k]/c[k-1])}`:"—"):"從上架到現在")}</span></button>`).join("")}</div>
      <div class="river" id="river"></div><p class="sub small road-note">圓點是示意，不是即時人數</p></section></div>
      <div class="head stage-head"><h2 id="stageTitle">${ROAD_TITLE[i]}</h2><div class="scrollx">${rangeSeg()}</div></div>
      <div class="grid enter tint" id="stageBody">${stageBody()}</div>`+principle(g.principle||"");
  }
  function pickStage(i){
    if(i===roadStage()) return; state.tabs.roadStage=i; hoverDay=null;
    document.querySelectorAll("#pageRoot .steps [data-stage]").forEach((b)=>b.setAttribute("aria-pressed",String(+b.dataset.stage===i)));
    document.querySelectorAll("#river .post").forEach((p)=>p.classList.toggle("on",+p.dataset.stage===i));
    $("stageTitle").textContent=ROAD_TITLE[i]; $("stageBody").innerHTML=stageBody(); $("pageRoot").classList.remove("still"); paintDay(true); growBars();
  }
  // 路的寬度＝戶數。往前走的留在上面，停下來的往下彎；小圓點一顆是一戶（人多時取樣）。
  let roadFrame=0;
  function drawRoad(){
    cancelAnimationFrame(roadFrame); const box=$("river"); if(!box) return;
    const c=roadCounts(), W=box.clientWidth, H=box.clientHeight-8, wide=W>700, pw=12, col=(W-(window.innerWidth>760?200:62))/3, top=16, full=H*0.66, h=c.map((v)=>Math.min(1,v/c[0])*full), passes=[], drops=[]; let s="";
    for(let i=0;i<3;i++){
      const x0=i*col+pw, x1=(i+1)*col, a=h[i], b=h[i+1], dx=x0+col*0.52, dh=Math.max(0,a-b), fat=Math.min(dh,60), gone=Math.max(0,c[i]-c[i+1]);
      if(dh>1) s+=`<path class="drop" d="M${x0},${top+b} C${x0+col*.28},${top+b} ${dx-col*.2},${H-40-fat} ${dx},${H-40-fat} L${dx},${H-40} C${dx-col*.3},${H-40} ${x0+col*.16},${top+a} ${x0},${top+a}Z"/><text x="${wide?dx+12:x0}" y="${wide?H-40-fat/2+6:H-14}">${esc(wide?`停在這裡 ${n(gone)} 戶`:`停 ${n(gone)} 戶`)}</text>`;
      if(b>0) s+=`<rect class="flow" x="${x0}" y="${top}" width="${x1-x0}" height="${b}"/>`;
      passes.push([x0,x1,b]); drops.push([x0,dx,b,dh,fat]);
    }
    const posts=c.map((v,i)=>`<rect class="post${i===roadStage()?" on":""}" data-stage="${i}" x="${i*col}" y="${top}" width="${pw}" height="${Math.max(h[i],pw)}" rx="${pw/2}"/>`).join("");
    box.innerHTML=`<svg viewBox="0 0 ${W} ${H}" aria-hidden="true">${s}${posts}</svg><canvas aria-hidden="true"></canvas>`;
    if(calmMotion.matches) return;
    const cv=box.querySelector("canvas"), dpr=Math.min(2,window.devicePixelRatio||1), g=cv.getContext("2d"); cv.width=W*dpr; cv.height=H*dpr; g.scale(dpr,dpr);
    const count=Math.min(wide?60:30,c[0]), ease=(t)=>t*t*(3-2*t);
    const dots=Array.from({length:count},(_,i)=>{ const rank=(i+.5)/count; let last=0; for(let k=1;k<4;k++) if(rank*c[0]<c[k]) last=k; return { rank, last, t:((i*0.618)%1)*(last+1), v:.0016+((i*0.377)%1)*.0011 }; });
    let before=0;
    const tick=(now)=>{
      if(!cv.isConnected) return;
      const pace=before?Math.min(4,(now-before)/16.7):1; before=now; g.clearRect(0,0,W,H);
      dots.forEach((o)=>{
        o.t+=o.v*pace; if(o.t>Math.min(3,o.last+1)) o.t=0;
        if(o.t>=3) return;
        const i=Math.min(2,Math.floor(o.t)), u=o.t-i, y0=top+Math.max(6,o.rank*full); let x,y,alpha=1;
        if(i<o.last){ const p=passes[i]; x=p[0]+(p[1]-p[0])*u; y=Math.min(y0,top+Math.max(4,p[2]-4)); }
        else{ const [a,b,passed,dh,fat]=drops[i], k=dh?Math.min(1,Math.max(0,(y0-top-passed)/dh)):.5; x=a+(b-a)*u; y=y0+(H-40-fat+fat*(.15+.7*k)-y0)*ease(u); alpha=1-Math.max(0,u-.75)*4; }
        g.globalAlpha=Math.max(0,alpha); g.fillStyle=i<o.last?"#17171A":"#6C6875"; g.beginPath(); g.arc(x,y,wide?3.5:2.4,0,7); g.fill();
      });
      roadFrame=requestAnimationFrame(tick);
    };
    roadFrame=requestAnimationFrame(tick);
  }

  // ══════════ 系統紀錄（右上角圖示進來） ══════════
  const EVENT_ZH={ admin_costs_recorded:"記下花費", admin_credits_granted:"後台發分鐘", admin_plan_changed:"後台改方案", admin_subscription_extended:"後台延長天數", admin_test_account_deleted:"刪除測試帳號",
    admin_test_account_flag_changed:"改測試標記", apple_server_notification_applied:"蘋果通知已套用", apple_server_notification_rejected:"蘋果通知沒通過", apple_transaction_rejected:"蘋果付款沒通過",
    apple_transaction_verified:"蘋果付款確認", credits_consumed_directly:"扣分鐘", credits_granted:"加分鐘", enterprise_billing_settings_updated:"改開票設定", enterprise_client_created:"新增企業客戶",
    enterprise_seat_code_redeemed:"用了開通碼", entitlements_changed:"權益變動", family_relay:"家人傳話", google_transaction_rejected:"Google 付款沒通過", google_transaction_verified:"Google 付款確認",
    health_alert:"健康提醒", subscription_event_accepted:"訂閱變動", subscription_expired_access_revoked:"訂閱到期" };
  function renderRecords(){
    const smAll=(D().summaries||{}).recent||[], auAll=(D().audit||{}).recent||[], tx=(creditsSummary().recentTransactions||[]).slice(0,10), ws=creditsSummary().walletSummary||{};
    const smQ=(state.tabs.recordsSummarySearch||"").trim().toLowerCase(), auQ=(state.tabs.recordsAuditSearch||"").trim().toLowerCase();
    const sm=smQ?smAll.filter((s)=>((s.summary||"")+" "+(s.memoryTags||[]).join(" ")).toLowerCase().includes(smQ)):smAll;
    const au=auQ?auAll.filter((e)=>[e.eventType,EVENT_ZH[e.eventType],e.targetId,e.accountId,e.targetTable].join(" ").toLowerCase().includes(auQ)):auAll;
    const search=(id,label,hint)=>`<input class="tbl-search" id="${id}" type="search" aria-label="${label}" placeholder="${hint}">`;
    const none=emptyBox("找不到符合的紀錄。");
    return head(["系統紀錄。","追查事情的時候才需要看。"])+`<div class="grid enter">
      ${safetyRecordHTML()}
      <section class="card c12 tbl-card"><div class="card-head"><div><h2>系統操作紀錄</h2><div class="card-note">系統跟後台動過什麼</div></div>${auAll.length?search("recordsAuditSearch","搜尋事件類型、對象或資料表","搜尋事件或對象"):""}</div>${!auAll.length?emptyBox(unread("audit")?"這一格暫時讀不到。":"還沒有操作紀錄。"):au.length?tableHTML(["時間","事件","對象"],au.slice(0,25).map((e)=>[`<span class="sub">${esc(fmtTime(e.createdAt))}</span>`,EVENT_ZH[e.eventType]?`<b title="${esc(e.eventType)}">${esc(EVENT_ZH[e.eventType])}</b>`:`<b data-i18n-skip>${esc(e.eventType||"–")}</b>`,`<span class="code" data-i18n-skip>${esc(e.targetId||e.accountId||"–")} · ${esc(e.targetTable||"–")}</span>`])):none}</section>
      <section class="card c7 tbl-card"><div class="card-head"><div><h2>聊天摘要</h2><div class="card-note">只有示範帳號，真實用戶的聊天不放進後台</div></div>${smAll.length?search("recordsSummarySearch","搜尋聊天摘要內容或標籤","搜尋摘要"):""}</div>${!smAll.length?emptyBox(unread("summaries")?"這一格暫時讀不到。":"還沒有聊天摘要。"):sm.length?`<div class="rows">${sm.slice(0,15).map((s)=>`<div class="row-item"><div class="ri-body"><div class="sub">${esc(fmtTime(s.createdAt))}</div><div data-i18n-skip>${esc(s.summary||"")}</div><div class="tag-row">${(s.memoryTags||[]).map((t)=>`<span class="pill mute" data-i18n-skip>${esc(t)}</span>`).join("")}${s.safetyRelevant?'<span class="pill bad">涉及安全</span>':""}</div></div></div>`).join("")}</div>`:none}</section>
      <section class="card c5"><div class="card-head"><div><h2>分鐘進出</h2><div class="card-note">只有示範帳號，給工程核對用</div></div></div>${ws.total!=null?meters([["方案附的",ws.includedMonthly||0],["自己加買的",ws.purchased||0]],"分"):""}${tx.length?`<div class="rows gap20">${tx.map((t)=>`<div class="row-item"><div class="ri-body"><span>${esc(zh(CREDIT_ZH,t.reason||t.transactionType||t.type,"分鐘異動"))}</span><div class="sub">${esc(fmtTime(t.createdAt||t.occurredAt||t.time))}</div></div><b class="nowrap">${Number(t.amount)>0?"+":""}${n(t.amount||0)}</b></div>`).join("")}</div>`:emptyBox("還沒有分鐘進出。")}</section></div>
      <p class="foot-note links"><a href="/" target="_blank" rel="noopener">App 本體</a><a href="https://munea.net" target="_blank" rel="noopener">官網</a><a href="/privacy.html" target="_blank" rel="noopener">隱私權</a></p>`;
  }

  // data-label 帶欄名到每個 td——手機版靠 CSS 把 table 轉「一列一卡」的堆疊卡片（見 admin.css .table-wrap 手機規則），
  // 不必每頁另寫一份卡片版 markup；欄名是空字串（多半是操作鈕/勾選框欄）就不印 label、卡片內靠右顯示。
  function tableHTML(cols, rows, rowClasses){
    return `<div class="table-wrap"><table><thead><tr>${cols.map((c)=>`<th scope="col">${c?esc(c):'<span class="sr-only">操作</span>'}</th>`).join("")}</tr></thead><tbody>${rows.map((r,i)=>`<tr class="${(rowClasses&&rowClasses[i])||""}">${r.map((c,j)=>`<td data-label="${esc(cols[j]||"")}"><div class="cell">${c}</div></td>`).join("")}</tr>`).join("")}</tbody></table></div>`;
  }

  function openAcctDetail(idx){
    const a=((D().accounts||{}).accounts||[])[idx]; if(!a) return;
    const p=a.primaryPerson||{},f=a.familyGroup||{},c=a.companion||{},m=a.familyMembers||{},u=a.usage||{};
    const planTxt={pro:"Pro",plus:"Plus",free:"免費"}[a.plan||"free"]||"免費";
    // 不再顯示「在線／離線」，改講對閒置清除有意義的話：多久沒上線、還剩幾天
    const idle=idleDays(a);
    const idleTxt=(neverOpened(a)?"還沒開過 App":"")||(idle==null?"沒有活動紀錄":(idle<=0?"今天有動作":`${idle} 天沒動作`));
    const purgeTxt=(a.plan||"free")!=="free"?"付費方案不會清除":idle==null?"—":(RETENTION_DAYS-idle<=0?"已達自動清除門檻":`剩 ${RETENTION_DAYS-idle} 天`);
    const mins=Math.round(u.totalMinutes||0);
    const ctx=accountLocaleContext(a);
    const o=a.owner||{};
    const nm=acctPersonName(a,"帳號");
    const life=u.lifetimeMinutes, month=u.monthMinutes;
    // 排版分三層（2026-07-30 Edward：這樣看很醜又不舒服）——
    // ① 標頭回答「這是誰」② 三個大數字回答「用得多不多、剩多少」
    // ③ 其餘收成分組條列。19 個一模一樣的色塊平鋪沒有主次，資訊全在卻看不出重點。
    const stat=(label,value,unit,note,tone)=>`<div class="astat${tone?" "+tone:""}">
      <div class="astat-label">${esc(label)}</div>
      <div class="astat-value">${esc(value)}${unit?`<span class="astat-unit">${esc(unit)}</span>`:""}</div>
      <div class="astat-note">${note||""}</div></div>`;
    const rows=(title,items)=>`<section class="acct-block">
      <h4 class="acct-block-title">${esc(title)}</h4>
      <dl class="acct-rows">${items.filter(Boolean).map(([k,v,dim])=>`<div class="acct-row">
        <dt>${esc(k)}</dt><dd>${esc(v)}${dim?`<span class="acct-dim">${esc(dim)}</span>`:""}</dd></div>`).join("")}</dl></section>`;

    const body=`<div class="acct-head">
        <span class="acct-avatar" style="background:var(--${acctTint(nm)})" aria-hidden="true">${esc(acctInitial(nm))}</span>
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
      <div class="modal-actions"><button type="button" class="btn-ghost btn-sm" data-open-action="grant">發分鐘</button><button type="button" class="btn-ghost btn-sm" data-open-action="plan">改方案</button><button type="button" class="btn-ghost btn-sm" data-open-action="extend">延長天數</button><button type="button" class="btn-ghost btn-sm" data-open-action="testflag">${a.isTestAccount?"取消測試標記":"標記為測試帳號"}</button>${a.isTestAccount?'<button type="button" class="btn-ghost btn-sm danger" data-open-action="delete">永久刪除</button>':""}</div>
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
  function entArrived(pages){ if(pages.includes(state.page)) renderPage(state.page); else refreshTodo(); }
  function ensureEnterpriseClientsLoaded(){
    const c=state.tabs.entClientsList||(state.tabs.entClientsList={status:"idle",data:null,error:null});
    if(c.status==="idle"){
      c.status="loading";
      const token=state.token||readAdminToken(), base=state.base||initialBaseUrl();
      postAdmin(base, token, "/admin/enterprise/clients", {})
        .then((p)=>{ c.status="ready"; c.data=p; entArrived(["enterpriseClients","enterprisePayments"]); })
        .catch((e)=>{ c.status="error"; c.error=(e&&e.message)||"fail"; entArrived(["enterpriseClients"]); });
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
        .then((p)=>{ c.status="ready"; c.data=p; entArrived(["enterprisePayments"]); })
        .catch((e)=>{ c.status="error"; c.error=(e&&e.message)||"fail"; entArrived(["enterprisePayments"]); });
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
        .then((p)=>{ c.status="ready"; c.data=p; entArrived(["enterpriseClients","enterprisePayments","enterpriseBillingSettings"]); })
        .catch((e)=>{ c.status="error"; c.error=(e&&e.message)||"fail"; entArrived(["enterpriseBillingSettings"]); });
    }
    return c;
  }
  function reloadEnterpriseBillingSettings(){ state.tabs.entBillingSettings={status:"idle",data:null,error:null}; return ensureEnterpriseBillingSettingsLoaded(); }

  // ── 畫面 1・企業客戶（一家一張卡，一格＝一個席次） ──
  function seatGrid(x){
    const cap=Number(x.seatQuota||0), used=Number(x.activeSeats||0);
    if(!cap) return `<p class="sub">合約還沒填席次上限</p>`;
    if(cap>120) return `<div class="meter seat-meter"><i style="width:${Math.min(100,used/cap*100)}%"></i></div>`;
    return `<div class="seats" role="img" aria-label="${esc(`${used}／${cap} 席在用`)}">${Array.from({length:Math.max(cap,used)},(_,i)=>`<i${i<used?' class="u"':""}></i>`).join("")}</div>`;
  }
  function renderEnterpriseClients(){
    const c=ensureEnterpriseClientsLoaded();
    const guard=entLoadingOrErrorCard(c.status,c.error,"企業客戶","data-ent-retry-clients");
    if(guard) return guard;
    const clients=entClients(), sum=(k)=>sumOf(clients.map((x)=>x[k])), late=clients.filter((x)=>x.statusLight==="overdue");
    const buttons=`<div class="btn-row"><button type="button" class="btn-ghost" data-ent-import-open>匯入名單</button><button type="button" class="btn" data-ent-new-client>新增客戶</button></div>`;
    if(!clients.length) return head(["還沒有企業客戶。","談成第一家，這裡就會長出來。"],buttons)+entBillingSettingsWarningHTML();
    const lines=[`${n(clients.length)} 家機構，${n(sum("seatQuota"))} 個席次用了 ${n(sum("activeSeats"))} 個。`,late.length?`${n(late.length)} 家逾期還沒付款，一共 ${fmtMoney(sumOf(late.map((x)=>x.outstandingTwd)))}。`:`這個月大約請款 ${fmtMoney(sum("estimatedMonthlyTwd"))}。`];
    return head(lines,buttons)+entBillingSettingsWarningHTML()+`<div class="grid enter">${clients.map((x)=>`<section class="card c6 client">
      <div class="card-head"><div><h2 data-i18n-skip>${esc(x.name||"–")}</h2><div class="card-note">${esc(`合約 ${fmtDate(x.contractStart)} 到 ${fmtDate(x.contractEnd)}`)}${x.taxId?` <span>${esc(`統編 ${x.taxId}`)}</span>`:""}</div></div>${entStatusPill(x.statusLight)}</div>
      <div class="big"><span>${n(x.activeSeats||0)}</span><small>${esc(`／${n(x.seatQuota||0)} 席在用`)}</small></div>${seatGrid(x)}
      ${x.waitingSeats||x.graceSeats?`<div class="tag-row gap12">${x.waitingSeats?`<span class="pill warn">${esc(`等待接手 ${n(x.waitingSeats)}`)}</span>`:""}${x.graceSeats?`<span class="pill warn">${esc(`緩衝期 ${n(x.graceSeats)}`)}</span>`:""}</div>`:""}
      <div class="client-foot push"><div><span class="sub">${esc(`這個月大約 ${fmtMoney(x.estimatedMonthlyTwd)}`)}</span>${Number(x.outstandingTwd||0)>0?`<br><b class="danger-text">${esc(x.overdueDays?`欠 ${fmtMoney(x.outstandingTwd)}，逾期 ${n(x.overdueDays)} 天`:`欠 ${fmtMoney(x.outstandingTwd)}`)}</b>`:""}</div><button type="button" class="btn-ghost" data-ent-view="${esc(x.id)}" aria-label="查看 ${esc(x.name||"")} 明細">查看</button></div></section>`).join("")}
      <div class="c12" id="entClientActionNote"></div>${entCodesOverviewCard(clients,(c.data||{}).codesOverview)}</div>`;
  }
  // 開通碼總覽（2026-12-02）：全平台一眼看出「碼發出去了、有沒有人真的打開」。
  // 只顯示公司、據點、時間、碼的末兩碼——長輩姓名電話與完整開通碼不上這張卡。
  function entCodesOverviewCard(clients, ov){
    const withCodes=clients.filter((x)=>Number((x.codes||{}).issued||0)>0), t=(ov&&ov.totals)||{issued:0,redeemed:0,unused:0,released:0}, recent=(ov&&ov.recentRedemptions)||[];
    if(!withCodes.length) return `<section class="card c12"><h2 class="t">開通碼</h2>${emptyBox("還沒有發過開通碼。點進一家機構，按「產生開通碼」就能發。")}</section>`;
    return `<section class="card ${recent.length?"c8":"c12"} tbl-card"><div class="card-head"><div><h2>開通碼</h2><div class="card-note">${esc(`發了 ${n(t.issued||0)} 組，${n(t.redeemed||0)} 組有人用，${n(t.unused||0)} 組還沒用，${n(t.released||0)} 組收回`)}</div></div></div>${tableHTML(["機構","已發","有人用","還沒用","最近一次"],withCodes.map((x)=>{ const k=x.codes||{}; return [`<b data-i18n-skip>${esc(x.name||"–")}</b>`,n(k.issued||0),n(k.redeemed||0),n(k.unused||0),k.lastRedeemedAt?esc(fmtTime(k.lastRedeemedAt)):'<span class="sub">還沒有人用</span>']; }))}</section>`
      +(recent.length?`<section class="card c4"><h2 class="t">最近開通</h2><div class="rows gap12">${recent.slice(0,6).map((r)=>`<div class="row-item"><div class="ri-body"><b data-i18n-skip>${esc(r.clientName||"–")}${r.siteLabel?`・${esc(r.siteLabel)}`:""}</b><div class="sub"><span>${esc(fmtTime(r.redeemedAt))}</span>${r.codeTail?` <span>${esc(`碼尾 ${r.codeTail}`)}</span>`:""}</div></div></div>`).join("")}</div></section>`:"");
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
    const back=`<button type="button" class="btn-ghost back" data-goto="enterpriseClients">回到客戶</button>`;
    if(!clientId) return `${back}${card("企業客戶明細","",emptyBox("請先從列表選擇一家公司。"))}`;
    const ed=state.tabs.entDetail||{};
    if(ed.clientId!==clientId || ed.status==="loading") return `${back}${card("企業客戶明細","讀取中",skeletonBox("讀取這家公司的資料中…"))}`;
    if(ed.status==="error") return `${back}${card("企業客戶明細","",`<div class="ops-notice error" role="alert"><strong>讀不到這家公司的資料</strong>${esc(explainErr(ed.error))}</div><button type="button" class="btn-sm" style="margin-top:10px" data-ent-retry-detail="${esc(clientId)}">重新整理</button>`)}`;
    const data=ed.data||{}, c=data.client||{}, seats=data.seats||[], invoices=data.invoices||[], reports=data.reports||data.downloads||[];
    if(!c.id&&!c.name) return `${back}${card("企業客戶明細","",`<div class="ops-notice error" role="alert"><strong>讀不到這家公司的資料</strong></div><button type="button" class="btn-sm" data-ent-retry-detail="${esc(clientId)}">重新整理</button>`)}`;
    let html=back+head([`${c.name||"–"}`,c.contractEnd?`用了 ${n(seats.filter((s)=>s.status==="active").length)} 個席次，上限 ${n(c.seatQuota||0)} 個，合約到 ${fmtDate(c.contractEnd)}。`:`用了 ${n(seats.filter((s)=>s.status==="active").length)} 個席次，上限 ${n(c.seatQuota||0)} 個。`]);
    html+=`<div class="ops-notice info" role="status"><strong>內部限定・不可外流</strong>這一頁列出每個席次綁定的 email／狀態，只有我們自己看；企業客戶只會拿到月報上的彙總數字，永遠看不到這一頁。</div>`;
    const seatRows=seats.map((s)=>[
      `<input type="checkbox" class="ent-seat-chk" aria-label="選這一席" value="${esc(s.id)}" ${["active","waiting","grace"].includes(s.status)?"":"disabled"}>`,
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
    `:emptyBox("這家公司還沒有任何席次——用下面「產生開通碼」開一批，或回客戶那一頁按「匯入名單」。"))+entCodeGeneratorHTML(clientId, seats));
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
    html+=`<details class="card c12 more"><summary>基本資料</summary><p class="sub">可直接修改後儲存</p><div class="gap20">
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
    </div></details>`;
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
      html+=`<div class="facts import-facts">${groups.map(([key,label])=>{ const cnt=(p[key]||[]).length; const alert=ALERT_KEYS.indexOf(key)>-1&&cnt>0; return `<div><span class="sub">${esc(label)}</span><b class="fact${alert?" danger-text":""}">${n(cnt)}</b></div>`; }).join("")}</div>`;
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
    const tools=`<div class="tbl-tools">${chip("all","全部",counts.all)}${chip("draft","草稿・待確認",counts.draft)}${chip("issued","已寄出・待收款",counts.issued)}${chip("paid","已收款",counts.paid)}<span class="chip-sep"></span>${chip("overdue","逾期",counts.overdue)}</div>`;
    const unpaid=invoices.filter((iv)=>["issued","sent"].includes(iv.status)), closeBtn=`<button type="button" class="btn" data-ent-monthly-close>跑月結</button>`;
    let html=head(!invoices.length?["還沒有請款單。","跑過月結，這裡就會長出來。"]:unpaid.length?[`${n(unpaid.length)} 張請款單還沒收到錢。`,counts.overdue?`一共 ${fmtMoney(sumOf(unpaid.map((iv)=>iv.totalTwd)))}，${n(counts.overdue)} 張逾期。`:`一共 ${fmtMoney(sumOf(unpaid.map((iv)=>iv.totalTwd)))}，都還沒到期。`]:["寄出去的都收到錢了。",counts.draft?`還有 ${n(counts.draft)} 張草稿等你確認。`:"沒有要追的款項。"],closeBtn)+entBillingSettingsWarningHTML();
    if(!invoices.length){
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
          <button type="button" class="btn-sm" data-ent-mark-paid="${esc(iv.id)}">已入帳</button>
          <div id="entPayNote-${esc(iv.id)}"></div>
        </td></tr>`:"";
      return `<tr class="${overdue?"tr-overdue":""}">
        <td data-label="單號"><b data-i18n-skip>${esc(iv.invoiceNo||iv.id||"–")}</b></td>
        <td data-label="公司"><span data-i18n-skip>${esc(iv.clientName||entClientNameOf(iv.enterpriseClientId))}</span></td>
        <td data-label="期間">${esc(fmtDate(iv.periodStart))} － ${esc(fmtDate(iv.periodEnd))}</td>
        <td data-label="金額">${fmtMoney(iv.totalTwd)}</td>
        <td data-label="狀態">${entInvoiceStatusPill(iv.status)}</td>
        <td data-label="逾期">${overdue?`<b class="danger-text">${esc(`逾期 ${n(iv.overdueDays)} 天`)}</b>`:dash}</td>
        <td data-label="">${actions}</td>
      </tr>${payForm}`;
    }).join("");
    html+=`<div class="card tbl-card"><div class="card-head"><div><h2>請款單</h2><div class="card-note">登記收款、按下「已入帳」，這家的席次就會開通</div></div></div>${tools}<div class="table-wrap"><table><thead><tr><th scope="col">單號</th><th scope="col">公司</th><th scope="col">期間</th><th scope="col">金額</th><th scope="col">狀態</th><th scope="col">逾期</th><th scope="col"><span class="sr-only">操作</span></th></tr></thead><tbody>${rowsHtml}</tbody></table></div></div>`;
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
    let html=head(["開票與收款設定。",missing.length?`還有 ${missing.length} 個必填欄位沒填。`:"必填的都填好了。"])+(missing.length?("<div class=\"ops-notice warn\" role=\"alert\"><strong>還沒填完</strong>還缺「"+missing.map((x)=>esc(x)).join("、")+"」——沒填的欄位，月結產出的請款單會印不出正確資訊。</div>"):"");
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
      const res=await postAdmin(base,token,"/admin/accounts",endpointParams("accounts",false));
      state.data=state.data||{};
      state.data.accounts=res;
      if(state.page==="users") renderPage("users");
    }catch(e){
      state.tabs.showTestAccounts=previous;
    }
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
  function envLabelFor(u){
    let host=""; try{ host=new URL(u,location.href).hostname; }catch(e){ return "–"; }
    if(host==="admin.munea.net") return "正式後台";
    if(host.includes("munea-brain-staging")&&host.endsWith(".run.app")) return "雲端試營運";
    if(["localhost","127.0.0.1","[::1]"].includes(host)) return "這台電腦（本機）";
    return host.endsWith(".run.app")?"雲端伺服器":host||"–";
  }
  // 開錯台防呆：頁面在測試機時頂部掛一條明顯橫幅。兩台的網址只差一個字（brain 與 brain-staging），
  // 左下角那行小字不夠醒目——Edward 花了三輪才發現自己看的是測試機。
  function envBannerHTML(){
    const host=location.hostname;
    if(/munea-brain-staging/.test(host)) return `<div class="env-banner" role="status">這裡是<b>測試機</b>——資料跟正式後台是同一份，改了就是真的改。正式後台在 <code data-i18n-skip>admin.munea.net/admin.html</code></div>`;
    if(/^(localhost|127\.0\.0\.1)/.test(host)) return `<div class="env-banner" role="status">這裡是<b>本機預覽</b>——資料不是正式營運資料。</div>`;
    return ""; }
  function setStatus(t){
    const r=$("envRole"); if(r) r.textContent=state.connected?envLabelFor(state.base||initialBaseUrl()):(t||"");
    const out=$("logoutBtn"); if(out) out.hidden=!state.connected;
  }
  let busyCount=0;
  function setBusy(on){
    // 同時可能有好幾批在路上：全部回來才算讀完，按鈕才不會永遠鎖住或太早打開
    busyCount=Math.max(0,busyCount+(on?1:-1)); on=busyCount>0; state.loading=on;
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
  // EP_LIST 是基本款（冒煙測試照那份打）；這裡補上「看多久」與要列幾筆。
  const MORE_ROWS = { accounts:200, feedback:100, privacy:100, safety:100 };
  function endpointParams(key,fresh,range){
    const params=Object.assign({},EP_LIST[key][1]||{});
    if(MORE_ROWS[key]) params.limit=MORE_ROWS[key];
    if(key==="usage"||key==="safety") params.days=90; // 安全紀錄看 90 天
    else if(RANGED.includes(key)) params.days=range||state.range;
    if(key==="accounts") params.includeTest=!!(state.tabs||{}).showTestAccounts;
    if(fresh) params.fresh=true; // 按「重新整理」＝要伺服器現算，不拿 60 秒內的快取
    return params;
  }

  // keys 沒給＝「現在這一頁要的＋側欄紅點要的＋已經載過的」；opts.fresh＝叫伺服器現算
  async function loadAll(base, token, keys, opts){
    const safeBase=normalizeAdminBaseUrl(base);
    const wanted=Array.isArray(keys)&&keys.length?keys:pageDataKeys(state.page).concat(Object.keys(state.data||{}));
    keys=Array.from(new Set(wanted)).filter((k)=>EP_LIST[k]);
    const fresh=!!(opts&&opts.fresh), range=state.range;
    if(fresh) Object.keys(rangeCache).forEach((k)=>delete rangeCache[k]);
    state.base=safeBase; state.token=token; setBusy(true);
    try{
      // 「顯示測試帳號」的開關要跟著整批重讀走。少帶這個參數，任何一次 refreshData()
      // 都會把名冊換成隱藏測試帳號的版本——正在看的那戶會從清單裡消失，
      // 於是改完方案／發完點數之後找不到它、彈窗停在舊數字上（2026-07-30 Edward 抓到）。
      const rs=await Promise.allSettled(keys.map((k)=>postAdmin(safeBase,token,EP_LIST[k][0],endpointParams(k,fresh,range))));
      // 併進既有資料：這次沒抓的頁保留原樣；這次抓的，成功就換新、失敗就拿掉＋記錯
      const data=Object.assign({},state.data||{}),errors=Object.assign({},state.errors||{});
      delete errors.connection;
      rs.forEach((r,i)=>{
        if(r.status==="fulfilled"){
          const payload=r.value||{};
          payload.meta=normalizeDataMeta(payload,keys[i]);
          if(RANGED.includes(keys[i])){ rangeCache[keys[i]+":"+range]=payload; if(range!==state.range) return; } // 等的時候換了天數：先收著，不蓋掉畫面
          data[keys[i]]=payload; delete errors[keys[i]];
        }else if(!RANGED.includes(keys[i])||range===state.range){ errors[keys[i]]=(r.reason&&r.reason.message)||"fail"; delete data[keys[i]]; }
      });
      state.data=data; state.errors=errors; state.connected=Object.keys(data).length>0;
      const errValues=Object.values(errors);
      if(!state.connected&&errValues.length&&errValues.every(isAuthError)){ clearAdminToken(); state.token=""; }
      if($("lastUpdated")){
        const q=dataQualitySummary();
        $("lastUpdated").textContent=state.connected?(q.dataAsOf?`資料更新到 ${fmtTime(q.dataAsOf)}`:`剛剛抓的（${fmtTime(new Date().toISOString())}）`):"";
      }
      renderSide(); renderPage(state.page); ensureInboxMoney();
      return { ok: state.connected, failed: errValues.length, total: keys.length, firstErr: errValues[0] };
    }finally{ setBusy(false); }
  }

  // 切頁時：這一頁要的資料還沒載過（也不在路上）才去抓；抓完 loadAll 會自己重畫目前這一頁
  const inflightKeys=new Set();
  async function ensurePageData(id){
    await fetchMissing(pageDataKeys(id));
    if(LATER_DATA[id]&&state.page===id) await fetchMissing(LATER_DATA[id]);
  }
  async function fetchMissing(keys){
    const need=keys.filter((k)=>EP_LIST[k]&&!(state.data&&state.data[k])&&!inflightKeys.has(k));
    if(!need.length) return;
    const token=state.token||readAdminToken(),base=state.base||initialBaseUrl();
    if(!token) return;
    const range=state.range; need.forEach((k)=>inflightKeys.add(k));
    try{ await loadAll(base,token,need); }
    catch(e){
      // 連 fetch 都沒發出去（例如網址不合法）：記成錯誤讓畫面顯示，不要卡在「讀取中」
      const msg=(e&&e.message)||"fail"; state.errors=state.errors||{}; need.forEach((k)=>{ state.errors[k]=msg; });
      renderPage(state.page);
    }
    finally{ need.forEach((k)=>inflightKeys.delete(k)); }
    if(range!==state.range) await ensurePageData(state.page); // 等的時候換了天數，剛抓的用不上，補抓新天數的
  }

  async function refreshData(){
    const token=state.token||readAdminToken(),base=state.base||initialBaseUrl();
    if(!token){ state.connected=false; setStatus("需要重新登入","error"); showLoginGate(); return; }
    setStatus("讀取中…","");
    ["entClientsList","entInvoicesList","entBillingSettings"].forEach((k)=>{ if((state.tabs[k]||{}).status==="error") state.tabs[k]=null; }); // 上次讀失敗的企業資料也要重抓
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
        if(r.ok){ setStatus(r.failed?"部分資料異常":"已連線", r.failed?"warn":"ok"); ensurePageData(state.page); }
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
    state.token=""; state.data=null; state.errors={}; state.connected=false; state.tabs={}; paintedPage="";
    Object.keys(rangeCache).forEach((k)=>delete rangeCache[k]);
    if($("lastUpdated")) $("lastUpdated").textContent="";
    setStatus("已登出",""); renderSide(); show(); showLoginGate();
  }

  // ══════════ 訂閱試算（計算機·設定頁） ══════════
  const ASSUME_DEF={plusPrice:599,proPrice:1199,newPaid:0,marketing:0,lifeMonths:12};
  function loadAssume(){ try{ return {...ASSUME_DEF, ...JSON.parse(storageGet(localStorage,ASSUME_KEY)||"{}")}; }catch(e){ return {...ASSUME_DEF}; } }
  // 兩條滑桿的戶數從現在真正的訂閱數開始，不記住上次拉到哪；其他假設（價格、花費、月數）才記
  function calcAssume(){
    const g=(id)=>Number($(id)?.value)||0, plus=g("aPlusCount"), pro=g("aProCount");
    const a={plusPrice:g("aPlusPrice"),proPrice:g("aProPrice"),newPaid:g("aNewPaid"),marketing:g("aMarketing"),lifeMonths:Math.max(1,g("aLifeMonths"))};
    storageSet(localStorage,ASSUME_KEY,JSON.stringify(a));
    const monthly=plus*a.plusPrice+pro*a.proPrice, each=plus+pro?monthly/(plus+pro):null, life=each==null?null:each*a.lifeMonths, cost=a.newPaid?a.marketing/a.newPaid:null, times=life!=null&&cost?life/cost:null;
    $("aPlusCountOut").textContent=n(plus); $("aProCountOut").textContent=n(pro); $("simOut").textContent=n(Math.round(monthly));
    $("assumeOut").innerHTML=[["一戶平均每月付",fmtMoney(each),""],["一戶總共帶來",fmtMoney(life),""],["找到一戶要花",cost==null?"–":fmtMoney(cost),cost==null?"先填新增付費與行銷花費":""],["帶來的是花費的",times==null?"–":times.toFixed(1)+"×",times==null?"":times>=3?"划算":times>=1?"有賺，但不多":"還在虧"]]
      .map(([k,v,s])=>`<div><span class="sub">${k}</span><b class="fact">${esc(v)}</b>${s?`<span class="sub small">${s}</span>`:""}</div>`).join("");
  }

  // ══════════ 導覽 ══════════
  function renderSide(){
    const nav=$("sideNav");
    if(!nav.querySelector("a")) nav.insertAdjacentHTML("beforeend",NAV.map((s)=>`<a href="#${s.pages[0][0]}" data-section="${s.id}"><span>${esc(s.label)}</span>${s.id==="todo"?'<span class="n" id="todoCount" hidden></span>':""}</a>`).join(""));
    const here=SECTION[state.page];
    nav.querySelectorAll("a").forEach((a)=>{ if(here&&a.dataset.section===here.id) a.setAttribute("aria-current","page"); else a.removeAttribute("aria-current"); });
    const logs=$("logsBtn"); if(logs){ if(state.page==="records") logs.setAttribute("aria-current","page"); else logs.removeAttribute("aria-current"); }
    const count=state.connected?openInbox().length:0, badge=$("todoCount"); badge.hidden=!count; if(badge.textContent!==String(count)) badge.textContent=String(count);
    placeCaps();
    // 手機上六個入口可能放不下：把現在這一個捲進畫面，不動整頁的捲動位置
    const on=nav.querySelector('[aria-current="page"]'), scroller=nav.parentElement;
    if(on&&scroller.scrollWidth>scroller.clientWidth) scroller.scrollLeft=on.offsetLeft-(scroller.clientWidth-on.offsetWidth)/2;
  }
  function go(id,arg){ if(!TITLE[id]&&!ALIAS[id]) id="overview"; location.hash="#"+id+(arg?":"+arg:""); }
  function show(){
    const raw=(location.hash||"#overview").slice(1), sep=raw.indexOf(":"), name=sep>-1?raw.slice(0,sep):raw, arg=sep>-1?raw.slice(sep+1):"";
    const before=state.page, id=ALIAS[name]||name;
    state.page=TITLE[id]?id:"overview";
    if(id==="todo"&&before!=="todo"){ state.tabs.todoKind=""; state.tabs.todoPast=false; state.tabs.todoPick=""; } // 從別頁進來一律先看全部
    if(ALIAS_KIND[name]){ state.tabs.todoKind=ALIAS_KIND[name]; state.tabs.todoPast=false; }
    if(arg) state.tabs.entClientId=arg;
    if(before!==state.page) window.scrollTo(0,0);
    renderSide();
    if(state.connected){ renderPage(state.page); ensurePageData(state.page); }
    else if(autoLoginInFlight){ $("pageRoot").innerHTML=skeletonPage("正在用上次的登入自動連線…"); }
    else { $("pageRoot").innerHTML=""; showLoginGate(); }
  }

  // ══ 看多久：先把新資料抓齊再一次換掉，畫面不會先變空白 ══
  async function setRange(r){
    if(!RANGES.includes(r)||r===(state.wantRange||state.range)) return;
    state.wantRange=r;
    document.querySelectorAll("#rangeSeg button").forEach((b)=>b.setAttribute("aria-pressed",String(+b.dataset.v===r))); placeCaps();
    const need=pageDataKeys(state.page).concat(LATER_DATA[state.page]||[]).filter((k)=>RANGED.includes(k)&&!rangeCache[k+":"+r]);
    const token=state.token||readAdminToken(), base=state.base||initialBaseUrl(), errors={};
    if(need.length){
      setBusy(true);
      const rs=await Promise.allSettled(need.map((k)=>postAdmin(base,token,EP_LIST[k][0],endpointParams(k,false,r))));
      rs.forEach((x,i)=>{ const k=need[i]; if(x.status==="fulfilled"){ const p=x.value||{}; p.meta=normalizeDataMeta(p,k); rangeCache[k+":"+r]=p; } else errors[k]=(x.reason&&x.reason.message)||"fail"; });
      setBusy(false);
      if(state.wantRange!==r) return; // 等的時候又按了別的天數
    }
    state.range=r; state.wantRange=0;
    RANGED.forEach((k)=>{ const hit=rangeCache[k+":"+r]; if(hit){ state.data[k]=hit; delete state.errors[k]; } else { delete state.data[k]; if(errors[k]) state.errors[k]=errors[k]; } });
    const root=$("pageRoot"), old={}; root.querySelectorAll("[data-num]").forEach((el)=>{ old[el.dataset.num]=el.dataset.v; });
    renderPage(state.page);
    root.querySelectorAll("[data-num]").forEach((el)=>{ if(old[el.dataset.num]!=null) el.dataset.v=old[el.dataset.num]; });
    paintDay(); growBars(); ensurePageData(state.page);
  }

  // 長條與分段鈕的互動掛在外層一次，頁面怎麼重畫都還在
  function bindBoard(){
    const root=$("pageRoot");
    const point=(e)=>{
      const b=e.target.closest&&e.target.closest(".bars"); if(!b) return clearDay();
      const box=b.getBoundingClientRect(), i=Math.max(0,Math.min(b.children.length-1,Math.floor((e.clientX-box.left)/box.width*b.children.length)));
      if(i===hoverDay&&b===hoverBars) return; hoverDay=i; hoverBars=b; paintDay();
    };
    root.addEventListener("pointermove",point); root.addEventListener("pointerdown",point);
    root.addEventListener("pointerleave",clearDay); window.addEventListener("scroll",clearDay,{passive:true});
    root.addEventListener("focusout",(e)=>{ if(e.target.closest(".bars")) clearDay(); });
    root.addEventListener("keydown",(e)=>{
      const b=e.target.closest(".bars"); if(!b||!["ArrowLeft","ArrowRight","Home","End","Escape"].includes(e.key)) return; e.preventDefault();
      if(e.key==="Escape") return clearDay();
      const last=b.children.length-1, from=hoverDay==null?last:hoverDay; hoverBars=b;
      hoverDay=e.key==="Home"?0:e.key==="End"?last:Math.max(0,Math.min(last,hoverDay==null?last:from+(e.key==="ArrowLeft"?-1:1))); paintDay();
    });
    root.addEventListener("click",(e)=>{
      const hit=(sel)=>e.target.closest(sel); let el;
      if((el=hit("[data-seg]"))){
        const v=el.dataset.v;
        if(el.dataset.seg==="rangeSeg") return void setRange(+v);
        if(el.dataset.seg==="todoKind") state.tabs.todoKind=v;
        if(el.dataset.seg==="todoWhen") state.tabs.todoPast=v==="past";
        state.tabs.todoPick=""; return renderPage("todo");
      }
      if((el=hit("tr.can-open"))&&!hit("button,a,input")) return void el.querySelector("[data-acct]").click();
      if((el=hit("[data-stage]"))) return pickStage(+el.dataset.stage);
      if((el=hit("[data-item]"))){ state.tabs.todoPick=el.dataset.item; renderPage("todo"); if(window.innerWidth<=760) $("inboxDetail").scrollIntoView({behavior:calmMotion.matches?"auto":"smooth",block:"start"}); return; }
      if((el=hit("[data-inbox-done]"))) return void markInbox(el.dataset.inboxDone,true);
      if((el=hit("[data-inbox-reopen]"))) return void markInbox(el.dataset.inboxReopen,false);
      if((el=hit("[data-open-invoice]"))){ state.tabs.entPayFilter="overdue"; state.tabs.entPayOpenId=el.dataset.openInvoice; go("enterprisePayments"); }
    });
    let timer=0; window.addEventListener("resize",()=>{ clearTimeout(timer); timer=setTimeout(()=>{ placeCaps(true); drawRoad(); },120); });
    if(document.fonts&&document.fonts.ready) document.fonts.ready.then(()=>placeCaps(true));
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
    if(id==="subscription"&&$("simOut")){
      ["aPlusPrice","aProPrice","aPlusCount","aProCount","aNewPaid","aMarketing","aLifeMonths"].forEach((i)=>$(i)?.addEventListener("input",calcAssume));
      calcAssume();
    }
  }

  function init(){
    renderSide(); bindBoard();
    $("refreshBtn")?.addEventListener("click",()=>{ if(state.connected||state.token||readAdminToken()) refreshData(); else showLoginGate(); });
    $("logoutBtn")?.addEventListener("click",logout);
    window.addEventListener("hashchange",show);
    window.addEventListener("keydown",(e)=>{ if(e.key!=="Escape") return; if(state.tabs.entImportPanelOpen) closeEntImportPanel(); });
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
        if(r.ok){ removeLoginGate(); setStatus(r.failed?"部分資料異常":"已連線",r.failed?"warn":"ok"); ensurePageData(state.page); return; }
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

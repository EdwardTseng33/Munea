"use strict";

const fs = require("fs");
const http = require("http");
const path = require("path");

const root = path.resolve(__dirname, "..", "web");
const portArg = process.argv.indexOf("--port");
const port = portArg >= 0 ? Number(process.argv[portArg + 1]) : 4175;
const now = "2026-07-28T08:00:00Z";

function meta(source) {
  return {
    schema: "munea.admin-data-meta.v1",
    metricVersion: "local-i18n-fixture.v1",
    generatedAt: now,
    dataAsOf: now,
    status: "ready",
    degraded: false,
    degradationReasons: [],
    freshness: { status: "fresh" },
    sources: [source],
  };
}

const COMPANION_TEMPLATES = [
  "nening-real-female",
  "companion-real-male",
  "munea-2d-xiaoyun",
  "munea-2d-mimi",
];
let companionCursor = 0;

const ENTERPRISE_SEATS = [
  { seatId: "seat-1", seatStatus: "active", clientId: "ent-1", clientName: "陽光長照中心",
    planTier: "pro", contractEnd: "2027-03-31", graceUntil: null, waitingUntil: null },
  { seatId: "seat-2", seatStatus: "grace", clientId: "ent-2", clientName: "康寧護理之家",
    planTier: "plus", contractEnd: "2026-07-01", graceUntil: "2026-08-15T00:00:00Z", waitingUntil: null },
];
let enterpriseCursor = 0;

function account(id, name, localeContext, plan, points, status) {
  const companionTemplateId = COMPANION_TEMPLATES[companionCursor++ % COMPANION_TEMPLATES.length];
  const enterpriseSeat = ENTERPRISE_SEATS[enterpriseCursor++] || null;
  return {
    accountId: id,
    accountName: `${name} household`,
    locale: localeContext.uiLocale,
    preferredLanguages: [localeContext.conversationLocale, localeContext.uiLocale],
    localeContext,
    createdAt: "2026-06-01T08:00:00Z",
    updatedAt: "2026-07-28T07:30:00Z",
    familyGroup: { id: `family-${id}`, name: `${name} family` },
    primaryPerson: {
      id: `person-${id}`,
      displayName: name,
      relationship: "elder",
      locale: localeContext.conversationLocale,
      timezone: localeContext.timeZone,
      regionCode: localeContext.countryCode,
    },
    // 每戶給不同的角色款式，並刻意帶「用戶自己取的暱稱」——後台那欄要顯示我們的角色編號、
    // 不是這個暱稱（2026-07-30 Edward 拍板）。四款不同才驗得出對照表真的在用。
    companion: { templateId: companionTemplateId, displayName: "用戶取的暱稱" },
    // 企業席次：只給前兩戶，而且刻意一戶生效中、一戶在緩衝期——
    // 名冊那行小字與明細卡的「哪天自動轉回免費」都要驗得到（2026-07-30）。
    enterprise: enterpriseSeat,
    familyMembers: { count: 3, byRole: { elder: 1, child: 2 } },
    plan,
    points,
    status,
    usage: {
      totalMinutes: 86,
      voiceMinutes: 54,
      avatarMinutes: 32,
      lastActiveAt: "2026-07-28T07:30:00Z",
    },
    isTestAccount: false,
  };
}

const accounts = [
  account("tw-001", "Mei", {
    version: 1,
    uiLocale: "zh-TW",
    conversationLocale: "zh-TW",
    preferredLanguages: ["zh-TW", "en"],
    countryCode: "TW",
    timeZone: "Asia/Taipei",
    units: "metric",
    currency: "TWD",
    safetyRegion: "TW",
    legalRegion: "TW",
    dataRegion: "tw-primary",
  }, "plus", 120, "on"),
  account("us-001", "Grace", {
    version: 1,
    uiLocale: "en",
    conversationLocale: "en",
    preferredLanguages: ["en", "es"],
    countryCode: "US",
    timeZone: "America/Los_Angeles",
    units: "us",
    currency: "USD",
    safetyRegion: "US",
    legalRegion: "US",
    dataRegion: "us-central",
  }, "pro", 240, "on"),
  account("jp-001", "Yuki", {
    version: 1,
    uiLocale: "ja",
    conversationLocale: "en",
    preferredLanguages: ["en", "ja"],
    countryCode: "JP",
    timeZone: "Asia/Tokyo",
    units: "metric",
    currency: "JPY",
    safetyRegion: "JP",
    legalRegion: "JP",
    dataRegion: "jp-primary",
  }, "plus", 64, "idle"),
  account("mx-001", "Sofía", {
    version: 1,
    uiLocale: "es",
    conversationLocale: "es",
    preferredLanguages: ["es", "en"],
    countryCode: "MX",
    timeZone: "America/Mexico_City",
    units: "metric",
    currency: "MXN",
    safetyRegion: "MX",
    legalRegion: "MX",
    dataRegion: "us-central",
  }, "free", 5, "off"),
];

const payloads = {
  "/admin/north-star": {
    ok: true,
    windowDays: 30,
    meaningfulCompanionDays: 42,
    activePeople: 4,
    voiceSessionSuccessRate: 0.96,
    routineCompletions: 18,
    familyInteractions: 23,
  },
  "/admin/usage": {
    ok: true,
    windowDays: 30,
    totals: { events: 86, voiceMinutes: 54, avatarMinutes: 32, voiceSessionSuccessRate: 0.96 },
    eventCounts: {},
    daily: [
      { date: "2026-07-25", events: 20, meaningfulEvents: 8, voiceMinutes: 14, avatarMinutes: 8 },
      { date: "2026-07-26", events: 26, meaningfulEvents: 11, voiceMinutes: 18, avatarMinutes: 10 },
      { date: "2026-07-27", events: 40, meaningfulEvents: 15, voiceMinutes: 22, avatarMinutes: 14 }
    ],
  },
  "/admin/accounts": {
    ok: true,
    accounts,
    count: accounts.length,
    hiddenTestAccountCount: 0,
  },
  "/admin/subscription-metrics": {
    ok: true,
    windowDays: 30,
    newSubscriptions: 3,
    pointsPurchases: 5,
    pointsTotal: 500,
    registrations: 12,
    freeToPaidConversion: 0.25,
    mrr: 599,
    activeSubscribersByPlan: { plus: 1 },
    unpaidGrants: { enterprise: 2, admin: 0 },
    churnRate: null,
    pending: {},
  },
  "/admin/voice-diagnostics": {
    ok: true,
    windowDays: 7,
    count: 42,
    successRate: 0.9286,
    totals: {
      byOutcome: { completed: 39, failed: 3 },
      byFailedStage: { mic_permission: 2, voice_ws_open: 1 },
      averageTotalMs: 184000,
    },
    recent: [
      { callId: "c-1", eventTime: "2026-12-01T09:12:00Z", outcome: "failed", reason: "permission_denied", firstFailedStage: "mic_permission", appVersion: "1.0.73" },
      { callId: "c-2", eventTime: "2026-11-30T13:40:00Z", outcome: "failed", reason: "timeout", firstFailedStage: "voice_ws_open", appVersion: "1.0.73" },
    ],
  },
  "/admin/credits": {
    ok: true,
    walletSummary: { includedMonthly: 300, purchased: 129, total: 429 },
    recentTransactions: [],
  },
  "/admin/feedback": { ok: true, latest: [], totals: {}, nps: null, npsCount: 0 },
  "/admin/safety-events": {
    ok: true,
    totals: {
      requiresHumanEscalation: 1,
      byRiskLevel: { high: 1, low: 1 },
    },
    recent: [
      {
        id: "safety-1",
        riskLevel: "high",
        categories: ["self_harm_signal"],
        personId: "person-jp-001",
        eventTime: "2026-07-28T07:20:00Z",
        requiresHumanEscalation: true,
      },
      {
        id: "safety-2",
        riskLevel: "low",
        categories: ["low_mood"],
        personId: "person-mx-001",
        eventTime: "2026-07-27T09:00:00Z",
        requiresHumanEscalation: false,
      }
    ],
  },
  "/admin/privacy-requests": { ok: true, recent: [] },
  "/admin/conversation-summaries": { ok: true, recent: [] },
  "/admin/audit-events": { ok: true, recent: [] },
  "/admin/medication-adherence": { ok: true, windowDays: 30, totals: {}, daily: [], people: [] },
  "/admin/family-health": { ok: true, windowDays: 30, totals: {}, daily: [], households: [] },
  "/admin/mood-trend": { ok: true, windowDays: 30, totals: {}, daily: [], people: [] },
  "/admin/bond-depth": { ok: true, windowDays: 30, stuckDays: 14, totals: {}, stages: {}, people: [] },
  "/admin/growth-metrics": {
    ok: true, windowDays: 30, stickiness: {}, retention: [],
    funnel: [
      { step: "registered", label: "註冊", count: 24, rate: null },
      { step: "firstCall", label: "撥出第一通", count: 15, rate: 0.625 },
      { step: "firstChat", label: "第一次真的聊上", count: 11, rate: 0.7333 },
      { step: "paid", label: "付費", count: 1, rate: 0.0909 },
    ],
    freeMinutesFunnel: {
      steps: [
        { step: "received", label: "拿到送的 5 分鐘", count: 12, rate: null },
        { step: "started", label: "開始用", count: 8, rate: 0.6667 },
        { step: "usedUp", label: "5 分鐘用完", count: 3, rate: 0.375 },
        { step: "paid", label: "付費", count: 1, rate: 0.3333 },
      ],
      paidWithoutUsingUp: 1,
    },
  },
  "/admin/enterprise/clients": {
    ok: true, count: 2,
    clients: [
      { id: "c1", name: "示範長照據點 A", contractStart: "2026-11-01", contractEnd: "2027-04-30", seatQuota: 20, activeSeats: 1, statusLight: "ok", estimatedMonthlyTwd: 2994,
        codes: { issued: 10, redeemed: 6, unused: 4, released: 0, lastRedeemedAt: "2026-12-01T06:20:00Z" } },
      { id: "c2", name: "示範社區關懷站 B", contractStart: "2026-12-01", contractEnd: "2027-05-31", seatQuota: 10, activeSeats: 0, statusLight: "ok", estimatedMonthlyTwd: 0,
        codes: { issued: 5, redeemed: 0, unused: 5, released: 0, lastRedeemedAt: null } },
    ],
    codesOverview: {
      totals: { issued: 15, redeemed: 6, unused: 9, released: 0 },
      recentRedemptions: [
        { clientId: "c1", clientName: "示範長照據點 A", siteLabel: "二樓日照", redeemedAt: "2026-12-01T06:20:00Z", codeTail: "78", status: "active" },
        { clientId: "c1", clientName: "示範長照據點 A", siteLabel: "", redeemedAt: "2026-11-28T02:05:00Z", codeTail: "13", status: "active" },
      ],
    },
  },
};

// ── 2026-12-22 改版：每一頁都要有「每天一根」的資料才看得出圖表對不對 ──
// 數字用固定算式產生（不用亂數），每次截圖都一樣。--empty 1 可以看「還沒有任何資料」的樣子。
const DAY = 86400000;
const TODAY = now.slice(0, 10);
const emptyMode = process.argv.includes("--empty");
const dates = Array.from({ length: 90 }, (_, i) => new Date(Date.parse(`${TODAY}T00:00:00Z`) - (89 - i) * DAY).toISOString().slice(0, 10));
const wave = (i, seed) => { const x = Math.sin(i * 12.9898 + seed * 78.233) * 43758.5453; return x - Math.floor(x); };
const grow = (i, seed, top) => Math.round(top * (0.25 + 0.55 * (i / 89)) * (0.55 + 0.75 * wave(i, seed)));
const windowed = (rows, days) => rows.slice(-Math.max(1, Math.min(90, days || 30)));
const total = (rows, key) => rows.reduce((sum, row) => sum + (row[key] || 0), 0);

const usageDaily = dates.map((date, i) => {
  const callsStarted = grow(i, 1, 22), callsFailed = wave(i, 9) > 0.62 ? 1 + Math.round(wave(i, 10) * 3) : 0;
  return {
    date, callsStarted, callsFailed, callsCompleted: Math.max(0, callsStarted - callsFailed),
    voiceMinutes: grow(i, 2, 90), avatarMinutes: grow(i, 3, 30), events: grow(i, 4, 140), meaningfulEvents: grow(i, 5, 60),
    activePeople: grow(i, 6, 18), reminders: grow(i, 7, 40), familyActions: grow(i, 8, 26),
  };
});
Object.assign(payloads["/admin/usage"], { windowDays: 90, today: TODAY, daily: usageDaily, truncated: false });

const medDaily = dates.map((date, i) => ({ date, taken: grow(i, 7, 40), skipped: wave(i, 11) > 0.7 ? 1 : 0, missed: wave(i, 12) > 0.4 ? Math.round(wave(i, 13) * 6) : 0 }));
const famDaily = dates.map((date, i) => ({ date, messages: grow(i, 21, 16), views: grow(i, 22, 30) }));
const moodDaily = dates.map((date, i) => ({ date, positive: 3, low: 1, avgLevel: wave(i, 31) < 0.08 ? null : Number((2.8 + 1.7 * wave(i, 32)).toFixed(2)) }));

const byDays = {
  "/admin/north-star": (d) => ({ ...payloads["/admin/north-star"], windowDays: Math.min(30, d) }),
  "/admin/subscription-metrics": (d) => ({ ...payloads["/admin/subscription-metrics"], windowDays: d, registrations: Math.round(d * 0.4), newSubscriptions: Math.max(1, Math.round(d / 10)) }),
  "/admin/voice-diagnostics": (d) => {
    const share = Math.min(1, d / 30);
    return { ...payloads["/admin/voice-diagnostics"], windowDays: d, totals: { ...payloads["/admin/voice-diagnostics"].totals,
      failedCallsByStage: { mic_permission: Math.ceil(14 * share), voice_ws_open: Math.ceil(7 * share), gateway_wait: Math.ceil(4 * share), greeting: Math.ceil(2 * share) } } };
  },
  "/admin/medication-adherence": (d) => {
    const daily = windowed(medDaily, d), taken = total(daily, "taken"), skipped = total(daily, "skipped"), missed = total(daily, "missed");
    return { ok: true, windowDays: d, daily, totals: { taken, skipped, missed }, adherenceRate: taken / Math.max(1, taken + skipped + missed),
      principle: "只看有沒有打卡，不判斷該不該吃，也不當作醫療建議。",
      people: [
        { accountId: "tw-001", displayName: "Mei", familyName: "Mei family", taken: 41, skipped: 2, missed: 6, missedStreak: 3, adherenceRate: 0.84 },
        { accountId: "us-001", displayName: "Grace", familyName: "Grace family", taken: 88, skipped: 1, missed: 3, missedStreak: 0, adherenceRate: 0.96 },
        { accountId: "jp-001", displayName: "Yuki", familyName: "Yuki family", taken: 52, skipped: 0, missed: 8, missedStreak: 1, adherenceRate: 0.87 },
      ] };
  },
  "/admin/family-health": (d) => ({ ok: true, windowDays: d, daily: windowed(famDaily, d), guardedRate: 0.64,
    totals: { households: 28, withActiveGuardian: 18, multiGuardian: 7, unwatched: 10 }, invites: { sent: 34, accepted: 22, acceptRate: 0.65 },
    unwatchedList: [
      { accountId: "mx-001", familyName: "Sofía family", elderName: "Sofía", memberCount: 1, lastFamilyActionAt: null },
      { accountId: "jp-001", familyName: "Yuki family", elderName: "Yuki", memberCount: 3, lastFamilyActionAt: "2026-06-19T03:00:00Z" },
    ], principle: "只算家人有沒有動作，不看傳了什麼內容。" }),
  "/admin/mood-trend": (d) => ({ ok: true, windowDays: d, daily: windowed(moodDaily, d), averageLevel: 3.7, positiveRate: 0.62, lowRate: 0.12,
    totals: { signals: d * 4, positive: Math.round(d * 2.5), low: Math.round(d * 0.5) },
    watchlist: [{ accountId: "tw-001", displayName: "Mei", familyName: "Mei family", lowCount: 4, lowStreak: 3, lastSignalAt: "2026-07-28T02:10:00Z" }],
    principle: "從聊天推測的心情，不是醫療診斷。" }),
  "/admin/bond-depth": (d) => ({ ok: true, windowDays: d, stuckDays: 14, avgMemories: 6.4, upgradeDays: null,
    totals: { newly: 24, familiar: 18, trusted: 9, close: 4, people: 55, stuck: 2 },
    stuckList: [
      { accountId: "mx-001", displayName: "Sofía", familyName: "Sofía family", memories: 1, daysSinceJoin: 57, lastTalkAt: "2026-07-02T09:00:00Z" },
      { accountId: "jp-001", displayName: "Yuki", familyName: "Yuki family", memories: 2, daysSinceJoin: 21, lastTalkAt: null },
    ], principle: "只看互動次數與記得的件數，不看聊天內容。" }),
  "/admin/growth-metrics": (d) => ({ ...payloads["/admin/growth-metrics"], windowDays: d, stickiness: { avgActiveDays: Number((d * 0.21).toFixed(1)), rate: 0.21 },
    retention: { d1: { rate: 0.46, cohort: 24, retained: 11 }, d7: { rate: 0.33, cohort: 18, retained: 6 }, d14: { rate: 0.25, cohort: 12, retained: 3 }, d30: { rate: null, cohort: 0, retained: 0 } },
    dataRange: { days: 26 }, principle: "只算真實用戶，測試帳號不算。" }),
};

Object.assign(payloads["/admin/feedback"], {
  nps: 42, npsCount: 12,
  latest: [
    { id: "fb-1", type: "bug", category: "通話", text: "螢幕一關掉，寧寧就不講話了。", score: null, appVersion: "1.0.75", createdAt: "2026-07-27T11:20:00Z", handledAt: null },
    { id: "fb-2", type: "praise", category: "", text: "媽媽每天都跟寧寧聊。", score: 10, appVersion: "1.0.75", createdAt: "2026-07-26T10:00:00Z", handledAt: null },
    { id: "fb-3", type: "idea", category: "提醒", text: "希望提醒可以改聲音。", score: null, appVersion: "1.0.74", createdAt: "2026-07-20T08:00:00Z", handledAt: "2026-07-21T02:00:00Z" },
  ],
});
payloads["/admin/safety-events"].recent.push({ id: "safety-3", riskLevel: "high", categories: ["protection_event"], handling: "abuse", protectionMentioned: true,
  personId: "person-tw-001", eventTime: "2026-07-26T05:00:00Z", requiresHumanEscalation: true });
payloads["/admin/safety-events"].notifiedKnown = true;
payloads["/admin/safety-events"].recent[0].notified = { sent: 1, unreachable: 1 };
Object.assign(payloads["/admin/safety-events"].totals, { requiresHumanEscalation: 2, byRiskLevel: { high: 2, low: 1 } });
payloads["/admin/privacy-requests"].recent = [
  { id: "pv-1", accountId: "us-001", type: "account_deletion", status: "pending", reason: "", requestedAt: "2026-07-25T09:00:00Z", handledAt: null },
];
payloads["/admin/conversation-summaries"].recent = [
  { id: "sm-1", createdAt: "2026-07-28T03:00:00Z", summary: "聊到週末要去看孫子，心情不錯。", memoryTags: ["家人"], safetyRelevant: false },
];
payloads["/admin/audit-events"].recent = [
  { id: "au-1", createdAt: "2026-07-28T04:00:00Z", eventType: "admin_credits_granted", targetId: "tw-001", targetTable: "credit_wallets" },
  { id: "au-2", createdAt: "2026-07-27T04:00:00Z", eventType: "admin_plan_changed", targetId: "us-001", targetTable: "subscriptions" },
];
payloads["/admin/credits"].recentTransactions = [
  { createdAt: "2026-07-27T04:00:00Z", reason: "apple_purchase", amount: 60 },
  { createdAt: "2026-07-28T03:00:00Z", reason: "call_consume", amount: -12 },
];
accounts.forEach((a, i) => {
  a.usage.lifetimeMinutes = [212, 86, 34, null][i]; a.usage.monthMinutes = [64, 20, 0, null][i];
  a.lastSeenAt = ["2026-07-28T07:30:00Z", "2026-07-27T12:00:00Z", "2026-07-10T12:00:00Z", "2026-05-20T12:00:00Z"][i];
});
payloads["/admin/enterprise/invoices"] = { ok: true, invoices: [
  { id: "iv-1", invoiceNo: "MU-202606-001", enterpriseClientId: "c1", clientName: "示範長照據點 A", periodStart: "2026-06-01", periodEnd: "2026-06-30", dueDate: "2026-07-15", overdueDays: 13, status: "sent", totalTwd: 2994 },
  { id: "iv-2", invoiceNo: "MU-202605-001", enterpriseClientId: "c1", clientName: "示範長照據點 A", periodStart: "2026-05-01", periodEnd: "2026-05-31", dueDate: "2026-06-15", overdueDays: 0, status: "paid", totalTwd: 2395 },
  { id: "iv-3", invoiceNo: "MU-202607-001", enterpriseClientId: "c2", clientName: "示範社區關懷站 B", periodStart: "2026-07-01", periodEnd: "2026-07-31", dueDate: "2026-08-15", overdueDays: 0, status: "draft", totalTwd: 0 },
] };
Object.assign(payloads["/admin/enterprise/clients"].clients[0], { outstandingTwd: 2994, overdueDays: 13, statusLight: "overdue", waitingSeats: 2, graceSeats: 1, taxId: "12345678" });

payloads["/admin/enterprise/client/detail"] = { ok: true,
  client: { id: "c1", name: "示範長照據點 A", taxId: "12345678", planTier: "plus", unitPriceTwd: 599, contractStart: "2026-11-01", contractEnd: "2027-04-30", seatQuota: 20 },
  seats: [
    { id: "s1", status: "active", memberName: "示範長輩一", memberPhone: "0900000001", redeemCode: "12345678", redeemedAt: "2026-07-01T00:00:00Z", activatedAt: "2026-07-01T00:00:00Z", usageMinutes: 42 },
    { id: "s2", status: "grace", inviteEmail: "demo@example.com", graceUntil: "2026-08-15T00:00:00Z", usageMinutes: 3 },
    { id: "s3", status: "pending", redeemCode: "87654321" },
  ],
  invoices: [{ id: "iv-1", invoiceNo: "MU-202606-001", periodStart: "2026-06-01", periodEnd: "2026-06-30", totalTwd: 2994, status: "sent" }],
  reports: [{ label: "2026 年 6 月 月報", period: "2026-06", html: "<p>demo</p>" }] };

// 免費用戶各停在不同的一步（2026-12-28「走到哪一步」）：還沒聊、聊過還有分鐘、用完沒再買、分鐘查不到
[["ken", "Ken", "2026-07-28T02:00:00Z", 0, 5, 0], ["lily", "Lily", "2026-07-20T02:00:00Z", 3, 2, 1], ["omar", "Omar", "2026-07-15T02:00:00Z", 5, 0, 0],
  ["nina", "Nina", "2026-07-12T02:00:00Z", 5, 0, 9], ["paul", "Paul", "2026-07-02T02:00:00Z", null, 5, 0]].forEach(([id, name, createdAt, spent, points, day]) => {
  const seen = new Date(Date.parse(createdAt) + day * 86400000 + 3600000).toISOString();
  accounts.push({ ...account(`free-${id}`, name, accounts[0].localeContext, "free", points, "off"), enterprise: null, createdAt, lastSeenAt: seen,
    usage: { lifetimeMinutes: spent, monthMinutes: spent, lastActiveAt: spent ? seen : null } });
});
payloads["/admin/accounts"].count = accounts.length;
// 花費：數字是編的
payloads["/admin/costs"] = { ok: true,
  months: [["2026-07", "2026-07-27", 1200, 800], ["2026-06", "2026-07-06", 900, 1500], ["2026-05", "2026-06-01", 400, 2100]].map(([month, asOf, aiTwd, cloudTwd]) => ({ month, asOf, aiTwd, cloudTwd, totalTwd: aiTwd + cloudTwd })),
  aiBalance: { amountTwd: 1600, asOf: "2026-07-27", lastsUntil: "2026-09-01" }, database: { amountUsd: 10, asOf: "2026-07-27" } };

if (emptyMode) {
  Object.keys(byDays).forEach((k) => delete byDays[k]);
  Object.keys(payloads).forEach((k) => { payloads[k] = { ok: true, windowDays: 30, today: TODAY, daily: [], recent: [], latest: [], accounts: [], clients: [], invoices: [], totals: {} }; });
}

for (const [endpoint, payload] of Object.entries(payloads)) {
  payload.meta = meta(`local-fixture:${endpoint}`);
}

const mime = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
};

function json(res, status, body) {
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "access-control-allow-origin": "*",
  });
  res.end(JSON.stringify(body));
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, `http://127.0.0.1:${port}`);
  if (req.method === "POST" && url.pathname === "/admin/login") {
    json(res, 200, { ok: true, token: "local-i18n-fixture-token" });
    return;
  }
  if (req.method === "POST" && (payloads[url.pathname] || url.pathname === "/admin/inbox/mark")) {
    let raw = "";
    req.on("data", (chunk) => { raw += chunk; });
    req.on("end", () => {
      let body = {};
      try { body = JSON.parse(raw || "{}"); } catch (_) { /* 冒煙用，壞的就當沒帶 */ }
      if (url.pathname === "/admin/inbox/mark") { json(res, 200, { ok: true, handledAt: body.handled ? now : null }); return; }
      const make = byDays[url.pathname];
      json(res, 200, make ? { ...make(Number(body.days) || 30), meta: payloads[url.pathname].meta } : payloads[url.pathname]);
    });
    return;
  }
  if (req.method === "POST" && url.pathname.startsWith("/admin/")) {
    json(res, 200, { ok: true, meta: meta(`local-fixture:${url.pathname}`) });
    return;
  }

  const relative = url.pathname === "/" ? "admin.html" : decodeURIComponent(url.pathname.slice(1));
  const resolved = path.resolve(root, relative);
  if (resolved !== root && !resolved.startsWith(root + path.sep)) {
    res.writeHead(403);
    res.end("forbidden");
    return;
  }
  fs.readFile(resolved, (error, body) => {
    if (error) {
      res.writeHead(error.code === "ENOENT" ? 404 : 500);
      res.end(error.code || "error");
      return;
    }
    res.writeHead(200, {
      "content-type": mime[path.extname(resolved).toLowerCase()] || "application/octet-stream",
      "cache-control": "no-store",
    });
    res.end(body);
  });
});

server.listen(port, "127.0.0.1", () => {
  console.log(`Munea admin i18n fixture listening on http://127.0.0.1:${port}/admin.html`);
});

function shutdown() {
  server.close(() => process.exit(0));
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

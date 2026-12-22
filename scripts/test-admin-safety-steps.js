"use strict";

// 後台「待處理」的安全警示：標了受暴的那幾件，處理步驟要換成「不要聯絡家人或家庭圈的人」——加害人可能就是家人
// （#727 信任關卡複審）。真的把 admin.js 的 safetyDetailHTML 拿出來跑：一般的照舊、受暴的換步驟並寫明原因，
// 而且受暴的一定要真人處理、排在最前面。跑法：node scripts/test-admin-safety-steps.js

const assert = require("assert");
const fs = require("fs");
const path = require("path");

const js = fs.readFileSync(path.join(__dirname, "..", "web", "src", "admin.js"), "utf8");
const start = js.indexOf("  // 受暴類（提到受暴／AI 判過受暴）");
const end = js.indexOf("  // 資料庫讀不到、改顯示這台主機上的備份");
assert(start > 0 && end > start, "safetyDetailHTML（連同 isAbuseEvent／ABUSE_STEPS）找不到");

const esc = (v) => String(v ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
  .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
const render = new Function("esc", "zh", "RISK_ZH", `${js.slice(start, end)}\nreturn safetyDetailHTML;`)(
  esc, (map, value, fallback) => value || fallback, {},
);

const ABUSE_STEP = "不要聯絡家人或家庭圈的人";
const HOTLINE_STEP = "必要時協助撥 113 保護專線或轉社工";
const FAMILY_STEP = "聯繫家庭圈指定的人";
const REASON = "加害人可能就是家人，不要照一般的步驟聯絡家庭圈。";
const base = { riskLevel: "high", categories: ["medical_emergency_signal"], personId: "p", eventTime: "2026-11-18T00:00:00Z" };

// 一、受暴類：四種標法都要換步驟（後端給 handling；舊回應看兩個旗標；聊天摘要看標籤，#728 複審）
for (const flags of [
  { handling: "abuse", categories: ["protection_event"], protectionMentioned: true },
  { abuseConfirmed: true },
  { protectionMentioned: true },
  { source: "conversation_summary", riskLevel: "review", categories: ["family", "protection_event"] },
]) {
  const html = render({ ...base, ...flags });
  assert(html.includes(ABUSE_STEP), `要寫「不要聯絡家人或家庭圈的人」：${JSON.stringify(flags)}`);
  assert(html.includes(HOTLINE_STEP), "要寫 113 保護專線／轉社工");
  assert(html.includes(REASON), "要寫明為什麼不能照一般步驟");
  assert(!html.includes(FAMILY_STEP), "受暴類不能出現「聯繫家庭圈指定的人」");
}

// 二、一般的照舊，不出現受暴類的步驟
{
  const html = render({ ...base, handling: "standard" });
  assert(html.includes(FAMILY_STEP), "一般步驟照舊");
  assert(!html.includes(ABUSE_STEP) && !html.includes(REASON), "一般的不出現受暴類步驟");
}

// 三、收件匣：受暴的不能被當成「看過就好」，而且要排最前面
assert(js.includes("readOnly:/^(low|none)$/i.test(String(e.riskLevel))&&!isAbuseEvent(e)"), "受暴的一定要真人處理");
assert(js.includes("urgent:!!e.requiresHumanEscalation||isAbuseEvent(e)||isCrisisEvent(e)"), "受暴的、危機級的都是急件");

// 三之二、危機級（自傷、可能傷人）排在最前面，再來是受暴與高風險；寧寧自己講到的不算（2026-12-22）
{
  const helpers = js.slice(start, end);
  const from = js.indexOf("  const DONE_STATUS = new Set(");
  const to = js.indexOf("  // 哪幾種讀失敗了");
  assert(from > 0 && to > from, "inboxItems 找不到");
  const ev = (id, riskLevel, eventTime, more) => ({ id, riskLevel, eventTime, categories: ["medical_boundary"], ...more });
  const recent = [
    ev("medium", "medium", "2026-12-22T05:00:00Z"),
    ev("high", "high", "2026-12-22T04:00:00Z", { requiresHumanEscalation: true }),
    ev("abuse", "high", "2026-12-22T03:00:00Z", { handling: "abuse" }),
    ev("ai-said", "critical", "2026-12-22T02:00:00Z", { who: "ai" }),
    ev("crisis", "critical", "2026-12-01T00:00:00Z", { categories: ["self_harm_crisis"] }),
    ev("handled", "critical", "2026-12-22T06:00:00Z", { handledAt: "2026-12-22T07:00:00Z" }),
  ];
  const open = new Function("esc", "zh", "RISK_ZH", "D", "FB_ZH", "PV_ZH", "entInvoices", "entClients",
    `${helpers}\n${js.slice(from, to)}\nreturn openInbox();`)(
    esc, (map, value, fallback) => fallback, {}, () => ({ safety: { recent } }), {}, {}, () => [], () => []);
  assert.deepStrictEqual(open.map((x) => x.id), ["crisis", "high", "abuse", "medium", "ai-said"], "危機級再舊也排最前面");
  assert.deepStrictEqual(open.filter((x) => x.crisis).map((x) => x.id), ["crisis"]);
  assert.deepStrictEqual(open.filter((x) => x.urgent).map((x) => x.id), ["crisis", "high", "abuse"]);
}

// 三之三、總覽第一句要先講危機；還有別的急件就接著講
{
  const from = js.indexOf("  function overviewHeadline(){");
  const block = js.slice(from, js.indexOf("  function renderOverview(){"));
  const headline = (items) => new Function("talkHeadline", "openInbox", "hoverDay", "unread", "n",
    `${block}\nreturn overviewHeadline();`)(() => ["今天有 5 通電話。"], () => items, null, () => false, String);
  const item = (more) => ({ kind: "safety", urgent: true, ...more });
  assert.deepStrictEqual(headline([item({ crisis: true })]), ["1 件危機訊號要馬上看。", "今天有 5 通電話。"]);
  assert.deepStrictEqual(headline([item({ crisis: true }), item()]), ["1 件危機訊號要馬上看。", "另外還有 1 件安全的事也要先看。"]);
  assert.deepStrictEqual(headline([item()]), ["1 件安全的事要先看。", "今天有 5 通電話。"]);
  assert.deepStrictEqual(headline([]), ["今天有 5 通電話。"]);
}

// 四、三種外語都有（翻譯檔 exact 字串）
for (const locale of ["en", "ja", "es"]) {
  const catalog = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "web", "src", "i18n", `admin-${locale}.json`), "utf8"));
  for (const text of ["先確認本人安全", ABUSE_STEP, HOTLINE_STEP, FAMILY_STEP, REASON]) {
    assert(catalog.exact[text], `${locale} 少了：${text}`);
  }
}

console.log("Admin safety abuse-handling steps OK");

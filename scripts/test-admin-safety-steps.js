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
assert(js.includes("urgent:!!e.requiresHumanEscalation||isAbuseEvent(e)"), "受暴的要排最前面");

// 四、三種外語都有（翻譯檔 exact 字串）
for (const locale of ["en", "ja", "es"]) {
  const catalog = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "web", "src", "i18n", `admin-${locale}.json`), "utf8"));
  for (const text of ["先確認本人安全", ABUSE_STEP, HOTLINE_STEP, FAMILY_STEP, REASON]) {
    assert(catalog.exact[text], `${locale} 少了：${text}`);
  }
}

console.log("Admin safety abuse-handling steps OK");

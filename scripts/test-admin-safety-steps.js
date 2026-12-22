"use strict";

// 後台的安全警訊只留紀錄（2026-12-23 Edward：「留紀錄就好」「目前沒有承攬緊急呼叫中心的這個能力與責任」）。
// 三件事不能走樣：一、不出現在待處理與總覽，也沒有處理步驟、時限、「處理好了」；
// 二、每一件看得到通知有沒有送到用戶自己選的緊急聯絡人（那才是我們的義務）；
// 三、受暴的那幾件要寫「不要轉告家人」——加害人可能就是家人（#727）。跑法：node scripts/test-admin-safety-steps.js

const assert = require("assert");
const fs = require("fs");
const path = require("path");

const js = fs.readFileSync(path.join(__dirname, "..", "web", "src", "admin.js"), "utf8");
const cut = (from, to) => {
  const start = js.indexOf(from), end = js.indexOf(to, start);
  assert(start > 0 && end > start, `找不到：${from}`);
  return js.slice(start, end);
};

// 一、不是待辦
assert(js.includes('const TODO_DATA = ["feedback", "privacy"];'), "待處理不讀安全警訊");
assert(js.includes('safety: "records"'), "舊網址 #safety 帶到系統紀錄");
assert(!/kind:\s*"safety"/.test(js), "安全警訊不能再變成待處理的一筆");
for (const gone of ["30 分鐘內先確認", "聯繫家庭圈指定的人", "必要時引導撥 119／1925 並記錄", "安全的事等你處理", "先確認本人安全"]) {
  assert(!js.includes(gone), `不能再出現：${gone}`);
}

// 二、三：真的把那一列跑出來看
const esc = (v) => String(v ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const source = cut("  function isAbuseEvent(e){", "  function stepsHTML(list)") + cut("  const RISK_CATEGORY_ZH", "  function safetyRecordHTML(){");
const build = (safety) => new Function("esc", "zh", "RISK_ZH", "D", "n", "dash", "fmtTime", "acctByPerson", "acctPersonName",
  `${source}\nreturn (e)=>safetyRow(e).join("|");`)(esc, (map, v, f) => map[v] || f, { high: "高" }, () => ({ safety }), String, "–", String, () => -1, String);
const base = { riskLevel: "high", categories: ["medical_emergency_signal"], personId: "p", eventTime: "2026-12-22T00:00:00Z" };
const row = build({ notifiedKnown: true });
const FAMILY_WARNING = "不要轉告家人";

for (const flags of [
  { handling: "abuse", categories: ["protection_event"] },
  { abuseConfirmed: true },
  { protectionMentioned: true },
  { source: "conversation_summary", riskLevel: "review", categories: ["family", "protection_event"] },
]) assert(row({ ...base, ...flags }).includes(FAMILY_WARNING), `受暴要寫不要轉告家人：${JSON.stringify(flags)}`);
assert(!row({ ...base, handling: "standard" }).includes(FAMILY_WARNING), "一般的不寫");

const states = row({ ...base, notified: { opened: 1, sent: 2, sending: 1, failed: 1, unreachable: 1 } });
for (const text of ["已打開", "已送出", "正在送", "沒送出去", "手機收不到", "2 位"]) assert(states.includes(text), `通知結果要寫：${text}`);
assert(row({ ...base, notified: {} }).includes("沒有發"), "沒發要寫沒有發");
const unread = build({ notifiedKnown: false })(base);
assert(unread.includes("讀不到") && !unread.includes("沒有發"), "讀不到不能寫成沒有發");

// 四、三種外語都有
for (const locale of ["en", "ja", "es"]) {
  const catalog = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "web", "src", "i18n", `admin-${locale}.json`), "utf8"));
  for (const text of ["安全紀錄", "通知聯絡人", "加害人可能就是家人，不要轉告家人。", "已打開", "已送出", "正在送", "沒送出去", "手機收不到", "沒有發",
    "寧寧當下會引導撥 119／1925，必要時通知用戶自己選的聯絡人。沐寧不是緊急服務，這裡只留紀錄。"]) {
    assert(catalog.exact[text], `${locale} 少了：${text}`);
  }
}

console.log("Admin safety record-only OK");

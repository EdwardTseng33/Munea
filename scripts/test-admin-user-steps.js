"use strict";

// 後台「走到哪一步」與「每個月花多少」（2026-12-28）：最怕的是把「讀不到」寫成「沒有」。
// 跑法：node scripts/test-admin-user-steps.js

const assert = require("assert");
const fs = require("fs");
const path = require("path");

const js = fs.readFileSync(path.join(__dirname, "..", "web", "src", "admin.js"), "utf8");
const cut = (from, to) => {
  const start = js.indexOf(from), end = js.indexOf(to, start);
  assert(start > 0 && end > start, `找不到：${from}`);
  return js.slice(start, end);
};
const line = (from) => cut(from, "\n");
const NOW = Date.parse("2026-07-28T08:00:00Z");
const build = (data, errors) => new Function("Date", "state", `
  const ADMIN_FORMAT_LOCALE="zh-TW", D=()=>state.data, subM=()=>D().subscriptionMetrics||{}, unread=(k)=>!D()[k]&&!!state.errors[k];
  ${line("  const esc = (v)")} ${line("  const n = (v)")} ${line("  function fmtMoney(v)")} ${line("  function fmtDay(v)")} ${line("  function emptyBox(text)")}
  ${cut("  const STEPS=[", "  function acctInitial(nm)")} ${cut("  const COST_LOW=", "  // ══════════ 營收・收入")}
  return { userStep, lastSeenOffset, stepCell, stepSplit, costCards, costHeadline };`)(
  class extends Date { constructor(...a) { super(...(a.length ? a : [NOW])); } static now() { return NOW; } }, { data, errors: errors || {} });
const text = (html) => html.split("<").map((part, i) => (i ? part.slice(part.indexOf(">") + 1) : part)).join("").replace(/\s+/g, " "); // 只留畫面上的字

// 一、走到哪一步
const page = build({});
const user = (o) => ({ plan: "free", points: 5, createdAt: "2026-07-20T02:00:00Z", lastSeenAt: "2026-07-20T03:00:00Z", ...o, usage: { lifetimeMinutes: 0, ...o.usage } });
for (const [step, a] of [
  ["silent", user({})],
  ["talking", user({ points: 2, usage: { lifetimeMinutes: 3 } })],
  ["used", user({ points: 0, usage: { lifetimeMinutes: 5 } })],
  ["plan", user({ plan: "plus", usage: { lifetimeMinutes: null } })],
  ["unread", user({ usage: { lifetimeMinutes: null } })],
]) assert.strictEqual(page.userStep(a), step);
assert(text(page.stepCell(user({ usage: { lifetimeMinutes: null } }))).includes("聊聊分鐘讀不到"), "查不到分鐘不能寫成還沒聊過");

// 二、隔天有沒有回來：照台灣的日子算。7/20 23:30 註冊、7/21 00:10 再開＝隔天
const late = user({ createdAt: "2026-07-20T15:30:00Z", lastSeenAt: "2026-07-20T16:10:00Z" });
for (const [words, a] of [
  ["之後沒再來", user({})], ["隔天有回來", late], ["第 6 天還有來", user({ lastSeenAt: "2026-07-26T03:00:00Z" })],
  ["第 3 天還有來", user({ lastSeenAt: null, usage: { lastActiveAt: "2026-07-23T03:00:00Z" } })],
  ["還沒開過 App", user({ lastSeenAt: null })], ["今天剛註冊", user({ createdAt: "2026-07-28T02:00:00Z", lastSeenAt: "2026-07-28T02:01:00Z" })],
]) assert(text(page.stepCell(a)).includes(words), `${words} ← ${text(page.stepCell(a))}`);
assert(text(page.stepCell(late)).includes("7/20 註冊"), "註冊日期用台灣時間");
assert.strictEqual((page.stepSplit([user({}), late], "silent").match(/ dim"/g) || []).length, 3, "選了一步，其他三步變淡");
assert(!page.stepSplit([user({})]).includes("讀不到"));
assert(text(page.stepSplit([user({}), user({ usage: { lifetimeMinutes: null } })])).includes("聊聊分鐘讀不到1 戶"), "讀不到的要另外列，加起來才會等於註冊戶數");

// 三、花費：讀不到、沒紀錄、太久沒更新、快用完，四種都要講出來
const costs = (o) => ({ months: [{ month: "2026-07", asOf: "2026-07-27", aiTwd: 1200, cloudTwd: 800, totalTwd: 2000 }, { month: "2026-06", asOf: "2026-07-01", aiTwd: 900, cloudTwd: 100, totalTwd: 1000 }],
  aiBalance: { amountTwd: 1600, asOf: "2026-07-27", lastsUntil: "2026-09-01" }, database: null, ...o });
const show = (c, errors) => { const p = build({ costs: c, subscriptionMetrics: { mrr: 599 } }, errors); return `${p.costHeadline()}${text(p.costCards())}`; };
const good = show(costs());
for (const words of ["7月到 7/27 花了 NT$2,000。", "賠 NT$1,401", "6月", "到 7/27", "大約用到 9/1", "7/27 記的"]) assert(good.includes(words), `${words} ← ${good}`);
assert(!good.includes("沒更新") && !good.includes("該儲值"), good);
assert(good.indexOf("每個月花多少") < good.indexOf("AI 還剩多少錢"));
const low = show(costs({ aiBalance: { amountTwd: 320, asOf: "2026-07-27", lastsUntil: "2026-08-02" } }));
assert(low.startsWith("AI 只剩 NT$320，該儲值了。") && low.includes("快用完了，大約用到 8/2。") && low.indexOf("AI 還剩多少錢") < low.indexOf("每個月花多少"), low);
const gone = show(costs({ aiBalance: { amountTwd: 1600, asOf: "2026-07-01", lastsUntil: "2026-07-20" } }));
assert(gone.startsWith("AI 的錢可能已經用完了。") && gone.includes("已經 27 天沒更新，可能剩更少。"), gone);
const broken = show(undefined, { costs: "http_500" });
assert(broken.includes("花費暫時讀不到。") && broken.includes("這一格暫時讀不到。") && !broken.includes("NT$"), broken);
const none = show({ months: [], aiBalance: null, database: null });
assert(none.includes("還沒有花費紀錄") && !none.includes("NT$"), none);
const stale = show(costs({ months: [{ month: "2026-06", asOf: "2026-06-30", aiTwd: 1, cloudTwd: 1, totalTwd: 2 }], aiBalance: { amountTwd: -9, asOf: "2026-06-30", lastsUntil: null } }));
assert(stale.includes("已經 28 天沒更新。") && stale.includes("−NT$9") && stale.includes("可能已經用完了，該儲值了。"), stale);
assert(show(costs({ aiBalance: null })).includes("還沒有餘額紀錄。"));

console.log("Admin user steps and spending OK");

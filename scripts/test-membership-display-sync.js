#!/usr/bin/env node
/* 會員身分或分鐘變了之後，方案與分鐘要「一起、用最新的」更新 · 2026-12-04
 *
 * 起因：Edward 用後台把自己帳號開成 Pro，手機首頁還掛著「免費」；往下查，每條會改變會員身分的路
 * 都各有一塊沒跟上（用瀏覽器實跑的那支 scripts/app-membership-sync-browser-check.js 抓到的）：
 *   - 訂閱成功：只重問方案、不問分鐘 → 畫面「已經是 Pro、這個月還剩 0 分鐘」
 *   - 買之前送出的那次詢問晚到 → 舊答案把剛買的方案蓋回免費
 *   - 加買分鐘：只改手機上的累計數，畫面讀的是主機合計 → 買完數字不動
 *   - 開通碼／後台開通／到期：只問方案 → 分鐘是舊的
 *   - 首頁「免費」標籤只在登入狀態變動時重畫
 *
 * 那支要開瀏覽器、自動檢查跑不了；這支把 web/src/app.js 的相關幾段原文抽出來直接跑
 * （手法同 scripts/test-plan-asked-after-login-restore.js），每次改程式都會檢查：
 *   A. 主機的錢包摘要怎麼套到畫面數字上（含「沒帶合計就不算數」）
 *   B. 同時問兩次分鐘：先送的晚到，不能蓋掉後送的
 *   C. 方案變了 → 舊的月額數字收起來、馬上再問一次分鐘；方案沒變 → 不多問
 *   D. 「一定要問新的」：路上已有一次詢問時，等它回來後再問一次，以後到的為準
 *   E. 手機快照：當時不知道月額（null）不能還原成 0；合計分鐘有記、有還原；訂閱只留兩格
 *   F. 各個入口的接線：購買成功、恢復購買、開通碼、管理方案、重畫方案
 *
 * 跑法：node scripts/test-membership-display-sync.js（不需網路、不需鑰匙）
 */
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const app = fs.readFileSync(path.join(root, 'web', 'src', 'app.js'), 'utf8').replace(/\r\n/g, '\n');
const store = fs.readFileSync(path.join(root, 'web', 'src', 'store.js'), 'utf8').replace(/\r\n/g, '\n');

function slice(startMarker, stopMarker, label, from = 0) {
  const start = app.indexOf(startMarker, from);
  assert.ok(start >= 0, `抽取失敗：找不到「${label}」的起點`);
  const stop = app.indexOf(stopMarker, start + startMarker.length);
  assert.ok(stop >= 0, `抽取失敗：找不到「${label}」的終點`);
  return app.slice(start, stop);
}

const planAsk = slice('const PLAN_RETRY_DELAYS_MS = ', '// 機構開通碼視窗', '問方案');
const snap = slice('const CREDIT_SNAP_KEY = ', 'function muneaAllowance() {', '手機快照');
const credits = slice('function applyServerWalletSummary(summary) {', 'let _callTimerInt = null', '問分鐘');

const HARNESS = [
  planAsk, snap, credits,
  '__out.plan = refreshServerPlanEntitlement;',
  '__out.credits = refreshServerCredits;',
  '__out.membership = refreshMembershipFromServer;',
  '__out.applyWallet = applyServerWalletSummary;',
  '__out.saveSnap = saveCreditSnap;',
  '__out.restoreSnap = restoreCreditSnap;',
  '__out.resetMeta = () => { CREDIT_META.allowance = null; CREDIT_META.includedMonthly = null; CREDIT_META.purchased = null; CREDIT_META.subscription = null; POINTS.serverRemaining = null; };',
].join('\n');

const settle = async (rounds = 12) => { for (let i = 0; i < rounds; i += 1) await new Promise(setImmediate); };

function makeApp({ plan = 'free', userId = 'user-a' } = {}) {
  const local = new Map([['munea.plan', plan]]);
  const calls = { renderPlanState: 0, renderPoints: 0, planCard: 0, asked: [] };
  const pending = [];   // 還沒回的請求：{ path, resolve }
  const state = { status: 'signed-in', userId, authUserId: userId, event: 'SIGNED_IN' };
  const window = {
    __muneaRenderPlanState: () => { calls.renderPlanState += 1; },
    __muneaRenderPlanCard: () => { calls.planCard += 1; },
    __muneaAfterCircleSync: () => {},
  };
  const known = {
    window,
    localStorage: {
      getItem: (k) => (local.has(k) ? local.get(k) : null),
      setItem: (k, v) => { local.set(k, String(v)); },
      removeItem: (k) => { local.delete(k); },
    },
    CREDIT_META: { allowance: null, familyShare: null, includedMonthly: null, subscription: null },
    POINTS: { total: 0, used: 0, serverRemaining: null },
    authState: () => state,
    isLoggedIn: () => state.status === 'signed-in',
    brainPost: (pathName) => new Promise((resolve) => { calls.asked.push(pathName); pending.push({ path: pathName, resolve }); }),
    renderPoints: () => { calls.renderPoints += 1; },
    muneaNonNegInt: (value) => { const n = Number(value); return Number.isFinite(n) ? Math.max(0, Math.round(n)) : null; },
    setTimeout: () => 1,
    clearTimeout: () => {},
    __out: {},
  };
  const scope = new Proxy(known, {
    has: (t, k) => typeof k === 'string',
    get: (t, k) => {
      if (typeof k !== 'string') return undefined;
      if (k in t) return t[k];
      if (k in globalThis) return globalThis[k];
      return () => undefined;
    },
    set: (t, k, v) => { t[k] = v; return true; },
  });
  // eslint-disable-next-line no-new-func
  new Function('__scope', `with (__scope) {\n${HARNESS}\n}`)(scope);
  const answer = async (pathName, body) => {
    const index = pending.findIndex((item) => item.path === pathName);
    assert.ok(index >= 0, `沒有等著回的 ${pathName}`);
    pending.splice(index, 1)[0].resolve(body);
    await settle();
  };
  return { out: known.__out, meta: known.CREDIT_META, points: known.POINTS, local, calls, pending, state, answer };
}

const planAnswer = (plan, expiresAt = '2027-01-03T00:00:00Z') => ({
  ok: true,
  billing: {
    activePlan: plan,
    subscription: {
      status: plan === 'free' ? 'inactive' : 'active', expiresAt: plan === 'free' ? null : expiresAt,
      productId: 'net.munea.app.pro.monthly', originalTransactionId: '2000000000000001',
    },
  },
});
const creditAnswer = (includedMonthly, purchased, extra = {}) => ({
  ok: true,
  walletSummary: { includedMonthly, purchased, freeAllowance: 0, total: includedMonthly + purchased },
  allowance: { mode: 'plan' },
  ...extra,
});

(async () => {
  // ── A. 錢包摘要怎麼套 ─────────────────────────────────────────────
  {
    const a = makeApp({ plan: 'pro' });
    assert.equal(a.out.applyWallet({ includedMonthly: 180, purchased: 20, total: 200 }), true);
    assert.equal(a.meta.includedMonthly, 180);
    assert.equal(a.meta.purchased, 20, '加買的分鐘要另外記（方案卡要寫一行）');
    assert.equal(a.points.serverRemaining, 200);
    assert.equal(a.out.applyWallet(null), false, '沒有摘要＝沒套');
    assert.equal(a.out.applyWallet(undefined), false);
    assert.equal(a.points.serverRemaining, 200, '沒有摘要時不能動原本的合計');
    assert.equal(a.out.applyWallet({ includedMonthly: 200 }), false, '沒帶合計不算套上（呼叫端要靠這個決定要不要自己補）');
    assert.equal(a.meta.includedMonthly, 200);
    assert.equal(a.points.serverRemaining, 200);
    a.out.applyWallet({ includedMonthly: 0, purchased: 0, total: 0 });
    assert.equal(a.points.serverRemaining, 0, '合計 0 是真的 0，要套上');
    assert.equal(a.meta.includedMonthly, 0);
  }

  // ── B. 同時問兩次分鐘：先送的晚到不能蓋掉後送的 ─────────────────────
  {
    const a = makeApp({ plan: 'pro' });
    void a.out.credits();          // 第 1 次（買之前）
    void a.out.credits();          // 第 2 次（買之後）
    assert.equal(a.pending.length, 2);
    const [first, second] = a.pending.slice();
    second.resolve(creditAnswer(200, 300)); a.pending.splice(a.pending.indexOf(second), 1);
    await settle();
    assert.equal(a.points.serverRemaining, 500, '後送的那次回來要套上');
    first.resolve(creditAnswer(12, 0)); a.pending.splice(a.pending.indexOf(first), 1);
    await settle();
    assert.equal(a.points.serverRemaining, 500, '先送的那次晚到，是舊答案，不能蓋掉');
    assert.equal(a.meta.includedMonthly, 200);
  }
  {
    // 等回覆的時候換人登入：上一個人的分鐘不能套到這個人身上
    const a = makeApp({ plan: 'pro' });
    void a.out.credits();
    a.state.userId = 'user-b'; a.state.authUserId = 'user-b';
    await a.answer('/credits/balance', creditAnswer(150, 24));
    assert.equal(a.points.serverRemaining, null, '換人了，上一個人的分鐘不能套上');
  }
  {
    // 主機故障（沒回東西）：原本的數字留著
    const a = makeApp({ plan: 'pro' });
    a.out.applyWallet({ includedMonthly: 150, purchased: 24, total: 174 });
    void a.out.credits();
    await a.answer('/credits/balance', null);
    assert.equal(a.points.serverRemaining, 174, '主機沒回，不能把分鐘清掉或改掉');
    assert.equal(a.meta.includedMonthly, 150);
  }

  // ── C. 方案變了就連分鐘一起問 ─────────────────────────────────────
  {
    const a = makeApp({ plan: 'free' });
    a.out.applyWallet({ includedMonthly: 0, purchased: 0, total: 5 });   // 免費時期：月額 0
    void a.out.plan();
    await a.answer('/entitlements', planAnswer('pro'));
    assert.equal(a.local.get('munea.plan'), 'pro');
    assert.equal(a.meta.includedMonthly, null, '方案變了：免費時期那個「月額 0」要收起來，不能畫成「這個月還剩 0 分鐘」');
    assert.deepEqual(a.calls.asked, ['/entitlements', '/credits/balance'], '方案變了要馬上再問一次分鐘');
    assert.ok(a.calls.renderPlanState >= 1, '要重畫方案');
    await a.answer('/credits/balance', creditAnswer(200, 24));
    assert.equal(a.meta.includedMonthly, 200);
    assert.equal(a.points.serverRemaining, 224);
  }
  {
    const a = makeApp({ plan: 'pro' });
    void a.out.plan();
    await a.answer('/entitlements', planAnswer('pro'));
    assert.deepEqual(a.calls.asked, ['/entitlements'], '方案沒變就不多問分鐘（這支每次回到前景都會跑）');
  }
  {
    // 到期降回免費也算「變了」
    const a = makeApp({ plan: 'pro' });
    a.out.applyWallet({ includedMonthly: 150, purchased: 24, total: 174 });
    void a.out.plan();
    await a.answer('/entitlements', planAnswer('free'));
    assert.equal(a.local.get('munea.plan'), 'free');
    assert.deepEqual(a.calls.asked, ['/entitlements', '/credits/balance']);
  }

  // ── D. 「一定要問新的」 ──────────────────────────────────────────
  {
    const a = makeApp({ plan: 'free' });
    void a.out.plan();                       // 買之前就在路上的那一次
    void a.out.membership();                 // 買完：方案＋分鐘一起、而且要新的
    await settle();
    assert.deepEqual(a.calls.asked, ['/entitlements', '/credits/balance'],
      '路上已經有一次問方案：先不重複送，等它回來');
    await a.answer('/entitlements', planAnswer('free'));     // 舊答案（買之前）
    assert.equal(a.calls.asked.filter((p) => p === '/entitlements').length, 2,
      '舊的那次回來之後，一定要再問一次新的');
    await a.answer('/entitlements', planAnswer('pro'));      // 新答案
    assert.equal(a.local.get('munea.plan'), 'pro', '以後到的新答案為準');
  }
  {
    const a = makeApp({ plan: 'free' });
    void a.out.plan();
    void a.out.plan();                       // 一般情況（沒要求新的）：同一刻重複要問只送一次
    await settle();
    assert.equal(a.calls.asked.filter((p) => p === '/entitlements').length, 1);
  }

  // ── D2. 下一次給分鐘是哪一天（2026-12-20）──────────────────────────
  // 伺服器每個月照訂閱那一天給分鐘；年繳的到期日在一年後，不能拿來當「哪天再給」。
  {
    const source = slice('  function nextMinutesAt(sub) {', '  function planMonthFacts() {', '下一次給分鐘的日子');
    const nextOn = (now, sub) => {
      const RealDate = Date;
      class FixedDate extends RealDate { static now() { return new RealDate(now).getTime(); } }
      return vm.runInNewContext(`${source}\nnextMinutesAt(sub)`, { Date: FixedDate, Number, Math, sub });
    };
    const active = (expiresAt, extra = {}) => ({ status: 'active', expiresAt, ...extra });
    assert.equal(nextOn('2026-12-20T04:00:00Z', active('2027-01-09T04:00:00Z')), '2027-01-09T04:00:00.000Z', '月繳＝到期日那天');
    assert.equal(nextOn('2026-12-20T04:00:00Z', active('2027-11-09T04:00:00Z')), '2027-01-09T04:00:00.000Z', '年繳要講下一個月的同一天，不是一年後');
    assert.equal(nextOn('2027-02-10T00:00:00Z', active('2027-08-31T00:00:00Z')), '2027-02-28T00:00:00.000Z', '沒有 31 號的月份用月底');
    assert.equal(nextOn('2026-12-20T04:00:00Z', active('2027-01-09T04:00:00Z', { willRenew: false })), '', '已取消續訂、這期就結束的人，不能說到期那天會再給');
    assert.equal(nextOn('2026-12-20T04:00:00Z', active('2027-11-09T04:00:00Z', { willRenew: false })), '2027-01-09T04:00:00.000Z', '年繳取消續訂，期限內每個月還是照給');
    assert.equal(nextOn('2026-12-20T04:00:00Z', { status: 'expired', expiresAt: '2027-01-09T04:00:00Z' }), '', '沒有訂閱就不講');
    assert.equal(nextOn('2026-12-20T04:00:00Z', null), '');
    assert.ok(/facts\.ends\s*\n?\s*\? muneaT\('settings\.endsOn'/.test(app), '已取消續訂的人，設定頁要寫「用到哪天」，不能寫「續訂」');
  }

  // ── E. 手機快照 ──────────────────────────────────────────────────
  {
    const a = makeApp({ plan: 'pro' });
    a.meta.allowance = { mode: 'plan' };
    a.meta.subscription = { status: 'active', expiresAt: '2027-01-03T00:00:00Z', productId: 'net.munea.app.pro.monthly', originalTransactionId: '2000000000000001' };
    a.out.applyWallet({ includedMonthly: 180, purchased: 20, total: 200 });
    const saved = JSON.parse(a.local.get('munea.creditSnap.v1'));
    assert.equal(saved.total, 200, '快照要記主機上次說的合計分鐘');
    assert.deepEqual(saved.subscription, { status: 'active', expiresAt: '2027-01-03T00:00:00Z' },
      '快照裡的訂閱只留狀態與到期日，不放產品編號與蘋果交易編號');
    a.out.resetMeta();
    assert.equal(a.out.restoreSnap(), true);
    assert.equal(a.points.serverRemaining, 200, '開 App 主機還沒回之前，先用上次主機說的合計');
    assert.equal(a.meta.includedMonthly, 180);
    assert.equal(a.meta.purchased, 20, '加買的分鐘也要從快照還原');
  }
  {
    const a = makeApp({ plan: 'pro' });
    a.meta.allowance = { mode: 'plan' };
    a.meta.includedMonthly = null;
    a.out.saveSnap();
    a.out.resetMeta();
    a.out.restoreSnap();
    assert.equal(a.meta.includedMonthly, null, '當時不知道月額（null）不能還原成 0');
    assert.equal(a.points.serverRemaining, null, '快照沒有合計就不要編一個');
  }
  {
    // 換了人：上一個人的快照不能用
    const a = makeApp({ plan: 'pro' });
    a.out.applyWallet({ includedMonthly: 180, purchased: 20, total: 200 });
    a.out.resetMeta();
    a.state.userId = 'user-b'; a.state.authUserId = 'user-b';
    assert.equal(a.out.restoreSnap(), false);
    assert.equal(a.points.serverRemaining, null);
    assert.equal(a.local.has('munea.creditSnap.v1'), false, '帳號對不上的快照要刪掉');
  }

  // ── F. 各入口的接線 ──────────────────────────────────────────────
  const applyPurchase = slice('window.__muneaApplyPurchase = function (productId, purchase) {', 'const famSwitch = ', '購買成功入口');
  const subBranch = applyPurchase.slice(applyPurchase.indexOf('if (SUB_PID[pid]) {'), applyPurchase.indexOf('if (PT_PID[pid]) {'));
  const ptsBranch = applyPurchase.slice(applyPurchase.indexOf('if (PT_PID[pid]) {'));
  assert.ok(subBranch.includes('applyServerWalletSummary(paidWallet)'), '訂閱成功：主機帶回來的錢包要當場套上');
  assert.ok(subBranch.includes('CREDIT_META.includedMonthly = null'), '訂閱成功而主機沒帶錢包：月額先當不知道，不沿用免費時期的 0');
  assert.ok(subBranch.includes('CREDIT_META.subscription = paidSubscription'), '訂閱成功：到期日當場就有');
  assert.ok(/if \(!simulated\) void refreshMembershipFromServer\(\);/.test(subBranch), '訂閱成功：方案與分鐘一起向主機問回來');
  assert.ok(ptsBranch.includes('applyServerWalletSummary(paidWallet)'), '加買分鐘：主機帶回來的合計要當場套上');
  assert.ok(/if \(!simulated\) void refreshServerCredits\(\);/.test(ptsBranch), '加買分鐘：買完要向主機問一次分鐘');
  assert.ok(ptsBranch.includes('renderAfterCreditChange()'), '加買分鐘：分鐘相關的畫面都要重畫');
  assert.ok(store.includes('data.walletSummary = verified.payload.walletSummary'),
    'store.js：主機驗證完帶回來的錢包摘要要交給購買成功入口（恢復購買也走這條）');

  const bridge = app.match(/window\.__muneaSeatCodeBridge = \{([^}]*)\};/);
  assert.ok(bridge && bridge[1].includes('refreshPlan: () => refreshMembershipFromServer()'), '開通碼成功：方案與分鐘一起重讀');

  const manage = slice("if ($('#managePlanBtn')) $('#managePlanBtn').addEventListener('click', () => {", "if ($('#planChangeBtn'))", '管理方案按鈕');
  assert.ok(manage.includes('void refreshServerPlanEntitlement();') && manage.includes('void refreshServerCredits();'),
    '點「管理方案」：方案與分鐘都要問');

  const renderPlanState = slice('  function renderPlanState() {', '  window.__muneaRenderPlanState = renderPlanState;', '重畫方案');
  assert.ok(renderPlanState.includes('renderFreeMemberBadge()'), '重畫方案時，首頁「免費」標籤也要跟著畫');
  assert.ok(renderPlanState.includes('renderMemBadge(plan)') && renderPlanState.includes('renderPlanCard()'),
    '重畫方案要涵蓋帳號卡標籤與方案卡');

  // 方案卡：付費多一行加買的分鐘；免費的大數字要把手上留著的加買分鐘算進去
  const planCard = slice('  function renderPlanCard() {', '  window.__muneaRenderPlanCard = renderPlanCard;', '方案卡');
  assert.ok(planCard.includes("$('#pcExtra')") && planCard.includes("'settings.boughtLeft'"), '付費方案卡要有「加買的還有幾分鐘」那一行');
  assert.ok(planCard.includes('Math.max(onceLeft, totalLeft === null ? 0 : totalLeft)'),
    '免費方案卡的「還能聊幾分鐘」要含手上留著的加買分鐘（到期降回免費的人撥得出去，不能寫 0）');
  const html = fs.readFileSync(path.join(root, 'web', 'index.html'), 'utf8');
  assert.ok(html.includes('<span class="pc-extra" id="pcExtra" hidden></span>'), '畫面檔的方案卡少了加買那一行（#pcExtra）');
  for (const locale of ['zh-TW', 'en', 'ja', 'es']) {
    const catalog = JSON.parse(fs.readFileSync(path.join(root, 'web', 'src', 'i18n', `${locale}.json`), 'utf8'));
    assert.ok(String(catalog['settings.boughtLeft'] || '').includes('{minutes}'), `${locale} 少了 settings.boughtLeft`);
  }

  console.log('Membership display sync PASS：錢包摘要套用、慢回覆不蓋新答案、方案變了連分鐘一起問、一定問新的、手機快照、六個入口接線');
})().catch((error) => { console.error(error); process.exit(1); });

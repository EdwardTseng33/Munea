#!/usr/bin/env node
/* 會員身分轉換後，畫面每一處是否跟主機一致（瀏覽器實跑）· 2026-12-04
 *
 * 起因：Edward 12/4 用後台把自己帳號開成 Pro——主機帳本是 Pro、分鐘也照扣，
 * 手機上首頁頭像下的標籤卻還是「免費」。查下去發現「方案變了之後哪些地方要重畫」
 * 散在好幾處、各管各的。這支把每一條會改變會員身分或分鐘的路都實際走一次，
 * 走完後把畫面上每個講方案／分鐘的地方讀出來，跟假主機的答案比。
 *
 * 走的路：
 *   boot-late-login   開 App 時登入結果晚到（真機的情況）
 *   new-device        換手機／重裝：手機上什麼都沒記
 *   admin-grant       後台開通，App 開著、切到背景再回來
 *   open-plan-page    後台開通後，使用者點「管理方案」
 *   subscribe         在手機上訂閱（蘋果付款成功、主機驗證通過）
 *   top-up            在手機上加買分鐘
 *   seat-code         輸入機構開通碼
 *   expiry            訂閱到期、降回免費（手上還留著加買的分鐘）
 *   restore           恢復購買
 *
 * 只開本機：自己起一個只聽 127.0.0.1 的靜態檔案伺服器，主機的回答全部由這支假造，
 * 登入模組換成假的。不碰正式、不碰測試機、不碰蘋果、不需要鑰匙。
 *
 * 跑法：
 *   MUNEA_PLAYWRIGHT_PATH=<playwright-core 資料夾> node scripts/app-membership-sync-browser-check.js
 *   加 --report 只印各條路的畫面讀數、不判對錯；加 --shots <資料夾> 另存每條路的截圖。
 */
'use strict';

const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const WEB = path.join(ROOT, 'web');
const HOST = '127.0.0.1';
const PORT = Number(process.env.MUNEA_MEMBERSHIP_CHECK_PORT || 4187);
const VIEWPORT = Object.freeze({ width: 390, height: 844 });
const REPORT_ONLY = process.argv.includes('--report');
const SHOTS_DIR = (() => {
  const i = process.argv.indexOf('--shots');
  return i >= 0 && process.argv[i + 1] ? path.resolve(process.argv[i + 1]) : null;
})();
const ONLY = (() => {
  const i = process.argv.indexOf('--only');
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1].split(',') : null;
})();

const CONTENT_TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.png': 'image/png',
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.svg': 'image/svg+xml', '.webp': 'image/webp',
  '.woff2': 'font/woff2', '.woff': 'font/woff', '.riv': 'application/octet-stream', '.wasm': 'application/wasm',
  '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.ico': 'image/x-icon',
};

function playwrightApi() {
  const configured = process.env.MUNEA_PLAYWRIGHT_PATH;
  if (!configured) throw new Error('MUNEA_PLAYWRIGHT_PATH 要指到本機的 playwright-core 資料夾');
  return require(path.resolve(configured));
}

function chromeExecutable() {
  if (process.env.MUNEA_CHROME_PATH) return process.env.MUNEA_CHROME_PATH;
  const found = [
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    '/usr/bin/google-chrome', '/usr/bin/chromium-browser', '/usr/bin/chromium',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  ].find((candidate) => fs.existsSync(candidate));
  if (!found) throw new Error('找不到 Chrome（可用 MUNEA_CHROME_PATH 指定）');
  return found;
}

function staticServer() {
  return http.createServer((req, res) => {
    const url = new URL(req.url, `http://${HOST}:${PORT}`);
    let rel = decodeURIComponent(url.pathname);
    if (rel === '/') rel = '/index.html';
    const target = path.normalize(path.join(WEB, rel));
    // 直接讀、讀不到就 404（不先問「在不在」再讀，兩步之間檔案可能被換掉）。
    let body = null;
    if (target.startsWith(WEB + path.sep)) {
      try { body = fs.readFileSync(target); } catch (e) { body = null; }
    }
    if (body === null) {
      res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end('{"ok":false,"error":"not_found"}');
      return;
    }
    res.writeHead(200, {
      'Content-Type': CONTENT_TYPES[path.extname(target).toLowerCase()] || 'application/octet-stream',
      'Cache-Control': 'no-store',
    });
    res.end(body);
  });
}

// 假的登入模組：跟 web/src/auth.js 對外的樣子一樣，登入結果由測試決定什麼時候出來。
const AUTH_STUB = `
(function () {
  var EVENT = 'munea:auth-state';
  var session = null, status = 'guest', lastEvent = 'INITIAL';
  function publicState() {
    var user = session ? session.user : null;
    return {
      configured: true, developerMode: false, status: status, event: lastEvent, user: user,
      userId: user ? user.id : null, authUserId: user ? user.id : null, email: user ? user.email : null,
      name: user ? 'Munea QA' : null, provider: user ? 'apple' : null, avatarUrl: null,
    };
  }
  function emit() { window.dispatchEvent(new CustomEvent(EVENT, { detail: publicState() })); }
  function signIn(id) {
    session = { user: { id: id || 'user-a', email: 'qa@example.test', user_metadata: {}, app_metadata: { provider: 'apple' } } };
    status = 'signed-in'; lastEvent = 'SIGNED_IN'; emit();
  }
  function signOut() { session = null; status = 'guest'; lastEvent = 'SIGNED_OUT'; emit(); return Promise.resolve({ ok: true }); }
  var delay = Number(window.__authStubDelayMs);
  var ready = new Promise(function (resolve) {
    if (window.__authStubStart === 'guest') { setTimeout(function () { lastEvent = 'NO_SESSION'; emit(); resolve(publicState()); }, 0); return; }
    if (!(delay > 0)) { signIn('user-a'); resolve(publicState()); return; }
    setTimeout(function () { signIn('user-a'); resolve(publicState()); }, delay);
  });
  window.MuneaAuth = {
    AUTH_STATE_EVENT: EVENT, providers: Object.freeze({ APPLE: 'apple', GOOGLE: 'google' }),
    init: function () { return ready; }, state: publicState, isConfigured: function () { return true; },
    signInWithProvider: function () { signIn('user-a'); return Promise.resolve({ ok: true }); },
    signInWithApple: function () { signIn('user-a'); return Promise.resolve({ ok: true }); },
    signInWithGoogle: function () { signIn('user-a'); return Promise.resolve({ ok: true }); },
    signInAsDeveloper: function () { return Promise.resolve({ ok: false }); },
    signInWithTestAccount: function () { return Promise.resolve({ ok: false }); },
    signOut: signOut,
    getAccessToken: function () { return Promise.resolve(session ? 'local-test-token' : null); },
    recoverRejectedSession: function () { return Promise.resolve({ ok: false }); },
  };
  window.__authStub = { signIn: signIn, signOut: signOut };
})();
`;

// 假主機的帳本。每條路自己改它，App 來問就照它答。
function freshLedger() {
  return {
    plan: 'free',
    expiresAt: '',
    includedMonthly: 0,
    purchased: 0,
    freeAllowance: 5,
    seatCodeResult: null,
    hits: {},
    down: false,       // true＝主機故障（回 500）
    delayMs: {},       // 某條路徑的回答晚幾毫秒才到（答案在「收到請求那一刻」就定了）
  };
}
function walletSummary(ledger) {
  const total = ledger.includedMonthly + ledger.purchased + ledger.freeAllowance;
  return {
    includedMonthly: ledger.includedMonthly, purchased: ledger.purchased,
    freeAllowance: ledger.freeAllowance, total, currencyCode: 'MUNEA_CREDIT',
  };
}
function billing(ledger) {
  const paid = ledger.plan !== 'free';
  return {
    schemaVersion: 1, accountId: 'acct-a', platform: 'ios', provider: 'apple_storekit2',
    activePlan: ledger.plan,
    subscription: {
      status: paid ? 'active' : 'inactive', productId: paid ? `net.munea.app.${ledger.plan}.monthly` : null,
      originalTransactionId: paid ? 'tx-1' : null, expiresAt: paid ? ledger.expiresAt : null,
      willRenew: paid, lastVerifiedAt: '2026-12-04T00:00:00Z',
    },
    entitlements: {}, usageLedger: {}, serverVerificationRequired: false,
  };
}
function brainAnswer(pathname, body, ledger) {
  ledger.hits[pathname] = (ledger.hits[pathname] || 0) + 1;
  if (pathname === '/entitlements') {
    const b = billing(ledger);
    return { ok: true, billing: b, entitlements: b.entitlements, subscription: b.subscription,
      capabilities: { familySharedMinutes: false, freeOnce: true } };
  }
  if (pathname === '/credits/balance') {
    return {
      ok: true, walletSummary: walletSummary(ledger), wallets: [], recentTransactions: [],
      allowance: ledger.plan === 'free'
        ? { mode: 'free_once', grant: 5, remaining: ledger.freeAllowance }
        : { mode: 'plan' },
      familyShare: null, backend: {},
    };
  }
  if (pathname === '/enterprise/redeem-code') {
    if (ledger.seatCodeResult) Object.assign(ledger, ledger.seatCodeResult);
    return { ok: true, result: 'activated', planTier: ledger.plan, organizationName: '測試機構', expiresAt: ledger.expiresAt };
  }
  if (pathname === '/account-bootstrap') return { ok: true, store: {}, accountId: 'acct-a' };
  return { ok: true };
}

// 把畫面上每個講方案／分鐘的地方讀出來。
async function readScreen(page) {
  return page.evaluate(() => {
    const text = (sel) => { const el = document.querySelector(sel); return el ? el.textContent.replace(/\s+/g, ' ').trim() : null; };
    const shown = (sel) => {
      const el = document.querySelector(sel);
      if (!el) return null;
      return !(el.hidden || getComputedStyle(el).display === 'none');
    };
    const planCard = document.getElementById('planCard');
    const currentPick = document.querySelector('.ppk.is-cur');
    return {
      storedPlan: localStorage.getItem('munea.plan') || '(空)',
      homeFreeTagShown: shown('#homeMemberBadge'),
      accountBadge: text('#memBadge'),
      planCardMode: planCard ? planCard.dataset.mode : null,
      planCardTitle: text('#pcHeadTitle'),
      planCardRenew: text('#pcHeadMeta'),
      planCardMinutes: text('#pcBig'),
      planCardBought: shown('#pcExtra') ? text('#pcExtra') : null,
      planName: text('#setPlanName'),
      manageButton: text('#managePlanBtn'),
      topUpShown: shown('#planTopUpRow'),
      chatPill: text('.hud-pill.pts'),
      chatPillShown: shown('.hud-pill.pts'),
      settingsBalance: text('#ptsLeft'),
      modalCurrentPlan: currentPick ? currentPick.dataset.t : null,
      modalTopUpRowShown: shown('#planTopUpRow'),
    };
  });
}

// 切到背景一陣子再回來：把時鐘往後撥 61 秒（App 30 秒內問過就不重問），再送「回到前景」。
async function returnToForeground(page) {
  await page.evaluate(() => {
    const realNow = Date.now.bind(Date);
    Date.now = () => realNow() + 61000;
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
    document.dispatchEvent(new Event('visibilitychange'));
  });
}

const SCENARIOS = [
  {
    key: 'boot-late-login',
    title: '開 App 時登入結果晚到（主機：Pro、月額剩 180、加買 20）',
    authDelayMs: 900,
    before: { 'munea.plan': 'free' },
    ledger: { plan: 'pro', expiresAt: '2027-01-03T00:00:00Z', includedMonthly: 180, purchased: 20, freeAllowance: 0 },
    expect: { plan: 'pro', monthLeft: 180, total: 200 },
  },
  {
    key: 'new-device',
    title: '換手機／重裝（手機上沒記任何東西；主機：Plus、月額剩 100）',
    authDelayMs: 900,
    before: {},
    ledger: { plan: 'plus', expiresAt: '2027-01-03T00:00:00Z', includedMonthly: 100, purchased: 0, freeAllowance: 0 },
    expect: { plan: 'plus', monthLeft: 100, total: 100 },
  },
  {
    key: 'admin-grant',
    title: '後台開通成 Pro，App 開著、切到背景再回來',
    before: { 'munea.plan': 'free' },
    ledger: { plan: 'free', freeAllowance: 5 },
    async act(page, ledger) {
      Object.assign(ledger, { plan: 'pro', expiresAt: '2027-01-03T00:00:00Z', includedMonthly: 200, purchased: 24, freeAllowance: 0 });
      await returnToForeground(page);
    },
    expect: { plan: 'pro', monthLeft: 200, total: 224 },
  },
  {
    key: 'open-plan-page',
    title: '後台開通成 Pro 後，使用者點「管理方案」',
    before: { 'munea.plan': 'free' },
    ledger: { plan: 'free', freeAllowance: 5 },
    async act(page, ledger) {
      Object.assign(ledger, { plan: 'pro', expiresAt: '2027-01-03T00:00:00Z', includedMonthly: 200, purchased: 24, freeAllowance: 0 });
      await page.evaluate(() => document.getElementById('managePlanBtn').click());
    },
    expect: { plan: 'pro', monthLeft: 200, total: 224 },
  },
  {
    key: 'subscribe',
    title: '在手機上訂閱 Pro（付款成功、主機驗證通過）',
    before: { 'munea.plan': 'free' },
    ledger: { plan: 'free', freeAllowance: 3 },
    async act(page, ledger) {
      Object.assign(ledger, { plan: 'pro', expiresAt: '2027-01-04T00:00:00Z', includedMonthly: 200, purchased: 0, freeAllowance: 0 });
      const b = billing(ledger);
      await page.evaluate((payload) => window.__muneaApplyPurchase('net.munea.app.pro.monthly', payload),
        { productId: 'net.munea.app.pro.monthly', transactionId: 'tx-1', billing: b, walletSummary: walletSummary(ledger) });
    },
    expect: { plan: 'pro', monthLeft: 200, total: 200 },
  },
  {
    key: 'top-up',
    title: 'Pro 會員加買 300 分鐘（原本月額剩 12、加買 0）',
    before: { 'munea.plan': 'pro' },
    ledger: { plan: 'pro', expiresAt: '2027-01-03T00:00:00Z', includedMonthly: 12, purchased: 0, freeAllowance: 0 },
    async act(page, ledger) {
      ledger.purchased = 300;
      await page.evaluate((payload) => window.__muneaApplyPurchase('net.munea.app.points.500', payload),
        { productId: 'net.munea.app.points.500', transactionId: 'tx-2', walletSummary: walletSummary(ledger) });
    },
    expect: { plan: 'pro', monthLeft: 12, total: 312 },
  },
  {
    key: 'seat-code',
    title: '輸入機構開通碼 → 變成 Plus',
    before: { 'munea.plan': 'free' },
    ledger: { plan: 'free', freeAllowance: 5,
      seatCodeResult: { plan: 'plus', expiresAt: '2027-03-31T00:00:00Z', includedMonthly: 100, purchased: 0, freeAllowance: 0 } },
    async act(page) {
      await page.evaluate(() => document.getElementById('seatCodeEntry').click());
      await page.waitForSelector('#seatCodeModal.show', { timeout: 3000 });
      await page.fill('#seatCodeInput', '12345678');
      await page.evaluate(() => document.getElementById('seatCodeBtn').click());
    },
    expect: { plan: 'plus', monthLeft: 100, total: 100 },
  },
  {
    key: 'expiry',
    title: '訂閱到期降回免費（手上還留著加買的 24 分鐘），切回前景',
    before: { 'munea.plan': 'pro' },
    ledger: { plan: 'pro', expiresAt: '2026-12-05T00:00:00Z', includedMonthly: 150, purchased: 24, freeAllowance: 0 },
    async act(page, ledger) {
      Object.assign(ledger, { plan: 'free', expiresAt: '', includedMonthly: 0, purchased: 24, freeAllowance: 0 });
      await returnToForeground(page);
    },
    expect: { plan: 'free', total: 24 },
  },
  {
    key: 'restore',
    title: '恢復購買（重裝後手機記的是免費；主機：Plus、月額剩 64）',
    before: { 'munea.plan': 'free' },
    ledger: { plan: 'free', freeAllowance: 0 },
    async act(page, ledger) {
      Object.assign(ledger, { plan: 'plus', expiresAt: '2027-01-03T00:00:00Z', includedMonthly: 64, purchased: 0, freeAllowance: 0 });
      const b = billing(ledger);
      await page.evaluate((payload) => window.__muneaApplyPurchase('net.munea.app.plus.monthly', payload),
        { productId: 'net.munea.app.plus.monthly', transactionId: 'tx-3', billing: b, walletSummary: walletSummary(ledger) });
    },
    expect: { plan: 'plus', monthLeft: 64, total: 64 },
  },
  {
    key: 'subscribe-slow-old-answer',
    title: '訂閱當下，買之前送出的那次「問分鐘」晚到（不能拿舊答案蓋掉新的）',
    before: { 'munea.plan': 'free' },
    ledger: { plan: 'free', freeAllowance: 3 },
    async act(page, ledger) {
      ledger.delayMs['/credits/balance'] = 900;          // 買之前問的那次，0.9 秒後才回（答案是買之前的）
      ledger.delayMs['/entitlements'] = 900;
      await returnToForeground(page);
      await page.waitForTimeout(150);
      Object.assign(ledger, { plan: 'pro', expiresAt: '2027-01-04T00:00:00Z', includedMonthly: 200, purchased: 0, freeAllowance: 0 });
      const b = billing(ledger);
      // 主機這次沒有順手帶錢包摘要（只帶訂閱）：畫面要靠接著問的那一次補上
      await page.evaluate((payload) => window.__muneaApplyPurchase('net.munea.app.pro.monthly', payload),
        { productId: 'net.munea.app.pro.monthly', transactionId: 'tx-4', billing: b });
    },
    expect: { plan: 'pro', monthLeft: 200, total: 200 },
  },
  {
    key: 'top-up-while-free-leftover',
    title: '月額用完的 Plus 會員加買 100 分鐘（月額 0、加買 0 → 加買 100）',
    before: { 'munea.plan': 'plus' },
    ledger: { plan: 'plus', expiresAt: '2027-01-03T00:00:00Z', includedMonthly: 0, purchased: 0, freeAllowance: 0 },
    async act(page, ledger) {
      ledger.purchased = 100;
      await page.evaluate((payload) => window.__muneaApplyPurchase('net.munea.app.points.200', payload),
        { productId: 'net.munea.app.points.200', transactionId: 'tx-5', walletSummary: walletSummary(ledger) });
    },
    expect: { plan: 'plus', monthLeft: 0, total: 100 },
  },
  {
    key: 'server-down',
    title: '主機故障時切回前景：畫面維持上一次主機說的（Pro、月額剩 150、加買 24），不亂變',
    before: { 'munea.plan': 'pro' },
    ledger: { plan: 'pro', expiresAt: '2027-01-03T00:00:00Z', includedMonthly: 150, purchased: 24, freeAllowance: 0 },
    async act(page, ledger) {
      ledger.down = true;
      await returnToForeground(page);
    },
    expect: { plan: 'pro', monthLeft: 150, total: 174 },
  },
  {
    key: 'switch-account',
    title: '同一支手機換帳號：Pro 的人登出，另一個免費的人登入（不能留下上一個人的方案與分鐘）',
    before: { 'munea.plan': 'pro' },
    ledger: { plan: 'pro', expiresAt: '2027-01-03T00:00:00Z', includedMonthly: 150, purchased: 24, freeAllowance: 0 },
    async act(page, ledger) {
      await page.evaluate(() => window.__authStub.signOut());
      await page.waitForTimeout(400);
      Object.assign(ledger, { plan: 'free', expiresAt: '', includedMonthly: 0, purchased: 0, freeAllowance: 5 });
      await page.evaluate(() => window.__authStub.signIn('user-b'));
    },
    expect: { plan: 'free', total: 5 },
  },
];

function judge(screen, expect) {
  const problems = [];
  const label = { free: '免費', plus: 'Plus', pro: 'Pro' }[expect.plan];
  const num = (v) => new Intl.NumberFormat('zh-TW').format(v);
  if (screen.storedPlan !== expect.plan) problems.push(`手機記的方案是「${screen.storedPlan}」，主機是「${expect.plan}」`);
  if (screen.homeFreeTagShown !== (expect.plan === 'free')) {
    problems.push(expect.plan === 'free' ? '首頁頭像下應該有「免費」標籤，卻沒有' : '首頁頭像下還掛著「免費」標籤');
  }
  if (screen.accountBadge !== label) problems.push(`設定頁帳號卡標籤是「${screen.accountBadge}」，應該是「${label}」`);
  if (expect.plan === 'free') {
    if (screen.planCardMode !== 'free') problems.push(`方案卡還是付費的排法（${screen.planCardMode}）`);
    if (screen.topUpShown) problems.push('免費方案不該露出「加值」按鈕');
    // 免費會員的大數字＝真的還能聊多久（登入送的＋手上還留著的加買分鐘）
    if (!String(screen.planCardMinutes || '').includes(`${num(expect.total)} `)) {
      problems.push(`方案卡寫「${screen.planCardMinutes}」，應該是還能聊 ${expect.total} 分鐘`);
    }
    if (screen.planCardBought) problems.push(`免費方案卡不該另外多一行加買（${screen.planCardBought}）`);
  } else {
    const bought = expect.total - expect.monthLeft;
    if (bought > 0 && !String(screen.planCardBought || '').includes(num(bought))) {
      problems.push(`方案卡沒有寫加買的 ${bought} 分鐘（現在是「${screen.planCardBought}」）`);
    }
    if (bought <= 0 && screen.planCardBought) problems.push(`沒有加買分鐘，方案卡卻多了一行「${screen.planCardBought}」`);
    if (screen.planCardMode !== 'plan') problems.push(`方案卡還是免費的排法（${screen.planCardMode}）`);
    if (!String(screen.planCardTitle || '').includes(label)) problems.push(`方案卡標題是「${screen.planCardTitle}」，應該含「${label}」`);
    // 2026-12-29 起設定頁只有一列「Plus 方案・還有 72 分鐘」，寫的是總共還能聊多久（這個月剩的＋加買的），跟聊聊畫面同一個數
    if (!String(screen.planCardMinutes || '').includes(num(expect.total))) {
      problems.push(`方案卡寫「${screen.planCardMinutes}」，應該是總共還有 ${expect.total} 分鐘`);
    }
    if (!screen.planCardRenew) problems.push('方案卡沒有寫到期／續訂日');
    if (!screen.topUpShown) problems.push('付費方案應該看得到「加值」按鈕');
    if (!String(screen.chatPill || '').includes(num(expect.total))) {
      problems.push(`聊聊畫面寫「${screen.chatPill}」，應該是 ${expect.total} 分鐘`);
    }
  }
  if (String(screen.settingsBalance || '') !== num(expect.total) && !(expect.plan === 'free' && expect.total === 0)) {
    problems.push(`設定頁餘額數字是「${screen.settingsBalance}」，主機是 ${expect.total}`);
  }
  const wantCurrent = expect.plan === 'free' ? null : expect.plan;
  if (screen.modalCurrentPlan !== wantCurrent) {
    problems.push(`方案頁標成「目前方案」的是「${screen.modalCurrentPlan}」，應該是「${wantCurrent}」`);
  }
  if (screen.modalTopUpRowShown !== (expect.plan !== 'free')) {
    problems.push(expect.plan === 'free' ? '方案頁不該對免費會員露出「加買分鐘」' : '方案頁少了「加買分鐘」那一列');
  }
  return problems;
}

const CONSENT_VERSION = /const DATA_CONSENT_VERSION = '([^']+)'/.exec(fs.readFileSync(path.join(__dirname, '../web/src/app.js'), 'utf8'))[1];

async function runScenario(browser, scenario) {
  const ledger = Object.assign(freshLedger(), scenario.ledger || {});
  const context = await browser.newContext({ viewport: VIEWPORT, locale: 'zh-TW' });
  const page = await context.newPage();
  const errors = [];
  const external = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.addInitScript((seed) => {
    try {
      localStorage.setItem('munea.onboardingCompleted.v1', 'true');
      localStorage.setItem('munea.onboardingIntroSeen.v1', 'true');   // 開場三頁看過了，不然會蓋住整個畫面
      localStorage.setItem('munea.personProfilePrompted.v1', 'true');
      localStorage.setItem('munea.lang', 'zh-TW');
      // 2026-12-17 起沒同意資料使用就一個請求都不送：這支要驗「主機說的有沒有畫對」，先當作同意過
      localStorage.setItem('munea.consent.data.v1', JSON.stringify({ version: seed.consentVersion, agreedAt: '2026-12-17T00:00:00Z' }));
      for (const [k, v] of Object.entries(seed.before || {})) localStorage.setItem(k, v);
    } catch (e) {}
    window.__authStubDelayMs = seed.authDelayMs || 0;
  }, { before: scenario.before || {}, authDelayMs: scenario.authDelayMs || 0, consentVersion: CONSENT_VERSION });
  await page.route('**/*', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.hostname !== HOST) { external.push(url.hostname); await route.abort('blockedbyclient'); return; }
    if (/\/src\/auth\.js$/.test(url.pathname)) {
      await route.fulfill({ status: 200, contentType: 'text/javascript; charset=utf-8', body: AUTH_STUB });
      return;
    }
    if (/\/src\/auth-config\.js$/.test(url.pathname)) {
      await route.fulfill({ status: 200, contentType: 'text/javascript; charset=utf-8', body: '' });
      return;
    }
    if (request.method() === 'POST' && !path.extname(url.pathname)) {
      let body = {};
      try { body = JSON.parse(request.postData() || '{}'); } catch (e) {}
      if (ledger.down) {
        ledger.hits[url.pathname] = (ledger.hits[url.pathname] || 0) + 1;
        await route.fulfill({ status: 500, contentType: 'application/json; charset=utf-8', body: '{"ok":false}' });
        return;
      }
      const answer = JSON.stringify(brainAnswer(url.pathname, body, ledger));
      const wait = Number(ledger.delayMs[url.pathname]) || 0;
      if (wait > 0) { ledger.delayMs[url.pathname] = 0; await new Promise((resolve) => setTimeout(resolve, wait)); }
      try { await route.fulfill({ status: 200, contentType: 'application/json; charset=utf-8', body: answer }); } catch (e) {}
      return;
    }
    await route.continue();
  });
  await page.goto(`http://${HOST}:${PORT}/`, { waitUntil: 'load' });
  await page.evaluate(() => {
    for (const id of ['bootSplash', 'onboarding']) { const el = document.getElementById(id); if (el) el.hidden = true; }
  });
  await page.waitForFunction(() => typeof window.__muneaApplyPurchase === 'function' && typeof window.__muneaRenderPlanState === 'function', null, { timeout: 15000 });
  await page.waitForTimeout(1800);   // 開機那輪問完（含登入晚到的 0.9 秒）
  const beforeAct = await readScreen(page);
  if (scenario.act) await scenario.act(page, ledger);
  await page.waitForTimeout(1500);   // 使用者不會等更久：做完動作一秒半內畫面就該對
  const after = await readScreen(page);
  if (SHOTS_DIR) {
    fs.mkdirSync(SHOTS_DIR, { recursive: true });
    await page.evaluate(() => { const m = document.querySelector('.modal-mask.show'); if (m) m.classList.remove('show'); });
    await page.screenshot({ path: path.join(SHOTS_DIR, `${scenario.key}-1-首頁.png`) });
    await page.evaluate(() => { const tab = document.querySelector('.tab-btn[data-view="settings"]'); if (tab) tab.click(); });
    await page.waitForTimeout(1600);   // 進設定頁時分鐘數字會從 0 滾上來，等它停
    await page.screenshot({ path: path.join(SHOTS_DIR, `${scenario.key}-2-設定.png`) });
    await page.evaluate(() => { const b = document.getElementById('managePlanBtn'); if (b) b.click(); });
    await page.waitForTimeout(900);
    await page.screenshot({ path: path.join(SHOTS_DIR, `${scenario.key}-3-方案頁.png`) });
  }
  await context.close();
  return { beforeAct, after, hits: ledger.hits, errors, external: [...new Set(external)] };
}

async function main() {
  const server = staticServer();
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(PORT, HOST, resolve); });
  const { chromium } = playwrightApi();
  const browser = await chromium.launch({ executablePath: chromeExecutable(), headless: true });
  let failed = 0;
  try {
    for (const scenario of SCENARIOS) {
      if (ONLY && !ONLY.includes(scenario.key)) continue;
      const result = await runScenario(browser, scenario);
      const problems = judge(result.after, scenario.expect);
      const asked = `問方案 ${result.hits['/entitlements'] || 0} 次、問分鐘 ${result.hits['/credits/balance'] || 0} 次`;
      if (REPORT_ONLY) {
        console.log(`\n■ ${scenario.key}｜${scenario.title}（${asked}）`);
        console.log('  動作前', JSON.stringify(result.beforeAct));
        console.log('  動作後', JSON.stringify(result.after));
        for (const p of problems) console.log('  ✗', p);
        if (result.errors.length) console.log('  頁面錯誤', result.errors.slice(0, 3));
        continue;
      }
      if (result.errors.length) problems.push(`頁面有程式錯誤：${result.errors[0]}`);
      if (problems.length) {
        failed += 1;
        console.error(`✗ ${scenario.key}｜${scenario.title}（${asked}）`);
        for (const p of problems) console.error('    - ' + p);
      } else {
        console.log(`✓ ${scenario.key}｜${scenario.title}`);
      }
    }
  } finally {
    await browser.close();
    await new Promise((resolve) => server.close(resolve));
  }
  if (!REPORT_ONLY && failed) {
    console.error(`\n會員身分轉換畫面檢查：${failed} 條路對不上`);
    process.exit(1);
  }
  if (!REPORT_ONLY) console.log('\n會員身分轉換畫面檢查：全部對上');
}

main().catch((error) => { console.error(error); process.exit(1); });

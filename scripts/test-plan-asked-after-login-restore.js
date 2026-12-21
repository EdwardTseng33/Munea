#!/usr/bin/env node
/* 開 App 時登入狀態還沒讀出來 → 讀出來之後一定要向伺服器問一次方案（/entitlements）
 *
 * 事故（2026-12-04 正式線）：後台把一個帳號由免費改成 Pro，iPhone（1.0.73）完全重開 App 仍顯示
 * 「免費」，分鐘數卻有更新。正式主機紀錄裡這支手機打了 /account-bootstrap、/credits/balance、
 * /family/state，完全沒有 /entitlements。本機用真的 App 頁面重現出兩個洞：
 *   ① 開 App 那一次問方案比登入狀態早，被 isLoggedIn() 跳過；登入好了只補問分鐘數、沒補問方案。
 *   ② 就算問到了，重畫方案的那支在 init() 裡面、問方案的地方叫不到，畫面還是舊的。
 *
 * 這支把 web/src/auth.js 整支真的跑起來（登入套件換成「我說好了才交出登入狀態」的替身），
 * 再把 web/src/app.js 裡問方案、送請求、登入事件、回到前景這幾段原文抽出來一起跑
 * （手法同 scripts/test-logout-clears-local-data.js），不靠比對字串。驗五件事：
 *   A. 開機時登入還沒好 → 開機那一刻不問；登入一好，帶著登入證問一次，手機記的值與畫面都更新
 *   B. 登入比開機早好 → 開機就問到；同一刻重複要問只送一次
 *   C. 訪客 → 從頭到尾不問
 *   D. 沒問到（主機出錯／回的不是方案／連不上）不算數：手機記的值、畫面、到期日都不動，
 *      自己再問兩次就停；之後回到前景不受 30 秒限制、馬上再問
 *   E. 真的問到之後 30 秒內回到前景不重問，過了 30 秒才再問
 *
 * 跑法：node scripts/test-plan-asked-after-login-restore.js（不需網路、不需鑰匙）
 */
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const app = fs.readFileSync(path.join(root, 'web', 'src', 'app.js'), 'utf8');
const authSrc = fs.readFileSync(path.join(root, 'web', 'src', 'auth.js'), 'utf8');

function slice(startMarker, stopMarker, label, from = 0) {
  const start = app.indexOf(startMarker, from);
  assert(start >= 0, `抽取失敗：找不到「${label}」的起點`);
  const stop = app.indexOf(stopMarker, start + startMarker.length);
  assert(stop >= 0, `抽取失敗：找不到「${label}」的終點`);
  return { text: app.slice(start, stop), start, stop };
}

const initAt = app.indexOf('\nfunction init() {');
assert(initAt >= 0, '找不到 init()');
const headers = slice('function isStaticPreview() {', 'async function companionProfileApi(', '登入證與訪客把關');
const planAsk = slice('const BRAIN_PATIENCE = ', '// 機構開通碼視窗', '送請求與問方案');
const loggedIn = slice('function isLoggedIn() {', '\n', 'isLoggedIn');
const authStateFn = slice('function authState() {', 'function localPersonAvatar() {', 'authState');
const bootAsk = '\n  refreshServerPlanEntitlement();\n  refreshServerCredits();\n';
const bootAt = app.indexOf(bootAsk, initAt);
assert(bootAt >= 0, 'init() 開機時要先問一次方案與分鐘數');
const foreground = slice('if (!_familyVisibilityBound) {', 'applyTaskAccessibilityLabels();', '回到前景重問', bootAt);
const listener = slice("window.addEventListener('munea:auth-state', e => {", 'if (companionRetiredOnBoot)', '登入事件', bootAt);
assert(bootAt < foreground.start && foreground.stop < listener.start,
  'init() 裡的順序變了（開機問方案 → 回到前景 → 登入事件），請一起更新這支測試');

const HARNESS = [
  headers.text, planAsk.text, loggedIn.text, authStateFn.text,
  'function __boot() {', bootAsk, foreground.text, listener.text, '}',
  '__out.boot = __boot;',
  '__out.confirmed = planConfirmedRecently;',
  '__out.retryDelays = PLAN_RETRY_DELAYS_MS;',
].join('\n');

const USER = { id: '11111111-2222-4333-8444-555555555555', email: 'plan-test@munea.test', user_metadata: {}, app_metadata: {} };
const TOKEN = 'token-for-plan-test';
const BRAIN = 'https://brain.munea.test';
const PRO = { ok: true, billing: { activePlan: 'pro', subscription: { status: 'active', expiresAt: '2027-01-04T00:00:00Z' } } };

const settle = async (rounds = 30) => { for (let i = 0; i < rounds; i += 1) await new Promise(r => setImmediate(r)); };

// signedIn＝手機上有沒有存著登入狀態；answers＝伺服器對 /entitlements 依序怎麼回（用完之後一律回 Pro）
function makeWorld({ signedIn = true, answers = [] } = {}) {
  const clock = { t: 1796356000000 };
  class FakeDate extends Date { static now() { return clock.t; } }
  const timers = [];
  // 這些情境都是「已經按過資料使用同意」的人（沒同意前 App 一律不送請求，見 test-l3-data-consent.js）
  const consentVersion = /const DATA_CONSENT_VERSION = '([^']+)'/.exec(require('fs').readFileSync(require('path').join(__dirname, '../web/src/app.js'), 'utf8'))[1];
  const store = new Map([['munea.plan', 'free'], ['munea.brainUrl', BRAIN],
    ['munea.consent.data.v1', JSON.stringify({ version: consentVersion, agreedAt: '2026-12-17T00:00:00.000Z' })]]);
  const localStorage = {
    getItem: k => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => { store.set(k, String(v)); },
    removeItem: k => { store.delete(k); },
  };
  const listeners = {};
  const requests = [];
  const calls = { renderPlanState: 0, afterCircleSync: 0, homeBadge: 0, renderEndDate: [], credits: 0 };
  const queue = answers.slice();

  let openGate;
  const gate = new Promise(resolve => { openGate = resolve; });
  const session = signedIn ? { access_token: TOKEN, refresh_token: 'r', user: USER } : null;
  const window = {
    // 這裡靠 munea.brainUrl 指到假主機；那條捷徑只在本機與區網打開時才認（2026-12-20）
    location: { hostname: 'localhost', protocol: 'https:', port: '', search: '', hash: '', href: 'https://localhost/index.html' },
    MUNEA_SUPABASE_CONFIG: { url: 'https://auth.munea.test', publishableKey: 'test-publishable-key' },
    supabase: {
      createClient: () => ({
        auth: {
          // 真的套件：登入狀態還沒從手機讀出來之前，誰來問都得等
          getSession: () => gate.then(() => ({ data: { session } })),
          getUser: async () => ({ data: { user: USER }, error: null }),
          refreshSession: async () => ({ data: { session }, error: null }),
          onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
          signOut: async () => ({ error: null }),
        },
      }),
    },
    addEventListener: (type, fn) => { (listeners[type] = listeners[type] || []).push(fn); },
    dispatchEvent: ev => { (listeners[ev.type] || []).slice().forEach(fn => fn(ev)); return true; },
    __muneaRenderPlanState: () => { calls.renderPlanState += 1; },
    __muneaAfterCircleSync: () => { calls.afterCircleSync += 1; },
  };
  class CustomEvent { constructor(type, init) { this.type = type; this.detail = init && init.detail; } }
  const document = {
    visibilityState: 'visible',
    addEventListener: (type, fn) => { (listeners['doc:' + type] = listeners['doc:' + type] || []).push(fn); },
  };
  const fetch = async (url, opts = {}) => {
    const p = String(url).replace(BRAIN, '');
    requests.push({ url: String(url), path: p, headers: opts.headers || {} });
    if (p !== '/entitlements') return { ok: true, status: 200, json: async () => ({ ok: true }) };
    const answer = queue.length ? queue.shift() : 'pro';
    if (answer === 'network') throw new Error('network down');
    if (answer === '503') return { ok: false, status: 503, json: async () => ({ ok: false }) };
    if (answer === 'no-plan') return { ok: true, status: 200, json: async () => ({ ok: true }) };
    return { ok: true, status: 200, json: async () => PRO };
  };

  const known = {
    window, document, localStorage, fetch, location: window.location,
    Date: FakeDate,
    setTimeout: (fn, ms) => { timers.push({ fn, ms, done: false }); return timers.length; },
    clearTimeout: id => { if (timers[id - 1]) timers[id - 1].done = true; },
    CREDIT_META: {}, POINTS: {}, CREDIT_SNAP_DROP_EVENTS: [],
    _familyVisibilityBound: false, _lastPlanRecheckAt: 0,
    renderSubscriptionEndDate: sub => { calls.renderEndDate.push(sub); },
    // 首頁「免費」標籤：別的時機（登入事件）也會重畫，這裡只記「當下手機記的方案」看最後一次畫的是不是新方案
    renderFreeMemberBadge: () => { calls.homeBadge += 1; calls.homeBadgePlan = store.get('munea.plan'); },
    refreshServerCredits: () => { calls.credits += 1; return Promise.resolve(null); },
    syncAccountBootstrap: () => Promise.resolve({ ok: true }),
    __out: {},
  };
  // 抽出來的那幾段會順手叫很多跟這題無關的畫面函式（重畫帳號卡、關登入視窗…）：
  // 沒列在上面的名字一律當成「什麼都不做」，別人改那幾段時這支不會因為少一個替身就紅。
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
  new Function('window', 'CustomEvent', authSrc)(window, CustomEvent);   // auth.js 最後一行自己會 init()
  // eslint-disable-next-line no-new-func
  new Function('__scope', `with (__scope) {\n${HARNESS}\n}`)(scope);

  const planAsks = () => requests.filter(r => r.path === '/entitlements');
  return {
    calls, clock, store, requests, planAsks,
    out: known.__out,
    auth: window.MuneaAuth,
    loginRestored: async () => { openGate(); await settle(); },
    boot: async () => { known.__out.boot(); await settle(); },
    loginEventAgain: async () => {
      window.dispatchEvent(new CustomEvent('munea:auth-state', { detail: window.MuneaAuth.state() }));
      await settle();
    },
    foregroundNow: () => { (listeners['doc:visibilitychange'] || []).forEach(fn => fn()); },
    foreground: async () => { (listeners['doc:visibilitychange'] || []).forEach(fn => fn()); await settle(); },
    pendingRetries: () => timers.filter(t => !t.done && known.__out.retryDelays.includes(t.ms)),
    fireRetry: async () => {
      const next = timers.find(t => !t.done && known.__out.retryDelays.includes(t.ms));
      assert(next, '應該有一個排好的「稍後再問」');
      next.done = true; next.fn();
      await settle();
      return next.ms;
    },
  };
}

async function main() {
  // A. 開機時登入還沒好
  {
    const w = makeWorld();
    await settle();
    await w.boot();
    assert.strictEqual(w.auth.state().status, 'guest', 'A：這一刻登入狀態還沒讀出來');
    assert.strictEqual(w.planAsks().length, 0, 'A：登入還沒好，開機那一刻不該問方案');
    await w.loginRestored();
    assert.strictEqual(w.auth.state().status, 'signed-in', 'A：登入狀態讀出來了');
    assert.strictEqual(w.planAsks().length, 1, `A：登入好了之後要問一次 /entitlements（實際 ${w.planAsks().length} 次）`);
    assert.strictEqual(w.planAsks()[0].url, `${BRAIN}/entitlements`);
    assert.strictEqual(w.planAsks()[0].headers.Authorization, `Bearer ${TOKEN}`, 'A：要帶著登入證問');
    assert.strictEqual(w.store.get('munea.plan'), 'pro', 'A：手機記的方案要換成伺服器說的');
    assert(w.calls.renderPlanState >= 1, 'A：問到之後畫面要重畫（window.__muneaRenderPlanState）');
    assert.strictEqual(w.calls.afterCircleSync, 1, 'A：方案變了，家人名單也要跟著重畫');
    assert.strictEqual(w.calls.homeBadgePlan, 'pro', 'A：首頁的「免費」標籤要在問到新方案之後重畫');
    assert.deepStrictEqual(w.calls.renderEndDate, [PRO.billing.subscription], 'A：到期日照伺服器回的畫');
    assert(w.calls.credits >= 1, 'A：分鐘數照舊會補問');
    assert.strictEqual(w.out.confirmed(30000), true);
    assert.strictEqual(w.pendingRetries().length, 0, 'A：問到了就不用排「稍後再問」');
    await w.loginEventAgain();
    assert.strictEqual(w.planAsks().length, 1, 'A：剛問到，登入事件緊接著再來一次不重問');
    w.clock.t += 31000;
    await w.loginEventAgain();
    assert.strictEqual(w.planAsks().length, 2, 'A：隔了 30 秒以上的登入事件要再問');
  }

  // B. 登入比開機早好
  {
    const w = makeWorld();
    await w.loginRestored();
    w.out.boot();
    w.foregroundNow();   // 開機那一次還在等回覆，同一刻又有別的時機要問
    await settle();
    assert.strictEqual(w.planAsks().length, 1, `B：開機就要問到方案，同一刻重複要問只送一次（實際 ${w.planAsks().length} 次）`);
    assert.strictEqual(w.store.get('munea.plan'), 'pro');
    assert(w.calls.renderPlanState >= 1);
  }

  // C. 訪客
  {
    const w = makeWorld({ signedIn: false });
    await w.boot();
    await w.loginRestored();
    await w.foreground();
    assert.strictEqual(w.auth.state().status, 'guest');
    assert.strictEqual(w.planAsks().length, 0, 'C：沒登入的人不問方案');
    assert.strictEqual(w.store.get('munea.plan'), 'free');
    assert.strictEqual(w.pendingRetries().length, 0, 'C：訪客不排「稍後再問」');
  }

  // D. 沒問到不算數
  {
    const w = makeWorld({ answers: ['503', 'no-plan', 'network', '503'] });
    await w.boot();
    await w.loginRestored();
    const untouched = step => {
      assert.strictEqual(w.store.get('munea.plan'), 'free', `D：${step}——手機記的方案不該動`);
      assert.strictEqual(w.calls.renderPlanState, 0, `D：${step}——畫面不該重畫`);
      assert.notStrictEqual(w.calls.homeBadgePlan, 'pro', `D：${step}——首頁標籤不該照沒問到的結果畫`);
      assert.deepStrictEqual(w.calls.renderEndDate, [], `D：${step}——到期日不該被收掉`);
      assert.strictEqual(w.out.confirmed(30000), false, `D：${step}——不能當成問到了`);
    };
    assert.strictEqual(w.planAsks().length, 1);
    untouched('主機回 503');
    assert.strictEqual(await w.fireRetry(), w.out.retryDelays[0]);
    assert.strictEqual(w.planAsks().length, 2, 'D：第一次沒問到，稍後要自己再問');
    untouched('回的內容沒有方案');
    assert.strictEqual(await w.fireRetry(), w.out.retryDelays[1]);
    assert.strictEqual(w.planAsks().length, 3);
    untouched('連不上');
    assert.strictEqual(w.pendingRetries().length, 0, `D：自己再問 ${w.out.retryDelays.length} 次就停，不無限重試`);

    await w.foreground();
    assert.strictEqual(w.planAsks().length, 4, 'D：自己不再重試之後，回到前景還是要問');
    untouched('回到前景那次又是 503');
    assert.strictEqual(w.pendingRetries().length, 0);
    w.clock.t += 5000;   // 距離上一次才 5 秒：以前會被「30 秒內問過」擋掉
    await w.foreground();
    assert.strictEqual(w.planAsks().length, 5, 'D：上一次沒問到，回到前景要馬上再問，不受 30 秒限制');
    assert.strictEqual(w.store.get('munea.plan'), 'pro');
    assert(w.calls.renderPlanState >= 1);
    assert.strictEqual(w.calls.homeBadgePlan, 'pro', 'D：問到之後首頁標籤要重畫');
    assert.strictEqual(w.out.confirmed(30000), true);

    // E. 真的問到之後
    w.clock.t += 10000;
    await w.foreground();
    assert.strictEqual(w.planAsks().length, 5, 'E：10 秒前才問到，回到前景不重問');
    w.clock.t += 21000;
    await w.foreground();
    assert.strictEqual(w.planAsks().length, 6, 'E：過了 30 秒回到前景要再問一次');
    assert(w.calls.renderPlanState >= 2, 'E：每次問到都照伺服器回的重畫方案卡');
    assert.strictEqual(w.calls.afterCircleSync, 1, 'E：方案沒變就不重畫家人名單');
  }

  console.log('PASS 開機時登入還沒好 → 登入好了一定問一次方案；沒問到不算數（5 種情況）');
}

main().catch(error => {
  console.error('FAIL ' + (error && error.message ? error.message : error));
  process.exit(1);
});

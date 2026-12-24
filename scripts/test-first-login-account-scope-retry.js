'use strict';
// 2026-12-08：正式機 12/5 一位新用戶第一次登入的頭三秒，心情／吃藥／家人帶話／通知設定共 5 筆請求
// 搶在建帳號（/account-bootstrap）寫完之前送出，被主機回 403 account_scope_missing，就這樣丟了。
// 守門：① 建帳號還在路上，其他請求先等它 ② 還是被擋，等建好再送一次（只一次）
//       ③ 建帳號那一支自己不能等自己 ④ 心情那一週在「還沒有紀錄」的畫面也會去抓真的。
const assert = require('assert');
const fs = require('fs');
const vm = require('vm');

const src = fs.readFileSync('web/src/app.js', 'utf8').replace(/\r\n/g, '\n');
function slice(from, to) {
  const i = src.indexOf(from);
  assert(i >= 0, 'missing marker: ' + from);
  const j = src.indexOf(to, i);
  assert(j > i, 'missing end marker: ' + to);
  return src.slice(i, j);
}
const headersBlock = slice('let accountScopeRetryFailedAt = 0;', '// 雲端語音腦（正式／測試機）除了');
const postBlock = slice('async function isAccountScopeMissing(response) {', '// ── 方案身分');

function makeWorld() {
  const calls = [];
  const world = {
    console, setTimeout, clearTimeout, AbortController, Date, JSON, Promise,
    window: { MuneaAuth: { async getAccessToken() { return 'token'; } } },
    MUNEA_APP_KEY: 'app-key',
    BRAIN_GUEST_PATHS: new Set(['/auth-status', '/account-bootstrap']),
    BRAIN_PATIENCE: {},
    accountBootstrapPromise: null,
    bootstrapCalls: 0,
    scopeReady: false,
    knownUser: false,
    ACCOUNT_BOOTSTRAP_KEY: 'k', ACCOUNT_BOOTSTRAP_USER_KEY: 'u',
    currentAuthUserId: () => 'user-1',
    storageGet: key => (world.knownUser ? (key === 'k' ? 'true' : 'user-1') : null),
    calls,
    isStaticPreview: () => false,
    localStorage: { getItem: () => JSON.stringify({ version: /DATA_CONSENT_VERSION = '([^']+)'/.exec(src)[1], agreedAt: '2026-12-23' }) },   // 已經按過資料使用同意
    brainURL: p => 'https://brain.example' + p,
    brainRequestWouldBeRejected: (p, h) => !(h && h.Authorization) && !world.BRAIN_GUEST_PATHS.has(p),
  };
  world.fetch = async (url, options) => {
    const path = url.replace('https://brain.example', '');
    calls.push(path);
    if (path === '/account-bootstrap') {
      await new Promise(r => setTimeout(r, 30));
      world.scopeReady = true;
      return { ok: true, status: 200, async json() { return { ok: true }; } };
    }
    if (!world.scopeReady) {
      const body = { ok: false, error: { code: 'account_scope_missing' } };
      return { ok: false, status: 403, clone() { return { async json() { return body; } }; }, async json() { return body; } };
    }
    return { ok: true, status: 200, async json() { return { ok: true, path }; } };
  };
  vm.createContext(world);
  vm.runInContext(headersBlock + '\n' + postBlock + `
    async function syncAccountBootstrap(action, extra) {
      bootstrapCalls += 1;
      if (accountBootstrapPromise) return accountBootstrapPromise;
      accountBootstrapPromise = brainPost('/account-bootstrap', { action });
      try { return await accountBootstrapPromise; } finally { accountBootstrapPromise = null; }
    }
    this.brainPost = brainPost; this.syncAccountBootstrap = syncAccountBootstrap; this.muneaAuthHeaders = muneaAuthHeaders;
  `, world);
  return world;
}

(async () => {
  // ① 建帳號在路上：其他請求等它寫完才送，一筆都不會被擋
  let w = makeWorld();
  const boot = w.syncAccountBootstrap('create', { force: true });
  const results = await Promise.all([w.brainPost('/wellbeing/recent', {}), w.brainPost('/medication-doses', {}), w.brainPost('/family-relays', {})]);
  await boot;
  assert(results.every(r => r && r.ok), 'requests sent during account bootstrap must succeed');
  assert.strictEqual(w.calls[0], '/account-bootstrap', 'account bootstrap must reach the server first');
  assert.strictEqual(w.calls.filter(p => p === '/wellbeing/recent').length, 1, 'no request should be sent twice when it waited');
  assert.strictEqual(w.bootstrapCalls, 1, 'waiting must not start another bootstrap');

  // ② 沒有人在建帳號、主機卻說帳號還沒建：建一次、原請求重送一次
  w = makeWorld();
  const late = await w.brainPost('/notifications/settings', {});
  assert(late && late.ok, 'a scope-missing request must be retried after bootstrap');
  assert.deepStrictEqual(Array.from(w.calls), ['/notifications/settings', '/account-bootstrap', '/notifications/settings']);

  // ③ 建不起來：不無限重試，也不每筆都再建一次（10 秒內只試一次）
  w = makeWorld();
  const realFetch = w.fetch;
  w.fetch = async (url, options) => {
    if (url.endsWith('/account-bootstrap')) { w.calls.push('/account-bootstrap'); return { ok: false, status: 500, async json() { return {}; } }; }
    return realFetch(url, options);
  };
  assert.strictEqual(await w.brainPost('/family-relays', {}), null);
  assert.strictEqual(await w.brainPost('/family-relays', {}), null);
  assert.strictEqual(w.calls.filter(p => p === '/account-bootstrap').length, 1, 'failed bootstrap must not be retried for every request');
  assert.strictEqual(w.calls.filter(p => p === '/family-relays').length, 2, 'a blocked request must not loop');

  // ⑦ 老用戶（這支手機建過帳號）：開 App 時帳號確認還在路上，其他請求不等它、直接送
  w = makeWorld();
  w.knownUser = true; w.scopeReady = true;
  let bootDone = false;
  const oldBoot = w.syncAccountBootstrap('create', { force: true }).then(r => { bootDone = true; return r; });
  await new Promise(r => setTimeout(r, 0));
  const quick = await w.brainPost('/credits', {});
  assert(quick && quick.ok, 'returning user request must succeed');
  assert.strictEqual(bootDone, false, 'returning users must not wait for the account re-check');
  await oldBoot;

  // ⑧ 帳號重建成功、主機卻還是說沒建好：同一批請求只重建一次，不是每筆都建
  w = makeWorld();
  const okFetch = w.fetch;
  w.fetch = async (url, options) => { const r = await okFetch(url, options); w.scopeReady = false; return r; };
  assert.strictEqual(await w.brainPost('/family-relays', {}), null);
  assert.strictEqual(await w.brainPost('/medication-doses', {}), null);
  assert.strictEqual(w.calls.filter(p => p === '/account-bootstrap').length, 1, 'a successful bootstrap must not be repeated for every blocked request');
  assert.strictEqual(w.calls.filter(p => p === '/medication-doses').length, 2, 'the second blocked request still gets exactly one resend');

  // ④ 建帳號那一支不等自己（不然會卡死）
  assert(/accountWait: !guestPath/.test(postBlock), 'account bootstrap request must skip the wait');

  // ⑤ 心情那一週：示範資料那條路也要去抓真的
  const mood = slice('function renderMoodWeek() {', 'const MOOD_WEEKDAY_KEYS');
  const emptyBranch = mood.slice(mood.indexOf('if (MOOD_WEEK === MOOD_WEEK_DEMO) {'), mood.indexOf('wrap.innerHTML = MOOD_WEEK.map('));
  assert(/fetchMoodWeekOnce\(\)\.then\(/.test(emptyBranch), 'empty mood week must still fetch the real week');
  assert(/isLoggedIn\(\)/.test(emptyBranch), 'signed-out users must not fetch the mood week');

  console.log('PASS: first-login requests wait for account bootstrap, retry once, and the mood week loads real data');
})().catch(e => { console.error(e); process.exit(1); });

// ⑥ 通知模組走同一套（它有自己的送請求函式）
{
  const notify = fs.readFileSync('web/src/notify.js', 'utf8');
  assert(/window\.__muneaWaitForAccount = waitForAccountBootstrap/.test(src), 'app.js must expose the account wait to notify.js');
  assert(/await waitForAccount\(false\);/.test(notify), 'notify.js must wait for account bootstrap before sending');
  assert(/!retried && await scopeMissing\(response\) && await waitForAccount\(true\)/.test(notify), 'notify.js must retry once after account_scope_missing');
}

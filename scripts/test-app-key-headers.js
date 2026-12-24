#!/usr/bin/env node
/* App 打後端的每一通都要帶「登入證」，而且不再帶寫死的通行碼（2026-11-17 立；2026-12-17 改寫）
 *
 * 2026-11-17 的事故：正式環境的紀錄顯示，心情趨勢、通知匣、通知設定三支請求每一次都被擋（403）——
 * 有的自己組標頭沒走 muneaAuthHeaders()，有的借不到通行碼。當時這支守的是「通行碼＋登入證都要帶」。
 *
 * 2026-12-17（資安檢測 L3 · 4.1.2.3.8／CWE-798）：安裝包不准再有寫死的通行碼。
 * 雲端大門（engine/server.py thin_door_check）改成認登入憑證，App 這邊把通行碼整個拿掉。
 * 所以舊行為「每通都帶 X-Munea-Key」據實改成新行為：
 *   A. 真的執行 loadMoodWeekReal() 與 notify.js 開機那兩通：帶登入證、不帶 X-Munea-Key。
 *   B. app.js 裡每個 fetch(brainURL(…)) 都走 muneaAuthHeaders，而且送出前都先過
 *      「沒登入就不送」那一關（brainRequestWouldBeRejected）——沒登入又沒通行碼的請求
 *      一定被雲端大門擋，所以除了公開接口以外根本不該送出去；index.html 不准再裸打後端。
 *   C. app.js／store.js／notify.js 都沒有通行碼常數、沒有借通行碼的掛點；
 *      沒登入時 store.js 的交易驗證與 notify.js 的請求都不送。
 * 整個安裝包的掃描在 scripts/test-bundle-no-app-key.js。
 *
 * 跑法：node scripts/test-app-key-headers.js（不需網路、不需鑰匙）
 */
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.resolve(__dirname, '..');
const read = relativePath => fs.readFileSync(path.join(root, relativePath), 'utf8');
const app = read('web/src/app.js');
const notify = read('web/src/notify.js');
const store = read('web/src/store.js');
const html = read('web/index.html');

function extract(source, startMarker, stopMarker, label) {
  const start = source.indexOf(startMarker);
  assert(start >= 0, `抽取失敗：找不到 ${label} 的起點`);
  const stop = source.indexOf(stopMarker, start + startMarker.length);
  assert(stop >= 0, `抽取失敗：找不到 ${label} 的終點`);
  return source.slice(start, stop);
}

// ---------- C. 三支程式都沒有通行碼 ----------
for (const [name, source] of [['app.js', app], ['store.js', store], ['notify.js', notify]]) {
  assert(!/mnk_[A-Za-z0-9]/.test(source), `${name} 裡還有 mnk_ 開頭的通行碼`);
  assert(!/X-Munea-Key/i.test(source), `${name} 還在帶通行碼標頭 X-Munea-Key`);
  assert(!/MUNEA_APP_KEY|MuneaAppKey|\bAPP_KEY\b/.test(source), `${name} 還留著通行碼常數或借通行碼的掛點`);
}
assert(/<script type="module" src="src\/app\.js\?v=[^"]+"><\/script>/.test(html),
  'index.html 載入 app.js 的方式變了——請重新確認這支守門的抽取還成立');
const classicScripts = [...html.matchAll(/<script src="(src\/[^"?]+\.js)(?:\?[^"]*)?"><\/script>/g)].map(m => m[1]);
assert(classicScripts.includes('src/notify.js') && classicScripts.includes('src/store.js'),
  '抽不到 index.html 的程式清單');
for (const script of classicScripts) {
  const file = path.join(root, 'web', script);
  if (!fs.existsSync(file)) continue;   // auth-config.js 是產生檔、不入庫
  assert(!/X-Munea-Key|MUNEA_APP_KEY|MuneaAppKey/.test(fs.readFileSync(file, 'utf8')),
    `${script} 還在用通行碼（安裝包裡已經沒有這把碼）`);
}

// ---------- B. 靜態：每個打後端的 fetch 都走 muneaAuthHeaders，而且先過「沒登入就不送」 ----------
const brainFetches = [...app.matchAll(/fetch\(brainURL\(/g)];
assert(brainFetches.length >= 5, `app.js 的 fetch(brainURL( 只找到 ${brainFetches.length} 處，抽取規則可能壞了`);
const bare = [];
const unguarded = [];
for (const match of brainFetches) {
  // 憑證先拿到變數、再過「沒登入就不送」那關才 fetch，所以往前多看一點。
  const before = app.slice(Math.max(0, match.index - 400), match.index);
  const line = app.slice(0, match.index).split('\n').length;
  if (!(before + app.slice(match.index, match.index + 320)).includes('muneaAuthHeaders(')) bare.push(line);
  if (!before.includes('brainRequestWouldBeRejected(')) unguarded.push(line);
}
assert.deepStrictEqual(bare, [], `app.js 第 ${bare.join('、')} 行的 fetch(brainURL(…)) 沒走 muneaAuthHeaders（沒有登入證，會被雲端大門擋）`);
assert.deepStrictEqual(unguarded, [],
  `app.js 第 ${unguarded.join('、')} 行的 fetch(brainURL(…)) 送出前沒過 brainRequestWouldBeRejected——沒登入時會白送一通被擋的請求`);
const authHeadersSource = extract(app, 'async function muneaAuthHeaders(', '\nasync function companionProfileApi(', 'muneaAuthHeaders');
assert(/headers\.Authorization = `Bearer \$\{token\}`/.test(authHeadersSource), 'muneaAuthHeaders 不再帶登入證');
// 沒登入只准打公開接口：App 這份清單要是伺服器公開接口的子集（多列一條＝沒登入時白送一通被擋的請求）。
const guestPaths = [...extract(app, 'const BRAIN_GUEST_PATHS = new Set([', ']);', 'BRAIN_GUEST_PATHS').matchAll(/'([^']+)'/g)].map(m => m[1]);
const serverSource = read('engine/server.py');
const publicPaths = [...extract(serverSource, 'PUBLIC_POST_PATHS = {', '}', 'PUBLIC_POST_PATHS').matchAll(/"([^"]+)"/g)].map(m => m[1]);
assert(guestPaths.length >= 1 && guestPaths.every(p => publicPaths.includes(p)),
  `App 沒登入時會打的接口（${guestPaths.join('、')}）必須都在伺服器的公開接口清單裡（${publicPaths.join('、')}）`);
// index.html 的小程式比 app.js 早執行；以前等不到就自己用相對路徑裸打後端（沒登入證）。
const bareHtmlFetch = html.match(/fetch\(\s*['"]\/(?!\/)[^'"]*['"]/g) || [];
assert.deepStrictEqual(bareHtmlFetch, [], `index.html 還有裸打後端的 fetch：${bareHtmlFetch.join('、')}`);

// ---------- A1. 真的跑 loadMoodWeekReal()，看送出去的標頭 ----------
async function runMoodTrend(token) {
  const calls = [];
  const sandbox = {
    console,
    window: { MuneaAuth: { async getAccessToken() { return token; } } },
    brainURL: p => 'https://brain.example' + p,
    // 情境是「已經按過資料使用同意」的人（沒同意前 App 一律不送請求，見 test-l3-data-consent.js）
    localStorage: { getItem: key => (key === 'munea.consent.data.v1'
      ? JSON.stringify({ version: /const DATA_CONSENT_VERSION = '([^']+)'/.exec(app)[1], agreedAt: '2026-12-17T00:00:00.000Z' }) : null) },
    cacheMyMoodToday() {},
    fetch: async (url, options) => {
      calls.push({ url, options });
      return { ok: true, async json() { return { daily: [] }; } };
    },
  };
  vm.createContext(sandbox);
  vm.runInContext([
    // muneaAuthHeaders 送出前會先等「建帳號」做完（新帳號首登搶跑），所以連同那段一起抽。
    'let accountBootstrapPromise = null; async function syncAccountBootstrap() { return { ok: true }; }',
    extract(app, 'let accountScopeRetryFailedAt = 0;', '\nasync function companionProfileApi(', 'muneaAuthHeaders'),
    extract(app, 'const MOOD_ZH2KEY = {', '\nasync function loadMoodWeekReal(', 'MOOD_ZH2KEY'),
    extract(app, 'async function loadMoodWeekReal(', '\n// 7/16 心情真串接', 'loadMoodWeekReal'),
    'this.__run = loadMoodWeekReal;',
  ].join('\n'), sandbox);
  await sandbox.__run();
  return calls;
}

async function checkMoodTrend() {
  const calls = await runMoodTrend('access-token-for-test');
  assert.strictEqual(calls.length, 1, '心情趨勢應該只送一通');
  const headers = calls[0].options.headers || {};
  assert.strictEqual(calls[0].url, 'https://brain.example/wellbeing/trend');
  assert.strictEqual(headers.Authorization, 'Bearer access-token-for-test', '心情趨勢沒帶登入證');
  assert.strictEqual(headers['Content-Type'], 'application/json');
  assert(!Object.keys(headers).some(name => /munea-key/i.test(name)), '心情趨勢還在帶通行碼標頭');
  // 沒登入：這支不是公開接口，連送都不該送（送了一定被雲端大門擋）。
  const guestCalls = await runMoodTrend(null);
  assert.strictEqual(guestCalls.length, 0, '沒登入時心情趨勢不該送出請求');
}

// ---------- A2. 真的跑 notify.js（沒有 app.js、store.js 在場），看開機那兩通的標頭 ----------
function notifySandbox(token) {
  const calls = [];
  const listeners = {};
  // 情境是「已經按過資料使用同意」的人（沒同意前 App 一律不送請求，見 test-l3-data-consent.js）
  const consentVersion = /const DATA_CONSENT_VERSION = '([^']+)'/.exec(require('fs').readFileSync(require('path').join(__dirname, '../web/src/app.js'), 'utf8'))[1];
  const storage = new Map([['munea.consent.data.v1', JSON.stringify({ version: consentVersion, agreedAt: '2026-12-17T00:00:00.000Z' })]]);
  const documentStub = {
    readyState: 'loading',
    visibilityState: 'visible',
    addEventListener(name, handler) { (listeners[name] = listeners[name] || []).push(handler); },
    getElementById() { return null; },
    querySelector() { return null; },
    querySelectorAll() { return []; },
  };
  const windowStub = {
    MuneaAuth: { async getAccessToken() { return token; } },
    __muneaDataConsentPending: () => false,
    addEventListener() {},
  };
  const sandbox = {
    console,
    window: windowStub,
    document: documentStub,
    localStorage: {
      getItem: key => (storage.has(key) ? storage.get(key) : null),
      setItem: (key, value) => { storage.set(key, String(value)); },
      removeItem: key => { storage.delete(key); },
    },
    AbortController,
    setTimeout,
    clearTimeout,
    fetch: async (url, options) => {
      calls.push({ url, options });
      return { ok: true, async json() { return { ok: true, settings: { pushEnabled: false, categories: {} }, unreadCount: 0 }; } };
    },
  };
  vm.createContext(sandbox);
  vm.runInContext(notify, sandbox);
  assert(windowStub.MuneaNotify, 'notify.js 沒有掛出 window.MuneaNotify');
  return { calls, listeners, windowStub };
}

async function runNotifyBoot() {
  const { calls, listeners, windowStub } = notifySandbox('access-token-for-test');
  assert.strictEqual(calls.length, 0, 'notify.js 一載入就發請求了（應該等畫面就緒）');

  (listeners.DOMContentLoaded || []).forEach(handler => handler());
  for (let i = 0; i < 20 && calls.length < 2; i++) await new Promise(resolve => setTimeout(resolve, 5));
  const paths = calls.map(call => call.url);
  assert(paths.includes('/notifications/settings'), `開機沒有讀通知設定（實際：${paths.join('、') || '無'}）`);
  assert(paths.includes('/notifications'), `開機沒有讀通知匣未讀數（實際：${paths.join('、') || '無'}）`);

  await windowStub.MuneaNotify.list({ limit: 5 });
  await windowStub.MuneaNotify.mark('event-1', 'read');
  assert(calls.length >= 4, '通知匣的 list／mark 沒有送出請求');
  for (const call of calls) {
    const headers = call.options.headers || {};
    assert.strictEqual(headers.Authorization, 'Bearer access-token-for-test', `${call.url} 沒帶登入證`);
    assert(!Object.keys(headers).some(name => /munea-key/i.test(name)), `${call.url} 還在帶通行碼標頭`);
  }

  // 沒登入：一通都不送。
  const guest = notifySandbox(null);
  (guest.listeners.DOMContentLoaded || []).forEach(handler => handler());
  await new Promise(resolve => setTimeout(resolve, 40));
  await guest.windowStub.MuneaNotify.list({ limit: 5 });
  assert.strictEqual(guest.calls.length, 0, '沒登入時 notify.js 不該送出任何請求');
  return paths;
}

// ---------- C2. store.js 的交易驗證：沒登入不送；有登入只帶登入證 ----------
function checkStoreVerify() {
  const verifySource = extract(store, '  async function verify(transaction) {', '\n  // Android：', 'store.js verify');
  const guardAt = verifySource.search(/if \(!state\.authUserId \|\| !token\) return \{ ok: false,[^}]*reason: 'signin_required'/);
  const fetchAt = verifySource.indexOf('await fetch(');
  assert(guardAt >= 0 && fetchAt > guardAt, 'store.js 的交易驗證必須先確認有登入憑證才送');
  const headerBlocks = [...store.matchAll(/headers: \{([^}]*)\}/g)].map(m => m[1]);
  assert(headerBlocks.length >= 2, 'store.js 抽不到交易驗證的標頭');
  for (const block of headerBlocks) {
    assert(/'Authorization': 'Bearer ' \+ token/.test(block), 'store.js 的交易驗證沒帶登入證');
  }
}

(async () => {
  await checkMoodTrend();
  const notifyPaths = await runNotifyBoot();
  checkStoreVerify();
  console.log(`App key headers OK: ${brainFetches.length} 處 fetch(brainURL(…)) 都走 muneaAuthHeaders 且先過「沒登入就不送」；` +
    `心情趨勢、通知（開機：${[...new Set(notifyPaths)].join('、')}）帶登入證、不帶通行碼；沒登入不送；` +
    'app.js／store.js／notify.js 都沒有通行碼；index.html 沒有裸打後端的 fetch');
})().catch(error => {
  console.error('FAIL ' + (error && error.message ? error.message : error));
  process.exit(1);
});

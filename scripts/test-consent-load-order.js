#!/usr/bin/env node
// 資安檢測 L3 4.1.2.1.1／4.1.2.1.2：登入狀態、切回 App 這些事比 app.js 早發生時，也不能先送資料。
// 2026-12-23 iPhone 封包抓到：notify.js 問不到「同意了沒」就當成可以送，同意畫面還沒出現就連了主機。
// health.js（讀健康資料）、store.js（送購買憑證）是同一種寫法。這支把三支真的跑起來，鎖住載入先後。
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const read = name => fs.readFileSync(path.join(__dirname, '../web/src', name), 'utf8');
const tick = () => new Promise(resolve => setTimeout(resolve, 15));

function makePage(platform) {
  const page = { sent: [], healthReads: 0, listeners: { window: {}, document: {} } };
  const target = kind => (name, handler) => { (page.listeners[kind][name] = page.listeners[kind][name] || []).push(handler); };
  const storage = new Map([['munea.health.connected', '1']]);
  const plugins = {
    Health: {
      async requestAuthorization() { return { granted: true, available: true }; },
      async getSummary() { page.healthReads += 1; return { steps: 1000 }; },
      async getHistory() { return { days: [] }; },
    },
    Store: {
      addListener() {},
      async getProducts() { return { products: [] }; },
      async restore() { return { transactions: [{ productId: 'net.munea.app.pro.monthly', transactionId: 'tx', purchaseToken: 'token' }] }; },
      async finish() {},
    },
  };
  if (platform === 'android') delete plugins.Health;
  const window = {
    addEventListener: target('window'),
    dispatchEvent() {},
    MuneaAuth: { state: () => ({ authUserId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' }), async getAccessToken() { return 'token-for-test'; } },
    Capacitor: { Plugins: plugins, getPlatform: () => platform, isNativePlatform: () => true },
    __muneaApplyPurchase: () => true,
  };
  window.window = window;
  const document = {
    readyState: 'loading', visibilityState: 'visible', addEventListener: target('document'),
    getElementById: () => null, querySelector: () => null, querySelectorAll: () => [],
  };
  const sandbox = {
    console, window, document, URL, AbortController, setTimeout, clearTimeout,
    location: { protocol: 'https:', hostname: 'localhost', port: '' },
    CustomEvent: function (type, init) { this.type = type; this.detail = init && init.detail; },
    localStorage: {
      getItem: key => (storage.has(key) ? storage.get(key) : null),
      setItem: (key, value) => { storage.set(key, String(value)); },
      removeItem: key => { storage.delete(key); },
    },
    fetch: async url => {
      page.sent.push(String(url).replace(/^https:\/\/[^/]+/, ''));
      const body = { ok: true, verified: true, settings: { pushEnabled: false, categories: {} }, unreadCount: 0 };
      return { ok: true, status: 200, clone() { return this; }, async json() { return body; } };
    },
  };
  Object.assign(window, { localStorage: sandbox.localStorage, fetch: sandbox.fetch, document, location: sandbox.location });
  vm.createContext(sandbox);
  for (const name of ['health.js', 'store.js', 'notify.js']) vm.runInContext(read(name), sandbox);
  page.fire = (kind, name, event) => (page.listeners[kind][name] || []).slice().forEach(handler => handler(event || {}));
  page.consent = pending => { window.__muneaDataConsentPending = () => pending; };   // app.js 載好才有
  page.loaded = () => { document.readyState = 'interactive'; page.fire('document', 'DOMContentLoaded'); };
  page.early = async () => {   // app.js 還在載：登入狀態先回來、App 切回前景
    page.fire('window', 'munea:auth-state', { detail: { status: 'signed-in' } });
    page.fire('document', 'visibilitychange');
    await tick(); await tick();
  };
  return page;
}

let reachedEnd = false;
process.on('exit', () => { if (!reachedEnd) { console.error('沒跑到最後就結束了'); process.exitCode = 1; } });
(async () => {
  for (const platform of ['ios', 'android']) {
    const own = platform === 'ios' ? page => page.healthReads : page => page.sent.filter(url => url === '/google/transaction').length;

    // 沒同意的人：載入前、載入後都不能有動作；按了同意才補
    const fresh = makePage(platform);
    await fresh.early();
    assert.deepStrictEqual(fresh.sent, [], platform + '：app.js 還沒載好就送了資料');
    assert.strictEqual(fresh.healthReads, 0, platform + '：app.js 還沒載好就讀了健康資料');
    fresh.consent(true); fresh.loaded(); await fresh.early();
    assert.deepStrictEqual(fresh.sent, [], platform + '：沒同意就送了資料');
    assert.strictEqual(fresh.healthReads, 0, platform + '：沒同意就讀了健康資料');
    fresh.consent(false); fresh.fire('window', 'munea:data-consent-given'); await tick(); await tick();
    assert.ok(fresh.sent.includes('/notifications/settings'), platform + '：同意後沒有補讀通知設定');
    assert.ok(own(fresh) > 0, platform + '：同意後沒有補做健康讀取／訂閱對帳');

    // 早就同意的人：照樣等 app.js 載好，載好後一件都不能漏
    const agreed = makePage(platform);
    await agreed.early();
    assert.deepStrictEqual(agreed.sent, []);
    agreed.consent(false); agreed.loaded(); await tick(); await tick();
    assert.ok(agreed.sent.includes('/notifications/settings'), platform + '：已同意的人開 App 沒讀通知設定');
    assert.ok(own(agreed) > 0, platform + '：已同意的人開 App 沒做健康讀取／訂閱對帳');
  }
  reachedEnd = true;
  console.log('PASS test-consent-load-order: 主程式載好、按過同意之前，通知、健康、購買都不動；之後一件不漏');
})().catch(error => { console.error(error); process.exit(1); });

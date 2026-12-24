#!/usr/bin/env node
/* 資安檢測 L3（行動應用 App 基本資安檢測基準 V4.0・交易資源控管）守門測試
 *
 *   4.1.3.1.1 交易前主動通知：每一筆購買在叫出商店付款視窗「之前」，App 自己的確認欄要寫
 *             商品名稱、金額（商店回傳的當地價格字串）、交易方式。
 *   4.1.3.1.2 可拒絕：確認欄有「取消」，按了不會叫出付款視窗。
 *   4.1.3.2.3(3) 取得預授權時宣告：訂閱的確認欄寫扣款週期、每期金額、會自動續訂。
 *   4.1.3.1.3（保守做法）付款完成通知：買成功後寫商品、金額、時間，並通到購買紀錄。
 *
 * 三段：
 *   一、原始碼：會叫商店付款視窗的程式只有一處（payFromConfirmBar），只有確認欄的確認鍵叫得到它。
 *   二、文字：真的語言檔 × iPhone／Android 兩種講法，確認欄三個欄位、訂閱週期、付款完成通知都齊；
 *       新字串四語齊全、Android 版不含 Apple／App Store／iPhone、不寫死價格。
 *   三、行為：把 web/src/app.js 的購買流程原文抽出來，接上真的 web/src/store.js 與一個假的原生付款外掛，
 *       實際按每一顆鍵——按「買／訂閱」不叫商店、按「取消」不叫商店、按欄上的確認才叫一次。
 *       （抽原文的手法同 scripts/test-plan-asked-after-login-restore.js。）
 *
 * 跑法：node scripts/test-l3-purchase-confirm.js（不需網路、不需鑰匙）
 * 這支會被 scripts/test-ui-contracts.js 掛進去，所以結尾不呼叫 process.exit(0)。
 */
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');
const read = (...parts) => fs.readFileSync(path.join(ROOT, ...parts), 'utf8');
const app = read('web', 'src', 'app.js');
const storeSrc = read('web', 'src', 'store.js');
const html = read('web', 'index.html');
const { createAppRendererCopy } = require('../web/src/i18n/app-renderer-copy.js');
const { createPurchaseFlow } = require('../web/src/i18n/purchase-flow.js');
const { applyPlatformVariants } = require('../web/src/i18n/catalog-runtime.js');

const LOCALES = ['zh-TW', 'en', 'ja', 'es'];
const PLATFORMS = ['ios', 'android'];
const catalogs = Object.fromEntries(LOCALES.map((locale) => [
  locale,
  JSON.parse(read('web', 'src', 'i18n', `${locale}.json`)),
]));
const byPlatform = Object.fromEntries(PLATFORMS.map((platform) => [
  platform,
  applyPlatformVariants(catalogs, platform),
]));

function translator(platform, locale) {
  const messages = byPlatform[platform][locale];
  return (key, values) => {
    assert.equal(typeof messages[key], 'string', `${platform}/${locale}: ${key} is missing`);
    return messages[key].replace(
      /\{([A-Za-z][A-Za-z0-9_]*)\}/g,
      (token, name) => (Object.prototype.hasOwnProperty.call(values || {}, name) ? String(values[name]) : token),
    );
  };
}

const APPLE_WORDING = /Apple|App Store|iPhone|iOS/;
const STORE_WORDING = { ios: /Apple/, android: /Google Play/ };

// ── 一、原始碼：商店付款視窗只有一個入口 ───────────────────────────────────────
{
  const purchaseCalls = app.match(/MuneaStore\.purchase\(/g) || [];
  assert.equal(purchaseCalls.length, 1, 'app.js 只能有一處叫商店付款視窗（MuneaStore.purchase）');
  const payFn = app.match(/async function payFromConfirmBar\(where\) \{[\s\S]*?\n  \}/)?.[0] || '';
  assert.ok(payFn.includes('MuneaStore.purchase('), '叫商店付款視窗的那一處必須在 payFromConfirmBar 裡');
  assert.ok(!/Plugins\.Store|\.purchase\(\{/.test(app), 'app.js 不能繞過 MuneaStore 直接叫原生付款外掛');

  // payFromConfirmBar 只有確認欄的兩顆確認鍵叫得到
  const callers = [...app.matchAll(/payFromConfirmBar\('(\w+)'\)/g)].map((match) => match[1]).sort();
  assert.deepEqual(callers, ['plan', 'topUp'], 'payFromConfirmBar 只能由 #planYes 與 #topUpYes 呼叫');
  for (const [button, where] of [['planYes', 'plan'], ['topUpYes', 'topUp']]) {
    const handler = app.match(new RegExp(`\\$\\('#${button}'\\)\\.addEventListener\\('click', async \\(\\) => \\{[\\s\\S]*?\\n  \\}\\);`))?.[0] || '';
    assert.ok(handler.includes(`payFromConfirmBar('${where}')`), `#${button} 必須走 payFromConfirmBar('${where}')`);
  }
  // 「買／訂閱」與「取消」的處理程式裡不能出現付款
  for (const button of ['tuBuyBtn', 'subCta', 'planNo', 'topUpNo', 'planTopUpRow']) {
    const handler = app.match(new RegExp(`\\$\\('#${button}'\\)\\.addEventListener\\('click', (?:async )?\\(\\) => (?:\\{[\\s\\S]*?\\n  \\}\\)|[^\\n]*\\));`))?.[0] || '';
    assert.ok(handler, `找不到 #${button} 的處理程式`);
    assert.ok(!/payFromConfirmBar|\.purchase\(/.test(handler), `#${button} 不能直接付款，只能開／收確認欄`);
  }

  // 另外兩個會把人帶到購買畫面的入口（通話中分鐘用完的彈窗、免費額度用完的「看看方案」）
  // 都要走設定頁那兩顆鍵同一條路：向商店要價格、確認欄從乾淨狀態開始。
  // 直接把畫面打開的話，還沒載過價格的人會卡在「正在載入商品…」，確認欄也可能留著上次的字。
  assert.ok(
    /if\(go\) go\.addEventListener\('click',function\(\)\{ m\.remove\(\); var open=document\.getElementById\('topUpBtn'\); if\(open\)\{ open\.click\(\); return; \}/.test(app),
    '分鐘用完彈窗的「補充」要走 #topUpBtn 那條路',
  );
  assert.ok(
    /e\.target\.closest\('#mm-upsell-go'\)\) return;\s*\n\s*const open = \$\('#managePlanBtn'\); if \(open\) open\.click\(\);\s*\n\s*\}, true\);/.test(app),
    '免費額度用完的「看看方案」要走 #managePlanBtn 那條路',
  );
  for (const [button, mustCall] of [['topUpBtn', "closeConfirmBar('topUp')"], ['managePlanBtn', 'hidePlanConfirm()']]) {
    const handler = app.match(new RegExp(`\\$\\('#${button}'\\)\\.addEventListener\\('click', \\(\\) => \\{[\\s\\S]*?\\n  \\}\\);`))?.[0] || '';
    assert.ok(handler.includes(mustCall), `#${button} 開畫面前要先收掉上次的確認欄`);
    assert.ok(handler.includes('refreshLocalizedStoreProducts()'), `#${button} 開畫面時要向商店要價格`);
  }

  // 兩條確認欄是同一個元件：同一個 class、各有確認鍵（.modal-btn）與取消鍵（.btn-quiet），不另造樣式
  for (const [barId, textId, yesId, noId, containerId] of [
    ['planConfirm', 'planConfirmText', 'planYes', 'planNo', 'planModal'],
    ['topUpConfirm', 'topUpConfirmText', 'topUpYes', 'topUpNo', 'topUpModal'],
  ]) {
    const bar = html.match(new RegExp(`<div class="plan-confirm-bar" id="${barId}" style="display:none">[\\s\\S]*?</div>\\s*</div>`))?.[0] || '';
    assert.ok(bar, `#${barId} 必須是預設收起來的 .plan-confirm-bar`);
    assert.ok(bar.includes(`<p id="${textId}"></p>`), `#${barId} 缺文字欄`);
    assert.ok(new RegExp(`<button class="modal-btn" id="${yesId}" type="button">`).test(bar), `#${barId} 缺確認鍵`);
    assert.ok(new RegExp(`<button class="btn-quiet" id="${noId}" type="button">`).test(bar), `#${barId} 缺取消鍵`);
    const containerAt = html.indexOf(`id="${containerId}"`);
    const barAt = html.indexOf(`id="${barId}"`);
    assert.ok(containerAt >= 0 && barAt > containerAt, `#${barId} 必須放在 #${containerId} 裡`);
  }
  const css = read('web', 'src', 'styles.css');
  assert.ok(!/topUpConfirm|topUpYes|topUpNo/.test(css), '加買分鐘的確認欄沿用 .plan-confirm-bar，不另寫樣式');
}

// ── 二、文字：三個欄位、訂閱週期、付款完成通知；四語齊全、Android 不講 Apple ────────
const NEW_KEYS = [
  'purchase.confirmTitle',
  'purchase.confirmBody',
  'purchase.receiptTitle',
  'subscription.confirmRenewMonthly',
  'subscription.confirmRenewYearly',
];
{
  const placeholders = (text) => (text.match(/\{[^}]+\}/g) || []).sort().join(',');
  const hardCodedPrice = /(?:NT|US)\$|[$€¥]|\b(?:USD|TWD|JPY|EUR)\b/u;
  const han = /[㐀-鿿豈-﫿]/u;
  for (const locale of LOCALES) {
    for (const key of [...NEW_KEYS, 'subscription.confirmBody']) {
      const value = catalogs[locale][key];
      assert.ok(typeof value === 'string' && value.trim(), `${locale}: ${key} 沒有字`);
      assert.equal(placeholders(value), placeholders(catalogs['zh-TW'][key]), `${locale}: ${key} 的變數跟中文版不一樣`);
      assert.ok(!hardCodedPrice.test(value), `${locale}: ${key} 不能寫死價格或幣別`);
      if (locale === 'en' || locale === 'es') assert.ok(!han.test(value), `${locale}: ${key} 還是中文`);
      // 提到 Apple 的句子一定要有 Android 版，而且 Android 版不能再提 Apple
      if (APPLE_WORDING.test(value)) {
        const variant = catalogs[locale][`${key}@android`];
        assert.ok(typeof variant === 'string' && variant.trim(), `${locale}: ${key} 提到 Apple，卻沒有 @android 版`);
        assert.ok(!APPLE_WORDING.test(variant), `${locale}: ${key}@android 還在講 Apple／App Store／iPhone`);
        assert.ok(/Google Play/.test(variant), `${locale}: ${key}@android 要講 Google Play`);
      }
      assert.ok(!APPLE_WORDING.test(byPlatform.android[locale][key]), `${locale}: Android 上 ${key} 還看得到 Apple 的講法`);
    }
    // 月與年是兩句不同的話，都帶每期金額
    assert.notEqual(catalogs[locale]['subscription.confirmRenewMonthly'], catalogs[locale]['subscription.confirmRenewYearly']);
    for (const key of ['subscription.confirmRenewMonthly', 'subscription.confirmRenewYearly', 'purchase.confirmTitle']) {
      assert.ok(catalogs[locale][key].includes('{price}'), `${locale}: ${key} 要帶商店價格`);
    }
  }
  assert.ok(/每月/.test(catalogs['zh-TW']['subscription.confirmRenewMonthly']) && /自動續訂/.test(catalogs['zh-TW']['subscription.confirmRenewMonthly']));
  assert.ok(/每年/.test(catalogs['zh-TW']['subscription.confirmRenewYearly']) && /自動續訂/.test(catalogs['zh-TW']['subscription.confirmRenewYearly']));
  assert.ok(!/您/.test(NEW_KEYS.map((key) => catalogs['zh-TW'][key]).join('')), '中文稱呼用「你」');

  const PRICE = { 'zh-TW': 'NT$599', en: '$19.99', ja: '¥3,000', es: '19,99 €' };
  for (const platform of PLATFORMS) {
    for (const locale of LOCALES) {
      const t = translator(platform, locale);
      const copy = createAppRendererCopy({ t });
      const price = PRICE[locale];
      const label = `${platform}/${locale}`;

      for (const [plan, billingPeriod] of [['plus', 'month'], ['plus', 'year'], ['pro', 'month'], ['pro', 'year']]) {
        const view = copy.planConfirmation({ plan, billingPeriod, price, credits: 100, members: 4 });
        // 三個欄位：商品名稱、金額、交易方式
        assert.equal(view.product, t(plan === 'pro' ? 'subscription.planPro' : 'subscription.planPlus'), `${label}: 訂閱確認欄缺商品名稱`);
        assert.ok(view.price.startsWith(price), `${label}: 訂閱確認欄的金額要是商店價格`);
        assert.ok(view.price.endsWith(t(billingPeriod === 'year' ? 'subscription.perYearShort' : 'subscription.perMonthShort')), `${label}: 金額後面要帶週期`);
        assert.ok(STORE_WORDING[platform].test(view.method), `${label}: 訂閱確認欄缺交易方式`);
        assert.ok(view.title.includes(view.product) && view.title.includes(view.price), `${label}: 標題要同時有商品與金額`);
        assert.equal(view.body, view.method, `${label}: 交易方式要真的顯示出來`);
        // 訂閱週期與自動續訂的宣告
        assert.equal(
          view.renewal,
          t(billingPeriod === 'year' ? 'subscription.confirmRenewYearly' : 'subscription.confirmRenewMonthly', { price }),
          `${label}: 訂閱確認欄缺扣款週期宣告`,
        );
        assert.ok(view.renewal.includes(price), `${label}: 週期宣告要寫每期金額`);
        assert.ok(view.action && view.cancel, `${label}: 確認與取消鍵都要有字`);
        if (platform === 'android') {
          assert.ok(!APPLE_WORDING.test(JSON.stringify(view)), `${label}: Android 的訂閱確認欄還在講 Apple`);
        }
        assert.ok(!/\{[a-z]+\}/i.test(JSON.stringify(view)), `${label}: 訂閱確認欄漏了沒換掉的變數`);
      }

      for (const credits of [100, 300, 600, 1000]) {
        const view = copy.creditConfirmation({ credits, creditsLabel: String(credits), price });
        assert.ok(view.product.includes(String(credits)), `${label}: 分鐘包確認欄缺商品名稱`);
        assert.equal(view.price, price, `${label}: 分鐘包確認欄的金額要是商店價格`);
        assert.ok(STORE_WORDING[platform].test(view.method), `${label}: 分鐘包確認欄缺交易方式`);
        assert.ok(view.title.includes(String(credits)) && view.title.includes(price), `${label}: 分鐘包標題要同時有商品與金額`);
        assert.equal(view.body, view.method);
        assert.equal(view.renewal, '', `${label}: 分鐘包是單筆交易，不寫續訂週期`);
        assert.ok(view.action && view.cancel);
        if (platform === 'android') {
          assert.ok(!APPLE_WORDING.test(JSON.stringify(view)), `${label}: Android 的分鐘包確認欄還在講 Apple`);
        }
        assert.ok(!/\{[a-z]+\}/i.test(JSON.stringify(view)), `${label}: 分鐘包確認欄漏了沒換掉的變數`);
      }

      const receipt = copy.purchaseReceipt({ kind: 'subscription', plan: 'pro', billingPeriod: 'year', price, time: '2026/12/17 14:05', store: 'Store' });
      assert.ok(receipt.title && receipt.item && receipt.done && receipt.history, `${label}: 付款完成通知缺字`);
      assert.equal(receipt.item, t('purchaseHistory.itemSubscriptionYearly', { plan: t('subscription.planPro') }), `${label}: 通知上的商品名稱要跟購買紀錄同一套`);
      assert.equal(receipt.price, price);
      assert.equal(receipt.time, '2026/12/17 14:05');
      assert.equal(receipt.history, t('purchaseHistory.entry'), `${label}: 通知要通到購買紀錄`);
      const packReceipt = copy.purchaseReceipt({ kind: 'credits', credits: 300, price });
      assert.equal(packReceipt.item, t('purchaseHistory.itemCredits', { credits: 300 }));
    }
  }
}

// ── 三、行為：抽 app.js 原文＋真的 store.js＋假的原生付款外掛，實際按鍵 ─────────────
function slice(startMarker, stopMarker, label) {
  const start = app.indexOf(startMarker);
  assert.ok(start >= 0, `抽取失敗：找不到「${label}」的起點`);
  const stop = app.indexOf(stopMarker, start + startMarker.length);
  assert.ok(stop >= 0, `抽取失敗：找不到「${label}」的終點`);
  return app.slice(start, stop);
}

const HARNESS = [
  slice('function setBtnBusy(b, text) {', 'function templateFor(', '按鈕忙碌狀態'),
  slice('function muneaEscapeHtml(raw) {', 'const OVERLAYS = ', '文字跳脫'),
  slice('function purchaseAmountText(row) {', 'function renderPurchaseHistory(', '購買紀錄的名稱與時間寫法'),
  // 加買分鐘那張單的開關與「買」鍵、價格來源、確認欄狀態
  slice("if ($('#topUpBtn')) $('#topUpBtn').addEventListener('click', () => {", 'function localizedPurchaseButton(credits) {', '加買分鐘那張單'),
  // 確認欄、付款、付款完成通知、各顆鍵、商店入帳
  slice('// ===== 確認欄：畫面寫什麼＝就扣什麼', "const famSwitch = $('#famSwitch');", '確認欄與付款'),
  '__out.pick = (plan, cyc) => { _subPlan = plan; _subCyc = cyc; };',
  '__out.state = () => ({ planPick: _planPick, packPick: _packPick, receiptAt: _receiptAt, payInFlight: _payInFlight });',
].join('\n');
assert.ok(HARNESS.includes('async function payFromConfirmBar('), '抽出來的原文要包含付款那一段');
assert.ok(HARNESS.includes('window.__muneaApplyPurchase = function'), '抽出來的原文要包含商店入帳那一段');

const PRODUCTS = {
  'net.munea.app.plus.monthly': 'P-plus-month',
  'net.munea.app.plus.yearly': 'P-plus-year',
  'net.munea.app.pro.monthly': 'P-pro-month',
  'net.munea.app.pro.yearly': 'P-pro-year',
  'net.munea.app.points.200': 'P-100',
  'net.munea.app.points.500': 'P-300',
  'net.munea.app.points.1000': 'P-600',
  'net.munea.app.points.1800': 'P-1000',
};
const PACK_PRODUCT = { 100: 'net.munea.app.points.200', 300: 'net.munea.app.points.500', 600: 'net.munea.app.points.1000', 1000: 'net.munea.app.points.1800' };
const SUB_PRODUCT = { 'plus|month': 'net.munea.app.plus.monthly', 'plus|year': 'net.munea.app.plus.yearly', 'pro|month': 'net.munea.app.pro.monthly', 'pro|year': 'net.munea.app.pro.yearly' };

const settle = async (rounds = 20) => { for (let i = 0; i < rounds; i += 1) await new Promise((resolve) => setImmediate(resolve)); };

// native＝有沒有原生付款外掛；packaged＝是不是安裝版（沒外掛時用）；signedIn＝有沒有登入；
// loadProducts＝商店價格載到了沒；currentPlan＝目前方案
async function makeWorld({ platform = 'ios', locale = 'zh-TW', native = true, packaged = false, signedIn = true, loadProducts = true, currentPlan = 'free' } = {}) {
  const t = translator(platform, locale);
  const calls = { purchase: [], finish: [], toasts: [], history: 0, authSheet: 0, verify: [] };
  const store = new Map();
  const localStorage = {
    getItem: (key) => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => { store.set(key, String(value)); },
    removeItem: (key) => { store.delete(key); },
  };

  const hiddenAtStart = new Set(['planConfirm', 'topUpConfirm']);
  class FakeElement {
    constructor(id) {
      this.id = id;
      this.style = { display: hiddenAtStart.has(id) ? 'none' : '', paddingBottom: '' };
      this.dataset = {};
      this.textContent = '';
      this.innerHTML = '';
      this.disabled = false;
      this.offsetHeight = 140;
      this.listeners = {};
      const classes = new Set();
      this.classList = {
        add: (name) => classes.add(name),
        remove: (name) => classes.delete(name),
        contains: (name) => classes.has(name),
        toggle: (name, on) => ((on === undefined ? !classes.has(name) : on) ? classes.add(name) : classes.delete(name)),
      };
    }
    addEventListener(type, handler) { (this.listeners[type] = this.listeners[type] || []).push(handler); }
    querySelector() { return null; }
    querySelectorAll() { return []; }
    closest() { return null; }
    async click() {
      for (const handler of this.listeners.click || []) await handler({ target: this, preventDefault() {} });
      await settle();
    }
  }
  const elements = new Map();
  const byId = (id) => { if (!elements.has(id)) elements.set(id, new FakeElement(id)); return elements.get(id); };
  const $ = (selector) => {
    assert.ok(/^#[A-Za-z0-9_-]+$/.test(selector), `測試替身只認 #id：${selector}`);
    return byId(selector.slice(1));
  };
  // 加買分鐘那張單選中的那一張卡
  const selected = { '#topUpModal .tu-card.on': 300 };
  const hosts = { '#planModal .sub-body': new FakeElement('subBody'), '#topUpModal .tu-sheet': new FakeElement('tuSheet') };
  // 確認單後面壓暗的那一層（index.html 兩處 .pc-scrim）
  const scrims = { plan: new FakeElement('scrimPlan'), topUp: new FakeElement('scrimTopUp') };
  for (const where of Object.keys(scrims)) scrims[where].dataset.where = where;
  const document = {
    querySelector: (selector) => {
      if (selector in hosts) return hosts[selector];
      if (selector in selected) return selected[selector] ? { dataset: { p: String(selected[selector]) } } : null;
      throw new Error(`測試替身不認得的選取器：${selector}`);
    },
    querySelectorAll: (selector) => (selector === '.pc-scrim' ? Object.values(scrims) : []),
    addEventListener() {},
    visibilityState: 'visible',
  };

  let nextState = 'purchased';
  let serial = 0;
  const plugin = {
    getProducts: async ({ ids }) => ({
      products: ids.map((id) => ({ productId: id, displayName: `name ${id}`, description: '', displayPrice: PRODUCTS[id] })),
    }),
    purchase: async ({ productId }) => {
      calls.purchase.push(productId);
      if (nextState !== 'purchased') return { state: nextState };
      serial += 1;
      return { state: 'purchased', productId, transactionId: `tx-${serial}`, signedTransaction: `signed-${serial}`, purchaseToken: `token-${serial}` };
    },
    finish: async ({ transactionId }) => { calls.finish.push(transactionId); return {}; },
    restore: async () => ({ transactions: [] }),
    addListener() {},
  };
  const window = {
    MUNEA_DEV_CONFIG: { enabled: false },
    MuneaAuth: {
      state: () => (signedIn ? { authUserId: 'user-1', developerMode: false } : {}),
      getAccessToken: async () => (signedIn ? 'token' : null),
    },
    addEventListener() {},
    location: { protocol: 'https:' },
  };
  if (native) window.Capacitor = { getPlatform: () => platform, isNativePlatform: () => true, Plugins: { Store: plugin } };
  const fetch = async (url) => {
    calls.verify.push(new URL(url).pathname);
    return { ok: true, json: async () => ({ ok: true, verified: true }) };
  };

  // 真的 store.js（只有原生外掛與伺服器是替身）
  const storeContext = { window, document, localStorage, fetch, URL, location: window.location, console };
  vm.createContext(storeContext);
  vm.runInContext(storeSrc, storeContext, { filename: 'store.js' });
  assert.equal(window.MuneaStore.available(), native);
  if (native && loadProducts) await window.MuneaStore.getProducts();

  const rendererCopy = createAppRendererCopy({ t });
  const purchaseFlow = createPurchaseFlow({ t });
  const POINTS = { bought: 0, serverRemaining: 0 };
  const __out = {};
  const context = {
    $, document, window, localStorage, console, Intl, Date, Number, Math, String, Object,
    __out,
    POINTS,
    PLAN_POINTS: { free: 0, plus: 100, pro: 200 },
    CIRCLE_LIMITS: { free: 4, plus: 4, pro: 12 },
    CREDIT_META: {},
    muneaT: (key, fallback, values) => t(key, values),
    muneaLocale: () => locale,
    muneaRendererCopy: () => rendererCopy,
    muneaPurchaseFlow: () => purchaseFlow,
    circlePlan: () => localStorage.getItem('munea.plan') || currentPlan,
    circlePlanLabel: (plan) => plan,
    devShortcutsAllowed: () => !packaged && !native,
    toast: (text) => { calls.toasts.push(String(text)); },
    openAuthSheet: () => { calls.authSheet += 1; },
    openPurchaseHistory: () => { calls.history += 1; },
    openInAppReader() {},
    subscriptionSuccessMessage: (plan) => t('subscription.thankYou', { plan }),
    // 這幾支在抽出來的原文之外；真的 App 裡重畫按鈕時會順手對一次確認欄
    renderCreditPurchaseButtons: () => { context.syncCreditConfirm(); },
    renderSubUI: () => { context.renderCreditPurchaseButtons(); context.syncPlanConfirm(); },
    renderPlanState: () => { context.renderSubUI(); },
    renderPoints() {}, renderFcRoster() {}, renderAfterCreditChange() {}, renderSubscriptionEndDate() {},
    pushWallet() {}, saveCreditSnap() {}, trackProductEvent() {},
    applyServerWalletSummary: () => false,
    refreshLocalizedStoreProducts: async () => {}, refreshServerPlanEntitlement: async () => {},
    refreshServerCredits: async () => {}, refreshMembershipFromServer: async () => {},
  };
  context.globalThis = context;
  vm.createContext(context);
  // 抽出來的原文原本在 init() 裡（函式宣告在同一層）；這裡把同一層的函式掛回測試環境，替身才叫得到
  vm.runInContext(
    `${HARNESS}\n`
    + 'globalThis.syncCreditConfirm = syncCreditConfirm; globalThis.syncPlanConfirm = syncPlanConfirm;',
    context,
    { filename: 'app.js (purchase slices)' },
  );
  if (currentPlan !== 'free') localStorage.setItem('munea.plan', currentPlan);

  return {
    $: byId, calls, hosts, scrims, localStorage, platform, selected, t, window,
    pick: __out.pick,
    state: __out.state,
    setStoreAnswer: (state) => { nextState = state; },
    // 真的 App 裡，買完之後還會向伺服器重問方案與分鐘、把畫面重畫一次
    redraw: () => { context.renderPlanState(); },
    barOpen: (id) => byId(id).style.display !== 'none',
  };
}

(async () => {
  let checked = 0;

  for (const platform of PLATFORMS) {
    const method = STORE_WORDING[platform];

    // 1. 加買分鐘那張單（設定頁入口、通話中分鐘用完的入口都開這張單）：四種分鐘包
    for (const credits of [100, 300, 600, 1000]) {
      const world = await makeWorld({ platform, currentPlan: 'plus' });
      world.selected['#topUpModal .tu-card.on'] = credits;
      await world.$('tuBuyBtn').click();
      assert.deepEqual(world.calls.purchase, [], `${platform}: 按「買 ${credits} 分鐘」不能直接叫商店`);
      assert.ok(world.barOpen('topUpConfirm'), `${platform}: 按「買」要先開確認欄`);
      const text = world.$('topUpConfirmText').innerHTML;
      const label = new Intl.NumberFormat('zh-TW').format(credits);
      assert.ok(text.includes(label), `${platform}: 確認欄缺商品名稱（${credits} 分鐘）`);
      assert.ok(text.includes(PRODUCTS[PACK_PRODUCT[credits]]), `${platform}: 確認欄的金額要是商店回傳的價格字串`);
      assert.ok(method.test(text), `${platform}: 確認欄缺交易方式`);
      if (platform === 'android') assert.ok(!APPLE_WORDING.test(text), 'Android 的確認欄還在講 Apple');
      assert.equal(world.$('topUpNo').textContent, world.t('subscription.cancel'), '確認欄要有取消鍵');
      assert.ok(!world.hosts['#topUpModal .tu-sheet']?.style.paddingBottom, '加買那張小單後面已經整片壓暗，不可以墊高（會突然往上跳、按鈕浮到中間）');

      // 取消：不叫商店、收欄
      await world.$('topUpNo').click();
      assert.deepEqual(world.calls.purchase, [], `${platform}: 按取消不能叫商店`);
      assert.ok(!world.barOpen('topUpConfirm'), '按取消要收欄');
      assert.equal(world.calls.history, 0);

      // 確認：叫商店一次、買的就是欄上寫的那一包
      await world.$('tuBuyBtn').click();
      await world.$('topUpYes').click();
      assert.deepEqual(world.calls.purchase, [PACK_PRODUCT[credits]], `${platform}: 按確認要叫商店一次，商品要對`);
      assert.deepEqual(world.calls.verify, [platform === 'android' ? '/google/transaction' : '/apple/transaction']);

      // 付款完成通知：商品、金額、時間、商店；不另跳提示條
      assert.ok(world.barOpen('topUpConfirm'), '買成功後同一條欄要改寫成付款完成通知');
      const receipt = world.$('topUpConfirmText').innerHTML;
      assert.ok(receipt.includes(world.t('purchase.receiptTitle')), '付款完成通知缺標題');
      assert.ok(receipt.includes(world.t('purchaseHistory.itemCredits', { credits: label })), '付款完成通知缺商品');
      assert.ok(receipt.includes(PRODUCTS[PACK_PRODUCT[credits]]), '付款完成通知缺金額');
      assert.ok(/20\d\d/.test(receipt), '付款完成通知缺時間');
      assert.ok(receipt.includes(platform === 'android' ? 'Google Play' : 'Apple App Store'), '付款完成通知缺收款的商店');
      if (platform === 'android') assert.ok(!APPLE_WORDING.test(receipt), 'Android 的付款完成通知還在講 Apple');
      assert.equal(world.$('topUpYes').textContent, world.t('common.okay'));
      assert.equal(world.$('topUpNo').textContent, world.t('purchaseHistory.entry'), '付款完成通知要有購買紀錄入口');
      assert.deepEqual(world.calls.toasts, [], '付款完成由通知講，不再另跳提示條');

      // 通知上的「購買紀錄」：開購買紀錄，不會再叫商店
      await world.$('topUpNo').click();
      assert.equal(world.calls.history, 1, '按「購買紀錄」要開購買紀錄頁');
      assert.equal(world.calls.purchase.length, 1, '按「購買紀錄」不能再叫商店');
      assert.ok(!world.barOpen('topUpConfirm'));
      checked += 1;
    }

    // 2. 確認單開著改選另一包：單子上的字跟著換，之後扣的也是新的那一包；畫面重畫不能把付款完成通知改回確認單
    {
      const world = await makeWorld({ platform, currentPlan: 'plus' });
      world.selected['#topUpModal .tu-card.on'] = 600;
      await world.$('tuBuyBtn').click();
      assert.deepEqual(world.calls.purchase, []);
      assert.ok(world.barOpen('topUpConfirm'));
      const text = world.$('topUpConfirmText').innerHTML;
      assert.ok(text.includes('600') && text.includes(PRODUCTS[PACK_PRODUCT[600]]) && method.test(text));
      world.selected['#topUpModal .tu-card.on'] = 100;
      world.redraw();
      assert.ok(world.$('topUpConfirmText').innerHTML.includes(PRODUCTS[PACK_PRODUCT[100]]), '改選另一包，確認單上的金額要跟著換');
      await world.$('topUpYes').click();
      assert.deepEqual(world.calls.purchase, [PACK_PRODUCT[100]]);
      assert.ok(world.$('topUpConfirmText').innerHTML.includes(world.t('purchase.receiptTitle')));
      world.redraw();
      assert.ok(world.$('topUpConfirmText').innerHTML.includes(world.t('purchase.receiptTitle')), '畫面重畫不能把付款完成通知改回確認單');
      // 通知上的「知道了」只收單，不會再買一次
      await world.$('topUpYes').click();
      assert.equal(world.calls.purchase.length, 1, '按「知道了」不能再叫商店');
      assert.ok(!world.barOpen('topUpConfirm'));
      checked += 1;
    }

    // 2b. 按單子外面暗掉的地方＝取消：不叫商店、收單；付款完成通知上＝知道了，也不會再買一次
    {
      const world = await makeWorld({ platform, currentPlan: 'plus' });
      await world.$('tuBuyBtn').click();
      assert.ok(world.barOpen('topUpConfirm'));
      await world.scrims.topUp.click();
      assert.ok(!world.barOpen('topUpConfirm'), '按暗掉的地方要收單');
      await world.$('topUpYes').click();
      assert.deepEqual(world.calls.purchase, [], '收單之後確認鍵不能付款');
      world.pick('pro', 'month');
      await world.$('subCta').click();
      await world.scrims.plan.click();
      assert.ok(!world.barOpen('planConfirm'));
      assert.deepEqual(world.calls.purchase, []);
      await world.$('subCta').click();
      await world.$('planYes').click();
      assert.equal(world.calls.purchase.length, 1);
      await world.scrims.plan.click();
      assert.ok(!world.barOpen('planConfirm'));
      assert.equal(world.calls.purchase.length, 1, '付款完成通知上按暗掉的地方不能再買一次');
      checked += 1;
    }

    // 3. 訂閱四個方案：確認欄寫商品、金額、交易方式、扣款週期
    for (const [plan, cyc] of [['plus', 'month'], ['plus', 'year'], ['pro', 'month'], ['pro', 'year']]) {
      const world = await makeWorld({ platform, currentPlan: 'free' });
      const pid = SUB_PRODUCT[`${plan}|${cyc}`];
      world.pick(plan, cyc);
      await world.$('subCta').click();
      assert.deepEqual(world.calls.purchase, [], `${platform}: 按「訂閱」不能直接叫商店`);
      assert.ok(world.barOpen('planConfirm'));
      const text = world.$('planConfirmText').innerHTML;
      assert.ok(text.includes(world.t(plan === 'pro' ? 'subscription.planPro' : 'subscription.planPlus')), '訂閱確認欄缺商品名稱');
      assert.ok(text.includes(PRODUCTS[pid] + world.t(cyc === 'year' ? 'subscription.perYearShort' : 'subscription.perMonthShort')), '訂閱確認欄的金額要是商店價格＋週期');
      assert.ok(method.test(text), '訂閱確認欄缺交易方式');
      assert.ok(
        text.includes(world.t(cyc === 'year' ? 'subscription.confirmRenewYearly' : 'subscription.confirmRenewMonthly', { price: PRODUCTS[pid] })),
        '訂閱確認欄缺扣款週期與自動續訂的宣告',
      );
      if (platform === 'android') assert.ok(!APPLE_WORDING.test(text), 'Android 的訂閱確認欄還在講 Apple');

      await world.$('planNo').click();
      assert.deepEqual(world.calls.purchase, [], `${platform}: 訂閱按取消不能叫商店`);
      assert.ok(!world.barOpen('planConfirm'));
      assert.equal(world.localStorage.getItem('munea.plan'), null, '取消後方案不能變');

      await world.$('subCta').click();
      await world.$('planYes').click();
      assert.deepEqual(world.calls.purchase, [pid], `${platform}: 訂閱按確認要叫商店一次，商品要對`);
      assert.equal(world.localStorage.getItem('munea.plan'), plan);
      // 方案一生效，確認欄不能被「選回目前方案」收掉——要留著講付款完成
      assert.ok(world.barOpen('planConfirm'), '訂閱成功後付款完成通知要留在畫面上');
      const receipt = world.$('planConfirmText').innerHTML;
      assert.ok(receipt.includes(world.t('purchase.receiptTitle')));
      assert.ok(receipt.includes(world.t(cyc === 'year' ? 'purchaseHistory.itemSubscriptionYearly' : 'purchaseHistory.itemSubscriptionMonthly', {
        plan: world.t(plan === 'pro' ? 'subscription.planPro' : 'subscription.planPlus'),
      })));
      assert.ok(receipt.includes(PRODUCTS[pid]) && /20\d\d/.test(receipt));
      assert.deepEqual(world.calls.toasts, []);
      assert.equal(world.state().receiptAt, 'plan');
      world.redraw();
      assert.ok(world.barOpen('planConfirm') && world.$('planConfirmText').innerHTML.includes(world.t('purchase.receiptTitle')),
        '買完後畫面重畫，付款完成通知不能被收掉或改回確認欄');
      await world.$('planYes').click();
      assert.equal(world.calls.purchase.length, 1);
      checked += 1;
    }

    // 4. 商店付款視窗上按取消：沒有交易、沒有付款完成通知，講「已取消」
    {
      const world = await makeWorld({ platform, currentPlan: 'plus' });
      world.setStoreAnswer('cancelled');
      await world.$('tuBuyBtn').click();
      await world.$('topUpYes').click();
      assert.equal(world.calls.purchase.length, 1);
      assert.deepEqual(world.calls.verify, [], '商店那邊取消就不該有東西送去驗');
      assert.deepEqual(world.calls.toasts, [world.t('purchase.cancelled')]);
      assert.ok(!world.$('topUpConfirmText').innerHTML.includes(world.t('purchase.receiptTitle')));
      assert.equal(world.state().receiptAt, null);
      checked += 1;
    }

    // 5. 沒登入：不開確認欄、不叫商店，請他先登入
    {
      const world = await makeWorld({ platform, signedIn: false, currentPlan: 'plus' });
      await world.$('tuBuyBtn').click();
      assert.ok(!world.barOpen('topUpConfirm') && !world.barOpen('planConfirm'));
      world.pick('pro', 'month');
      await world.$('subCta').click();
      await world.$('planYes').click();
      assert.deepEqual(world.calls.purchase, [], '沒登入不能叫商店');
      assert.equal(world.calls.authSheet, 2);
      checked += 1;
    }

    // 6. 商店價格沒載到：不開確認欄（不拿寫死的台幣頂替），也不叫商店
    {
      const world = await makeWorld({ platform, loadProducts: false, currentPlan: 'plus' });
      await world.$('tuBuyBtn').click();
      world.pick('pro', 'month');
      await world.$('subCta').click();
      assert.ok(!world.barOpen('topUpConfirm') && !world.barOpen('planConfirm'), '拿不到商店價格就不開確認欄');
      await world.$('planYes').click();
      await world.$('topUpYes').click();
      assert.deepEqual(world.calls.purchase, []);
      assert.ok(world.calls.toasts.every((text) => text === world.t('purchase.storeUnavailable')));
      checked += 1;
    }

    // 7. 背景到帳（自動續訂、延後付款完成）：不是剛剛按的那一筆，照舊跳提示條、不冒出付款完成通知
    {
      const world = await makeWorld({ platform, currentPlan: 'plus' });
      assert.equal(world.window.__muneaApplyPurchase('net.munea.app.points.500', {}), true);
      assert.equal(world.calls.toasts.length, 1);
      assert.ok(!world.barOpen('topUpConfirm') && !world.barOpen('planConfirm'));
      checked += 1;
    }
  }

  // 8. 確認鍵在沒有東西要確認時不會付款（欄沒開、或已經按過取消）
  {
    const world = await makeWorld({ currentPlan: 'plus' });
    await world.$('planYes').click();
    await world.$('topUpYes').click();
    assert.deepEqual(world.calls.purchase, []);
    checked += 1;
  }

  // 9. 電腦瀏覽器預覽（沒有原生付款外掛）：行為照舊——「買」直接示範加分鐘，不經過確認欄
  {
    const world = await makeWorld({ native: false, currentPlan: 'plus' });
    await world.$('tuBuyBtn').click();
    assert.equal(world.localStorage.getItem('munea.ptsBought'), '300');
    assert.ok(!world.barOpen('topUpConfirm'));
    world.pick('pro', 'month');
    await world.$('subCta').click();
    assert.ok(world.barOpen('planConfirm'), '預覽的訂閱照舊先開確認欄');
    await world.$('planYes').click();
    assert.equal(world.localStorage.getItem('munea.plan'), 'pro');
    assert.ok(!world.barOpen('planConfirm'));
    checked += 1;
  }

  // 10. 安裝版卻沒有付款外掛：老實說買不了，兩個入口都不能在手機上自己加方案、加分鐘
  {
    const world = await makeWorld({ native: false, packaged: true, currentPlan: 'plus' });
    await world.$('tuBuyBtn').click();
    world.pick('pro', 'month');
    await world.$('subCta').click();
    await world.$('planYes').click();
    assert.equal(world.localStorage.getItem('munea.ptsBought'), null, '安裝版沒有付款層不能自己加分鐘');
    assert.equal(world.localStorage.getItem('munea.plan'), 'plus', '安裝版沒有付款層不能自己換方案');
    assert.deepEqual(world.calls.toasts, Array(2).fill(world.t('purchase.storeUnavailable')));
    checked += 1;
  }

  console.log(
    `L3 purchase confirm PASS: ${checked} flows (iPhone + Android) — every buy button opens the confirm bar first, `
    + 'cancel never reaches the store, confirm pays once, receipt shows item/price/time',
  );
})().catch((error) => { console.error(error); process.exit(1); });

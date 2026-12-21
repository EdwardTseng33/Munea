#!/usr/bin/env node
// 同一句話在 iPhone 與 Android 要講不同的事（App Store／Google Play、iPhone 設定／手機設定）。
// 語言檔用「鍵@android」寫 Android 的講法，載入時依平台蓋掉原句。這支守住三件事：
//   1. 機制本身：Android 換、iPhone 與網頁不換，換完之後帶 @ 的鍵都不見。
//   2. 四個語言檔的 Android 講法一樣多、每一句都有對應的原句、佔位符一致。
//   3. Android 實際會看到的句子裡，不再出現 Apple／App Store／iPhone（健康與登入除外，那是另外的功能）。
const assert = require('assert');
const fs = require('fs');
const runtimeApi = require('../web/src/i18n/catalog-runtime.js');

const LOCALES = ['zh-TW', 'en', 'ja', 'es'];
const catalogs = Object.fromEntries(LOCALES.map((locale) => [
  locale,
  JSON.parse(fs.readFileSync(`web/src/i18n/${locale}.json`, 'utf8')),
]));
const manifest = JSON.parse(fs.readFileSync('web/src/i18n/catalog-manifest.json', 'utf8'));

// ── 1. 機制 ────────────────────────────────────────────────────────────────
{
  const sample = { 'zh-TW': { a: 'iPhone', 'a@android': 'Android', 'orphan@android': 'x', b: 'same', 'b@ios': 'ios-only' } };
  const android = runtimeApi.applyPlatformVariants(sample, 'android')['zh-TW'];
  const ios = runtimeApi.applyPlatformVariants(sample, 'ios')['zh-TW'];
  const web = runtimeApi.applyPlatformVariants(sample, null)['zh-TW'];
  assert.deepStrictEqual(android, { a: 'Android', b: 'same' }, 'android: override applied, variants and orphans stripped');
  assert.deepStrictEqual(ios, { a: 'iPhone', b: 'ios-only' });
  assert.deepStrictEqual(web, { a: 'iPhone', b: 'same' }, 'no platform: base text only');
  assert.strictEqual(sample['zh-TW'].a, 'iPhone', 'input catalogs are not mutated');
}

// ── 2. 四個語言檔一致 ──────────────────────────────────────────────────────
const variantKeys = (catalog) => Object.keys(catalog).filter((key) => key.includes('@')).sort();
const reference = variantKeys(catalogs['zh-TW']);
assert.ok(reference.length >= 20, 'expected the Android wording set');
const placeholders = (text) => (text.match(/\{[^}]+\}/g) || []).sort().join(',');
for (const locale of LOCALES) {
  assert.deepStrictEqual(variantKeys(catalogs[locale]), reference, `${locale}: same platform-variant keys as zh-TW`);
  for (const key of reference) {
    const match = /^(.+)@(android|ios)$/.exec(key);
    assert.ok(match, `${locale}: ${key} must end with @android or @ios`);
    const base = catalogs[locale][match[1]];
    assert.strictEqual(typeof base, 'string', `${locale}: ${key} has no base sentence`);
    const value = catalogs[locale][key];
    assert.ok(typeof value === 'string' && value.trim(), `${locale}: ${key} is empty`);
    assert.notStrictEqual(value, base, `${locale}: ${key} is identical to the base sentence`);
    assert.strictEqual(placeholders(value), placeholders(base), `${locale}: ${key} placeholders differ from the base sentence`);
  }
}

// ── 3. Android 看到的句子 ──────────────────────────────────────────────────
{
  const android = runtimeApi.applyPlatformVariants(catalogs, 'android');
  const ios = runtimeApi.applyPlatformVariants(catalogs, 'ios');
  // 健康（Apple 健康是 iPhone 才有的功能）與登入（「使用 Apple 登入」是按鈕名稱）不在這次範圍
  const outOfScope = /^(health\.|status\.|settings\.appleHealth|connect\.|demo\.status\.|activity\.walkAutoNote|auth\.|avatar\.|quiz\.)/;
  const leftovers = [];
  for (const locale of ['zh-TW', 'en', 'ja']) {
    assert.ok(Object.keys(android[locale]).every((key) => !key.includes('@')), `${locale}: variants must be stripped`);
    assert.strictEqual(Object.keys(android[locale]).length, Object.keys(ios[locale]).length, `${locale}: same keys on both platforms`);
    for (const [key, value] of Object.entries(android[locale])) {
      if (outOfScope.test(key)) continue;
      if (/Apple|App Store|iPhone|iOS/.test(value)) leftovers.push(`${locale} ${key}`);
    }
    assert.ok(/App Store/.test(ios[locale]['purchase.storeUnavailable']), `${locale}: iPhone wording unchanged`);
    assert.ok(/Google Play/.test(android[locale]['purchase.storeUnavailable']), `${locale}: Android wording applied`);
  }
  assert.deepStrictEqual(leftovers, [], 'Android users would still read Apple/iPhone wording: ' + leftovers.join('; '));

  // 走真的執行路徑：建出執行期、查一句
  const runtime = runtimeApi.createCatalogRuntime({ manifest, catalogs: android });
  assert.strictEqual(runtime.t('zh-TW', 'subscription.confirmAction'), '前往 Google Play 付款');
  assert.strictEqual(runtime.t('en', 'subscription.confirmAction'), 'Confirm with Google Play');
}

// ── 載入端真的有接上 ───────────────────────────────────────────────────────
{
  const loader = fs.readFileSync('web/src/i18n.js', 'utf8');
  assert.ok(loader.includes('applyPlatformVariants(loadedCatalogs, nativePlatform())'), 'i18n.js must apply the platform wording');
  assert.ok(loader.includes('buildLegacySourceTextIndex(sourceCatalogs)'),
    'hard-coded Chinese is matched against the original sentences, not the platform wording');
  assert.ok(/getPlatform\(\)/.test(loader), 'platform comes from Capacitor');
}

// ── 走 App 真正的載入程式（i18n.js）：模擬 Android、iPhone、網頁各開一次 ──────
const vm = require('vm');
function boot(platform, language) {
  class El {
    constructor() { this.textContent = ''; this.attributes = {}; }
    getAttribute(name) { return this.attributes[name] || null; }
    setAttribute(name, value) { this.attributes[name] = String(value); }
    matches() { return false; }
    querySelectorAll() { return []; }
    querySelector() { return null; }
    contains(node) { return this === node; }
  }
  class Observer { observe() {} disconnect() {} }
  const domLocalizer = require('../web/src/i18n/dom-localizer.js');
  const bindingRuntime = require('../web/src/i18n/app-binding-runtime.js');
  const bindingManifest = JSON.parse(fs.readFileSync('web/src/i18n/app-binding-manifest.json', 'utf8'));
  const window = {
    MUNEA_DEV_CONFIG: { enabled: false },
    MuneaCatalogRuntime: runtimeApi,
    MuneaDomLocalizer: { ...domLocalizer, observe: (root, rt, localeFor, valuesFor) => domLocalizer.observe(root, rt, localeFor, valuesFor, Observer) },
    MuneaAppBindingRuntime: bindingRuntime,
    dispatchEvent() {},
  };
  if (platform) window.Capacitor = { getPlatform: () => platform };
  const document = {
    baseURI: 'https://app.munea.test/',
    currentScript: { src: 'https://app.munea.test/src/i18n.js' },
    documentElement: new El(),
    getElementById: () => null,
    head: { appendChild() { throw new Error('unexpected script injection'); } },
    title: '',
    createElement: () => new El(),
    querySelectorAll: () => [],
  };
  const fetch = async (url) => {
    const name = new URL(url).pathname.split('/').pop();
    if (name === 'catalog-manifest.json') return { ok: true, json: async () => manifest };
    if (name === 'app-binding-manifest.json') return { ok: true, json: async () => bindingManifest };
    const locale = name.replace(/\.json$/, '');
    if (catalogs[locale]) return { ok: true, json: async () => JSON.parse(JSON.stringify(catalogs[locale])) };
    return { ok: false, status: 404, json: async () => ({}) };
  };
  function CustomEvent(type, init) { this.type = type; this.detail = init && init.detail; }
  const context = {
    console: { ...console, warn: () => {} }, CustomEvent, document, fetch,
    navigator: { languages: [language], language }, MutationObserver: Observer, URL, window,
  };
  context.globalThis = context;
  vm.createContext(context);
  vm.runInContext(fs.readFileSync('web/src/i18n.js', 'utf8'), context, { filename: 'i18n.js' });
  return window;
}

(async () => {
  const enabled = new Set(manifest.locales.filter((entry) => entry.runtimeEnabled).map((entry) => entry.locale));
  const cases = [
    ['android', 'zh-TW', '前往 Google Play 付款', '目前無法連接 Google Play，請稍後再試。'],
    ['ios', 'zh-TW', '前往 Apple 付款', '目前無法連接 App Store，請稍後再試。'],
    [null, 'zh-TW', '前往 Apple 付款', '目前無法連接 App Store，請稍後再試。'],
    ['android', 'en', 'Confirm with Google Play', 'Google Play is unavailable right now. Please try again later.'],
    ['android', 'ja', 'Google Playで確認', '現在Google Playに接続できません。しばらくしてからもう一度お試しください。'],
  ];
  for (const [platform, language, confirm, unavailable] of cases) {
    if (!enabled.has(language)) continue;
    const window = boot(platform, language);
    const ready = await window.MuneaI18n.ready;
    assert.strictEqual(ready.fallback, false, `${platform}/${language}: loader must not fall back`);
    assert.strictEqual(window.MuneaI18n.current(), language);
    assert.strictEqual(window.MuneaI18n.t('subscription.confirmAction', null, 'x'), confirm, `${platform}/${language}`);
    assert.strictEqual(window.MuneaI18n.t('purchase.storeUnavailable', null, 'x'), unavailable, `${platform}/${language}`);
    // 帶 @ 的鍵不該被當成一般句子查得到
    assert.strictEqual(window.MuneaI18n.t('subscription.confirmAction@android', null, 'fallback-only'), 'fallback-only');
  }
  // 非中文時，畫面上寫死的中文（照 iPhone 講法寫的）要對得回同一句，再換成 Android 講法
  if (enabled.has('en')) {
    const window = boot('android', 'en');
    await window.MuneaI18n.ready;
    assert.strictEqual(window.MuneaI18n.translateLegacySourceText('前往 App Store 管理訂閱'), 'Manage subscription in Google Play');
  }
  console.log(`i18n platform variants PASS: ${reference.length} Android sentences x ${LOCALES.length} languages; no Apple/iPhone wording left for Android; loader verified for android/ios/web`);
})().catch((error) => { console.error(error); process.exit(1); });

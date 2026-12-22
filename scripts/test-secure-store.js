'use strict';

/*
 * 手機端本機資料加密儲存（資安檢測 4.1.2.3.6）的守門測試。
 *
 * 兩層：
 *  A. 行為：web/src/secure-store.js 在假的 Android／iOS 原生殼底下，localStorage 的讀寫真的都走加密儲存、
 *     舊的明碼資料會搬走並清空、解不開時不退回明碼、瀏覽器預覽完全不受影響。
 *  B. 接線：這支檔是整頁第一支程式；兩邊原生殼用的是 AES-256-GCM、金鑰在 Keychain／Keystore、不進備份、不寫日誌。
 *     原生程式這台機器編不了，這裡只擋「有人把關鍵那幾行改掉」；會不會動由雲端打包與模擬器驗。
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const shimSource = read('web/src/secure-store.js');

function makeRealStorage(initial) {
  const map = new Map(Object.entries(initial || {}));
  class Storage {
    getItem(key) { key = String(key); return map.has(key) ? map.get(key) : null; }
    setItem(key, value) { map.set(String(key), String(value)); }
    removeItem(key) { map.delete(String(key)); }
    clear() { map.clear(); }
    key(index) { const keys = [...map.keys()]; return index < keys.length ? keys[index] : null; }
    get length() { return map.size; }
  }
  return { Storage, instance: new Storage(), map };
}

function boot(windowObject) {
  vm.createContext(windowObject);
  windowObject.window = windowObject;
  vm.runInContext(shimSource, windowObject);
  return windowObject;
}

function makeAndroidNative(files, calls) {
  return {
    load: () => JSON.stringify({ v: 1, ok: true, items: { ...files } }),
    set: (key, value) => { files[key] = value; calls.push(`set ${key}`); },
    remove: (key) => { delete files[key]; calls.push(`remove ${key}`); },
    clear: () => { Object.keys(files).forEach((key) => delete files[key]); calls.push('clear'); },
    purgeLegacy: () => { calls.push('purgeLegacy'); },
  };
}

// ── A1. 瀏覽器預覽（沒有原生殼）：什麼都不動 ─────────────────────────────
{
  const real = makeRealStorage({ 'munea.plan': 'free' });
  const win = boot({ Storage: real.Storage, localStorage: real.instance });
  assert.equal(win.MuneaSecureStore.active, false, 'Without a native shell the shim must stay off');
  assert.equal(win.localStorage, real.instance, 'Browser preview must keep the real localStorage');
  assert.equal(real.map.get('munea.plan'), 'free', 'Browser preview data must not be touched');
}

// ── A2. Android：舊明碼搬走並清空，之後讀寫都走加密儲存 ───────────────────
{
  const real = makeRealStorage({ 'munea.meds': '[{"name":"脈優"}]', 'sb-ref-auth-token': '{"access_token":"x"}' });
  const files = { 'munea.plan': 'plus', 'munea.meds': '[{"name":"加密裡的版本"}]' };
  const calls = [];
  const win = boot({ Storage: real.Storage, localStorage: real.instance, MuneaVaultNative: makeAndroidNative(files, calls) });
  const store = win.localStorage;

  assert.equal(win.MuneaSecureStore.active, true);
  assert.equal(win.MuneaSecureStore.platform, 'android');
  assert.notEqual(store, real.instance, 'App code must get the in-memory stand-in, not the WebView store');
  assert.equal(real.map.size, 0, 'Plaintext left in the WebView store must be cleared after migration');
  assert.equal(win.MuneaSecureStore.migrated, 1, 'Only keys the vault does not already hold are migrated');
  assert.equal(calls.filter((call) => call === 'purgeLegacy').length, 1,
    'After old plaintext is moved, native must be asked once to remove the old WebView database (cleared rows still leave residue on disk)');
  assert.equal(files['sb-ref-auth-token'], '{"access_token":"x"}', 'The login session must move into the vault');
  assert.equal(store.getItem('munea.meds'), '[{"name":"加密裡的版本"}]', 'A value already in the vault wins over stale plaintext');
  assert.equal(store.getItem('munea.plan'), 'plus');
  assert.equal(store.getItem('munea.nope'), null);
  assert.equal(store.length, 3);

  store.setItem('munea.callCount', 7);
  assert.equal(files['munea.callCount'], '7', 'Writes must reach the native vault as strings');
  assert.equal(store.getItem('munea.callCount'), '7');
  store.setItem('munea.callCount', '7');
  assert.equal(calls.filter((call) => call === 'set munea.callCount').length, 1, 'Unchanged values must not be re-encrypted');
  store.removeItem('munea.plan');
  assert.ok(!('munea.plan' in files), 'Removals must reach the native vault');
  assert.equal(store.getItem('munea.plan'), null);
  store.removeItem('munea.neverThere');
  assert.ok(!calls.includes('remove munea.neverThere'), 'Removing a missing key must not call native');

  const listed = [];
  for (let index = 0; index < store.length; index += 1) listed.push(store.key(index));
  assert.deepEqual(listed.sort(), ['munea.callCount', 'munea.meds', 'sb-ref-auth-token'], 'key()/length must enumerate vault keys (account-scope cleanup relies on it)');
  assert.equal(store.key(99), null);

  store.clear();
  assert.equal(store.length, 0);
  assert.deepEqual(Object.keys(files), [], 'clear() must wipe the native vault');
  assert.equal(real.map.size, 0, 'Nothing may ever be written back to the WebView store');
}

// ── A3. iOS：開場資料從注入的變數來，寫入走訊息通道；讀完就把注入的變數拿掉 ─────
{
  const real = makeRealStorage({});
  const sent = [];
  const win = boot({
    Storage: real.Storage,
    localStorage: real.instance,
    __muneaVaultBoot: { v: 1, ok: true, items: { 'munea.personProfile': '{"name":"阿嬤"}', broken: 42 } },
    webkit: { messageHandlers: { muneaVault: { postMessage: (message) => sent.push(message) } } },
  });
  const store = win.localStorage;
  assert.equal(win.MuneaSecureStore.active, true);
  assert.equal(win.MuneaSecureStore.platform, 'ios');
  assert.equal(store.getItem('munea.personProfile'), '{"name":"阿嬤"}');
  assert.equal(store.getItem('broken'), null, 'Non-string boot values must be ignored');
  assert.ok(win.__muneaVaultBoot == null, 'The decrypted boot payload must not stay on window');
  store.setItem('munea.visits', '[]');
  store.removeItem('munea.personProfile');
  assert.deepEqual(JSON.parse(JSON.stringify(sent)), [
    { op: 'set', key: 'munea.visits', value: '[]' },
    { op: 'remove', key: 'munea.personProfile' },
  ], 'A fresh install has no old plaintext, so no purge is requested');
}

// ── A3b. iOS：舊版留下的明碼搬走後，請原生殼移除 WebView 的舊資料庫檔 ─────
{
  const real = makeRealStorage({ 'munea.meds': '[]' });
  const sent = [];
  const win = boot({
    Storage: real.Storage,
    localStorage: real.instance,
    __muneaVaultBoot: { v: 1, ok: true, items: {} },
    webkit: { messageHandlers: { muneaVault: { postMessage: (message) => sent.push(message) } } },
  });
  assert.equal(win.MuneaSecureStore.migrated, 1);
  assert.equal(real.map.size, 0);
  assert.deepEqual(JSON.parse(JSON.stringify(sent)), [
    { op: 'set', key: 'munea.meds', value: '[]' },
    { op: 'purgeLegacy' },
  ]);
}

// ── A4. 原生殼解不開（金鑰讀不到）：只放記憶體，不落地、不退回明碼、不動舊資料 ─────
{
  const real = makeRealStorage({ 'munea.meds': '[1]' });
  const sent = [];
  const win = boot({
    Storage: real.Storage,
    localStorage: real.instance,
    __muneaVaultBoot: { v: 1, ok: false, why: 'keychain-read:-34018' },
    webkit: { messageHandlers: { muneaVault: { postMessage: (message) => sent.push(message) } } },
  });
  const store = win.localStorage;
  assert.equal(win.MuneaSecureStore.degraded, true);
  assert.equal(win.MuneaSecureStore.reason, 'keychain-read:-34018', 'The native reason code must be readable for diagnosis');
  store.setItem('munea.plan', 'pro');
  assert.equal(store.getItem('munea.plan'), 'pro', 'The session must still work from memory');
  assert.equal(sent.length, 0, 'A degraded vault must not be written to');
  assert.deepEqual([...real.map.entries()], [['munea.meds', '[1]']], 'Degraded mode must neither write plaintext nor wipe what is there');
}

// ── A5. WebView 不讓換掉 window.localStorage：改攔 Storage 方法，效果一樣；sessionStorage 不受影響 ─────
{
  const real = makeRealStorage({ 'munea.a': '1' });
  const session = new real.Storage();
  const sessionSet = real.Storage.prototype.setItem;
  const files = {};
  const win = { Storage: real.Storage, sessionStorage: session, MuneaVaultNative: makeAndroidNative(files, []) };
  Object.defineProperty(win, 'localStorage', { configurable: false, get: () => real.instance });
  boot(win);
  const store = win.localStorage;
  assert.equal(win.MuneaSecureStore.active, true);
  assert.equal(store, real.instance, 'This case keeps the same object and intercepts its methods');
  assert.notEqual(real.Storage.prototype.setItem, sessionSet, 'Storage methods must be intercepted');
  assert.equal(store.getItem('munea.a'), '1');
  assert.equal(files['munea.a'], '1', 'Old plaintext must still be migrated');
  store.setItem('munea.b', '2');
  assert.equal(files['munea.b'], '2');
  assert.equal(store.length, 2);
  assert.equal(real.map.size, 0, 'The real WebView store must end up empty');
}

// ── B. 接線與原生端關鍵幾行 ──────────────────────────────────────────────
{
  const html = read('web/index.html');
  const firstScript = html.match(/<script\b[^>]*>/i);
  assert.ok(firstScript && /src="src\/secure-store\.js(\?[^"]*)?"/.test(firstScript[0]),
    'secure-store.js must be the very first <script> on the page so every later localStorage access goes through it');
  assert.ok(html.indexOf(firstScript[0]) < html.indexOf('</head>'), 'secure-store.js must load in <head>');

  const android = read('android/app/src/main/java/net/munea/app/SecureStorePlugin.java');
  for (const needle of ['"AES/GCM/NoPadding"', '"AndroidKeyStore"', '.setKeySize(256)', 'new SecureRandom()', 'getNoBackupFilesDir()', 'new byte[32]', '"MuneaVaultNative"']) {
    assert.ok(android.includes(needle), `Android vault lost ${needle}`);
  }
  assert.ok(!/\bLog\.[deivw]\(|printStackTrace|System\.out/.test(android), 'Android vault must not log');
  const mainActivity = read('android/app/src/main/java/net/munea/app/MainActivity.java');
  assert.ok(mainActivity.indexOf('SecureStorePlugin.purgeLegacyStoreIfPending(this);') > 0
    && mainActivity.indexOf('SecureStorePlugin.purgeLegacyStoreIfPending(this);') < mainActivity.indexOf('super.onCreate(savedInstanceState);'),
    'The old WebView database must be removed before the WebView is created');
  assert.ok(android.includes('"Default/Local Storage"') && android.includes('purgeChecked'),
    'Android purge must target the WebView local-storage folder and run once per process');
  assert.ok(read('android/app/src/main/java/net/munea/app/MainActivity.java').includes('registerPlugin(SecureStorePlugin.class);'),
    'MainActivity must register the vault before the WebView loads');
  assert.ok(read('android/app/proguard-rules.pro').includes('net.munea.app.SecureStorePlugin$Vault'),
    'Keep rule for the JavaScript-facing vault methods is missing');

  const ios = read('ios/App/App/MuneaViewController.swift');
  for (const needle of ['AES.GCM.seal', 'AES.GCM.open', 'SymmetricKey(size: .bits256)', 'kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly',
    'isExcludedFromBackup = true', '.atDocumentStart', 'forMainFrameOnly: true', 'vault.attach(to: webView']) {
    assert.ok(ios.includes(needle), `iOS vault lost ${needle}`);
  }
  assert.ok(!/\bNSLog\(|\bprint\(|os_log|CAPLog/.test(ios), 'iOS vault must not log');
  assert.ok(/case "purgeLegacy":[\s\S]{0,400}ofTypes: \[WKWebsiteDataTypeLocalStorage\]/.test(ios),
    'iOS purge must remove only the WebView local-storage data type');
  // iPhone 寫入後要等這麼久，重新載入才拿得到新資料；App 自己重載的地方都要留兩倍以上的時間，
  // 不然剛存的東西像沒存過（2026-12-23：按了同意、重載後同意畫面又跳一次）
  const settle = /private func scheduleBootRefresh\(\)[\s\S]*?asyncAfter\(deadline: \.now\(\) \+ ([\d.]+)\)/.exec(ios);
  assert.ok(settle, 'iOS vault lost its delayed boot refresh');
  const appSource = read('web/src/app.js');
  const reloads = [...appSource.matchAll(/setTimeout\(\(\) => (?:\{ )?(?:window\.)?location\.reload\(\);?(?: \})?, (\d+)\)/g)].map(m => Number(m[1]));
  assert.strictEqual(reloads.length, (appSource.match(/location\.reload\(/g) || []).length, 'every location.reload() in app.js must wait for the iOS vault');
  assert.ok(reloads.length >= 2 && reloads.every(ms => ms >= Number(settle[1]) * 1000 * 2), `reload too early for the iOS vault: ${reloads}`);
}

console.log('Secure store PASS: browser untouched, Android/iOS routing, plaintext migration, degraded mode stays in memory, native AES-256-GCM wiring');

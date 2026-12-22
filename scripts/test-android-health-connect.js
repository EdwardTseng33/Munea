#!/usr/bin/env node
/* Android 健康資料（Google 的「健康資料同步」）守門 · 2026-12-22
 * 真的讀不讀得到由雲端模擬器驗（scripts/android-health-smoke.sh）；這支守住不該悄悄變的事：
 *   1. 只要五項讀取權限——多要一項，商店申報與隱私說明就不是真的
 *   2. 方法名稱跟 iPhone 那支一樣，網頁層兩邊共用
 *   3. 系統問「拿資料做什麼」的入口在，沒有它就不能申請權限
 *   4. Android 9 以下不登記外掛
 *   5. 使用者在授權畫面不允許時，不可以立「已連接」的記號；要另外裝的手機，直接帶去裝
 */
const assert = require('assert');
const fs = require('fs');
const vm = require('vm');
const read = (p) => fs.readFileSync(p, 'utf8');

const manifest = read('android/app/src/main/AndroidManifest.xml').replace(/<!--[\s\S]*?-->/g, '');
assert.deepStrictEqual(
  [...manifest.matchAll(/android\.permission\.health\.[A-Z_]+/g)].map((m) => m[0].split('.').pop()).sort(),
  ['READ_BLOOD_PRESSURE', 'READ_HEART_RATE', 'READ_OXYGEN_SATURATION', 'READ_SLEEP', 'READ_STEPS'],
  '健康權限只能是這五項讀取；要增減，商店的健康資料申報與隱私說明要一起改',
);
assert.match(manifest, /androidx\.health\.ACTION_SHOW_PERMISSIONS_RATIONALE/, '缺少 Android 13 以前的隱私說明入口');
assert.match(manifest, /START_VIEW_PERMISSION_USAGE[\s\S]*?VIEW_PERMISSION_USAGE[\s\S]*?HEALTH_PERMISSIONS/, '缺少 Android 14 以後的隱私說明入口');

const swift = read('ios/App/App/HealthPlugin.swift');
const kotlin = read('android/app/src/main/java/net/munea/app/HealthPlugin.kt');
const iosMethods = [...swift.matchAll(/CAPPluginMethod\(name: "(\w+)"/g)].map((m) => m[1]).sort();
const androidMethods = [...kotlin.matchAll(/@PluginMethod\s+fun (\w+)/g)].map((m) => m[1]).sort();
assert.ok(iosMethods.length >= 5, 'iPhone 外掛的方法讀不出來，守門規則要跟著改');
assert.deepStrictEqual(androidMethods, iosMethods, '兩邊外掛的方法要一樣，網頁層才能共用');
assert.match(kotlin, /@CapacitorPlugin\(name = "Health"\)/);
for (const field of ['steps', 'hr', 'spo2', 'bpSys', 'bpDia', 'sleepHours', 'fields', 'errors', 'readAt']) {
  assert.ok(kotlin.includes(`"${field}"`), `Android 外掛少了 iPhone 有的欄位：${field}`);
}
assert.match(read('android/app/src/main/java/net/munea/app/MainActivity.java'),
  /SDK_INT >= Build\.VERSION_CODES\.P\) \{\s*registerPlugin\(HealthPlugin\.class\);/, 'Android 9 以下不可以登記健康外掛');

async function connectWith(reply) {
  const store = new Map();
  let opened = 0;
  const node = () => ({ hidden: false, textContent: '', dataset: {}, classList: { add() {}, remove() {}, toggle() {} }, setAttribute() {}, addEventListener() {}, appendChild() {} });
  const els = {};
  const w = {
    Capacitor: { isNativePlatform: () => true, Plugins: { Health: {
      requestAuthorization: async () => reply,
      getSummary: async () => ({ available: true, fields: [], errors: [] }),
      openHealthApp: async () => { opened += 1; return { opened: true }; },
    } } },
    addEventListener() {}, dispatchEvent() {},
  };
  const context = {
    window: w, setTimeout: () => 0, clearTimeout() {}, CustomEvent: function () {},
    localStorage: { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) },
    document: { getElementById: (id) => (els[id] = els[id] || node()), addEventListener() {}, createElement: node, visibilityState: 'visible' },
  };
  vm.createContext(context);
  vm.runInContext(read('web/src/health.js'), context);
  const result = await w.MuneaHealth.connect();
  return { result, connected: w.MuneaHealth.connected(), opened };
}

(async () => {
  const denied = await connectWith({ available: true, granted: false });
  assert.strictEqual(denied.result.ok, false);
  assert.strictEqual(denied.result.reason, 'denied');
  assert.strictEqual(denied.connected, false, '使用者不允許，就不可以記成已連接');

  const install = await connectWith({ available: false, reason: 'install' });
  assert.strictEqual(install.result.reason, 'install');
  assert.strictEqual(install.opened, 1, '手機還沒裝「健康資料同步」時，要直接帶去裝');
  assert.strictEqual(install.connected, false);

  const allowed = await connectWith({ available: true, granted: true });
  assert.strictEqual(allowed.result.ok, true);
  assert.strictEqual(allowed.connected, true);
  console.log('Android 健康資料守門：通過（五項唯讀、方法與 iPhone 一致、不允許不算已連接）');
})().catch((error) => { console.error(error); process.exit(1); });

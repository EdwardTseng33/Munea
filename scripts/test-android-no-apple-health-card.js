#!/usr/bin/env node
/* Android 狀態頁不可以叫人「接上 Apple 健康」（2026-12-22）
 *
 * 查到的事：Android 版沒有任何健康資料串接，狀態頁卻出現「接上 Apple 健康，血壓、心率…全部自動同步」與「去連接」，
 * 點了也接不上；沒資料時趨勢圖也寫「接上 Apple 健康後，這裡會長出你的趨勢」。資安檢測的人用 Android 測會看到。
 * 這支把畫面檔裡真的那段 MMDEV 拿出來跑：Android 卡片要藏、趨勢不提 Apple；iPhone 照舊。
 */
const assert = require('assert');
const fs = require('fs');
const vm = require('vm');

const html = fs.readFileSync('web/index.html', 'utf8');
const start = html.indexOf('window.MMDEV = function(){');
assert.ok(start > 0, '畫面檔找不到 window.MMDEV');
const end = html.indexOf('\n};', start);
const source = html.slice(start, end + 3);

function run(platform, opts = {}) {
  const els = {};
  const el = (id) => (els[id] = els[id] || { id, textContent: '', innerHTML: '', hidden: false, classList: { toggle() {} } });
  const window = {
    MuneaHealth: opts.health || null,
    muneaUiT: (key, fallback) => fallback,
    MMJUDGE: () => {},
    Capacitor: platform ? { getPlatform: () => platform } : undefined,
  };
  const context = {
    window,
    document: { getElementById: (id) => el(id) },
    localStorage: { getItem: () => (opts.devicesOn ? '1' : null) },
  };
  vm.createContext(context);
  vm.runInContext(source, context);
  window.MMDEV();
  return els;
}

const android = run('android');
assert.strictEqual(android.stConnectCard.hidden, true, 'Android 不可以出現「接上 Apple 健康」卡');
for (const k of ['sleepTrendChart', 'actChart']) {
  assert.ok(!/Apple/.test(android[k].innerHTML), `Android 的 ${k} 不可以提 Apple 健康（現在是：${android[k].innerHTML}）`);
}

const ios = run('ios');
assert.strictEqual(ios.stConnectCard.hidden, false, 'iPhone 沒接健康資料時，連線卡要照舊出現');
assert.ok(/Apple 健康/.test(ios.stConnectMsg.textContent), 'iPhone 連線卡照舊叫人接 Apple 健康');

// 以前在安卓按過「連接」會留下「已連接」的假記號，不可以因此說讀得到資料
const stale = run('android', { devicesOn: true });
assert.strictEqual(stale.stConnectCard.hidden, true);
assert.ok(/讀到資料後/.test(stale.sleepTrendChart.innerHTML), '安卓的舊假記號不可以當成已經讀到資料');

// 之後安卓裝上健康外掛，卡片要自己回來
const states = (v) => ({ bp: v, hr: v, spo2: v, sleep: v, steps: v });
const ready = run('android', { health: { available: () => true, metricStates: () => states('off') } });
assert.strictEqual(ready.stConnectCard.hidden, false, '安卓有健康外掛時，連線卡要出現');

const web = run(undefined);
assert.strictEqual(web.stConnectCard.hidden, false, '網頁預覽維持原本的示範');

// 設定頁那一列與「連接」鍵：App 裡沒有健康外掛時，不出現、也不可以假裝連上
const health = fs.readFileSync('web/src/health.js', 'utf8');
function settingsRowHidden(capacitor) {
  const els = {};
  const node = () => ({
    hidden: false, textContent: '', dataset: {}, classList: { add() {}, remove() {}, toggle() {} },
    setAttribute() {}, addEventListener() {}, appendChild() {},
  });
  const w = { Capacitor: capacitor, addEventListener() {}, dispatchEvent() {} };
  const context = {
    window: w,
    setTimeout: () => 0,
    clearTimeout() {},
    CustomEvent: function () {},
    document: {
      getElementById: (id) => (els[id] = els[id] || node()),
      addEventListener() {},
      createElement: node,
      visibilityState: 'visible',
    },
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
  };
  vm.createContext(context);
  vm.runInContext(health, context);
  w.MuneaHealth.renderConnectionState();
  return els.setDevices ? els.setDevices.hidden : false;
}
assert.strictEqual(settingsRowHidden({ isNativePlatform: () => true, Plugins: {} }), true, 'App 裡沒有健康外掛，設定頁那一列要收起來');
assert.strictEqual(settingsRowHidden({ isNativePlatform: () => true, Plugins: { Health: {} } }), false, '有外掛（iPhone）照舊出現');
assert.strictEqual(settingsRowHidden(undefined), false, '網頁預覽照舊出現');

const app = fs.readFileSync('web/src/app.js', 'utf8');
const from = app.indexOf("$$('#connect .cn-btn')");
assert.ok(from > 0, 'app.js 找不到連接鍵的程式');
const handler = app.slice(from, app.indexOf("munea.devicesOn', '1'", from));
const guard = handler.indexOf('MuneaHealth.isNative()');
assert.ok(guard > 0 && guard < handler.indexOf("b.classList.toggle('done')"), '示範用的「✓ 已連接」不可以在 App 裡執行');

console.log('Android 不出現 Apple 健康卡：通過（iPhone、網頁預覽照舊）');

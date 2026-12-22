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

function run(platform) {
  const els = {};
  const el = (id) => (els[id] = els[id] || { id, textContent: '', innerHTML: '', hidden: false, classList: { toggle() {} } });
  const window = {
    MuneaHealth: null,
    muneaUiT: (key, fallback) => fallback,
    MMJUDGE: () => {},
    Capacitor: platform ? { getPlatform: () => platform } : undefined,
  };
  const context = {
    window,
    document: { getElementById: (id) => el(id) },
    localStorage: { getItem: () => null },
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

const web = run(undefined);
assert.strictEqual(web.stConnectCard.hidden, false, '網頁預覽維持原本的示範');

console.log('Android 不出現 Apple 健康卡：通過（iPhone、網頁預覽照舊）');

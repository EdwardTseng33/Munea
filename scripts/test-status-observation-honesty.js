#!/usr/bin/env node
/* 狀態頁講「有沒有讀到你的健康資料」，每一種狀況都要是真話
 *
 * 2026-11-17 的事故：沒接健康裝置時，上面說「剛剛幫你看過數據」、下一句卻是「還沒接上健康裝置」。
 * 2026-12-20 新設計：「○○的觀察」卡退場，真話改由兩個地方講——
 *   - 最下面那張連線卡（#stConnectCard／#stConnectMsg）：沒連、連了讀不到、只讀到一部分，三種說法；
 *   - 每一格自己（#bpSub…）：已經連上、只是這一項沒讀到，就在那一格照實說。
 *
 * 規矩：
 *   - 五項都讀到，連線卡才可以收起來；少一項都要出現；
 *   - 三種說法不可以互相沿用（只讀到一部分卻說「讀不到資料」也是假的）；
 *   - 沒讀到的那一項：數字是「—」、沒有單位、判斷標籤一定收掉；
 *   - 讀到的那一項：這段程式一個字都不可以動它。
 *
 * 做法：把 index.html 裡的 MMJUDGE／MMDEV 抽出來，在沙盒裡用六種狀態真的跑一次。
 * 跑法：node scripts/test-status-observation-honesty.js
 */
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const html = fs.readFileSync(path.join(__dirname, '..', 'web', 'index.html'), 'utf8');

assert(/<button\b[^>]*\bid="stConnectCard"[^>]*\bhidden\b|<button\b[^>]*\bhidden\b[^>]*\bid="stConnectCard"/.test(html),
  '連線卡 #stConnectCard 預設要藏著：要等程式看過真的讀到什麼，才決定要不要出現');
assert(!/剛剛幫你看過數據/.test(html), '「剛剛幫你看過數據」不可以再寫回畫面檔——沒資料時它就是假話');

const start = html.indexOf('window.MMJUDGE = function(');
assert(start >= 0, '找不到 window.MMJUDGE');
const end = html.indexOf('</script>', start);
const source = html.slice(start, end);
assert(source.includes('window.MMDEV = function(){'), '找不到 window.MMDEV');

const KEYS = ['bp', 'hr', 'spo2', 'sleep', 'steps'];

function run({ states, devicesOn = false }) {
  const elements = new Map();
  const element = id => {
    if (!elements.has(id)) {
      const classes = new Set();
      elements.set(id, {
        id, style: {}, textContent: '', innerHTML: '', hidden: false, offsetParent: null,
        classList: { toggle: (name, on) => (on ? classes.add(name) : classes.delete(name)), contains: name => classes.has(name) },
      });
    }
    return elements.get(id);
  };
  // 進場前畫面上已經有字：讀到的不可以被動到、沒讀到的一定要被收掉
  KEYS.forEach((key) => {
    element(`${key}Num`).textContent = '88';
    element(`${key}Unit`).textContent = '單位';
    element(`${key}Chip`).textContent = '穩定';
    element(`${key}Sub`).textContent = '';
    element(`${key}Bars`).innerHTML = '<div class="st-bars"></div>';
  });
  const sandbox = {
    window: {
      muneaUiT: (key, fallback) => fallback,
      MuneaHealth: states ? { available: () => true, metricStates: () => states } : null,
    },
    document: { getElementById: id => element(id) },
    localStorage: { getItem: key => (key === 'munea.devicesOn' && devicesOn ? '1' : null) },
  };
  vm.createContext(sandbox);
  vm.runInContext(`${source}\nwindow.MMDEV();`, sandbox);
  const tile = key => ({
    num: element(`${key}Num`).textContent,
    unit: element(`${key}Unit`).textContent,
    sub: element(`${key}Sub`).textContent,
    chipHidden: element(`${key}Chip`).hidden,
    chip: element(`${key}Chip`).textContent,
    bars: element(`${key}Bars`).innerHTML,
  });
  return {
    cardShown: !element('stConnectCard').hidden,
    message: element('stConnectMsg').textContent,
    tiles: Object.fromEntries(KEYS.map(key => [key, tile(key)])),
  };
}

const all = value => Object.fromEntries(KEYS.map(key => [key, value]));
function assertEmptyTile(tile, name, sub) {
  assert.strictEqual(tile.num, '—', `${name}：沒讀到的項目還留著數字`);
  assert.strictEqual(tile.unit, '', `${name}：沒讀到的項目還留著單位`);
  assert.strictEqual(tile.chip, '', `${name}：沒讀到的項目還寫著「穩定／正常」`);
  assert.strictEqual(tile.chipHidden, true, `${name}：沒讀到的項目，判斷標籤沒有收掉`);
  assert.strictEqual(tile.bars, '', `${name}：沒讀到的項目還畫著柱子`);
  assert.strictEqual(tile.sub, sub, `${name}：那一格底下的話不對`);
}
function assertUntouched(tile, name) {
  assert.deepStrictEqual(
    [tile.num, tile.unit, tile.chip, tile.sub, tile.bars],
    ['88', '單位', '穩定', '', '<div class="st-bars"></div>'],
    `${name}：讀到的項目被改掉了`,
  );
}

// 1) 真機、還沒連 Apple 健康：連線卡出現、請他接上；不逐格重複抱怨
let result = run({ states: all('off') });
assert(result.cardShown, '沒接健康裝置時連線卡沒有出現');
assert(result.message.includes('接上 Apple 健康'), '沒接健康裝置時應該請他接上');
assert(!result.message.includes('已經連上'), '沒接健康裝置卻說已經連上');
KEYS.forEach(key => assertEmptyTile(result.tiles[key], `沒連・${key}`, ''));

// 2) 真機、連了但一項都讀不到
result = run({ states: all('empty') });
assert(result.cardShown, '連了但一項都讀不到時連線卡沒有出現');
assert(result.message.includes('已經連上') && result.message.includes('還讀不到資料'), '連了但讀不到時應該照實說讀不到');
KEYS.forEach(key => assertEmptyTile(result.tiles[key], `連了讀不到・${key}`, '還沒讀到這一項'));

// 3) 真機、只讀到一項
result = run({ states: Object.assign(all('empty'), { hr: 'ok' }) });
assert(result.cardShown, '只讀到一部分時連線卡沒有出現');
assert(!result.message.includes('還讀不到資料'), '只讀到一部分卻說「讀不到資料」＝假話');
assert(result.message.includes('還沒讀到的我也標了出來'), '只讀到一部分時應該照實說還有幾項沒讀到');
assertUntouched(result.tiles.hr, '只讀到心率');
KEYS.filter(key => key !== 'hr').forEach(key => assertEmptyTile(result.tiles[key], `只讀到心率・${key}`, '還沒讀到這一項'));

// 4) 真機、五項都讀到了：連線卡收起來、每一格都不動
result = run({ states: all('ok') });
assert(!result.cardShown, '五項都讀到了，連線卡還掛在畫面上');
assert.strictEqual(result.message, '', '五項都讀到了，連線卡還留著舊的話');
KEYS.forEach(key => assertUntouched(result.tiles[key], `都讀到・${key}`));

// 5) 網頁預覽（沒有原生外掛）：沒按過連接＝沒連；按過＝示範有資料
result = run({ states: null, devicesOn: false });
assert(result.cardShown && result.message.includes('接上 Apple 健康'), '網頁預覽沒接裝置時應該請他接上');
assert(!run({ states: null, devicesOn: true }).cardShown, '網頁預覽示範有資料時連線卡應該收起來');

console.log('Status honesty OK: 沒連／連了讀不到／只讀到一部分／全讀到／網頁預覽兩種（共 6 種狀態實跑），連線卡與每一格都是真話');

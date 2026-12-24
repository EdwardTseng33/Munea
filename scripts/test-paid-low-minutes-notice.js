'use strict';
// 付費的人分鐘快用完時，一定要有人看得到的預告（2026-12-15）。
// 病根：預告原本只寫進字幕框，而字幕預設是關的——等於沒預告就被切斷。
// 這支把 callBudgetTick 從 app.js 取出來實跑，鎖住四件事：
//   1. 字幕關著，剩 15 分鐘也看得到提示（走畫面上那條提示）
//   2. 最後一分鐘再提示一次，並悄悄請她自然收尾（跟免費體驗同一個做法）
//   3. 每種提示一通只出現一次，不洗版
//   4. 免費體驗不走這條（它有自己的倒數），分鐘歸零照舊收線
const assert = require('assert');
const fs = require('fs');
const vm = require('vm');

const app = fs.readFileSync('web/src/app.js', 'utf8');
const body = app.match(/function callBudgetTick\(\) \{[\s\S]*?\n\}/)?.[0];
assert(body, 'callBudgetTick must exist in web/src/app.js');

function makeWorld({ free = false, remaining = 100, captionsOn = false, wsOpen = true } = {}) {
  const log = { toasts: [], captions: [], whispers: [], out: 0 };
  const sandbox = {
    window: { MMPLAN: { isFree: () => free } },
    Intl,
    JSON,
    Math,
    muneaLocale: () => 'zh-TW',
    muneaT: (key, fallback, vars) => String(fallback).replace(/\{(\w+)\}/g, (_, k) => (vars && k in vars ? vars[k] : '')),
    ptsLeft: () => sandbox.__remaining,
    setCaption: (text) => { if (captionsOn) log.captions.push(text); },
    toast: (text) => { log.toasts.push(text); },
    LiveVoice: { on: true, ws: { readyState: wsOpen ? 1 : 3, send: (raw) => log.whispers.push(JSON.parse(raw)) } },
    __muneaPointsOut: () => { log.out += 1; },
    __remaining: remaining,
  };
  vm.createContext(sandbox);
  vm.runInContext(
    'var _callBudget = null, _callSec = 0, _lowWarned = false, _zeroSaid = false, _freeWarned = false, _lastMinuteWarned = false;\n'
      + body + '\nthis.tickAt = function (sec) { _callSec = sec; callBudgetTick(); };',
    sandbox,
  );
  return { tickAt: sandbox.tickAt, log };
}

// 1. 字幕關著，剩 15 分鐘 → 畫面提示出現一次；還沒到最後一分鐘，不打擾她
{
  const { tickAt, log } = makeWorld({ remaining: 15, captionsOn: false });
  tickAt(0); tickAt(1); tickAt(30);
  assert.equal(log.toasts.length, 1, '字幕關著也要看得到「快用完了」');
  assert(log.toasts[0].includes('15'), '提示要講還能聊幾分鐘');
  assert.equal(log.captions.length, 0);
  assert.equal(log.whispers.length, 0, '還有 15 分鐘時不該請她收尾');
}

// 字幕開著 → 也只用提示條講一次（字幕現在就在大字的位置，兩邊都寫會同一句話出現兩次）
{
  const { tickAt, log } = makeWorld({ remaining: 15, captionsOn: true });
  tickAt(0);
  assert.equal(log.captions.length, 0);
  assert.equal(log.toasts.length, 1);
}

// 2＋3. 一路講到剩最後一分鐘 → 再提示一次＋悄悄請她收尾，各只一次；歸零才收線
{
  const { tickAt, log } = makeWorld({ remaining: 15 });
  for (let sec = 0; sec <= 14 * 60 + 59; sec += 1) tickAt(sec);
  assert.equal(log.toasts.length, 2, '15 分鐘一次、最後一分鐘一次，總共兩次');
  assert(log.toasts[1].includes('1'), '最後一分鐘的提示要講 1 分鐘');
  assert.equal(log.whispers.length, 1, '最後一分鐘只請她收尾一次');
  assert.equal(log.whispers[0].type, 'text');
  assert(log.whispers[0].text.includes('不要唸出這段'), '收尾提醒不能被唸出來');
  assert.equal(log.out, 0, '還沒歸零不能收線');
  tickAt(15 * 60);
  assert.equal(log.out, 1, '分鐘歸零照舊收線並跳補充分鐘');
  tickAt(15 * 60 + 1);
  assert.equal(log.out, 1, '收線只做一次');
}

// 一開始就只剩 1 分鐘 → 只提示一次（不要兩條提示疊在一起），並請她收尾
{
  const { tickAt, log } = makeWorld({ remaining: 1 });
  tickAt(0); tickAt(1);
  assert.equal(log.toasts.length, 1);
  assert.equal(log.whispers.length, 1);
}

// 通話線已經斷了 → 提示照出，不因為送不出悄悄話而壞掉
{
  const { tickAt, log } = makeWorld({ remaining: 1, wsOpen: false });
  tickAt(0);
  assert.equal(log.toasts.length, 1);
  assert.equal(log.whispers.length, 0);
}

// 分鐘還很多 → 什麼都不出現
{
  const { tickAt, log } = makeWorld({ remaining: 100 });
  tickAt(0); tickAt(600);
  assert.equal(log.toasts.length + log.whispers.length + log.out, 0);
}

// 4. 免費體驗不走這條
{
  const { tickAt, log } = makeWorld({ free: true, remaining: 0 });
  tickAt(0);
  assert.equal(log.toasts.length + log.whispers.length + log.out, 0);
}

// 每通開始前旗標要歸零，不然第二通就不提示了
assert(
  /function stopCallTimer\(\) \{[\s\S]*?_lastMinuteWarned = false;/.test(app),
  'stopCallTimer must reset the last-minute flag for the next call',
);

console.log('Paid low-minutes notice PASS：字幕關著也看得到預告、最後一分鐘請她收尾、每種提示一通一次、免費體驗不受影響');

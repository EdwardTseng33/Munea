'use strict';
// 家人圈人數規則（Edward 2026-07-31 拍板、12-30 再確認）：連本人 2 人免費，第 3 個人起才要付費方案。
// 這支看 App 的文字不講反，也看邀請碼用掉之後會換新的。主機那一邊由 engine/test_family_invitation_access.py 看。
const assert = require('assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const read = (file) => fs.readFileSync(path.resolve(__dirname, '..', file), 'utf8').replace(/\r\n/g, '\n');
const app = read('web/src/app.js');
const page = read('web/index.html');
const text = Object.fromEntries(['zh-TW', 'en', 'ja', 'es'].map((lang) => [lang, JSON.parse(read(`web/src/i18n/${lang}.json`))]));

assert.match(app, /const CIRCLE_LIMITS = \{ free: 2, plus: 4, pro: 12 \};/);
for (const [lang, copy] of Object.entries(text)) {
  for (const key of ['paywall.familyInviteBody', 'familyCircle.failPlan']) {
    assert.match(copy[key], /2/, `${lang} ${key}: must say two people are free`);
  }
  assert.ok(!Object.keys(copy).some((key) => key.startsWith('paywall.joinCircle')), `${lang}: joining is free, so there is no upgrade prompt for it`);
}
assert.ok(!page.includes("'join-circle':{"), 'Joining a circle must not open an upgrade prompt');
for (const key of ['paywall.familyInviteTitle', 'paywall.familyInviteBody']) {
  assert.ok(page.includes(`'${key}','${text['zh-TW'][key]}'`), `${key}: the built-in Chinese must match the language file`);
}

// 邀請碼：一組只能加入一位。沒人加入就沿用同一組；有人加入（或退出）之後要拿新的。
const start = app.indexOf('  async function ensureCloudInvite() {');
const end = app.indexOf('  // 雲端拒絕理由', start);
assert.ok(start > 0 && end > start);
(async () => {
  const disk = {}; let made = 0; let circle = [{ self: true, name: 'A' }];
  const ctx = {
    localStorage: { getItem: (k) => (k in disk ? disk[k] : null), setItem: (k, v) => { disk[k] = String(v); } },
    loadCircle: () => circle, brainPost: async () => ({ ok: true, invitation: { shortCode: String(100000 + made++) } }),
  };
  const get = () => vm.runInNewContext(`${app.slice(start, end)}\nensureCloudInvite();`, ctx);
  const first = (await get()).code;
  circle = [{ self: true, name: 'A2' }];
  assert.equal((await get()).code, first, 'Nobody joined yet: keep the same code');
  circle.push({ name: 'B', personId: 'p-b' });
  const second = (await get()).code;
  assert.notEqual(second, first, 'B used the first code: the next relative needs a new one');
  circle = [circle[1], circle[0]];
  assert.equal((await get()).code, second, 'Order of names does not matter');
  circle = [{ self: true, name: 'A' }];
  assert.notEqual((await get()).code, second, 'B left: do not hand out a code from before');
  console.log('Free family circle of two: ALL PASS');
})().catch((error) => { console.error(error); process.exitCode = 1; });

'use strict';
// 2026-12-02：正式線查到還沒登入的用戶一直打要登入的後端路由（11/28 一人 13 分鐘被擋 40 多次）。
// 守門：App 裡每一個直接 fetch(brainURL(...)) 的地方，送出前都要先過 brainRequestWouldBeRejected。
const assert = require('assert');
const fs = require('fs');

const src = fs.readFileSync('web/src/app.js', 'utf8');
const lines = src.split(/\r?\n/);

assert(/function brainRequestWouldBeRejected\(path, headers\)/.test(src), 'brainRequestWouldBeRejected must exist');
assert(/BRAIN_GUEST_PATHS = new Set\(\['\/auth-status', '\/account-bootstrap'\]\)/.test(src),
  'Guest-allowed paths must match engine/server.py PUBLIC_POST_PATHS used by the App');
assert(/if \(headers && headers\.Authorization\) return false;/.test(src),
  'A request carrying a sign-in credential must never be skipped');

const server = fs.readFileSync('engine/server.py', 'utf8');
const publicBlock = server.match(/PUBLIC_POST_PATHS = \{([\s\S]*?)\}/);
assert(publicBlock, 'PUBLIC_POST_PATHS must stay discoverable');
for (const p of ['/auth-status', '/account-bootstrap']) {
  assert(publicBlock[1].includes(`"${p}"`), `${p} must still be public on the server`);
}

let checked = 0;
lines.forEach((line, i) => {
  if (!line.includes('fetch(brainURL(')) return;
  checked += 1;
  const window = lines.slice(Math.max(0, i - 4), i + 1).join('\n');
  assert(window.includes('brainRequestWouldBeRejected('),
    `web/src/app.js:${i + 1} calls the brain without the signed-out guard`);
});
// 家人狀態的存與讀 2026-12-24 起共用同一個出口（familyStatePost），所以是 5 處
assert(checked >= 5, `expected at least 5 guarded brain calls, saw ${checked}`);
console.log(`PASS: signed-out users skip auth-only brain calls (${checked} call sites guarded)`);

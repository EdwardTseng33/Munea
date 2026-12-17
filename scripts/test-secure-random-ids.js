#!/usr/bin/env node
/* 守門：識別碼、抽獎這些會被拿來判斷身分或公平性的亂數，一律走 Web Crypto（安全亂數），不准回到 Math.random。
   資安檢測（行動應用 App 基本資安檢測基準 V4.0，L3）會看亂數來源；動畫、表情、隨機挑題這類不涉安全的不在此限。（2026-12-17） */
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const crypto = require('crypto');

const root = path.join(__dirname, '..');
const app = fs.readFileSync(path.join(root, 'web/src/app.js'), 'utf8');
const diag = fs.readFileSync(path.join(root, 'web/src/voice-call-diagnostics.js'), 'utf8');
const failures = [];
function check(ok, message) { if (!ok) failures.push(message); }

// 1) 這些地方不准出現 Math.random
const guarded = [
  [/function makeSessionId[\s\S]{0,200}?\n\}/, 'makeSessionId（通話與聊天的連線編號）'],
  [/function muneaDeviceId[\s\S]{0,400}?\n\}/, 'muneaDeviceId（裝置識別碼）'],
  [/function drawWinnersFrom[\s\S]{0,600}?\n  \}/, 'drawWinnersFrom（抽獎洗牌）'],
  [/function pickPrizeNow[\s\S]{0,400}?\n    \}/, 'pickPrizeNow（抽獎）'],
];
for (const [re, label] of guarded) {
  const m = app.match(re);
  check(!!m, `找不到 ${label}，守門規則要跟著改`);
  if (m) check(!/Math\.random/.test(m[0]), `${label} 又用回 Math.random`);
}
for (const marker of ["event_id: 'app-dispose-", "event_id: 'app-heartbeat-", "event_id: 'app-release-", "id: 'q_'", "('call-' + Date.now()"]) {
  const lines = app.split('\n').filter((l) => l.includes(marker));
  check(lines.length > 0, `找不到 ${marker}，守門規則要跟著改`);
  lines.forEach((l) => check(!/Math\.random/.test(l), `${marker} 那一行又用回 Math.random`));
}
check(!/Math\.random/.test((diag.match(/function makeId\(\)[\s\S]*?\n  \}/) || [''])[0]), '語音診斷 makeId 又用回 Math.random');

// 2) 兩個小工具在有 Web Crypto 的環境下真的會用 getRandomValues，輸出長度與範圍正確
function extract(name) {
  const m = app.match(new RegExp('function ' + name + '\\([\\s\\S]*?\\n\\}'));
  check(!!m, '找不到 ' + name);
  return m ? m[0] : '';
}
let calls = 0;
const sandbox = {
  window: { crypto: { getRandomValues: (a) => { calls += 1; return crypto.webcrypto.getRandomValues(a); } } },
  Math, Date, Uint8Array, Uint32Array, Array,
};
vm.createContext(sandbox);
vm.runInContext(extract('secureRandomHex') + '\n' + extract('secureRandomInt') + '\n' + extract('makeSessionId') + '\nthis.h=secureRandomHex;this.i=secureRandomInt;this.s=makeSessionId;', sandbox);
const hex = sandbox.h(8);
check(/^[0-9a-f]{16}$/.test(hex), 'secureRandomHex(8) 應該是 16 個十六進位字元，拿到 ' + hex);
check(calls > 0, 'secureRandomHex 沒有呼叫 crypto.getRandomValues');
check(/^voice_\d+_[0-9a-f]{8}$/.test(sandbox.s('voice')), 'makeSessionId 格式不對：' + sandbox.s('voice'));
const seen = new Set();
for (let k = 0; k < 2000; k += 1) { const v = sandbox.i(7); check(v >= 0 && v < 7 && Number.isInteger(v), 'secureRandomInt(7) 超出範圍：' + v); seen.add(v); }
check(seen.size === 7, 'secureRandomInt(7) 跑 2000 次沒有涵蓋 0–6');
check(sandbox.i(1) === 0 && sandbox.i(0) === 0, 'secureRandomInt 對 0、1 應回 0');

if (failures.length) {
  console.error('安全亂數守門沒過：\n - ' + failures.join('\n - '));
  process.exit(1);
}
console.log('安全亂數守門通過：識別碼與抽獎都走 Web Crypto');

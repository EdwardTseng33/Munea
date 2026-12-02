#!/usr/bin/env node
// 守門（2026-12-02，資安檢測 F1／F4；補助案 D3 源碼檢測＋D4 App 檢測）：
//   1) 整個程式庫不准再出現寫死的中繼站帳密（App、測試頁、驗收工具、開機腳本都算）
//   2) 上架的 App 不認「用網址或本機設定改連線位置」的開發捷徑
// 這支只讀檔、不連網。
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const root = path.resolve(__dirname, '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');
const failures = [];
const expect = (condition, message) => { if (!condition) failures.push(message); };

// ---- 1) 寫死的中繼站帳密 ----
const tracked = execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
  .split('\0')
  .filter((file) => /\.(js|mjs|html|py|sh|json|ya?ml|gradle|swift|kt|java|ts)$/.test(file))
  .filter((file) => file !== 'scripts/test-app-no-embedded-credentials.js');

// 舊的那組帳密已經公開過，任何檔案再出現都算失敗；公用測試中繼的預設帳密也不准放。
const BURNED = [['munea', 'turn', 'a7k2q'].join('-'), ['openrelay', 'project'].join('')];
// turn: 網址旁邊直接跟著字串帳密（credential: '…' 或 credential="…"）
const INLINE_TURN_CREDENTIAL = /turns?:[^\n]{0,200}\n?[^\n]{0,200}credential\s*[:=]\s*['"][^'"]+['"]/;

for (const file of tracked) {
  let text;
  try { text = read(file); } catch (error) { continue; }
  for (const secret of BURNED) {
    expect(!text.includes(secret), `${file} 還放著已公開過的中繼站帳密`);
  }
  expect(!INLINE_TURN_CREDENTIAL.test(text), `${file} 把中繼站帳密直接寫在程式裡（要從總機臨時帳密或環境變數拿）`);
}

// ---- 2) 上架版不認開發捷徑 ----
const app = read('web/src/app.js');
const store = read('web/src/store.js');
const notify = read('web/src/notify.js');

expect(/function devShortcutsAllowed\(\)\s*\{[\s\S]{0,260}dev\.enabled === true \|\| !isPackagedApp\(\)/.test(app),
  'app.js 少了 devShortcutsAllowed()（開發包或一般瀏覽器才放行）');

// 三個連線位置的本機覆寫，都要先過 devShortcutsAllowed()
for (const key of ['munea.brainUrl', 'munea.liveVoiceUrl', 'munea.avatarUrl']) {
  const reads = app.split(`localStorage.getItem('${key}')`).length - 1;
  const gated = app.split(`devShortcutsAllowed() ? localStorage.getItem('${key}') : null`).length - 1;
  expect(reads > 0 && reads === gated, `app.js 讀 ${key} 沒有先過 devShortcutsAllowed()（${gated}／${reads}）`);
}

// 網址參數寫進本機設定的那一段，整段要包在 devShortcutsAllowed() 裡
const shortcutBlock = app.indexOf("if (devShortcutsAllowed()) try {");
expect(shortcutBlock > 0, 'app.js 的網址捷徑段落沒有包在 devShortcutsAllowed() 裡');
for (const write of ["localStorage.setItem('munea.liveVoiceUrl'", "localStorage.setItem('munea.avatarUrl'", "localStorage.setItem('munea.brainUrl'", "classList.add('debug')"]) {
  const at = app.indexOf(write);
  expect(at > shortcutBlock && at - shortcutBlock < 1200, `app.js 的 ${write} 不在 devShortcutsAllowed() 段落裡`);
  expect(app.split(write).length - 1 === 1, `app.js 出現第二處 ${write}，新的那處沒有守門`);
}

for (const [name, text] of [['store.js', store], ['notify.js', notify]]) {
  expect(text.includes('function devOverrideAllowed()'), `${name} 少了 devOverrideAllowed()`);
  const reads = text.split("localStorage.getItem('munea.brainUrl')").length - 1;
  const gated = text.split("devOverrideAllowed() ? localStorage.getItem('munea.brainUrl') : null").length - 1;
  expect(reads > 0 && reads === gated, `${name} 讀 munea.brainUrl 沒有先過 devOverrideAllowed()`);
}

// 行為檢查：把 devOverrideAllowed 抽出來，在三種環境下實際跑
const body = (store.match(/function devOverrideAllowed\(\) \{[\s\S]*?\n  \}/) || [])[0];
expect(Boolean(body), 'store.js 的 devOverrideAllowed() 抽不出來');
if (body) {
  const run = (windowLike, protocol) => new Function('window', 'location', `${body}; return devOverrideAllowed();`)(windowLike, { protocol });
  const nativeShell = { Capacitor: { isNativePlatform: () => true } };
  expect(run(nativeShell, 'capacitor:') === false, '上架的 iOS App 竟然接受開發捷徑');
  expect(run(nativeShell, 'https:') === false, '上架的 Android App（https://localhost）竟然接受開發捷徑');
  expect(run({ ...nativeShell, MUNEA_DEV_CONFIG: { enabled: true } }, 'capacitor:') === true, '開發包應該可以用開發捷徑');
  expect(run({}, 'http:') === true, '本機瀏覽器測試應該可以用開發捷徑');
  expect(run({}, 'file:') === false, '不是 http/https 又沒有開發設定，不該放行');
}

if (failures.length) {
  console.error('FAIL App embedded-credential / dev-shortcut guard');
  for (const message of failures) console.error(' - ' + message);
  process.exit(1);
}
console.log(`PASS App embedded-credential / dev-shortcut guard (${tracked.length} files scanned)`);

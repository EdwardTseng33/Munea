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

// turn: 網址旁邊直接跟著字串帳密（credential: '…' 或 credential="…"）
const INLINE_TURN_CREDENTIAL = /turns?:[^\n]{0,200}\n?[^\n]{0,200}credential\s*[:=]\s*['"][^'"]+['"]/;

for (const file of tracked) {
  let text;
  try { text = read(file); } catch (error) { continue; }
  // 中繼站設定檔的固定帳密寫法（user=名字:密碼）；從變數帶入的 ${…} 不算
  if (/\.sh$/.test(file)) expect(!/^user=[^$\n:]+:[^$\n]+$/m.test(text), `${file} 把中繼站帳密直接寫在開機腳本裡`);
  expect(!INLINE_TURN_CREDENTIAL.test(text), `${file} 把中繼站帳密直接寫在程式裡（要從總機臨時帳密或環境變數拿）`);
}

// ---- 2) 上架版不認開發捷徑 ----
const app = read('web/src/app.js');
const store = read('web/src/store.js');
const notify = read('web/src/notify.js');

expect(/function devShortcutsAllowed\(\)\s*\{[\s\S]{0,260}dev\.enabled === true \|\| \(!isPackagedApp\(\) && isDevPageHost\(\)\)/.test(app),
  'app.js 少了 devShortcutsAllowed()（開發包，或在本機／區網打開的瀏覽器才放行）');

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

// 行為檢查：把三支檔案的判斷各自抽出來，在各種環境下實際跑
const pick = (text, pattern) => (text.match(pattern) || [''])[0];
const guards = {
  'app.js': [pick(app, /function isPackagedApp\(\) \{[\s\S]*?\n\}/) + pick(app, /function isDevPageHost\(\) \{[\s\S]*?\n\}/)
    + pick(app, /function devShortcutsAllowed\(\) \{[\s\S]*?\n\}/), 'devShortcutsAllowed'],
};
for (const [name, text] of [['store.js', store], ['notify.js', notify]]) {
  guards[name] = [pick(text, /var DEV_HOST = .*;/) + pick(text, /function devOverrideAllowed\(\) \{[\s\S]*?\n  \}/), 'devOverrideAllowed'];
}
for (const [name, [body, fn]] of Object.entries(guards)) {
  expect(body.includes(`function ${fn}()`), `${name} 的 ${fn}() 抽不出來`);
  if (!body.includes(`function ${fn}()`)) continue;
  const run = (windowLike, protocol, hostname = 'localhost') =>
    new Function('window', 'location', `${body}; return ${fn}();`)(windowLike, { protocol, hostname });
  // 公開網址打開的網頁版：帶參數的連結不能改掉連線主機（2026-12-20 在本機重現過）
  for (const host of ['munea-brain-x.run.app', 'munea.app', '10.evil.com', '192.168.1.5.evil.com', 'localhost.evil.com', '172.32.0.1', '']) {
    expect(run({}, 'https:', host) === false, `${name}：公開網址「${host}」竟然接受開發捷徑`);
  }
  for (const host of ['localhost', '127.0.0.1', '10.0.0.8', '192.168.1.5', '172.16.0.4']) {
    expect(run({}, 'http:', host) === true, `${name}：本機／區網「${host}」應該可以用開發捷徑`);
  }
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

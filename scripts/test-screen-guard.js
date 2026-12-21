#!/usr/bin/env node
/* 守門：Android 敏感頁不給截圖（資安檢測 4.1.2.3.9，L3 · 2026-12-17）
   1) 原生外掛有登記、會設／拿掉 FLAG_SECURE、回前景會重新套用
   2) 網頁清單裡的頁面 id 都真的存在（改名會讓保護悄悄失效）
   3) 模擬畫面切換：敏感頁打開→要求保護；關掉→解除；非 Android 不呼叫 */
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const failures = [];
const check = (ok, msg) => { if (!ok) failures.push(msg); };

const main = read('android/app/src/main/java/net/munea/app/MainActivity.java');
const plugin = read('android/app/src/main/java/net/munea/app/ScreenGuardPlugin.java');
const js = read('web/src/screen-guard.js');
const html = read('web/index.html');

check(/registerPlugin\(ScreenGuardPlugin\.class\)/.test(main), 'MainActivity 沒登記 ScreenGuardPlugin');
check(/clearFlags\(WindowManager\.LayoutParams\.FLAG_SECURE\)/.test(main) ? /isPageSecure\(\)/.test(main) : true, 'MainActivity 回到前景會把敏感頁的 FLAG_SECURE 一起清掉（要先看 ScreenGuardPlugin.isPageSecure()）');
check(main.indexOf('registerPlugin(ScreenGuardPlugin.class)') < main.indexOf('super.onCreate'), 'ScreenGuardPlugin 要在 super.onCreate 之前登記');
check(/@CapacitorPlugin\(name = "MuneaScreenGuard"\)/.test(plugin), '外掛名稱要是 MuneaScreenGuard');
check(/addFlags\(WindowManager\.LayoutParams\.FLAG_SECURE\)/.test(plugin) && /clearFlags\(WindowManager\.LayoutParams\.FLAG_SECURE\)/.test(plugin), '外掛要能設與拿掉 FLAG_SECURE');
check(/handleOnResume\(\)[\s\S]*pageSecure/.test(plugin), '回到前景時要重新套用頁面保護');
check(/<script src="src\/screen-guard\.js[^"]*"><\/script>/.test(html), 'index.html 沒載入 screen-guard.js');

const ids = [];
for (const key of ['SENSITIVE_SCREENS', 'SENSITIVE_OVERLAYS']) {
  const m = js.match(new RegExp(key + '\\s*=\\s*\\[([\\s\\S]*?)\\];'));
  check(!!m, '找不到 ' + key);
  if (m) (m[1].match(/'([A-Za-z]+)'/g) || []).forEach((q) => ids.push(q.slice(1, -1)));
}
check(ids.length >= 10, '敏感頁清單太短：' + ids.length);
ids.forEach((id) => check(new RegExp('id="' + id + '"').test(html), `敏感頁清單裡的 #${id} 在 index.html 找不到`));

// 3) 模擬
function makeEl(id, kind) {
  const cls = new Set([kind]);
  return { id, classList: { contains: (c) => cls.has(c), add: (c) => cls.add(c), remove: (c) => cls.delete(c) }, hasAttribute: () => false };
}
function run(platform) {
  const els = {};
  ['home', 'status', 'family', 'settings'].forEach((id) => { els[id] = makeEl(id, 'screen'); });
  ids.filter((id) => !els[id]).forEach((id) => { els[id] = makeEl(id, 'modal-mask'); });
  els.home.classList.add('active');
  const calls = [];
  let observer = null;
  const timers = [];
  const sandbox = {
    window: { Capacitor: { getPlatform: () => platform, Plugins: { MuneaScreenGuard: { set: (o) => { calls.push(o.secure); return Promise.resolve(o); } } } } },
    document: {
      readyState: 'complete', body: {},
      getElementById: (id) => els[id] || null,
      querySelectorAll: () => [],
      addEventListener: () => {},
    },
    MutationObserver: function (cb) { observer = cb; this.observe = () => {}; },
    setTimeout: (fn) => timers.push(fn),
    Promise, String,
  };
  vm.createContext(sandbox);
  vm.runInContext(js, sandbox);
  const flush = () => { while (timers.length) timers.shift()(); };
  const change = () => { if (observer) observer(); flush(); };
  flush();
  return { els, calls, change };
}
{
  const t = run('android');
  check(t.calls.length === 1 && t.calls[0] === false, '首頁開著應該先回報不保護，拿到 ' + JSON.stringify(t.calls));
  t.els.home.classList.remove('active'); t.els.status.classList.add('active'); t.change();
  check(t.calls[t.calls.length - 1] === true, '切到「今天的狀態」應要求保護');
  t.els.status.classList.remove('active'); t.els.settings.classList.add('active'); t.change();
  check(t.calls[t.calls.length - 1] === true, '設定頁有顯示登入帳號，也要保護');
  t.els.settings.classList.remove('active'); t.els.home.classList.add('active'); t.change();
  check(t.calls[t.calls.length - 1] === false, '回到首頁應解除保護');
  t.els.medMgrModal.classList.add('show'); t.change();
  check(t.calls[t.calls.length - 1] === true, '打開用藥管理應要求保護');
  const n = t.calls.length; t.change();
  check(t.calls.length === n, '狀態沒變不應重複呼叫原生');
  t.els.medMgrModal.classList.remove('show'); t.change();
  check(t.calls[t.calls.length - 1] === false, '關掉用藥管理應解除保護');
}
{
  const t = run('ios');
  t.els.status.classList.add('active'); t.change();
  check(t.calls.length === 0, 'iOS 不應呼叫 MuneaScreenGuard');
}

if (failures.length) {
  console.error('敏感頁截圖保護守門沒過：\n - ' + failures.join('\n - '));
  process.exit(1);
}
console.log(`敏感頁截圖保護守門通過：${ids.length} 個頁面受保護，切換時正確設定與解除`);

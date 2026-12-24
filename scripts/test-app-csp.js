#!/usr/bin/env node
/* 守門：App 首頁的內容安全規則要在、要夠緊、要跟頁面對得上。

   紅了通常是因為改了 index.html 裡直接寫的那幾段 <script>：
   重跑 `node scripts/app-csp.js --write` 就會把指紋補上。 */
'use strict';

const fs = require('fs');
const path = require('path');
const csp = require('./app-csp.js');

const failures = [];
function check(ok, message) {
  if (!ok) failures.push(message);
}

const html = csp.readIndex();
const policy = csp.currentPolicy(html);
check(!!policy, 'web/index.html 沒有 Content-Security-Policy 規則');

if (policy) {
  const rules = csp.parsePolicy(policy);

  // 1) 規則跟頁面現況完全一致（指紋沒少、沒多、白名單沒被手改）
  check(policy === csp.buildPolicy(html),
    '規則跟頁面對不上（改過行內程式或手改了規則）：跑 node scripts/app-csp.js --write');

  // 2) 規則要排在任何程式、樣式表之前，否則前面那些不受管
  const metaAt = html.search(csp.META_RE);
  const firstScript = html.search(/<script\b/);
  const firstLink = html.search(/<link\b/);
  check(metaAt > -1 && metaAt < firstScript, '規則要放在第一個 <script> 之前');
  check(metaAt > -1 && metaAt < firstLink, '規則要放在第一個 <link> 之前');

  // 3) 程式來源不准放寬
  const script = rules['script-src'] || [];
  ["'unsafe-inline'", "'unsafe-eval'", "'wasm-unsafe-eval'", '*', 'https:', 'http:', 'data:', 'blob:'].forEach((bad) => {
    check(!script.includes(bad), 'script-src 不准出現 ' + bad);
  });
  check(script.includes("'self'"), "script-src 要有 'self'");
  script.filter((s) => /^https?:\/\//.test(s)).forEach((s) => {
    check(false, 'script-src 不准放行外部網站：' + s);
  });
  const hashes = script.filter((s) => s.startsWith("'sha256-"));
  check(hashes.length === csp.inlineScripts(html).length, '行內程式段數跟指紋數不一樣');

  // 4) 其他必備項目
  check((rules['object-src'] || []).join(' ') === "'none'", "object-src 要是 'none'");
  check((rules['frame-src'] || []).join(' ') === "'none'", "frame-src 要是 'none'");
  check((rules['base-uri'] || []).join(' ') === "'self'", "base-uri 要是 'self'");
  check((rules['default-src'] || []).includes("'self'"), "default-src 要有 'self'");
  const connect = rules['connect-src'] || [];
  ['*', 'https:', 'http:', 'wss:', 'ws:'].forEach((bad) => {
    check(!connect.includes(bad), 'connect-src 不准整個放開：' + bad);
  });
}

// 5) 頁面不准用規則擋掉的寫法（寫了也不會動，只會變成壞掉的按鈕）
// 只看標籤本身（<… on…="…">），不看 <script> 裡面的程式文字：把頁面照 script 區塊切開，逐段檢查。
const outsideScripts = html.split(/<script\b[^>]*>[\s\S]*?<\/script[^>]*>/gi);
check(!outsideScripts.some((part) => /<[a-z][^>]*\son[a-z]+\s*=\s*["']/i.test(part)),
  'index.html 不准用 onclick="…" 這類行內事件，請改 addEventListener');
check(!/(href|src)\s*=\s*["']\s*javascript:/i.test(html), 'index.html 不准用 javascript: 連結');

// 6) App 自己的程式不准用會被擋的動態執行，也不准拼出行內事件
const srcDir = path.join(__dirname, '..', 'web', 'src');
const appFiles = fs.readdirSync(srcDir)
  .filter((name) => name.endsWith('.js') && !/^(admin|org)[.-]/.test(name) && name !== 'admin.js' && name !== 'org.js')
  .map((name) => path.join(srcDir, name));
appFiles.forEach((file) => {
  const text = fs.readFileSync(file, 'utf8');
  const name = path.basename(file);
  check(!/(^|[^.\w])eval\s*\(/.test(text), name + ' 用了 eval(');
  check(!/new\s+Function\s*\(/.test(text), name + ' 用了 new Function(');
  check(!/set(Timeout|Interval)\s*\(\s*['"`]/.test(text), name + ' 把字串丟給 setTimeout／setInterval');
  check(!/<[a-z][^>'"`]*\son(click|load|error|change|input|submit|focus|blur)\s*=/i.test(text),
    name + ' 拼出行內事件（onclick= 之類），規則會擋掉');
});

// 7) App 預設會連的主機都在白名單裡
function hostAllowed(url, sources) {
  const u = new URL(url);
  return sources.some((src) => {
    const m = /^(https?|wss?):\/\/([^/:]+)(?::(\*|\d+))?$/.exec(src);
    if (!m || m[1] + ':' !== u.protocol) return false;
    const hostOk = m[2].startsWith('*.') ? u.hostname.endsWith(m[2].slice(1)) : u.hostname === m[2];
    const portOk = m[3] === '*' || (m[3] || '') === u.port;
    return hostOk && portOk;
  });
}
if (policy) {
  const connect = csp.parsePolicy(policy)['connect-src'] || [];
  const seen = new Set();
  appFiles.forEach((file) => {
    const text = fs.readFileSync(file, 'utf8');
    const re = /^\s*(?:const|var|let)\s+[A-Z_]*URL[A-Z_]*\s*=\s*'((?:https|wss):\/\/[^']+)'/gm;
    let m;
    while ((m = re.exec(text)) !== null) seen.add(m[1]);
    const fetchRe = /fetch\(\s*'(https:\/\/[^'/]+)/g;
    while ((m = fetchRe.exec(text)) !== null) seen.add(m[1]);
  });
  check(seen.size >= 5, '沒抓到 App 的預設主機，這支守門的抓法要更新（抓到 ' + seen.size + ' 個）');
  seen.forEach((url) => {
    check(hostAllowed(url, connect), 'App 預設會連 ' + new URL(url).host + '，但 connect-src 沒放行');
  });
}

if (failures.length) {
  console.error('FAIL test-app-csp');
  failures.forEach((f) => console.error('  - ' + f));
  process.exit(1);
}
console.log('PASS test-app-csp');

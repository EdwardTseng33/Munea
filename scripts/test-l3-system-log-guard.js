#!/usr/bin/env node
/* 守門：正式版 App 不把東西寫進手機的系統日誌（Android logcat／iOS 系統日誌）。
   資安檢測（行動應用 App 基本資安檢測基準 V4.0，L3）4.1.2.3.16：敏感性資料不得存放於系統日誌。

   App 是「網頁殼」：畫面程式的 console.* 會不會進系統日誌，由 Capacitor 的 loggingBehavior 決定——
     none        一律不寫
     debug       只有開發版寫、正式版不寫（預設值）
     production  正式版也寫  ← 不准
   所以這裡鎖四件事：
   1) capacitor.config.json 沒有把 loggingBehavior 設成 production、沒有打開正式版的網頁偵錯
   2) Android 正式版不是可偵錯版（debuggable）——可偵錯版會被 Capacitor 當成開發版，日誌全開
   3) 我們自己寫的原生程式（Java／Swift）沒有任何寫日誌的呼叫
   4) 畫面程式的 console.* 只有清單上這幾處，而且通話診斷那兩處送出去之前先濾掉憑證與對話文字
      （多寫一處就會紅：要先確認印的不是個資，再把它加進清單） */
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.join(__dirname, '..');
const failures = [];
function check(ok, message) { if (!ok) failures.push(message); }
function read(rel) { return fs.readFileSync(path.join(root, rel), 'utf8'); }
function exists(rel) { return fs.existsSync(path.join(root, rel)); }
function listFiles(rel, ext) {
  const dir = path.join(root, rel);
  if (!fs.existsSync(dir)) return [];
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const child = path.join(rel, entry.name);
    if (entry.isDirectory()) out.push(...listFiles(child, ext));
    else if (entry.name.endsWith(ext)) out.push(child.replace(/\\/g, '/'));
  }
  return out;
}
// 拿掉註解與字串內容，免得「說明文字裡提到 print」被當成真的呼叫
function stripCommentsAndStrings(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/"""[\s\S]*?"""/g, '""')
    .replace(/"(?:\\.|[^"\\\n])*"/g, '""')
    .replace(/\/\/[^\n]*/g, ' ');
}

// ── 1) Capacitor 設定 ──────────────────────────────────────────────────────
const ALLOWED_LOGGING = new Set(['none', 'debug']);
// 產生出來的那兩份（cap sync 之後才有、不進版控）有的話一起查
for (const rel of ['capacitor.config.json', 'android/app/src/main/assets/capacitor.config.json', 'ios/App/App/capacitor.config.json']) {
  if (!exists(rel)) { check(rel !== 'capacitor.config.json', '找不到 capacitor.config.json'); continue; }
  const config = JSON.parse(read(rel));
  for (const [label, value] of [
    ['loggingBehavior', config.loggingBehavior],
    ['android.loggingBehavior', (config.android || {}).loggingBehavior],
    ['ios.loggingBehavior', (config.ios || {}).loggingBehavior],
  ]) {
    check(value === undefined || ALLOWED_LOGGING.has(String(value).toLowerCase()),
      `${rel}：${label}＝${JSON.stringify(value)}，正式版會把 console 與外掛呼叫寫進系統日誌（只能是 none 或 debug，或不設）`);
  }
  check(config.hideLogs === undefined || config.hideLogs === true, `${rel}：hideLogs 不可設成 false`);
  check((config.android || {}).webContentsDebuggingEnabled !== true, `${rel}：android.webContentsDebuggingEnabled 不可為 true（正式版會開放網頁偵錯）`);
  check((config.ios || {}).webContentsDebuggingEnabled !== true, `${rel}：ios.webContentsDebuggingEnabled 不可為 true（正式版會開放網頁偵錯）`);
}

// ── 2) Android 正式版不可偵錯 ──────────────────────────────────────────────
const gradle = stripCommentsAndStrings(read('android/app/build.gradle'));
const releaseBlock = (gradle.match(/buildTypes\s*\{[\s\S]*?\brelease\s*\{([\s\S]*?)\n\s{8}\}/) || [])[1];
check(typeof releaseBlock === 'string', 'android/app/build.gradle 找不到 release 建置設定，守門規則要跟著改');
check(!/\bdebuggable\s*(=\s*)?true\b/.test(releaseBlock || ''), 'Android 正式版被設成 debuggable：Capacitor 會把它當開發版、日誌全開');
check(!/android:debuggable\s*=\s*"true"/.test(read('android/app/src/main/AndroidManifest.xml')), 'AndroidManifest.xml 不可寫死 android:debuggable="true"');

// ── 3) 原生程式不寫日誌 ────────────────────────────────────────────────────
const javaFiles = listFiles('android/app/src/main/java', '.java').concat(listFiles('android/app/src/main/java', '.kt'));
const swiftFiles = listFiles('ios/App/App', '.swift');
check(javaFiles.length > 0 && swiftFiles.length > 0, '找不到原生程式檔，守門規則要跟著改');
const JAVA_LOG = /\b(?:android\.util\.)?Log\s*\.\s*(?:v|d|i|w|e|wtf|println)\s*\(|\bSystem\s*\.\s*(?:out|err)\s*\.|\.printStackTrace\s*\(|\bjava\.util\.logging\b|\bLogger\s*\.\s*(?:verbose|debug|info|warn|error)\s*\(|\bTimber\s*\./;
const SWIFT_LOG = /(?<![.\w])(?:print|debugPrint|dump|NSLog|os_log)\s*\(|\bOSLog\b|\bLogger\s*\(|\bCAPLog\s*\.\s*print\s*\(/;
for (const rel of javaFiles) {
  const hit = stripCommentsAndStrings(read(rel)).split('\n').findIndex((line) => JAVA_LOG.test(line));
  check(hit < 0, `${rel}:${hit + 1} 有寫日誌的呼叫（Log／System.out／printStackTrace）——正式版不留，要留請先確認內容不含個資並改成只在開發版執行`);
  check(!/setWebContentsDebuggingEnabled\s*\(\s*true\s*\)/.test(read(rel)), `${rel} 打開了網頁偵錯`);
}
for (const rel of swiftFiles) {
  const hit = stripCommentsAndStrings(read(rel)).split('\n').findIndex((line) => SWIFT_LOG.test(line));
  check(hit < 0, `${rel}:${hit + 1} 有寫日誌的呼叫（print／NSLog／os_log）——正式版不留`);
  check(!/isInspectable\s*=\s*true/.test(stripCommentsAndStrings(read(rel))), `${rel} 打開了網頁偵錯（isInspectable）`);
}

// ── 4) 畫面程式的 console.* 只有清單上這幾處 ───────────────────────────────
// App 實際載入的程式＝web/index.html 的 <script src>（第三方函式庫另計）
const indexHtml = read('web/index.html');
const appScripts = Array.from(indexHtml.matchAll(/<script[^>]*\ssrc="([^"?]+)/g)).map((m) => m[1])
  .filter((src) => src.startsWith('src/') && !src.startsWith('src/vendor/'));
check(appScripts.includes('src/app.js') && appScripts.includes('src/auth.js'), 'web/index.html 的程式清單讀不出來，守門規則要跟著改');
// 每一處只印固定標籤＋錯誤物件／計數，不印憑證、個人資料、健康資料、對話內容、購買資訊
const CONSOLE_ALLOWLIST = [
  { file: 'src/app.js', pattern: /console\.warn\('\[keepAwake\](?: native| web)?', (?:e|err)\)/, why: '通話中螢幕保持喚醒失敗的錯誤' },
  { file: 'src/i18n.js', pattern: /console\.warn\('Munea i18n bootstrap fell back to zh-TW:', error\)/, why: '語系載入失敗' },
  { file: 'src/medication.js', pattern: /console\.warn\('\[medication\] outbox dropped', reason, count \|\| 1\)/, why: '服藥紀錄補傳被丟棄的原因代碼與筆數' },
  { file: 'src/voice-call-diagnostics.js', pattern: /console\.info\('\[MuneaVoiceTrace\]', JSON\.stringify\(\{ eventName, \.\.\.payload \}\)\)/, why: '通話診斷（已過濾）' },
  { file: 'src/voice-call-diagnostics.js', pattern: /console\.info\('\[MuneaVoiceStage\]', JSON\.stringify\(stagePayload\)\)/, why: '通話階段診斷（已過濾）' },
];
const CONSOLE_CALL = /\bconsole\s*\.\s*(?:log|info|warn|error|debug|trace|table|dir)\s*\(/;
let consoleSites = 0;
for (const src of appScripts) {
  const rel = 'web/' + src;
  if (!exists(rel)) continue;   // auth-config.js 是部署時才產生的設定檔
  read(rel).split('\n').forEach((line, index) => {
    if (!CONSOLE_CALL.test(line) || /^\s*(\/\/|\*)/.test(line)) return;
    consoleSites += 1;
    const allowed = CONSOLE_ALLOWLIST.some((item) => item.file === src && item.pattern.test(line));
    check(allowed, `${rel}:${index + 1} 多了一處 console 輸出：${line.trim().slice(0, 120)}（確認不含個資後，加進 scripts/test-l3-system-log-guard.js 的清單）`);
  });
}
check(consoleSites > 0, '一處 console 都沒掃到，掃描方式可能壞了');

// 通話診斷那兩處：真的跑一遍，確認憑證、對話文字、網址參數出不去
const messages = [];
const sandbox = {
  console: { info: (...args) => messages.push(args.join(' ')), warn() {}, error() {}, log() {} },
  localStorage: { getItem() { return null; }, setItem() {}, removeItem() {} },
  crypto: { randomUUID: () => '00000000-0000-4000-8000-000000000000', getRandomValues: (buf) => buf },
  location: { href: 'https://localhost/' },
  URL, Date, JSON, Math, setTimeout, clearTimeout,
};
sandbox.window = sandbox; sandbox.globalThis = sandbox; sandbox.self = sandbox;
vm.createContext(sandbox);
vm.runInContext(read('web/src/voice-call-diagnostics.js'), sandbox, { filename: 'voice-call-diagnostics.js' });
const diagnostics = sandbox.MuneaVoiceDiagnostics;
check(diagnostics && typeof diagnostics.start === 'function' && typeof diagnostics.mark === 'function',
  '通話診斷模組的介面變了（start／mark），守門規則要跟著改');
if (diagnostics && typeof diagnostics.start === 'function' && typeof diagnostics.mark === 'function') {
  const SECRETS = {
    access_token: 'eyJhbGciOiJIUzI1NiJ9.SECRET-ACCESS.sig',
    callToken: 'SECRET-CALL-TOKEN',
    Authorization: 'Bearer SECRET-BEARER',
    appKey: 'SECRET-APP-KEY',
    sdp: 'v=0 SECRET-SDP',
    transcript: '我昨天血壓一百八 SECRET-TRANSCRIPT',
    replyText: '記得吃藥 SECRET-REPLY',
    caption: 'SECRET-CAPTION',
    password: 'SECRET-PASSWORD',
    gatewayUrl: 'https://gateway.example.test/call?token=SECRET-QUERY&key=SECRET-KEY',
    nested: { refresh_token: 'SECRET-REFRESH', note: 'see https://x.example.test/?token=SECRET-INLINE' },
  };
  try {
    diagnostics.start({ source: 'guard-test', ...SECRETS });
    diagnostics.mark('gateway_acquire', 'fail', SECRETS);
    diagnostics.mark('voice_connect', 'pass', SECRETS);
    diagnostics.fail('voice_connect', new Error('boom?token=SECRET-ERROR-QUERY'), SECRETS);
    diagnostics.end('failed', SECRETS);
  } catch (error) {
    check(false, '通話診斷跑不起來：' + (error && error.message));
  }
  const printed = messages.join('\n');
  check(messages.length > 0, '通話診斷沒有任何輸出，這段檢查沒有驗到東西');
  check(!/SECRET-/.test(printed), '通話診斷把憑證或對話文字印出來了：' + (printed.match(/.{0,40}SECRET-[A-Z-]+/) || [''])[0]);
  check(!/eyJ[A-Za-z0-9_-]{6,}\./.test(printed), '通話診斷印出了長得像登入憑證（JWT）的字串');
}

if (failures.length) {
  console.error('系統日誌守門沒過：\n - ' + failures.join('\n - '));
  process.exit(1);
}
console.log(`系統日誌守門通過：正式版不開 Capacitor 日誌、原生程式 ${javaFiles.length + swiftFiles.length} 支沒有寫日誌、畫面程式 console ${consoleSites} 處都在清單內且通話診斷已過濾`);

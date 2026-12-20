#!/usr/bin/env node
/* App 首頁（web/index.html）的內容安全規則：只准跑自己的程式。

   規則寫在 index.html 最前面的 <meta http-equiv="Content-Security-Policy">。
   頁面裡直接寫的 <script>…</script> 每一段都要有一枚指紋（sha256）列在規則裡，
   瀏覽器才肯跑；所以**只要改了那幾段程式，就要重跑一次這支**：

       node scripts/app-csp.js --write

   沒帶 --write 只會把算出來的規則印出來，不動檔案。
   守門：scripts/test-app-csp.js（規則跟頁面對不上會紅）。 */
'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const INDEX_PATH = path.join(__dirname, '..', 'web', 'index.html');
const META_RE = /<meta http-equiv="Content-Security-Policy" content="([^"]*)"\s*\/?>/;
const INLINE_SCRIPT_RE = /<script(?![^>]*\ssrc=)[^>]*>([\s\S]*?)<\/script>/g;

/* 連線白名單：App 真的會連的地方。
   - *.run.app：大腦、語音、通話總機（總機發的通行證可能指到別台自家主機）
   - *.supabase.co：登入與即時通知
   - open-meteo：首頁天氣
   - glows／runpod／modal：擬真人臉的主機。這套目前關著、整套保留不拆，所以門也留著
   - 127.0.0.1／localhost：本機開發時大腦開在別的埠 */
const CONNECT_SOURCES = [
  "'self'", 'capacitor:', 'data:', 'blob:',
  'https://*.run.app', 'wss://*.run.app',
  'https://*.supabase.co', 'wss://*.supabase.co',
  'https://api.open-meteo.com', 'https://geocoding-api.open-meteo.com',
  'https://*.glows.ai:*', 'wss://*.glows.ai:*',
  'https://*.proxy.runpod.net', 'wss://*.proxy.runpod.net',
  'https://*.modal.run', 'wss://*.modal.run',
  'http://127.0.0.1:*', 'ws://127.0.0.1:*', 'http://localhost:*', 'ws://localhost:*',
];

function readIndex() {
  return fs.readFileSync(INDEX_PATH, 'utf8');
}

/* 瀏覽器讀 HTML 時會先把 CRLF 換成 LF 才算指紋，這裡照做，Windows 上算出來才一樣。 */
function inlineScripts(html) {
  const out = [];
  let m;
  INLINE_SCRIPT_RE.lastIndex = 0;
  while ((m = INLINE_SCRIPT_RE.exec(html)) !== null) {
    const text = m[1].replace(/\r\n?/g, '\n');
    if (text.trim()) out.push(text);
  }
  return out;
}

function hashOf(text) {
  return "'sha256-" + crypto.createHash('sha256').update(text, 'utf8').digest('base64') + "'";
}

function buildPolicy(html) {
  const hashes = inlineScripts(html).map(hashOf);
  return [
    "default-src 'self' capacitor:",
    // 程式：只准自家檔案＋頁面裡那幾段有指紋的；不准 eval、不准沒指紋的行內程式
    ["script-src 'self' capacitor:"].concat(hashes).join(' '),
    // 樣式：畫面大量用行內樣式（style="…"），這一項放行；字型樣式表來自 Google Fonts
    "style-src 'self' capacitor: 'unsafe-inline' https://fonts.googleapis.com",
    "font-src 'self' capacitor: data: https://fonts.gstatic.com",
    "img-src 'self' capacitor: data: blob: https:",
    "media-src 'self' capacitor: data: blob: https:",
    'connect-src ' + CONNECT_SOURCES.join(' '),
    "worker-src 'self' capacitor: blob:",
    "frame-src 'none'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
  ].join('; ');
}

function currentPolicy(html) {
  const m = META_RE.exec(html);
  return m ? m[1] : null;
}

function parsePolicy(policy) {
  const map = {};
  String(policy || '').split(';').forEach((part) => {
    const words = part.trim().split(/\s+/).filter(Boolean);
    if (words.length) map[words[0]] = words.slice(1);
  });
  return map;
}

module.exports = {
  INDEX_PATH, META_RE, CONNECT_SOURCES,
  readIndex, inlineScripts, hashOf, buildPolicy, currentPolicy, parsePolicy,
};

if (require.main === module) {
  const html = readIndex();
  const policy = buildPolicy(html);
  if (!process.argv.includes('--write')) {
    console.log(policy);
    process.exit(0);
  }
  const tag = '<meta http-equiv="Content-Security-Policy" content="' + policy + '" />';
  let next;
  if (META_RE.test(html)) {
    next = html.replace(META_RE, tag);
  } else {
    const anchor = '<meta charset="UTF-8" />';
    if (!html.includes(anchor)) {
      console.error('找不到 ' + anchor + '，不知道規則要放哪');
      process.exit(1);
    }
    const eol = html.includes('\r\n') ? '\r\n' : '\n';
    next = html.replace(anchor, anchor + eol + '  ' + tag);
  }
  if (next === html) {
    console.log('規則已是最新，沒有改動');
  } else {
    fs.writeFileSync(INDEX_PATH, next, 'utf8');
    console.log('已更新 web/index.html 的內容安全規則（行內程式 ' + inlineScripts(html).length + ' 段）');
  }
}

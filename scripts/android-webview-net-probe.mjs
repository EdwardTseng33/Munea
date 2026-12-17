#!/usr/bin/env node
// CI 專用（2026-12-17 資安檢測 4.1.4.2.2 憑證綁定）：在 Android 模擬器裡的 App 網頁層跑
// scripts/pinning-probe-page.js，同時把瀏覽器核心回報的連線失敗原因一起收下來
// （例如 net::ERR_SSL_PINNED_KEY_NOT_IN_CERT_CHAIN＝憑證鏈上沒有一張在綁定名單裡）。
// 不會打包進 APK。跟 android-webview-eval.mjs 一樣走 WebView 遠端偵錯（debug 包才有）。
//
// 用法：node scripts/android-webview-net-probe.mjs --port 9334
// 成功：stdout 印一份 JSON（rows＝每條連線的結果、networkErrors／consoleErrors＝核心回報的原因）。

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const args = process.argv.slice(2);
function arg(name, fallback) {
  const index = args.indexOf(name);
  return index >= 0 && index + 1 < args.length ? args[index + 1] : fallback;
}

const port = Number(arg('--port', '9334'));
const timeoutMs = Number(arg('--timeout', '300')) * 1000;
const probeSource = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'pinning-probe-page.js'), 'utf8');

const timer = setTimeout(() => {
  console.error(`timeout after ${timeoutMs / 1000}s`);
  process.exit(1);
}, timeoutMs);

// 網址裡的查詢參數不留在證據裡（Supabase 那條帶公開鑰匙，雖然本來就公開，仍不印）。
const bare = (url) => String(url || '').replace(/\?.*$/, '');

try {
  const targets = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
  const page = targets.find((t) => t.type === 'page' && /localhost/.test(t.url || '')) || targets.find((t) => t.type === 'page');
  if (!page || !page.webSocketDebuggerUrl) throw new Error('no WebView page target: ' + JSON.stringify(targets).slice(0, 400));
  const socket = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, { once: true });
    socket.addEventListener('error', () => reject(new Error('websocket error')), { once: true });
  });

  let nextId = 0;
  const pending = new Map();
  const urls = new Map();
  const networkErrors = [];
  const consoleErrors = [];
  socket.addEventListener('message', (event) => {
    const data = JSON.parse(event.data);
    if (data.id && pending.has(data.id)) { pending.get(data.id)(data); pending.delete(data.id); return; }
    const p = data.params || {};
    if (data.method === 'Network.requestWillBeSent') urls.set(p.requestId, p.request && p.request.url);
    if (data.method === 'Network.webSocketCreated') urls.set(p.requestId, p.url);
    if (data.method === 'Network.loadingFailed') networkErrors.push({ url: bare(urls.get(p.requestId)), error: p.errorText });
    if (data.method === 'Network.webSocketFrameError') networkErrors.push({ url: bare(urls.get(p.requestId)), error: p.errorMessage });
    if (data.method === 'Log.entryAdded' && p.entry && p.entry.level === 'error') {
      consoleErrors.push(String(p.entry.text || '').replace(/\?[^ ']*/g, '').slice(0, 300));
    }
  });
  const send = (method, params) => new Promise((resolve) => {
    const id = ++nextId;
    pending.set(id, resolve);
    socket.send(JSON.stringify({ id, method, params: params || {} }));
  });

  await send('Network.enable');
  await send('Log.enable');
  const reply = await send('Runtime.evaluate', {
    expression: `(async () => { ${probeSource}\n return await window.__muneaPinningProbe(); })()`,
    awaitPromise: true,
    returnByValue: true,
  });
  await new Promise((resolve) => setTimeout(resolve, 1500));
  socket.close();
  clearTimeout(timer);
  if (reply.error || (reply.result && reply.result.exceptionDetails)) {
    console.error(JSON.stringify(reply.error || reply.result.exceptionDetails).slice(0, 2000));
    process.exit(1);
  }
  const value = reply.result && reply.result.result ? reply.result.result.value : null;
  console.log(JSON.stringify(Object.assign({}, value, { networkErrors, consoleErrors }), null, 2));
  process.exit(0);
} catch (error) {
  clearTimeout(timer);
  console.error(String((error && error.stack) || error));
  process.exit(1);
}

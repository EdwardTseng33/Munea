#!/usr/bin/env node
// CI 專用（2026-12-21，資安檢測 L3 自我驗證）：從 debug 包 WebView 的偵錯連線拍網頁畫面。
// 擋截圖（FLAG_SECURE）會讓系統截圖變全黑，所以要看「畫面長怎樣」只能從網頁層拍；
// 系統截圖（adb screencap）另外拍，用來證明擋截圖真的生效。不會打包進 APK。
//
// 用法：node scripts/android-webview-shot.mjs --port 9222 --out home.jpg [--selector '#homeMoodCard'] [--full 1]
import fs from 'node:fs';

const args = process.argv.slice(2);
const arg = (name, fallback) => {
  const i = args.indexOf(name);
  return i >= 0 && i + 1 < args.length ? args[i + 1] : fallback;
};
const port = Number(arg('--port', '9222'));
const out = arg('--out', 'shot.jpg');
const selector = arg('--selector', '');
const full = arg('--full', '0') === '1';
const scrollShots = Number(arg('--scroll-shots', '0'));
// 只收「#id」或「.class」這種簡單選擇器，避免把任意文字拼進頁面裡執行的程式（CodeQL：程式碼組字）
if (selector && !/^[#.][A-Za-z][\w-]*$/.test(selector)) { console.error('selector 只能是 #id 或 .class'); process.exit(2); }
if (!Number.isInteger(scrollShots) || scrollShots < 0 || scrollShots > 10) { console.error('--scroll-shots 要是 0–10 的整數'); process.exit(2); }
const timer = setTimeout(() => { console.error('timeout'); process.exit(1); }, 60000);

try {
  const targets = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
  const page = targets.find((t) => t.type === 'page' && /localhost/.test(t.url || '')) || targets.find((t) => t.type === 'page');
  if (!page) throw new Error('no page target');
  const socket = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, { once: true });
    socket.addEventListener('error', () => reject(new Error('websocket error')), { once: true });
  });
  let id = 0;
  const pending = new Map();
  socket.addEventListener('message', (event) => {
    const data = JSON.parse(event.data);
    if (pending.has(data.id)) { pending.get(data.id)(data); pending.delete(data.id); }
  });
  const call = (method, params = {}) => new Promise((resolve) => {
    id += 1; pending.set(id, resolve);
    socket.send(JSON.stringify({ id, method, params }));
  });
  if (scrollShots > 0) {
    // 頁面是在 .screen 這個框裡捲動，不是整份文件；一格一格捲下去，每格拍一張
    for (let k = 0; k < scrollShots; k += 1) {
      const r = await call('Runtime.evaluate', { returnByValue: true, expression: `(() => { const el = document.querySelector('.screen.active'); if (!el) return -1; const step = Math.floor(el.clientHeight * 0.85); el.scrollTop = ${k} * step; return el.scrollTop + el.clientHeight >= el.scrollHeight - 2 ? 1 : 0; })()` });
      await new Promise((res) => setTimeout(res, 700));
      const shot = await call('Page.captureScreenshot', { format: 'jpeg', quality: 70 });
      fs.writeFileSync(out.replace(/\.jpg$/, `-${k}.jpg`), Buffer.from(shot.result.data, 'base64'));
      const end = r.result && r.result.result && r.result.result.value;
      if (end === 1 || end === -1) break;
    }
    await call('Runtime.evaluate', { expression: "(() => { const el = document.querySelector('.screen.active'); if (el) el.scrollTop = 0; })()" });
    socket.close(); clearTimeout(timer); console.log(out); process.exit(0);
  }
  const params = { format: 'jpeg', quality: 70, captureBeyondViewport: full };
  if (selector || full) {
    const expr = selector
      ? `(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return null; el.scrollIntoView({block:'center'}); const r = el.getBoundingClientRect(); return {x:r.left+scrollX, y:r.top+scrollY, w:r.width, h:r.height}; })()`
      : `(() => { const el = document.querySelector('.screen.active') || document.body; return {x:0, y:0, w:innerWidth, h:Math.max(el.scrollHeight, innerHeight)}; })()`;
    await new Promise((r) => setTimeout(r, 600));
    const r = await call('Runtime.evaluate', { expression: expr, returnByValue: true });
    const box = r.result && r.result.result && r.result.result.value;
    if (!box) throw new Error('selector not found: ' + selector);
    params.clip = { x: box.x, y: box.y, width: Math.max(1, box.w), height: Math.max(1, Math.min(box.h, 6000)), scale: 1 };
    params.captureBeyondViewport = true;
  }
  const shot = await call('Page.captureScreenshot', params);
  if (!shot.result || !shot.result.data) throw new Error('capture failed: ' + JSON.stringify(shot.error || {}).slice(0, 300));
  fs.writeFileSync(out, Buffer.from(shot.result.data, 'base64'));
  socket.close();
  clearTimeout(timer);
  console.log(out);
  process.exit(0);
} catch (error) {
  clearTimeout(timer);
  console.error(String((error && error.stack) || error));
  process.exit(1);
}

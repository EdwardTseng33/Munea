#!/usr/bin/env node
// CI 專用（資安檢測 L3 自我驗證）：重新載入 App 網頁層，收集載入期間丟出的錯誤與 console 錯誤，印成 JSON。
// 用來查「畫面出來了、但某個按鈕沒反應」是不是開機時有程式中途出錯。不會打包進 APK。
const args = process.argv.slice(2);
const arg = (n, f) => { const i = args.indexOf(n); return i >= 0 && i + 1 < args.length ? args[i + 1] : f; };
const port = Number(arg('--port', '9222'));
const seconds = Number(arg('--seconds', '20'));
const targets = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
const page = targets.find((t) => t.type === 'page' && /localhost/.test(t.url || '')) || targets.find((t) => t.type === 'page');
const socket = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((r, j) => { socket.addEventListener('open', r, { once: true }); socket.addEventListener('error', j, { once: true }); });
const seen = [];
socket.addEventListener('message', (ev) => {
  const d = JSON.parse(ev.data);
  if (d.method === 'Runtime.exceptionThrown') {
    const e = d.params.exceptionDetails;
    seen.push({ kind: 'exception', text: (e.exception && e.exception.description) || e.text, url: e.url, line: e.lineNumber });
  } else if (d.method === 'Runtime.consoleAPICalled' && (d.params.type === 'error' || d.params.type === 'warning')) {
    seen.push({ kind: 'console.' + d.params.type, text: d.params.args.map((a) => a.value || a.description || '').join(' ').slice(0, 400) });
  } else if (d.method === 'Log.entryAdded' && d.params.entry.level === 'error') {
    seen.push({ kind: 'log', text: d.params.entry.text.slice(0, 400), url: d.params.entry.url });
  }
});
let id = 0;
const send = (method, params = {}) => socket.send(JSON.stringify({ id: ++id, method, params }));
send('Runtime.enable'); send('Log.enable'); send('Page.enable');
send('Page.reload', { ignoreCache: false });
await new Promise((r) => setTimeout(r, seconds * 1000));
console.log(JSON.stringify(seen.slice(0, 60), null, 1));
process.exit(0);

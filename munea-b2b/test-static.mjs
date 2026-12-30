import assert from 'node:assert/strict';
import fs from 'node:fs';

const index = fs.readFileSync(new URL('./index.html', import.meta.url), 'utf8');
const demoManager = fs.readFileSync(new URL('../deploy/glows/manage-shared-demo.sh', import.meta.url), 'utf8');
const demoDeploy = fs.readFileSync(new URL('../deploy/glows/shared-card-demo.ps1', import.meta.url), 'utf8');

function parseInlineScripts(html, label) {
  const scripts = [...html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/gi)];
  assert.ok(scripts.length > 0, `${label} should include inline scripts`);
  scripts.forEach((match, i) => {
    if (match[0].startsWith('<script type="application/json"')) { assert.doesNotThrow(() => JSON.parse(match[1])); return; }
    assert.doesNotThrow(() => new Function(match[1]), `${label} inline script ${i + 1} should parse`);
  });
}

parseInlineScripts(index, 'index.html');

// 2026-12-23 新版：試辦條件、報告範圍、價格起點都要在頁面上，跟合約前的說法一致
// 標題拆成好幾行標籤，先把標籤之間的字接起來再比對
const text = index.split('<').map((s) => s.slice(s.indexOf('>') + 1)).join('');
assert.match(text, /先找 10 到 20 位，試 2 到 4 週/);
assert.match(text, /10 個帳號以上附。只有次數與類別，不含聊天內容/);
assert.match(text, /正式價格以合約為準/);
assert.match(text, /寧寧是 AI，畫面為示意/, 'AI 與示意畫面要標明');
assert.doesNotMatch(text, /點數|\d+ 點/, '畫面上一律講「分鐘」');
assert.doesNotMatch(text, /時間到我再提醒你/, '通話中做不到的承諾不可以寫');
for (const f of ['b2b.css', 'b2b.js', 'site.css', 'site.js', 'face.js']) {
  assert.ok(fs.existsSync(new URL(`./${f}`, import.meta.url)), `${f} 要一起發佈`);
}
const js = fs.readFileSync(new URL('./b2b.js', import.meta.url), 'utf8');
assert.doesNotThrow(() => new Function(js));
assert.match(js, /\/api\/lead/, '表單要直送信箱');
assert.match(js, /mailto:/, '直送失敗要能退回開啟信箱');
// 2026-11-05 Edward 拍板：網頁試打通話整套移除，改引導下載 App 直接試用。
for (const gone of ['./call.html', './api/call-key.js', './test-call-browser.mjs', './flashhead']) {
  assert.ok(!fs.existsSync(new URL(gone, import.meta.url)), `${gone} should stay deleted`);
}
assert.doesNotMatch(index, /\/call\.html|\/api\/call-key|munea_pass|demoPass/);
assert.match(index, /id="try-app"/);
assert.match(index, /href="https:\/\/apps\.apple\.com\/tw\/app\/id6788658125"/);
assert.doesNotMatch(index, /\/api\/chat|speechSynthesis|chatTxt|文字聊聊/);
assert.doesNotMatch(index, /台灣首創|這個領域的.{0,4}領先者|150 小時/);

// 2026-12-30：企業客戶的資安人員會掃這個網址，基本安全標頭要跟主官網（firebase.json）一致。
const vercel = JSON.parse(fs.readFileSync(new URL('./vercel.json', import.meta.url), 'utf8'));
const firebase = JSON.parse(fs.readFileSync(new URL('../firebase.json', import.meta.url), 'utf8'));
const headersOf = (rules, source) => Object.fromEntries((rules.find((r) => r.source === source)?.headers || []).map((h) => [h.key, h.value]));
const b2bHeaders = headersOf(vercel.headers, '/(.*)');
const siteHeaders = headersOf(firebase.hosting.headers, '**');
for (const key of ['X-Content-Type-Options', 'X-Frame-Options', 'Referrer-Policy', 'Permissions-Policy']) {
  assert.ok(b2bHeaders[key], `企業版少了安全標頭 ${key}`);
  assert.equal(b2bHeaders[key], siteHeaders[key], `${key} 要跟主官網一致`);
}
for (const source of ['/call.html', '/call']) {
  assert.ok(vercel.redirects.some((r) => r.source === source && r.destination === '/'), `${source} 要導回首頁`);
}

// Demo deployment must stay process-, path-, and port-isolated from the App.
assert.match(demoManager, /ROOT="\$\{MUNEA_DEMO_ROOT:-\/home\/glows\/munea-demo\}"/);
assert.match(demoManager, /APP="\$\{ROOT\}\/flashhead_server\.py"/);
assert.match(demoManager, /refusing to signal pid \$\{pid\}: it is not the Demo process/);
assert.doesNotMatch(demoManager, /\b(?:pkill|killall)\b/i);
assert.match(demoDeploy, /\$RemoteRoot = '\/home\/glows\/munea-demo'/);
assert.match(demoDeploy, /MUNEA_FACE_PORT=8188/);
assert.match(demoDeploy, /MUNEA_FH_ALLOWED_CHARS=a05d,a06d/);
assert.doesNotMatch(demoDeploy, /\b(?:kill|pkill|killall|Stop-Process)\b/i);

console.log('PASS munea-b2b static pre-sales contracts (no web call demo)');

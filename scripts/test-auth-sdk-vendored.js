#!/usr/bin/env node
// 守門（2026-12-02）：登入套件跟著 App 一起打包，不在執行時從外部網站下載。
//   1) 放在 web/src/vendor/ 的檔案跟官方套件庫 2.45.4 的內容一模一樣（雜湊寫死在這裡，換版要一起換）
//   2) App 首頁與機構頁都在 auth.js 之前先載入它
//   3) 網頁資料夾與設定產生工具裡不再出現外部程式來源；auth.js 不載入外部網址
//   4) package.json 有登記同一個版本（每月套件弱點掃描才看得到它）
// 只讀檔、不連網。
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const crypto = require('crypto');

const root = path.resolve(__dirname, '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');
const failures = [];
const expect = (condition, message) => { if (!condition) failures.push(message); };

const VERSION = '2.45.4';
const DIR = `web/src/vendor/supabase-js-${VERSION}`;
const PINNED = {
  'supabase.js': '8596965fe918e656600a1b568d3a168f5c0d3d22a600886bb6f44a6555db01e7',
  '591.supabase.js': '9c305b77dab63dd79eb96efab9069366fb2255bd8731d6b862287558d2560406',
};

// 1) 內容沒被動過
for (const [name, want] of Object.entries(PINNED)) {
  let got = '';
  try { got = crypto.createHash('sha256').update(fs.readFileSync(path.join(root, DIR, name))).digest('hex'); } catch (error) { /* 缺檔 */ }
  expect(got === want, `${DIR}/${name} 跟官方 ${VERSION} 的內容不一樣（或檔案不見了）`);
}
expect(fs.existsSync(path.join(root, DIR, 'LICENSE')), `${DIR}/LICENSE 不見了（第三方套件要帶授權條款）`);

// 套件真的載得起來、給得出 createClient
try {
  const sandbox = { console, fetch, Headers, Request, Response, URL, URLSearchParams, AbortController, TextEncoder, TextDecoder,
    setTimeout, clearTimeout, setInterval, clearInterval, navigator: {}, location: { href: 'https://localhost/', protocol: 'https:' } };
  sandbox.self = sandbox; sandbox.window = sandbox; sandbox.globalThis = sandbox;
  sandbox.document = { currentScript: { tagName: 'SCRIPT', src: 'https://localhost/src/vendor/x/supabase.js' } };
  vm.runInNewContext(read(`${DIR}/supabase.js`), sandbox, { timeout: 5000 });
  expect(sandbox.supabase && typeof sandbox.supabase.createClient === 'function', '打包的登入套件載入後沒有 supabase.createClient');
} catch (error) {
  failures.push('打包的登入套件載入時出錯：' + error.message);
}

// 2) 載入順序
const index = read('web/index.html');
const vendorTag = `src="src/vendor/supabase-js-${VERSION}/supabase.js"`;
const vendorAt = index.indexOf(vendorTag);
const authAt = index.indexOf('src="src/auth.js');
const configAt = index.indexOf('src="src/auth-config.js"');
expect(vendorAt > 0 && authAt > vendorAt, 'index.html 沒有在 auth.js 之前載入打包的登入套件');
expect(configAt > 0 && configAt < authAt, 'index.html 的 auth-config.js 要排在 auth.js 前面');

const org = read('web/src/org.js');
const orgVendorAt = org.indexOf(`loadScript('src/vendor/supabase-js-${VERSION}/supabase.js')`);
const orgAuthAt = org.indexOf("loadScript('src/auth.js')");
expect(orgVendorAt > 0 && orgAuthAt > orgVendorAt, '機構頁（org.js）沒有在 auth.js 之前載入打包的登入套件');
const orgHtml = read('web/org.html');
const scriptSrc = (orgHtml.match(/script-src([^;]*);/) || [])[1] || '';
expect(scriptSrc.trim() === "'self'", `機構頁的程式來源政策應該只剩本站，現在是：${scriptSrc.trim()}`);

// 3) 不再有外部程式來源
const REMOTE_CODE = /cdn\.jsdelivr\.net|unpkg\.com|esm\.sh|cdnjs\.cloudflare\.com|skypack\.dev/;
const scanned = ['scripts/gen-auth-config.py', 'web/src/auth-config.js', 'web/src/auth-config.example.js'];
for (const dir of ['web', 'web/src']) {
  for (const name of fs.readdirSync(path.join(root, dir))) {
    if (/\.(html|js)$/.test(name)) scanned.push(`${dir}/${name}`);
  }
}
for (const file of scanned) {
  expect(!REMOTE_CODE.test(read(file)), `${file} 還有外部程式來源（CDN）`);
}
const auth = read('web/src/auth.js');
const loadFactory = (auth.match(/async function loadFactory\(cfg\) \{[\s\S]*?\n  \}/) || [])[0] || '';
expect(/if \(!cfg\.sdkUrl \|\| \/\^\(https\?:\)\?\\\/\\\/\/i\.test\(String\(cfg\.sdkUrl\)\)\) return null;/.test(loadFactory),
  'auth.js 的 loadFactory 沒有擋掉外部網址的 sdkUrl');
expect(loadFactory.indexOf('return null;') < loadFactory.indexOf('import(cfg.sdkUrl)') && loadFactory.includes('import(cfg.sdkUrl)'),
  'auth.js 在檢查之前就去載入 sdkUrl');

// 4) 套件清單有登記同一版
const pkg = JSON.parse(read('package.json'));
const listed = (pkg.devDependencies || {})['@supabase/supabase-js'] || (pkg.dependencies || {})['@supabase/supabase-js'];
expect(listed === VERSION, `package.json 要登記 @supabase/supabase-js ${VERSION}（現在是 ${listed || '沒有'}），每月掃描才看得到`);

if (failures.length) {
  console.error('FAIL vendored auth SDK guard');
  for (const message of failures) console.error(' - ' + message);
  process.exit(1);
}
console.log(`PASS vendored auth SDK guard (supabase-js ${VERSION}, ${scanned.length} files scanned for remote code)`);

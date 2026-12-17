#!/usr/bin/env node
/*
 * 守門（2026-12-17 · 資安檢測 L3 · 4.1.2.3.8／CWE-798）：安裝包裡不准有寫死的通行碼。
 *
 * 背景：App 以前內建一把全 App 共用的「薄門通行碼」（mnk_ 開頭），每個請求用 X-Munea-Key 帶出去。
 * 寫死在安裝包裡的東西誰都拆得出來，檢測基準不允許。現在雲端大門改認登入憑證，
 * 安裝包裡不再有這把碼，也不再有「自動帶這把碼」的程式。
 *
 * 這支掃三塊：
 *   1. web/ 底下所有會進安裝包的文字檔：不得出現 mnk_ 樣式、X-Munea-Key、MUNEA_APP_KEY、
 *      APP_KEY = 這類寫死值，也不得再有 window.MuneaAppKey 那個借鑰匙的掛點。
 *   2. iOS／Android 原生程式（版控裡的）：同樣不得出現通行碼樣式與 X-Munea-Key。
 *   3. 不進安裝包的網頁工具（後台、機構專區、巡檢頁、舊臉測試頁）：可以保留「帶通行碼」的寫法
 *      （值從本機設定或部署端給），但不准再有鑰匙的值。
 *
 * 哪些檔不進安裝包，以 scripts/ios-archive.sh 的移除清單為準，並核對 Android 的
 * android/app/build.gradle 排除規則沒有漏——兩邊清單對不上，這支也會紅。
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const WEB = path.join(ROOT, 'web');
const read = (file) => fs.readFileSync(file, 'utf8');
const rel = (file) => path.relative(ROOT, file).split(path.sep).join('/');

// ── 哪些檔不進安裝包 ─────────────────────────────────────────────────────────
const iosArchive = read(path.join(ROOT, 'scripts', 'ios-archive.sh'));
const removalBlock = iosArchive.match(/for relative_path in \\\n([\s\S]*?); do\n\s*rm -rf "\$ROOT\/ios\/App\/App\/public\/\$relative_path"/);
assert(removalBlock, 'scripts/ios-archive.sh 找不到「不進安裝包」的移除清單（格式改了，這支守門要跟著改）');
const EXCLUDED = [...removalBlock[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]);
assert(EXCLUDED.length >= 10, `移除清單只讀到 ${EXCLUDED.length} 項，讀法可能壞了`);
for (const must of ['admin.html', 'src/admin.js', 'org.html', 'src/org.js', 'selftest.html', 'flashhead-live-test.html', 'flashhead', 'org-portal.html']) {
  assert(EXCLUDED.includes(must), `scripts/ios-archive.sh 的移除清單少了 ${must}`);
}
const isExcluded = (webRelative) => EXCLUDED.some((entry) => webRelative === entry || webRelative.startsWith(entry + '/'));

// Android 用的是「檔名樣式」排除，確認上面每一項在 Android 也被排除。
const gradle = read(path.join(ROOT, 'android', 'app', 'build.gradle'));
const ignoreMatch = gradle.match(/ignoreAssetsPattern\s*=\s*'([^']+)'/);
assert(ignoreMatch, 'android/app/build.gradle 找不到 ignoreAssetsPattern');
const androidPatterns = ignoreMatch[1].split(':').filter((p) => p && !p.startsWith('!'));
const androidIgnores = (webRelative) => webRelative.split('/').some((segment, index, all) => androidPatterns.some((pattern) => {
  const isDirPattern = pattern.startsWith('<dir>');
  const body = isDirPattern ? pattern.slice(5) : pattern;
  if (isDirPattern && index === all.length - 1 && fs.existsSync(path.join(WEB, webRelative)) && !fs.statSync(path.join(WEB, webRelative)).isDirectory()) return false;
  const regex = new RegExp('^' + body.split('*').map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*') + '$');
  return regex.test(segment);
}));
for (const entry of EXCLUDED) {
  if (!fs.existsSync(path.join(WEB, entry))) continue;
  assert(androidIgnores(entry), `iOS 不打包 ${entry}，但 android/app/build.gradle 的排除規則沒有擋到它`);
}

// ── 列出檔案 ─────────────────────────────────────────────────────────────────
const TEXT_EXT = new Set(['.js', '.mjs', '.cjs', '.html', '.htm', '.css', '.json', '.svg', '.txt', '.xml', '.map', '.webmanifest', '.md', '.riv.json']);
function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else out.push(full);
  }
  return out;
}
const webFiles = walk(WEB).filter((file) => TEXT_EXT.has(path.extname(file).toLowerCase()));
const bundled = webFiles.filter((file) => !isExcluded(path.relative(WEB, file).split(path.sep).join('/')));
const outside = webFiles.filter((file) => isExcluded(path.relative(WEB, file).split(path.sep).join('/')));
assert(bundled.some((file) => rel(file) === 'web/src/app.js'), '掃描清單裡沒有 web/src/app.js，列檔壞了');
assert(bundled.some((file) => rel(file) === 'web/index.html'), '掃描清單裡沒有 web/index.html，列檔壞了');
assert(bundled.length > 30, `會進安裝包的文字檔只列到 ${bundled.length} 個，列檔可能壞了`);

// ── 1. 會進安裝包的網頁檔 ────────────────────────────────────────────────────
const BUNDLE_FORBIDDEN = [
  [/mnk_[A-Za-z0-9]/, 'mnk_ 開頭的通行碼樣式'],
  [/X-Munea-Key/i, '通行碼標頭 X-Munea-Key'],
  [/MUNEA_APP_KEY/, '通行碼常數名 MUNEA_APP_KEY'],
  [/\bAPP_KEY\s*=/, '寫死的 APP_KEY ='],
  [/MuneaAppKey/, '借通行碼的掛點 window.MuneaAppKey'],
];
function findings(files, rules) {
  const hits = [];
  for (const file of files) {
    const lines = read(file).split('\n');
    lines.forEach((line, index) => {
      for (const [pattern, label] of rules) {
        if (pattern.test(line)) hits.push(`${rel(file)}:${index + 1} ${label}`);   // 只報位置，不印內容（不把鑰匙印進紀錄）
      }
    });
  }
  return hits;
}
const bundleHits = findings(bundled, BUNDLE_FORBIDDEN);
assert.strictEqual(bundleHits.length, 0, '安裝包裡還有寫死的通行碼或帶通行碼的程式：\n  ' + bundleHits.join('\n  '));

// ── 2. 原生程式（版控裡的 iOS／Android 原始檔）─────────────────────────────────
let nativeFiles = [];
try {
  nativeFiles = execFileSync('git', ['ls-files', '-z', 'ios', 'android'], { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
    .split('\0').filter(Boolean)
    .filter((file) => /\.(swift|m|mm|h|java|kt|kts|gradle|xml|plist|json|properties|strings|entitlements|pbxproj|xcconfig)$/i.test(file))
    .map((file) => path.join(ROOT, file))
    .filter((file) => fs.existsSync(file));
} catch (e) {
  console.log('（略過原生程式掃描：這裡不是 git 工作目錄）');
}
const nativeHits = findings(nativeFiles, [BUNDLE_FORBIDDEN[0], BUNDLE_FORBIDDEN[1], BUNDLE_FORBIDDEN[2]]);
assert.strictEqual(nativeHits.length, 0, '原生程式裡有通行碼或帶通行碼的寫法：\n  ' + nativeHits.join('\n  '));

// ── 3. 不進安裝包的網頁工具：不准有鑰匙的值 ───────────────────────────────────
const VALUE_FORBIDDEN = [
  [/mnk_[A-Za-z0-9]{6,}/, 'mnk_ 開頭的鑰匙值'],
  [/\b[A-Z_]*KEY\s*=\s*['"][A-Za-z0-9_\-]{16,}['"]/, '寫死的鑰匙字串'],
];
const outsideHits = findings(outside, VALUE_FORBIDDEN);
assert.strictEqual(outsideHits.length, 0, '不進安裝包的網頁工具裡還有鑰匙的值：\n  ' + outsideHits.join('\n  '));

// ── 4. 新行為釘住：沒有票就不連、遠端臉的鑰匙只從本機設定讀 ─────────────────────
const app = read(path.join(WEB, 'src', 'app.js'));
const devKeyFn = app.slice(app.indexOf('function devAvatarKey() {'), app.indexOf('const AVATAR_HOST_SUFFIXES'));
assert(devKeyFn.includes("localStorage.getItem('munea.devAvatarKey')") && !/return\s+['"][^'"]+['"]/.test(devKeyFn)
  && /\/\^\[A-Za-z0-9_-\]\{8,128\}\$\/\.test\(k\) \? k : ''/.test(devKeyFn),
  'app.js 的 devAvatarKey() 必須只從本機設定 munea.devAvatarKey 讀、只收安全字元、沒有就是空字串');
// 臉主機健康檢查的網址：主機不在白名單就回空字串、不連（CodeQL js/client-side-request-forgery）
const healthFn = app.slice(app.indexOf('function avatarHealthUrl(base) {'), app.indexOf('const CALL_CONTROL_URL_DEFAULT'));
assert(/new URL\(/.test(healthFn) && /AVATAR_HOST_SUFFIXES\.some\(suffix => host\.endsWith\(suffix\)\)/.test(healthFn)
  && /if \(!known && !local\) return '';/.test(healthFn),
  'avatarHealthUrl() 必須先確認主機在白名單（與 index.html 的 connect-src 一致），不在就不連');
assert(!/fetch\(avatarHealthUrl\(/.test(app), '不可以把 avatarHealthUrl() 的結果直接丟給 fetch（空字串會打到自己這一頁）');
assert(/'munea\.devAvatarKey',/.test(app.slice(app.indexOf('const ACCOUNT_SCOPE_KEEP_KEYS = new Set(['), app.indexOf('const ACCOUNT_SCOPE_KEEP_PREFIXES'))),
  'munea.devAvatarKey 要列在登出保留清單 ACCOUNT_SCOPE_KEEP_KEYS（跟其他開發用連線設定同類）');
assert(/if \(!_callToken && !usesDevelopmentDirectCall\(\)\) \{ voiceCallFail\('voice_socket_connecting', 'call_token_missing'\); return false; \}/.test(app),
  '語音連線：沒拿到通話票就不連（開發直連例外）這一行不見了');
assert(/const _avatarAuth = _leaseToken \? \('token=' \+ encodeURIComponent\(_leaseToken\)\)/.test(app),
  '雲端臉 /offer 要優先用短效通話票');
// 擬真人臉整套只關不拆：三段結構要還在（預熱、喚醒、/offer）。
assert(/const h = a \? avatarHealthUrl\(a\) : '';\s*if \(h\) \{ n\+\+; fetch\(h, \{ mode: 'cors', cache: 'no-store' \}\)/.test(app), '撥號前暖身的雲端臉預熱被拆掉了（只能換鑰匙來源，結構要留）');
assert(/const healthUrl = avatarHealthUrl\(u\);/.test(app) && /const ping = \(\) => \(healthUrl \? fetch\(healthUrl, \{ mode: 'cors' \}\) : Promise\.resolve\(null\)\)/.test(app), 'Avatar.wake 的雲端臉喚醒被拆掉了（只能換鑰匙來源，結構要留）');
assert(/fetch\(u \+ '\/offer\?' \+ _avatarAuth \+ _cq/.test(app), '雲端臉 /offer 被拆掉了（只能換鑰匙來源，結構要留）');

console.log(`PASS 安裝包不含寫死的通行碼：掃了 ${bundled.length} 個會進安裝包的網頁檔、${nativeFiles.length} 個原生檔、${outside.length} 個不進安裝包的工具頁`);

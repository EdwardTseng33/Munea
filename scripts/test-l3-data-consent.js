#!/usr/bin/env node
// 資安檢測 L3：資料使用同意畫面（4.1.2.1.1 蒐集前同意／4.1.2.1.2 可拒絕蒐集／4.1.2.3.1 儲存前同意／4.1.2.3.2 可拒絕儲存）
// 鎖住四件事：畫面有明確的「同意／不同意」、關不掉、同意前不蒐集、四語文字齊全。
const fs = require('fs');
const path = require('path');
const assert = require('assert');

const root = path.join(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'web/index.html'), 'utf8');
const app = fs.readFileSync(path.join(root, 'web/src/app.js'), 'utf8');

// 1. 畫面：有同意、不同意、看完整說明三顆鍵；沒有把手也沒有關閉鍵（只能二選一）
const start = html.indexOf('id="dataConsentSheet"');
assert.ok(start > 0, '找不到資料使用同意畫面 #dataConsentSheet');
const end = html.indexOf('id="versionSheet"', start);
const sheet = html.slice(start, end);
for (const id of ['dataConsentAgree', 'dataConsentDecline', 'dataConsentDetail', 'dataConsentBack', 'dataConsentSignOut']) {
  assert.ok(sheet.includes('id="' + id + '"'), '同意畫面缺少 #' + id);
}
assert.ok(!sheet.includes('modal-grab'), '同意畫面不能有下拉把手（會被拖掉）');
assert.ok(!/mx-close|auth-close/.test(sheet), '同意畫面不能有關閉鍵（只能選同意或不同意）');
assert.ok((sheet.match(/<li>/g) || []).length >= 4, '同意畫面至少要列四類資料說明');

// 2. 同意前不蒐集：使用事件要先過同意檢查
const track = app.slice(app.indexOf('function trackProductEvent('), app.indexOf('function trackProductEvent(') + 400);
assert.ok(/if \(!hasDataConsent\(\)\) return Promise\.resolve\(null\);/.test(track), '使用事件沒有先檢查同意');

const post = app.slice(app.indexOf('async function brainPost('), app.indexOf('async function brainPost(') + 1600);
assert.ok(post.indexOf('brainRequestWouldBeRejected(url, headers)') > 0 && post.indexOf('brainRequestWouldBeRejected(url, headers)') < post.indexOf('fetch('), '往伺服器送資料的總出口要在送出前經過共用檢查點');

const gate = app.slice(app.indexOf('function brainRequestWouldBeRejected('), app.indexOf('function brainRequestWouldBeRejected(') + 400);
assert.ok(/if \(!hasDataConsent\(\)\) \{ dataConsentBlockedRequests \+= 1; return true; \}/.test(gate), '各支直接送出的請求共用的檢查點沒有先看同意');
const directFetches = (app.match(/fetch\(brainURL\(/g) || []).length;
const gated = (app.match(/brainRequestWouldBeRejected\(/g) || []).length - 1;   // 扣掉函式定義那一次
assert.ok(gated >= directFetches, '有直接送伺服器的請求沒經過共用檢查點：送出 ' + directFetches + ' 處、檢查 ' + gated + ' 處');

// 3. 同意才寫入同意紀錄；按不同意那段不得寫入任何儲存
const setup = app.slice(app.indexOf('function setupDataConsentControls()'), app.indexOf("document.addEventListener('DOMContentLoaded', setupDataConsentControls)"));
assert.ok(setup.length > 200, '找不到 setupDataConsentControls');
const declineBlock = setup.slice(setup.indexOf("$('#dataConsentDecline')"), setup.indexOf("$('#dataConsentBack')"));
assert.ok(declineBlock.length > 50 && !/storageSet|localStorage|trackProductEvent|brainPost/.test(declineBlock), '按「不同意」不可以寫入儲存或送出資料');
const agreeBlock = setup.slice(setup.indexOf("$('#dataConsentAgree')"), setup.indexOf("$('#dataConsentDecline')"));
assert.ok(/storageSet\(DATA_CONSENT_KEY/.test(agreeBlock), '按「同意」要留下同意紀錄（含版本與時間）');
assert.ok(/version: DATA_CONSENT_VERSION/.test(agreeBlock) && /agreedAt/.test(agreeBlock), '同意紀錄要帶版本與時間');
assert.ok(/signOutAuth\(\)/.test(setup) && /clearAccountScopedLocalData\(\)/.test(setup), '已登入的人按不同意後要能登出並清掉這支手機的資料');

// 4. 會出現的時機：開場三頁按「開始使用」之後、舊使用者啟動頁收掉之後；換頁不會把它關掉
assert.ok(/root\.hidden = true;\s*\n\s*showDataConsentIfNeeded\(\);/.test(app), '開場頁按「開始使用」後沒有接同意畫面');
assert.ok(/if \(needIntro\) openOnboardingIntro\(\);\s*\n\s*else showDataConsentIfNeeded\(\);/.test(app), '舊使用者開 App 沒有接同意畫面');
assert.ok(app.includes("if (m.id !== 'dataConsentSheet') m.classList.remove('show')"), '換頁會把同意畫面關掉');
assert.ok(/'munea\.consent\.data\.v1',/.test(app.slice(app.indexOf('const ACCOUNT_SCOPE_KEEP_KEYS'), app.indexOf('const ACCOUNT_SCOPE_KEEP_PREFIXES'))), '同意紀錄要列在登出保留清單');

// 5. 四語文字齊全、畫面上每個鍵都有對應
const keys = Array.from(new Set((sheet.match(/data-i18n="([^"]+)"/g) || []).map(s => s.slice(11, -1)))).concat(['consent.declinedCleared']);
assert.ok(keys.length >= 17, '同意畫面的文字鍵數量不對：' + keys.length);
for (const locale of ['zh-TW', 'en', 'ja', 'es']) {
  const catalog = JSON.parse(fs.readFileSync(path.join(root, 'web/src/i18n', locale + '.json'), 'utf8'));
  for (const key of keys) {
    assert.ok(typeof catalog[key] === 'string' && catalog[key].trim(), locale + ' 缺少 ' + key);
  }
}
const zh = JSON.parse(fs.readFileSync(path.join(root, 'web/src/i18n/zh-TW.json'), 'utf8'));
assert.ok(/不同意/.test(zh['consent.dataDecline']), '拒絕鍵要明寫「不同意」');
assert.ok(/存在這支手機/.test(zh['consent.dataPoint3Title']), '要明講資料會存在手機上（4.1.2.3.1）');

// 6. 同意畫面說的要跟實際做的一樣（2026-12-20）：對話會交給 Google 的 AI 處理，要點名；「不外流」做不到，不准寫回來
const CONSENT_FALSE = { 'zh-TW': /不外流/, en: /never shared/i, ja: /外部(への)?提供・?販売/, es: /nunca se (comparte|filtra)/i };
for (const locale of Object.keys(CONSENT_FALSE)) {
  const catalog = JSON.parse(fs.readFileSync(path.join(root, 'web/src/i18n', locale + '.json'), 'utf8'));
  for (const key of Object.keys(catalog).filter(k => k.startsWith('consent.'))) assert.ok(!CONSENT_FALSE[locale].test(catalog[key]), locale + ' 的 ' + key + ' 說得比實際好：' + catalog[key]);
  for (const key of ['consent.dataPoint1Body', 'consent.point1Title']) assert.ok(/Google/.test(catalog[key]), locale + ' 的 ' + key + ' 沒有講明會交給 Google 的 AI');
}
assert.ok(!/不外流/.test(html.slice(html.indexOf('id="consentSheet"'), end)), '同意畫面底稿還寫著「不外流」');

console.log('PASS test-l3-data-consent: 同意畫面有同意／不同意、關不掉、同意前不蒐集、四語 ' + keys.length + ' 句齊全');

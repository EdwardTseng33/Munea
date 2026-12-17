#!/usr/bin/env node
/* 守門：憑證綁定（資安檢測基準 V4.0 L3，4.1.4.2.2）。

   名單正本在 scripts/cert-pinning.js；這裡鎖住四件事：
     1. Android 設定檔在、跟正本一字不差、Manifest 有掛上去。
     2. 到期日這個保險還有效：不早於今天＋30 天、不晚於今天＋13 個月。
        ★ 這條在到期前 30 天會開始紅——代表該更新名單了，照說明文件「維護步驟」做，不要只把日期往後改。
     3. 沒有順手把既有行為改寬（明碼 http、信任使用者自己裝的憑證）。
     4. iOS 的 Info.plist 跟正本的決定一致（IOS_ENABLED 開就要有、關就不能有）。
   說明文件：docs/資安檢測-憑證綁定-2026-12-17.md（名單上每個雜湊都要在文件裡查得到來源）。 */
'use strict';

const fs = require('fs');
const path = require('path');
const pinning = require('./cert-pinning.js');

const DOC_PATH = path.join(__dirname, '..', 'docs', '資安檢測-憑證綁定-2026-12-17.md');
const failures = [];
function check(ok, message) {
  if (!ok) failures.push(message);
}
function read(file) {
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
}
const lf = (text) => String(text).replace(/\r\n/g, '\n');

// ---- 名單本身 ----
const DAY = 24 * 60 * 60 * 1000;
const today = Date.now();
const expires = Date.parse(pinning.PIN_EXPIRATION + 'T00:00:00Z');
check(/^\d{4}-\d{2}-\d{2}$/.test(pinning.PIN_EXPIRATION) && !Number.isNaN(expires), '到期日格式要是 yyyy-MM-dd');
check(expires - today >= 30 * DAY,
  '憑證綁定的到期日 ' + pinning.PIN_EXPIRATION + ' 剩不到 30 天：照 docs/資安檢測-憑證綁定-2026-12-17.md 的維護步驟更新名單');
check(expires - today <= 396 * DAY, '到期日不能超過今天起 13 個月（名單太久不更新，Google 換根時會出事）');

check(pinning.GOOGLE_ROOTS.length >= 21, 'Google 公布的根至少 21 張（2026-12-17 的 roots.pem），不能少');
const domains = pinning.PINNED_DOMAINS.map((d) => d.domain);
check(domains.includes('run.app'), '要綁 run.app（自家主機）');
check(domains.includes('supabase.co'), '要綁 supabase.co');
pinning.PINNED_DOMAINS.forEach((entry) => {
  const hashes = entry.pins.map((p) => p[1]);
  check(hashes.length >= pinning.GOOGLE_ROOTS.length, entry.domain + ' 的釘數不能少於 Google 根數');
  pinning.GOOGLE_ROOTS.forEach((root) => {
    check(hashes.includes(root[1]), entry.domain + ' 少了 Google 的根：' + root[0]);
  });
  check(new Set(hashes).size === hashes.length, entry.domain + ' 的名單有重複的雜湊');
  hashes.forEach((hash) => {
    check(/^[A-Za-z0-9+/]{43}=$/.test(hash) && Buffer.from(hash, 'base64').length === 32,
      entry.domain + ' 有一個雜湊不是 SHA-256（base64）：' + hash);
  });
});
// 目前線上實際用到的兩個根一定要在（2026-12-17 實查）
check((pinning.pinsForHost('munea-brain-491603544409.asia-east1.run.app') || []).some((p) => p[0] === 'GTS Root R1'), 'run.app 要有 GTS Root R1');
check((pinning.pinsForHost('fespbkdwafueyonppzwq.supabase.co') || []).some((p) => p[0] === 'GTS Root R4'), 'supabase.co 要有 GTS Root R4');
check(pinning.pinsForHost('api.open-meteo.com') === null, '第三方網域不綁');

// App 預設會連的自家主機與 Supabase 專案，都要列在 LIVE_HOSTS（--check-live 與上面的 iOS 檢查都靠它）
const appJs = read(path.join(__dirname, '..', 'web', 'src', 'app.js'));
const authConfig = read(path.join(__dirname, '..', 'web', 'src', 'auth-config.js'));
const defaultHosts = [];
[/const BRAIN_URL_DEFAULT = 'https:\/\/([^'/]+)'/, /const LIVE_VOICE_URL_DEFAULT = 'wss:\/\/([^'/]+)'/, /const CALL_CONTROL_URL_DEFAULT = 'https:\/\/([^'/]+)'/].forEach((re) => {
  const m = re.exec(appJs);
  check(!!m, 'web/src/app.js 找不到預設主機常數：' + re);
  if (m) defaultHosts.push(m[1]);
});
const supabaseHost = /url: 'https:\/\/([^'/]+)'/.exec(authConfig);
check(!!supabaseHost, 'web/src/auth-config.js 找不到 Supabase 網址');
if (supabaseHost) defaultHosts.push(supabaseHost[1]);
defaultHosts.forEach((host) => {
  check(pinning.LIVE_HOSTS.includes(host), 'App 預設會連 ' + host + '，但 scripts/cert-pinning.js 的 LIVE_HOSTS 沒有它');
  check(pinning.pinsForHost(host) !== null, 'App 預設會連 ' + host + '，但它不在任何綁定網域底下');
});

// ---- Android ----
const androidConfig = lf(read(pinning.ANDROID_CONFIG_PATH));
check(!!androidConfig, '找不到 android/app/src/main/res/xml/network_security_config.xml');
check(androidConfig === pinning.buildAndroidConfig(),
  'Android 設定檔跟名單正本對不上（手改過，或改了名單沒重寫）：跑 node scripts/cert-pinning.js --write');
check((androidConfig.match(/<pin-set expiration="(\d{4}-\d{2}-\d{2})">/g) || []).length === pinning.PINNED_DOMAINS.length,
  '每個綁定的網域都要有帶到期日的 pin-set');
check(!/<pin-set>/.test(androidConfig), 'pin-set 一定要有到期日（沒有到期日＝名單過時就把 App 鎖死）');
check(!/cleartextTrafficPermitted="true"/.test(androidConfig), '不准開放明碼 http');
check(!/src="user"/.test(androidConfig), '不准信任使用者自己裝的憑證');
check(!/<debug-overrides/.test(androidConfig), '不要加 debug-overrides（測試包連的也是真憑證，不需要）');
check(!/overridePins/.test(androidConfig), '不准用 overridePins 繞過綁定');
const manifest = read(pinning.ANDROID_MANIFEST_PATH);
check(/<application[^>]*android:networkSecurityConfig="@xml\/network_security_config"/.test(manifest),
  'AndroidManifest.xml 的 <application> 要掛 android:networkSecurityConfig="@xml/network_security_config"');
check(!/android:usesCleartextTraffic="true"/.test(manifest), 'AndroidManifest.xml 不准開 usesCleartextTraffic');

// ---- iOS ----
const plist = read(pinning.IOS_PLIST_PATH);
check(!!plist, '找不到 ios/App/App/Info.plist');
check(plist === pinning.applyIosBlock(plist, pinning.IOS_ENABLED),
  'Info.plist 的憑證綁定段落跟名單正本的決定對不上：跑 node scripts/cert-pinning.js --write');
if (pinning.IOS_ENABLED) {
  pinning.iosEntries().forEach((entry) => {
    check(plist.includes('<key>' + entry.domain + '</key>'), 'Info.plist 的 NSPinnedDomains 少了 ' + entry.domain);
  });
  check(/<key>NSPinnedCAIdentities<\/key>/.test(plist), 'Info.plist 要用 NSPinnedCAIdentities（綁憑證機構，不綁單張憑證）');
  check(!/<key>NSPinnedLeafIdentities<\/key>/.test(plist), 'Info.plist 不要綁單張憑證（NSPinnedLeafIdentities）：Google 約三個月換一張，會把 App 鎖死');
  // iOS 的「含子網域」只管到下一層：App 預設會連的每一台都要剛好落在某個綁定網域的下一層
  pinning.LIVE_HOSTS.forEach((host) => {
    check(pinning.iosCovers(host), 'iOS 的綁定網域蓋不到 ' + host + '（iOS 只管到下一層；在 scripts/cert-pinning.js 的 iosDomains 補上它的上一層）');
  });
} else {
  check(!/NSPinnedDomains/.test(plist), 'IOS_ENABLED 關著時 Info.plist 不能留 NSPinnedDomains（iOS 沒有到期保險）');
}
check(!/<key>NSAllowsArbitraryLoads<\/key>\s*<true\/>/.test(plist), 'Info.plist 不准開 NSAllowsArbitraryLoads');

// ---- 說明文件：每個雜湊都查得到來源 ----
const doc = read(DOC_PATH);
check(!!doc, '找不到 docs/資安檢測-憑證綁定-2026-12-17.md');
if (doc) {
  const seen = new Set();
  pinning.PINNED_DOMAINS.forEach((entry) => entry.pins.forEach((pin) => {
    if (seen.has(pin[1])) return;
    seen.add(pin[1]);
    check(doc.includes(pin[1]), '說明文件少了這個雜湊的來源：' + pin[0] + ' ' + pin[1]);
  }));
  check(doc.includes(pinning.PIN_EXPIRATION), '說明文件的到期日要跟正本一致：' + pinning.PIN_EXPIRATION);
}

if (failures.length) {
  console.error('FAIL 憑證綁定守門：');
  failures.forEach((f) => console.error('  - ' + f));
  process.exit(1);
}
console.log('PASS 憑證綁定守門：' + pinning.PINNED_DOMAINS.map((d) => d.domain + ' ' + d.pins.length + ' 個釘').join('、')
  + '，到期日 ' + pinning.PIN_EXPIRATION + '，iOS ' + (pinning.IOS_ENABLED ? '有寫入' : '不寫入'));

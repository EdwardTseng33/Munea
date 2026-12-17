#!/usr/bin/env node
/* 憑證綁定（資安檢測基準 V4.0 L3：4.1.4.2.2）的唯一正本。

   App 連自家主機與 Supabase 時，除了系統原本的憑證檢查，還要再確認
   「這條連線的憑證鏈上，有一張的公鑰在下面這份名單裡」。名單放的是憑證機構的根公鑰雜湊
   （公開資訊，不是鑰匙），不綁單張憑證——Google 的憑證約 3 個月就換一張。

   這支做四件事：
     node scripts/cert-pinning.js                  印出目前名單（網域、幾個釘、到期日）
     node scripts/cert-pinning.js --write          依名單重寫 Android 設定檔與 iOS 的 Info.plist 綁定段落
     node scripts/cert-pinning.js --hash <檔.pem>  算一包憑證裡每一張的公鑰雜湊（更新名單時用）
     node scripts/cert-pinning.js --check-live     實際連一次每台主機，確認它現在的憑證鏈在名單內

   只給雲端實驗用（scripts/android-pinning-smoke.sh／ios-pinning-smoke.sh 所在的流程）：
     --write --bogus      把每個釘換成對不上任何憑證的假雜湊（故意放錯，證明綁定真的會擋）
     --write --with-ios   不管 IOS_ENABLED 是開是關，都把綁定段落寫進 iOS 的 Info.plist

   守門：scripts/test-l3-cert-pinning.js。說明與維護步驟：docs/資安檢測-憑證綁定-2026-12-17.md。 */
'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const ANDROID_CONFIG_PATH = path.join(ROOT, 'android', 'app', 'src', 'main', 'res', 'xml', 'network_security_config.xml');
const ANDROID_MANIFEST_PATH = path.join(ROOT, 'android', 'app', 'src', 'main', 'AndroidManifest.xml');
const IOS_PLIST_PATH = path.join(ROOT, 'ios', 'App', 'App', 'Info.plist');

/* Android 的保險：過了這一天，綁定自動失效（退回只做系統原本的憑證檢查），不會把 App 鎖死。
   每次更新名單就往後推約 12 個月。守門測試在到期前 30 天會開始紅，提醒該更新了。 */
const PIN_EXPIRATION = '2027-12-15';

/* iOS 要不要寫進 Info.plist（NSAppTransportSecurity → NSPinnedDomains）。
   2026-12-17 在 iOS 16.4、17.5、18、26 的模擬器實測：App 網頁層的 fetch 與 WebSocket 都吃這個設定
   （證據在說明文件第 5 節），所以開著。
   ★ iOS 沒有到期保險：名單過時不會自動失效，要靠更新 App。要緊急停用就把這裡改成 false、
     重跑 --write、送新版。 */
const IOS_ENABLED = true;

/* 一、Google 公布「連 Google 服務的程式應該信任的全部根」：https://pki.goog/roots.pem
   2026-12-17 下載，21 張，檔案 SHA-256 ec989df46c8f4419ef2ee2517cad7619d555e4973f3307be697662aa2497e480。
   Google 明講憑證鏈不固定、可能換到名單裡任何一個根，所以 21 張全釘。 */
const GOOGLE_ROOTS = [
  ['GTS Root R1', 'hxqRlPTu1bMS/0DITB1SSu0vd4u/8l8TjPgfaAp63Gc='],
  ['GTS Root R2', 'Vfd95BwDeSQo+NUYxVEEIlvkOlWY2SalKK1lPhzOx78='],
  ['GTS Root R3', 'QXnt2YHvdHR3tJYmQIr0Paosp6t/nggsEGD4QJZ3Q0g='],
  ['GTS Root R4', 'mEflZT5enoR1FuXLgYYGqnVEoZvmf9c2bVBpiOjYQ0c='],
  ['GlobalSign R4', 'CLOmM1/OXvSPjw5UOYbAf9GKOxImEp9hhku9W90fHMk='],
  ['DigiCert Assured ID Root G2', '8ca6Zwz8iOTfUpc8rkIPCgid1HQUT+WAbEIAZOFZEik='],
  ['DigiCert Assured ID Root G3', 'Fe7TOVlLME+M+Ee0dzcdjW/sYfTbKwGvWJ58U7Ncrkw='],
  ['DigiCert Global Root G2', 'i7WTqTvh0OioIruIfFR4kMPnBqrS2rdiVPl/s2uC/CY='],
  ['DigiCert Global Root G3', 'uUwZgwDOxcBXrQcntwu+kYFpkiVkOaezL0WYEZ3anJc='],
  ['DigiCert Trusted Root G4', 'Wd8xe/qfTwq3ylFNd3IpaqLHZbh2ZNCLluVzmeNkcpw='],
  ['GlobalSign Root CA - R3', 'cGuxAXyFXFkWm61cF4HPWX8S0srS9j0aSqN0k4AP+4A='],
  ['GlobalSign ECC Root CA - R5', 'fg6tdrtoGdwvVFEahDVPboswe53YIFjqbABPAdndpd8='],
  ['GlobalSign Root CA - R6', 'aCdH+LpiG4fN07wpXtXKvOciocDANj0daLOJKNJ4fx4='],
  ['Go Daddy Root Certificate Authority - G2', 'Ko8tivDrEjiY90yGasP6ZpBU4jwXvHqVvQI0GS3GNdA='],
  ['Starfield Root Certificate Authority - G2', 'gI1os/q0iEpflxrOfRBVDXqVoWN3Tz7Dav/7IT++THQ='],
  ['COMODO ECC Certification Authority', '58qRu/uxh4gFezqAcERupSkRYBlBAvfcw7mEjGPLnNU='],
  ['COMODO RSA Certification Authority', 'grX4Ta9HpZx6tSHkmCrvpApTQGo67CYDnvprLg5yRME='],
  ['USERTrust ECC Certification Authority', 'ICGRfpgmOUXIWcQ/HXPLQTkFPEFPoDyjvH7ohhQpjzs='],
  ['USERTrust RSA Certification Authority', 'x4QzPSC810K5/cMjb05Qm4k3Bw5zBn4lTdO/nEW/Td4='],
  ['SSL.com Client RSA Root CA 2022', 'Og7FTBgyooHcMGImf9k3QpAI4chBs3tKeasb3Uy6V/8='],
  ['SSL.com Client ECC Root CA 2022', 'TDQyyYTGauKnVHQ5g8qJaeLxD0CGOE3Di4BgUyywvqc='],
];

/* 二、Google 的根目前由這張舊根交叉簽署（主機實際送出的鏈：*.a.run.app → WR2 → GTS Root R1 → GlobalSign Root CA）。
   舊手機的系統裡沒有 GTS 根時，鏈會一路接到這張，所以一起釘。來源：Mozilla 根憑證包（https://curl.se/ca/cacert.pem）。 */
const GOOGLE_CROSS_SIGNER = [
  ['GlobalSign Root CA (R1)', 'K87oWBWM9UZfyddvDfoxL+8lpNyoUB2ptGtn0fv6G2Q='],
];

/* 三、Supabase 的網域由 Cloudflare 代管憑證。2026-12-17 實查是 Google（supabase.co → WE1 → GTS Root R4），
   但 Cloudflare 公布它會在 Let's Encrypt、Google、SSL.com 之間換、備援用 Sectigo
   （https://developers.cloudflare.com/ssl/reference/certificate-authorities/），所以四家的根都要在名單裡。
   Google 與 Sectigo 的根在第一段已有；這裡補 Let's Encrypt、SSL.com 與它們的交叉簽署根。
   來源：Mozilla 根憑證包（https://curl.se/ca/cacert.pem）。 */
const CLOUDFLARE_EXTRA_ROOTS = [
  ['ISRG Root X1 (Let\'s Encrypt)', 'C5+lpZ7tcVwmwQIMcRtPbsQtWLABXhQzejna0wHFr8M='],
  ['ISRG Root X2 (Let\'s Encrypt)', 'diGVwiVYbubAI3RW4hB9xU8e/CH2GnkuvVFZE8zmgzI='],
  ['SSL.com TLS RSA Root CA 2022', 'K89VOmb1cJAN3TK6bf4ezAbJGC1mLcG2Dh97dnwr3VQ='],
  ['SSL.com TLS ECC Root CA 2022', 'G/ANXI8TwJTdF+AFBM8IiIUPEv0Gf6H5LA/b9guG4yE='],
  ['SSL.com Root Certification Authority RSA', '0cRTd+vc1hjNFlHcLgLCHXUeWqn80bNDH/bs9qMTSPo='],
  ['SSL.com Root Certification Authority ECC', 'oyD01TTXvpfBro3QSZc1vIlcMjrdLTiL/M9mLCPX+Zo='],
  ['Certum Trusted Network CA (SSL.com 的交叉簽署根)', 'qiYwp7YXsE0KKUureoyqpQFubb5gSDeoOoVxn6tmfrU='],
  ['Sectigo Public Server Authentication Root R46', 'Douxi77vs4G+Ib/BogbTFymEYq0QSFXwSgVCaZcI09Q='],
  ['Sectigo Public Server Authentication Root E46', 'sLVjNUaFYfW7n6EtgBeEpjOlcnBdNPMrZDRF36iwBdE='],
  ['AAA Certificate Services (Sectigo 的交叉簽署根)', 'vRU+17BDT2iGsXvOi76E7TQMcTLXAqj0+jGPdW7L1vM='],
];

/* 綁哪些網域。兩個都連子網域一起綁：
   - run.app：大腦、語音、通話總機都在 Google Cloud Run（*.run.app，憑證由 Google 代管）。
     run.app 是所有 Cloud Run 客戶共用的網域，所以這條綁定的意思是
     「憑證必須出自 Google 公布的那幾個根」，不是「必須是 Munea 那一張憑證」。
   - supabase.co：登入與即時通知（專案主機 fespbkdwafueyonppzwq.supabase.co）。 */
const PINNED_DOMAINS = [
  {
    domain: 'run.app',
    // iOS 的「含子網域」只管到下一層（2026-12-17 實測：寫 run.app 管不到 xxx.asia-east1.run.app，
    // 連原生連線都不擋），所以 iOS 要寫到主機的上一層：舊式網址 xxx.a.run.app 與
    // 新式網址 xxx.asia-east1.run.app（服務所在區域）。服務搬到別的區域要在這裡補那一區，
    // 沒補的話那台主機在 iOS 上就沒有綁定（不會連不上）。守門測試會檢查 LIVE_HOSTS 每一台都被蓋到。
    iosDomains: ['a.run.app', 'asia-east1.run.app'],
    note: '自家主機（Google Cloud Run：大腦、語音、通話總機）',
    pins: GOOGLE_ROOTS.concat(GOOGLE_CROSS_SIGNER),
  },
  {
    domain: 'supabase.co',
    note: 'Supabase（登入、即時通知；憑證由 Cloudflare 代管）',
    pins: GOOGLE_ROOTS.concat(GOOGLE_CROSS_SIGNER, CLOUDFLARE_EXTRA_ROOTS),
  },
];

/* --check-live 用：App 預設會連的主機（web/src/app.js 的預設常數與 web/src/auth-config.js）。 */
const LIVE_HOSTS = [
  'munea-brain-491603544409.asia-east1.run.app',
  'munea-voice-491603544409.asia-east1.run.app',
  'munea-call-control-fiu65jd4da-de.a.run.app',
  'fespbkdwafueyonppzwq.supabase.co',
];

function bogusPin(index) {
  return crypto.createHash('sha256').update('munea-deliberately-wrong-pin-' + index).digest('base64');
}

function domainsFor(options) {
  if (!options || !options.bogus) return PINNED_DOMAINS;
  let n = 0;
  return PINNED_DOMAINS.map((entry) => Object.assign({}, entry, {
    pins: entry.pins.map((pin) => ['故意放錯的假雜湊（原位置：' + pin[0] + '）', bogusPin(n++)]),
  }));
}

function buildAndroidConfig(options) {
  const lines = [
    '<?xml version="1.0" encoding="utf-8"?>',
    '<!-- 這份檔由 scripts/cert-pinning.js 產生，不要手改：改名單請改那支，再用 write 參數重跑那支（用法見該檔開頭）。',
    '     憑證綁定（資安檢測基準 V4.0 4.1.4.2.2）：連自家主機與 Supabase 時，憑證鏈上要有一張的公鑰在名單裡。',
    '     到期日是保險：過了那天綁定自動失效（退回系統原本的憑證檢查），不會把 App 鎖死。',
    '     說明與維護步驟：docs/資安檢測-憑證綁定-2026-12-17.md -->',
    '<network-security-config>',
    '    <!-- 其餘連線維持系統預設：不准明碼 http、只信任系統內建的憑證機構（不信任使用者自己裝的憑證）。 -->',
    '    <base-config cleartextTrafficPermitted="false">',
    '        <trust-anchors>',
    '            <certificates src="system" />',
    '        </trust-anchors>',
    '    </base-config>',
  ];
  domainsFor(options).forEach((entry) => {
    lines.push('    <!-- ' + entry.note + ' -->');
    lines.push('    <domain-config>');
    lines.push('        <domain includeSubdomains="true">' + entry.domain + '</domain>');
    lines.push('        <pin-set expiration="' + PIN_EXPIRATION + '">');
    entry.pins.forEach((pin) => {
      lines.push('            <!-- ' + pin[0] + ' -->');
      lines.push('            <pin digest="SHA-256">' + pin[1] + '</pin>');
    });
    lines.push('        </pin-set>');
    lines.push('    </domain-config>');
  });
  lines.push('</network-security-config>');
  return lines.join('\n') + '\n';
}

const IOS_BEGIN = '<!-- cert-pinning:begin（由 scripts/cert-pinning.js 產生，不要手改） -->';
const IOS_END = '<!-- cert-pinning:end -->';
const IOS_BLOCK_RE = /[ \t]*<!-- cert-pinning:begin[\s\S]*?<!-- cert-pinning:end -->\r?\n/;
const IOS_ANCHOR_RE = /(<key>NSAppTransportSecurity<\/key>\s*<dict>\r?\n)/;

/* iOS 用的網域清單：有 iosDomains 的那一筆拆成多筆（釘相同）。 */
function iosEntries(options) {
  const out = [];
  domainsFor(options).forEach((entry) => {
    (entry.iosDomains || [entry.domain]).forEach((domain) => out.push(Object.assign({}, entry, { domain })));
  });
  return out;
}

function buildIosBlock(options) {
  const t = '\t';
  const lines = [t + t + IOS_BEGIN, t + t + '<key>NSPinnedDomains</key>', t + t + '<dict>'];
  iosEntries(options).forEach((entry) => {
    lines.push(t + t + t + '<key>' + entry.domain + '</key>');
    lines.push(t + t + t + '<dict>');
    lines.push(t + t + t + t + '<key>NSIncludesSubdomains</key>');
    lines.push(t + t + t + t + '<true/>');
    lines.push(t + t + t + t + '<key>NSPinnedCAIdentities</key>');
    lines.push(t + t + t + t + '<array>');
    entry.pins.forEach((pin) => {
      lines.push(t + t + t + t + t + '<dict>');
      lines.push(t + t + t + t + t + t + '<key>SPKI-SHA256-BASE64</key>');
      lines.push(t + t + t + t + t + t + '<string>' + pin[1] + '</string>');
      lines.push(t + t + t + t + t + '</dict>');
    });
    lines.push(t + t + t + t + '</array>');
    lines.push(t + t + t + '</dict>');
  });
  lines.push(t + t + '</dict>');
  lines.push(t + t + IOS_END);
  return lines.join('\n') + '\n';
}

/* 回傳改好的 Info.plist 全文；enabled=false 就把那一段拿掉。只動自己那一段，其餘一個字不碰。 */
function applyIosBlock(plist, enabled, options) {
  const eol = plist.includes('\r\n') ? '\r\n' : '\n';
  const stripped = plist.replace(IOS_BLOCK_RE, '');
  if (!enabled) return stripped;
  if (!IOS_ANCHOR_RE.test(stripped)) throw new Error('Info.plist 找不到 NSAppTransportSecurity，不知道要放哪');
  return stripped.replace(IOS_ANCHOR_RE, (m) => m + buildIosBlock(options).replace(/\n/g, eol));
}

function spkiHashesFromPem(text) {
  const pems = String(text).match(/-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/g) || [];
  return pems.map((pem) => {
    const cert = new crypto.X509Certificate(pem);
    return {
      subject: cert.subject.replace(/\n/g, ', '),
      issuer: cert.issuer.replace(/\n/g, ', '),
      notAfter: cert.validTo,
      spki: spkiHashOfCert(cert),
    };
  });
}

function spkiHashOfCert(cert) {
  const der = cert.publicKey.export({ type: 'spki', format: 'der' });
  return crypto.createHash('sha256').update(der).digest('base64');
}

/* iOS 上這台主機會不會被綁到：網域本身，或剛好是某個綁定網域的下一層。 */
function iosCovers(host) {
  const parent = host.split('.').slice(1).join('.');
  return iosEntries().some((entry) => entry.domain === host || entry.domain === parent);
}

function pinsForHost(host) {
  const entry = PINNED_DOMAINS.find((d) => host === d.domain || host.endsWith('.' + d.domain));
  return entry ? entry.pins : null;
}

function checkLive(hosts) {
  const tls = require('tls');
  return Promise.all(hosts.map((host) => new Promise((resolve) => {
    const socket = tls.connect({ host, port: 443, servername: host, timeout: 15000 }, () => {
      const chain = [];
      let cert = socket.getPeerX509Certificate();
      const seen = new Set();
      while (cert && !seen.has(cert.fingerprint256)) {
        seen.add(cert.fingerprint256);
        chain.push({ subject: cert.subject.replace(/\n/g, ', '), spki: spkiHashOfCert(cert) });
        cert = cert.issuerCertificate;
      }
      socket.end();
      const pins = pinsForHost(host) || [];
      const hit = chain.map((c) => pins.find((p) => p[1] === c.spki)).find(Boolean);
      resolve({ host, ok: !!hit, matched: hit ? hit[0] : '', chain });
    });
    socket.on('timeout', () => { socket.destroy(); resolve({ host, ok: false, error: 'timeout', chain: [] }); });
    socket.on('error', (error) => resolve({ host, ok: false, error: String(error && error.message || error), chain: [] }));
  })));
}

module.exports = {
  ANDROID_CONFIG_PATH, ANDROID_MANIFEST_PATH, IOS_PLIST_PATH,
  PIN_EXPIRATION, IOS_ENABLED, GOOGLE_ROOTS, GOOGLE_CROSS_SIGNER, CLOUDFLARE_EXTRA_ROOTS, PINNED_DOMAINS, LIVE_HOSTS,
  buildAndroidConfig, buildIosBlock, iosEntries, applyIosBlock, spkiHashesFromPem, pinsForHost, iosCovers, checkLive,
};

if (require.main === module) {
  const argv = process.argv.slice(2);
  const has = (flag) => argv.includes(flag);
  if (has('--hash')) {
    const file = argv[argv.indexOf('--hash') + 1];
    if (!file) { console.error('用法：node scripts/cert-pinning.js --hash <檔.pem>'); process.exit(2); }
    spkiHashesFromPem(fs.readFileSync(file, 'utf8')).forEach((c) => {
      console.log([c.spki, c.subject, 'issuer: ' + c.issuer, 'notAfter: ' + c.notAfter].join(' | '));
    });
  } else if (has('--check-live')) {
    checkLive(LIVE_HOSTS).then((results) => {
      let bad = 0;
      results.forEach((r) => {
        if (!r.ok) bad += 1;
        console.log((r.ok ? 'PASS ' : 'FAIL ') + r.host + (r.ok ? '  命中：' + r.matched : '  ' + (r.error || '憑證鏈上沒有一張在名單裡')));
        r.chain.forEach((c) => console.log('       ' + c.spki + '  ' + c.subject));
      });
      process.exit(bad ? 1 : 0);
    });
  } else if (has('--write')) {
    const options = { bogus: has('--bogus') };
    fs.writeFileSync(ANDROID_CONFIG_PATH, buildAndroidConfig(options));
    console.log('已寫 ' + path.relative(ROOT, ANDROID_CONFIG_PATH) + (options.bogus ? '（故意放錯的假雜湊，只給實驗用，不可存檔）' : ''));
    const iosOn = IOS_ENABLED || has('--with-ios');
    const before = fs.readFileSync(IOS_PLIST_PATH, 'utf8');
    const after = applyIosBlock(before, iosOn, options);
    if (after !== before) fs.writeFileSync(IOS_PLIST_PATH, after);
    console.log('iOS Info.plist：' + (iosOn ? '已寫入綁定段落' : '不寫綁定段落') + (after === before ? '（檔案沒有變動）' : ''));
  } else {
    console.log('到期日（Android）：' + PIN_EXPIRATION + '；iOS 寫入：' + (IOS_ENABLED ? '是' : '否'));
    PINNED_DOMAINS.forEach((entry) => {
      console.log('\n' + entry.domain + '（含子網域）—— ' + entry.note + '：' + entry.pins.length + ' 個釘');
      entry.pins.forEach((pin) => console.log('  ' + pin[1] + '  ' + pin[0]));
    });
  }
}

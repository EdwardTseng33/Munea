'use strict';
// 啟動頁接開場頁不准閃到 App 首頁 · 守門測試（2026-08-10）
//
// Edward 真機回報：「品牌啟動頁完成後應該會直接接上 onboarding 頁，
// 但是這中間會閃現 app 頁面才到 onboarding 頁。」
//
// 原因是兩件事湊在一起：
//   ① 開場頁等啟動頁「淡出跑完 500ms」才顯示 —— 那半秒底下露出來的就是 App 首頁
//   ② 兩層 z-index 都是 90，而開場頁在畫面檔裡排比較後面 —— 同高時後面的蓋前面，
//      所以就算提早顯示開場頁，它也會直接蓋掉還在淡出的啟動頁，動畫等於沒播
//
// 修法必須兩件一起：開場頁在「開始淡出之前」就鋪好，且啟動頁要墊高一階。
// 實測（無視窗 Chrome，在淡出中途抽問畫面）：
//   修之前 開場頁還藏著=true   ← 露出 App 首頁
//   修之後 開場頁還藏著=false  ← 露出開場頁
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const APP_JS = fs.readFileSync(path.join(ROOT, 'web', 'src', 'app.js'), 'utf8');
const CSS = fs.readFileSync(path.join(ROOT, 'web', 'src', 'styles.css'), 'utf8');
const HTML = fs.readFileSync(path.join(ROOT, 'web', 'index.html'), 'utf8');

let failed = 0;
function check(name, ok, hint) {
  if (ok) { console.log('  OK  ' + name); return; }
  failed += 1;
  console.error('  紅  ' + name + (hint ? '\n      ' + hint : ''));
}

// ── ① 開場頁要在淡出「之前」鋪好 ──────────────────────────────────────────
const bootFn = APP_JS.slice(APP_JS.indexOf('function runBootSplash'));
const whole = bootFn.slice(0, bootFn.indexOf('\n}\n') + 3);
const body = whole.slice(whole.indexOf('const hold'));   // 平常那條路；保險絲那條路在 ⑤ 另外跑
const posOpen = body.indexOf('openOnboardingIntro()');
const posLeave = body.indexOf("classList.add('is-leaving')");

check('開場頁在啟動頁開始淡出之前就顯示',
  posOpen !== -1 && posLeave !== -1 && posOpen < posLeave,
  '又改回「淡出跑完才顯示開場頁」了——那半秒會露出 App 首頁');

// 淡出結束的那個 setTimeout 裡不可以再有 openOnboardingIntro
const tail = body.slice(posLeave);
check('淡出結束後不再重複開一次開場頁',
  tail.indexOf('openOnboardingIntro()') === -1,
  '開場頁被開兩次，捲動位置會被重設');

// ── ② 啟動頁要疊在開場頁上面 ─────────────────────────────────────────────
function zIndexOf(selector) {
  // 抓「最後一次」宣告，後面的會覆蓋前面的
  const re = new RegExp(selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') +
    '[^{}]*\\{[^}]*?z-index:\\s*(\\d+)', 'g');
  let m, last = null;
  while ((m = re.exec(CSS)) !== null) last = Number(m[1]);
  return last;
}
const zSplash = zIndexOf('.boot-splash');
const zOnb = zIndexOf('.onb');
check('啟動頁層級比開場頁高',
  zSplash !== null && zOnb !== null && zSplash > zOnb,
  `啟動頁 z-index=${zSplash}、開場頁 z-index=${zOnb}；同高或更低的話，` +
  '排在後面的開場頁會直接蓋掉還在淡出的啟動頁');

// ── ③ 這個修法建立在「開場頁排在啟動頁後面」這件事上，順序換了要重想 ────────
check('畫面檔裡啟動頁仍排在開場頁前面',
  HTML.indexOf('id="bootSplash"') < HTML.indexOf('id="onboarding"'),
  '兩塊的前後順序被調換了——層級的假設要重新確認');

// ── ④ 開場頁預設仍要是藏起來的（不然一開 App 就擋住整個畫面）──────────────
check('開場頁在畫面檔裡預設是藏起來的',
  /<div class="onb" id="onboarding" hidden>/.test(HTML),
  '開場頁預設顯示會擋住整個 App，也會癱瘓截圖驗收工具');

// ── ⑤ 手機很慢：保險絲先把啟動頁收掉，開場頁／同意畫面還是要出現（2026-12-20）────────
// 以前看到啟動頁已經藏起來就直接結束，兩個畫面整段沒出現。這裡把函式切出來真的跑一次。
function boot({ hidden, fused, seen, now = 500 }) {
  const opened = [];
  const waits = [];
  const splash = { hidden, dataset: fused ? { fused: '1' } : {}, classList: { add() {} } };
  new Function('$', 'window', 'performance', 'onboardingIntroSeen', 'openOnboardingIntro', 'showDataConsentIfNeeded',
    whole + '\nrunBootSplash();')(
    () => splash,
    { setTimeout(fn, ms) { waits.push(ms); fn(); } },
    { now: () => now }, () => seen, () => opened.push('開場三頁'), () => opened.push('同意畫面'));
  return { opened: opened.join(), wait: waits[0] };
}
check('慢手機第一次開：保險絲收掉啟動頁後，開場三頁照樣出現',
  boot({ hidden: true, fused: true, seen: false, now: 7500 }).opened === '開場三頁');
check('慢手機、看過介紹但還沒同意：同意畫面照樣出現',
  boot({ hidden: true, fused: true, seen: true, now: 7500 }).opened === '同意畫面');
check('啟動頁本來就藏著（畫面驗收工具）：不打開任何東西',
  boot({ hidden: true, fused: false, seen: false }).opened === '');
check('正常速度：開場頁只開一次、動畫照原本的長度播',
  boot({ hidden: false, seen: false }).opened === '開場三頁' && boot({ hidden: false, seen: false }).wait === 2400 &&
  boot({ hidden: false, seen: true }).wait === 1600);
check('載入花了 4.5 秒：少播一點，趕在保險絲之前接上，不露出首頁',
  boot({ hidden: false, seen: false, now: 4500 }).wait === 1000);
check('畫面檔的保險絲有留記號',
  /s\.hidden = true; s\.dataset\.fused = '1';/.test(HTML));

// ── ⑥ 原生啟動畫面、網頁元件底色、網頁啟動頁要同一個底色（2026-12-23）────────────────
// 12/19 新設計把頁面底從奶油 #F4F0E8 換成米白 #F7F7F3，原生那幾層沒跟上：
// 每次開 App 都會先奶油、再跳成米白，看起來就是開場閃一下（上架版 1.0.76）。
const ground = (/--ground:\s*(#[0-9A-Fa-f]{6})/.exec(CSS) || [])[1].toUpperCase();
const read = p => fs.readFileSync(path.join(ROOT, p), 'utf8');
const cap = JSON.parse(read('capacitor.config.json'));
const board = /key="backgroundColor" red="([\d.]+)" green="([\d.]+)" blue="([\d.]+)"/.exec(read('ios/App/App/Base.lproj/LaunchScreen.storyboard'));
const boardHex = '#' + board.slice(1, 4).map(v => Math.round(Number(v) * 255).toString(16).padStart(2, '0')).join('').toUpperCase();
check('開 App 那幾層底色都跟網頁啟動頁一樣（' + ground + '）',
  cap.plugins.SplashScreen.backgroundColor.toUpperCase() === ground &&
  (cap.ios.backgroundColor || '').toUpperCase() === ground &&
  boardHex === ground &&
  /name="munea_cream">(#\w{6})</.exec(read('android/app/src/main/res/values/colors.xml'))[1].toUpperCase() === ground,
  '改了 --ground 就要一起改：capacitor.config.json 兩處、iPhone LaunchScreen 與 Splash.imageset 九張底圖、Android colors.xml');
// 底圖是單色 PNG：解開第一個像素來比（八位元 RGB、每列一個濾波位元組）
const splashDir = 'ios/App/App/Assets.xcassets/Splash.imageset';
const pixels = fs.readdirSync(path.join(ROOT, splashDir)).filter(f => f.endsWith('.png')).map(f => {
  const png = fs.readFileSync(path.join(ROOT, splashDir, f));
  const idat = [];
  for (let at = 8; at < png.length;) {
    const size = png.readUInt32BE(at);
    if (png.toString('ascii', at + 4, at + 8) === 'IDAT') idat.push(png.subarray(at + 8, at + 8 + size));
    at += size + 12;
  }
  return '#' + require('zlib').inflateSync(Buffer.concat(idat)).subarray(1, 4).toString('hex').toUpperCase();
});
check('iPhone 啟動底圖九張也是同一個底色', pixels.length === 9 && pixels.every(p => p === ground), pixels.join(' '));

// ── ⑦ 原生啟動畫面還蓋著時，水滴先不落；收掉的那一刻才開始（2026-12-23）──────────────
const splashScript = HTML.slice(HTML.indexOf('window.muneaHideNativeSplash = function'), HTML.indexOf('/* 保險絲：啟動頁預設就是顯示的'));
function nativeCover(cap) {
  const marks = new Set();
  const win = { Capacitor: cap };
  new Function('window', 'document', splashScript)(win, { getElementById: () => ({ classList: { add: c => marks.add(c), remove: c => marks.delete(c) } }) });
  const before = marks.has('is-waiting');
  win.muneaHideNativeSplash();
  return [before, marks.has('is-waiting')].join();
}
check('安裝版：先停住，收掉原生畫面才播',
  nativeCover({ isNativePlatform: () => true, isPluginAvailable: () => true, Plugins: { SplashScreen: { hide() {} } } }) === 'true,false');
check('瀏覽器：沒有原生畫面，直接播', nativeCover(undefined) === 'false,false');
check('樣式檔真的會停住動畫', /\.boot-splash\.is-waiting \* \{ animation-play-state: paused/.test(CSS));

// ── ⑧ 安卓手機開深色模式，上下兩條也不變黑（2026-12-30；iPhone 的同一件事在 test-ios-scene-lifecycle.js 守）──────
const theme = /<style name="AppTheme\.NoActionBar" parent="([^"]+)">([\s\S]*?)<\/style>/.exec(read('android/app/src/main/res/values/styles.xml'));
check('安卓固定用淺色外觀，不跟著手機變深色', theme[1] === 'Theme.AppCompat.Light.NoActionBar', theme[1]);
check('安卓上下兩條的底色＝頁面底色', /"android:windowBackground">@color\/munea_cream</.test(theme[2]));
check('安卓時間和圖示固定用深色字', JSON.parse(read('capacitor.config.json')).plugins.SystemBars?.style === 'LIGHT');

console.log(failed ? `\n${failed} 項沒過` : '\n啟動頁 → 開場頁 · 守門全過');
process.exit(failed ? 1 : 0);

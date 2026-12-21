'use strict';
// Android 返回鍵守門（2026-12-15）。
// 病根：App 從來沒接返回鍵——按了完全沒反應，關不了彈窗、退不了子頁。
// 逐層實走在瀏覽器做過（見合併單說明）；這支鎖住不能被改壞的幾條規矩：
//   1. 只在 Android 註冊；有註冊就一定要自己處理「首頁→收到背景」，否則返回鍵又變成死鍵
//   2. 由上到下的順序：小窗 → 彈窗 → 全螢幕子頁 → 畫面層
//   3. 通話中按返回不掛斷
//   4. 一律按那一層自己的關閉鍵（各頁原本的收尾才會照跑）
const assert = require('assert');
const fs = require('fs');
const vm = require('vm');

const app = fs.readFileSync('web/src/app.js', 'utf8');
const body = app.match(/  function handleBackKey\(\) \{[\s\S]*?\n  \}/)?.[0];
assert(body, 'handleBackKey must exist in web/src/app.js');

// 1. 只在 Android 註冊，且首頁會把 App 收到背景
assert(/getPlatform\(\) === 'android'/.test(app), '返回鍵只在 Android 註冊');
assert(/addListener\('backButton'/.test(app), '要接 Capacitor 的 backButton 事件');
assert(/result === 'minimize'[\s\S]{0,120}minimizeApp\(\)/.test(app), '首頁按返回要把 App 收到背景，不能變死鍵');

// 2. 順序：小窗 → 彈窗 → 全螢幕子頁 → 引導頁 → 畫面層
const order = ["'mm-pts'", "'.modal-mask.show'", "'.reader-page.show'", "getElementById('onboarding')", "'.screen.active'"]
  .map((needle) => body.indexOf(needle));
assert(order.every((at) => at >= 0), '每一層都要處理到：' + order.join(','));
assert.deepEqual([...order].sort((a, b) => a - b), order, '由上到下的順序不能亂');

// 3＋4. 用假畫面實跑畫面層的判斷
function run({ screen, inCall = false, famSub = null, consent = false }) {
  const clicked = [];
  const el = (name) => ({ click() { clicked.push(name); }, getClientRects() { return [1]; } });
  const sandbox = {
    callConnected: inCall, callDialing: false, callPreflightPending: false,
    MouseEvent: function () {},
    showView: (id) => { clicked.push('showView:' + id); },
    $$: () => [],
    $: (sel) => el(sel),
    document: {
      getElementById: (id) => {
        if (id === 'onboarding') return { hidden: true };
        if (id === 'dataConsentSheet') return { classList: { contains: () => consent, remove() { clicked.push('consent-closed'); } } };
        return null;
      },
      querySelector(sel) {
        if (sel === '#medLightbox.show') return null;
        if (sel === '.screen.active') return { id: screen };
        if (famSub && sel.indexOf('#' + famSub + '.active') === 0) return el(sel.split(' ')[1]);
        return null;
      },
    },
  };
  vm.createContext(sandbox);
  vm.runInContext(body + '\nthis.result = handleBackKey();', sandbox);
  return { result: sandbox.result, clicked };
}

assert.deepEqual(run({ screen: 'chat', inCall: true }), { result: 'in-call', clicked: [] }, '通話中按返回不能掛斷、不能離開');
assert.deepEqual(run({ screen: 'chat' }), { result: 'chat', clicked: ['#chatExit'] }, '沒在通話＝按畫面上的 X（走原本的離開流程）');
assert.deepEqual(run({ screen: 'connect' }), { result: 'connect', clicked: ['#connectBack'] }, '連接裝置＝按它自己的返回（回來的那一頁）');
assert.deepEqual(run({ screen: 'family', famSub: 'viewMood' }), { result: 'family-sub', clicked: ['#moodBack'] });
assert.deepEqual(run({ screen: 'family', famSub: 'viewPerson' }), { result: 'family-sub', clicked: ['#personBack'] });
assert.deepEqual(run({ screen: 'family', famSub: 'viewBook' }), { result: 'family-sub', clicked: ['#bookBack'] });
assert.deepEqual(run({ screen: 'family' }), { result: 'home', clicked: ['showView:home'] });
assert.deepEqual(run({ screen: 'status' }), { result: 'home', clicked: ['showView:home'] });
assert.deepEqual(run({ screen: 'settings' }), { result: 'home', clicked: ['showView:home'] });
assert.deepEqual(run({ screen: 'home' }), { result: 'minimize', clicked: [] }, '首頁＝收到背景');
assert.deepEqual(run({ screen: 'settings', consent: true }), { result: 'minimize', clicked: [] }, '資料同意視窗不能被返回鍵關掉');

console.log('Android back key PASS：只在 Android 註冊、由上到下一層一層關、通話中不掛斷、首頁才收到背景');

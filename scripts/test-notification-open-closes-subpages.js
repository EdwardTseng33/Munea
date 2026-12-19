'use strict';
// 點通知要真的看得到目的頁（2026-12-15 實測抓到）。
// 病根：全螢幕子頁（通知中心、方案頁、條款、就診摘要）蓋在主頁上面；
// 通知帶人換頁時只換了底下的主頁，子頁還蓋著——看起來「按了沒反應」。
// 這支把 notify.js 的換頁邏輯取出來實跑，鎖住三件事：
//   1. 認得的連結：先收掉開著的全螢幕子頁，再換頁
//   2. 就診通知：先收別的子頁，再開就診摘要（摘要不能被蓋住）
//   3. 不認得的連結：畫面完全不動
const assert = require('assert');
const fs = require('fs');
const vm = require('vm');

const source = fs.readFileSync('web/src/notify.js', 'utf8');
function grab(pattern, label) {
  const hit = source.match(pattern);
  assert(hit, label + ' must exist in web/src/notify.js');
  return hit[0];
}
const pieces = [
  grab(/  function clickView\(view\) \{[\s\S]*?\n  \}/, 'clickView'),
  grab(/  var DEEP_LINK_ROUTES = \[[^\]]*\];/, 'DEEP_LINK_ROUTES'),
  grab(/  function closeFullScreenPages\(\) \{[\s\S]*?\n  \}/, 'closeFullScreenPages'),
  grab(/  function dataConsentPending\(\) \{[\s\S]*?\n  \}/, 'dataConsentPending'),
  grab(/  function routeDeepLink\(url\) \{[\s\S]*?\n  \}/, 'routeDeepLink'),
].join('\n');

function makeWorld({ openPages = ['notificationSettingsPage'], withVisitSummary = true, consentPending = false } = {}) {
  const log = [];
  const pages = openPages.map((id) => ({
    id,
    shown: true,
    ariaHidden: 'false',
    classList: { remove(name) { if (name === 'show') { this.owner.shown = false; log.push('close:' + id); } }, owner: null },
    setAttribute(name, value) { if (name === 'aria-hidden') this.ariaHidden = value; },
  }));
  pages.forEach((page) => { page.classList.owner = page; });
  const sandbox = {
    document: {
      querySelectorAll(selector) {
        if (selector === '.reader-page.show') return pages.filter((page) => page.shown);
        return [];
      },
      querySelector(selector) {
        const view = /data-view="(\w+)"/.exec(selector);
        return view ? { click() { log.push('tab:' + view[1]); } } : null;
      },
      getElementById() { return null; },
    },
    window: { __muneaDataConsentPending: () => consentPending },
    setTimeout: (fn) => fn(),
  };
  if (withVisitSummary) sandbox.window.__muneaOpenVisitSummary = (from) => { log.push('visit-summary:' + from); };
  vm.createContext(sandbox);
  vm.runInContext(pieces + '\nthis.route = routeDeepLink;', sandbox);
  return { route: sandbox.route, log, pages };
}

// 1. 通知中心開著，點一則用藥通知 → 先收通知中心，再到狀態頁
{
  const { route, log, pages } = makeWorld();
  assert.equal(route('munea://medications/today'), true);
  assert.deepEqual(log, ['close:notificationSettingsPage', 'tab:status']);
  assert.equal(pages[0].shown, false);
  assert.equal(pages[0].ariaHidden, 'true');
}

// 方案頁＋條款都開著，點家人消息 → 兩頁都收，再到家人頁
{
  const { route, log } = makeWorld({ openPages: ['planModal', 'readerPage'] });
  assert.equal(route('munea://family'), true);
  assert.deepEqual(log, ['close:planModal', 'close:readerPage', 'tab:family']);
}

// 家人帶話 → 聊聊；健康提醒 → 家人
{
  const relay = makeWorld();
  relay.route('munea://relay/abc');
  assert.equal(relay.log[relay.log.length - 1], 'tab:chat');
  const health = makeWorld();
  health.route('munea://health/alert');
  assert.equal(health.log[health.log.length - 1], 'tab:family');
}

// 2. 就診通知 → 先收通知中心，再開就診摘要（順序反了摘要就會被收掉或被蓋住）
{
  const { route, log } = makeWorld();
  assert.equal(route('munea://visits/next'), true);
  assert.deepEqual(log, ['close:notificationSettingsPage', 'visit-summary:notification']);
}

// 3. 不認得的連結、不是自家的連結 → 什麼都不動
{
  const { route, log, pages } = makeWorld();
  assert.equal(route('munea://unknown'), false);
  assert.equal(route('https://example.com'), false);
  assert.equal(route(''), false);
  assert.deepEqual(log, []);
  assert.equal(pages[0].shown, true);
}

// 4. 還沒按資料使用同意（2026-12-20）：他正在看隱私說明，這時點通知 → 什麼都不動，留著等他同意再帶過去。
//    以前條款頁會被直接收掉，同意視窗也不回來，等於沒同意就進了 App。
for (const link of ['munea://medications/today', 'munea://visits/next', 'munea://relay/abc', 'munea://family', 'munea://health/alert']) {
  const { route, log, pages } = makeWorld({ openPages: ['readerPage'], consentPending: true });
  assert.equal(route(link), false, link + '：沒同意前不可以換頁');
  assert.deepEqual(log, [], link + '：沒同意前畫面不可以動');
  assert.equal(pages[0].shown, true);
}
assert(/async function api\(path, body, retried\) \{\n    if \(dataConsentPending\(\)\) return null;/.test(source), '通知這條線的雲端請求也要先過同意');
assert(/addEventListener\('munea:data-consent-given'[\s\S]{0,120}handleOpen\(_pendingOpen\)/.test(source), '按了同意要把剛才那則通知補帶過去');
{
  const app = fs.readFileSync('web/src/app.js', 'utf8');
  assert(/window\.__muneaDataConsentPending = \(\) => !isStaticPreview\(\) && !hasDataConsent\(\);/.test(app), 'app.js 要把同意狀態交給 notify.js');
  assert(app.includes("new CustomEvent('munea:data-consent-given')"), '按同意時要通知 notify.js');
}

// 沒有子頁開著 → 行為跟以前一樣
{
  const { route, log } = makeWorld({ openPages: [] });
  route('munea://medications');
  assert.deepEqual(log, ['tab:status']);
}

console.log('Notification open PASS：點通知會先收掉蓋在上面的全螢幕子頁再換頁、就診摘要不被蓋住、不認得的連結不動畫面');

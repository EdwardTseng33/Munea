#!/usr/bin/env node
/* 幾個「畫面說的跟實際不一樣」（2026-12-24）：真的執行 app.js 的按鍵處理與 brainPost。
 *
 *   意見回饋：沒送出去也說「收到了」，還把他打的字清掉。檢舉家庭動態也一樣。
 *   移除家人：用名字找人，家裡兩位同名（或跟自己同名）會移錯。
 *   匯出資料、刪除帳號：主機要跑十幾張表，App 只等 6 秒就說失敗。
 *
 * 跑法：node scripts/test-feedback-remove-member-patience.js（要看改版前會不會失敗：MUNEA_APP_JS=舊的app.js）
 */
const assert = require('assert');
const fs = require('fs');
const vm = require('vm');
const { pickTopLevel, makeStorage, settle } = require('./app-sandbox');
let reachedEnd = false;
process.on('exit', () => { if (!reachedEnd) { console.error('沒跑到最後就結束了'); process.exitCode = 1; } });

const app = fs.readFileSync(process.env.MUNEA_APP_JS || 'web/src/app.js', 'utf8');
const zh = JSON.parse(fs.readFileSync('web/src/i18n/zh-TW.json', 'utf8'));
function cut(start, end) {
  const from = app.indexOf(start), to = app.indexOf(end, from);
  assert.ok(from >= 0 && to > from, '找不到：' + start);
  return app.slice(from, to);
}
const results = [];
async function check(name, run) {
  try { await run(); results.push(true); console.log('PASS ' + name); }
  catch (error) { results.push(false); console.log('FAIL ' + name + '\n     ' + String(error.message).split('\n')[0]); }
}
function node(extra) {
  const names = new Set();
  return Object.assign({ dataset: {}, value: '', textContent: '', disabled: false, hidden: false, innerHTML: '', on: {},
    classList: { add: n => names.add(n), remove: n => names.delete(n), contains: n => names.has(n), toggle() {} },
    addEventListener(name, fn) { this.on[name] = fn; }, setAttribute() {}, querySelectorAll: () => [] }, extra);
}
const muneaT = (key, fallback, values) => String(zh[key] || fallback).replace(/\{(\w+)\}/g, (all, name) => ((values || {})[name] === undefined ? all : values[name]));

// ── 意見回饋 ──
const FEEDBACK = cut("  if ($('#fbSend')) $('#fbSend').addEventListener('click'", '  // ===== App Store 評分彈窗');
function feedbackForm(reply, options = {}) {
  const form = { toasts: [], events: [], sent: [], photoCleared: 0 };
  const nodes = { '#fbSend': node({ textContent: '送出' }), '#fbText': node({ value: '字太小了' }), '#feedbackModal': node(), '#npsRow': node() };
  nodes['#feedbackModal'].classList.add('show');
  const world = { console, Promise, window: {}, document: { querySelector: () => null }, muneaT, cname: () => '寧寧', $: id => nodes[id] || null,
    _fbType: options.type || 'idea', _fbNps: null, _fbImage: 'data:image/jpeg;base64,xx', isLoggedIn: () => !options.guest,
    toast: text => form.toasts.push(text), trackProductEvent: name => form.events.push(name), fbClearPhoto: () => { form.photoCleared += 1; world._fbImage = null; },
    brainPost: async (path, body) => { form.sent.push(body); return reply(); } };
  vm.createContext(world);
  vm.runInContext(pickTopLevel(app, ['setBtnBusy', 'clearBtnBusy', 'feedbackNotSentText']) + '\n' + FEEDBACK, world);
  form.nodes = nodes; form.world = world;
  form.press = async () => { nodes['#fbSend'].on.click(); await settle(10); };
  return form;
}

// ── 檢舉家庭動態 ──
function feedWall(reply, guest) {
  const wall = { toasts: [], sent: [], pushed: [], disk: makeStorage({ 'munea.familyFeed2': JSON.stringify(['甲', '不當內容', '乙']) }), button: node({ textContent: '檢舉' }) };
  const world = { console, JSON, Date, Promise, Set, window: {}, localStorage: wall.disk, muneaT, isLoggedIn: () => !guest, syncOutboxOwner: () => (guest ? '' : 'u'),
    toast: text => wall.toasts.push(text), syncPush: (key, list) => wall.pushed.push(list), renderFamilyFeed() {},
    brainPost: async (path, body) => { wall.sent.push(body); return reply(); } };
  vm.createContext(world);
  vm.runInContext(pickTopLevel(app, ['setBtnBusy', 'clearBtnBusy', 'plain', 'loadFeed', '_feedReporting', 'feedbackNotSentText', 'reportFamilyFeedItem']) + '\nglobalThis.report = reportFamilyFeedItem;', world);
  wall.feed = () => wall.disk.json('munea.familyFeed2');
  wall.report = async idx => { world.report(idx, wall.button); await settle(10); };
  return wall;
}

// ── 移除家人 ──
const ROSTER = cut('  function renderFcRoster() {', '  // 平常只看得到「誰在圈裡」');
const REMOVE = cut("  if ($('#fcRoster')) $('#fcRoster').addEventListener('click'", '  // 免費也能加入別人的圈');
function circle(members) {
  const page = { list: members, calls: [] };
  const box = node();
  const world = { console, Promise, window: {}, muneaT, setTimeout: () => 0, $: id => (id === '#fcRoster' ? box : null),
    loadCircle: () => page.list, saveCircle: list => { page.list = list; }, circlePlan: () => 'free', circlePlanLabel: () => '', CIRCLE_LIMITS: { free: 4 },
    setCircleManaging() {}, personTint: () => '', muneaMemberInitial: m => m.name[0], muneaEscapeHtml: text => String(text), renderFamRoster() {}, updateSafetyCount() {},
    toast() {}, syncPullAll() {}, isLoggedIn: () => true, brainPost: async (path, body) => { page.calls.push(body); return { ok: true }; } };
  vm.createContext(world);
  vm.runInContext(ROSTER + '\n' + REMOVE + '\nrenderFcRoster();', world);
  // 照畫面真的畫出來的那幾顆按鍵去按，第 n 顆就是第 n 位（不含本人）
  page.remove = async index => {
    const tag = box.innerHTML.match(/<button[^>]*fc-remove[^>]*>/g)[index];
    const read = name => ((new RegExp(name + '="([^"]*)"').exec(tag) || [])[1] || '');
    const button = node({ dataset: { name: read('data-name'), personId: read('data-person-id') || undefined } });
    const event = { target: { closest: selector => (selector === '.fc-remove' ? button : null) } };
    box.on.click(event); box.on.click(event);
    await settle(10);
  };
  return page;
}

// ── 等待時間：用假的時鐘走，主機在第 answerAt 毫秒才回 ──
async function waitFor(path, answerAt) {
  let now = 0;
  let timers = [];
  const later = (fn, ms) => { const timer = { at: now + ms, fn }; timers.push(timer); return timer; };
  const world = { console, JSON, Promise, Set, Map, Date, AbortController, setTimeout: later, clearTimeout: timer => { timers = timers.filter(x => x !== timer); },
    window: {}, localStorage: { getItem: () => null }, isStaticPreview: () => false, hasDataConsent: () => true, waitForDataConsent: async () => {},
    muneaAuthHeaders: async base => base, brainRequestWouldBeRejected: () => false, brainURL: url => url, accountBootstrapPromise: null,
    fetch: (url, init) => new Promise((resolve, reject) => {
      init.signal.addEventListener('abort', () => reject(new Error('aborted')));
      later(() => resolve({ ok: true, status: 200, json: async () => ({ ok: true }) }), answerAt);
    }) };
  vm.createContext(world);
  vm.runInContext(pickTopLevel(app, ['BRAIN_GUEST_PATHS', 'BRAIN_PATIENCE', 'dataConsentHeld', 'accountScopeRetryFailedAt', 'accountScopeRetryOkAt', 'accountScopeAlreadyKnown', 'waitForAccountBootstrap', 'isAccountScopeMissing', 'brainPost'])
    + '\naccountScopeAlreadyKnown = () => true; globalThis.brainPost = brainPost;', world);
  const answer = world.brainPost(path, {});
  for (let i = 0; i < 20; i += 1) {
    await settle(1);
    const next = timers.sort((a, b) => a.at - b.at).shift();
    if (!next) break;
    now = next.at; next.fn();
  }
  return answer;
}

(async () => {
  await check('7 意見沒送出去：不說收到，文字、附圖、視窗都留著，可以再按一次', async () => {
    for (const reply of [() => null, () => ({ ok: false, error: 'busy' })]) {
      const form = feedbackForm(reply);
      await form.press();
      assert.deepStrictEqual(form.toasts, [zh['common.cloudRetryToast']], '畫面說：' + form.toasts);
      assert.strictEqual(form.nodes['#fbText'].value, '字太小了', '他打的字被清掉了');
      assert.ok(form.world._fbImage && form.nodes['#feedbackModal'].classList.contains('show'));
      assert.deepStrictEqual(form.events, []);
      assert.ok(!form.nodes['#fbSend'].disabled && form.nodes['#fbSend'].textContent === '送出');
      await form.press();
      assert.strictEqual(form.sent.length, 2);
    }
    const guest = feedbackForm(() => null, { guest: true });
    await guest.press();
    assert.deepStrictEqual(guest.toasts, [zh['notification.signInRequired']]);
  });

  await check('7 主機收下了：才說收到、才清掉；還在送的時候連按不會送兩次', async () => {
    let done;
    const form = feedbackForm(() => new Promise(resolve => { done = resolve; }));
    await form.press(); await form.press();
    assert.strictEqual(form.sent.length, 1, '同一則送了 ' + form.sent.length + ' 次');
    assert.deepStrictEqual(form.toasts, [], '主機還沒收下就說：' + form.toasts);
    done({ ok: true }); await settle(10);
    assert.strictEqual(form.toasts.length, 1);
    assert.strictEqual(form.nodes['#fbText'].value, '');
    assert.strictEqual(form.photoCleared, 1);
    assert.ok(!form.nodes['#feedbackModal'].classList.contains('show'));
    assert.deepStrictEqual(form.events, ['feedback_submitted']);
  });

  // ── 檢舉家庭動態 ──
  await check('檢舉 沒送出去：不說收到，那一則留著可以再檢舉一次', async () => {
    for (const reply of [() => null, () => ({ ok: false, error: 'busy' })]) {
      const wall = feedWall(reply);
      await wall.report(1);
      assert.deepStrictEqual(wall.toasts, [zh['common.cloudRetryToast']], '畫面說：' + wall.toasts);
      assert.deepStrictEqual(wall.feed(), ['甲', '不當內容', '乙']);
      assert.strictEqual(wall.disk.json('munea.feedReported'), null);
      assert.ok(!wall.button.disabled && wall.button.textContent === '檢舉');
      await wall.report(1);
      assert.strictEqual(wall.sent.length, 2);
    }
    const guest = feedWall(() => null, true);
    await guest.report(0);
    assert.deepStrictEqual(guest.toasts, [zh['notification.signInRequired']]);
  });
  await check('檢舉 主機收下才說收到、才收起來；等的時候動態換了位置也不會收錯別則，連按只送一次', async () => {
    let done;
    const wall = feedWall(() => new Promise(resolve => { done = resolve; }));
    await wall.report(1); await wall.report(1);
    assert.strictEqual(wall.sent.length, 1, '同一則送了 ' + wall.sent.length + ' 次');
    assert.deepStrictEqual(wall.toasts, [], '主機還沒收下就說：' + wall.toasts);
    wall.disk.setItem('munea.familyFeed2', JSON.stringify(['家人剛發的', '甲', '不當內容']));
    done({ ok: true }); await settle(10);
    assert.deepStrictEqual(wall.toasts, [zh['notification.reportedToast']]);
    assert.deepStrictEqual(wall.feed(), ['家人剛發的', '甲']);
    assert.deepStrictEqual(wall.pushed, [['家人剛發的', '甲']]);
    assert.ok(/檢舉/.test(wall.sent[0].category) && /不當內容/.test(wall.sent[0].text));
  });

  const people = () => [{ name: '美玲', self: true, personId: 'p-me' }, { name: '小明', personId: 'p-1' }, { name: '小明', personId: 'p-2' }, { name: '小明' }, { name: '美玲', personId: 'p-3' }];
  await check('8 兩位同名：移除的是按下去的那一位，另一位和本人都留著', async () => {
    const page = circle(people());
    await page.remove(1);
    assert.deepStrictEqual(page.calls.map(c => c.targetPersonId), ['p-2']);
    assert.deepStrictEqual(page.list.map(m => m.personId || m.name), ['p-me', 'p-1', '小明', 'p-3']);
  });
  await check('8 跟自己同名的家人：移除的是家人，不是自己', async () => {
    const page = circle(people());
    await page.remove(3);
    assert.deepStrictEqual(page.calls.map(c => c.targetPersonId), ['p-3']);
    assert.ok(page.list.some(m => m.self));
  });
  await check('8 只存在這支手機上的名字：照名字拿掉，不動到同名、有雲端編號的家人', async () => {
    const page = circle(people());
    await page.remove(2);
    assert.strictEqual(page.calls.length, 0);
    assert.deepStrictEqual(page.list.map(m => m.personId || m.name), ['p-me', 'p-1', 'p-2', 'p-3']);
  });

  await check('11 匯出資料、刪除帳號：主機第 25 秒才回也等得到；一般請求照舊 6 秒', async () => {
    for (const path of ['/privacy-export', '/account-deletion']) {
      assert.deepStrictEqual(await waitFor(path, 25000), { ok: true }, path + ' 太早放棄');
      assert.strictEqual(await waitFor(path, 31000), null, path + ' 不能一直等下去');
    }
    assert.strictEqual(await waitFor('/family-members', 7000), null);
  });

  reachedEnd = true;
  const failed = results.filter(ok => !ok).length;
  console.log(failed ? `回饋／檢舉／移除家人／等待時間：${failed}／${results.length} 項沒過` : `回饋／檢舉／移除家人／等待時間 PASS：${results.length} 項`);
  process.exit(failed ? 1 : 0);
})();

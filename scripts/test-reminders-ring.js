// 提醒到時間真的會響（2026-12-29 全盤調研抓到的四個洞）。由 test-notification-platform.js 最後呼叫。
//  A. iPhone 只排 60 則：藥再多，回診與家庭活動都要排得進去，被捨掉的只能是最晚的藥。
//     有結束日的藥，吃完就要停——就算設好之後再也沒打開 App。
//  B. 按了「好，開通知」：開之前設好的藥要當場排進手機，不必等 App 重開。
//  C. 用講的設提醒、通知沒開：通話中不跳視窗，回給寧寧的結果要帶實情；掛斷後才問，而且只問一次。
// notify.js 整支真的跑（假的手機外掛）；app.js 只切出要測的那一段。
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const read = (rel) => fs.readFileSync(path.resolve(__dirname, '..', rel), 'utf8');
const FAST = 20;   // 程式裡的等待縮短 20 倍
const quick = (fn, ms, ...args) => setTimeout(fn, (ms || 0) / FAST, ...args);
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
// 該發生的事：等到它發生（電腦忙也不誤判），最多 5 秒；不該發生的事才用固定時間等。
const until = async (happened) => { const from = Date.now(); while (!happened() && Date.now() - from < 5000) await wait(5); };
// 卡在半路時 Node 會安靜結束、看起來像通過：沒跑到最後一行就算失敗。
let finished = false;
process.on('exit', (code) => {
  if (!finished && !code) { console.error('Error: Reminders really ring stopped before the end'); process.exitCode = 1; }
});
const SETTINGS = 'munea.notification.settings.v1';
const THROTTLE = 'munea.notification.askInContext.';
const settings = (on, categories) => JSON.stringify({ pushEnabled: on, categories: categories || {} });
const dayKey = (offset) => {
  const d = new Date(); d.setDate(d.getDate() + offset);
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
};

function phone(status, seed, platform = 'ios') {
  const store = Object.assign({}, seed);
  const localStorage = {
    getItem: (k) => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = String(v); }, removeItem: (k) => { delete store[k]; },
  };
  const parts = {}, listeners = {}, synced = [], shown = [];
  const element = () => ({
    style: {}, dataset: {}, classList: { add: () => shown.push('card'), remove() {} }, addEventListener() {}, appendChild() {}, setAttribute() {},
    querySelector: (id) => (parts[id] = parts[id] || { textContent: '' }),
  });
  const document = {
    readyState: 'complete', visibilityState: 'visible', getElementById: () => null, querySelector: () => null, querySelectorAll: () => [],
    addEventListener: (name, fn) => { listeners[name] = fn; }, createElement: element, body: { appendChild() {} },
  };
  const state = { status };
  const Notify = {
    getPermissionStatus: async () => ({ status: state.status, granted: state.status === 'authorized' }),
    requestPermission: async () => { state.status = 'authorized'; return { granted: true, status: 'authorized' }; },
    registerRemoteNotifications: async () => ({ registered: true }),
    sync: async (arg) => { synced.push(arg.items); return { scheduled: arg.items.length }; },
    addListener: async () => ({ remove() {} }),
    getPendingLaunchNotification: async () => ({ notification: null }),
  };
  const words = JSON.parse(read('web/src/i18n/zh-TW.json'));
  const MuneaI18n = { current: () => 'zh-TW', t: (key, values, fallback) => (words[key] || fallback).replace(/\{(\w+)\}/g, (all, name) => (values && name in values ? values[name] : all)) };
  const window = { addEventListener() {}, dispatchEvent() {}, __muneaToast: () => shown.push('toast'), MuneaI18n,
    __muneaDataConsentPending: () => false };   // 已同意：開機流程當場跑完，不會晚半秒才替壞掉的程式補排一次
  if (platform === 'android') window.MuneaAndroidNotify = Object.assign({ available: () => true }, Notify);
  if (platform !== 'web') window.Capacitor = { getPlatform: () => platform, isNativePlatform: () => true, Plugins: platform === 'ios' ? { Notify } : {} };
  const context = {
    window, document, localStorage, console, setTimeout: quick, clearTimeout, Date, Intl, JSON, Math, Promise, Number, String, Array, Object, Error,
    CustomEvent: function () {},
  };
  context.globalThis = context;
  vm.createContext(context);
  vm.runInContext(read('web/src/notify.js'), context);
  return { context, notify: window.MuneaNotify, window, document, store, parts, listeners, synced, shown, state, scheduled: (count = 1) => until(() => synced.length >= count), last: () => Array.from(synced[synced.length - 1] || []) };
}

async function limitTests() {
  // 五個時段、吃 14 天＝70 則；再加 25 個月內的回診與活動
  const slots = ['早餐後', '午餐後', '晚餐後', '睡前'];
  const meds = slots.map((time, i) => ({ id: 'm' + i, name: '藥' + i, time, days: '14 天' }));
  meds.push({ id: 'daily', name: '長期藥', time: '早餐後', days: '長期' });
  const visits = [{ id: 'far', title: '回診', dateISO: dayKey(90), time: '10:00' }, { id: 'near', title: '回診', dateISO: dayKey(3), time: '10:00' }];
  const activities = Array.from({ length: 6 }, (_, i) => ({ id: 'a' + i, kind: 'event', title: '聚餐', dateISO: dayKey(5 + i), time: '18:00' }));
  const seed = {
    [SETTINGS]: settings(true), 'munea.meds': JSON.stringify(meds), 'munea.visits': JSON.stringify(visits), 'munea.activities': JSON.stringify(activities),
    'munea.routine': JSON.stringify({ b: '00:00' }),   // 不管幾點跑測試，今天早餐那則都已經過了
  };
  const ios = phone('authorized', seed);
  await ios.scheduled();
  const ids = ios.last().map((item) => item.id);
  assert.strictEqual(ids.length, 60, 'An iPhone gets at most 60 reminders');
  for (const id of ['visit-near', 'visit-far', 'act-a0', 'act-a5', 'med-recurring-早餐後']) assert(ids.includes(id), id + ' must never be pushed out by medicines');
  const at = (item) => new Date(item.year, item.month - 1, item.day, item.hour, item.minute).getTime();
  assert(ios.last().every((item) => item.repeats || at(item) > Date.now()), 'Reminders already past must not take a place');
  const all = phone('authorized', seed, 'android');
  await all.scheduled();
  const pills = (items) => items.filter((item) => item.eventType === 'medication_due' && !item.repeats && at(item) > Date.now());
  assert(all.last().length > 60, 'Android sorts and limits by itself, so it still receives everything');
  const kept = pills(ios.last()).map(at), dropped = pills(all.last()).map(at).filter((time) => !kept.includes(time));
  assert(dropped.length && Math.min(...dropped) > Math.max(...kept), 'Only the latest medicine reminders may be left out');

  // 活動再多，也不能反過來把這幾天的藥擠掉
  const busy = phone('authorized', Object.assign({}, seed, {
    'munea.activities': JSON.stringify(Array.from({ length: 80 }, (_, i) => ({ id: 'b' + i, kind: 'event', title: '聚餐', dateISO: dayKey(1 + i), time: '18:00' }))),
  }));
  await busy.scheduled();
  const soon = pills(all.last()).filter((item) => at(item) < Date.now() + 5 * 864e5).map((item) => item.id);
  const busyIds = busy.last().map((item) => item.id);
  assert.strictEqual(busyIds.length, 60);
  assert(soon.length >= 16 && soon.every((id) => busyIds.includes(id)), 'Many family events must not push out this week\'s medicines');

  // 家庭活動再多，也不能擠掉比較晚的回診（回診先排）
  const party = phone('authorized', Object.assign({}, seed, {
    'munea.activities': JSON.stringify(Array.from({ length: 20 }, (_, i) => ({ id: 'c' + i, kind: 'event', title: '聚餐', dateISO: dayKey(1 + i), time: '18:00' }))),
  }));
  await party.scheduled();
  const partyIds = party.last().map((item) => item.id);
  assert(partyIds.includes('visit-near') && partyIds.includes('visit-far'), 'Family events must not push out a later visit');

  // 有結束日的藥：設好之後完全不開 App，也要停在最後一天
  const course = async (days, options = {}) => {
    const p = phone('authorized', Object.assign({
      [SETTINGS]: settings(true),
      'munea.medStartDates.v1': JSON.stringify({ 'c|早餐後、晚餐後': dayKey(-(options.passed || 0)) }),
      'munea.meds': JSON.stringify([{ id: 'c', name: '血壓藥', time: '早餐後、晚餐後', days }].concat(options.more || [])),
    }, options.seed), options.platform);
    await p.scheduled();
    const items = p.last(), pillItems = items.filter((item) => item.eventType === 'medication_due');
    return { items, forever: pillItems.filter((item) => item.repeats), dated: pillItems.filter((item) => !item.repeats).sort((a, b) => at(a) - at(b)) };
  };
  const dayOf = (item) => new Date(item.year, item.month - 1, item.day, 12).toDateString();
  const lastDay = (offset) => { const d = new Date(); d.setDate(d.getDate() + offset); return d.toDateString(); };
  let r = await course('30 天');
  assert.strictEqual(r.forever.length, 0, 'A 30-day course must never repeat forever');
  assert.strictEqual(dayOf(r.dated[r.dated.length - 1]), lastDay(29), 'The last reminder is on the last day');
  r = await course('30 天', { seed: { 'munea.visits': JSON.stringify([visits[1]]) } });
  assert(r.forever.length === 0 && dayOf(r.dated[r.dated.length - 1]) === lastDay(29) && r.items.some((item) => item.id === 'visit-near'), 'One visit must not turn it into an endless reminder');
  // 差一兩則：照日期排，寧可少最後那一兩則，也不要變成不會停
  const soonVisits = (count) => ({ 'munea.visits': JSON.stringify(Array.from({ length: count }, (_, i) => ({ id: 'v' + i, title: '回診', dateISO: dayKey(3 + i), time: '10:00' }))) });
  r = await course('30 天', { seed: soonVisits(4) });
  assert(r.forever.length === 0 && r.dated.length === 56, 'A course that nearly fits must still stop by itself');
  // 回診很多、真的差好幾天：要把回診的名額算進去，不能讓最後幾天無聲無息消失
  r = await course('30 天', { seed: soonVisits(12) });
  assert(r.forever.length === 2 && r.items.filter((item) => item.id.startsWith('visit-')).length === 12, 'Places kept for visits count when deciding what fits');
  // 90 天、一天兩次：iPhone 排不下，先每天重複，鎖定畫面看得到到哪一天、但不寫藥名；快吃完時換回照日期
  const until = new Intl.DateTimeFormat('zh-TW', { month: 'short', day: 'numeric' }).format(new Date(lastDay(89)));
  r = await course('90 天');
  assert.strictEqual(r.dated.length, 0);
  assert(r.forever.length === 2 && r.forever.every((item) => item.publicBody.includes('到 ' + until + ' 為止') && !item.publicBody.includes('血壓藥')), 'An endless reminder must show its last day, without the medicine name');
  r = await course('90 天', { passed: 62 });
  assert(r.forever.length === 0 && dayOf(r.dated[r.dated.length - 1]) === lastDay(27), 'Once it fits, it must stop by itself');
  // 同一個時段還有長期藥：那一則本來就不會停，不能寫結束日
  r = await course('90 天', { more: [{ id: 'l', name: '長期藥', time: '早餐後', days: '長期' }] });
  const both = Object.fromEntries(r.forever.map((item) => [item.id, item.publicBody]));
  assert(!both['med-recurring-早餐後'].includes('為止') && both['med-recurring-晚餐後'].includes('為止'), 'A slot shared with a long-term medicine has no last day');
  // 排不下時先換最晚結束的那份，短的照日期
  r = await course('90 天', { more: [{ id: 's', name: '抗生素', time: '午餐後', days: '30 天' }] });
  assert(r.dated.length >= 29 && r.dated.every((item) => item.id.includes('午餐後')) && r.forever.length === 2, 'Only the longest course may repeat');
  // 安卓排得下就一律照日期；名額滿了也要留住很久以後的回診
  r = await course('90 天', { platform: 'android', seed: { 'munea.visits': JSON.stringify([{ id: 'later', title: '回診', dateISO: dayKey(100), time: '10:00' }]) } });
  assert(r.forever.length === 0 && r.dated.length >= 100 && r.items.length <= 120, 'Android has room, so nothing with an end date may repeat');
  assert(r.items.some((item) => item.id === 'visit-later'), 'Android must keep a far visit too');
  // 時間再長也不會把手機塞爆
  r = await course('3650 天', { platform: 'android' });
  assert(r.items.length <= 120);

  // 驗收清單：早晚各一次、吃 30 天的藥，加一筆三天後的回診（手機上要各自排得到）
  const month = phone('authorized', {
    [SETTINGS]: settings(true), 'munea.visits': JSON.stringify([visits[1]]),
    'munea.meds': JSON.stringify(['早餐後', '晚餐後'].map((time, i) => ({ id: 'h' + i, name: '血壓藥', time, days: '30 天' }))),
  });
  await month.scheduled();
  const monthIds = month.last().map((item) => item.id);
  assert(monthIds.includes('visit-near'), 'The visit in three days must still be scheduled');
  assert(monthIds.some((id) => id.includes('早餐後')) && monthIds.some((id) => id.includes('晚餐後')), 'Both daily medicines must be scheduled');
  assert(monthIds.length <= 60);

  // 過幾天才開始的藥（自己選幾點、一天多次、有天數），加上回診：開始前一則都不能響，最後一天要停，回診要在
  const later = async (meds, more = {}, platform = 'ios') => {
    const p = phone('authorized', Object.assign({ [SETTINGS]: settings(true), 'munea.meds': JSON.stringify(meds) }, more), platform);
    await p.scheduled();
    const items = p.last(), daily = items.filter((item) => item.repeats).map((item) => item.id);
    const days = (clock) => items.filter((item) => !item.repeats && item.id.startsWith('med-') && item.id.endsWith(clock)).sort((a, b) => at(a) - at(b)).map(dayOf);
    return { items, daily, days, has: (id) => items.some((item) => item.id === id) };
  };
  const range = (from, count) => Array.from({ length: count }, (_, i) => lastDay(from + i));
  const med = (id, time, days, start) => Object.assign({ id, name: '藥' + id, time, days }, start === undefined ? {} : { startDate: dayKey(start) });
  const clinic = { 'munea.visits': JSON.stringify(visits) };
  r = await later([med('p', '07:00', '14 天', 3), med('q', '13:00、20:30', '14 天', 3)], clinic);
  assert.deepStrictEqual(r.daily, [], 'A course that has not started must never repeat from today');
  for (const clock of ['07:00', '13:00', '20:30']) assert.deepStrictEqual(r.days(clock), range(3, 14), clock + ' rings from the first day to the last day');
  assert(r.has('visit-near') && r.has('visit-far') && r.items.length === 44);
  // 同一份藥排不下 60 則：回診照樣在，少的只能是最晚幾天
  r = await later([med('p', '07:00', '40 天', 3), med('q', '13:00、20:30', '40 天', 3)], clinic);
  assert(r.has('visit-near') && r.has('visit-far') && r.items.length === 60 && !r.daily.length);
  for (const clock of ['07:00', '13:00', '20:30']) assert.deepStrictEqual(r.days(clock).slice(0, 19), range(3, 19), 'Only the latest days may be left out');
  // 還沒開始的長期藥：設好就不開 App，也不會兩週後就安靜；但不能把有結束日的藥擠成「每天重複、不會停」
  r = await later([med('w', '08:00', '長期', 5)], clinic);
  assert(!r.daily.length && r.has('visit-far'));
  assert.deepStrictEqual(r.days('08:00'), range(5, 58), 'Spare places keep a long-term medicine ringing');
  r = await later([med('w', '08:00', '長期', 5), med('c', '00:00', '45 天', 0)], clinic);
  assert.deepStrictEqual(r.daily, [], 'A waiting medicine must not turn a course into an endless reminder');
  assert.deepStrictEqual([r.days('00:00').length >= 43, r.days('00:00').slice(-1)[0]], [true, lastDay(44)], 'The course still ends on its last day');
  r = await later([med('w', '08:00', '長期', 5), med('c', '00:00', '48 天', 0)], clinic);
  assert.deepStrictEqual(r.days('08:00'), range(5, 14), 'The waiting medicine keeps its first two weeks');
  // 兩種藥同一個時間：療程那幾天不算候補
  for (const shared of [[med('w', '08:00', '長期', 2), med('c', '08:00', '50 天', 2)], [med('c', '08:00', '50 天', 2), med('w', '08:00', '長期', 2)]]) {
    r = await later(shared.concat(med('d', '09:00', '40 天', 2)));
    assert(r.days('08:00').length === 30 && r.days('09:00').length === 30, 'A course sharing the time is not a spare');
  }
  r = await later([med('w', '08:00', '長期', 5)], clinic, 'android');
  assert(!r.daily.length && r.items.length === 120 && r.has('visit-far') && r.days('08:00')[0] === lastDay(5));

  // 沒超過就原樣送
  const few = phone('authorized', { [SETTINGS]: settings(true), 'munea.meds': JSON.stringify([meds[4]]), 'munea.visits': JSON.stringify(visits) });
  await few.scheduled();
  assert.deepStrictEqual(few.last().map((item) => item.id), ['med-recurring-早餐後', 'visit-far', 'visit-near']);

  // 回到 App 要重排一次（名額空出來、有天數的藥換排法）；通知沒開就不排
  const before = few.synced.length;
  few.listeners.visibilitychange();
  await few.scheduled(before + 1); await wait(120);
  assert.strictEqual(few.synced.length, before + 1, 'Coming back to the App must refresh the reminders');
}

async function acceptTests() {
  const p = phone('not_determined', { 'munea.meds': JSON.stringify([{ id: 'm1', name: '魚油', time: '早餐後', days: '長期' }]) });
  await wait(120);
  assert.strictEqual(p.synced.length, 0, 'Nothing can be scheduled before notifications are allowed');
  await p.notify.askInContext('medication');
  await p.parts['#pushAskAccept'].onclick();
  await p.scheduled();
  assert.deepStrictEqual(p.last().map((item) => item.id), ['med-recurring-早餐後'], 'The medicine set before saying yes must be scheduled right away');
  // 先排好了，雲端才回說用藥提醒是關的：手機要跟著拿掉
  const differs = phone('not_determined', { 'munea.meds': JSON.stringify([{ id: 'm1', name: '魚油', time: '早餐後', days: '長期' }]) });
  await wait(120);
  let answer;
  differs.window.MuneaAuth = { getAccessToken: async () => 'test' };
  differs.context.fetch = (url) => (String(url).includes('/notifications/settings') ? new Promise((resolve) => { answer = resolve; }) : Promise.reject(new Error('offline')));
  await differs.notify.askInContext('medication');
  differs.parts['#pushAskAccept'].onclick();
  await until(() => differs.last().length === 1 && answer);
  assert.strictEqual(differs.last().length, 1);
  answer({ ok: true, json: async () => ({ settings: { pushEnabled: true, categories: { medication: false, clinic: true, family: true, safety: true } } }) });
  await until(() => differs.last().length === 0);
  assert.strictEqual(differs.last().length, 0, 'When the cloud says medicine reminders are off, the phone must follow');
  // 手機還在排上一趟，設定又改了：兩趟不能交錯，最後要是最新的那一份
  const pill = { 'munea.meds': JSON.stringify([{ id: 'm1', name: '魚油', time: '早餐後', days: '長期' }]) };
  const turns = phone('authorized', Object.assign({ [SETTINGS]: settings(true) }, pill));
  await turns.scheduled(); await wait(60);
  let held = [], running = 0, overlapped = false, runs = 0;
  turns.window.Capacitor.Plugins.Notify.sync = async ({ items }) => {   // 跟真的手機一樣：先看、再拿掉、隔一下才加
    running += 1; overlapped = overlapped || running > 1;
    const wanted = Array.from(items, (item) => item.id);
    held = held.filter((id) => wanted.includes(id));
    await wait(runs ? 5 : 300);   // 電腦忙時第二趟也要來得及撞上；要短於 0.5 秒（手機沒回就不等，10 秒縮 20 倍）
    held = Array.from(new Set(held.concat(wanted)));
    running -= 1; runs += 1;
    return { scheduled: wanted.length };
  };
  turns.notify.sync();
  await until(() => running);
  turns.store['munea.meds'] = '[]';
  turns.notify.sync();
  await until(() => runs >= 2); await wait(60);
  assert(!overlapped && runs === 2, 'Only one round at a time');
  assert.deepStrictEqual(held, [], 'The newest settings must win');
  // 手機那一趟一直沒回：之後的還是要排得進去
  const silent = phone('authorized', Object.assign({ [SETTINGS]: settings(true) }, pill));
  await silent.scheduled(); await wait(60);
  let asked = 0;
  silent.window.Capacitor.Plugins.Notify.sync = () => { asked += 1; return asked === 1 ? new Promise(() => {}) : Promise.resolve({ scheduled: 1 }); };
  silent.notify.sync(); await until(() => asked === 1);
  silent.notify.sync(); await until(() => asked === 2);
  assert.strictEqual(asked, 2, 'One round that never answers must not stop every later one');
  // 按「好」的時候網路很慢或登入那一步壞掉：手機裡的提醒不靠雲端，照樣要當場排進去，也不能冒出沒接住的錯
  for (const getAccessToken of [() => new Promise(() => {}), async () => { throw new Error('offline'); }]) {
    const weak = phone('not_determined', { 'munea.meds': JSON.stringify([{ id: 'm1', name: '魚油', time: '早餐後', days: '長期' }]) });
    await wait(120);
    weak.window.MuneaAuth = { getAccessToken };
    await weak.notify.askInContext('medication');
    weak.parts['#pushAskAccept'].onclick();
    await weak.scheduled();
    assert(weak.synced.length && weak.last().length === 1, 'A slow or broken cloud must not stop the phone from scheduling');
  }
  const busy = phone('not_determined', {});
  await wait(60);
  assert.strictEqual(await busy.notify.askInContext('medication', () => false), false, 'Not free any more: tell the caller to try later');
  assert(!busy.shown.includes('card'), 'and show nothing');
}

async function noteTests() {
  const note = async (status, seed, kind = 'medication', platform) => {
    const p = phone(status, seed, platform);
    await wait(60);
    return p.notify.notRingingNote(kind);
  };
  const throttled = { [THROTTLE + 'medication']: String(Date.now()) };
  assert.strictEqual(await note('authorized', { [SETTINGS]: settings(true) }), '', 'Notifications on: nothing to say');
  assert.strictEqual(await note('not_determined', {}, 'medication', 'web'), '', 'A browser cannot know');
  assert.match(await note('not_determined', {}), /不會響.*掛斷以後，畫面會問/);
  assert.match(await note('authorized', { [SETTINGS]: settings(false) }), /不會響.*掛斷以後，畫面會問/);
  assert.match(await note('denied', { [SETTINGS]: settings(true) }), /不會響.*手機的設定/);
  // 掛斷後不會問的，就不能說會問：七天內說過「先不要」、只關了這一類
  for (const text of [
    await note('not_determined', throttled),
    await note('authorized', { [SETTINGS]: settings(true, { medication: false }) }),
  ]) { assert.match(text, /不會響.*通知中心/); assert(!/畫面會問/.test(text)); }
  assert.strictEqual(await note('authorized', { [SETTINGS]: settings(true, { medication: false }) }, 'clinic'), '', 'Only the switched-off kind stays silent');
}

async function callTests() {
  const app = read('web/src/app.js');
  const from = app.indexOf('const VOICE_REMINDER_KIND'), to = app.indexOf('/* ===== VoiceProvider');
  assert(from > 0 && to > from, 'The voice reminder block must exist');
  // 存提醒那件事要直接交進去（不能先等完再查通知），主機只等 8 秒
  assert(app.includes('result = await withRingNote(o.action, window.__muneaHandleVoiceAction('), 'Every voice action result must pass through withRingNote');
  const start = () => {
    const asked = [], page = { open: null, busy: { hidden: true } };
    const box = {
      window: { MuneaNotify: {
        notRingingNote: async () => box.note,
        askInContext: async (kind, stillFree) => { if (box.checking) await box.checking(); if (!stillFree()) return false; asked.push(kind); },
      } },
      document: { visibilityState: 'visible', getElementById: () => page.busy, querySelector: () => page.open },
      planAskUserId: () => box.who, who: 'a',
      callConnected: true, callDialing: false, callPreflightPending: false, note: '不會響', setTimeout: quick, clearTimeout, Promise, Object,
    };
    vm.createContext(box);
    vm.runInContext(app.slice(from, to) + ';this.ring = withRingNote;', box);
    return { box, asked, page };
  };
  const saved = { ok: true, name: '魚油' };
  const plain = (value) => Object.assign({}, value);

  const one = start();
  assert.deepStrictEqual(plain(await one.box.ring('set_medication_reminder', saved)), { ok: true, name: '魚油', willRing: false, message: '不會響' });
  await one.box.ring('set_clinic_reminder', { ok: true });
  await wait(200);
  assert.deepStrictEqual(one.asked, [], 'No question while still on the phone');
  one.box.callConnected = false; one.box.callDialing = true; await wait(200);        // 掛斷又馬上撥，第二通沒接成
  assert.deepStrictEqual(one.asked, [], 'Dialing again: wait');
  one.box.callDialing = false; one.page.open = {}; await wait(200);                  // 分鐘用完的視窗還開著
  assert.deepStrictEqual(one.asked, [], 'Another window is open: wait');
  one.page.open = null; one.page.busy.hidden = false; await wait(200);
  assert.deepStrictEqual(one.asked, [], 'The disconnected card is open: wait');
  one.page.busy.hidden = true; one.box.document.visibilityState = 'hidden'; await wait(200);
  assert.deepStrictEqual(one.asked, [], 'He is not looking: wait');
  one.box.document.visibilityState = 'visible'; await until(() => one.asked.length);
  assert.deepStrictEqual(one.asked, ['medication'], 'Ask once after the call, even when the next call never connected');
  await wait(200);
  assert.deepStrictEqual(one.asked, ['medication'], 'Never ask twice for the same call');

  // 掛斷比查通知快：一樣要問到
  const quickHangUp = start();
  const late = quickHangUp.box.ring('set_medication_reminder', saved);
  quickHangUp.box.callConnected = false;
  await late; await until(() => quickHangUp.asked.length);
  assert.deepStrictEqual(quickHangUp.asked, ['medication'], 'Hanging up before the check is done must not lose the question');

  // 查手機權限那一下他又打了電話：不跳，講完再問
  const redial = start();
  redial.box.callConnected = false;
  redial.box.checking = async () => { redial.box.callConnected = true; redial.box.checking = null; };
  await redial.box.ring('set_medication_reminder', saved); await wait(200);
  assert.deepStrictEqual(redial.asked, [], 'A call that starts during the check must not be interrupted');
  redial.box.callConnected = false; await until(() => redial.asked.length);
  assert.deepStrictEqual(redial.asked, ['medication']);

  // 換了帳號：不拿上一個人的事問他
  const other = start();
  await other.box.ring('set_medication_reminder', saved);
  other.box.who = 'b'; other.box.callConnected = false; await wait(200);
  other.box.who = 'a'; await wait(200);
  assert.deepStrictEqual(other.asked, [], 'The next account must not get the last one\'s question');

  const swapped = start();       // 查手機權限那一下剛好換人，也一樣
  swapped.box.callConnected = false;
  swapped.box.checking = async () => { swapped.box.who = 'b'; };
  await swapped.box.ring('set_medication_reminder', saved); await wait(250);
  assert.deepStrictEqual(swapped.asked, [], 'Switching accounts during the check must not show it to the next person');

  // 存到一半換人：上一個人的事不能問到新的人
  const midSave = start();
  midSave.box.callConnected = false;
  await midSave.box.ring('set_medication_reminder', new Promise((resolve) => setTimeout(() => { midSave.box.who = 'b'; resolve(saved); }, 30)));
  await wait(250);
  assert.deepStrictEqual(midSave.asked, [], 'The question belongs to whoever set the reminder');

  // 上一個人還沒問的，不能吃掉新的人的
  const next = start();
  await next.box.ring('set_medication_reminder', saved);
  next.box.who = 'b';
  await next.box.ring('set_clinic_reminder', { ok: true });
  next.box.callConnected = false;
  await until(() => next.asked.length); await wait(200);
  assert.deepStrictEqual(next.asked, ['clinic'], 'A leftover question must not swallow the next person\'s');

  // 手機那一次查詢一直沒回：不能從此都問不到；後來才回的也不能再跳一次
  const stuck = start();
  let release;
  stuck.box.callConnected = false;
  stuck.box.checking = () => { stuck.box.checking = null; return new Promise((resolve) => { release = resolve; }); };
  await stuck.box.ring('set_medication_reminder', saved);
  await until(() => stuck.asked.length);
  release(); await wait(200);
  assert.deepStrictEqual(stuck.asked, ['medication'], 'A check that never answers must not block the question, nor ask twice');

  // 兩次查詢都卡住、同一刻才回：只能有一次跳出來
  const both = start();
  let releaseBoth, waiting = 0;
  const gate = new Promise((resolve) => { releaseBoth = resolve; });
  both.box.callConnected = false;
  both.box.checking = () => { waiting += 1; return gate; };
  await both.box.ring('set_medication_reminder', saved);
  await until(() => waiting >= 2);
  releaseBoth(); await wait(200);
  assert.deepStrictEqual(both.asked, ['medication'], 'Two late checks must not ask twice');

  // 上一個人的查詢很晚才回：不能蓋掉新的人正在等的那一件
  const late2 = start();
  let answerA;
  late2.box.window.MuneaNotify.notRingingNote = () => new Promise((resolve) => { answerA = resolve; });
  await late2.box.ring('set_medication_reminder', saved);
  late2.box.who = 'b';
  late2.box.window.MuneaNotify.notRingingNote = async () => '不會響';
  await late2.box.ring('set_clinic_reminder', saved);
  answerA('不會響'); await wait(20);
  late2.box.callConnected = false;
  await until(() => late2.asked.length); await wait(200);
  assert.deepStrictEqual(late2.asked, ['clinic'], 'A late answer for the last person must not replace the next one\'s');

  // 通知在等的時候已經打開了：不用問，也不再看
  const opened = start();
  let looked = 0;
  opened.box.callConnected = false;
  opened.box.window.MuneaNotify.askInContext = async () => { looked += 1; };
  await opened.box.ring('set_medication_reminder', saved);
  await until(() => looked); await wait(250);
  assert.strictEqual(looked, 1, 'Nothing left to ask: stop looking');

  // 手機答得慢（超過 1 秒）：先回「存好了」，掛斷後還是要問
  const lateAnswer = start();
  lateAnswer.box.callConnected = false;
  lateAnswer.box.window.MuneaNotify.notRingingNote = () => new Promise((resolve) => setTimeout(resolve, 150, '不會響'));
  assert.strictEqual(await lateAnswer.box.ring('set_medication_reminder', saved), saved);
  await until(() => lateAnswer.asked.length);
  assert.deepStrictEqual(lateAnswer.asked, ['medication'], 'A late answer must still lead to the question');

  // 查通知跟存提醒同時走：存好的那一刻就要回，不能這時才去查、也不能再等
  const slow = start();
  let checking = false, checkedFirst = false, later = false;
  slow.box.window.MuneaNotify.notRingingNote = async () => { checking = true; return '不會響'; };
  const told = await slow.box.ring('set_medication_reminder', new Promise((resolve) => setTimeout(() => {
    checkedFirst = checking; resolve(saved); setImmediate(() => { later = true; });
  }, 120)));
  assert(checkedFirst && !later, 'A slow save must not be delayed further by the notification check');
  assert.strictEqual(told.willRing, false);
  slow.box.callConnected = false;   // 講完了，讓它問完收工

  // 沒存成、會響、不是提醒、手機沒回答、查的時候出錯：原樣回去，也不問
  const calm = start();
  calm.box.callConnected = false;
  const failed = { ok: false, error: 'medication_name_or_slots_required' };
  assert.strictEqual(await calm.box.ring('set_medication_reminder', failed), failed);
  assert.strictEqual(await calm.box.ring('add_care_question', saved), saved);
  calm.box.note = '';
  assert.strictEqual(await calm.box.ring('set_medication_reminder', saved), saved);
  calm.box.window.MuneaNotify.notRingingNote = () => new Promise(() => {});
  assert.strictEqual(await calm.box.ring('set_medication_reminder', saved), saved);
  calm.box.window.MuneaNotify.notRingingNote = async () => { throw new Error('plugin'); };
  assert.strictEqual(await calm.box.ring('set_medication_reminder', saved), saved);
  await wait(200);
  assert.deepStrictEqual(calm.asked, []);
}

(async () => {
  await Promise.all([limitTests(), acceptTests(), noteTests(), callTests()]);
  finished = true; console.log('Reminders really ring: ALL PASS');
})().catch((error) => { console.error(error); process.exit(1); });

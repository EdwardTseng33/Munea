#!/usr/bin/env node
/* 她接起電話先關心的那一件＋「他說吃了就替他打勾」——2026-12-21
 *
 * 把 app.js 那一段與整支 medication.js 放進沙盒真的跑：
 *   Part A 什麼時候問、問哪一件、同一天不重複問、送出去的只有代號
 *   Part B 打勾：只勾那一餐、太早不勾、沒那餐的藥不假裝成功、重說一次不出錯
 *   Part C 兩邊接線：App 有帶 cap_dose、伺服器有接；家人的話排前面
 * 跑法：node scripts/test-care-opening.js（不需網路、不需鑰匙）
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.resolve(__dirname, '..');
const read = p => fs.readFileSync(path.join(root, p), 'utf8');
const app = read('web/src/app.js');
const voice = read('engine/live_voice_server.py');
let checks = 0;
function expect(ok, message) { checks += 1; if (!ok) throw new Error(message); }
function slice(start, end) {
  const from = app.indexOf(start);
  if (from < 0) throw new Error('抽取失敗：找不到 ' + start);
  const to = app.indexOf(end, from);
  if (to < 0) throw new Error('抽取失敗：找不到結尾 ' + end);
  return app.slice(from, to);
}
const block = [
  slice("const CARE_OPENING_KEY = 'munea.careOpening';", '// 聊聊語音收到 AI 的「幫你做進 App」指令'),
  slice('function splitReminderSlots(value) {', 'function ensureMedReminderId('),
  slice("const PILL_SLOT_ORDER = ['早餐後'", 'const PILL_SLOT_KEYS'),
  slice('const PILL_SLOT_KEYS = Object.freeze({', 'function localizedMedicationSlotList('),
  slice('const MED_SLOT_DEF = [', '// 用藥時段的「畫面顯示名」'),
  slice('function medSlotTime(rtKey, offset) {', '// 藥物照片只認自己拍下來'),
].join('\n');

// 2026-12-21（週一）的某個時刻。整個沙盒的「現在」都用它，medication.js 算今天也一樣。
function makePhone(clock, { meds = [], visits = [], routine } = {}) {
  const [h, m] = clock.split(':').map(Number);
  const now = new Date(2026, 11, 21, h, m).getTime();
  class FakeDate extends Date {
    constructor(...args) { if (args.length) super(...args); else super(now); }
    static now() { return now; }
  }
  const store = new Map([['munea.visits', JSON.stringify(visits)]]);
  if (routine) store.set('munea.routine', JSON.stringify(routine));
  const sandbox = {
    localStorage: {
      getItem: k => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: k => store.delete(k),
      key: i => [...store.keys()][i], get length() { return store.size; },
    },
    Date: FakeDate, Intl, Math, JSON, String, Array, Object, Number, Set, Map, Promise, console, setTimeout, clearTimeout,
    muneaT: (key, fallback) => fallback, muneaLocale: () => 'zh-TW',
    loadMeds: () => meds,
    dispatchEvent: () => true, addEventListener: () => {}, CustomEvent: class { constructor(n, o) { Object.assign(this, o); } },
    document: { addEventListener: () => {}, visibilityState: 'visible' }, navigator: { onLine: false },
  };
  sandbox.window = sandbox; sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(read('web/src/medication.js'), sandbox, { filename: 'medication.js' });
  vm.runInContext(block, sandbox, { filename: 'app.js#care' });
  return { hint: () => sandbox.careOpeningHint(), asked: h2 => sandbox.markCareOpeningAsked(h2), log: a => sandbox.aiLogMedicationTaken(a),
    status: () => sandbox.MuneaMedication.dayEvents(meds, '2026-12-21').map(e => e.slot + '|' + e.medicationName + '|' + e.status), store, sandbox };
}
const pill = (name, time) => ({ id: 'med_' + name, name, time, days: '長期' });
const BP = pill('脈優', '早餐後'), SUGAR = pill('庫魯化', '早餐後、晚餐後'), SLEEP = pill('安眠藥', '睡前');
const visit = (dateISO, time) => ({ id: 'v' + dateISO, title: '台大骨科回診', dateISO, time });
const show = h => JSON.stringify(h);

(async () => {
  /* Part A */
  const cases = [
    ['沒設藥、沒看診：照平常招呼', '09:00', {}, null],
    ['還沒到吃藥時間：不問', '07:30', { meds: [BP] }, null],
    ['早餐藥過了時間沒打勾：問早餐', '09:00', { meds: [BP] }, { kind: 'dose', slot: 'afterBreakfast' }],
    ['早上的藥到了晚上不再追問', '20:00', { meds: [BP] }, null],
    ['早餐晚餐都沒打勾：只問最近的晚餐', '19:30', { meds: [SUGAR] }, { kind: 'dose', slot: 'afterDinner' }],
    ['睡前的藥', '22:10', { meds: [SLEEP] }, { kind: 'dose', slot: 'bedtime' }],
    ['半夜才睡的人：清早不問睡前那一次', '01:30', { meds: [SLEEP], routine: { s: '00:40' } }, null],
    ['今天下午要看診：先問看診', '09:00', { meds: [BP], visits: [visit('2026-12-21', '14:30')] }, { kind: 'visit', when: 'today' }],
    ['今天的看診已經過了：回頭問藥', '15:00', { meds: [pill('胃藥', '午餐後')], visits: [visit('2026-12-21', '14:30')] }, { kind: 'dose', slot: 'afterLunch' }],
    ['今天看診沒寫時間：上午問', '10:00', { visits: [visit('2026-12-21', '')] }, { kind: 'visit', when: 'today' }],
    ['今天看診沒寫時間：下午不問', '15:00', { visits: [visit('2026-12-21', '')] }, null],
    ['明天看診：沒有藥要問才問', '10:00', { visits: [visit('2026-12-22', '09:00')] }, { kind: 'visit', when: 'tomorrow' }],
    ['明天看診＋藥沒打勾：藥先', '09:00', { meds: [BP], visits: [visit('2026-12-22', '09:00')] }, { kind: 'dose', slot: 'afterBreakfast' }],
    ['後天以後的看診：不問', '10:00', { visits: [visit('2026-12-23', '09:00')] }, null],
    ['看診資料壞掉：不出錯、照平常招呼', '10:00', { visits: { a: 1 } }, null],
  ];
  for (const [why, clock, data, want] of cases) {
    const got = makePhone(clock, data).hint();
    expect(show(got) === show(want), `A 「${why}」應為 ${show(want)}，實得 ${show(got)}`);
  }
  let p = makePhone('09:00', { meds: [BP], visits: [visit('2026-12-21', '14:30')] });
  const first = p.hint(); p.asked(first);
  const second = p.hint(); p.asked(second);
  expect(first.kind === 'visit' && second.kind === 'dose', 'A 同一天第二通要換下一件，不重複問同一件');
  expect(p.hint() === null, 'A 都問過了：第三通照平常招呼');
  p.store.set('munea.careOpening', JSON.stringify({ day: '2026-12-20', ids: ['dose:afterBreakfast', 'visit:today'] }));
  expect(p.hint() !== null, 'A 昨天問過的，今天要能再問');
  p.store.set('munea.careOpening', '壞掉的字');
  expect(p.hint() !== null, 'A 記錄壞掉不可以整段失效');
  const sent = show(first) + show(second);
  expect(!/脈優|台大|骨科|14:30/.test(sent), 'A ⚠ 送出去的提示夾帶了藥名、醫院或時間');
  console.log(`PASS A 什麼時候問、問哪一件（${cases.length} 種情況）＋同一天不重複＋只送代號`);

  /* Part B */
  p = makePhone('09:00', { meds: [BP, SUGAR] });
  let r = await p.log({ slot: '早餐後' });
  expect(r.ok && r.count === 2, 'B 早餐兩種藥應一起打勾，實得 ' + show(r));
  expect(p.status().join() === '早餐後|庫魯化|taken,早餐後|脈優|taken,晚餐後|庫魯化|scheduled'
    || p.status().filter(x => x.endsWith('taken')).every(x => x.startsWith('早餐後')) && p.status().includes('晚餐後|庫魯化|scheduled'),
  'B 只能勾早餐那一餐：' + p.status().join('、'));
  expect(p.hint() === null, 'B 打完勾就不該再問早餐的藥');
  r = await p.log({ slot: '早餐後' });
  expect(r.ok && r.already === true, 'B 重說一次：回成功、不重複記');
  r = await p.log({ slot: '晚餐後' });
  expect(!r.ok && r.error === 'dose_not_due_yet', 'B 早上九點不可以勾晚餐的藥（會讓晚上的提醒不響）');
  r = await p.log({ slot: '午餐後' });
  expect(!r.ok && r.error === 'no_medicine_in_slot', 'B 中午沒有藥：要誠實說沒記到');
  for (const bad of ['', '下午三點', null, undefined]) {
    r = await p.log({ slot: bad });
    expect(!r.ok && r.error === 'dose_slot_unclear', 'B 聽不出哪一餐不可以亂勾：' + bad);
  }
  r = await makePhone('18:00', { meds: [SUGAR] }).log({ slot: 'afterDinner' });
  expect(r.ok && r.slot === '晚餐後', 'B 提早半小時吃晚餐的藥可以勾，代號寫法也收');
  // 她問的是早餐，送來的卻是還沒到時間的午餐 → 多半填錯餐，先問清楚；早餐勾了以後就照他說的
  p = makePhone('10:00', { meds: [BP, { id: 'm9', name: '鈣片', time: '午餐後', days: '長期' }] });
  p.asked(p.hint());
  r = await p.log({ slot: '午餐後' });
  expect(!r.ok && r.error === 'dose_slot_unclear' && !p.status().some(x => x.endsWith('taken')), 'B 剛問早餐、卻要勾還沒到的午餐：不可以勾，實得 ' + show(r));
  r = await p.log({ slot: '早餐後' });
  expect(r.ok && (await p.log({ slot: '午餐後' })).ok, 'B 早餐勾了以後，他說午餐也先吃了就照他說的');
  p = makePhone('13:30', { meds: [BP, { id: 'm9', name: '鈣片', time: '午餐後', days: '長期' }] });
  p.asked({ kind: 'dose', slot: 'afterBreakfast' });
  expect((await p.log({ slot: '午餐後' })).ok, 'B 已經到時間的那一餐，他說吃了就勾');
  // 睡前設在半夜以後：晚上說的那次算明天，今天那一格是昨晚的
  const LATE = { id: 'm8', name: '安眠藥', time: '睡前', days: '長期' };
  r = await makePhone('22:00', { meds: [LATE], routine: { b: '07:30', l: '12:00', d: '18:00', s: '00:30' } }).log({ slot: '睡前' });
  expect(!r.ok && r.error === 'dose_not_due_yet', 'B 睡前是半夜 00:30 的人，晚上十點不可以勾到昨晚那一格，實得 ' + show(r));
  r = await makePhone('00:40', { meds: [LATE], routine: { b: '07:30', l: '12:00', d: '18:00', s: '00:30' } }).log({ slot: '睡前' });
  expect(r.ok, 'B 半夜 00:40 說睡前藥吃了：勾得到');
  console.log('PASS B 打勾只勾那一餐、太早不勾、沒有的不假裝');

  /* Part D 到點卡：通話中不跳（會蓋住掛斷鍵），掛斷後補跳，她已經替他打勾的不跳 */
  const dueBlock = slice("const SLOT_MIN = { '早餐後'", '  window.__fireMedNow');
  const dueCard = () => {
    const at = { min: 0, phase: 'idle', shown: [], cls: new Set(), done: {}, today: ['脈優', '庫魯化'] };
    const modal = { classList: { add: c => at.cls.add(c), remove: c => at.cls.delete(c), contains: c => at.cls.has(c) } };
    class Clock extends Date {
      constructor(...args) { if (args.length) super(...args); else super(2026, 11, 21, 0, at.min); }
      static now() { return new Date(2026, 11, 21, 0, at.min).getTime(); }
    }
    const box = { Date: Clock, Math, JSON, String, Number, console, $: () => modal, PILL_SLOT_ORDER: ['早餐後', '午餐後', '晚餐後', '睡前'],
      loadRoutine: () => ({ b: '07:30', l: '12:00', d: '18:00', s: '22:00' }), isoOf: () => '2026-12-21', loadMeds: () => [BP, SUGAR],
      localStorage: { getItem: () => JSON.stringify(at.done) }, renderCompanionGreeting() {}, chatPhase: () => at.phase, renderMedicationReminderCopy: m => at.shown.push(m.time),
      muneaSafeDisplayText: x => x, muneaListSeparator: () => '、', careDayKey: () => '2026-12-21',
      window: { MuneaMedication: { slotsFor: meds => meds.filter(m => at.today.includes(m.name)).map(m => ({ slot: '早餐後', medicationName: m.name })) } } };
    vm.createContext(box); vm.runInContext(dueBlock + '\nthis.check = checkDueMeds; this.snooze = snoozeMedReminder;', box, { filename: 'app.js#due' });
    at.snooze = () => box.snooze();
    at.go = (clock, phase) => { const [h, m] = clock.split(':').map(Number); at.min = h * 60 + m; at.phase = phase; box.check(); return at.shown.length; };
    return at;
  };
  let at0 = 0, card = dueCard();
  expect(card.go('07:59', 'idle') === 0 && card.go('08:00', 'idle') === 1, 'D 沒在通話：到點照樣跳');
  card = dueCard();
  expect(card.go('07:55', 'dialing') === 0 && card.go('08:01', 'call') === 0 && card.go('08:40', 'call') === 0, 'D 撥號中、通話中都不可以跳出來蓋住掛斷鍵');
  expect(card.go('08:41', 'ended') === 1, 'D 通話中該響過的，掛斷後要補跳');
  card = dueCard(); card.go('08:01', 'call'); card.done = { '早餐後|脈優': true, '早餐後|庫魯化': true };
  expect(card.go('08:10', 'ended') === 0, 'D 電話裡已經打勾的，掛斷後不可以再跳');
  card = dueCard(); card.go('08:30', 'call');
  expect(card.go('08:50', 'ended') === 0, 'D 打電話之前就過了提醒時間的，不要因為通話而冒出來');
  card = dueCard(); card.go('08:01', 'call'); card.go('08:30', 'ended'); card.snooze();
  expect(card.go('08:35', 'idle') === 1 && card.go('08:41', 'idle') === 2, 'D 補跳之後按「稍後再說」，十分鐘後還要再響');
  card.snooze();
  expect(card.go('09:30', 'idle') === 2, 'D 補跳的二十分鐘過了就不再響');
  card = dueCard(); card.go('08:01', 'call'); card.go('08:30', 'ended'); card.snooze();
  expect(card.go('08:36', 'call') === 1 && card.go('09:00', 'call') === 1 && card.go('09:01', 'ended') === 2, 'D 稍後再說之後又打一通，掛斷後仍要補跳');
  card = dueCard(); card.go('08:15', 'idle'); at0 = card.shown.length; card.snooze();
  expect(at0 === 1 && card.go('08:24', 'idle') === 1 && card.go('08:26', 'idle') === 2, 'D 沒在通話，過了十五分才按「稍後再說」：十分鐘後也要再響');
  card.snooze(); card.done = { '早餐後|脈優': true, '早餐後|庫魯化': true };
  expect(card.go('08:37', 'idle') === 2, 'D 稍後再說期間他自己打勾了，就不再響');
  card = dueCard(); card.today = [];
  expect(card.go('08:00', 'idle') === 0, 'D 療程結束（或還沒開始）的藥，到點不跳');
  card = dueCard(); card.today = ['庫魯化'];
  expect(card.go('08:00', 'idle') === 1, 'D 同一餐還有別的藥在吃，照樣跳');
  console.log('PASS D 到點卡通話中不跳、掛斷後補跳、稍後再說還會響');

  /* Part C */
  expect(app.includes("url += '&cap_dose=1';") && voice.includes('_q.get("cap_dose") == ["1"] and not demo_mode'), 'C 能力握手 cap_dose 兩邊沒接上');
  expect(voice.includes('if allow_dose_log and not demo_mode:\n        tools.append(_DOSE_TOOLS)'), 'C 工具沒有被能力旗標與展示模式雙重把關');
  expect(app.includes("if (action === 'log_medication_taken')"), 'C App 沒有接 log_medication_taken');
  expect(app.includes('this._careHint = relay ? null : careOpeningHint();'), 'C 有家人的話要轉達時，不可以同時帶提示');
  expect(app.includes("if (o.type === 'care_opening_sent')") && voice.includes('"care_opening_sent"'), 'C 「真的問了才記」兩邊沒接上');
  for (const locale of ['zh-TW', 'en', 'ja', 'es']) {
    const copy = JSON.parse(read(`web/src/i18n/${locale}.json`));
    for (const key of ['voice.done.dose', 'medication.action.doseLogged', 'medication.action.doseNotLogged']) expect(copy[key], `C ${locale} 缺 ${key}`);
  }
  console.log(`PASS C 兩邊接線與四語文字\n✅ 開口先關心＋替他打勾：${checks} 項全過`);
})().catch(err => { console.error('❌ FAIL:', err.message); process.exit(1); });

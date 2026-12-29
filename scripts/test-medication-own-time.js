'use strict';
// 自己選幾點吃、哪天開始（2026-12-28 Edward：「明天早上 7 點吃魚油」被存成中午）。
// 跑的是真的 app.js、medication.js、notify.js；假的只有主機和時鐘。
const strict = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { makeCloud, makePhone } = require('./app-sync-fixture.js');
const schedule = require('../web/src/i18n/medication-schedule.js');
const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');

// 程式在另一個環境裡跑，清單的「種類」不同，只比內容
const plain = value => JSON.parse(JSON.stringify(value));
const assert = Object.assign((...args) => strict(...args), { equal: strict.equal, deepEqual: (a, b, note) => strict.deepEqual(plain(a), plain(b), note) });

const day = add => { const d = new Date(); d.setDate(d.getDate() + add); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); };
const MEALS = { b: '08:00', l: '12:30', d: '18:30', s: '21:30' };
function phoneOf(cloud, uid, options) {
  const phone = makePhone(cloud, uid, Object.assign({ medication: true }, options));
  Object.assign(phone.app, { MuneaMedicationScheduleI18n: schedule, medSlotTime: key => MEALS[key],
    canonicalMedicationSlot: slot => schedule.clockSlot(slot) || slot, canonicalMedicationDuration: days => schedule.normalizeDuration(days || '長期') });
  return phone;
}
// notify.js 排鬧鐘那段，時間固定
const notify = read('web/src/notify.js');
const tail = notify.slice(notify.indexOf('  function buildMedicationItems('));
const alarmCode = notify.slice(notify.indexOf('  function slotLabel('), notify.indexOf('  function buildMedicationItems(')) + tail.slice(0, tail.search(/\r?\n  \}\r?\n/) + 5);
function alarms(meds, now) {
  class Clock extends Date { constructor(...a) { if (a.length) super(...a); else super(now); } }
  const box = { window: { MuneaMedicationScheduleI18n: schedule }, localStorage: { getItem: key => (key === 'munea.meds' ? JSON.stringify(meds) : null), setItem() {} },
    t: (key, text, values) => String(text).replace(/\{(\w+)\}/g, (all, name) => (values || {})[name] || ''), routineTimes: () => ({ b: '07:30', l: '12:00', d: '18:00', s: '22:00' }), isAndroid: () => false, Date: Clock, Intl, items: [] };
  vm.runInNewContext(alarmCode + '\n;buildMedicationItems(items);', box);
  return box.items.map(i => (i.repeats ? '每天' : i.month + '/' + i.day) + ' ' + i.hour + ':' + String(i.minute).padStart(2, '0'));
}

const pull = async phone => { await phone.app.refreshRoutineRemindersFromBackend(); await new Promise(resolve => setTimeout(resolve, 20)); };

(async () => {
  assert.deepEqual(['07:00', '7:05', '23：59', '24:00', '早上七點', '早餐後', ''].map(schedule.clockSlot), ['07:00', '07:05', '23:59', '', '', '', '']);
  const meals = [['早餐後', 'b'], ['午餐後', 'l'], ['晚餐後', 'd'], ['睡前', 's']].map(([label, key]) => ({ label, time: MEALS[key] }));
  assert.deepEqual(['07:00', '09:00', '12:00', '16:00', '23:50', '02:00'].map(clock => schedule.nearestMeal(clock, meals)), ['早餐後', '早餐後', '午餐後', '晚餐後', '睡前', '睡前']);

  // 一、她幫忙設「明天早上 7 點吃魚油」：手機上就是 07:00、明天；雲端寫舊版看得懂的早餐，實際時間另外放
  const cloud = makeCloud();
  const uid = 'mom';
  cloud.users = { mom: { person: 'p-mom', group: 'g-1' } };
  const a = phoneOf(cloud, uid);
  const r = await a.app.aiAddMedReminder({ name: '魚油', times: ['07:00'], startDate: day(1), days: '一次' });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual(r.saved, [{ slot: '07:00', time: '07:00', first: day(1) + ' 07:00', days: '1 天' }], '回給她的要是實際存成的時間與第一次');
  let [med] = a.disk.json('munea.meds');
  assert.deepEqual([med.time, med.startDate, med.days], ['07:00', day(1), '1 天']);
  const row = cloud.reminders.find(x => x.title === '魚油');
  assert.deepEqual([row.schedule.slotLabels, row.schedule.clock, row.schedule.startDate], [['早餐後'], '07:00', day(1)], '雲端要寫舊版看得懂的餐別');
  assert.deepEqual([row.schedule.days, row.schedule.courseDays], ['7 天', '1 天'], '舊版不認得 1 天會每天響不停：days 要寫它認得的，真正天數另外放');
  // 舊版只認 7、14、30、90 天。寫的那一格不可以比實際短，短了會漏吃；還沒開始的要連等的那幾天一起算
  const old = (days, lead) => schedule.daysForOldApp(days, lead);
  assert.deepEqual([old('長期'), old('3 天'), old('7 天'), old('7 天', 1), old('17 天'), old('60 天'), old('88 天', 5), old('120 天'), old('')], ['長期', '7 天', '7 天', '14 天', '30 天', '90 天', '長期', '長期', '長期']);

  // 二、另一支新版手機拉回來：還是 07:00、明天；再拉一次不會變兩份
  const b = phoneOf(cloud, uid);
  await pull(b); await pull(b);
  assert.deepEqual(b.disk.json('munea.meds').map(m => [m.name, m.time, m.startDate, m.days]), [['魚油', '07:00', day(1), '1 天']]);

  // 三、同一件事叫兩次只有一筆；7 點和 9 點是兩筆，跟三餐一起講時三餐收成一筆
  await a.app.aiAddMedReminder({ name: '魚油', times: ['07:00'], startDate: day(1), days: '一次' });
  assert.equal(a.disk.json('munea.meds').length, 1, '同一件事叫兩次不可以變兩份');
  await a.app.aiAddMedReminder({ name: '眼藥水', times: ['07:00', '09:00'], slots: ['晚餐後', '睡前'] });
  assert.deepEqual(a.disk.json('munea.meds').filter(m => m.name === '眼藥水').map(m => m.time).sort(), ['07:00', '09:00', '晚餐後、睡前'].sort());
  assert.deepEqual(a.app.MuneaMedication.slotsFor(a.disk.json('munea.meds'), day(0)).map(d => d.slot), ['07:00', '09:00', '晚餐後', '睡前'], '照幾點排，明天才開始的今天不列');
  await pull(b);
  assert.equal(b.disk.json('munea.meds').filter(m => m.name === '眼藥水').length, 3, '另一支手機也是三筆，沒有被併掉');

  await a.app.aiAddMedReminder({ name: '感冒藥', slots: ['晚餐後'], days: '三天' });
  await a.app.aiAddMedReminder({ name: '鐵劑', slots: ['早餐後'], days: '7 天' });
  assert.deepEqual(['感冒藥', '鐵劑'].map(name => cloud.reminders.find(x => x.title === name).schedule).map(x => [x.days, x.courseDays || '']), [['7 天', '3 天'], ['7 天', '']], '三餐的藥也一樣，本來就認得的不多寫');
  await pull(b); await pull(b);
  assert.deepEqual(b.disk.json('munea.meds').filter(m => ['感冒藥', '鐵劑'].includes(m.name)).map(m => m.name + m.days).sort(), ['感冒藥3 天', '鐵劑7 天'].sort(), '新版手機看到的要是真正的天數');

  // 她填的「吃多久」有很多種寫法；認不得的不可以默默當成長期（12/28 考題：她填了「3」，會變成每天響不停）
  const spoken = { '': '長期', '長期': '長期', '每天': '每天', '每天一次': '長期', '一天三次': '長期', '3': '3 天', '3天': '3 天', '五天': '5 天', '連續吃五天': '5 天', '5天，每天兩次': '5 天', '兩週': '14 天',
    '一次': '1 天', '只有一次': '1 天', '只吃一天': '1 天', '單次': '1 天', '這一次就好': '1 天', '明天': '', '隔天': '', '每三天一次': '', '每週一': '', '看醫生怎麼說': '' };
  assert.deepEqual(Object.fromEntries(Object.keys(spoken).map(text => [text, schedule.spokenDuration(text)])), spoken);

  // 四、聽不懂的整筆不存
  const before = a.disk.json('munea.meds').length;
  for (const bad of [{ times: ['早上七點'] }, { times: ['07:00', '25:00'] }, { times: ['07:00'], startDate: '明天' }, { times: ['07:00'], startDate: day(-1) }, { times: ['07:00'], startDate: '2027-02-30' }, { times: ['07:00'], days: '隔天' }, {}]) {
    assert.equal((await a.app.aiAddMedReminder(Object.assign({ name: '鈣片' }, bad))).ok, false, JSON.stringify(bad));
  }
  assert.equal(a.disk.json('munea.meds').length, before, '沒存成的不可以留半筆');

  // 五、沒有網路：手機先存好，主機等 8 秒內就要回她
  a.online = false;
  const offline = await a.app.aiAddMedReminder({ name: '維他命', times: ['10:30'] });
  assert.deepEqual([offline.ok, offline.persistence], [true, 'device']);
  assert(/setTimeout\(resolve, 5000, \[\]\)/.test(read('web/src/app.js')), '雲端最多等 5 秒');
  a.online = true;

  // 六、今天 7 點吃過了才改成 8 點：勾跟著走，不會到 8 點再叫他吃一次
  const service = a.app.MuneaMedication;
  const eye = a.disk.json('munea.meds').find(m => m.name === '眼藥水' && m.time === '07:00');
  service.setStatus(service.ensureDay([eye], day(0))[0], 'taken', 'home');
  eye.time = '08:00';
  service.moveSlot(eye, '07:00');
  assert.deepEqual(service.ensureDay([eye], day(0)).map(d => [d.slot, d.status]), [['08:00', 'taken']]);

  // 七、鬧鐘
  const at = (days, startDate, time = '07:00') => [{ id: 'm', name: '魚油', time, days, startDate }];
  const night = '2026-12-28T20:05:00', dawn = '2026-12-28T06:00:00';
  assert.deepEqual(alarms(at('1 天', '2026-12-29'), night), ['12/29 7:00'], '明天 7 點只響一次');
  assert.deepEqual(alarms(at('長期'), dawn), ['每天 7:00']);
  assert.deepEqual(alarms(at('長期', '2026-12-29'), night), ['每天 7:00'], '今天 7 點過了，每天重複就是從明天開始');
  const waiting = alarms(at('長期', '2026-12-29'), dawn);
  assert.deepEqual([waiting.length > 14, waiting[0], waiting[13], waiting.some(text => text.startsWith('每天'))], [true, '12/29 7:00', '1/11 7:00', false], '今天 7 點還沒到，不可以今天就響');
  const later = alarms(at('60 天', '2027-01-04'), dawn);
  assert.deepEqual([later.length, later[0], later[59]], [60, '1/4 7:00', '3/4 7:00'], '還沒開始的長療程：從開始那天排到最後一天就停');
  assert.deepEqual(alarms(at('長期', '2026-12-29', '07:00、21:00'), night).slice(0, 2), ['每天 7:00', '12/29 21:00'], '同一份藥，今天還會到的那個時間不可以今天就響');
  assert.deepEqual(alarms(at('90 天', '2026-12-29', '07:00、19:00'), night), ['每天 7:00', '每天 19:00'], '明天才開始、排不下的長療程，今天的時間都過了就可以先每天重複');
  assert.deepEqual(alarms(at('5 天', '2026-12-30'), dawn), ['12/30 7:00', '12/31 7:00', '1/1 7:00', '1/2 7:00', '1/3 7:00']);
  assert.deepEqual(alarms(at('長期', undefined, '早餐後'), dawn), ['每天 8:00'], '四個餐別照舊');

  // 八、他說「早上的藥吃了」：9 點那次還沒到，不可以一起勾掉
  const app = read('web/src/app.js');
  const pick = name => { const start = app.search(new RegExp('(async )?function ' + name + '\\(')); return app.slice(start, app.indexOf('\n}', start) + 2); };
  const said = async (clock, taken = []) => {
    const marked = [];
    const events = ['07:00', '09:00'].map(slot => ({ slot, status: taken.includes(slot) ? 'taken' : 'scheduled' }));
    const box = { MED_SLOT_DEF: [['早餐後', 'b', 30], ['午餐後', 'l', 30], ['晚餐後', 'd', 30], ['睡前', 's', -30]], medSlotTime: key => MEALS[key], careAskedSlot: '', DOSE_EARLY_MIN: 180, loadMeds: () => [],
      splitReminderSlots: text => String(text).split('、'), canonicalMedicationSlot: slot => schedule.clockSlot(slot) || slot, now: new Date('2026-12-28T' + clock + ':00') };
    box.window = { MuneaMedicationScheduleI18n: schedule, MuneaMedication: { dayEvents: () => events, setStatus: event => { marked.push(event.slot); return event; } } };
    const result = await vm.runInNewContext(['medClock', 'medNearestMeal', 'medScheduleTimes', 'careDayKey', 'careClockMinutes', 'careSlotDueMinutes', 'aiLogMedicationTaken'].map(pick).join('\n') + "\n;aiLogMedicationTaken({ slot: '早餐後' }, now);", box);
    return [marked.join(), result.ok, result.already || result.error || ''];
  };
  assert.deepEqual(await said('07:10'), ['07:00', true, ''], '只勾 7 點那次');
  assert.deepEqual(await said('09:05', ['07:00']), ['09:00', true, '']);
  assert.deepEqual(await said('07:40', ['07:00']), ['', true, true], '7 點的記過了、9 點還沒到');
  assert.deepEqual(await said('05:00'), ['', false, 'dose_not_due_yet']);

  // 切語言會把每顆按鈕的字重寫；「自己選時間」那顆裡面有選時間的欄位，不可以被蓋掉
  assert(!/#medTimeChips \.mchip'\)\.forEach\(chip => \{\s*(setElementOwnText|chip\.textContent)/.test(app), '自己選時間那顆會被蓋掉');
  // 九、接線：主機看得到這支 App 收得下時間；四種語言都有字
  assert(app.includes("url += '&cap_med_time=1'") && /times: args\.times, startDate: args\.startDate/.test(app));
  for (const locale of ['zh-TW', 'en', 'ja', 'es']) {
    const copy = JSON.parse(read(`web/src/i18n/${locale}.json`));
    for (const key of ['medicationManager.ownTime', 'medicationManager.ownTimeMore', 'medicationManager.ownTimeLabel', 'medication.course.only', 'medication.course.from', 'medication.course.fromFor']) assert(copy[key], `${locale} 缺 ${key}`);
  }
  console.log('PASS 自己選幾點、哪天開始：存法、兩支手機、鬧鐘、打勾、改時間');
  process.exit(0);
})().catch(error => { console.error(error); process.exit(1); });

'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');
const schedule = require('../web/src/i18n/medication-schedule.js');
const {
  SLOT_IDS,
  displaySlot,
  normalizeDuration,
  normalizeSlot,
  scheduleSlots,
  storagePatch,
} = require('../web/src/i18n/medication-schedule.js');

const catalogs = Object.fromEntries(
  ['zh-TW', 'en', 'ja', 'es'].map((locale) => [
    locale,
    JSON.parse(fs.readFileSync(`web/src/i18n/${locale}.json`, 'utf8')),
  ]),
);
const translator = (locale) => (key, fallback) => catalogs[locale][key] || fallback;

assert.deepEqual(SLOT_IDS, [
  'after-breakfast',
  'after-lunch',
  'after-dinner',
  'bedtime',
]);
assert.equal(normalizeSlot('早餐後'), 'after-breakfast');
assert.equal(normalizeSlot('After Breakfast'), 'after-breakfast');
assert.equal(normalizeSlot('朝食後'), 'after-breakfast');
assert.equal(normalizeSlot('DESPUÉS DEL DESAYUNO'), 'after-breakfast');
assert.equal(normalizeDuration('once'), '1 天');
assert.equal(normalizeDuration('1回'), '1 天');
assert.equal(normalizeDuration('una vez'), '1 天');
assert.equal(normalizeDuration('14 days'), '14 天');
assert.equal(normalizeDuration('30 días'), '30 天');

// 她在電話裡會用的寫法都要換得出天數；看不懂的當長期（寧可多提醒，不要漏）
for (const [said, days] of [['一次', 1], ['1次', 1], ['三天', 3], ['5天', 5], ['十天', 10], ['十二天', 12], ['二十八天', 28], ['60 天', 60], ['一週', 7], ['兩週', 14], ['2個星期', 14], ['1個月', 30], ['半個月', 15], ['2 weeks', 14], ['1か月', 30], ['一日三次', null], ['長期', null], ['每天', null], ['', null], ['只有明天', null]]) {
  assert.equal(schedule.durationDays(said), days, `「${said}」應該是 ${days} 天`);
}

// 鬧鐘跟清單要同一天停（2026-12-28：「一次」「60 天」的鬧鐘每天響、停不下來，清單卻已經沒有了）
{
  const vm = require('node:vm');
  const notify = fs.readFileSync(path.join(root, 'web/src/notify.js'), 'utf8');
  const tail = notify.slice(notify.indexOf('  function buildMedicationItems('));
  const code = notify.slice(notify.indexOf('  function slotLabel('), notify.indexOf('  function buildMedicationItems(')) + tail.slice(0, tail.search(/\r?\n  \}\r?\n/) + 5);
  const run = (days, today, starts = {}, alarm = true) => {
    const store = { 'munea.meds': JSON.stringify([{ id: 'm', name: '藥', time: '午餐後', days }]), 'munea.medStartDates.v1': JSON.stringify(starts) };
    class FakeDate extends Date { constructor(...a) { if (a.length) super(...a); else super(today + 'T09:00:00'); } }
    const localStorage = { getItem: k => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = String(v); } };
    const box = { window: { MuneaMedicationScheduleI18n: schedule }, localStorage, t: (k, d) => d, routineTimes: () => ({ l: '12:00' }), Date: FakeDate, Intl, items: [], isAndroid: () => false };
    if (alarm) vm.runInNewContext(code + '\n;buildMedicationItems(items);', box);
    const page = { MuneaMedicationScheduleI18n: schedule, localStorage, addEventListener() {}, dispatchEvent() {} }; page.window = page;
    vm.runInNewContext(fs.readFileSync(path.join(root, 'web/src/medication.js'), 'utf8'), Object.assign(page, { Date: FakeDate, Intl, CustomEvent: class {}, setTimeout() {}, setInterval() {}, document: { addEventListener() {} } }));
    const pad = n => String(n).padStart(2, '0');
    return { repeats: box.items.some(i => i.repeats), days: box.items.filter(i => !i.repeats).map(i => `${i.year}-${pad(i.month)}-${pad(i.day)}`), listed: day => page.MuneaMedication.slotsFor(JSON.parse(store['munea.meds']), day).length === 1 };
  };
  const from = day => ({ 'm|午餐後': day });
  let r = run('1 天', '2026-12-28');
  assert.deepEqual([r.repeats, r.days.join()], [false, '2026-12-28'], '「一次」只響一次');
  r = run('1 天', '2026-12-29', from('2026-12-28'));
  assert.deepEqual([r.repeats, r.days.length, r.listed('2026-12-29')], [false, 0, false], '「一次」隔天鬧鐘跟清單都沒有了');
  r = run('60 天', '2026-12-28');
  assert.deepEqual([r.repeats, r.days.length, r.days[59], r.listed('2027-02-25'), r.listed('2027-02-26')], [false, 60, '2027-02-25', true, false], '60 天、一天一次：手機排得下，一天一個，之後都沒開 App 也會停在最後一天');
  r = run('60 天', '2027-02-20', from('2026-12-28'));
  assert.deepEqual([r.repeats, r.days.length, r.days[r.days.length - 1]], [false, 6, '2027-02-25'], '60 天最後兩週：一天一個，到最後一天就停');
  r = run('60 天', '2027-02-26', from('2026-12-28'));
  assert.deepEqual([r.repeats, r.days.length], [false, 0], '60 天過完就不響');
  r = run('60 天', '2026-12-28', from('2000-01-01'));
  assert.equal(r.days[0] === '2026-12-28' && r.listed('2026-12-28'), true, '以前蓋錯開始日的，更新後不能突然不提醒');
  assert.equal(run('60 天', '2026-12-28', from('2000-01-01'), false).listed('2026-12-28'), true, '以前蓋錯開始日的，清單也要列得出來');
  r = run('7 天', '2026-12-28');
  assert.deepEqual([r.repeats, r.days.length, r.days[6]], [false, 7, '2027-01-03'], '7 天照舊');
  r = run('長期', '2026-12-28');
  assert.deepEqual([r.repeats, r.days.length], [true, 0], '長期照舊每天響');
  const app = fs.readFileSync(path.join(root, 'web/src/app.js'), 'utf8');
  // 晚上才說「吃一次中午的藥」：今天的時間過了，要從明天算，不然一次都不會響
  const pick = name => app.slice(app.indexOf('function ' + name + '('), app.indexOf('\n}', app.indexOf('function ' + name + '(')) + 2);
  const startOf = (days, time, clock) => {
    const store = {};
    const page = { window: { MuneaMedicationScheduleI18n: schedule }, JSON, Date, String, Number, localStorage: { getItem: k => store[k] || null, setItem: (k, v) => { store[k] = v; } },
      medScheduleTimes: med => med.time.split('、').map(label => ({ label, time: { 早餐後: '08:00', 午餐後: '12:30', 晚餐後: '18:30' }[label] || '' })), med: { id: 'm', time, days }, now: new Date('2026-12-28T' + clock + ':00') };
    vm.runInNewContext(['careDayKey', 'careClockMinutes', 'startMedCourse'].map(pick).join('\n') + '\n;startMedCourse(med, now);', page);
    return (JSON.parse(store['munea.medStartDates.v1'] || '{}'))['m|' + time];
  };
  assert.equal(startOf('1 天', '午餐後', '20:05'), '2026-12-29', '今天中午過了，從明天算');
  assert.equal(startOf('1 天', '午餐後', '10:00'), undefined, '今天中午還沒到，照舊今天算');
  assert.equal(startOf('7 天', '早餐後、晚餐後', '12:00'), undefined, '今天還有一餐沒到，照舊今天算');
  assert.equal(startOf('長期', '午餐後', '20:05'), '2026-12-29', '長期的也從明天算：晚上才加的中午的藥，今天不能被算成漏一次');
  assert.equal(startOf('長期', '午餐後', '10:00'), undefined, '長期的、今天中午還沒到，照舊今天算');
  r = run('長期', '2026-12-28', from('2026-12-29'));
  assert.equal(r.listed('2026-12-28'), false, '明天才開始的長期藥，今天的清單不列');
  assert.equal((app.match(/startMedCourse\(med\);/g) || []).length, 2, '她幫忙加的、自己手動加的，兩條路都要算');
  assert(/function checkDueMeds\(\)[\s\S]*?slotsFor\(loadMeds\(\), careDayKey\(now\)\)/.test(app), 'App 開著時跳的提醒也只跳今天還在療程內的');
}
assert.equal(normalizeSlot('21:30'), null);

assert.deepEqual(
  scheduleSlots({ time: '睡前、早餐後、早餐後、21:30' }).map((slot) => slot.storageValue),
  ['after-breakfast', 'bedtime', '21:30'],
  'Legacy labels must normalize, deduplicate, sort, and retain custom times',
);
assert.deepEqual(
  scheduleSlots({ slotIds: ['bedtime', 'after-lunch'] }).map((slot) => slot.storageValue),
  ['after-lunch', 'bedtime'],
  'Structured slot IDs must be preferred for new records',
);

assert.equal(displaySlot('after-breakfast', translator('zh-TW')), '早餐');
assert.equal(displaySlot('after-breakfast', translator('en')), 'Breakfast');
assert.equal(displaySlot('after-breakfast', translator('ja')), '朝食');
assert.equal(displaySlot('after-breakfast', translator('es')), 'Desayuno');
assert.equal(displaySlot('21:30', translator('en')), '21:30');

assert.deepEqual(
  storagePatch(['Before bed', 'after-breakfast', '21:30']),
  {
    slotIds: ['after-breakfast', 'bedtime'],
    time: '早餐後、睡前、21:30',
  },
  'New forms must dual-write canonical IDs and a legacy Taiwan-compatible time string',
);

console.log('PASS: medication schedule IDs stay stable across App languages');

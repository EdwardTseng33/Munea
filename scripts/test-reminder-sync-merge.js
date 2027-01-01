#!/usr/bin/env node
/* 吃藥、回診提醒的待送與合併（2026-12-24）：真的執行 app.js 與 medication.js，對著一座照主機規矩回話的假雲端。
 *
 * 以前的樣子：
 *   - 手機用 med_xxx 編號、主機回資料庫編號，重開 App 同一顆藥就變兩份；打的勾分在兩個編號底下。
 *   - 存檔、刪除時沒網路就算了：新增的別支手機看不到，刪掉的下次開 App 又回來。
 *   - 回診「提前多久提醒」重開後變回兩小時。
 *   - 重加同一個療程沿用舊的開始日，當天就過期、不提醒；同名靠照片分辨的兩顆藥被併成一顆。
 *   - 斷網改的東西三天後才補送，把別支手機這段時間刪掉的藥復活、改過的回診蓋掉。
 *   - 舊版沒送成功的藥和回診只留在手機裡，換手機就不見；但別支手機刪掉的不可以被補回來。
 *   - 舊版的藥單整圈共用，家人的藥也在這支手機裡：補傳時不可以變成自己帳號的藥。
 *
 * 跑法：node scripts/test-reminder-sync-merge.js（要看改版前會不會失敗：MUNEA_APP_JS=舊的app.js）
 */
const assert = require('assert');
const fs = require('fs');
const vm = require('vm');
const { settle } = require('./app-sandbox');
const { UUID, makeCloud, makePhone } = require('./app-sync-fixture');
let reachedEnd = false;
process.on('exit', () => { if (!reachedEnd) { console.error('沒跑到最後就結束了'); process.exitCode = 1; } });

const results = [];
async function check(name, run) {
  try { await run(); results.push(true); console.log('PASS ' + name); }
  catch (error) { results.push(false); console.log('FAIL ' + name + '\n     ' + String(error.message).split('\n')[0]); }
}
const PHOTO = 'data:image/jpeg;base64,xx';
function solo() {
  const cloud = makeCloud();
  cloud.users = { mom: { person: 'p-mom', group: 'g-1' } };
  return cloud;
}
const row = (uid, origin, title, slots, extra) => Object.assign({ uid, title, type: 'medication',
  schedule: Object.assign({ slotLabels: slots, days: '長期', by: '本人' }, origin ? { originalReminderId: origin } : {}) }, extra);
const meds = phone => phone.disk.json('munea.meds') || [];
const visits = phone => phone.disk.json('munea.visits') || [];
const names = phone => meds(phone).map(m => m.name + '@' + m.time).sort();
const active = cloud => cloud.reminders.filter(r => r.status === 'active');
const refresh = async phone => { await phone.app.refreshRoutineRemindersFromBackend(); await settle(20); };
const today = () => { const d = new Date(); return [d.getFullYear(), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0')].join('-'); };
const signIn = async phone => { await phone.app.MuneaMedication.configure({ scope: 'p-mom', meds: phone.app.loadMeds, post: async () => ({ ok: true, doses: [] }) }); };

(async () => {
  await check('3 重開 App：同一顆藥、同一筆回診還是一份，編號與照片都不變', async () => {
    const cloud = solo();
    let phone = makePhone(cloud, 'mom');
    const med = { name: '血壓藥', time: '早餐後、晚餐後', days: '長期', by: '本人', photo: PHOTO };
    phone.app.ensureMedReminderId(med);
    const visit = { id: 1797000000000, title: '心臟科', dateISO: '2026-12-30', time: '09:00', label: '12/30', remindBefore: 1440 };
    phone.save('munea.meds', [med]); phone.save('munea.visits', [visit]);
    await phone.app.syncMedicationReminder(med); await phone.app.syncVisitReminder(visit);
    for (let i = 0; i < 3; i += 1) { phone = phone.reopen(); await refresh(phone); }
    assert.strictEqual(meds(phone).length, 1, '藥變成 ' + meds(phone).length + ' 份');
    assert.strictEqual(meds(phone)[0].id, med.id);
    assert.strictEqual(meds(phone)[0].photo, PHOTO);
    assert.strictEqual(visits(phone).length, 1, '回診變成 ' + visits(phone).length + ' 筆');
    assert.strictEqual(visits(phone)[0].id, visit.id);
    assert.ok(!JSON.stringify(cloud.reminders).includes('base64'), '照片不可以上雲');
  });

  await check('3 已經重複存在手機裡的收成一份：照片留著、今天打的勾留著、總次數跟著對', async () => {
    for (const ticked of ['cloud', 'local']) {
      const cloud = solo();
      const saved = cloud.addReminder(row('mom', 'med_a', '血壓藥', ['早餐後']));
      cloud.addReminder(row('mom', 'med_b', '鈣片', ['睡前']));
      const phone = makePhone(cloud, 'mom', { medication: true, seed: { 'munea.meds': JSON.stringify([
        { id: saved.id, name: '血壓藥', time: '早餐後', days: '長期', by: '本人', photo: '' },
        { id: 'med_a', name: '血壓藥', time: '早餐後', days: '長期', by: '本人', photo: PHOTO },
        { id: 'med_b', name: '鈣片', time: '睡前', days: '長期', by: '本人', photo: '' }]) } });
      await signIn(phone);
      const service = phone.app.MuneaMedication;
      const id = ticked === 'cloud' ? saved.id : 'med_a';
      const dose = service.dayEvents(phone.app.loadMeds()).find(event => event.reminderId === id);
      service.setStatus(dose, 'taken', 'home');
      assert.strictEqual(service.daySummary(null, phone.app.loadMeds()).expected, 3, '前提：舊版會算成三次');
      await refresh(phone);
      assert.deepStrictEqual(names(phone), ['血壓藥@早餐後', '鈣片@睡前'].sort());
      assert.strictEqual(meds(phone).find(m => m.name === '血壓藥').photo, PHOTO);
      const summary = service.daySummary(null, phone.app.loadMeds());
      assert.strictEqual(summary.taken, 1, '打在「' + ticked + '」那份的勾不見了');
      assert.strictEqual(summary.expected, 2, '總次數還是 ' + summary.expected);
      // 舊通知手上還是收成一份之前的編號：按了要記在同一筆，不能又多一筆
      service.setStatus(dose, 'skipped', 'notification');
      assert.strictEqual(service.daySummary(null, phone.app.loadMeds()).expected, 2);
      // 重開：雲端還留著兩個編號的打卡紀錄，拉回來也要是同一筆，按過的不被空白紀錄蓋掉
      const again = phone.reopen();
      const late = new Date(Date.now() + 60000).toISOString();
      await again.app.MuneaMedication.configure({ scope: 'p-mom', meds: again.app.loadMeds, post: async body => ({ ok: true, doses: body.action === 'list' ? [
        { doseKey: today() + '|' + saved.id + '|早餐後', reminderId: saved.id, scheduledDate: today(), slot: '早餐後', medicationName: '血壓藥', expectedCount: 3, status: 'scheduled', source: 'schedule', updatedAt: late }] : [] }) });
      const reopened = again.app.MuneaMedication.daySummary(null, again.app.loadMeds());
      assert.strictEqual(reopened.skipped, 1, '雲端的空白紀錄把手機上按過的蓋掉了');
      assert.strictEqual(reopened.expected, 2);
    }
  });

  await check('3 療程起始日跟著留下來的編號走，不會重新起算', async () => {
    const cloud = solo();
    const saved = cloud.addReminder(row('mom', 'med_a', '消炎藥', ['早餐後'], { schedule: { slotLabels: ['早餐後'], days: '3 天', originalReminderId: 'med_a' } }));
    const phone = makePhone(cloud, 'mom', { medication: true, seed: {
      'munea.meds': JSON.stringify([{ id: saved.id, name: '消炎藥', time: '早餐後', days: '3 天' }]),
      'munea.medStartDates.v1': JSON.stringify({ [saved.id + '|早餐後']: '2026-01-01' }) } });
    await signIn(phone); await refresh(phone);
    assert.strictEqual(meds(phone)[0].id, 'med_a');
    assert.strictEqual(phone.app.MuneaMedication.slotsFor(phone.app.loadMeds(), today()).length, 0, '早就吃完的藥又開始提醒');
  });

  await check('3 同名但時段不同、天數不同的藥不會被合掉；改名改時段時編號仍對得起來', async () => {
    const cloud = solo();
    cloud.addReminder(row('mom', 'med_a', '止痛藥', ['早餐後']));
    cloud.addReminder(row('mom', 'med_b', '止痛藥', ['睡前']));
    cloud.addReminder(row('mom', 'med_c', '止痛藥', ['睡前'], { schedule: { slotLabels: ['睡前'], days: '3 天', originalReminderId: 'med_c' } }));
    cloud.addReminder(row('mom', 'med_d', '新名字', ['午餐後']));   // 另一支手機改過名字和時段
    const phone = makePhone(cloud, 'mom', { seed: { 'munea.meds': JSON.stringify([
      { id: 'med_a', name: '止痛藥', time: '早餐後', days: '長期' }, { id: 'med_b', name: '止痛藥', time: '睡前', days: '長期' },
      { id: 'med_c', name: '止痛藥', time: '睡前', days: '3 天' }, { id: 'med_d', name: '舊名字', time: '睡前', days: '長期' }]) } });
    await refresh(phone);
    assert.deepStrictEqual(names(phone), ['新名字@午餐後', '止痛藥@早餐後', '止痛藥@睡前', '止痛藥@睡前'].sort());
  });

  await check('3 主機那邊的對應已經掉了：用名稱＋時段、標題＋日期＋時間去重', async () => {
    const cloud = solo();
    cloud.addReminder(row('mom', '', '胃藥', ['午餐後', '早餐後']));
    cloud.addReminder({ uid: 'mom', title: '眼科', type: 'check_in', schedule: { date: '2027-01-05', time: '10:00', label: '1/5' } });
    const phone = makePhone(cloud, 'mom', { seed: {
      'munea.meds': JSON.stringify([{ id: 'med_a', name: '胃藥', time: '早餐後、午餐後', days: '長期', photo: PHOTO }]),
      'munea.visits': JSON.stringify([{ id: 5, title: '眼科', dateISO: '2027-01-05', time: '10:00', label: '1/5' }, { id: 6, title: '眼科', dateISO: '2027-01-05', time: '15:00', label: '1/5' }]) } });
    await refresh(phone);
    assert.strictEqual(meds(phone).length, 1);
    assert.strictEqual(meds(phone)[0].id, 'med_a');
    assert.strictEqual(meds(phone)[0].photo, PHOTO);
    assert.deepStrictEqual(visits(phone).map(v => v.id), [5, 6], '同一天不同時間的兩筆不能合掉');
  });

  await check('4 回診「提前多久提醒」：換手機、重開都照他選的', async () => {
    const cloud = solo();
    cloud.addReminder({ uid: 'mom', title: '骨科', type: 'check_in', schedule: { date: '2027-01-05', time: '10:00', label: '1/5', remindBefore: 1440, originalReminderId: 7 } });
    const phone = makePhone(cloud, 'mom');
    await refresh(phone);
    assert.strictEqual(visits(phone)[0].remindBefore, 1440, '變成 ' + visits(phone)[0].remindBefore);
  });

  await check('2 沒網路時新增的藥：重開不會不見，連上後補送上去，只有一份', async () => {
    const cloud = solo();
    cloud.addReminder(row('mom', 'med_old', '血壓藥', ['早餐後']));
    let phone = makePhone(cloud, 'mom');
    await refresh(phone);
    phone.online = false;
    const med = { name: '鈣片', time: '睡前', days: '長期', by: '本人' };
    phone.app.ensureMedReminderId(med);
    phone.save('munea.meds', meds(phone).concat(med));
    assert.strictEqual(await phone.app.syncMedicationReminder(med), null, '沒送到要老實說沒送到');
    phone = phone.reopen();
    await phone.pull(); await settle();
    assert.deepStrictEqual(names(phone), ['血壓藥@早餐後', '鈣片@睡前'].sort());
    assert.deepStrictEqual(active(cloud).map(r => r.title).sort(), ['血壓藥', '鈣片'].sort(), '雲端沒收到那顆藥');
    await refresh(phone);
    assert.strictEqual(cloud.reminders.length, 2, '補送不可以多一列');
  });

  await check('2 沒網路時刪掉的藥和回診：連上後不會復活，雲端也跟著刪（重複的幾列一起）', async () => {
    const cloud = solo();
    cloud.addReminder(row('mom', 'med_a', '血壓藥', ['早餐後']));
    cloud.addReminder(row('mom', '', '血壓藥', ['早餐後']));     // 舊版留下的重複列：手機編號弄丟了
    cloud.addReminder({ uid: 'mom', title: '眼科', type: 'check_in', schedule: { date: '2027-01-05', time: '10:00', originalReminderId: 5 } });
    let phone = makePhone(cloud, 'mom', { seed: { 'munea.meds': JSON.stringify([{ id: 'med_a', name: '血壓藥', time: '早餐後', days: '長期', by: '本人' }]) } });
    await refresh(phone);
    assert.strictEqual(meds(phone).length, 1);
    phone.online = false;
    const med = meds(phone)[0], visit = visits(phone)[0];
    phone.save('munea.meds', []); phone.save('munea.visits', []);
    phone.archive(med); phone.archive(visit);
    await settle(20);
    phone = phone.reopen();
    cloud.fail = (path, body) => (body.action === 'archive' ? 503 : 0);   // 連上了但主機還在忙
    await phone.pull(); await settle();
    assert.strictEqual(meds(phone).length + visits(phone).length, 0, '刪掉的又回來了');
    cloud.fail = null;
    phone = phone.reopen();
    const later = Date.now() + 10 * 60000;
    phone.app.Date = class extends Date { static now() { return later; } };
    await phone.pull(); await settle();
    assert.strictEqual(active(cloud).length, 0, '雲端還有 ' + active(cloud).length + ' 列');
    assert.strictEqual(meds(phone).length + visits(phone).length, 0);
  });

  await check('2 沒網路時改了時段：不會被雲端舊的蓋回去，連上後雲端跟著改', async () => {
    const cloud = solo();
    cloud.addReminder(row('mom', 'med_a', '血壓藥', ['早餐後', '晚餐後']));
    const phone = makePhone(cloud, 'mom');
    await refresh(phone);
    const med = Object.assign(meds(phone)[0], { time: '早餐後' });
    phone.save('munea.meds', [med]);
    cloud.fail = (path, body) => (body.action === 'save' ? 503 : 0);
    await phone.app.syncMedicationReminder(med);
    await refresh(phone);
    assert.deepStrictEqual(names(phone), ['血壓藥@早餐後']);
    cloud.fail = null;
    const later = Date.now() + 10 * 60000;
    phone.app.Date = class extends Date { static now() { return later; } };
    await refresh(phone);
    assert.deepStrictEqual(active(cloud).map(r => r.schedule.slotLabels), [['早餐後']]);
    assert.strictEqual(active(cloud)[0].schedule.originalReminderId, 'med_a', '用資料庫編號存檔時，手機原本的編號不可以弄丟');
  });

  await check('2 另一支手機刪掉的會跟著拿掉；雲端只是沒回那一筆的，手機上的不動', async () => {
    const cloud = solo();
    const gone = cloud.addReminder(row('mom', 'med_a', '血壓藥', ['早餐後']));
    const lost = cloud.addReminder(row('mom', 'med_b', '鈣片', ['睡前']));
    const phone = makePhone(cloud, 'mom');
    await refresh(phone);
    gone.status = 'archived';
    cloud.reminders = cloud.reminders.filter(r => r !== lost);
    await refresh(phone);
    assert.deepStrictEqual(names(phone), ['鈣片@睡前']);
  });

  await check('2 新手機登入後第一次同步就拿得到藥單和回診（不再靠家人圈那一格）', async () => {
    const cloud = solo();
    cloud.addReminder(row('mom', 'med_a', '血壓藥', ['早餐後']));
    cloud.state['g-1'] = { meds: [{ id: 'x', name: '家人的藥', time: '睡前' }] };
    const phone = makePhone(cloud, 'mom');
    await phone.pull(); await settle();
    assert.deepStrictEqual(names(phone), ['血壓藥@早餐後']);
  });

  await check('2 用藥清單的「移除」：同名不只一筆時，每一筆都跟雲端說', async () => {
    const cloud = solo();
    cloud.addReminder(row('mom', 'med_a', '止痛藥', ['睡前']));
    cloud.addReminder(row('mom', 'med_b', '止痛藥', ['睡前'], { schedule: { slotLabels: ['睡前'], days: '3 天', originalReminderId: 'med_b' } }));
    const phone = makePhone(cloud, 'mom');
    phone.save('munea.meds', [{ id: 'med_a', name: '止痛藥', time: '睡前', days: '長期' }, { id: 'med_b', name: '止痛藥', time: '睡前', days: '3 天' }]);
    const source = fs.readFileSync(process.env.MUNEA_APP_JS || 'web/src/app.js', 'utf8');
    const from = source.indexOf("  if ($('#medSlots')) $('#medSlots').addEventListener('click', e => {");
    const handler = source.slice(from, source.indexOf("  if ($('#medSlots')) $('#medSlots').addEventListener('change'", from));
    let click = null;
    Object.assign(phone.app, { $: () => ({ addEventListener: (name, fn) => { click = fn; } }), renderMedSlots() {}, _medEditing: true });
    vm.runInContext(handler, phone.app);
    const button = { dataset: { name: '止痛藥', slot: '睡前' } };
    click({ target: { closest: selector => (selector === '.ms-del' ? button : null) } });
    await settle();
    assert.strictEqual(active(cloud).length, 0, '雲端還留著 ' + active(cloud).length + ' 筆，下次同步會復活');
  });

  await check('2 登出、換帳號：還沒送到的提醒清掉，不會存進下一個人的帳號', async () => {
    const cloud = solo();
    cloud.users.son = { person: 'p-son', group: 'g-2' };
    const phone = makePhone(cloud, 'mom');
    phone.online = false;
    const med = { name: '媽媽的藥', time: '睡前' };
    await phone.app.syncMedicationReminder(med);
    assert.ok(phone.disk.getItem('munea.syncOutbox.v1').includes('媽媽的藥'));
    phone.uid = 'son';
    phone.app.syncAccountScopedCaches({ authUserId: 'son' });
    phone.online = true;
    await phone.pull(); await settle();
    assert.strictEqual(cloud.reminders.length, 0);
    assert.ok(!phone.disk.keys().some(key => String(phone.disk.getItem(key)).includes('媽媽的藥')));
  });

  // ── 重加＝新的療程 ──
  const day = offset => { const d = new Date(); d.setDate(d.getDate() + offset); return [d.getFullYear(), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0')].join('-'); };
  const COURSE = { id: 'med_a1', name: '抗生素', time: '早餐後', days: '7 天', by: '本人' };
  const due = phone => Array.from(phone.app.MuneaMedication.slotsFor(phone.app.loadMeds(), today())).map(slot => slot.medicationName + '@' + slot.slot).sort();
  const finishedCourse = async (extra, start) => {
    const cloud = solo();
    const med = Object.assign({}, COURSE, extra);
    cloud.addReminder(row('mom', med.id, med.name, ['早餐後'], { schedule: { slotLabels: ['早餐後'], days: med.days, by: med.by, originalReminderId: med.id } }));
    const phone = makePhone(cloud, 'mom', { medication: true, seed: { 'munea.meds': JSON.stringify([med]),
      'munea.medStartDates.v1': JSON.stringify({ [med.id + '|早餐後']: start || day(-60) }) } });
    await signIn(phone); await refresh(phone);
    return { cloud, phone };
  };
  // 用藥清單的「加入」：真的執行畫面上那顆按鍵的程式
  const addByForm = (phone, name, slots, days, photo) => {
    const source = fs.readFileSync(process.env.MUNEA_APP_JS || 'web/src/app.js', 'utf8');
    const from = source.indexOf("  if ($('#medAddBtn')) $('#medAddBtn').addEventListener('click', () => {");
    const handler = source.slice(from, source.indexOf('\n  });\n', from) + 7);
    let click = null;
    const chips = slots.map(t => ({ dataset: { t }, classList: { remove() {} } }));
    Object.assign(phone.app, { _medPendingPhoto: photo || '', _medFormOpen: true, renderMedList() {}, markJustAdded() {}, localizedMedicationSlotList: list => list.join(), askNotifyAfterFirstReminder() {},
      $: selector => ({ value: name, style: {}, classList: { remove() {} }, addEventListener: (type, fn) => { if (selector === '#medAddBtn') click = fn; } }) });
    phone.app.document.querySelectorAll = selector => (selector.startsWith('#medTimeChips') ? chips : []);
    phone.app.document.querySelector = () => ({ dataset: { d: days } });
    vm.runInContext(handler, phone.app);
    try { click(); } catch (error) { if (meds(phone).every(m => m.name !== name)) throw error; }   // 存好之後的畫面收尾不在這支測試的範圍
  };

  await check('重加 用聊聊再加一次已經吃完的療程：今天就提醒，舊的那筆不動，另一支手機也看得到', async () => {
    const { cloud, phone } = await finishedCourse();
    assert.deepStrictEqual(due(phone), [], '前提：舊的已經吃完');
    await phone.app.aiAddMedReminder({ name: '抗生素', slots: ['早餐後'], days: '7 天' });
    await refresh(phone); await refresh(phone);
    assert.deepStrictEqual(due(phone), ['抗生素@早餐後'], '新療程今天沒有提醒');
    assert.strictEqual(meds(phone).length, 2);
    assert.strictEqual(phone.disk.json('munea.medStartDates.v1')['med_a1|早餐後'], day(-60), '舊療程的開始日被動了');
    assert.strictEqual(active(cloud).length, 2);
  });

  await check('重加 用表單再加一次同一個療程（同名、同時段、同天數、同一個人）：開始日是今天', async () => {
    const { cloud, phone } = await finishedCourse();
    // 舊的那筆是舊版表單加的：編號照內容算
    const old = Object.assign({}, meds(phone)[0]); delete old.id; phone.app.ensureMedReminderId(old);
    const again = await finishedCourse({ id: old.id });
    addByForm(again.phone, '抗生素', ['早餐後'], '7 天');
    await settle(20); await refresh(again.phone); await refresh(again.phone);
    assert.deepStrictEqual(due(again.phone), ['抗生素@早餐後'], '新療程今天沒有提醒');
    assert.strictEqual(active(again.cloud).length, 2, '雲端只有 ' + active(again.cloud).length + ' 筆，換手機就分不出新舊療程');
    assert.ok(cloud);
  });

  await check('重加 療程吃到一半用聊聊再加一次：從今天重新算滿天數', async () => {
    const { phone } = await finishedCourse({ by: '' }, day(-3));
    const old = Object.assign({}, meds(phone)[0], { by: '' }); delete old.id; phone.app.ensureMedReminderId(old);
    const { phone: again } = await finishedCourse({ by: '', id: old.id }, day(-3));
    await again.app.aiAddMedReminder({ name: '抗生素', slots: ['早餐後'], days: '7 天' });
    await refresh(again); due(again);
    const last = again.app.MuneaMedication.slotsFor(again.app.loadMeds(), day(6)).length;
    assert.strictEqual(last, 1, '第七天已經沒有提醒了');
  });

  await check('重加 她同一件事叫了兩次（同一天的療程、長期藥、回診）還是一筆，照片留著', async () => {
    const cloud = solo();
    const phone = makePhone(cloud, 'mom', { medication: true });
    await signIn(phone);
    for (let i = 0; i < 2; i += 1) {
      await phone.app.aiAddMedReminder({ name: '抗生素', slots: ['早餐後'], days: '7 天' }); due(phone);
      await phone.app.aiAddMedReminder({ name: '血壓藥', slots: ['睡前'] });
      await phone.app.aiAddVisitReminder({ title: '眼科', dateISO: '2099-01-05', time: '10:00', remindBefore: 120 });
      if (!i) phone.save('munea.meds', meds(phone).map(m => Object.assign(m, m.name === '血壓藥' ? { photo: PHOTO } : {})));
      await refresh(phone);
    }
    assert.deepStrictEqual(names(phone), ['抗生素@早餐後', '血壓藥@睡前'].sort());
    assert.strictEqual(meds(phone).find(m => m.name === '血壓藥').photo, PHOTO);
    assert.strictEqual(visits(phone).length, 1);
    assert.strictEqual(active(cloud).length, 3);
  });

  await check('重加 刪掉之後斷網又加回同樣的藥和回診：連上後補得上去，不會被當成「別處刪掉的」丟掉', async () => {
    const cloud = solo();
    let phone = makePhone(cloud, 'mom');
    const add = async () => {
      await phone.app.aiAddMedReminder({ name: '血壓藥', slots: ['睡前'] });
      await phone.app.aiAddVisitReminder({ title: '眼科', dateISO: '2099-01-05', time: '10:00' });
    };
    await add(); await refresh(phone);
    const gone = [meds(phone)[0], visits(phone)[0]];
    phone.save('munea.meds', []); phone.save('munea.visits', []);
    gone.forEach(item => phone.archive(item)); await settle(20);
    assert.strictEqual(active(cloud).length, 0);
    phone.online = false; await add();
    phone = phone.reopen(); await refresh(phone); await refresh(phone);
    assert.deepStrictEqual([meds(phone).length, visits(phone).length, active(cloud).length], [1, 1, 2]);
  });

  const oldPhone = (cloud, medList, visitList) => makePhone(cloud, 'mom', { seed: {
    'munea.meds': JSON.stringify(medList || []), 'munea.visits': JSON.stringify(visitList || []) } });
  // ── 什麼情況才把兩份當成同一筆：一個條件一項 ──
  const OWN = { id: 'med_a', name: '血壓藥', time: '早餐後', days: '長期', by: '本人', photo: 'WHITE' };
  const lostCopy = extra => row('mom', '', '血壓藥', ['早餐後'], extra);
  const plan = extra => ({ schedule: Object.assign({ slotLabels: ['早餐後'], days: '長期', by: '本人' }, extra) });
  const pairCases = [
    ['手機自己的＋弄丟編號的雲端複本：併成一份', [OWN], [lostCopy()], 1],
    ['兩邊都是手機自己加的：不併', [OWN, Object.assign({}, OWN, { id: 'med_b', by: '', photo: '' })], [], 2],
    ['雲端那筆有它自己的手機編號（別人另外加的）：不併', [OWN], [row('mom', 'med_b', '血壓藥', ['早餐後'])], 2],
    ['兩邊都是雲端來的、手機上沒有自己的：不併', [], [lostCopy(), lostCopy()], 2],
    ['照片不同：不併', [OWN, Object.assign({}, OWN, { id: UUID(9), photo: 'PINK' })], [lostCopy({ id: UUID(9) })], 2],
    ['照片只有一邊有（照片不上雲）：照樣併', [OWN, Object.assign({}, OWN, { id: UUID(9), photo: '' })], [lostCopy({ id: UUID(9) })], 1],
    ['劑量不同：不併', [OWN], [lostCopy(plan({ dosage: '5mg' }))], 2],
    ['備註不同：不併', [OWN], [lostCopy(plan({ note: '飯後半小時' }))], 2],
    ['是不同人加的：不併', [OWN], [lostCopy(plan({ by: '' }))], 2],
    ['有天數的療程：不併', [Object.assign({}, OWN, { days: '7 天' })], [lostCopy(plan({ days: '7 天' }))], 2],
    ['時段不同：不併', [OWN], [lostCopy(plan({ slotLabels: ['睡前'] }))], 2],
    ['對得到兩份複本：分不出來，都留', [OWN], [lostCopy(), lostCopy()], 3],
  ];
  for (const [name, locals, rows, expected] of pairCases) {
    await check('併不併 ' + name, async () => {
      const cloud = solo();
      rows.forEach(item => cloud.addReminder(Object.assign({}, item)));
      const phone = oldPhone(cloud, locals.map(item => Object.assign({}, item)));
      await refresh(phone); await refresh(phone);
      assert.strictEqual(meds(phone).length, expected, '變成 ' + meds(phone).length + ' 份');
      locals.map(item => item.photo).filter(Boolean).forEach(photo => assert.ok(meds(phone).some(m => m.photo === photo), photo + ' 那張照片不見了'));
    });
  }

  await check('併不併 同名、同時段、長期，只靠照片分辨的兩顆：都留著、都上雲端，換手機也是兩顆', async () => {
    const cloud = solo();
    const phone = oldPhone(cloud, [OWN, Object.assign({}, OWN, { id: 'med_b', by: '', photo: 'PINK' })]);
    await refresh(phone); await refresh(phone);
    assert.deepStrictEqual(meds(phone).map(m => m.photo).sort(), ['PINK', 'WHITE']);
    const other = makePhone(cloud, 'mom');
    await refresh(other);
    assert.strictEqual(meds(other).length, 2);
  });

  await check('併不併 舊版表單加的兩顆同名藥編號會相同（沒編號的也是）：兩顆都留著、都上雲端', async () => {
    for (const id of ['med_a', undefined]) {
      const cloud = solo();
      const phone = oldPhone(cloud, [Object.assign({}, OWN, { id }), Object.assign({}, OWN, { id, photo: 'PINK' })]);
      await refresh(phone); await refresh(phone); await refresh(phone);
      assert.deepStrictEqual(meds(phone).map(m => m.photo).sort(), ['PINK', 'WHITE']);
      assert.strictEqual(active(cloud).length, 2, '雲端有 ' + active(cloud).length + ' 筆');
    }
  });

  // ── 斷網改的東西，補送前先看別的手機有沒有動過 ──
  const pair = async () => {
    const cloud = solo();
    cloud.addReminder(row('mom', 'med_a', '降血壓', ['早餐後', '晚餐後']));
    cloud.addReminder({ uid: 'mom', title: '回診', type: 'check_in', schedule: { date: '2027-01-05', time: '09:00', label: '', originalReminderId: 'visit_1' } });
    const a = makePhone(cloud, 'mom'), b = makePhone(cloud, 'mom');
    await refresh(a); await refresh(b);
    return { cloud, a, b };
  };
  const editMed = async (phone, change) => {
    const med = Object.assign({}, meds(phone)[0], change);
    phone.save('munea.meds', [med]); await phone.app.syncMedicationReminder(med); return med;
  };
  const editVisit = async (phone, change) => {
    const visit = Object.assign({}, visits(phone)[0], change);
    phone.save('munea.visits', [visit]); await phone.app.syncVisitReminder(visit);
  };
  const removeMed = async phone => { const med = meds(phone)[0]; phone.save('munea.meds', []); phone.archive(med); await settle(30); };

  await check('補送 A 斷網改了藥、B 把那顆刪掉：A 連上後不會復活，兩支手機都沒有', async () => {
    const { cloud, a, b } = await pair();
    a.online = false; await editMed(a, { time: '早餐後' });
    await removeMed(b);
    a.online = true; const again = a.reopen();
    await refresh(again); await refresh(b);
    assert.deepStrictEqual(active(cloud).map(r => r.title), ['回診'], '刪掉的藥復活了');
    assert.deepStrictEqual([meds(again).length, meds(b).length], [0, 0]);
    assert.deepStrictEqual(Object.keys(again.app.readSyncOutbox().reminders), [], '還留在待送清單');
  });

  await check('補送 A 斷網改了回診、B 也改了：以雲端（B）為準，兩支手機一致', async () => {
    const { cloud, a, b } = await pair();
    a.online = false; await editVisit(a, { time: '10:00' });
    await editVisit(b, { dateISO: '2027-02-01', time: '14:00' });
    a.online = true; await refresh(a); await refresh(b);
    const saved = active(cloud).find(r => r.type === 'check_in').schedule;
    assert.deepStrictEqual([saved.date, saved.time], ['2027-02-01', '14:00'], '被舊日期蓋掉了');
    assert.deepStrictEqual([a, b].map(p => visits(p)[0].dateISO + ' ' + visits(p)[0].time), ['2027-02-01 14:00', '2027-02-01 14:00']);
  });

  await check('補送 A 斷網刪了藥、B 這段時間改過它：以雲端為準，那顆藥回到 A', async () => {
    const { cloud, a, b } = await pair();
    a.online = false; await removeMed(a);
    await editMed(b, { time: '晚餐後' });
    a.online = true; await refresh(a);
    assert.deepStrictEqual(active(cloud).map(r => r.title).sort(), ['回診', '降血壓'].sort());
    assert.deepStrictEqual(names(a), ['降血壓@晚餐後']);
  });

  await check('補送 沒有別人動過：照樣補送（雲端只是更新時間變了、內容一樣，也算沒人動過）', async () => {
    const { cloud, a } = await pair();
    a.online = false; await editMed(a, { time: '早餐後' }); await editVisit(a, { time: '10:00' });
    cloud.reminders.forEach(r => { r.updatedAt = '2026-12-25T00:00:00.000Z'; });
    a.online = true; await refresh(a);
    assert.deepStrictEqual(active(cloud).map(r => r.schedule.time || r.schedule.slotLabels.join()).sort(), ['10:00', '早餐後'].sort());
  });

  await check('補送 沒送到之後、同步之前又改一次：一樣先看雲端，不會讓 B 刪掉的復活', async () => {
    const { cloud, a, b } = await pair();
    a.online = false; await editMed(a, { time: '早餐後' });
    await removeMed(b);
    a.online = true; await editMed(a, { time: '晚餐後' }); await settle(50);
    assert.deepStrictEqual(active(cloud).map(r => r.title), ['回診'], '刪掉的藥復活了');
    assert.strictEqual(meds(a).length, 0);
  });

  await check('補送 主機收下但回覆沒到，又斷網改了一次：認得是自己送的，後改的送得上去', async () => {
    const { cloud, a } = await pair();
    cloud.before = (path, body) => { if (body.action === 'save') a.online = false; };
    await editMed(a, { time: '早餐後' });
    cloud.before = null;
    await editMed(a, { time: '晚餐後' });
    a.online = true; await refresh(a);
    assert.deepStrictEqual(active(cloud).find(r => r.type === 'medication').schedule.slotLabels, ['晚餐後']);
  });

  await check('補送 新加的藥主機收下但回覆沒到，B 隨後把它刪掉：不會復活，A 也跟著拿掉', async () => {
    const cloud = solo();
    const a = makePhone(cloud, 'mom'), b = makePhone(cloud, 'mom');
    await refresh(a);
    cloud.before = (path, body) => { if (body.action === 'save') a.online = false; };
    await a.app.aiAddMedReminder({ name: '鈣片', slots: ['睡前'] });
    cloud.before = null;
    await refresh(b); await removeMed(b);
    a.online = true; await refresh(a);
    assert.deepStrictEqual([active(cloud).length, meds(a).length], [0, 0]);
  });

  await check('補送 剛加完就被 B 刪掉、A 還沒重新整理過：A 也知道要拿掉', async () => {
    const cloud = solo();
    const a = makePhone(cloud, 'mom'), b = makePhone(cloud, 'mom');
    await a.app.aiAddMedReminder({ name: '鈣片', slots: ['睡前'] });
    await refresh(b); await removeMed(b);
    await refresh(a);
    assert.strictEqual(meds(a).length, 0);
  });

  await check('補送 看不到雲端現在的樣子就先不送；當場送得出去的不多跑一趟', async () => {
    const { cloud, a } = await pair();
    const sent = action => cloud.calls.filter(c => c.path === '/routine-reminders' && c.body.action === action).length;
    let lists = sent('list');
    await editMed(a, { time: '早餐後' });
    assert.strictEqual(sent('list'), lists, '沒失敗過的也多拉了一次');
    a.online = false; await editMed(a, { time: '晚餐後' }); a.online = true;
    cloud.fail = (path, body) => (body.action === 'list' && !body.status ? 503 : 0);
    const saves = sent('save');
    await refresh(a);
    assert.strictEqual(sent('save'), saves, '不知道雲端變成怎樣就送了');
    assert.deepStrictEqual(names(a), ['降血壓@晚餐後'], '還沒送到的改動不可以被雲端舊的蓋掉');
    cloud.fail = null; await refresh(a);
    assert.deepStrictEqual(active(cloud).find(r => r.type === 'medication').schedule.slotLabels, ['晚餐後']);
  });

  await check('補送 手機存不進待送清單：還是照送，沒送到就老實說沒送到', async () => {
    const { cloud, a } = await pair();
    const setItem = a.disk.setItem;
    a.disk.setItem = (key, value) => { if (key === 'munea.syncOutbox.v1') throw new Error('QuotaExceededError'); setItem(key, value); };
    const med = Object.assign({}, meds(a)[0], { time: '早餐後' });
    const answer = await a.app.syncMedicationReminder(med);
    assert.deepStrictEqual(active(cloud).find(r => r.type === 'medication').schedule.slotLabels, ['早餐後'], '根本沒送出去');
    assert.ok(answer && answer.ok && answer.reminder, '回的不是主機的答覆');
    a.online = false;
    assert.strictEqual(await a.app.syncMedicationReminder(med), null, '沒送出去卻說成功');
  });

  // ── 從沒上過雲端的補傳一次 ──
  // 舊版送失敗就算了，藥只在手機裡：這裡直接把「舊版留下來的樣子」放進手機（沒有待送清單、沒有雲端編號）
  const OLD_MED = { id: 'med_a', name: '血壓藥', time: '早餐後、晚餐後', days: '長期', by: '本人', photo: PHOTO };
  const OLD_VISIT = { id: 1797000000000, title: '心臟科', dateISO: '2026-12-30', time: '09:00', label: '12/30', remindBefore: 1440 };
  const cloudNames = cloud => active(cloud).map(r => r.title).sort();

  await check('補傳 舊版沒送成功的藥和回診：登入後第一次同步補上去，換手機看得到，照片不上雲', async () => {
    const cloud = solo();
    cloud.addReminder(row('mom', 'med_x', '鈣片', ['睡前']));
    const phone = oldPhone(cloud, [OLD_MED], [OLD_VISIT]);
    await phone.pull(); await settle();
    assert.deepStrictEqual(cloudNames(cloud), ['心臟科', '血壓藥', '鈣片'].sort(), '雲端只有：' + cloudNames(cloud));
    assert.ok(!JSON.stringify(cloud.reminders).includes('base64'), '照片不可以上雲');
    assert.strictEqual(meds(phone).find(m => m.name === '血壓藥').photo, PHOTO);
    const other = makePhone(cloud, 'mom');
    await other.pull(); await settle();
    assert.deepStrictEqual(names(other), ['血壓藥@早餐後、晚餐後', '鈣片@睡前'].sort());
    assert.strictEqual(visits(other)[0].remindBefore, 1440);
  });

  await check('補傳 只補一次；存了卻沒收到回覆、清單弄丟重來一遍，都還是一列', async () => {
    const cloud = solo();
    let phone = oldPhone(cloud, [OLD_MED], [OLD_VISIT]);
    cloud.before = (path, body) => { if (body.action === 'save') phone.online = false; };   // 主機收下了，回覆沒到手機
    await refresh(phone);
    cloud.before = null;
    for (let i = 0; i < 3; i += 1) { phone = phone.reopen(); phone.online = true; await phone.pull(); await settle(); }
    assert.strictEqual(active(cloud).length, 2, '雲端有 ' + active(cloud).length + ' 列');
    assert.ok(meds(phone)[0].cloudId && visits(phone)[0].cloudId, '補上去之後要記得它的雲端編號');
    const saves = () => cloud.calls.filter(c => c.path === '/routine-reminders' && c.body.action === 'save').length;
    const sent = saves();
    phone = phone.reopen(); await refresh(phone); await refresh(phone);
    assert.strictEqual(saves(), sent, '補過了還一直送');
    // 最壞的情形：連「補過了」的記號和雲端編號都沒了，整個再補一次
    phone = oldPhone(cloud, [OLD_MED], [OLD_VISIT]);
    await refresh(phone); await refresh(phone);
    assert.strictEqual(cloud.reminders.length, 2);
  });

  await check('補傳 在另一支手機刪掉的不會復活（八種留下來的樣子）', async () => {
    const day = slots => ({ slotLabels: slots, days: '長期', by: '本人' });
    const gone = (cloud, extra) => cloud.addReminder(row('mom', 'med_a', '血壓藥', ['早餐後', '晚餐後'], Object.assign({ status: 'archived' }, extra)));
    const cases = {
      同一個編號已封存: cloud => { gone(cloud); return OLD_MED; },
      同一個編號但先改過時段才刪掉: cloud => { gone(cloud, { schedule: Object.assign(day(['早餐後']), { originalReminderId: 'med_a' }) }); return OLD_MED; },
      編號不同但內容一模一樣: cloud => { gone(cloud, { schedule: Object.assign(day(['早餐後', '晚餐後']), { originalReminderId: 'med_other' }) }); return OLD_MED; },
      對應弄丟但內容一樣: cloud => { gone(cloud, { schedule: day(['晚餐後', '早餐後']) }); return OLD_MED; },
      對應弄丟而且先被拿掉一個時段: cloud => { gone(cloud, { schedule: day(['早餐後']) }); return OLD_MED; },
      手機上那份是資料庫編號: cloud => { const saved = gone(cloud, { schedule: day(['早餐後']), title: '別的' }); return Object.assign({}, OLD_MED, { id: saved.id }); },
      對過雲端但雲端完全沒有這筆了: () => Object.assign({}, OLD_MED, { cloudId: UUID(1) }),
      舊版收成兩份留下的別名: () => Object.assign({}, OLD_MED, { aliases: [UUID(2)] }),
    };
    for (const name of Object.keys(cases)) {
      const cloud = solo();
      const med = cases[name](cloud);
      cloud.addReminder({ uid: 'mom', title: '心臟科', type: 'check_in', status: 'archived', schedule: { date: '2026-12-30', time: '09:00', originalReminderId: '1797000000000' } });
      const before = cloud.reminders.length;
      const phone = oldPhone(cloud, [med], [OLD_VISIT]);
      await phone.pull(); await settle(); await refresh(phone);
      assert.deepStrictEqual(cloudNames(cloud), [], name + '：復活了 ' + cloudNames(cloud));
      assert.strictEqual(cloud.reminders.length, before, name + '：多了一列');
    }
  });

  await check('補傳 另一支手機把它改成只剩一個時段：不會把改之前的樣子補成第二顆', async () => {
    const cloud = solo();
    cloud.addReminder(row('mom', '', '血壓藥', ['早餐後']));
    const phone = oldPhone(cloud, [OLD_MED]);
    await refresh(phone); await refresh(phone);
    assert.strictEqual(active(cloud).length, 1);
  });

  await check('補傳 同名但確定是另一顆的（雲端那顆有自己的手機編號）照樣補得上去', async () => {
    const cloud = solo();
    cloud.addReminder(row('mom', 'med_b', '血壓藥', ['睡前']));
    const phone = oldPhone(cloud, [OLD_MED]);
    await refresh(phone); await refresh(phone);
    assert.strictEqual(active(cloud).length, 2);
    assert.deepStrictEqual(names(phone), ['血壓藥@早餐後、晚餐後', '血壓藥@睡前'].sort());
  });

  await check('補傳 拿不到封存的紀錄就先不補，下次拿到了再補；紀錄多到拿不完就不補', async () => {
    const cloud = solo();
    let phone = oldPhone(cloud, [OLD_MED]);
    cloud.fail = (path, body) => (body.action === 'list' && body.status !== 'active' ? 503 : 0);
    await refresh(phone);
    assert.strictEqual(cloud.reminders.length, 0, '還分不出是不是別處刪掉的就補上去了');
    cloud.fail = null;
    phone = phone.reopen(); await refresh(phone);
    assert.deepStrictEqual(cloudNames(cloud), ['血壓藥']);
    const busy = solo();
    for (let i = 0; i < 520; i += 1) busy.addReminder(row('mom', 'med_old' + i, '舊藥' + i, ['睡前'], { status: 'archived' }));
    const crowded = oldPhone(busy, [OLD_MED]);
    await refresh(crowded);
    assert.strictEqual(active(busy).length, 0);
  });

  await check('補傳 補到一半主機在忙：留著下次補；這段時間他自己刪掉的就不補了', async () => {
    const cloud = solo();
    let phone = oldPhone(cloud, [OLD_MED, { id: 'med_c', name: '鈣片', time: '睡前', days: '長期' }]);
    cloud.fail = (path, body) => (body.action === 'save' ? 503 : 0);
    await refresh(phone);
    const removed = meds(phone).find(m => m.name === '鈣片');
    phone.save('munea.meds', meds(phone).filter(m => m !== removed && m.name !== '鈣片'));
    phone.archive(removed); await settle(20);
    cloud.fail = null;
    phone = phone.reopen();
    const later = Date.now() + 10 * 60000;
    phone.app.Date = class extends Date { static now() { return later; } };
    await refresh(phone);
    assert.deepStrictEqual(cloudNames(cloud), ['血壓藥']);
  });

  await check('補傳 沒登入時先記的藥，第一次登入後會補上去；登出換人不會補到別人那裡', async () => {
    const cloud = solo();
    cloud.users.son = { person: 'p-son', group: 'g-2' };
    const phone = makePhone(cloud, 'mom', { seed: { 'munea.lastAuthUser': '', 'munea.meds': JSON.stringify([OLD_MED]) } });
    phone.uid = null;
    await refresh(phone);
    assert.strictEqual(cloud.reminders.length, 0);
    phone.uid = 'mom';
    phone.app.syncAccountScopedCaches({ authUserId: 'mom' });
    await phone.pull(); await settle();
    assert.deepStrictEqual(active(cloud).map(r => r.uid + r.title), ['mom血壓藥']);
    phone.uid = null;
    phone.app.syncAccountScopedCaches({ event: 'SIGNED_OUT' });
    phone.uid = 'son';
    phone.app.syncAccountScopedCaches({ authUserId: 'son' });
    await phone.pull(); await settle();
    assert.strictEqual(cloud.reminders.filter(r => r.uid === 'son').length, 0);
  });

  // ── 明講要再加的（第二輪審查）：雲端那筆已經在別處刪掉，也不可以少一顆 ──
  const VISIT = { title: '眼科', dateISO: '2099-01-05', time: '10:00', remindBefore: 60 };
  const sayAgain = async phone => { await phone.app.aiAddMedReminder({ name: '降血壓藥', slots: ['早餐後'] }); await phone.app.aiAddVisitReminder(VISIT); };
  const busy = (path, body) => (path === '/routine-reminders' && body.action === 'save' ? 500 : 0);
  const release = phone => {   // 不等「主機忙，隔一下再試」的那一分鐘
    const box = phone.disk.json('munea.syncOutbox.v1');
    Object.values(box.reminders).concat(Object.values(box.family)).forEach(item => { delete item.holdUntil; });
    phone.save('munea.syncOutbox.v1', box);
  };
  // A 加了藥（有照片、今天吃了）和回診；B 刪掉（或改掉），A 還沒重新整理過
  const goneElsewhere = async change => {
    const cloud = solo();
    const a = makePhone(cloud, 'mom', { medication: true }), b = makePhone(cloud, 'mom');
    await signIn(a); await sayAgain(a); await refresh(a); await refresh(b);
    a.save('munea.meds', meds(a).map(m => Object.assign(m, { photo: PHOTO })));
    const service = a.app.MuneaMedication;
    const ticked = service.setStatus(service.dayEvents(a.app.loadMeds())[0], 'taken', 'home').takenAt;
    if (change) await editMed(b, change);
    else {
      const gone = [meds(b)[0], visits(b)[0]];
      b.save('munea.meds', []); b.save('munea.visits', []); gone.forEach(item => b.archive(item)); await settle(30);
    }
    return { cloud, a, b, ticked };
  };
  const tickedAt = phone => Array.from(phone.app.MuneaMedication.dayEvents(phone.app.loadMeds())).filter(e => e.status === 'taken').map(e => e.takenAt);
  const rowsOf = cloud => active(cloud).map(r => r.title).sort();

  await check('明講 別支手機已刪掉、這支再加一次而第一次存檔失敗：藥和回診都補得上去，照片和今天的勾都在', async () => {
    const { cloud, a, b, ticked } = await goneElsewhere();
    cloud.fail = busy; await sayAgain(a); cloud.fail = null;
    assert.strictEqual(active(cloud).length, 0, '前提：這次沒存到');
    release(a); const phone = a.reopen();
    await signIn(phone);
    for (let i = 0; i < 3; i += 1) await refresh(phone);
    assert.deepStrictEqual([names(phone), visits(phone).map(v => v.title)], [['降血壓藥@早餐後'], ['眼科']], '他剛剛明講要加的不見了');
    assert.deepStrictEqual(rowsOf(cloud), ['眼科', '降血壓藥'].sort());
    assert.strictEqual(meds(phone)[0].photo, PHOTO);
    const summary = phone.app.MuneaMedication.daySummary(null, phone.app.loadMeds());
    assert.deepStrictEqual([summary.taken, summary.expected, tickedAt(phone)], [1, 1, [ticked]], '今天的勾沒跟著走');
    assert.strictEqual(visits(phone)[0].remindBefore, 60);
    await refresh(b);
    assert.deepStrictEqual([meds(b).length, visits(b).length], [1, 1], '另一支手機看不到');
  });

  await check('明講 補送時又斷一次：換過編號的那筆還在，下次照樣補得上去、不會多一份', async () => {
    const { cloud, a } = await goneElsewhere();
    cloud.fail = busy; await sayAgain(a); release(a);
    await refresh(a); await refresh(a);
    assert.deepStrictEqual([meds(a).length, visits(a).length], [1, 1]);
    cloud.fail = null; release(a);
    await refresh(a); await refresh(a);
    assert.deepStrictEqual([meds(a).length, visits(a).length, active(cloud).length], [1, 1, 2]);
  });

  await check('明講 沒存到之後又改了一次時段：還是他明講要加的，照改過的補上去', async () => {
    const { cloud, a } = await goneElsewhere();
    cloud.fail = busy; await sayAgain(a); await editMed(a, { time: '睡前' }); cloud.fail = null;
    release(a); await refresh(a); await refresh(a);
    assert.deepStrictEqual(names(a), ['降血壓藥@睡前']);
    assert.deepStrictEqual(rowsOf(cloud), ['眼科', '降血壓藥'].sort());
  });

  await check('明講 當場就存成功：不會多出一份，照片留著', async () => {
    const { cloud, a, b } = await goneElsewhere();
    await sayAgain(a);
    await refresh(a); await refresh(a); await refresh(b);
    assert.deepStrictEqual([meds(a).length, visits(a).length, meds(b).length, active(cloud).length, cloud.reminders.length], [1, 1, 1, 2, 2]);
    assert.strictEqual(meds(a)[0].photo, PHOTO);
  });

  await check('明講 別支手機把它改成別的時段、這支照原本的再加而沒存到：兩筆都留', async () => {
    const { cloud, a, ticked } = await goneElsewhere({ time: '睡前' });
    cloud.fail = busy; await a.app.aiAddMedReminder({ name: '降血壓藥', slots: ['早餐後'] }); cloud.fail = null;
    release(a); await refresh(a); await refresh(a);
    assert.deepStrictEqual(names(a), ['降血壓藥@早餐後', '降血壓藥@睡前'].sort());
    assert.strictEqual(active(cloud).filter(r => r.type === 'medication').length, 2);
    const summary = a.app.MuneaMedication.daySummary(null, a.app.loadMeds());
    assert.deepStrictEqual([summary.taken, summary.expected, tickedAt(a)], [1, 2, [ticked]]);
  });

  await check('明講 同一通裡說兩次仍是一筆（連得上、斷網、主機收下但沒回都一樣）；中間剛好在別處刪掉的會回來，也只有一筆', async () => {
    for (const how of ['online', 'offline', 'silent', 'silent+刪掉']) {
      const silent = how.startsWith('silent');
      const cloud = solo();
      const a = makePhone(cloud, 'mom'), b = makePhone(cloud, 'mom');
      await refresh(a);
      if (how === 'offline') a.online = false;
      if (silent) cloud.before = (path, body) => { if (body.action === 'save') a.online = false; };
      await a.app.aiAddMedReminder({ name: '降血壓藥', slots: ['早餐後'] });
      if (silent) a.online = true;
      await a.app.aiAddVisitReminder(VISIT);
      if (silent) a.online = true;
      await sayAgain(a);
      cloud.before = null;
      if (how === 'silent+刪掉') {
        await refresh(b); assert.deepStrictEqual([meds(b).length, visits(b).length], [1, 1], '前提：主機收下了');
        const visit = visits(b)[0]; b.save('munea.visits', []); b.archive(visit); await removeMed(b);
      }
      a.online = true; await refresh(a); await refresh(a);
      assert.deepStrictEqual([meds(a).length, visits(a).length, active(cloud).length], [1, 1, 2], how);
    }
  });

  await check('明講 主機收下但沒回、別支手機馬上刪掉，他再講一次：藥和回診都在（隔多久都一樣）', async () => {
    for (const minutes of [0, 11]) for (const kind of ['med', 'visit']) {
      const cloud = solo();
      const a = makePhone(cloud, 'mom'), b = makePhone(cloud, 'mom');
      const say = () => (kind === 'med' ? a.app.aiAddMedReminder({ name: '降血壓藥', slots: ['早餐後'] }) : a.app.aiAddVisitReminder(VISIT));
      const kept = phone => meds(phone).length + visits(phone).length;
      await refresh(a);
      cloud.before = (path, body) => { if (body.action === 'save') a.online = false; };
      await say(); cloud.before = null; a.online = true;
      await refresh(b); assert.strictEqual(kept(b), 1, '前提：主機收下了');
      if (kind === 'med') await removeMed(b); else { const visit = visits(b)[0]; b.save('munea.visits', []); b.archive(visit); await settle(30); }
      const shift = minutes * 60000, now = a.app.Date;
      a.app.Date = class extends now { constructor(...args) { super(...(args.length ? args : [now.now() + shift])); } static now() { return now.now() + shift; } };
      await say();
      for (let i = 0; i < 3; i += 1) await refresh(a);
      const again = a.reopen(); await refresh(again); await refresh(b);
      assert.deepStrictEqual([kept(again), kept(b), active(cloud).length], [1, 1, 1], kind + '，' + minutes + ' 分鐘後再講');
    }
  });

  // ── 舊版把整圈共用的藥單寫進每支手機：只有確定從頭到尾只有自己一個人才補傳 ──
  const DAD_MED = { id: 'med_dad', name: '爸爸的抗凝血藥', time: '早餐後', days: '長期', by: '本人', photo: '' };
  const DAD_VISIT = { id: 1797000000001, title: '爸爸的回診', dateISO: '2099-01-05', time: '09:00', label: '1/5' };
  const withDad = () => { const cloud = solo(); cloud.users.dad = { person: 'p-dad', group: 'g-1' }; return cloud; };
  const mine = cloud => active(cloud).filter(r => r.uid === 'mom').map(r => r.title);
  const oldShared = (cloud, seed) => makePhone(cloud, 'mom', { medication: true, seed: Object.assign({
    'munea.meds': JSON.stringify([DAD_MED]), 'munea.visits': JSON.stringify([DAD_VISIT]) }, seed) });

  await check('家人的藥 圈裡兩個人時，家人的藥和回診不會出現在我的雲端清單；手機上照留、照提醒', async () => {
    const alone = withDad();
    await refresh(oldShared(alone));   // 開 App 後只跑到提醒同步、健康圈那一趟還沒跑
    assert.deepStrictEqual(mine(alone), [], '家人的東西變成我帳號裡的正式資料');
    const cloud = withDad();
    let phone = oldShared(cloud);
    await signIn(phone);
    for (let i = 0; i < 2; i += 1) { await phone.pull(); await settle(); phone = phone.reopen(); await refresh(phone); }
    assert.deepStrictEqual(mine(cloud), [], '家人的東西變成我帳號裡的正式資料');
    assert.deepStrictEqual([names(phone), visits(phone).length, due(phone)], [['爸爸的抗凝血藥@早餐後'], 1, ['爸爸的抗凝血藥@早餐後']]);
    await editMed(phone, { time: '睡前' });
    assert.deepStrictEqual(mine(cloud), ['爸爸的抗凝血藥'], '他自己編輯那一筆，照平常上傳');
  });

  await check('家人的藥 名單沒拉到就先不補；拉到了、真的只有自己才補', async () => {
    const cloud = solo();
    const phone = oldShared(cloud);
    cloud.fail = path => (path === '/family-members' ? 503 : 0);
    await phone.pull(); await settle();
    assert.deepStrictEqual(mine(cloud), [], '不知道圈裡有誰就傳了');
    cloud.fail = null; cloud.members['g-1'] = [];
    await phone.pull(); await settle(); await refresh(phone);
    assert.deepStrictEqual(mine(cloud), [], '主機給空名單也當成只有自己');
    delete cloud.members['g-1'];
    await refresh(phone);
    assert.strictEqual(mine(cloud).length, 2);
    const odd = solo(); odd.members['g-1'] = [{ id: 'p-dad', displayName: '爸爸' }];
    await refresh(oldShared(odd));
    assert.deepStrictEqual(mine(odd), [], '名單上那一個人不是我');
  });

  await check('家人的藥 上一次拉到的名單不算數：這次沒拉到就先不補', async () => {
    const cloud = solo();
    const phone = oldShared(cloud);
    cloud.fail = (path, body) => (path === '/routine-reminders' && body.action === 'list' && !body.status ? 503 : 0);   // 名單拉到了，全部的紀錄沒拉到
    await phone.pull(); await settle();
    cloud.fail = path => (path === '/family-members' ? 503 : 0);
    await refresh(phone);
    assert.deepStrictEqual(mine(cloud), []);
  });

  await check('家人的藥 現在只剩自己、但手機上看得出以前有家人：不補（名單、健康數字，先被新拉的蓋掉也一樣）', async () => {
    const traces = {
      名單: { 'munea.circleMembers': JSON.stringify([{ name: '我', self: true }, { name: '爸爸', self: false, personId: 'p-dad' }]) },
      健康數字: { 'munea.famVitals': JSON.stringify({ 'p-mom': { name: '我' }, 'p-dad': { name: '爸爸' } }) },
    };
    for (const [name, seed] of Object.entries(traces).concat([['名單', traces.名單]])) {
      const cloud = solo();
      cloud.state['g-1'] = { vitals: { 'p-mom': { name: '我' } } };
      if (name === '名單') {   // 家人狀態那一趟失敗、新名單又比提醒早到
        cloud.fail = path => (path === '/family/state' ? 503 : 0);
        cloud.before = path => (path === '/routine-reminders' ? settle(20) : null);
      }
      const phone = oldShared(cloud, seed);
      await phone.pull(); await settle(); await phone.pull(); await refresh(phone);
      assert.deepStrictEqual(mine(cloud), [], name + '：傳上去了');
    }
  });

  await check('家人的藥 名單還沒拉到就退出健康圈：退出之後也不補', async () => {
    const cloud = withDad();
    const phone = oldShared(cloud, { 'munea.circleMembers': JSON.stringify([{ name: '我', self: true }, { name: '爸爸', self: false }]) });
    cloud.fail = path => (path === '/account-bootstrap' ? 0 : 503);   // 開 App 到現在主機都在忙
    await phone.pull(); await settle();
    // 退出時畫面那段程式會把名單改成只剩自己
    const source = fs.readFileSync(process.env.MUNEA_APP_JS || 'web/src/app.js', 'utf8');
    const from = source.indexOf('  function saveCircle(a2) {');
    vm.runInContext(source.slice(from, source.indexOf('\n  }\n', from) + 4) + '\nsaveCircle([{ name: "我", self: true }]);', phone.app);
    cloud.users.mom.group = 'g-2'; phone.disk.setItem('munea.familyGroupId', 'g-2'); cloud.fail = null;
    await phone.pull(); await settle(); await refresh(phone);
    assert.deepStrictEqual(mine(cloud), []);
  });

  // ── 拆開相同編號 ──
  await check('拆開 原本那個編號在別處刪掉了：拆出來的只留在手機上，不會等於復活', async () => {
    const cloud = solo();
    cloud.addReminder(row('mom', 'med_x', '止痛藥', ['早餐後'], { status: 'archived' }));
    cloud.addReminder({ uid: 'mom', title: '眼科', type: 'check_in', status: 'archived', schedule: { date: '2099-01-05', time: '10:00', label: '', originalReminderId: '77' } });
    const twin = { id: 'med_x', name: '止痛藥', time: '早餐後', days: '長期', by: '本人' };
    // 拆出來的那筆後來改過名字、時段：內容對不起來，也要認得它是從哪個編號拆的
    const phone = oldPhone(cloud, [Object.assign({ photo: 'WHITE' }, twin), Object.assign({}, twin, { name: '止痛藥加強', time: '睡前', photo: 'PINK' })],
      [{ id: 77, title: '眼科', dateISO: '2099-01-05', time: '10:00' }, { id: 77, title: '眼科複診', dateISO: '2099-02-05', time: '10:00' }]);
    for (let i = 0; i < 3; i += 1) await refresh(phone);
    assert.deepStrictEqual(active(cloud).map(r => r.title), [], '刪掉的又上去了');
    assert.deepStrictEqual([meds(phone).length, visits(phone).length], [2, 2]);
  });

  await check('拆開 今天已經打的勾兩筆都有；有天數的療程開始日沿用原本那筆，不會從今天重新算', async () => {
    for (const id of ['med_x', undefined]) {
      const cloud = solo();
      const twin = { id, name: '消炎藥', time: '早餐後', days: '3 天', by: '本人' };
      const key = id || '消炎藥';
      const phone = makePhone(cloud, 'mom', { medication: true, seed: {
        'munea.meds': JSON.stringify([Object.assign({ photo: 'WHITE' }, twin), Object.assign({ photo: 'PINK' }, twin)]),
        'munea.medStartDates.v1': JSON.stringify({ [key + '|早餐後']: day(-1) }) } });
      await signIn(phone);
      const service = phone.app.MuneaMedication;
      const ticked = service.setStatus(service.dayEvents(phone.app.loadMeds())[0], 'taken', 'home').takenAt;
      await refresh(phone); await refresh(phone);
      assert.strictEqual(meds(phone).length, 2);
      assert.deepStrictEqual(tickedAt(phone), [ticked, ticked], '今天的勾沒跟著走');
      const summary = service.daySummary(null, phone.app.loadMeds());
      assert.deepStrictEqual([summary.taken, summary.expected], [2, 2], '拆出來的那筆變成還沒吃');
      const count = offset => service.slotsFor(phone.app.loadMeds(), day(offset)).length;
      assert.deepStrictEqual([count(1), count(2)], [2, 0], '療程從今天重新算了');
      assert.strictEqual(active(cloud).length, 2, '只有自己一個人：兩筆都要上雲端');
    }
  });

  // 主機那邊的打卡紀錄：存什麼就留什麼，下次開 App 會整批拉回來
  const withDoses = (phone, shelf) => phone.app.MuneaMedication.configure({ scope: 'p-mom', meds: phone.app.loadMeds, post: async body => {
    if (body.action === 'list') return { ok: true, doses: Object.values(shelf) };
    shelf[body.dose.doseKey] = body.dose; return { ok: true, dose: body.dose };
  } });
  const tomorrow = phone => {
    const now = phone.app.Date, shift = 24 * 3600000;
    phone.app.Date = class extends now { constructor(...args) { super(...(args.length ? args : [now.now() + shift])); } static now() { return now.now() + shift; } };
    phone.app.MuneaMedication.reconcileMissed();
  };

  await check('補編號 很舊、沒有編號的藥：紀錄搬到編號底下，隔天看昨天不會多一筆「沒吃」（重開從主機拉回來也一樣）', async () => {
    for (const reopen of [true, false]) for (const when of ['先打勾再升級', '升級後才打勾', '都沒打勾']) {
      const cloud = solo(), shelf = {};
      // 同名不同時段的兩種藥都沒有編號：各搬各的
      const list = [{ name: '血壓藥', time: '早餐後', days: '長期', by: '本人' }, { name: '血壓藥', time: '晚餐後', days: '長期', by: '本人' }];
      let phone = makePhone(cloud, 'mom', { medication: true, seed: { 'munea.meds': JSON.stringify(list) } });
      const tick = () => { const s = phone.app.MuneaMedication; s.setStatus(s.dayEvents(phone.app.loadMeds()).find(e => e.slot === '早餐後'), 'taken', 'home'); };
      await withDoses(phone, shelf);
      if (when === '先打勾再升級') tick();
      await settle(20); assert.ok(shelf[today() + '|血壓藥|早餐後'], '前提：記在藥名底下的已經送上主機');
      await refresh(phone); await refresh(phone);
      if (when === '升級後才打勾') tick();
      await settle(20);
      if (reopen) { phone = phone.reopen(); await withDoses(phone, shelf); await refresh(phone); await settle(20); }   // 不重開＝App 一直開著過夜
      const taken = when === '都沒打勾' ? 0 : 1;
      const now = phone.app.MuneaMedication.daySummary(null, phone.app.loadMeds());
      assert.deepStrictEqual([now.taken, now.expected], [taken, 2], when + '，今天');
      tomorrow(phone);
      const past = phone.app.MuneaMedication.daySummary(today(), phone.app.loadMeds());
      assert.deepStrictEqual([past.taken, past.expected, past.missed], [taken, 2, 2 - taken], when + '，隔天看昨天');
      assert.strictEqual(new Set(meds(phone).map(m => m.id)).size, 2);
    }
  });

  reachedEnd = true;
  const failed = results.filter(ok => !ok).length;
  console.log(failed ? `提醒同步：${failed}／${results.length} 項沒過` : `提醒同步 PASS：${results.length} 項`);
  process.exit(failed ? 1 : 0);
})();

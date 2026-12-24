#!/usr/bin/env node
/* 吃藥、回診提醒的待送與合併（2026-12-24）：真的執行 app.js 與 medication.js，對著一座照主機規矩回話的假雲端。
 *
 * 以前的樣子：
 *   - 手機用 med_xxx 編號、主機回資料庫編號，重開 App 同一顆藥就變兩份；打的勾分在兩個編號底下。
 *   - 存檔、刪除時沒網路就算了：新增的別支手機看不到，刪掉的下次開 App 又回來。
 *   - 回診「提前多久提醒」重開後變回兩小時。
 *   - 舊版沒送成功的藥和回診只留在手機裡，換手機就不見；但別支手機刪掉的不可以被補回來。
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
    cloud.addReminder(row('mom', '', '血壓藥', ['早餐後']));     // 舊版留下的重複列
    cloud.addReminder({ uid: 'mom', title: '眼科', type: 'check_in', schedule: { date: '2027-01-05', time: '10:00', originalReminderId: 5 } });
    let phone = makePhone(cloud, 'mom');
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

  // ── 從沒上過雲端的補傳一次 ──
  // 舊版送失敗就算了，藥只在手機裡：這裡直接把「舊版留下來的樣子」放進手機（沒有待送清單、沒有雲端編號）
  const OLD_MED = { id: 'med_a', name: '血壓藥', time: '早餐後、晚餐後', days: '長期', by: '本人', photo: PHOTO };
  const OLD_VISIT = { id: 1797000000000, title: '心臟科', dateISO: '2026-12-30', time: '09:00', label: '12/30', remindBefore: 1440 };
  const oldPhone = (cloud, medList, visitList) => makePhone(cloud, 'mom', { seed: {
    'munea.meds': JSON.stringify(medList || []), 'munea.visits': JSON.stringify(visitList || []) } });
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

  reachedEnd = true;
  const failed = results.filter(ok => !ok).length;
  console.log(failed ? `提醒同步：${failed}／${results.length} 項沒過` : `提醒同步 PASS：${results.length} 項`);
  process.exit(failed ? 1 : 0);
})();

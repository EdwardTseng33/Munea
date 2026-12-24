#!/usr/bin/env node
/* 家人狀態同步（2026-12-24）：真的執行 app.js 的 syncPush／syncPullAll，對著一座照主機規矩回話的假雲端。
 *
 * 以前的樣子：
 *   - 藥單、回診一個家人圈只有一格，家人存了就把自己的蓋掉。
 *   - 沒網路時改的東西送失敗就算了，連上網又被雲端舊的蓋回去。
 *   - 名單帶著家人的編號上傳，主機回 403；主機不收的 familyBook 也被當成送成功。
 *   - 健康數字被回 403 只記一筆，之後就沒有再送。
 *
 * 跑法：node scripts/test-family-sync-outbox.js（要看改版前會不會失敗：MUNEA_APP_JS=舊的app.js）
 */
const assert = require('assert');
const { settle } = require('./app-sandbox');
const { makeCloud, makePhone } = require('./app-sync-fixture');
let reachedEnd = false;
process.on('exit', () => { if (!reachedEnd) { console.error('沒跑到最後就結束了'); process.exitCode = 1; } });

const results = [];
async function check(name, run) {
  try { await run(); results.push(true); console.log('PASS ' + name); }
  catch (error) { results.push(false); console.log('FAIL ' + name + '\n     ' + String(error.message).split('\n')[0]); }
}
function family() {
  const cloud = makeCloud();
  cloud.users = { mom: { person: 'p-mom', group: 'g-1' }, son: { person: 'p-son', group: 'g-1' } };
  cloud.members['g-1'] = [{ personId: 'p-mom', displayName: '媽媽' }, { personId: 'p-son', displayName: '兒子' }];
  return cloud;
}
const act = (id, title, extra) => Object.assign({ id, title }, extra);
const saves = (cloud, key) => cloud.calls.filter(c => c.path === '/family/state' && c.body.action === 'save' && c.body.key === key);

(async () => {
  await check('1 家人存的藥單、回診不會蓋掉自己的', async () => {
    const cloud = family();
    cloud.state['g-1'] = { meds: [{ id: 'x', name: '兒子的藥', time: '睡前' }], visits: [{ id: 9, title: '兒子回診' }], visit: { dateISO: '2026-12-30' } };
    const mom = makePhone(cloud, 'mom', { seed: { 'munea.meds': '[{"id":"med_a","name":"血壓藥","time":"早餐後"}]', 'munea.visits': '[{"id":1,"title":"心臟科"}]' } });
    await mom.pull();
    assert.strictEqual(mom.disk.json('munea.meds')[0].name, '血壓藥');
    assert.strictEqual(mom.disk.json('munea.visits')[0].title, '心臟科');
    assert.strictEqual(mom.disk.json('munea.visit'), null);
  });

  await check('1 藥單、回診不再上傳到家人圈那一格', async () => {
    const cloud = family();
    const mom = makePhone(cloud, 'mom');
    ['meds', 'visit', 'visits'].forEach(key => mom.app.syncPush(key, [{ id: 1 }]));
    await settle();
    assert.strictEqual(cloud.calls.filter(c => c.body.action === 'save').length, 0);
  });

  await check('1 三餐時間：本機有還沒送成功的改動時，不套用雲端的', async () => {
    const cloud = family();
    cloud.state['g-1'] = { routine: { b: '07:30' } };
    const mom = makePhone(cloud, 'mom');
    await mom.pull();
    assert.strictEqual(mom.disk.json('munea.routine').b, '07:30', '沒有待送時照雲端');
    cloud.fail = (path, body) => (body.action === 'save' ? 503 : 0);
    mom.save('munea.routine', { b: '06:00' });
    mom.app.syncPush('routine', { b: '06:00' });
    await settle();
    await mom.pull();
    assert.strictEqual(mom.disk.json('munea.routine').b, '06:00', '主機忙的時候改的，被雲端舊的蓋回去了');
  });

  await check('2 沒網路時新增的活動，連上後送得到、也不會被舊的蓋掉', async () => {
    const cloud = family();
    cloud.state['g-1'] = { activities: [act(1, '散步')] };
    const mom = makePhone(cloud, 'mom');
    await mom.pull();
    mom.online = false;
    const list = [act(1, '散步'), act(2, '吃火鍋')];
    mom.save('munea.activities', list);
    mom.app.syncPush('activities', list);
    await settle();
    cloud.state['g-1'].activities = [act(1, '散步'), act(3, '兒子加的')];   // 這段時間家人也加了一個
    mom.online = true;
    await mom.pull(); await settle();
    const titles = cloud.state['g-1'].activities.map(a => a.title).sort();
    assert.deepStrictEqual(titles, ['兒子加的', '吃火鍋', '散步'], '雲端：' + titles);
    assert.deepStrictEqual(mom.disk.json('munea.activities').map(a => a.title).sort(), titles);
  });

  await check('2 沒網路時刪掉的活動不會復活，家人刪掉的也不會被帶回來', async () => {
    const cloud = family();
    cloud.state['g-1'] = { activities: [act(1, '我刪的'), act(2, '家人刪的'), act(3, '留著')] };
    const mom = makePhone(cloud, 'mom');
    await mom.pull();
    mom.online = false;
    const list = [act(2, '家人刪的'), act(3, '留著')];
    mom.save('munea.activities', list);
    mom.app.syncPush('activities', list);
    await settle();
    cloud.state['g-1'].activities = [act(1, '我刪的'), act(3, '留著')];
    mom.online = true;
    await mom.pull(); await settle();
    assert.deepStrictEqual(cloud.state['g-1'].activities.map(a => a.title), ['留著']);
    assert.deepStrictEqual(mom.disk.json('munea.activities').map(a => a.title), ['留著']);
  });

  await check('2 同一個活動：我沒網路時投票，不會蓋掉家人剛投的', async () => {
    const cloud = family();
    cloud.state['g-1'] = { activities: [act(1, '吃什麼', { votes: { 爸爸: '麵' } })] };
    const mom = makePhone(cloud, 'mom');
    await mom.pull();
    mom.online = false;
    const list = [act(1, '吃什麼', { votes: { 爸爸: '麵', 媽媽: '飯' } })];
    mom.save('munea.activities', list);
    mom.app.syncPush('activities', list);
    await settle();
    cloud.state['g-1'].activities = [act(1, '吃什麼', { votes: { 爸爸: '麵', 兒子: '鍋' } })];
    mom.online = true;
    await mom.pull(); await settle();
    assert.deepStrictEqual(cloud.state['g-1'].activities[0].votes, { 爸爸: '麵', 兒子: '鍋', 媽媽: '飯' });
  });

  await check('2 家庭動態：沒網路時的新增和移除都算數，App 關掉重開也還在', async () => {
    const cloud = family();
    cloud.state['g-1'] = { familyFeed: ['舊一', '舊二'] };
    let mom = makePhone(cloud, 'mom');
    await mom.pull();
    mom.online = false;
    mom.app.pushFamilyFeed('我的新動態');
    mom.app.removeFamilyFeedItem(2);   // 移除「舊二」
    await settle();
    mom = mom.reopen();                // 關掉重開，還是沒有登入狀態可讀
    mom.uid = null; mom.online = false;
    await mom.pull();
    assert.deepStrictEqual(mom.disk.json('munea.familyFeed2'), ['我的新動態', '舊一']);
    cloud.state['g-1'].familyFeed = ['兒子的動態', '舊一', '舊二'];
    mom.uid = 'mom'; mom.online = true;
    await mom.pull(); await settle();
    assert.deepStrictEqual(cloud.state['g-1'].familyFeed, ['我的新動態', '兒子的動態', '舊一']);
    assert.deepStrictEqual(mom.disk.json('munea.familyFeed2'), ['我的新動態', '兒子的動態', '舊一']);
  });

  await check('2 剛送成功時，比它早發出的拉取不會把舊的蓋回來', async () => {
    const cloud = family();
    cloud.state['g-1'] = { activities: [] };
    const mom = makePhone(cloud, 'mom');
    await mom.pull();
    let release;
    cloud.before = (path, body) => (body.action === 'load' ? new Promise(resolve => { release = resolve; }) : null);
    const old = JSON.parse(JSON.stringify(cloud.state['g-1']));
    const pulling = mom.pull();
    await settle(5);
    mom.save('munea.activities', [act(1, '剛加的')]);
    mom.app.syncPush('activities', [act(1, '剛加的')]);
    await settle();
    assert.strictEqual(cloud.state['g-1'].activities.length, 1);
    cloud.before = null; cloud.state['g-1'] = old;   // 這次拉取拿到的是之前的樣子
    release(); await pulling;
    assert.strictEqual(mom.disk.json('munea.activities').length, 1, '剛加的活動閃一下就不見了');
  });

  await check('2 換到還沒有任何活動的家人圈：手機上的不會被當成「家人刪掉的」', async () => {
    const cloud = family();
    cloud.state['g-1'] = { activities: [act(1, '散步')] };
    const mom = makePhone(cloud, 'mom');
    await mom.pull();
    mom.online = false;
    const list = [act(1, '散步'), act(2, '吃火鍋')];
    mom.save('munea.activities', list); mom.app.syncPush('activities', list);
    await settle();
    cloud.users.mom.group = 'g-2'; mom.online = true;   // 主機那邊已經換圈，手機還記著舊的
    await mom.pull(); await settle(150);
    assert.deepStrictEqual(mom.disk.json('munea.activities').map(a => a.title), ['散步', '吃火鍋']);
    assert.strictEqual((cloud.state['g-2'] || {}).activities, undefined, '說給舊圈聽的活動送進新圈了');
  });

  await check('2 登出、換帳號：待送清單清掉，不會用下一個人的身分送出去', async () => {
    const cloud = family();
    const mom = makePhone(cloud, 'mom');
    mom.online = false;
    mom.app.pushFamilyFeed('媽媽的動態');
    await settle();
    assert.ok(mom.disk.keys().some(k => /Outbox/.test(k)), '沒送到的要先存在手機上');
    mom.uid = 'son';
    mom.app.syncAccountScopedCaches({ authUserId: 'son' });
    assert.ok(!mom.disk.keys().some(k => /Outbox/.test(k)), '換帳號後待送清單還在');
    mom.online = true;
    mom.disk.setItem('munea.familyGroupId', 'g-1'); mom.disk.setItem('munea.cloudPersonId', 'p-son');
    await mom.pull(); await settle();
    assert.strictEqual(saves(cloud, 'familyFeed').length, 0);
  });

  await check('2 他慢慢看同意畫面才按同意：按完第一次同步就要成功，不能因為等太久先放棄', async () => {
    const cloud = family();
    cloud.state['g-1'] = { activities: [act(1, '散步')] };
    const mom = makePhone(cloud, 'mom');
    const headers = mom.app.muneaAuthHeaders;
    mom.app.muneaAuthHeaders = async base => { await settle(60); return headers(base); };
    mom.app.setTimeout = (fn, ms) => setTimeout(fn, ms / 1000);   // 15 秒的上限在這裡是 15 毫秒
    await mom.pull();
    assert.strictEqual((mom.disk.json('munea.activities') || []).length, 1);
  });

  await check('9 名單不再上傳；雲端那格舊名單也不再蓋掉 /family-members 的', async () => {
    const cloud = family();
    cloud.state['g-1'] = { circle: [{ name: '早就退出的人', personId: 'p-gone' }] };
    const mom = makePhone(cloud, 'mom', { seed: { 'munea.circleMembers': '[{"name":"媽媽","self":true}]' } });
    mom.app.refreshFamilyRelayMembers = async () => [];   // 名單這次沒拉到
    mom.app.syncPush('circle', [{ name: '兒子', personId: 'p-son' }]);
    await settle();
    await mom.pull();
    assert.strictEqual(saves(cloud, 'circle').length, 0);
    assert.ok(!mom.disk.getItem('munea.circleMembers').includes('早就退出的人'));
  });

  await check('9 主機不收的 familyBook 不當成送成功，也不一直重送', async () => {
    const cloud = family();
    const mom = makePhone(cloud, 'mom');
    mom.app.syncPush('familyBook', [{ id: 1 }]);
    await settle();
    assert.ok(mom.events.some(([name, detail]) => name === 'family_sync_rejected' && detail.stateKey === 'familyBook'), '被拒收要留紀錄，不能當成有同步');
    mom.app.syncPush('familyBook', [{ id: 1 }, { id: 2 }]);
    await settle(); await mom.pull(); await settle();
    assert.strictEqual(saves(cloud, 'familyBook').length, 1);
  });

  await check('10 健康數字被 403：對一次帳、換成正確的家人圈與編號再送，成功', async () => {
    const cloud = family();
    const mom = makePhone(cloud, 'mom', { seed: { 'munea.familyGroupId': 'g-old', 'munea.cloudPersonId': 'p-old' } });
    mom.app.pushOwnHealthLog({ '2026-12-24': { steps: 3000 } });
    await settle(120);
    assert.ok(cloud.state['g-1'] && cloud.state['g-1'].vitals && cloud.state['g-1'].vitals['p-mom'], '健康數字還是沒上去');
    assert.strictEqual(cloud.state['g-1'].vitals['p-mom'].steps, 3000);
    assert.deepStrictEqual(Object.keys(cloud.state['g-1'].vitals), ['p-mom'], '舊編號不可以混進去');
    assert.strictEqual(cloud.calls.filter(c => c.path === '/account-bootstrap').length, 1);
  });

  await check('10 新版主機改回「200＋不是本人的編號」：一樣對帳一次再送', async () => {
    const cloud = family();
    cloud.softVitals = true;
    const mom = makePhone(cloud, 'mom', { seed: { 'munea.cloudPersonId': 'p-old' } });
    mom.app.pushOwnHealthLog({ '2026-12-24': { steps: 3000 } });
    await settle(120);
    assert.strictEqual(((cloud.state['g-1'] || {}).vitals || {})['p-mom'] && cloud.state['g-1'].vitals['p-mom'].steps, 3000);
    assert.strictEqual(cloud.calls.filter(c => c.path === '/account-bootstrap').length, 1);
  });

  await check('10 對完帳還是 403：留在待送、不會一直重試', async () => {
    const cloud = family();
    cloud.fail = (path, body) => (path === '/family/state' && body.action === 'save' ? 403 : 0);
    const mom = makePhone(cloud, 'mom');
    mom.app.pushOwnHealthLog({ '2026-12-24': { steps: 3000 } });
    await settle(150);
    for (let i = 0; i < 5; i += 1) { await mom.pull(); await settle(30); }
    assert.strictEqual(cloud.calls.filter(c => c.path === '/account-bootstrap').length, 1, '只能重新對帳一次');
    assert.ok(saves(cloud, 'vitals').length <= 3, '重送了 ' + saves(cloud, 'vitals').length + ' 次');
    cloud.fail = null;
    const later = Date.now() + 10 * 60000;
    mom.app.Date = class extends Date { static now() { return later; } };
    await mom.pull(); await settle();
    assert.strictEqual(cloud.state['g-1'].vitals['p-mom'].steps, 3000, '主機恢復後要補得上去');
  });

  await check('10 還沒送到的健康數字不會被雲端舊的蓋掉；手機沒有的舊日子照樣補回來', async () => {
    const cloud = family();
    cloud.state['g-1'] = { vitals: { 'p-mom': { log: { '2026-12-23': { steps: 900 }, '2026-12-24': { steps: 1000 } } } } };
    const mom = makePhone(cloud, 'mom', { seed: { 'munea.healthLog': '{"2026-12-24":{"steps":3000}}' } });
    cloud.fail = (path, body) => (body.action === 'save' ? 503 : 0);
    mom.app.pushOwnHealthLog({ '2026-12-24': { steps: 3000 } });
    await settle();
    await mom.pull();
    assert.deepStrictEqual(mom.disk.json('munea.healthLog'), { '2026-12-24': { steps: 3000 }, '2026-12-23': { steps: 900 } });
  });

  // ── 家人狀態拉不到時，藥、回診、名單照樣同步 ──
  const withMed = () => {
    const cloud = family();
    cloud.addReminder({ uid: 'mom', title: '血壓藥', type: 'medication', schedule: { slotLabels: ['早餐後'], days: '長期', by: '本人', originalReminderId: 'med_a' } });
    return cloud;
  };
  const medNames = phone => (phone.disk.json('munea.meds') || []).map(m => m.name);

  await check('圈過期 被移出健康圈（200＋family_access_expired）：重新對帳換回自己的圈，藥和回診照樣同步', async () => {
    const cloud = withMed();
    cloud.expiredGroup = 'g-old';
    cloud.state['g-1'] = { familyFeed: ['自己圈裡的動態'] };
    const mom = makePhone(cloud, 'mom', { seed: { 'munea.familyGroupId': 'g-old' } });
    await mom.pull(); await settle(120);
    assert.deepStrictEqual(medNames(mom), ['血壓藥'], '新手機拿不到藥');
    assert.strictEqual(cloud.calls.filter(c => c.path === '/account-bootstrap').length, 1);
    assert.deepStrictEqual(mom.disk.json('munea.familyFeed2'), ['自己圈裡的動態'], '沒換回自己的圈');
  });

  await check('圈過期 對完帳還是過期：藥照樣拉得到、斷網時加的藥照樣補送', async () => {
    const cloud = withMed();
    cloud.expiredGroup = 'g-1';
    const mom = makePhone(cloud, 'mom');
    mom.online = false;
    const med = { id: 'med_b', name: '鈣片', time: '睡前', days: '長期', by: '本人' };
    mom.save('munea.meds', [med]); await mom.app.syncMedicationReminder(med);
    mom.online = true;
    await mom.pull(); await settle(120);
    assert.deepStrictEqual(medNames(mom).sort(), ['血壓藥', '鈣片'].sort());
    assert.deepStrictEqual(cloud.reminders.map(r => r.title).sort(), ['血壓藥', '鈣片'].sort(), '斷網時加的藥沒有補送');
  });

  await check('圈過期 還沒送到的動態是說給原本那一圈聽的，不會帶進自己的圈（拉的時候、送的時候發現都一樣）', async () => {
    for (const via of ['pull', 'send']) {
      const cloud = withMed();
      cloud.expiredGroup = 'g-old';
      const mom = makePhone(cloud, 'mom', { seed: { 'munea.familyGroupId': 'g-old' } });
      if (via === 'pull') mom.online = false;
      mom.app.pushFamilyFeed('只給原本那一圈看的');
      await settle();
      mom.online = true;
      await mom.pull(); await settle(150); await mom.pull(); await settle(60);
      assert.ok(!JSON.stringify(cloud.state).includes('只給原本那一圈看的'), via + '：帶進自己的圈了');
    }
  });

  await check('圈過期 主機的家人狀態在忙（503）或連不上：藥照樣同步，名單照樣更新', async () => {
    for (const broken of [() => 503, () => { throw new TypeError('Failed to fetch'); }]) {
      const cloud = withMed();
      cloud.members['g-1'] = [{ personId: 'p-son', displayName: '兒子' }];
      cloud.fail = path => (path === '/family/state' ? broken() : 0);
      const mom = makePhone(cloud, 'mom');
      await mom.pull(); await settle(60);
      assert.deepStrictEqual(medNames(mom), ['血壓藥']);
      assert.deepStrictEqual((mom.disk.json('munea.circleMembers') || []).map(m => m.name), ['兒子']);
    }
  });

  // ── 動態和活動只送給按下去當時的那一圈（第二輪審查）──
  const SECRET = '舊圈的悄悄話';
  const leaked = cloud => JSON.stringify(cloud.state['g-9'] || {}).includes(SECRET);
  const release = phone => {   // 不等「主機忙，隔一下再試」的那一分鐘
    const box = phone.disk.json('munea.syncOutbox.v1');
    Object.values(box.family).forEach(item => { delete item.holdUntil; });
    phone.save('munea.syncOutbox.v1', box);
  };
  const moveCircle = (cloud, phone) => { cloud.users.mom.group = 'g-9'; phone.disk.setItem('munea.familyGroupId', 'g-9'); };

  await check('換圈 舊圈還沒送到的動態和活動不會送進新圈（新圈有沒有東西都一樣）；自己的健康數字照送', async () => {
    for (const shelf of [undefined, { activities: [act(5, '新圈的活動')], familyFeed: ['新圈的動態'] }]) {
      const cloud = family();
      if (shelf) cloud.state['g-9'] = shelf;
      const mom = makePhone(cloud, 'mom');
      await mom.pull(); mom.online = false;
      mom.app.pushFamilyFeed(SECRET);
      mom.app.syncPush('activities', [act(1, SECRET)]);
      mom.app.pushOwnHealthLog({ '2026-12-24': { hr: 70 } }, { skipSafety: true });
      await settle();
      moveCircle(cloud, mom); mom.online = true;
      for (let i = 0; i < 2; i += 1) { await mom.pull(); await settle(150); }
      assert.ok(!leaked(cloud), '舊圈的話送進新圈了');
      assert.ok(cloud.state['g-9'].vitals, '健康數字是自己的，要跟著到新圈');
      assert.deepStrictEqual(Object.keys(mom.disk.json('munea.syncOutbox.v1').family), []);
    }
  });

  await check('換圈 舊的待送沒記是哪一圈的：不送', async () => {
    const cloud = family();
    cloud.users.mom.group = 'g-9';
    const mom = makePhone(cloud, 'mom', { seed: { 'munea.syncOutbox.v1': JSON.stringify({ owner: 'mom', base: {}, reminders: {},
      family: { familyFeed: { value: [SECRET], at: Date.now(), rev: 'x', missed: true } } }) } });
    await mom.pull(); await settle(150);
    assert.ok(!leaked(cloud));
  });

  await check('換圈 六小時內已經對過一次帳、這次沒有再對：之後換到新圈也不會帶過去', async () => {
    const cloud = family();
    cloud.users.mom.group = 'g-old'; cloud.expiredGroup = 'g-old';
    const mom = makePhone(cloud, 'mom');
    await mom.pull(); await settle();
    const rebinds = () => cloud.calls.filter(c => c.path === '/account-bootstrap').length;
    assert.strictEqual(rebinds(), 1, '前提：已經對過一次');
    mom.app.pushFamilyFeed(SECRET); await settle();
    assert.strictEqual(rebinds(), 1, '前提：六小時內不再對');
    assert.ok(mom.disk.json('munea.syncOutbox.v1').family.familyFeed, '前提：還留在待送');
    moveCircle(cloud, mom); release(mom);
    await mom.pull(); await settle(150); await mom.pull(); await settle(150);
    assert.ok(!leaked(cloud));
  });

  await check('換圈 送出去的路上才換圈（等登入憑證的時候）：不會送進新圈', async () => {
    const cloud = family();
    const mom = makePhone(cloud, 'mom');
    await mom.pull(); await settle();
    const headers = mom.app.muneaAuthHeaders;
    mom.app.muneaAuthHeaders = async base => { moveCircle(cloud, mom); return headers(base); };
    mom.app.pushFamilyFeed(SECRET); await settle(150);
    mom.app.muneaAuthHeaders = headers;
    await mom.pull(); await settle(150);
    assert.ok(!leaked(cloud));
  });

  await check('換圈 拉到一半換了圈：舊圈的狀態不會蓋到手機上', async () => {
    const cloud = family();
    cloud.state['g-1'] = { familyFeed: ['舊圈家人的動態'] }; cloud.state['g-9'] = { familyFeed: ['新圈的動態'] };
    const mom = makePhone(cloud, 'mom');
    const handle = cloud.handle;
    cloud.handle = async (path, body, uid) => { const answer = await handle(path, body, uid); if (path === '/family/state') { cloud.handle = handle; moveCircle(cloud, mom); } return answer; };
    await mom.pull(); await settle();
    assert.deepStrictEqual(mom.disk.json('munea.familyFeed2'), ['新圈的動態']);
  });

  reachedEnd = true;
  const failed = results.filter(ok => !ok).length;
  console.log(failed ? `家人狀態同步：${failed}／${results.length} 項沒過` : `家人狀態同步 PASS：${results.length} 項`);
  process.exit(failed ? 1 : 0);
})();

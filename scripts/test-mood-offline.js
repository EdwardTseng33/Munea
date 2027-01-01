#!/usr/bin/env node
/* 沒網路時點的心情（2026-12-24）：真的執行 web/index.html 裡的情緒球那一段，點臉、拉雲端、網路回來。
 *
 * 以前送出去失敗就算了，而且下次拉雲端時只留五分鐘內點的，其他整份換成雲端的——
 * 沒網路時點的心情就這樣從首頁和回顧裡消失，家人也看不到。
 *
 * 跑法：node scripts/test-mood-offline.js（要看改版前會不會失敗：MUNEA_INDEX_HTML=舊的index.html）
 */
const assert = require('assert');
const fs = require('fs');
const vm = require('vm');
const { makeStorage, settle } = require('./app-sandbox');
let reachedEnd = false;
process.on('exit', () => { if (!reachedEnd) { console.error('沒跑到最後就結束了'); process.exitCode = 1; } });

const html = fs.readFileSync(process.env.MUNEA_INDEX_HTML || 'web/index.html', 'utf8');
const from = html.indexOf('  window.MM = (function(){');
const engine = html.slice(from, html.indexOf('\n})();', from) + 6);
const MIN = 60000, HOUR = 3600000;

const results = [];
async function check(name, run) {
  try { await run(); results.push(true); console.log('PASS ' + name); }
  catch (error) { results.push(false); console.log('FAIL ' + name + '\n     ' + String(error.message).split('\n')[0]); }
}

function makeHome(options = {}) {
  const home = { now: new Date(2026, 11, 24, 12, 0, 0).getTime(), online: true, cloud: [], posts: 0, loseReply: false };
  class Clock extends Date { constructor(...args) { if (args.length) super(...args); else super(home.now); } static now() { return home.now; } }
  const listeners = {};
  const listen = (name, fn) => { (listeners[name] = listeners[name] || []).push(fn); };
  const faces = [0, 1, 2, 3, 4, 5].map(i => ({ getAttribute: () => String(i), setAttribute() {}, querySelector: () => null, classList: { add() {}, remove() {}, toggle() {} }, style: {} }));
  home.disk = options.disk || makeStorage();
  const world = {
    console, JSON, Promise, Date: Clock, Math, Intl, parseInt, isNaN, String, Number, localStorage: home.disk, clearTimeout,
    setTimeout: (fn, ms) => setTimeout(fn, Math.min(5, ms)), setInterval: () => 0, clearInterval() {}, requestAnimationFrame: () => 0,
    addEventListener: listen, matchMedia: () => ({ matches: true, addEventListener() {} }),
    muneaUiT: (key, fallback) => fallback || '', muneaUiLocale: () => 'zh-TW', muneaUiCompanionName: () => '寧寧',
    document: { readyState: 'complete', visibilityState: 'visible', addEventListener: listen, getElementById: () => null, querySelector: () => null, querySelectorAll: selector => (/moodface/.test(selector) ? faces : []) },
    // app.js 那兩支：送不到或主機出錯都回 null（brainPost 的規矩），主機記的時間是「收到的時間」
    __muneaPostMood: async body => {
      home.posts += 1;
      if (!home.online) return null;
      home.cloud.push({ mood: body.mood, moodKey: body.moodKey, source: 'self-report', createdAt: new Date(home.now).toISOString() });
      return home.loseReply ? null : { ok: true };
    },
    __muneaPullMood: async () => (home.online ? { ok: true, signals: home.cloud.slice() } : null),
  };
  world.window = world;
  vm.createContext(world);
  vm.runInContext(engine, world, { filename: 'index.html(情緒球)' });
  home.tap = async i => { faces[i].onclick(); await settle(25); };
  home.pull = async () => { await world.MM.pull(); await settle(15); };
  home.fire = async name => { (listeners[name] || []).forEach(fn => fn({})); await settle(25); };
  home.log = () => (home.disk.json('munea.moodLog') || []).map(x => x.i);
  home.today = () => world.MM.hasSelfReportToday();
  return home;
}

(async () => {
  await check('6 沒網路時點的心情：之後拉雲端不會消失，網路回來就補送，只送一次', async () => {
    const home = makeHome();
    home.cloud.push({ mood: '平靜', moodKey: 2, source: 'self-report', createdAt: new Date(home.now - 26 * HOUR).toISOString() });
    home.online = false;
    await home.tap(4);
    home.now += 40 * MIN;                     // 超過以前「五分鐘內才留」的那段
    home.online = true;
    await home.pull();
    assert.ok(home.today(), '今天點的心情不見了');
    assert.ok(home.log().includes(4), '今天點的心情不見了');
    await home.fire('online');
    assert.deepStrictEqual(home.cloud.map(x => x.moodKey), [2, 4], '家人那邊看不到這筆');
    const posts = home.posts;
    for (const name of ['online', 'visibilitychange', 'munea:auth-state']) await home.fire(name);
    await home.pull();
    assert.strictEqual(home.posts, posts, '送到了還一直送');
    assert.strictEqual(home.log().filter(i => i === 4).length, 1, '同一筆變成兩筆');
  });

  await check('6 App 關掉重開、登入好了之後也會補送', async () => {
    let home = makeHome();
    home.online = false;
    await home.tap(0);
    home = makeHome({ disk: home.disk });
    home.now += 2 * HOUR;
    await home.fire('munea:auth-state');
    assert.deepStrictEqual(home.cloud.map(x => x.moodKey), [0]);
  });

  await check('6 不同時間點了兩次：照先後補送，最後一筆才是最新的', async () => {
    const home = makeHome();
    home.online = false;
    await home.tap(5); home.now += 2 * HOUR; await home.tap(1);
    home.now += 10 * MIN; home.online = true;
    await home.fire('online');
    assert.deepStrictEqual(home.cloud.map(x => x.moodKey), [5, 1]);
  });

  await check('6 其實有送到、只是沒收到回覆：不會變成兩筆', async () => {
    const home = makeHome();
    home.loseReply = true;
    await home.tap(3);
    home.loseReply = false; home.now += 20 * MIN;
    await home.fire('online');
    assert.deepStrictEqual(home.cloud.map(x => x.moodKey), [3]);
    assert.deepStrictEqual(home.log(), [3]);
  });

  await check('6 另一支手機已經記了更新的心情：舊的那筆留在手機、不補成最新的', async () => {
    const home = makeHome();
    home.online = false;
    await home.tap(5);
    home.now += 3 * HOUR; home.online = true;
    home.cloud.push({ mood: '開心', moodKey: 0, source: 'self-report', createdAt: new Date(home.now - HOUR).toISOString() });
    await home.pull(); await home.fire('online');
    assert.deepStrictEqual(home.cloud.map(x => x.moodKey), [0]);
    assert.deepStrictEqual(home.log(), [5, 0]);
  });

  await check('6 昨天沒送到的：回顧裡還在，但不會被記成今天的心情', async () => {
    const home = makeHome();
    home.online = false;
    await home.tap(3);
    home.now += 24 * HOUR; home.online = true;
    await home.pull(); await home.fire('online');
    assert.deepStrictEqual(home.log(), [3], '昨天點的從回顧裡不見了');
    assert.strictEqual(home.cloud.length, 0, '昨天的心情被記成今天的');
  });

  await check('6 手機存不進去時，不會同一筆送個不停', async () => {
    const home = makeHome();
    home.online = false;
    await home.tap(2);
    home.disk.setItem = () => { throw new Error('存滿了'); };
    home.online = true; home.posts = 0;
    await home.fire('online'); await settle(80);
    assert.strictEqual(home.posts, 1, '送了 ' + home.posts + ' 次');
  });

  reachedEnd = true;
  const failed = results.filter(ok => !ok).length;
  console.log(failed ? `離線心情：${failed}／${results.length} 項沒過` : `離線心情 PASS：${results.length} 項`);
  process.exit(failed ? 1 : 0);
})();

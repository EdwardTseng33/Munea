#!/usr/bin/env node
/* 用藥紀錄待送清單：存雲端那一下失敗，不可以靜靜丟掉（2026-12-09）
 *
 * 背景：按了「吃了」，手機有記；但送雲端那一下失敗（主機出錯、逾時、沒網路）以前就這樣丟了，
 * 家人那邊看不到。現在失敗的那筆收進待送清單（照登入的人分開存、訪客不存），
 * 回到前景／網路恢復／下一次 configure／下一次有一筆存成功時補送。
 *
 * 這支真的把 web/src/medication.js 跑起來（最後一段連 web/src/app.js 的 brainPost 一起跑），驗：
 *   A. 存失敗 → 進清單（存在這個人自己的那一份）；純排程的空白紀錄不排隊
 *   B. 回到前景 → 補送成功 → 清單清空；畫面在背景時不送
 *   C. 網路恢復 → 補送
 *   D. 同一筆連按兩次（吃了 → 取消）只留最新的一筆，補送只送一次、送的是最新狀態
 *   D2. 同一筆先失敗、後來新的狀態存成功 → 舊的那筆不再補送（不蓋掉新的）
 *   D3. 送出的函式丟例外（不是回 null）也一樣進清單
 *   E. 放超過 7 天的不再送，而且從清單拿掉
 *   F. 訪客不存、也不送
 *   G. 下一筆存成功之後，之前沒送到的自動跟著補送
 *   H. 下一次 configure 會補送
 *   I. 清單上限 200 筆，超過丟最舊的
 *   J. 雲端已經有比手機新的狀態 → 清單裡舊的那筆不再送（不把新的蓋回舊的）；
 *      雲端只是純排程的空白紀錄 → 不可以蓋掉手機上還沒送出去的「吃了」
 *   K. 一筆一直送不出去的，不會擋住後面的
 *   L. 別人的清單不會用現在這個人的身分送出去
 *   N. App 一直開著、只靠「回到前景／網路恢復」補送時，先看一眼雲端：另一支手機已經把同一筆改成更新的狀態 → 不送舊的；
 *      雲端拉不到 → 這一輪先不送（寧可晚送，不蓋掉別人比較新的紀錄）
 *   O. 手機存不進去（空間滿了）、待送清單內容壞掉 → 打卡照樣成功，不丟例外
 *   M. 接上真的 brainPost：主機回 500、連線丟例外都會進清單；補送時帶登入憑證、走同一支 brainPost
 *
 * 跑法：node scripts/test-medication-outbox.js（不需網路）
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.join(__dirname, '..');
const source = fs.readFileSync(path.join(root, 'web', 'src', 'medication.js'), 'utf8');
const OUTBOX_PREFIX = 'munea.medicationOutbox.v1.';
const STORE_PREFIX = 'munea.medicationDoses.v1.';
const DAY_MS = 24 * 60 * 60 * 1000;
const meds = [{ id: 'med-a', name: '血壓藥', time: '早餐後、晚餐後' }];

// 讓排在佇列裡的送出／補送全部跑完（這裡的假主機都是馬上回，不用真的等時間）
async function settle() { for (let i = 0; i < 6; i += 1) await new Promise(resolve => setImmediate(resolve)); }

// 模擬「手機存不進去」：回傳 true 的那個 key 寫入時丟例外（跟空間滿了一樣）
let failSet = null;

function boot(seed) {
  const values = new Map(Object.entries(seed || {}));
  const windowListeners = new Map();
  const documentListeners = new Map();
  const sandbox = {
    localStorage: {
      getItem: key => (values.has(key) ? values.get(key) : null),
      setItem: (key, value) => { if (failSet && failSet(key)) throw new Error('QuotaExceededError'); values.set(key, String(value)); },
      removeItem: key => values.delete(key),
    },
    CustomEvent: function (name, options) { this.type = name; this.detail = options && options.detail; },
    console,
    Promise, Date, Object, Array, String, Number, Set, Map, JSON, Math, encodeURIComponent,
  };
  sandbox.window = sandbox;
  sandbox.dispatchEvent = () => {};
  sandbox.addEventListener = (name, handler) => windowListeners.set(name, (windowListeners.get(name) || []).concat(handler));
  sandbox.document = {
    visibilityState: 'visible',
    addEventListener: (name, handler) => documentListeners.set(name, (documentListeners.get(name) || []).concat(handler)),
  };
  vm.createContext(sandbox);
  vm.runInContext(source, sandbox, { filename: 'medication.js' });
  return {
    M: sandbox.MuneaMedication,
    values,
    fireWindow: name => (windowListeners.get(name) || []).forEach(handler => handler({ type: name })),
    setVisibility: state => {
      sandbox.document.visibilityState = state;
      (documentListeners.get('visibilitychange') || []).forEach(handler => handler({ type: 'visibilitychange' }));
    },
  };
}

// 假主機：online=false 時「存」一律失敗（回 null，跟 brainPost 失敗時一樣）；list 永遠回得來。
function makeCloud(options) {
  const cloud = { online: true, saves: [], attempts: [], remote: [], failKeys: new Set(), ...(options || {}) };
  cloud.post = async body => {
    if (body.action === 'list') return { ok: true, doses: cloud.remote };
    cloud.attempts.push(body.dose);
    if (!cloud.online || cloud.failKeys.has(body.dose.doseKey)) return null;
    cloud.saves.push(body.dose);
    return { ok: true, dose: body.dose };
  };
  return cloud;
}
function outbox(values, scope) {
  try { return JSON.parse(values.get(OUTBOX_PREFIX + encodeURIComponent(scope)) || '{}'); } catch (e) { return {}; }
}
function outboxKeys(values) { return Array.from(values.keys()).filter(key => key.indexOf(OUTBOX_PREFIX) === 0); }
function oldDose(M, daysAgo, status, extra) {
  const day = new Date(Date.now() - daysAgo * DAY_MS);
  const scheduledDate = M.dateKey(day);
  return {
    id: null, personId: 'person-a', reminderId: 'med-a', doseKey: scheduledDate + '|med-a|早餐後', medicationName: '血壓藥', slot: '早餐後',
    scheduledDate, scheduledAt: null, expectedCount: 2, status: status || 'taken',
    takenAt: (status || 'taken') === 'taken' ? day.toISOString() : null, source: 'home', timezone: 'Asia/Taipei', updatedAt: day.toISOString(),
    ...(extra || {}),
  };
}

(async () => {
  // ── A：存失敗 → 進清單；純排程的空白紀錄不排隊 ──
  {
    const { M, values } = boot();
    const cloud = makeCloud({ online: false });
    await M.configure({ scope: 'person-a', meds: () => meds, post: cloud.post });
    assert.ok(cloud.attempts.length >= 2, 'A：configure 會把今天的每一劑送一次（這裡全部失敗）');
    assert.strictEqual(M.outboxSize(), 0, 'A：還沒有人按過的空白紀錄送失敗不用排隊');
    const taken = M.markNext(meds, 'home');
    assert.ok(taken && taken.status === 'taken', 'A：手機上照常記成「吃了」');
    await settle();
    assert.strictEqual(M.outboxSize(), 1, 'A：存雲端失敗的那筆要進待送清單');
    const box = outbox(values, 'person-a');
    assert.deepStrictEqual(Object.keys(box), [taken.doseKey], 'A：清單存在這個人自己的那一份、用這一劑當鑰匙');
    assert.strictEqual(box[taken.doseKey].dose.status, 'taken');
    assert.strictEqual(cloud.saves.length, 0);
  }

  // ── B：畫面在背景時不送；回到前景 → 補送成功 → 清單清空 ──
  {
    const env = boot();
    const { M, values } = env;
    const cloud = makeCloud({ online: false });
    await M.configure({ scope: 'person-a', meds: () => meds, post: cloud.post });
    const taken = M.markNext(meds, 'home');
    await settle();
    assert.strictEqual(M.outboxSize(), 1);
    cloud.online = true;
    const before = cloud.attempts.length;
    env.setVisibility('hidden');
    await settle();
    assert.strictEqual(cloud.attempts.length, before, 'B：切到背景那一下不送');
    env.setVisibility('visible');
    await settle();
    assert.strictEqual(cloud.saves.length, 1, 'B：回到前景要把沒送到的補送出去');
    assert.strictEqual(cloud.saves[0].doseKey, taken.doseKey);
    assert.strictEqual(cloud.saves[0].status, 'taken');
    assert.strictEqual(cloud.saves[0].takenAt, taken.takenAt, 'B：補送的是當時按的那一筆（時間不變）');
    assert.strictEqual(M.outboxSize(), 0, 'B：補送成功就從清單拿掉');
    assert.strictEqual(outboxKeys(values).length, 0, 'B：清單空了就不留東西在手機上');
    env.setVisibility('visible');
    await settle();
    assert.strictEqual(cloud.saves.length, 1, 'B：清單空了之後再回前景不會重送');
  }

  // ── C：網路恢復 → 補送 ──
  {
    const env = boot();
    const { M } = env;
    const cloud = makeCloud({ online: false });
    await M.configure({ scope: 'person-a', meds: () => meds, post: cloud.post });
    M.markNext(meds, 'home');
    await settle();
    env.fireWindow('online');
    await settle();
    assert.strictEqual(M.outboxSize(), 1, 'C：主機還是不通，留在清單裡');
    cloud.online = true;
    env.fireWindow('online');
    await settle();
    assert.strictEqual(M.outboxSize(), 0, 'C：網路恢復要補送');
    assert.strictEqual(cloud.saves.length, 1);
  }

  // ── D：同一筆連按兩次只留最新 ──
  {
    const { M, values } = boot();
    const cloud = makeCloud({ online: false });
    await M.configure({ scope: 'person-a', meds: () => meds, post: cloud.post });
    const taken = M.markNext(meds, 'home');
    await settle();
    const undone = M.undoLast(meds, 'home-undo');
    await settle();
    assert.strictEqual(undone.doseKey, taken.doseKey);
    const box = outbox(values, 'person-a');
    assert.strictEqual(Object.keys(box).length, 1, 'D：同一筆藥按兩次，清單裡只留一筆');
    assert.strictEqual(box[taken.doseKey].dose.status, 'scheduled', 'D：留的是最新的那一筆（取消）');
    cloud.online = true;
    assert.strictEqual(await M.flushOutbox(), 1);
    assert.strictEqual(cloud.saves.length, 1, 'D：補送只送一次');
    assert.strictEqual(cloud.saves[0].status, 'scheduled', 'D：送的是最新狀態，不是把舊的「吃了」送上去');
    assert.strictEqual(M.outboxSize(), 0);
  }

  // ── D2：同一筆先失敗（吃了）、後來新的狀態（取消）存成功 → 舊的那筆不可以再補送上去蓋掉新的 ──
  {
    const { M } = boot();
    const cloud = makeCloud({ online: false });
    await M.configure({ scope: 'person-a', meds: () => meds, post: cloud.post });
    const taken = M.markNext(meds, 'home');
    await settle();
    assert.strictEqual(M.outboxSize(), 1);
    cloud.online = true;
    M.undoLast(meds, 'home-undo');
    await settle();
    assert.strictEqual(M.outboxSize(), 0, 'D2：新狀態存成功，清單裡同一筆舊的就拿掉');
    await M.flushOutbox();
    assert.deepStrictEqual(cloud.saves.map(d => d.doseKey + ':' + d.status), [taken.doseKey + ':scheduled'], 'D2：雲端最後收到的是新狀態，舊的「吃了」沒有再送');
  }

  // ── D3：送出的函式直接丟例外（不是回 null）也一樣進清單 ──
  {
    const { M } = boot();
    let broken = false;
    const cloud = makeCloud();
    const post = body => (broken && body.action === 'save' ? Promise.reject(new Error('boom')) : cloud.post(body));
    await M.configure({ scope: 'person-a', meds: () => meds, post });
    broken = true;
    M.markNext(meds, 'home');
    await settle();
    assert.strictEqual(M.outboxSize(), 1, 'D3：送出丟例外也要進清單');
    assert.strictEqual(await M.flushOutbox(), 0, 'D3：補送時丟例外，留在清單裡、不會整個壞掉');
    assert.strictEqual(M.outboxSize(), 1);
    broken = false;
    assert.strictEqual(await M.flushOutbox(), 1);
    assert.strictEqual(M.outboxSize(), 0);
  }

  // ── E：過期（超過 7 天）不送、從清單拿掉；還沒過期的照送 ──
  {
    const probe = boot().M;
    const expired = oldDose(probe, 9);
    const fresh = oldDose(probe, 3);
    const seed = {};
    seed[OUTBOX_PREFIX + 'person-a'] = JSON.stringify({
      [expired.doseKey]: { dose: expired, queuedAt: Date.now() - 8 * DAY_MS, triedAt: 0 },
      [fresh.doseKey]: { dose: fresh, queuedAt: Date.now() - 6 * DAY_MS, triedAt: 0 },
    });
    const { M, values } = boot(seed);
    const cloud = makeCloud();
    await M.configure({ scope: 'person-a', meds: () => [], post: cloud.post });
    await settle();
    assert.strictEqual(cloud.attempts.filter(d => d.doseKey === expired.doseKey).length, 0, 'E：放超過 7 天的不再送');
    assert.strictEqual(cloud.saves.filter(d => d.doseKey === fresh.doseKey).length, 1, 'E：還沒過期的照送');
    assert.strictEqual(outboxKeys(values).length, 0, 'E：過期的要從清單拿掉，不一直留著');
  }

  // ── F：訪客不存、也不送 ──
  {
    const { M, values } = boot();
    const cloud = makeCloud({ online: false });
    await M.configure({ scope: 'guest', meds: () => meds, post: cloud.post });
    assert.ok(M.markNext(meds, 'home'), 'F：訪客照常能在手機上記');
    await settle();
    assert.strictEqual(cloud.attempts.length, 0, 'F：訪客不送雲端');
    assert.strictEqual(outboxKeys(values).length, 0, 'F：訪客不存待送清單');
    assert.strictEqual(M.outboxSize(), 0);
    assert.strictEqual(await M.flushOutbox(), 0);
  }

  // ── G：下一筆存成功之後，之前沒送到的自動跟著補送 ──
  {
    const { M } = boot();
    const cloud = makeCloud({ online: false });
    await M.configure({ scope: 'person-a', meds: () => meds, post: cloud.post });
    const first = M.markNext(meds, 'home');
    await settle();
    assert.strictEqual(M.outboxSize(), 1);
    cloud.online = true;
    const second = M.markNext(meds, 'home');
    await settle();
    assert.notStrictEqual(second.doseKey, first.doseKey);
    assert.deepStrictEqual(cloud.saves.map(d => d.doseKey), [second.doseKey, first.doseKey], 'G：新的那筆存成功後，之前沒送到的自動補送');
    assert.strictEqual(M.outboxSize(), 0);
  }

  // ── H：下一次 configure 會補送（例如 App 整個關掉重開） ──
  {
    const first = boot();
    const offline = makeCloud({ online: false });
    await first.M.configure({ scope: 'person-a', meds: () => meds, post: offline.post });
    const taken = first.M.markNext(meds, 'home');
    await settle();
    // 重開 App：同一份手機儲存、全新的程式狀態
    const second = boot(Object.fromEntries(first.values));
    const cloud = makeCloud();
    await second.M.configure({ scope: 'person-a', meds: () => meds, post: cloud.post });
    await settle();
    assert.ok(cloud.saves.some(d => d.doseKey === taken.doseKey && d.status === 'taken'), 'H：重開後 configure 要把上次沒送到的「吃了」送上去');
    assert.strictEqual(second.M.outboxSize(), 0);
  }

  // ── I：上限 200 筆，超過丟最舊的 ──
  {
    const seedBox = {};
    const now = Date.now();
    for (let i = 0; i < 205; i += 1) {
      const key = 'seed-' + String(i).padStart(3, '0');
      seedBox[key] = { dose: { doseKey: key, status: 'taken', source: 'home', scheduledDate: '2026-12-01', updatedAt: new Date(now - DAY_MS + i).toISOString() }, queuedAt: now - DAY_MS + i, triedAt: 0 };
    }
    const { M, values } = boot({ [OUTBOX_PREFIX + 'person-a']: JSON.stringify(seedBox) });
    const cloud = makeCloud({ online: false });
    await M.configure({ scope: 'person-a', meds: () => meds, post: cloud.post });
    const taken = M.markNext(meds, 'home');
    await settle();
    const box = outbox(values, 'person-a');
    assert.strictEqual(Object.keys(box).length, 200, 'I：清單最多 200 筆');
    assert.ok(box[taken.doseKey], 'I：剛按的這一筆要留著');
    assert.ok(!box['seed-000'] && !box['seed-005'], 'I：丟掉的是最舊的');
    assert.ok(box['seed-006'] && box['seed-204'], 'I：比較新的留著');
  }

  // ── J：雲端已經有更新的狀態 → 不把它蓋回舊的；雲端只是空白紀錄 → 不可以蓋掉沒送出去的「吃了」 ──
  {
    const first = boot();
    const offline = makeCloud({ online: false });
    await first.M.configure({ scope: 'person-a', meds: () => meds, post: offline.post });
    const taken = first.M.markNext(meds, 'home');
    await settle();
    assert.strictEqual(first.M.outboxSize(), 1);

    // J1：昨天那一劑在這支手機上按了「吃了」沒送到；另一支手機後來把同一劑改成「略過」（時間比較新）
    {
      const probe = boot().M;
      const stale = oldDose(probe, 1, 'taken');
      const seed = {
        [STORE_PREFIX + 'person-a']: JSON.stringify({ [stale.doseKey]: stale }),
        [OUTBOX_PREFIX + 'person-a']: JSON.stringify({ [stale.doseKey]: { dose: stale, queuedAt: Date.now() - 1000, triedAt: 0 } }),
      };
      const second = boot(seed);
      const newer = { ...stale, status: 'skipped', takenAt: null, source: 'other-device', updatedAt: new Date().toISOString() };
      const cloud = makeCloud({ remote: [newer] });
      await second.M.configure({ scope: 'person-a', meds: () => meds, post: cloud.post });
      await settle();
      assert.strictEqual(cloud.attempts.filter(d => d.doseKey === stale.doseKey).length, 0, 'J：雲端有更新的狀態時，不把舊的「吃了」送上去蓋掉它');
      assert.strictEqual(second.M.outboxSize(), 0, 'J：那筆舊的從清單拿掉');
      const local = JSON.parse(second.values.get(STORE_PREFIX + 'person-a'))[stale.doseKey];
      assert.strictEqual(local.status, 'skipped', 'J：手機上跟著雲端的新狀態');
    }

    // J2：雲端那筆只是純排程的空白紀錄，而且時間戳比手機新（主機收到時自己蓋的時間）
    const third = boot(Object.fromEntries(first.values));
    const placeholder = { ...taken, status: 'scheduled', takenAt: null, source: 'schedule', updatedAt: new Date(Date.now() + 60000).toISOString() };
    const cloud2 = makeCloud({ remote: [placeholder] });
    await third.M.configure({ scope: 'person-a', meds: () => meds, post: cloud2.post });
    await settle();
    assert.strictEqual(third.M.findDose(meds, '早餐後|血壓藥').status, 'taken', 'J：雲端的空白紀錄不可以蓋掉手機上還沒送出去的「吃了」');
    assert.ok(cloud2.saves.some(d => d.doseKey === taken.doseKey && d.status === 'taken'), 'J：那筆「吃了」要送上雲端');
    assert.strictEqual(third.M.outboxSize(), 0);
  }

  // ── K：一筆一直送不出去的，不會擋住後面的 ──
  {
    const { M, values } = boot();
    const cloud = makeCloud({ online: false });
    await M.configure({ scope: 'person-a', meds: () => meds, post: cloud.post });
    const stuck = M.markNext(meds, 'home');
    await settle();
    const other = M.markNext(meds, 'home');
    await settle();
    assert.strictEqual(M.outboxSize(), 2);
    cloud.online = true;
    cloud.failKeys.add(stuck.doseKey);
    assert.strictEqual(await M.flushOutbox(), 0, 'K：第一輪碰到送不出去的那筆就先停');
    assert.strictEqual(await M.flushOutbox(), 1, 'K：下一輪先送別筆，不被同一筆一直擋住');
    assert.deepStrictEqual(cloud.saves.map(d => d.doseKey), [other.doseKey]);
    assert.deepStrictEqual(Object.keys(outbox(values, 'person-a')), [stuck.doseKey], 'K：送不出去的那筆留著等下次');
    cloud.failKeys.clear();
    assert.strictEqual(await M.flushOutbox(), 1);
    assert.strictEqual(M.outboxSize(), 0);
  }

  // ── L：別人的清單不會用現在這個人的身分送出去 ──
  {
    const probe = boot().M;
    const theirs = oldDose(probe, 1);
    const seed = { [OUTBOX_PREFIX + 'person-a']: JSON.stringify({ [theirs.doseKey]: { dose: theirs, queuedAt: Date.now() - 1000, triedAt: 0 } }) };
    const { M, values } = boot(seed);
    const cloud = makeCloud();
    await M.configure({ scope: 'person-b', meds: () => [], post: cloud.post });
    await settle();
    assert.strictEqual(cloud.attempts.length, 0, 'L：person-a 沒送到的，不可以用 person-b 的身分送');
    assert.strictEqual(M.outboxSize(), 0, 'L：person-b 自己的清單是空的');
    assert.ok(values.has(OUTBOX_PREFIX + 'person-a'), 'L：也不去動別人的那一份（登出／換帳號時由 app.js 的帳號清理統一清掉）');
  }

  // ── M：接上真的 brainPost（web/src/app.js），不另寫一套送請求的方式 ──
  {
    const app = fs.readFileSync(path.join(root, 'web', 'src', 'app.js'), 'utf8').replace(/\r\n/g, '\n');
    const slice = (from, to) => {
      const i = app.indexOf(from);
      assert(i >= 0, 'missing marker: ' + from);
      const j = app.indexOf(to, i);
      assert(j > i, 'missing end marker: ' + to);
      return app.slice(i, j);
    };
    const headersBlock = slice('let accountScopeRetryFailedAt = 0;', '// 雲端語音腦（正式／測試機）除了');
    const postBlock = slice('async function isAccountScopeMissing(response) {', '// ── 方案身分');
    const wiring = slice('function configureMedicationService() {', 'function handleMedicationChange(event) {');
    assert(/post: body => brainPost\('\/medication-doses', body\)/.test(wiring), 'M：用藥服務的送出要接在 brainPost 上');

    const requests = [];
    const world = {
      console, setTimeout, clearTimeout, AbortController, Date, JSON, Promise,
      window: { MuneaAuth: { async getAccessToken() { return 'test-token'; } } },
      MUNEA_APP_KEY: '',
      BRAIN_GUEST_PATHS: new Set(['/auth-status', '/account-bootstrap']),
      BRAIN_PATIENCE: {},
      accountBootstrapPromise: null,
      ACCOUNT_BOOTSTRAP_KEY: 'k', ACCOUNT_BOOTSTRAP_USER_KEY: 'u',
      currentAuthUserId: () => 'user-1',
      storageGet: key => (key === 'k' ? 'true' : 'user-1'),
      isStaticPreview: () => false,
      localStorage: { getItem: () => JSON.stringify({ version: /DATA_CONSENT_VERSION = '([^']+)'/.exec(app)[1], agreedAt: '2026-12-23' }) },   // 已經按過資料使用同意
      brainURL: p => 'https://brain.example' + p,
      brainRequestWouldBeRejected: (p, h) => !(h && h.Authorization),
      syncAccountBootstrap: async () => ({ ok: true }),
      mode: 'ok',
    };
    world.fetch = async (url, options) => {
      const body = JSON.parse(options.body);
      requests.push({ path: url.replace('https://brain.example', ''), body, auth: options.headers.Authorization, mode: world.mode });
      if (body.action === 'list') return { ok: true, status: 200, async json() { return { ok: true, doses: [] }; } };
      if (world.mode === 'error500') return { ok: false, status: 500, clone() { return { async json() { return {}; } }; }, async json() { return {}; } };
      if (world.mode === 'offline') throw new TypeError('Failed to fetch');
      return { ok: true, status: 200, async json() { return { ok: true, dose: body.dose }; } };
    };
    vm.createContext(world);
    vm.runInContext(headersBlock + '\n' + postBlock + '\nthis.brainPost = brainPost;', world);

    const waitNet = async () => { for (let i = 0; i < 4; i += 1) { await new Promise(resolve => setTimeout(resolve, 5)); await settle(); } };
    const env = boot();
    const { M } = env;
    await M.configure({ scope: 'person-a', meds: () => meds, post: body => world.brainPost('/medication-doses', body) });
    const savedOk = requests.filter(r => r.body.action === 'save').length;
    assert.ok(savedOk >= 2, 'M：有網路時照常送');

    world.mode = 'error500';
    const first = M.markNext(meds, 'home');
    await waitNet();
    assert.strictEqual(M.outboxSize(), 1, 'M：主機回 500 → 進清單');
    world.mode = 'offline';
    const second = M.markNext(meds, 'home');
    await waitNet();
    assert.strictEqual(M.outboxSize(), 2, 'M：連線丟例外（沒網路）→ 進清單');

    world.mode = 'ok';
    env.fireWindow('online');
    await waitNet();
    assert.strictEqual(M.outboxSize(), 0, 'M：網路恢復後兩筆都補送成功');
    const resent = requests.filter(r => r.mode === 'ok' && r.body.action === 'save').slice(savedOk);
    assert.deepStrictEqual(resent.map(r => r.body.dose.doseKey).sort(), [first.doseKey, second.doseKey].sort(), 'M：補送的就是那兩筆、各一次');
    assert.ok(resent.every(r => r.path === '/medication-doses' && r.auth === 'Bearer test-token' && r.body.dose.status === 'taken'), 'M：補送走同一支 brainPost、帶登入憑證');
  }

  // ── N：App 一直開著，只靠回到前景／網路恢復補送——補送前要先看一眼雲端 ──
  {
    const { M, values, fireWindow, setVisibility } = boot();
    const cloud = makeCloud();
    const net = { listDown: false };
    const post = async body => (body.action === 'list' && net.listDown ? null : cloud.post(body));
    await M.configure({ scope: 'person-a', meds: () => meds, post });
    cloud.online = false;
    const taken = M.markNext(meds, 'home');
    await settle();
    assert.strictEqual(M.outboxSize(), 1, 'N：離線按「吃了」進待送清單');

    // N1：雲端這時拉不到 → 這一輪不送，那筆留在清單裡
    cloud.online = true;
    net.listDown = true;
    const before = cloud.attempts.length;
    setVisibility('hidden');
    setVisibility('visible');
    await settle();
    assert.strictEqual(cloud.attempts.length, before, 'N：雲端拉不到時不補送（不知道別支手機有沒有改過）');
    assert.strictEqual(M.outboxSize(), 1, 'N：那筆還留著，等下一次時機');

    // N2：另一支手機已經把同一劑改成「略過」（時間比較新）→ 網路恢復時不可以把舊的「吃了」送上去
    net.listDown = false;
    cloud.remote = [{ ...taken, status: 'skipped', takenAt: null, source: 'other-device', updatedAt: new Date(Date.now() + 5000).toISOString() }];
    fireWindow('online');
    await settle();
    assert.strictEqual(cloud.attempts.slice(before).filter(d => d.doseKey === taken.doseKey).length, 0, 'N：雲端有更新的狀態時，回前景／網路恢復的補送不把舊的送上去');
    assert.strictEqual(M.outboxSize(), 0, 'N：舊的那筆從清單拿掉');
    assert.strictEqual(JSON.parse(values.get(STORE_PREFIX + 'person-a'))[taken.doseKey].status, 'skipped', 'N：手機上跟著雲端的新狀態');

    // N3：雲端沒有人改過 → 照常補送
    cloud.online = false;
    const next = M.markNext(meds, 'home');
    await settle();
    assert.strictEqual(M.outboxSize(), 1);
    cloud.online = true;
    fireWindow('online');
    await settle();
    assert.ok(cloud.saves.some(d => d.doseKey === next.doseKey && d.status === 'taken'), 'N：雲端沒有更新的狀態時照常補送');
    assert.strictEqual(M.outboxSize(), 0);
  }

  // ── O：手機存不進去、清單內容壞掉 → 打卡照樣成功 ──
  {
    const { M } = boot();
    const cloud = makeCloud();
    await M.configure({ scope: 'person-a', meds: () => meds, post: cloud.post });
    cloud.online = false;
    failSet = key => key.indexOf(OUTBOX_PREFIX) === 0;
    let event = null;
    try {
      assert.doesNotThrow(() => { event = M.markNext(meds, 'home'); }, 'O：待送清單存不進去時，打卡不可以丟例外');
      await settle();
    } finally { failSet = null; }
    assert.ok(event && event.status === 'taken', 'O：手機上照樣記成「吃了」');
    assert.strictEqual(M.findDose(meds, event.slot + '|' + event.medicationName).status, 'taken');

    const broken = boot({ [OUTBOX_PREFIX + 'person-a']: '{壞掉的內容' });
    const cloud2 = makeCloud();
    await broken.M.configure({ scope: 'person-a', meds: () => meds, post: cloud2.post });
    assert.strictEqual(broken.M.outboxSize(), 0, 'O：清單內容壞掉就當成空的');
    assert.ok(broken.M.markNext(meds, 'home'), 'O：清單壞掉時打卡照樣成功');
    await settle();
  }

  console.log('Medication outbox PASS：存失敗進待送清單；回前景／網路恢復／下次 configure／下一筆存成功後補送；同一筆只留最新；過期不送；訪客不存；上限 200；補送前先看雲端、不蓋掉雲端較新的狀態；存不進去也不影響打卡（17 種情境）');
})().catch(error => { console.error(error); process.exit(1); });

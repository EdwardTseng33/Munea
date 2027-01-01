#!/usr/bin/env node
/* 測試共用：一座假的雲端（照 engine/server.py 的規矩回話）＋幾支假的手機（真的執行 app.js 的同步函式）。
   給 test-family-sync-outbox.js、test-reminder-sync-merge.js 用；第三個參數可以換成改版前的 app.js。 */
'use strict';
const fs = require('fs');
const vm = require('vm');
const { makeStorage, quickTimeout, loadApp } = require('./app-sandbox');

const UUID = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const isUuid = id => /^[0-9a-f-]{36}$/.test(String(id));
const FAMILY_KEYS = new Set(['activities', 'familyFeed', 'meds', 'visit', 'visits', 'routine', 'wallet', 'circle', 'vitals', 'safetyContacts']);

function makeCloud() {
  const cloud = {
    users: {},        // 登入編號 → { person, group }
    state: {},        // 家人圈 → { 鑰匙: 值 }
    reminders: [],    // 提醒表
    members: {},      // 家人圈 → 名單
    calls: [],        // 每一支打到主機的請求
    tick: 0,
    fail: null,       // (路徑, 內容) => 狀態碼；回 0 或不設＝正常
    before: null,     // 主機處理前先等一下
  };
  let nextId = 100;
  const stamp = () => { cloud.tick += 1; return new Date(Date.UTC(2026, 11, 24, 0, 0, cloud.tick)).toISOString(); };
  cloud.addReminder = row => {
    nextId += 1;
    const saved = Object.assign({ id: UUID(nextId), status: 'active', type: 'medication', updatedAt: stamp() }, row);
    cloud.reminders.push(saved);
    return saved;
  };
  const answer = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => JSON.parse(JSON.stringify(body)), clone() { return this; } });
  const denied = () => answer(403, { ok: false, error: { code: 'family_group_forbidden' } });
  cloud.handle = async (path, body, uid) => {
    cloud.calls.push({ path, body, uid });
    if (cloud.before) await cloud.before(path, body);
    const status = cloud.fail ? cloud.fail(path, body) : 0;
    if (status) return answer(status, { ok: false, error: { code: 'test_' + status } });
    const me = cloud.users[uid];
    if (!me) return answer(401, { ok: false });
    if (path === '/account-bootstrap') return answer(200, { ok: true, store: { primaryCareRecipientId: me.person, familyGroup: { id: me.group } } });
    // 沒特別指定名單時照開戶的規矩：每個人一定在自己的圈裡，同一圈的都列出來
    if (path === '/family-members') return answer(200, { ok: true, members: cloud.members[me.group] || Object.keys(cloud.users).filter(id => cloud.users[id].group === me.group).map(id => ({ id: cloud.users[id].person, role: 'primary_user', displayName: id })) });
    if (path === '/family/state') {
      if (cloud.expiredGroup && body.familyGroupId === cloud.expiredGroup) return answer(200, { ok: false, error: 'family_access_expired' });
      // 健康數字帶的不是本人的編號：新版主機回 200＋ok:false，不是 403
      const foreign = value => (Array.isArray(value) ? value.some(foreign) : value && typeof value === 'object'
        && ((value.personId && value.personId !== me.person) || Object.values(value).some(foreign)));
      if (body.familyGroupId !== me.group || (!cloud.softVitals && ((body.personId && body.personId !== me.person) || foreign(body.value)))) return denied();
      const shelf = cloud.state[me.group] = cloud.state[me.group] || {};
      if (body.action === 'load') return answer(200, { ok: true, state: shelf });
      if (body.key === 'vitals' && !(me.person in Object(body.value))) return answer(200, { ok: false, error: 'vitals_person_not_allowed' });
      if (!FAMILY_KEYS.has(body.key)) return answer(200, { ok: false, error: 'key_not_allowed' });
      shelf[body.key] = body.key === 'vitals' ? Object.assign({}, shelf.vitals, body.value) : body.value;
      return answer(200, { ok: true, key: body.key });
    }
    if (path === '/routine-reminders') {
      const mine = row => row.uid === uid;
      const find = id => cloud.reminders.filter(row => mine(row) && (isUuid(id) ? row.id === id : String(row.schedule.originalReminderId) === String(id)));
      if (body.action === 'list') {
        const rows = cloud.reminders.filter(row => mine(row) && (!body.status || row.status === body.status));
        return answer(200, { ok: true, reminders: rows.sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1)).slice(0, body.limit) });
      }
      if (body.action === 'archive') {
        const rows = find(body.id);
        if (!rows.length) return answer(200, { ok: false, error: 'not_found' });
        rows.forEach(row => { row.status = 'archived'; row.updatedAt = stamp(); });
        return answer(200, { ok: true, reminder: rows[0] });
      }
      const item = body.reminder;
      const schedule = Object.assign({}, item.schedule);
      if (!isUuid(item.id) && !schedule.originalReminderId) schedule.originalReminderId = item.id;
      let rows = find(item.id);
      if (!rows.length) rows = [cloud.addReminder({ uid })];
      rows.forEach(row => Object.assign(row, { title: item.title, type: item.type, status: item.status, schedule, updatedAt: stamp() }));
      return answer(200, { ok: true, reminder: rows[0] });
    }
    return answer(200, { ok: true });
  };
  return cloud;
}

const NAMES = ['ACCOUNT_BOOTSTRAP_KEY', 'ACCOUNT_BOOTSTRAP_USER_KEY', 'accountBootstrapPromise', 'storageGet', 'storageSet',
  'currentAuthUserId', 'syncAccountBootstrap', 'accountScopeRetryFailedAt', 'accountScopeRetryOkAt', 'accountScopeAlreadyKnown', 'waitForAccountBootstrap',
  'isAccountScopeMissing', 'BRAIN_PATIENCE', 'dataConsentHeld', 'brainPost', 'BRAIN_GUEST_PATHS',
  // 提醒
  'routineRemindersPost', 'stableReminderId', 'splitReminderSlots', 'medClock', 'medNearestMeal', 'medTimesToSave', 'medFirstDue', 'addMedReminder', 'careDayKey', 'careClockMinutes', 'medScheduleTimes', 'ensureMedReminderId', 'ensureVisitReminderId',
  '_reminderSending', '_reminderTouched', '_reminderRefresh', '_reminderRefreshedAt', 'isCloudReminderId', 'reminderIds', 'reminderRowIds', 'pushReminder', 'sendReminder',
  'sendReminderOnce', 'flushReminderOutbox', 'saveReminderItem', 'syncMedicationReminder', 'syncVisitReminder', 'archiveReminderItem', 'archiveRoutineReminder',
  'reminderToLocalMed', 'reminderToLocalVisit', 'medReminder', 'visitReminder', 'queueReminder', 'REMINDER_ACTIVE_ROWS', 'REMINDER_ALL_ROWS', 'REMINDER_BY_CLOUD', 'newReminderId', 'reminderContent', 'seenReminderRow', 'seenReminderContents', 'localReminderId', 'reminderChangedElsewhere', 'listAllReminders', 'linkReminderRow',
  'isLostReminderCopy', 'rememberReminderRows', 'separateRepeatedReminders', 'renewWantedReminder', 'noteOthersInCircle', 'justAddedReminder', '_circleFromHost', 'aloneInCircle', 'meantForThisCircle', 'sharedItemId', 'sharedCircles', 'setSharedCircles', 'ownSharedItems', 'localSharedList', 'noteSharedItems', 'familyBaseKey', '_familySeen', 'FAMILY_SEEN_FRESH_MS', 'medCourseStarted', 'aiAddMedReminder', 'aiAddVisitReminder', 'aiVisitLabel',
  'neverUploaded', 'queueReminderBackfill', 'REMINDER_KINDS', 'mergeReminderItems', 'reminderMergeState', 'applyReminderRows', 'listRoutineReminders',
  'refreshRemindersOnce', 'mergeByReminderKey', 'refreshRoutineRemindersFromBackend', 'localFamilyRelayMembers', 'forgetUsedInviteCode', 'refreshFamilyRelayMembers',
  // 帳號清理
  'ACCOUNT_SCOPE_KEEP_KEYS', 'ACCOUNT_SCOPE_KEEP_PREFIXES', 'ACCOUNT_SCOPE_LAST_USER_KEY', 'ACCOUNT_SCOPE_SIGNED_OUT_MARK', 'isAccountScopeKeepKey',
  'clearAccountScopedLocalData', 'syncAccountScopedCaches', 'loadMeds', 'HEALTH_LOG_RETENTION_DAYS', 'mergeHealthHistory', 'muneaCloudPersonId', 'pushOwnHealthLog',
  'muneaDeviceId', 'famGroupId', 'myProfileName', 'loadFeed', 'pushFamilyFeed', '_lastMedFeed', 'handleMedicationChange', 'removeFamilyFeedItem', 'pushWallet',
  // 家人狀態
  'SYNC_OUTBOX_KEY', 'SYNC_OUTBOX_FAMILY_TTL_MS', '_syncRevSeq', 'nextSyncRev', 'syncOutboxOwner', 'readSyncOutbox', 'writeSyncOutbox', 'holdSyncItem', 'resetSyncMemory',
  'forgetSharedFamilyChanges', 'FAMILY_SYNC_RETIRED', 'FAMILY_SHARED_LISTS', 'FAMILY_REBIND_INTERVAL_MS', '_syncPushTimers', '_syncPushBodies', '_syncPushLastSent',
  '_familySending', '_familyPushedAt', '_familyNotStored', '_familyRebind', '_familyRebindAt', '_syncPullPromise', '_syncPullCompletedAt', '_familySyncRejectedAt',
  'noteFamilySyncRejected', 'familyScope', 'familySaveBody', 'syncPush', 'familyStatePost', 'postFamilyKey', 'rebindFamilyScope', 'sendFamilyKey', 'sendFamilyKeyOnce',
  'flushFamilyOutbox', 'sameJson', 'asObject', 'mergeFamilyFeed', 'mergeActivityFields', 'mergeActivities', 'applyFamilyState', 'syncPullAll', 'configureMedicationService'];

let randomSeq = 0;
// 一支手機：uid＝登入的人；disk 換成另一支手機的存放處＝同一支手機關掉重開
function makePhone(cloud, uid, options = {}) {
  const appPath = options.appPath || process.env.MUNEA_APP_JS || 'web/src/app.js';
  const disk = options.disk || makeStorage(Object.assign({ 'munea.lastAuthUser': uid,
    'munea.accountBootstrapped.v1': 'true', 'munea.accountBootstrappedUser.v1': uid,
    'munea.cloudPersonId': cloud.users[uid] && cloud.users[uid].person, 'munea.familyGroupId': cloud.users[uid] && cloud.users[uid].group }, options.seed));
  const phone = { online: true, uid, disk, events: [], toasts: [], cloud };
  const world = {
    console, JSON, Date, Promise, Map, Set, Math, AbortController, clearTimeout, setTimeout: quickTimeout,
    localStorage: disk, sessionStorage: makeStorage(), document: { visibilityState: 'visible' },
    POINTS: { used: 0 }, MED_SLOT_DEF: [['早餐後', 'b', 30], ['午餐後', 'l', 30], ['晚餐後', 'd', 30], ['睡前', 's', 0]], MUNEA_AVA_TINTS: ['p-a', 'p-b'],
    medSlotTime: () => '08:00', isStaticPreview: () => false, isDeveloperBypassAllowed: () => false, usesDevelopmentDirectCall: () => false,
    hasDataConsent: () => true, waitForDataConsent: async () => {}, brainURL: path => 'https://brain.example' + path,
    brainRequestWouldBeRejected: (path, headers) => !headers.Authorization,
    muneaAuthHeaders: async base => (phone.uid ? Object.assign({ Authorization: 'Bearer ' + phone.uid }, base) : base),
    isLoggedIn: () => !!phone.uid, accountBootstrapPayload: () => ({}), captureTrustedLocaleContext() {}, applyCompanionProfile() {},
    trackProductEvent: (name, detail) => phone.events.push([name, detail]), secureRandomHex: () => (randomSeq += 1).toString(16).padStart(8, '0'), _todayISO: () => new Date().toISOString().slice(0, 10),
    VISIT_LEAD_CHOICES: [0, 30, 60, 120, 1440], VISIT_LEAD_DEFAULT: 120,
    muneaIsCleanDisplayText: () => true, muneaIsCleanSpeechText: () => true, canonicalMedicationSlot: slot => slot, canonicalMedicationDuration: days => days || '長期', muneaLocale: () => 'zh-TW',
    myMoodToday: () => null, myMedToday: () => null, maybeNotifySafetyContactsFromVitals() {}, muneaT: (key, fallback) => fallback, toast: text => phone.toasts.push(text),
    startMedCourse() {}, updateMedCount() {}, renderPillTask() {}, showDoseOnHome() {}, cname: () => '寧寧', myFeedName: () => '家人', medSlotLabel: slot => slot, renderPoints() {}, renderFamilyFeed() {}, renderHomeGreeting() {}, renderDailyTasks() {}, plain: text => String(text), brainCalls: [],
    muneaInitial: name => name[0], muneaAssignTints: list => list, addEventListener() {}, dispatchEvent() {}, CustomEvent: function CustomEvent(name, init) { this.type = name; this.detail = init.detail; },
    Intl, Number, String, Object, Array,
  };
  world.window = world;
  world.MuneaAuth = { state: () => (phone.uid ? { authUserId: phone.uid, status: 'signed-in' } : { status: 'guest' }) };
  world.fetch = async (url, init) => {
    if (!phone.online) throw new TypeError('offline');
    const token = String((init.headers || {}).Authorization || '').replace('Bearer ', '');
    const response = await cloud.handle(url.replace('https://brain.example', ''), JSON.parse(init.body), token);
    if (!phone.online) throw new TypeError('offline');
    return response;
  };
  loadApp(NAMES, world, appPath);
  if (options.medication) vm.runInContext(fs.readFileSync(appPath.replace('app.js', 'medication.js'), 'utf8'), world);
  phone.app = world;
  phone.pull = async () => { await world.syncPullAll({ force: true }); };
  phone.reopen = extra => makePhone(cloud, phone.uid, Object.assign({}, options, { disk, seed: null }, extra));
  phone.archive = item => (world.archiveReminderItem ? world.archiveReminderItem(item) : world.archiveRoutineReminder(item.id));
  phone.save = (name, value) => disk.setItem(name, JSON.stringify(value));
  return phone;
}

module.exports = { UUID, makeCloud, makePhone };

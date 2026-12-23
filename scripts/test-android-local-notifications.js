// Android 通知：本機提醒（補助案 B2「提醒」流程，2026-11-20）＋主機推過來的通知（2026-12-23，E 段）
//
// 鎖住三件事：
//  A. 原生設定：官方 @capacitor/local-notifications 版本對得上 Capacitor 主版本、通知權限與重開機權限在、
//     精準鬧鐘被拿掉、iOS 不會被裝進這個外掛（iOS 照舊用自己的 Notify）。
//  B. notify-android.js 這層轉接：排成什麼樣子（每天的提醒展開 14 天、過去時間不排、隱私遮罩、
//     只取消自己排的、點通知帶得回 deepLink）。用假的外掛跑，不需要模擬器。
//  C. notify.js 真的跑一遍：Android 上 plugin() 拿到轉接層、用藥提醒排得進官方外掛；
//     iOS 上照舊交給 Notify、送出去的項目跟以前一樣（轉接層不插手）。
//
// 由 scripts/test-notification-platform.js 最後呼叫（那支已在 npm run test:launch 裡）。

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

// ---------- A. 原生設定 ----------
const pkg = JSON.parse(read('package.json'));
const lnVersion = pkg.dependencies['@capacitor/local-notifications'];
assert(lnVersion, '@capacitor/local-notifications must be a runtime dependency');
assert(/^\d+\.\d+\.\d+$/.test(lnVersion), 'local-notifications must be pinned to an exact version like the other Capacitor plugins');
const androidMajor = String(pkg.dependencies['@capacitor/android']).replace(/^[^\d]*/, '').split('.')[0];
assert.strictEqual(lnVersion.split('.')[0], androidMajor, 'local-notifications major must match @capacitor/android major');

const manifest = read('android/app/src/main/AndroidManifest.xml');
assert(manifest.includes('android.permission.POST_NOTIFICATIONS'), 'Android 13+ needs POST_NOTIFICATIONS to show reminders');
assert(manifest.includes('android.permission.RECEIVE_BOOT_COMPLETED'), 'Reminders must be restored after reboot');
assert(/SCHEDULE_EXACT_ALARM"\s+tools:node="remove"/.test(manifest), 'Exact-alarm permission must stay removed (Play policy + no settings-page detour for elders)');
assert(/androidx\.startup\.InitializationProvider"[\s\S]{0,220}tools:node="merge"[\s\S]{0,120}EmojiCompatInitializer"\s+tools:node="remove"/.test(manifest),
  'EmojiCompat must stay off: every screen is a web page, so it only adds another request to Google Play services');
assert(manifest.includes('xmlns:tools="http://schemas.android.com/tools"'), 'tools namespace is required for tools:node="remove"');

const mainActivity = read('android/app/src/main/java/net/munea/app/MainActivity.java');
assert(mainActivity.includes('registerPlugin(NotificationSettingsPlugin.class)'), 'The open-notification-settings plugin must be registered');
const settingsPlugin = read('android/app/src/main/java/net/munea/app/NotificationSettingsPlugin.java');
assert(settingsPlugin.includes('@CapacitorPlugin(name = "MuneaNotificationSettings")') && settingsPlugin.includes('ACTION_APP_NOTIFICATION_SETTINGS'), 'Settings plugin must open the App notification settings page');
assert(fs.existsSync(path.join(ROOT, 'android/app/src/main/res/drawable/ic_stat_munea_reminder.xml')), 'Notification small icon drawable must exist');

const capConfig = JSON.parse(read('capacitor.config.json'));
assert.strictEqual(capConfig.plugins.LocalNotifications.smallIcon, 'ic_stat_munea_reminder', 'Notifications must use the bell small icon, not the default info icon');
const iosAllow = capConfig.ios && capConfig.ios.includePlugins;
assert(Array.isArray(iosAllow), 'iOS must use an explicit plugin allowlist');
assert(!iosAllow.includes('@capacitor/local-notifications'), 'local-notifications must NOT be synced into iOS (iOS keeps its own Notify plugin)');
for (const name of Object.keys(pkg.dependencies)) {
  if (!name.startsWith('@capacitor/') || ['@capacitor/core', '@capacitor/android', '@capacitor/local-notifications'].includes(name)) continue;
  assert(iosAllow.includes(name), `${name} must stay in ios.includePlugins so iOS keeps it`);
}
const packageSwift = read('ios/App/CapApp-SPM/Package.swift');
assert(!packageSwift.includes('local-notifications'), 'iOS Package.swift must not contain local-notifications');
const capSettings = read('android/capacitor.settings.gradle');
assert(capSettings.includes("':capacitor-local-notifications'"), 'Android Gradle settings must include the plugin (npx cap sync android)');
assert(read('android/app/capacitor.build.gradle').includes("project(':capacitor-local-notifications')"), 'Android app must depend on the plugin');

const pluginManifestPath = path.join(ROOT, 'node_modules/@capacitor/local-notifications/android/src/main/AndroidManifest.xml');
if (fs.existsSync(pluginManifestPath)) {
  const pluginManifest = fs.readFileSync(pluginManifestPath, 'utf8');
  assert(pluginManifest.includes('LocalNotificationRestoreReceiver') && pluginManifest.includes('android.intent.action.BOOT_COMPLETED'), 'Plugin must ship its boot receiver (reminders survive reboot)');
}

const html = read('web/index.html');
const androidTag = html.indexOf('src/notify-android.js?v=');
const notifyTag = html.indexOf('src/notify.js?v=');
assert(androidTag > 0 && notifyTag > androidTag, 'notify-android.js must load before notify.js');

// 主機推過來的通知（2026-12-23）：主機、原生外掛、系統預設三邊講的是同一個頻道，差一個字安卓就不會從螢幕上方跳出來
const CHANNEL = 'munea-safety';
const pushPlugin = read('android/app/src/main/java/net/munea/app/PushPlugin.java');
const pushService = read('android/app/src/main/java/net/munea/app/PushService.java');
assert(read('engine/fcm_service.py').includes(`SAFETY_CHANNEL_ID = "${CHANNEL}"`), 'Server must send to the same channel');
assert(pushPlugin.includes(`CHANNEL_ID = "${CHANNEL}"`) && pushPlugin.includes('@CapacitorPlugin(name = "MuneaPush")'), 'Push plugin must create the same channel');
assert(new RegExp(`default_notification_channel_id"\\s+android:value="${CHANNEL}"`).test(manifest), 'Fallback channel must be the same one');
assert(mainActivity.includes('registerPlugin(PushPlugin.class)'), 'The push plugin must be registered');
assert(/savedInstanceState != null\) PushPlugin\.forgetHandledTap\(getIntent\(\)\)[\s\S]*super\.onCreate\(savedInstanceState\)/.test(mainActivity), 'Reopening a reclaimed App must not replay an old tap');
assert(/\.PushService"\s+android:exported="false">[\s\S]{0,120}com\.google\.firebase\.MESSAGING_EVENT/.test(manifest), 'Push service must receive messages and stay private to the App');
assert(/firebase_messaging_auto_init_enabled" android:value="false"/.test(manifest), 'The phone must not register with Google before the user turns notifications on');
assert(!/firebase-analytics/.test(read('android/app/build.gradle')), 'Push must not bring Google Analytics along');
assert(!/android\.util\.Log|System\.out/.test(pushPlugin + pushService), 'The push token must never reach the system log');
assert(/^google-services\.json$/m.test(read('android/.gitignore')), 'google-services.json must stay out of this public repository');

for (const locale of ['zh-TW', 'en', 'ja', 'es']) {
  const catalog = JSON.parse(read(`web/src/i18n/${locale}.json`));
  for (const key of ['notification.android.channelName', 'notification.android.channelDescription', 'notification.android.safetyChannelName', 'notification.android.safetyChannelDescription', 'notification.android.denied', 'notification.android.permissionPrompt', 'notification.android.allowInSettings', 'notification.android.deniedHint']) {
    assert(catalog[key] && catalog[key].trim(), `${locale} must translate ${key}`);
    if (key !== 'notification.android.channelDescription') assert(!/iPhone/.test(catalog[key]), `${locale} ${key} must not mention iPhone`);
  }
}

// ---------- 假外掛 ----------
function fakeLocalNotifications(display) {
  const calls = { schedule: [], cancel: [], createChannel: [], listeners: {} };
  let pending = [];
  const plugin = {
    calls,
    setPending(list) { pending = list; },
    async checkPermissions() { return { display }; },
    async requestPermissions() { display = 'granted'; return { display }; },
    async createChannel(channel) { calls.createChannel.push(channel); },
    async getPending() { return { notifications: pending.slice() }; },
    async cancel(arg) { calls.cancel.push(arg); },
    async schedule(arg) {
      calls.schedule.push(arg);
      pending = arg.notifications.map((n) => ({ id: n.id, extra: n.extra, schedule: n.schedule }));
      return { notifications: arg.notifications.map((n) => ({ id: n.id })) };
    },
    async addListener(name, cb) { calls.listeners[name] = cb; return { remove() {} }; },
  };
  return plugin;
}

function loadAdapter(platform, local) {
  const window = { Capacitor: { getPlatform: () => platform, Plugins: { LocalNotifications: local } } };
  vm.runInNewContext(read('web/src/notify-android.js'), { window, Date, Math, Number, String, Array, Promise, Error, setTimeout });
  return window.MuneaAndroidNotify;
}

async function adapterTests() {
  // 只在 Android 生效
  assert.strictEqual(loadAdapter('ios', fakeLocalNotifications('granted')).available(), false, 'Adapter must stay off on iOS');
  assert.strictEqual(loadAdapter('web', fakeLocalNotifications('granted')).available(), false, 'Adapter must stay off in a browser');
  assert.strictEqual(loadAdapter('android', null).available(), false, 'Adapter must stay off when the plugin is missing');

  // 權限字對照（iOS Notify 的同一組欄位）
  const expect = { granted: ['authorized', true], denied: ['denied', false], prompt: ['not_determined', false], 'prompt-with-rationale': ['not_determined', false] };
  for (const [display, [status, granted]] of Object.entries(expect)) {
    const permission = await loadAdapter('android', fakeLocalNotifications(display)).getPermissionStatus();
    assert.strictEqual(permission.status, status, `${display} → ${status}`);
    assert.strictEqual(permission.granted, granted);
  }
  const asking = fakeLocalNotifications('prompt');
  const granted = await loadAdapter('android', asking).requestPermission();
  assert.strictEqual(granted.granted, true, 'requestPermission must go through the plugin and report the result');

  // 排程
  const local = fakeLocalNotifications('granted');
  const adapter = loadAdapter('android', local);
  const now = new Date();
  const later = new Date(now.getTime() + 3 * 60 * 1000);
  const past = new Date(now.getTime() - 60 * 60 * 1000);
  const privacy = { title: '該吃藥了', body: '早餐的藥：脈優。', publicTitle: '沐寧提醒', publicBody: '你的健康提醒到了，解鎖後查看。' };
  const items = [
    Object.assign({ id: 'med-recurring-早餐後', hour: later.getHours(), minute: later.getMinutes(), repeats: true, eventType: 'medication_due', resourceId: '早餐後', deepLink: 'munea://medications/%E6%97%A9' }, privacy),
    Object.assign({ id: 'visit-v1', hour: later.getHours(), minute: later.getMinutes(), year: later.getFullYear(), month: later.getMonth() + 1, day: later.getDate(), eventType: 'clinic_upcoming', deepLink: 'munea://visits/v1' }, privacy),
    Object.assign({ id: 'med-past', hour: past.getHours(), minute: past.getMinutes(), year: past.getFullYear(), month: past.getMonth() + 1, day: past.getDate(), eventType: 'medication_due' }, privacy),
  ];
  local.setPending([
    { id: 999, extra: { source: 'munea.local', key: 'old' } },        // 自己排的舊提醒 → 要取消
    { id: 555, extra: { source: 'someone-else' } },                   // 不是自己排的 → 不能動
  ]);
  const result = await adapter.sync({ items, showSensitiveContent: false });
  const scheduled = local.calls.schedule[0].notifications;
  const recurring = scheduled.filter((n) => n.extra.key.startsWith('med-recurring-早餐後@'));
  assert(recurring.length >= 14 && recurring.length <= 15, `daily reminder must expand to the next 14 days (got ${recurring.length})`);
  assert(scheduled.some((n) => n.extra.key === 'visit-v1'), 'A future one-off reminder must be scheduled');
  assert(!scheduled.some((n) => n.extra.key.startsWith('med-past')), 'A reminder whose time already passed must not be scheduled (the plugin would fire it immediately)');
  const nowMs = Date.now();
  for (const n of scheduled) {
    assert(new Date(n.schedule.at).getTime() > nowMs, 'Every scheduled time must be in the future');
    assert.strictEqual(n.schedule.allowWhileIdle, true, 'Reminders must wake the phone in Doze');
    assert.strictEqual(n.isExactNotification, false, 'Reminders must not ask for exact alarms');
    assert.strictEqual(n.channelId, 'munea-reminders');
    assert.strictEqual(n.title, '沐寧提醒', 'Lock-screen privacy: title must be the public title');
    assert(!n.body.includes('脈優'), 'Lock-screen privacy: medicine names must never be in the notification');
    assert(Number.isInteger(n.id) && n.id > 0, 'Android notification ids must be positive ints');
  }
  assert.strictEqual(new Set(scheduled.map((n) => n.id)).size, scheduled.length, 'Notification ids must be unique');
  for (let i = 1; i < scheduled.length; i++) assert(new Date(scheduled[i - 1].schedule.at) <= new Date(scheduled[i].schedule.at), 'Nearest reminders first');
  assert.deepStrictEqual(local.calls.cancel[0].notifications.map((n) => n.id), [999], 'Only our own stale reminders may be cancelled');
  assert.strictEqual(local.calls.createChannel[0].importance, 4, 'Reminder channel must pop up (high importance)');
  assert.strictEqual(result.platform, 'android');

  // 再排一次：同一批提醒拿到同一組 id、不會被當成舊的取消
  await adapter.sync({ items, showSensitiveContent: false });
  assert.deepStrictEqual(local.calls.schedule[1].notifications.map((n) => n.id), scheduled.map((n) => n.id), 'Re-sync must reuse the same ids');
  assert.strictEqual(local.calls.cancel.length, 1, 'Re-sync of the same items must not cancel anything');

  // 上限
  const many = [];
  for (let i = 0; i < 300; i++) {
    const at = new Date(now.getTime() + (i + 2) * 60 * 60 * 1000);
    many.push(Object.assign({ id: 'act-' + i, hour: at.getHours(), minute: at.getMinutes(), year: at.getFullYear(), month: at.getMonth() + 1, day: at.getDate() }, privacy));
  }
  const capped = await loadAdapter('android', fakeLocalNotifications('granted')).sync({ items: many });
  assert.strictEqual(capped.scheduled, 120, 'Android schedules at most 120 (AlarmManager allows 500 per app)');
  assert.strictEqual(capped.dropped, 180);

  // 點通知 → deepLink 帶回 notify.js
  let opened = null;
  await adapter.addListener('notificationOpened', (data) => { opened = data; });
  local.calls.listeners.localNotificationActionPerformed({ actionId: 'tap', notification: { extra: { source: 'munea.local', deepLink: 'munea://visits/v1', eventType: 'clinic_upcoming' } } });
  assert.strictEqual(opened.deepLink, 'munea://visits/v1', 'Tapping a reminder must route to its screen');
  const token = await adapter.addListener('remoteToken', () => {});
  assert(token && typeof token.remove === 'function', 'Unsupported events must return a no-op handle');
}

// ---------- C. notify.js 真的跑 ----------
function makeStorage(seed) {
  const data = Object.assign({}, seed);
  return {
    getItem: (k) => (Object.prototype.hasOwnProperty.call(data, k) ? data[k] : null),
    setItem: (k, v) => { data[k] = String(v); },
    removeItem: (k) => { delete data[k]; },
  };
}

function runNotify(capacitor, seedOverride, documentOverride, prepare) {
  const now = new Date();
  const remind = new Date(now.getTime() + 3 * 60 * 1000);
  const breakfast = new Date(remind.getTime() - 30 * 60 * 1000);   // 早餐後＝早餐時間＋30 分
  const hhmm = (d) => String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
  const localStorage = makeStorage(Object.assign({
    'munea.meds': JSON.stringify([{ id: 'm1', name: '脈優 5mg', time: '早餐後' }]),
    'munea.routine': JSON.stringify({ b: hhmm(breakfast) }),
    'munea.notification.settings.v1': JSON.stringify({ pushEnabled: true, categories: { medication: true, clinic: true, family: true, safety: true } }),
  }, seedOverride || {}));
  const document = documentOverride || {
    readyState: 'complete',
    getElementById: () => null,
    querySelector: () => null,
    addEventListener: () => {},
    createElement: () => ({ style: {}, dataset: {}, addEventListener() {}, appendChild() {}, setAttribute() {}, querySelector: () => null }),
    body: { appendChild() {} },
  };
  const window = { Capacitor: capacitor, addEventListener: () => {}, dispatchEvent: () => {}, testStorage: localStorage };
  const context = { window, document, localStorage, setTimeout, clearTimeout, console, Date, Intl, JSON, Math, Promise, Number, String, Array, Object, Error, CustomEvent: function () {} };
  context.globalThis = context;
  if (prepare) prepare(window, context);
  vm.createContext(context);
  vm.runInContext(read('web/src/notify-android.js'), context);
  vm.runInContext(read('web/src/notify.js'), context);
  return window;
}

async function wait(ms) { return new Promise((resolve) => setTimeout(resolve, ms)); }

async function notifyJsTests() {
  // Android：notify.js → 轉接層 → 官方外掛
  const local = fakeLocalNotifications('granted');
  const androidWindow = runNotify({ getPlatform: () => 'android', isNativePlatform: () => true, Plugins: { LocalNotifications: local } });
  await wait(50);
  assert.strictEqual(androidWindow.MuneaNotify.available(), true, 'notify.js must see a native reminder plugin on Android');
  androidWindow.MuneaNotify.sync();
  await wait(1100);
  assert(local.calls.schedule.length >= 1, 'notify.js sync must reach the Android plugin');
  const meds = local.calls.schedule[local.calls.schedule.length - 1].notifications.filter((n) => n.extra.eventType === 'medication_due');
  assert(meds.length >= 14, 'A daily medication reminder must be scheduled on Android');
  assert(meds[0].extra.deepLink.startsWith('munea://medications/'), 'Medication reminder must open the medication screen');
  assert(meds.every((n) => !n.body.includes('脈優')), 'Medicine name must not leak into the Android notification');

  // iOS：照舊交給 Notify；轉接層就算載入了也不插手
  const iosCalls = [];
  const iosLocal = fakeLocalNotifications('granted');
  const notify = {
    async getPermissionStatus() { return { status: 'authorized', granted: true, canAsk: false, canOpenSettings: false }; },
    async requestPermission() { return { granted: true, status: 'authorized' }; },
    async sync(arg) { iosCalls.push(arg); return { scheduled: arg.items.length, failed: 0, dropped: 0 }; },
    async addListener() { return { remove() {} }; },
    async getPendingLaunchNotification() { return { notification: null }; },
  };
  const iosWindow = runNotify({ getPlatform: () => 'ios', isNativePlatform: () => true, Plugins: { Notify: notify, LocalNotifications: iosLocal } });
  await wait(50);
  iosWindow.MuneaNotify.sync();
  await wait(1100);
  assert(iosCalls.length >= 1, 'iOS must still sync through its own Notify plugin');
  assert.strictEqual(iosLocal.calls.schedule.length, 0, 'iOS must never schedule through local-notifications');
  const item = iosCalls[iosCalls.length - 1].items.find((i) => i.id === 'med-recurring-早餐後');
  assert(item && item.repeats === true && item.publicTitle, 'iOS receives the same recurring item shape as before');
  assert.strictEqual(iosCalls[iosCalls.length - 1].showSensitiveContent, false);

  // 作息時間在 0 點那一個小時（過了午夜才睡、或凌晨吃早餐的人）：0 點是有效時間，不能被當成沒填而變成 8 點。
  // 2026-12-17 雲端模擬器在 UTC 0 點多跑提醒流程時抓到：早餐 00:19 的藥被排到 08:49。
  const expectTimes = async (routine, meds, expected) => {
    const calls = [];
    const plugin = Object.assign({}, notify, { async sync(arg) { calls.push(arg); return { scheduled: arg.items.length, failed: 0, dropped: 0 }; } });
    const win = runNotify({ getPlatform: () => 'ios', isNativePlatform: () => true, Plugins: { Notify: plugin } }, {
      'munea.meds': JSON.stringify(meds),
      'munea.routine': JSON.stringify(routine),
    });
    await wait(50);
    win.MuneaNotify.sync();
    await wait(1100);
    assert(calls.length >= 1, 'sync must reach the plugin');
    for (const [slot, hour, minute] of expected) {
      const found = calls[calls.length - 1].items.find((i) => i.id === 'med-recurring-' + slot);
      assert(found, slot + ' reminder must be scheduled');
      assert.deepStrictEqual([found.hour, found.minute], [hour, minute], slot + ' reminder time for routine ' + JSON.stringify(routine));
    }
  };
  await expectTimes({ s: '00:30', b: '00:19' }, [{ id: 'a', name: 'A', time: '睡前' }, { id: 'b', name: 'B', time: '早餐後' }],
    [['睡前', 0, 0], ['早餐後', 0, 49]]);
  await expectTimes({ s: '00:10' }, [{ id: 'a', name: 'A', time: '睡前' }], [['睡前', 23, 40]]);
  await expectTimes({ b: '亂填', s: '25:99' }, [{ id: 'a', name: 'A', time: '睡前' }, { id: 'b', name: 'B', time: '早餐後' }],
    [['睡前', 7, 30], ['早餐後', 8, 30]]);
}

// D. 按了「好，開通知」之後 App 在系統視窗那幾秒被收掉：重開要自動接上，不能讓提醒默默不響（2026-12-20）
async function interruptedPermissionTests() {
  const INTENT = 'munea.notification.enableIntent.v1';
  const SETTINGS = 'munea.notification.settings.v1';
  const capacitor = (local) => ({ getPlatform: () => 'android', isNativePlatform: () => true, Plugins: { LocalNotifications: local } });
  const masterOn = (win) => JSON.parse(win.testStorage.getItem(SETTINGS)).pushEnabled;
  const off = JSON.stringify({ pushEnabled: false, categories: {} });

  // 1) 系統視窗還沒回答（＝App 在這裡被收掉）：記號這時就要已經寫好
  const parts = {};
  const element = () => ({ style: {}, dataset: {}, classList: { add() {}, remove() {} }, addEventListener() {}, appendChild() {}, setAttribute() {},
    querySelector: (id) => (parts[id] = parts[id] || { textContent: '' }) });
  const doc = { readyState: 'complete', getElementById: () => null, querySelector: () => null, addEventListener() {}, createElement: element, body: { appendChild() {} } };
  const hanging = fakeLocalNotifications('prompt');
  hanging.requestPermissions = () => new Promise(() => {});
  const asking = runNotify(capacitor(hanging), { [SETTINGS]: off }, doc);
  await wait(50);
  await asking.MuneaNotify.askInContext('medication');
  assert.strictEqual(asking.testStorage.getItem(INTENT), null, 'Showing the card alone is not a wish to enable');
  parts['#pushAskAccept'].onclick();
  await wait(20);
  assert(Number(asking.testStorage.getItem(INTENT)) > 0, 'The wish must be saved before the system dialog is answered');

  // 2) 重開：系統已允許＋剛剛想開 → 總開關自動打開、記號用完就清
  const resumed = runNotify(capacitor(fakeLocalNotifications('granted')), { [SETTINGS]: off, [INTENT]: String(Date.now() - 5000) });
  await wait(50);
  assert.strictEqual(masterOn(resumed), true, 'Reopening after an interrupted permission dialog must finish turning reminders on');
  assert.strictEqual(resumed.testStorage.getItem(INTENT), null, 'The wish is used once');

  // 3) 不該接的：沒有記號（他自己關的）、記號過期、系統沒允許
  for (const [why, display, seed] of [
    ['no wish', 'granted', {}],
    ['expired wish', 'granted', { [INTENT]: String(Date.now() - 31 * 60 * 1000) }],
    ['system said no', 'denied', { [INTENT]: String(Date.now()) }],
  ]) {
    const win = runNotify(capacitor(fakeLocalNotifications(display)), Object.assign({ [SETTINGS]: off }, seed));
    await wait(50);
    assert.strictEqual(masterOn(win), false, 'Reminders must stay off: ' + why);
  }
}

// E. 主機推過來的通知（緊急聯絡人警訊、你被設為緊急聯絡人），2026-12-23
async function remotePushTests() {
  const SETTINGS = 'munea.notification.settings.v1';
  function fakePush(answer) {
    const push = { log: [], listeners: {}, release: null };
    push.register = async (options) => { push.log.push('register'); push.options = options; return answer; };
    push.unregister = () => { push.log.push('unregister'); return new Promise((resolve) => { push.release = () => { push.log.push('unregistered'); resolve(); }; }); };
    push.addListener = async (name, cb) => { push.listeners[name] = cb; return { remove() { delete push.listeners[name]; } }; };
    return push;
  }
  // 開一個 App：push＝假的原生外掛；consent＝同意畫面是不是還沒按（null＝問不到）
  function open(push, { consent = false, permission = 'granted', settings = true, doc = null } = {}) {
    const sent = [], authHandlers = [];
    const win = runNotify({ getPlatform: () => 'android', isNativePlatform: () => true,
      Plugins: { LocalNotifications: fakeLocalNotifications(permission), MuneaPush: push } },
    { [SETTINGS]: JSON.stringify({ pushEnabled: settings, categories: { safety: true } }) }, doc, (window, context) => {
      if (consent !== null) window.__muneaDataConsentPending = () => consent;
      window.addEventListener = (name, cb) => { if (name === 'munea:auth-state') authHandlers.push(cb); };
      window.MUNEA_BRAIN_BASE = 'https://brain.test';
      window.MuneaAuth = { getAccessToken: async () => 'login' };
      context.fetch = async (url, options) => {
        if (/push\/devices$/.test(url)) sent.push(JSON.parse(options.body));
        return { ok: true, status: 200, json: async () => ({ ok: true, device: { id: 'device-1' } }) };
      };
    });
    return { win, sent, signIn: () => authHandlers.forEach((cb) => cb({ detail: { status: 'signed-in' } })) };
  }
  const token = { registered: true, token: 'droid:token', environment: 'production', bundleId: 'net.munea.app', appVersion: '9.9.9' };

  // 不該向 Google 要代碼的時候：還沒按資料使用同意、問不到有沒有同意、他沒開通知、系統沒允許
  for (const [why, options] of [['consent pending', { consent: true }], ['consent unknown', { consent: null }],
    ['push off', { settings: false }], ['system said no', { permission: 'denied' }]]) {
    const push = fakePush(token);
    open(push, options);
    await wait(60);
    assert.deepStrictEqual(push.log, [], 'Must not register with Google: ' + why);
  }

  // 該要的時候：帶上頻道名稱
  const push = fakePush(token);
  const app = open(push);
  await wait(60);
  assert.deepStrictEqual(push.log, ['register'], 'Turning notifications on must register this phone');
  assert.strictEqual(push.options.channelName, '緊急聯絡人通知');
  assert.deepStrictEqual([app.sent[0].action, app.sent[0].device.platform, app.sent[0].device.token], ['register', 'android', 'droid:token'], 'The server must know this is an Android phone');

  // 主機推來的事件也要到得了 App（本機提醒的照舊）
  const adapter = app.win.MuneaAndroidNotify;
  const seen = [];
  const handle = await adapter.addListener('notificationOpened', (data) => seen.push(data.deepLink));
  push.listeners.notificationOpened({ deepLink: 'munea://notifications' });
  assert.deepStrictEqual(seen, ['munea://notifications'], 'Tapping a server notification must reach the App');
  await handle.remove();
  assert.strictEqual(push.listeners.notificationOpened, undefined, 'Removing the listener must remove both');
  assert.deepStrictEqual(Object.keys(push.listeners).sort(), ['notificationReceived', 'registrationError', 'remoteToken'], 'notify.js must listen to every push event');

  // 登出：代碼作廢；下一個人馬上登入，要等作廢做完才要新的
  await app.win.MuneaNotify.unregisterBeforeSignOut();
  assert.deepStrictEqual(app.sent[1], { action: 'unregister', id: 'device-1' }, 'The server must forget the phone too');
  app.signIn();
  await wait(60);
  assert.deepStrictEqual(push.log, ['register', 'unregister'], 'The next sign-in must wait until the old token is gone');
  push.release();
  await wait(60);
  assert.deepStrictEqual(push.log, ['register', 'unregister', 'unregistered', 'register'], 'The next person gets a fresh token');

  // 「有登記＝他要收」，跟 iPhone 同一條規則：通知中心關總開關 → 主機拿掉這支手機、代碼作廢；再打開 → 重新登記
  const clicks = {};
  const node = (id) => ({ id, style: {}, dataset: {}, classList: { add() {}, remove() {}, toggle() {} }, setAttribute() {}, appendChild() {}, focus() {},
    querySelector: (selector) => node(selector), querySelectorAll: () => [], addEventListener(name, cb) { if (name === 'click') clicks[this.id || id] = cb; } });
  const row = node('row');
  const doc = { readyState: 'complete', getElementById: (id) => ({ notificationCenterRow: row, safetyRow: { style: {}, parentNode: {} } }[id] || null), querySelector: () => null, querySelectorAll: () => [row],
    addEventListener() {}, createElement: () => node('created'), body: { appendChild() {} } };
  const switching = fakePush(token);
  const phone = open(switching, { doc });
  await wait(60);
  clicks.row();
  await wait(20);
  const flip = () => clicks.notificationSettingsPage({ target: { closest: (selector) => (selector === '[data-notification-setting]' ? { dataset: { notificationSetting: 'pushEnabled' } } : null) } });
  flip();
  await wait(60);
  switching.release();
  await wait(20);
  assert.deepStrictEqual(phone.sent.map((body) => body.action), ['register', 'unregister'], 'Turning notifications off must take this phone off the server');
  flip();
  await wait(60);
  assert.deepStrictEqual(phone.sent.map((body) => body.action), ['register', 'unregister', 'register'], 'Turning notifications back on must register again');
  assert.deepStrictEqual(switching.log, ['register', 'unregister', 'unregistered', 'register'], 'The old token must be gone before asking for a new one');

  // 安裝檔沒帶 Google 設定、或外掛不在：安靜跳過，本機提醒照舊
  const bare = fakePush({ registered: false, reason: 'not_configured' });
  open(bare);
  await wait(60);
  assert.deepStrictEqual(bare.log, ['register']);
  assert.strictEqual(open(undefined).win.MuneaNotify.available(), true, 'Reminders must work without the push plugin');
}

module.exports = (async () => {
  await adapterTests();
  await remotePushTests();
  await notifyJsTests();
  await interruptedPermissionTests();
  console.log('Android notifications (reminders + server push): ALL PASS');
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
  throw error;
});

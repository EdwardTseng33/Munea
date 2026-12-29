#!/usr/bin/env node
'use strict';
// 一通電話從撥號到結帳（2026-12-24）。
//
// 把 app.js 裡真正的撥號、通話控制、語音連線、倒數、收線程式取出來，接上假的總機、假的語音主機
// 與假時鐘整段跑。畫面元件只有空殼。鎖住五件事：
//   A. 撥號→取消→再撥：上一通遲到的計時器與等待，不能動到新的一通
//   B. 上一條語音連線遲到的關閉與訊息，不能動到新的一通
//   C. 通話中重新問到餘額，同一分鐘不能扣兩次
//   D. 主機要求結束時，畫面跟著收，並講得出原因
//   E. 掛斷時的結帳沒送到，之後要補送；換人、登出、超過 24 小時就丟掉
//
// 只有真機能驗的（iPhone 背景、聲音路由）不在這裡。
// 跑法：node scripts/test-call-lifecycle.js（想拿別版 app.js 來跑，就把路徑放在後面）
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const acorn = require('acorn');

const appPath = process.argv[2] || path.join(__dirname, '..', 'web', 'src', 'app.js');
const source = fs.readFileSync(appPath, 'utf8');
const ast = acorn.parse(source, { ecmaVersion: 'latest', sourceType: 'module' });

// 要用真的那一份的名字；其餘沒列到的一律是空殼
const REAL = new Set([
  'connectCall', 'abortCallForStuckAudio', 'completeChatSession', 'CallControl', 'LiveVoice', 'CallTurn',
  'clientReleaseInfo', '_clientReleaseInfoPromise', 'getLiveVoiceUrl', 'CALL_CONTROL_URL_DEFAULT',
  'callConnected', 'callDialing', 'callPreflightPending', 'chatOpened',
  'activeChatSessionId', 'activeChatStartedAt', 'activeChatTurnCount',
  'setCallPreflightPending', 'setCallDialing', 'setCallToggle',
  'showCallStatusCard', 'hideBusyCard', 'releaseBusyCardDefaultCopy',
  '_callTimerInt', '_callSec', '_lowWarned', '_zeroSaid', '_freeWarned', '_lastMinuteWarned', '_brainDegraded',
  'startCallTimer', 'stopCallTimer', 'callBudgetTick', '_callBudget', 'callBudgetNow', 'takeCallBudget', 'raiseCallBudget',
  'POINTS', 'CREDIT_META', 'ptsLeft', 'muneaServerFreeRemainSec', 'muneaAllowance', 'muneaFamilyShare', 'muneaNonNegInt',
  'refreshServerCredits', 'applyServerWalletSummary', '_creditAskSeq', '_creditFromSnap',
  '__muneaPointsOut', '__muneaFreeChatOut', '__muneaFreeChatOut__setCool',
  'endCallByServer', 'endCallDisconnected',
  'CALL_END_NORMAL_REASONS', 'TALK_TODAY_KEY', '_callEndState', 'muneaTodayStamp', 'addTalkTodaySec',
  'callEndHeadline', 'showCallEndCard', 'queueCallEndCard', 'renderCallEndCard', 'hideCallEndCard',
  'planAskUserId', 'currentAuthUserId', 'authState', 'isLoggedIn', 'muneaAuthHeaders',
  'RELEASE_OUTBOX_KEY', 'RELEASE_OUTBOX_MAX_AGE_MS', 'readReleaseOutbox', 'writeReleaseOutbox', 'setupReleaseRetry',
  'ACCOUNT_SCOPE_KEEP_KEYS', 'ACCOUNT_SCOPE_KEEP_PREFIXES', 'ACCOUNT_SCOPE_LAST_USER_KEY', 'ACCOUNT_SCOPE_SIGNED_OUT_MARK',
  'isAccountScopeKeepKey', 'clearAccountScopedLocalData', 'syncAccountScopedCaches',
]);
const declared = node => (node.type === 'FunctionDeclaration' ? [node.id.name]
  : node.type === 'VariableDeclaration' ? node.declarations.map(d => d.id && d.id.name) : []);
const realCode = ast.body.filter(node => declared(node).some(name => REAL.has(name)))
  .map(node => source.slice(node.start, node.end)).join('\n');

// 通話鍵真正的處理程式寫在 init() 裡：照位置取出來，按下去就是使用者按的那一下
function callToggleHandlerSource() {
  const marker = "$('#callToggle').addEventListener('click', () => {";
  let at = source.indexOf(marker);
  while (at >= 0) {
    const from = at + marker.length - '() => {'.length;
    const node = acorn.parseExpressionAt(source, from, { ecmaVersion: 'latest' });
    const text = source.slice(node.start, node.end);
    if (text.includes("completeChatSession('user_cancelled')")) return text;
    at = source.indexOf(marker, at + 1);
  }
  throw new Error('找不到通話鍵的處理程式');
}
const callToggleSource = callToggleHandlerSource();

const realImmediate = setImmediate;
const settle = async () => { for (let i = 0; i < 4; i += 1) await new Promise(resolve => realImmediate(resolve)); };

function shell() {   // 空殼：怎麼叫、怎麼取都不出錯
  return new Proxy(function () {}, {
    get(target, key) {
      if (key === 'then') return undefined;
      if (key === Symbol.toPrimitive) return () => 0;
      if (!(key in target)) target[key] = shell();
      return target[key];
    },
    apply: () => shell(),
    construct: () => shell(),
  });
}

function world({ user = 'user-a', balance = 100, free = false, storage = null, startAt = Date.UTC(2026, 11, 24, 2, 0, 0) } = {}) {
  // ── 假時鐘 ──
  let now = startAt;
  let timerId = 1;
  const timers = new Map();
  const addTimer = (fn, ms, every) => { const id = timerId++; timers.set(id, { fn, at: now + Math.max(0, Number(ms) || 0), every }); return id; };
  const setTimeoutFake = (fn, ms) => addTimer(fn, ms, 0);
  const clearFake = id => { timers.delete(id); };
  const sleep = ms => new Promise(resolve => setTimeoutFake(resolve, ms));
  class FakeDate extends Date {
    constructor(...args) { if (args.length) super(...args); else super(now); }
    static now() { return now; }
  }
  async function advance(ms) {
    const until = now + ms;
    for (;;) {
      await settle();
      let next = null;
      timers.forEach((timer, id) => { if (timer.at <= until && (!next || timer.at < next.timer.at)) next = { id, timer }; });
      if (!next) break;
      now = next.timer.at;
      if (next.timer.every) next.timer.at = now + next.timer.every; else timers.delete(next.id);
      next.timer.fn();
    }
    now = until;
    await settle();
  }

  // ── 假總機＋假帳本：扣款規則照 supabase/sql/010：接通扣第 1 分鐘，之後每次心跳補扣到目前這一分鐘 ──
  const server = {
    balance, calls: new Map(), requests: [], sockets: [], accountDelay: 40, tokenDelay: 40, closeDelay: 20,
    voiceReady: true, goesActive: true, uplinkOk: true,
    queued: false, offline: false, releaseStatus: 200, releaseAnswer: null, heartbeatAnswer: null, heartbeatDelay: 40,
  };
  let callNo = 0;
  const bill = call => {
    if (call.state !== 'active') return true;
    const target = Math.max(1, Math.ceil((now - call.activeAt) / 60000));
    while (call.billed < target) { if (server.balance < 1) return false; server.balance -= 1; call.billed += 1; }
    return true;
  };
  const activate = call => {
    if (!call || call.state !== 'connecting' || !server.goesActive) return;
    call.state = 'active'; call.activeAt = now; bill(call);
  };
  const reply = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body });
  async function fetchFake(url, options = {}) {
    const token = String((options.headers && options.headers.Authorization) || '').replace('Bearer token-', '');
    const route = String(url).replace(/^https:\/\/[^/]+/, '');
    const body = options.body ? JSON.parse(options.body) : null;
    server.requests.push({ at: now, route, uid: token, body });
    const offline = server.offline;
    await new Promise((resolve, reject) => {
      const kind = route.split('/')[4] || 'call';
      setTimeoutFake(() => (offline ? reject(new TypeError('Failed to fetch')) : resolve()),
        kind === 'token' ? server.tokenDelay : kind === 'heartbeat' ? server.heartbeatDelay : 40);
    });
    if (!token) return reply(401, {});
    if (route === '/v1/calls') {
      if (server.queued) return reply(200, { status: 'queued', call_id: 'waiting', queue: { position: 2, depth: 2 } });
      const call = { id: 'call-' + (++callNo), uid: token, state: 'connecting', billed: 0, activeAt: 0 };
      server.calls.set(call.id, call);
      return reply(200, {
        status: 'connect', call_id: call.id, lease_version: 1, call_token: 'ticket-' + call.id, call_protocol: 3,
        voice: { url: 'wss://voice.invalid/' + call.id }, worker: { url: 'phone://on-device-face' },
      });
    }
    const call = server.calls.get(route.split('/')[3]);
    const kind = route.split('/')[4];
    if (kind === 'token') return reply(200, { status: 'connect', call_id: call.id, lease_version: 1, call_token: 'again-' + call.id, voice: { url: 'wss://voice.invalid/' + call.id }, worker: { url: 'phone://on-device-face' } });
    if (kind === 'heartbeat') {
      if (server.heartbeatAnswer) return reply(200, server.heartbeatAnswer);
      if (call.state === 'ended') return reply(200, { ok: false, reason: 'stale_lease', should_end: true });
      if (!bill(call)) return reply(200, { ok: false, reason: 'insufficient_credits', should_end: true });
      return reply(200, { ok: true, state: call.state, should_end: false, billed_credits: call.billed });
    }
    if (kind === 'release') {
      if (server.releaseStatus !== 200) return reply(server.releaseStatus, { detail: 'busy' });
      if (server.releaseAnswer) return reply(200, server.releaseAnswer);
      if (call && call.state === 'ended') return reply(200, { ok: true, state: 'ended', idempotent: true });
      if (call) { bill(call); call.state = 'ended'; }
      return reply(200, { ok: true, state: 'ended', idempotent: false, billed_credits: call ? call.billed : 0 });
    }
    return reply(200, { ok: true });
  }

  // ── 假語音連線：關閉通知照真的瀏覽器一樣「晚一點才到」 ──
  class FakeSocket {
    constructor(url, protocols) {
      this.url = url; this.protocols = protocols; this.readyState = 0; this.sent = [];
      this.call = server.calls.get((/voice\.invalid\/([^?]+)/.exec(url) || [])[1]);
      server.sockets.push(this);
      setTimeoutFake(() => { if (this.readyState !== 0) return; this.readyState = 1; this.onopen && this.onopen(); }, 100);
      setTimeoutFake(() => { if (server.voiceReady) this.push({ type: 'service_identity', callProtocol: 3, voiceProtocol: 'v' }); }, 250);
      setTimeoutFake(() => { if (server.voiceReady) { this.push({ type: 'ready', uplinkAck: true }); activate(this.call); } }, 300);
      setTimeoutFake(() => { if (server.voiceReady && server.uplinkOk) this.push({ type: 'uplink_ok' }); }, 600);
    }
    push(message) { if (this.readyState === 1) this.deliver(message); }
    deliver(message) { if (this.onmessage) this.onmessage({ data: JSON.stringify(message) }); }
    // 跟真瀏覽器一樣：送出的先算進積壓，真的離開手機才扣掉。stuck＝還卡在手機裡的量
    send(raw) { this.sent.push(raw); this.stuck = (this.stuck || 0) + (raw.byteLength || raw.length || 0); }
    get bufferedAmount() { return Math.round(this.stuck || 0); }
    close() {
      if (this.readyState >= 2) return;
      this.readyState = 2;
      setTimeoutFake(() => this.dropped(1005), server.closeDelay);
    }
    dropped(code) { this.readyState = 3; if (this.onclose) this.onclose({ code, reason: '', wasClean: true }); }
  }

  // ── 空殼畫面與手機儲存 ──
  const elements = new Map();
  const element = id => {
    if (!elements.has(id)) {
      const classes = new Set();
      elements.set(id, {
        id, dataset: {}, style: {}, hidden: true, textContent: '',
        classList: { add: c => classes.add(c), remove: c => classes.delete(c), contains: c => classes.has(c), toggle: (c, on) => { if (on === undefined ? !classes.has(c) : on) classes.add(c); else classes.delete(c); } },
        setAttribute() {}, removeAttribute() {}, hasAttribute: () => false, addEventListener() {}, querySelector: () => null, remove() {},
      });
    }
    return elements.get(id);
  };
  const stored = storage || new Map([['munea.consent.crossborder', '1'], ['munea.interestsAsked', '1']]);
  const localStorage = {
    getItem: key => (stored.has(key) ? stored.get(key) : null),
    setItem: (key, value) => { stored.set(key, String(value)); },
    removeItem: key => { stored.delete(key); },
    key: index => [...stored.keys()][index] || null,
    get length() { return stored.size; },
  };
  const listeners = {};
  const on = (name, fn) => { (listeners[name] = listeners[name] || []).push(fn); };
  const fire = async (name, event = {}) => { (listeners[name] || []).forEach(fn => fn(event)); await settle(); };
  const auth = { status: user ? 'signed-in' : 'guest', userId: user || null, event: user ? 'SIGNED_IN' : 'INITIAL' };
  const log = { ends: [], popups: 0, upsells: 0, greets: 0, tracks: [], mics: [] };

  let run;
  const window = {
    addEventListener: on,
    localStorage, sessionStorage: null,
    MuneaVersion: { current: '9.9.9', callProtocol: 3, voiceProtocol: 'v' },
    MuneaAuth: {
      state: () => ({ ...auth }),
      getAccessToken: async () => (auth.userId ? 'token-' + auth.userId : null),
      recoverRejectedSession: async () => null,
    },
    MMPLAN: { isFree: () => free, get: () => (free ? 'free' : 'plus'), chatTick() {}, chatRemainSec: () => run('muneaServerFreeRemainSec()') },
  };
  const base = {
    window, localStorage,
    document: { visibilityState: 'visible', addEventListener: on, getElementById: element, querySelector: () => null, querySelectorAll: () => [] },
    $: selector => (selector[0] === '#' ? element(selector.slice(1)) : null),
    $$: () => [],
    setTimeout: setTimeoutFake, clearTimeout: clearFake, clearInterval: clearFake,
    setInterval: (fn, ms) => addTimer(fn, ms, ms),
    Date: FakeDate, performance: { now: () => now - startAt }, fetch: fetchFake, WebSocket: FakeSocket,
    navigator: {}, console: { log() {}, warn() {}, error() {} },
    muneaT: key => key, muneaLocale: () => 'zh-TW',
    muneaRendererCopy: () => ({ callStatus: state => ({ title: state, note: '', action: 'dismiss', button: 'ok' }) }),
    requireLogin: () => Boolean(auth.userId), hasDataConsent: () => true, waitForAccountBootstrap: async () => true,
    usesDevelopmentDirectCall: () => false, isDeveloperBypassAllowed: () => false, isGatewayDeveloperProfile: () => false,
    devShortcutsAllowed: () => false, developerConfig: () => ({}), devAvatarKey: () => '',
    getAvatarUrl: () => '', faceSameLineOn: () => false, faceEngine: () => 'none', remoteFaceEnabled: () => false,
    storageGet: key => localStorage.getItem(key), currentChar: 'default', loadInterests: () => [],
    secureRandomHex: () => 'x' + (timerId += 1), makeSessionId: kind => kind + '-' + (timerId += 1),
    syncAccountBootstrap: async () => { await sleep(server.accountDelay); return { ok: true }; },
    brainPost: async route => {
      if (route !== '/credits/balance') return null;
      const offline = server.offline;
      await sleep(40);
      if (offline) return null;
      return { walletSummary: { total: server.balance, includedMonthly: server.balance, purchased: 0 }, allowance: free ? { mode: 'free_once', remaining: server.balance } : null };
    },
    Avatar: { start: async () => true, stop() {}, _diagNote() {}, showLiveFrame() {}, finish() {}, reset() {}, on: false },
    voiceCallEnd: (outcome, reason) => { log.ends.push({ outcome, reason }); },
    trackProductEvent: (name, props) => { log.tracks.push({ name, props }); return Promise.resolve(null); },
    speechActive: () => false,
    __muneaShowPointsPopup: () => { log.popups += 1; },
    muneaFreeUpsell: () => { log.upsells += 1; },
  };
  const env = new Proxy(base, {
    has: (target, key) => typeof key === 'string' && (key in target || !(key in globalThis)),
    get: (target, key) => { if (key === Symbol.unscopables) return undefined; if (!(key in target)) target[key] = shell(); return target[key]; },
  });
  run = new Function('env', `with (env) { return (function () {\n${realCode}\nreturn code => eval(code); })(); }`)(env);

  // 麥克風與聲音引擎換成看得到有沒有被關掉的假貨；連線的建立、收訊息、關閉、收線都走真的那一份
  const voice = run('LiveVoice');
  Object.assign(voice, {
    prime() { if (!this.mic) { const track = { live: true, stop() { this.live = false; } }; log.mics.push(track); this.mic = { getTracks: () => [track], getAudioTracks: () => [track] }; } return true; },
    ensureAudioClock: async () => ({ ok: true }), prepareRelay: async () => {}, prepareOpeningAudioPath: async () => ({}),
    _setupMicPipeline: async () => ({ ok: true }), _setMicOpen(open) { this.micOpen = open; }, _resumeAudio() {}, _requestFaceDirect() {},
    _beginOpeningCapture() {}, _drainOpeningMicCapture: () => ({ frames: [] }), _armUplinkWatch() {}, _armDeadLineWatch() {},
    _bindAudioDeviceWatch() {}, _unbindAudioDeviceWatch() {}, _toListening() {}, _resetAssistantAudioGate() {}, _resetBargeInDetector() {},
    greet() { log.greets += 1; },
  });
  const press = run(`(${callToggleSource})`);

  return {
    server, log, voice, run, advance, fire, localStorage, stored, auth, press,
    now: () => now,
    dial: async () => { press(); await settle(); },
    inCall: () => run('callConnected') === true,
    dialing: () => run('callDialing || callPreflightPending') === true,
    card: () => { const card = element('busyCard'); return card.hidden ? '' : element('busyCardTitle').textContent; },
    releases: () => server.requests.filter(r => /\/release$/.test(r.route)),
    placed: () => server.requests.filter(r => r.route === '/v1/calls'),
    outbox: () => { const raw = [...stored.entries()].find(([key]) => /release/i.test(key)); return raw ? JSON.parse(raw[1]) : []; },
  };
}

const failures = [];
let passed = 0;
async function test(name, body) {
  try { await body(); passed += 1; console.log('PASS ' + name); }
  catch (error) { failures.push(name); console.log('FAIL ' + name + '\n     ' + String(error && error.message || error).split('\n')[0]); }
}
// 目前這通要活著：畫面在通話中、連線是通的、麥克風沒被關
function alive(w, message) {
  assert(w.inCall(), message + '：畫面不在通話中（' + (w.card() || '沒有卡片') + '）');
  assert(w.voice.on && w.voice.ws && w.voice.ws.readyState === 1, message + '：語音連線被關掉');
  assert(w.log.mics[w.log.mics.length - 1].live, message + '：麥克風被關掉');
}

(async () => {
  await test('（基準）正常一通：接通、講話、掛斷、結帳', async () => {
    const w = world();
    await w.dial(); await w.advance(3000);
    alive(w, '正常撥號');
    await w.advance(90000);
    alive(w, '講到 1 分半');
    await w.dial(); await w.advance(1000);
    assert.strictEqual(w.inCall(), false);
    assert.strictEqual(w.releases().length, 1);
    assert.strictEqual(w.card(), '', '正常掛斷不該跳任何卡片');
    assert.strictEqual(w.server.balance, 98);
  });

  // ── A ──
  await test('A1 撥號→取消→再撥：第一通的 30 秒計時器不能掛掉第二通', async () => {
    const w = world();
    w.server.voiceReady = false;
    await w.dial(); await w.advance(3000);
    assert(w.dialing(), '第一通應該還在撥號');
    await w.dial(); assert(!w.dialing(), '第一通已取消');
    w.server.voiceReady = true;
    await w.advance(2000);
    await w.dial(); await w.advance(3000);
    alive(w, '第二通接通');
    await w.advance(40000);
    alive(w, '第二通講過第一通的 30 秒關卡');
    assert.strictEqual(w.card(), '');
  });

  await test('A2 第一通還在等接通就取消：它的失敗收尾不能掛掉第二通', async () => {
    const w = world();
    w.server.goesActive = false;
    await w.dial(); await w.advance(2000);
    assert(w.dialing());
    await w.dial();
    w.server.goesActive = true;
    await w.dial(); await w.advance(5000);
    alive(w, '第二通');
    assert.strictEqual(w.card(), '');
  });

  await test('A3 第一通停在等上行證明就取消：6 秒計時器不能掛掉第二通', async () => {
    const w = world();
    w.server.uplinkOk = false;
    await w.dial(); await w.advance(2500);
    assert(w.dialing());
    await w.dial();
    w.server.uplinkOk = true;
    await w.advance(300);
    await w.dial(); await w.advance(10000);
    alive(w, '第二通');
    assert.strictEqual(w.card(), '');
  });

  await test('A4 帳號確認還沒回來就取消再撥：只有第二通向總機叫號，而且接得通', async () => {
    const w = world();
    w.server.accountDelay = 2000;
    await w.dial(); await w.advance(500);
    await w.dial();
    w.server.accountDelay = 40;
    await w.dial(); await w.advance(8000);
    alive(w, '第二通');
    assert.strictEqual(w.placed().length, 1, '取消掉的那通不該再向總機叫號');
  });

  await test('A5 等家人傳話時取消：不能又自己撥出去', async () => {
    const w = world();
    w.voice.prepareRelay = () => new Promise(() => {});
    await w.dial(); await w.advance(500);
    assert(w.dialing());
    await w.dial(); await w.advance(8000);
    assert.strictEqual(w.placed().length, 0, '取消後還是向總機叫號了');
    assert(!w.inCall() && !w.dialing());
  });

  await test('A6 斷線重接途中掛斷：不能又把麥克風與連線打開', async () => {
    const w = world();
    await w.dial(); await w.advance(3000);
    w.server.tokenDelay = 1500;
    w.voice.ws.dropped(1006);
    await w.advance(1000);
    await w.dial();
    assert(!w.inCall());
    const sockets = w.server.sockets.length;
    await w.advance(5000);
    assert.strictEqual(w.server.sockets.length, sockets, '掛斷後又連了一次語音');
    assert(w.log.mics.every(track => !track.live), '掛斷後麥克風又被打開');
    assert.strictEqual(w.run('CallControl.active'), null, '上一通的通話票又寫了回來');
  });

  await test('A7 排隊中取消又再撥：上一通不能再回來叫號', async () => {
    const w = world();
    w.server.queued = true;
    await w.dial(); await w.advance(1000);
    await w.dial();
    w.server.queued = false;
    await w.dial(); await w.advance(6000);
    alive(w, '第二通');
    assert.strictEqual(w.placed().length, 2, '第一通取消後又叫了一次號');
  });

  // ── 連線網址 ──
  await test('F1 稱呼、所在地、通話憑證不放在網址（網址會留在雲端的連線記錄）', async () => {
    const w = world();
    w.localStorage.setItem('munea.personProfile', JSON.stringify({ nick: '王媽媽', city: '台南市', birth: '1950-01-01' }));
    await w.dial(); await w.advance(3000);
    alive(w, '這一通');
    const { url, protocols } = w.voice.ws;
    assert(!url.includes('?'), '網址還帶著參數');
    assert.strictEqual(protocols[0], 'munea.v1');
    assert(/^[A-Za-z0-9_-]+$/.test(protocols[1]), '連線標頭只能用這些字，瀏覽器才收');
    const params = new URLSearchParams(Buffer.from(protocols[1], 'base64url').toString('utf8'));
    assert.strictEqual(params.get('user'), '王媽媽');
    assert.strictEqual(params.get('loc'), '台南市');
    assert(params.get('token'), '通話憑證要照樣送到');
    assert(!params.has('age'), '主機用不到年齡，就不送');
  });

  // ── B ──
  await test('B1 舊連線的關閉通知晚到：新的一通照常', async () => {
    const w = world();
    w.server.closeDelay = 4000;
    await w.dial(); await w.advance(3000);
    alive(w, '第一通');
    await w.dial(); await w.advance(500);
    await w.dial(); await w.advance(2500);
    alive(w, '第二通');
    const socket = w.voice.ws;
    await w.advance(5000);
    assert.strictEqual(w.voice.ws, socket, '第二通的連線被換掉');
    alive(w, '舊連線的關閉通知到了之後');
  });

  await test('B2 舊連線的訊息晚到：不能算成新的一通已經聽得到', async () => {
    const w = world();
    await w.dial(); await w.advance(3000);
    const old = w.voice.ws;
    await w.dial(); await w.advance(500);
    w.server.uplinkOk = false;
    await w.dial(); await w.advance(2000);
    assert(w.dialing(), '第二通還在等上行證明');
    old.deliver({ type: 'uplink_ok' });
    await settle();
    assert.strictEqual(w.inCall(), false, '舊連線的訊息讓第二通假裝接通了');
  });

  await test('B3 目前這條連線真的斷了：照舊自動重接', async () => {
    const w = world();
    await w.dial(); await w.advance(3000);
    const first = w.voice.ws;
    first.dropped(1006);
    await w.advance(3000);
    assert.notStrictEqual(w.voice.ws, first);
    alive(w, '重接之後');
  });

  // 照收音程式的節奏一直送（每 50 毫秒 1366 位元組，每秒約 27 KB）。rate(第幾秒) 回那時每秒送得出去幾個位元組
  async function talk(w, seconds, rate) {
    for (let ms = 0; ms < seconds * 1000; ms += 50) {
      const ws = w.voice.ws;
      if (ws) {
        ws.stuck = Math.max(0, (ws.stuck || 0) - rate(ms / 1000) / 20);
        w.voice._sendMicBuffer(new ArrayBuffer(1366));
        assert.strictEqual(w.voice.ws, ws, '送到一半線就不見，後面的程式會踩空');
      }
      await w.advance(50);
    }
  }
  const FAST = () => 1e6, DEAD = () => 0;
  await test('B4 線兩頭都死、沒有任何斷線通知：15 秒送不出去就自己重接', async () => {
    const w = world();
    await w.dial(); await w.advance(3000);
    const first = w.voice.ws;
    await talk(w, 5, FAST); await talk(w, 14, DEAD);
    assert.strictEqual(w.voice.ws, first, '還不到 15 秒就重接');
    await talk(w, 2, DEAD); await w.advance(3000);
    assert.notStrictEqual(w.voice.ws, first, '線死了卻沒發現');
    alive(w, '重接之後');
    const second = w.voice.ws;
    await talk(w, 20, FAST);
    assert.strictEqual(w.voice.ws, second, '接回來之後又被切');
  });
  await test('B4 線從第一包就死：一樣 15 秒重接', async () => {
    const w = world();
    await w.dial(); await w.advance(1000);
    const first = w.voice.ws; first.stuck = 5000;
    await talk(w, 17, DEAD); await w.advance(3000);
    assert.notStrictEqual(w.voice.ws, first, '線死了卻沒發現');
  });
  await test('B5 只是塞住或很慢：不能重接，不然他剛講的那句就不見了', async () => {
    const w = world();
    await w.dial(); await w.advance(3000);
    const first = w.voice.ws;
    await talk(w, 13, DEAD); await talk(w, 5, FAST);       // 塞 13 秒後一次通了
    await talk(w, 40, () => 12000);                        // 一直有在送，只是比講的慢，越積越多
    await talk(w, 5, FAST);
    await talk(w, 9, DEAD); await w.advance(8000); await talk(w, 9, DEAD);   // 中間她在講話、手機沒在送
    assert.strictEqual(w.voice.ws, first, '訊號差就被切掉重接');
    alive(w, '塞過之後');
  });
  await test('B5 中途送文字（插話、工具結果）：很慢的線不能誤切，死掉的線照樣 15 秒重接', async () => {
    const w = world();
    await w.dial(); await w.advance(3000);
    const first = w.voice.ws;
    for (let i = 0; i < 15; i++) { first.send('字'.repeat(1000)); await talk(w, 2, () => 400); }
    assert.strictEqual(w.voice.ws, first, '文字積在裡面，慢線就被切掉');
    for (let i = 0; i < 9; i++) { first.send('字'.repeat(1000)); await talk(w, 2, DEAD); }
    await w.advance(3000);
    assert.notStrictEqual(w.voice.ws, first, '線死了，文字一送就又重新算');
  });
  await test('B6 好好的電話講再久都不能自己重接', async () => {
    const w = world();
    await w.dial(); await w.advance(3000);
    const first = w.voice.ws;
    await talk(w, 60, FAST);
    assert.strictEqual(w.voice.ws, first, '線沒問題卻被切掉');
    alive(w, '講了一分鐘');
  });

  await test('A8 撥號失敗、結帳還沒回來就取消並再撥：舊的收尾不能收掉新的一通', async () => {
    const w = world();
    const control = w.run('CallControl');
    const acquire = control.acquire;
    let asked = 0;
    control.acquire = async function (character) {
      const lease = await acquire.call(this, character);
      return (asked += 1) === 1 ? { call_id: lease.call_id } : lease;   // 第一次總機少給語音位址
    };
    await w.dial();
    for (let i = 0; i < 500 && !w.releases().length; i += 1) await w.advance(2);
    assert.strictEqual(w.releases().length, 1, '第一通應該正在收尾');
    await w.dial(); await w.dial();
    await w.advance(4000);
    assert.strictEqual(w.card(), '', '第二通不能跳出上一通的忙線卡');
    alive(w, '第二通接通');
  });

  // ── C ──
  for (const free of [false, true]) {
    await test(`C1 ${free ? '免費' : '付費'}：5 分鐘講到 2 分半時重新問餘額，要講滿 5 分鐘才收`, async () => {
      const w = world({ balance: 5, free });
      await w.dial(); await w.advance(1500);
      alive(w, '接通');
      const connectedAt = w.now();
      await w.advance(150000);
      assert.strictEqual(w.server.balance, 2, '主機這時已經先扣掉 3 分鐘');
      await w.run('refreshServerCredits()').constructor;
      await w.advance(1000);
      alive(w, '問完餘額');
      await w.advance(125000);
      alive(w, '講到 4 分 36 秒');
      assert.strictEqual(w.log.popups + w.log.upsells, 0, '還有分鐘就跳了用完');
      await w.advance(40000);
      assert.strictEqual(w.inCall(), false, '5 分鐘用完要收');
      assert.strictEqual(free ? w.log.upsells : w.log.popups, 1, '用完只提示一次');
      const last = w.log.ends[w.log.ends.length - 1];
      assert.strictEqual(last.reason, free ? 'free_signup_trial_exhausted' : 'out_of_points');
      assert(w.now() - connectedAt >= 300000);
    });
  }

  await test('C2 掛斷後換成主機的新餘額；新餘額還沒到之前，結束卡也不多扣', async () => {
    const w = world({ balance: 30 });
    w.run('muneaT = (key, _fallback, values) => key + JSON.stringify(values || {})');
    await w.dial(); await w.advance(1500);
    await w.advance(150000);
    w.run('refreshServerCredits()'); await w.advance(1000);
    assert.strictEqual(w.run('POINTS.serverRemaining'), 27);
    w.server.offline = true;
    await w.dial(); await w.advance(5);
    assert.match(w.run('callEndHeadline(_callEndState)') || '', /"27"/, '30 分鐘講了 3 分鐘，結束卡要寫剩 27');
    w.server.offline = false;
    w.run('refreshServerCredits()'); await w.advance(1000);
    assert.strictEqual(w.run('ptsLeft()'), 27);
    w.server.balance = 12;
    await w.dial(); await w.advance(3000);
    assert.strictEqual(w.run('ptsLeft()'), 12, '下一通要用主機的新餘額');
  });

  for (const free of [false, true]) {
    await test(`C3 通話中有分鐘進帳（${free ? '免費' : '付費'}）：這通要算進去，用完的時間也要對`, async () => {
      const w = world({ balance: 2, free });
      await w.dial(); await w.advance(1500);
      w.server.balance += 3;
      w.run('refreshServerCredits()'); await w.advance(1000);
      await w.advance(130000);
      alive(w, '原本的 2 分鐘講完、進帳的 3 分鐘還在');
      assert.strictEqual(w.log.popups + w.log.upsells, 0, '還有分鐘，不能說用完');
      w.run('refreshServerCredits()'); await w.advance(1000);
      await w.advance(140000);
      alive(w, '再問一次餘額，不能把扣過的當成又進帳或又扣一次');
      await w.advance(40000);
      assert.strictEqual(w.inCall(), false, '5 分鐘講完要收線');
      assert.strictEqual(free ? w.log.upsells : w.log.popups, 1, '用完只提示一次');
      assert.strictEqual(w.server.balance, 0);
    });
  }

  await test('C4 撥號途中（席位已拿到、還沒接通）進帳：接通後算進去，不多算一分鐘', async () => {
    const w = world({ balance: 2 });
    w.server.voiceReady = false;
    await w.dial(); await w.advance(400);
    assert(w.dialing() && w.placed().length === 1, '應該停在撥號中');
    w.server.balance += 3;
    w.run('refreshServerCredits()'); await w.advance(200);
    assert.strictEqual(w.run('_callBudget.points'), 5);
  });

  // ── D ──
  await test('D1 主機說分鐘用完：畫面收掉、跳「分鐘用完」，只跳一次', async () => {
    const w = world();
    await w.dial(); await w.advance(3000);
    w.server.heartbeatAnswer = { ok: false, reason: 'insufficient_credits', should_end: true };
    await w.advance(16000);
    assert.strictEqual(w.voice.on, false, '聲音要停');
    assert.strictEqual(w.inCall(), false, '畫面還停在通話中');
    assert.strictEqual(w.log.popups, 1);
    await w.advance(40000);
    assert.strictEqual(w.log.popups, 1);
  });

  await test('D2 免費的人分鐘用完：走免費那一條，不叫他按沒有的加值鍵', async () => {
    const w = world({ free: true });
    await w.dial(); await w.advance(3000);
    w.server.heartbeatAnswer = { ok: false, reason: 'insufficient_credits', should_end: true };
    await w.advance(16000);
    assert.strictEqual(w.inCall(), false, '畫面還停在通話中');
    assert.deepStrictEqual([w.log.upsells, w.log.popups], [1, 0]);
  });

  await test('D3 其他原因：畫面收掉、跳斷線卡，席位有還', async () => {
    const w = world();
    await w.dial(); await w.advance(3000);
    w.server.heartbeatAnswer = { ok: false, reason: 'stale_lease', should_end: true };
    await w.advance(16000);
    assert.strictEqual(w.inCall(), false, '畫面還停在通話中');
    assert.strictEqual(w.card(), 'disconnected');
    assert.strictEqual(w.releases().length, 1);
  });

  await test('D4 掛斷後才回來的心跳答案：不跳斷線卡，也不收掉下一通', async () => {
    const w = world();
    await w.dial(); await w.advance(3000);
    w.server.heartbeatDelay = 6000;
    await w.advance(13500);   // 心跳送出去了，還沒回
    await w.dial(); await w.advance(500);
    w.server.heartbeatDelay = 40;
    await w.dial(); await w.advance(3000);
    alive(w, '第二通');
    await w.advance(8000);
    alive(w, '上一通的心跳答案回來之後');
    assert.strictEqual(w.card(), '');
  });

  // ── E ──
  const hangUpOffline = async options => {
    const w = world(options);
    w.run('setupReleaseRetry()');
    await w.dial(); await w.advance(3000);
    w.server.offline = true;
    await w.dial(); await w.advance(1000);
    assert.strictEqual(w.releases().length, 1);
    assert.strictEqual(w.server.calls.get('call-1').state, 'active', '總機還沒收到');
    return w;
  };

  await test('E1 掛斷時斷網：記下來（只有結帳欄位），網路恢復就補送，送到就清掉', async () => {
    const w = await hangUpOffline();
    assert.strictEqual(w.outbox().length, 1, '沒送到的結帳要記下來');
    assert.deepStrictEqual(Object.keys(w.outbox()[0]).sort(), ['at', 'call_id', 'event_id', 'lease_version', 'reason', 'uid']);
    w.server.offline = false;
    await w.fire('online'); await w.advance(1000);
    const [first, second, ...rest] = w.releases();
    assert(second, '網路恢復要補送');
    assert.deepStrictEqual(second.body, first.body, '補送的內容要跟第一次一樣，總機才認得是同一筆');
    assert.strictEqual(second.uid, 'user-a');
    assert.strictEqual(w.server.calls.get('call-1').state, 'ended');
    assert.strictEqual(w.outbox().length, 0);
    await w.fire('online'); await w.advance(1000);
    assert.strictEqual(rest.length, 0);
    assert.strictEqual(w.releases().length, 2, '送到了就不再送');
  });

  await test('E2 總機忙線（503）：回前景補送，還是忙就繼續留著', async () => {
    const w = world();
    w.run('setupReleaseRetry()');
    await w.dial(); await w.advance(3000);
    w.server.releaseStatus = 503;
    await w.dial(); await w.advance(8000);
    await w.fire('visibilitychange'); await w.advance(1000);
    assert.strictEqual(w.releases().length, 2, '回前景要補送');
    assert.strictEqual(w.outbox().length, 1, '還沒收下就要留著');
    w.server.releaseStatus = 200;
    await w.fire('visibilitychange'); await w.advance(1000);
    assert.strictEqual(w.outbox().length, 0);
  });

  await test('E3 App 被關掉再打開：讀出同一個人的登入後補送', async () => {
    const before = await hangUpOffline();
    const w = world({ user: '', storage: before.stored, startAt: before.now() + 3600000 });
    w.run('setupReleaseRetry()'); await w.advance(1000);
    assert.strictEqual(w.releases().length, 0, '還沒登入不能送');
    assert.strictEqual(w.outbox().length, 1, '還在讀登入，不能先丟掉');
    Object.assign(w.auth, { status: 'signed-in', userId: 'user-a', event: 'SIGNED_IN' });
    await w.fire('munea:auth-state', { detail: { status: 'signed-in' } }); await w.advance(1000);
    assert.strictEqual(w.releases().length, 1);
    assert.strictEqual(w.outbox().length, 0);
  });

  await test('E4 撥下一通前先補送上一通，再向總機叫號', async () => {
    const w = await hangUpOffline();
    w.server.offline = false;
    await w.advance(8000);
    await w.dial(); await w.advance(3000);
    alive(w, '下一通');
    const routes = w.server.requests.map(r => r.route);
    assert(routes.lastIndexOf('/v1/calls/call-1/release') < routes.lastIndexOf('/v1/calls'), '要先結上一通的帳');
    assert.strictEqual(w.releases().length, 2);
  });

  await test('E5 補送卡住不能害下一通打不出去', async () => {
    const w = await hangUpOffline();
    w.server.offline = false;
    await w.advance(8000);
    w.run('CallControl')._postRelease = () => new Promise(() => {});
    await w.dial(); await w.advance(6000);
    alive(w, '下一通');
  });

  await test('E6 換了帳號：丟掉不送', async () => {
    const w = await hangUpOffline();
    assert.strictEqual(w.outbox().length, 1);
    w.server.offline = false;
    w.auth.userId = 'user-b';
    await w.fire('munea:auth-state', { detail: { status: 'signed-in' } }); await w.advance(1000);
    assert.strictEqual(w.releases().length, 1, '不能拿另一個人的身分去送');
    assert.strictEqual(w.outbox().length, 0);
  });

  await test('E7 登出：跟著本機資料一起清掉', async () => {
    const w = await hangUpOffline();
    assert.strictEqual(w.outbox().length, 1);
    w.stored.set('munea.lastAuthUser', 'user-a');
    Object.assign(w.auth, { status: 'guest', userId: null, event: 'SIGNED_OUT' });
    w.run('syncAccountScopedCaches(authState())');
    assert.strictEqual(w.outbox().length, 0);
  });

  await test('E8 超過 24 小時：丟掉不送', async () => {
    const before = await hangUpOffline();
    assert.strictEqual(before.outbox().length, 1);
    const w = world({ storage: before.stored, startAt: before.now() + 24 * 3600000 + 60000 });
    w.run('setupReleaseRetry()'); await w.advance(1000);
    assert.strictEqual(w.releases().length, 0);
    assert.strictEqual(w.outbox().length, 0);
  });

  await test('E9 總機說這通已經不用結（別的版本、沒這通）：不再留著', async () => {
    const w = world();
    w.run('setupReleaseRetry()');
    await w.dial(); await w.advance(3000);
    w.server.releaseAnswer = { ok: false, reason: 'stale_lease' };
    await w.dial(); await w.advance(1000);
    assert.strictEqual(w.releases().length, 1);
    assert.strictEqual(w.outbox().length, 0);
    await w.fire('online'); await w.advance(1000);
    assert.strictEqual(w.releases().length, 1);
  });

  await test('E10 掛斷馬上再撥：第一次還在路上，不重複送也不拖慢下一通', async () => {
    const w = world();
    w.run('setupReleaseRetry()');
    await w.dial(); await w.advance(3000);
    await w.dial(); await w.dial(); await w.advance(3000);
    alive(w, '下一通');
    assert.strictEqual(w.releases().length, 1);
  });

  console.log(`\n通話流程：${passed} 項通過、${failures.length} 項不過`);
  if (failures.length) process.exit(1);
})().catch(error => { console.error(error); process.exit(1); });

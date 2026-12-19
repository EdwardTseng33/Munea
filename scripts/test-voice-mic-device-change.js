// 通話中換聲音裝置（戴上／拿下藍牙耳機…）時，麥克風要自己接回來的守門（2026-12-19）。
//
// 背景：讀程式發現整個 App 沒有任何地方在看「聲音裝置換了」。開場看門送出第一包就收工、
// 開麥看門只在剛接通時跑一次；通話中途系統把麥克風軌收走，就一路「她聽不到我」到掛斷。
//
// 這支測試分三段：
//   A. voice-audio-clock.js 的 micRecoveryDecision（純判斷：該不該重建、為什麼、被什麼擋下）
//   B. 把 app.js 裡真正的處理抽出來，用假麥克風／假裝置清單／假時鐘跑一遍
//   C. 原始碼守門：真的接上了、掛斷會解除、不記裝置名稱、開場那 2 次額度沒被動到
//
// 真的換耳機只有實機能驗（模擬器沒有藍牙）；這裡全過只代表邏輯照設計走，不代表真機已修好。
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const read = relative => fs.readFileSync(path.join(root, relative), 'utf8');
const Clock = require('../web/src/voice-audio-clock.js');
const app = read('web/src/app.js');

// ── A. 純判斷 ────────────────────────────────────────────────────────────
function sectionA() {
  const decide = Clock.micRecoveryDecision;
  const R = Clock.MIC_RECOVERY;
  const healthy = { callActive: true, trackState: 'live', trackMuted: false, stalled: false, recoveries: 0, lastRecoveryAt: 0, now: 100000 };
  const with_ = extra => Object.assign({}, healthy, extra);

  assert.deepStrictEqual(decide(healthy), { rebuild: false, cause: '', blockedBy: '' },
    'a healthy microphone must never be rebuilt');

  assert.deepStrictEqual(decide(with_({ trackState: 'ended' })), { rebuild: true, cause: 'track_not_live', blockedBy: '' });
  assert.strictEqual(decide(with_({ trackState: 'none' })).cause, 'track_not_live', 'no track at all counts as not live');
  assert.strictEqual(decide(with_({ trackState: undefined })).cause, 'track_not_live');
  assert.deepStrictEqual(decide(with_({ trackMuted: true })), { rebuild: true, cause: 'track_muted', blockedBy: '' });
  assert.deepStrictEqual(decide(with_({ stalled: true })), { rebuild: true, cause: 'no_audio_frames', blockedBy: '' });

  // 沒傳「被靜音／停擺」＝這次不看那兩項（開麥看門與點一下畫面只看軌是不是 live）
  const liveOnly = { callActive: true, trackState: 'live', recoveries: 0, lastRecoveryAt: 0, now: 100000 };
  assert.strictEqual(decide(liveOnly).rebuild, false);
  assert.strictEqual(decide(Object.assign({}, liveOnly, { trackMuted: 'yes' })).rebuild, false, 'only an explicit true counts');

  // 擋下的理由（有原因、但這次不可以動）
  const ended = with_({ trackState: 'ended' });
  assert.deepStrictEqual(decide(Object.assign({}, ended, { callActive: false })), { rebuild: false, cause: 'track_not_live', blockedBy: 'call_not_active' });
  assert.strictEqual(decide(Object.assign({}, ended, { rebuilding: true })).blockedBy, 'rebuild_in_flight');
  assert.strictEqual(decide(Object.assign({}, ended, { hidden: true })).blockedBy, 'page_hidden');
  assert.strictEqual(decide(Object.assign({}, ended, { recoveries: R.maxPerCall })).blockedBy, 'limit_reached');
  assert.strictEqual(decide(Object.assign({}, ended, { recoveries: R.maxPerCall - 1 })).rebuild, true);
  assert.strictEqual(decide(Object.assign({}, ended, { recoveries: 1, lastRecoveryAt: 100000 - (R.minGapMs - 1) })).blockedBy, 'cooldown');
  assert.strictEqual(decide(Object.assign({}, ended, { recoveries: 1, lastRecoveryAt: 100000 - R.minGapMs })).rebuild, true);

  // 使用者親手點了畫面：不受次數與間隔限制，但通話結束、正在重建、畫面不在前面照樣不動
  const tapped = Object.assign({}, ended, { userGesture: true, recoveries: 99, lastRecoveryAt: 99999 });
  assert.strictEqual(decide(tapped).rebuild, true);
  assert.strictEqual(decide(Object.assign({}, tapped, { rebuilding: true })).blockedBy, 'rebuild_in_flight');
  assert.strictEqual(decide(Object.assign({}, tapped, { callActive: false })).blockedBy, 'call_not_active');

  // 亂傳也不能丟例外
  assert.deepStrictEqual(decide(null), { rebuild: false, cause: 'track_not_live', blockedBy: 'call_not_active' });
  assert.strictEqual(decide(ended, { maxPerCall: 0 }).blockedBy, 'limit_reached', 'limits are configurable for tests');

  assert(R.maxPerCall >= 1 && R.maxPerCall <= 5, 'a call must not rebuild the microphone without bound');
  assert(R.minGapMs >= 1000, 'automatic rebuilds must be spaced out');
  assert(R.settleMs >= 500 && R.settleMs <= 2000, 'wait for the route to settle, but not so long the user gives up');
  assert(R.stallMs >= 400 && R.stallMs < R.settleMs,
    'the stall threshold must be shorter than the settle wait, or a pipeline that died at the device change looks alive at the check');
  assert(Object.isFrozen(R));
}

// ── B. app.js 真正的處理（假麥克風＋假裝置清單＋假時鐘）──────────────────────
function slice(startMarker, endMarker) {
  const start = app.indexOf(startMarker);
  assert(start >= 0, `app.js is missing: ${startMarker}`);
  const end = app.indexOf(endMarker, start + startMarker.length);
  assert(end > start, `app.js is missing the end of: ${startMarker}`);
  return app.slice(start, end);
}

const RESUME_BLOCK = slice('  _resumeAudio() {', '  // ── 撥號前確認聲音引擎的時鐘真的在走');
const WAIT_BLOCK = slice('  _audioClockWait(promise, ms) {', '  // 第 1 層的動作');
const MIC_OPEN_BLOCK = slice('  _setMicOpen(open) {', '  _sendMicBuffer(buf) {');
const RECOVERY_BLOCK = slice('  async _rebuildMicPipeline(reason) {', '  // 收音管看門（蟲 b');
const UPLINK_WATCH_BLOCK = slice('  _armUplinkWatch() {', '  // 死線看門');

const PRIVATE_LABEL = '某某的 AirPods Pro';   // 裝置名稱常長這樣：前面是人名
const PRIVATE_DEVICE_ID = 'device-id-9f3c-secret';

const settle = async () => {
  for (let i = 0; i < 6; i++) await new Promise(resolve => setImmediate(resolve));
};

function makeWorld({ module = true, micMuted = false } = {}) {
  const world = {
    micMuted,
    now: 1000000, timers: [], nextTimer: 1, framesFlowing: true,
    gumCalls: 0, gumFail: false, gumGate: null, attached: 0, contextsMade: 0,
    events: [], marks: [], hints: [], deviceListeners: [], chatClicks: [], visibility: 'visible',
    devices: [
      { kind: 'audioinput', label: 'iPhone 麥克風', deviceId: 'default', groupId: 'g0' },
      { kind: 'audioinput', label: PRIVATE_LABEL, deviceId: PRIVATE_DEVICE_ID, groupId: 'g1' },
      { kind: 'audiooutput', label: PRIVATE_LABEL, deviceId: PRIVATE_DEVICE_ID, groupId: 'g1' },
      { kind: 'videoinput', label: '前鏡頭', deviceId: 'cam', groupId: 'g2' },
    ],
  };
  world.makeTrack = () => {
    const track = {
      readyState: 'live', muted: false, stopped: false, _listeners: [],
      addEventListener(name, callback, options) { this._listeners.push({ name, callback, once: !!(options && options.once) }); },
      stop() { this.stopped = true; this.readyState = 'ended'; },   // 規格：自己 stop() 不會發 ended 事件
      fire(name) {
        const due = this._listeners.filter(item => item.name === name);
        this._listeners = this._listeners.filter(item => !(item.name === name && item.once));
        due.forEach(item => item.callback({ type: name }));
      },
      systemEnd() { this.readyState = 'ended'; this.fire('ended'); },
    };
    return track;
  };
  world.makeStream = () => {
    const track = world.makeTrack();
    return { track, getAudioTracks: () => [track], getTracks: () => [track] };
  };
  const fakeSetTimeout = (callback, delay) => {
    const id = world.nextTimer++;
    world.timers.push({ id, at: world.now + Math.max(0, Number(delay) || 0), callback });
    return id;
  };
  const fakeClearTimeout = id => { world.timers = world.timers.filter(timer => timer.id !== id); };
  const fakeDate = { now: () => world.now };
  class FakeAudioContext {
    constructor() { this.state = 'running'; world.contextsMade += 1; }
    resume() { this.state = 'running'; return Promise.resolve(); }
    close() { this.state = 'closed'; return Promise.resolve(); }
  }
  const chat = { addEventListener(name, callback) { if (name === 'click') world.chatClicks.push(callback); } };
  const documentStub = {
    get visibilityState() { return world.visibility; },
    getElementById: id => (id === 'chat' ? chat : null),
  };
  const mediaDevices = {
    addEventListener(name, callback) { if (name === 'devicechange') world.deviceListeners.push(callback); },
    removeEventListener(name, callback) { world.deviceListeners = world.deviceListeners.filter(item => item !== callback); },
    async getUserMedia() {
      world.gumCalls += 1;
      if (world.gumGate) await world.gumGate;
      if (world.gumFail) { const error = new Error('denied'); error.name = 'NotAllowedError'; throw error; }
      return world.makeStream();
    },
    async enumerateDevices() { return world.devices; },
  };
  const build = new Function(
    'window', 'navigator', 'document', 'CallChime', 'voiceCallMark', 'voiceCallFail', 'trackProductEvent',
    'setLocalizedRuntimeHint', 'AudioContext', 'setTimeout', 'clearTimeout', 'Date', 'micMuted',
    `return ({\n${RESUME_BLOCK}\n${WAIT_BLOCK}\n${MIC_OPEN_BLOCK}\n${RECOVERY_BLOCK}\n${UPLINK_WATCH_BLOCK}\n});`,
  );
  const voice = build(
    { MuneaVoiceAudioClock: module ? Clock : undefined },
    { mediaDevices },
    documentStub,
    { _ctx: null },
    (stage, status, details) => world.marks.push({ stage, status, details }),
    (stage, error, details) => world.marks.push({ stage, status: 'fail', error, details }),
    (name, props) => { world.events.push({ name, props }); return Promise.resolve(null); },
    state => world.hints.push(state),
    FakeAudioContext, fakeSetTimeout, fakeClearTimeout, fakeDate, world.micMuted,
  );
  // 真正的 _attachMicProcessor 牽涉整套插話判斷，這裡換成只做跟這次有關的三件事；
  // 「真的那一支有做這三件事」由 C 段的原始碼守門看。
  voice._attachMicProcessor = function attachFake() {
    world.attached += 1;
    this._micSrc = { disconnect() {} };
    this.proc = { disconnect() {} };
    this._micFrameAt = fakeDate.now();
    this._watchMicTrack();
  };
  const first = world.makeStream();
  Object.assign(voice, {
    on: true, ready: true, micOpen: true, ws: { readyState: 1 },
    ac: new FakeAudioContext(), playCtx: new FakeAudioContext(), mic: first,
    _micPackets: 5, _micRebuilds: 0, _micRecoveries: 0, _micRecoverAt: 0, _primeMicPromise: null,
  });
  voice._attachMicProcessor();
  world.attached = 0; world.contextsMade = 0;
  world.voice = voice;
  world.track = () => voice.mic && voice.mic.getAudioTracks()[0];
  world.advance = async ms => {
    const target = world.now + ms;
    while (world.now < target) {
      world.now = Math.min(target, world.now + 50);
      if (world.framesFlowing && voice.proc && voice.on) voice._micFrameAt = world.now;
      const due = world.timers.filter(timer => timer.at <= world.now).sort((a, b) => a.at - b.at);
      world.timers = world.timers.filter(timer => timer.at > world.now);
      for (const timer of due) { timer.callback(); await settle(); }
    }
    await settle();
  };
  world.changeDevice = () => world.deviceListeners.slice().forEach(callback => callback({ type: 'devicechange' }));
  world.tap = () => { const clicks = world.chatClicks.splice(0); clicks.forEach(callback => callback({ type: 'click' })); };
  world.named = name => world.events.filter(item => item.name === name);
  return world;
}

async function sectionB() {
  {
    // 1. 系統把麥克風軌收走（例：拿下藍牙耳機）→ 記一筆、自動重建、新的軌也接著看
    const world = makeWorld();
    const { voice } = world;
    const oldTrack = world.track();
    oldTrack.systemEnd();
    await settle();
    assert.strictEqual(world.gumCalls, 1, 'a track the system ended must be re-acquired automatically');
    assert.strictEqual(world.attached, 1);
    assert.notStrictEqual(world.track(), oldTrack, 'the call must be on a fresh track');
    assert.strictEqual(world.track().readyState, 'live');
    const ended = world.named('voice_mic_track_ended');
    assert.strictEqual(ended.length, 1);
    assert.strictEqual(ended[0].props.willRebuild, true);
    assert.deepStrictEqual(world.named('voice_mic_uplink_rebuilt').map(item => item.props), [{ attempt: 1, reason: 'track_ended' }]);
    assert.strictEqual(voice._micRebuilds, 0, 'a mid-call recovery must not spend the opening watch\'s 2 rebuilds');
    assert.strictEqual(voice._micRecoveries, 1);
    assert.deepStrictEqual(world.hints, [], 'a silent recovery must not rewrite the on-screen status (she may be speaking)');

    // 舊軌之後再發事件：已經不是目前的軌，不理
    oldTrack.fire('ended');
    await settle();
    assert.strictEqual(world.gumCalls, 1);

    // 新的軌過了間隔又被收走 → 再救一次
    await world.advance(Clock.MIC_RECOVERY.minGapMs + 100);
    world.track().systemEnd();
    await settle();
    assert.strictEqual(world.gumCalls, 2, 'the replacement track must be watched too');
    assert.strictEqual(voice._micRecoveries, 2);
  }

  {
    // 2. 掛斷之後才到的事件不可以再把麥克風打開
    const world = makeWorld();
    const track = world.track();
    world.voice.on = false;
    track.systemEnd();
    await settle();
    assert.strictEqual(world.gumCalls, 0, 'a hung-up call must never re-open the microphone');
    assert.strictEqual(world.events.length, 0);
  }

  {
    // 3. 裝置清單變了、但麥克風好好的 → 不動，只記一筆（數量與狀態，沒有名稱）
    const world = makeWorld();
    world.voice._bindAudioDeviceWatch();
    world.voice._bindAudioDeviceWatch();
    assert.strictEqual(world.deviceListeners.length, 1, 'binding twice must not stack listeners');
    world.changeDevice();
    await world.advance(400);
    world.changeDevice();   // 換一次裝置系統常連發好幾個
    await world.advance(Clock.MIC_RECOVERY.settleMs - 100);
    assert.strictEqual(world.named('voice_audio_device_changed').length, 0, 'the check waits for the last change to settle');
    await world.advance(200);
    assert.strictEqual(world.gumCalls, 0, 'a healthy microphone must be left alone on a device change');
    const changed = world.named('voice_audio_device_changed');
    assert.strictEqual(changed.length, 1, 'a burst of change events is one check');
    assert.deepStrictEqual(changed[0].props, {
      trackState: 'live', trackMuted: false, audioState: 'running', playState: 'running',
      sinceFrameMs: 0, micOpen: true, cause: '', blockedBy: '', rebuilt: false, recoveries: 0,
      inputs: 2, outputs: 1,
    });
    const mark = world.marks.find(item => item.stage === 'audio_device_changed');
    assert(mark && mark.status === 'skip', 'the call trace keeps a neutral entry (neither a passed nor a failed stage)');
    const everything = JSON.stringify({ events: world.events, marks: world.marks });
    assert(!everything.includes(PRIVATE_LABEL) && !everything.includes('AirPods') && !everything.includes(PRIVATE_DEVICE_ID),
      'device names and ids are personal data and must never reach diagnostics');
  }

  for (const scenario of [
    { name: 'muted', cause: 'track_muted', arrange: world => { world.track().muted = true; } },
    { name: 'stalled', cause: 'no_audio_frames', arrange: world => { world.framesFlowing = false; } },
    { name: 'ended without an event', cause: 'track_not_live', arrange: world => { world.track().readyState = 'ended'; } },
  ]) {
    // 4. 換裝置之後麥克風壞了（被靜音／收音程式停擺／軌已結束）→ 重建
    const world = makeWorld();
    world.voice._bindAudioDeviceWatch();
    world.voice.ac.state = 'interrupted';
    const replaced = world.track();
    scenario.arrange(world);
    world.changeDevice();
    assert.strictEqual(world.voice.ac.state, 'running', 'the engines are woken up as soon as the device changes');
    await world.advance(Clock.MIC_RECOVERY.settleMs + 50);
    world.framesFlowing = true;
    assert.strictEqual(world.gumCalls, 1, `device change + ${scenario.name} must rebuild the microphone`);
    const changed = world.named('voice_audio_device_changed');
    assert.strictEqual(changed.length, 1);
    assert.strictEqual(changed[0].props.cause, scenario.cause);
    assert.strictEqual(changed[0].props.rebuilt, true);
    assert.strictEqual(changed[0].props.recoveries, 1);
    assert.deepStrictEqual(world.named('voice_mic_uplink_rebuilt').map(item => item.props), [{ attempt: 1, reason: 'device_change' }]);
    assert.strictEqual(world.voice._micRebuilds, 0);
    // 被換掉的舊軌之後才被系統收走：跟目前這通的麥克風無關，不記、不動
    assert.notStrictEqual(world.track(), replaced);
    replaced.systemEnd();
    await settle();
    assert.strictEqual(world.named('voice_mic_track_ended').length, 0, 'a replaced track ending later is not a microphone loss');
    assert.strictEqual(world.gumCalls, 1);
  }

  {
    // 5. 一通最多自動 3 次；額度用完留給使用者點一下，點的不受額度限制
    const world = makeWorld();
    const { voice } = world;
    for (let round = 1; round <= Clock.MIC_RECOVERY.maxPerCall; round++) {
      world.track().systemEnd();
      await settle();
      assert.strictEqual(world.gumCalls, round);
      await world.advance(Clock.MIC_RECOVERY.minGapMs + 100);
    }
    world.track().systemEnd();
    await settle();
    assert.strictEqual(world.gumCalls, Clock.MIC_RECOVERY.maxPerCall, 'automatic rebuilds are capped per call');
    assert.strictEqual(world.named('voice_mic_track_ended').pop().props.blockedBy, 'limit_reached');
    assert.deepStrictEqual(world.hints, ['microphoneTapToResume'], 'out of automatic attempts: fall back to the existing tap hint');
    world.tap();
    await settle();
    assert.strictEqual(world.gumCalls, Clock.MIC_RECOVERY.maxPerCall + 1, 'a tap must still be able to bring the microphone back');
    assert.strictEqual(world.track().readyState, 'live');
    assert.strictEqual(world.hints[world.hints.length - 1], 'listening');
    assert.strictEqual(voice._micRebuilds, 0);
  }

  {
    // 6. 剛重建完又出事：不連打，但也不是放棄——過了間隔自己再看一次
    const world = makeWorld();
    world.track().systemEnd();
    await settle();
    await world.advance(300);
    world.track().systemEnd();
    await settle();
    assert.strictEqual(world.gumCalls, 1, 'two rebuilds must be spaced out');
    assert.strictEqual(world.named('voice_mic_track_ended')[1].props.blockedBy, 'cooldown');
    await world.advance(Clock.MIC_RECOVERY.minGapMs + 50);
    assert.strictEqual(world.gumCalls, 2, 'a recovery held back by the cooldown must be retried, not dropped');
    assert.strictEqual(world.track().readyState, 'live');
  }

  {
    // 7. 重建還在跑的時候不重複進入；開場看門這時候來也不會多要一支麥克風、不扣它的額度
    const world = makeWorld();
    const { voice } = world;
    let open;
    world.gumGate = new Promise(resolve => { open = resolve; });
    world.track().systemEnd();
    await settle();
    assert.strictEqual(world.gumCalls, 1);
    assert(voice._micRebuilding, 'the rebuild is in flight');
    voice._bindAudioDeviceWatch();
    world.changeDevice();
    await world.advance(Clock.MIC_RECOVERY.settleMs + 50);
    assert.strictEqual(world.gumCalls, 1, 'a second recovery must not start while one is in flight');
    const parallel = voice._rebuildMicPipeline();   // 開場看門這時候也來要重建
    await settle();
    assert.strictEqual(world.gumCalls, 1, 'the opening watch must not run a parallel rebuild either');
    assert.strictEqual(voice._micRebuilds, 0, 'a rebuild that did not run must not spend the opening quota');
    assert.strictEqual(await parallel, false);
    world.gumGate = null; open();
    await settle();
    assert.strictEqual(voice._micRebuilding, null);
    assert.strictEqual(world.attached, 1, 'exactly one microphone pipeline is attached');
    const changed = world.named('voice_audio_device_changed');
    assert.strictEqual(changed.length, 1);
    assert.strictEqual(changed[0].props.blockedBy, 'rebuild_in_flight');
  }

  {
    // 8. 要不回麥克風 → 用既有的「請點一下畫面」；點了再要一次
    const world = makeWorld();
    world.gumFail = true;
    world.track().systemEnd();
    await settle();
    assert.strictEqual(world.gumCalls, 1);
    assert.deepStrictEqual(world.hints, ['microphoneTapToResume']);
    const failed = world.marks.find(item => item.stage === 'microphone_uplink_rebuilt' && item.status === 'fail');
    assert(failed && failed.details.reason === 'track_ended', 'a failed mid-call rebuild is visible in the call trace');
    assert.strictEqual(world.voice.mic, null);
    world.gumFail = false;
    world.tap();
    await settle();
    assert.strictEqual(world.gumCalls, 2);
    assert.strictEqual(world.track().readyState, 'live');
    assert.deepStrictEqual(world.named('voice_mic_uplink_rebuilt').map(item => item.props), [{ attempt: 2, reason: 'tap' }]);
    assert.strictEqual(world.hints[world.hints.length - 1], 'listening');
  }

  {
    // 9. 畫面不在前面（要不到麥克風）→ 先不動，回來再救
    const world = makeWorld();
    world.visibility = 'hidden';
    world.track().systemEnd();
    await settle();
    assert.strictEqual(world.gumCalls, 0, 'do not burn an attempt while the page is hidden');
    assert.strictEqual(world.named('voice_mic_track_ended')[0].props.blockedBy, 'page_hidden');
    await world.advance(Clock.MIC_RECOVERY.minGapMs + 50);
    assert.strictEqual(world.gumCalls, 0);
    world.visibility = 'visible';
    await world.advance(Clock.MIC_RECOVERY.minGapMs + 50);
    assert.strictEqual(world.gumCalls, 1, 'once the page is visible again the microphone must come back');
  }

  {
    // 9b. 他按了靜音，這時耳機被拿下：收音管可以換新的，但不可以自己把麥克風打開（2026-12-20 與新聊聊頁合在一起後補）
    const world = makeWorld({ micMuted: true });
    world.voice.micOpen = false;
    world.track().systemEnd();
    await settle();
    assert.strictEqual(world.gumCalls, 1, 'a muted call still replaces the dead track');
    assert.strictEqual(world.voice.micOpen, false, 'recovery must never unmute the user');
    assert.deepStrictEqual(world.hints, [], 'and must not claim to be listening');
    world.voice._setMicOpen(true);
    assert.strictEqual(world.voice.micOpen, false, 'opening the mic while muted stays muted');
  }

  {
    // 10. 開麥看門：軌好好的 → 跟以前一樣只提示、點了只叫醒引擎；軌死了 → 先自己重建
    const alive = makeWorld();
    alive.voice._setMicOpen(true);
    await alive.advance(1850);
    assert.strictEqual(alive.gumCalls, 0, 'a live track is not rebuilt by the mic-open watch (unchanged behaviour)');
    assert.deepStrictEqual(alive.hints, ['microphoneTapToResume']);
    assert.strictEqual(alive.named('voice_mic_stalled').length, 1);
    alive.voice.ac.state = 'suspended';
    alive.tap();
    await settle();
    assert.strictEqual(alive.voice.ac.state, 'running', 'the tap still resumes the audio engines');
    assert.strictEqual(alive.gumCalls, 0, 'a tap on a live track must not re-request the microphone');
    assert.deepStrictEqual(alive.hints, ['microphoneTapToResume', 'listening']);

    const dead = makeWorld();
    dead.track().readyState = 'ended';   // 沒發事件、靜靜地死了
    dead.voice._setMicOpen(true);
    await dead.advance(1850);
    assert.strictEqual(dead.gumCalls, 1, 'the mic-open watch must rebuild a dead track by itself');
    assert.deepStrictEqual(dead.hints, [], 'and only ask for a tap when that fails');
    assert.deepStrictEqual(dead.named('voice_mic_uplink_rebuilt').map(item => item.props), [{ attempt: 1, reason: 'mic_watch' }]);

    const healthy = makeWorld();
    healthy.voice._setMicOpen(true);
    healthy.voice._micPackets += 3;
    await healthy.advance(1850);
    assert.deepStrictEqual(healthy.hints, []);
    assert.strictEqual(healthy.events.length, 0, 'a flowing microphone produces no diagnostics at all');
  }

  {
    // 11. 掛斷：解除監聽、待辦一起收；之後的裝置變更不做任何事
    const world = makeWorld();
    const { voice } = world;
    voice._bindAudioDeviceWatch();
    world.changeDevice();
    world.visibility = 'hidden';
    world.track().systemEnd();   // 留下一個「等一下再看」的待辦
    await settle();
    assert(world.timers.length >= 2);
    voice.on = false;
    voice._unbindAudioDeviceWatch();
    assert.strictEqual(world.deviceListeners.length, 0, 'the devicechange listener must be removed when the call ends');
    assert.strictEqual(world.timers.length, 0, 'pending checks must be cancelled when the call ends');
    world.visibility = 'visible';
    world.changeDevice();
    await world.advance(5000);
    assert.strictEqual(world.gumCalls, 0);
    assert.strictEqual(world.named('voice_audio_device_changed').length, 0);
  }

  {
    // 12. 重建到一半這通掛了、下一通已經撥出去：要回來的麥克風不可以接到下一通上
    const world = makeWorld();
    const { voice } = world;
    let open;
    world.gumGate = new Promise(resolve => { open = resolve; });
    world.track().systemEnd();
    await settle();
    const nextCallMic = world.makeStream();
    voice.ws = { readyState: 1 };   // 下一通的連線
    voice.mic = nextCallMic;
    world.gumGate = null; open();
    await settle();
    assert.strictEqual(voice.mic, nextCallMic, 'a stale rebuild must not replace the next call\'s microphone');
    assert.strictEqual(world.attached, 0, 'a stale rebuild must not attach a second pipeline');
  }

  {
    // 12b. 要麥克風卡住超過 8 秒：不可以把之後的重建永遠擋死；卡住的那一組晚到也不可以再接上去
    const world = makeWorld();
    const { voice } = world;
    let open;
    world.gumGate = new Promise(resolve => { open = resolve; });
    world.track().systemEnd();
    await settle();
    assert.strictEqual(world.gumCalls, 1);
    await world.advance(7000);
    assert.strictEqual(await voice._rebuildMicPipeline('tap'), false, 'still in flight within 8 seconds');
    assert.strictEqual(world.gumCalls, 1);
    await world.advance(1500);
    const stuckGate = world.gumGate;
    world.gumGate = null;
    assert.strictEqual(await voice._rebuildMicPipeline('tap'), true, 'a rebuild stuck for more than 8 seconds must not block the next one');
    assert.strictEqual(world.gumCalls, 2);
    assert.strictEqual(world.attached, 1);
    const current = voice.mic;
    open(); await stuckGate;
    await settle();
    assert.strictEqual(voice.mic, current, 'the stuck rebuild arriving late must not replace the working microphone');
    assert.strictEqual(world.attached, 1, 'and must not attach a second pipeline');
  }

  {
    // 12c. 開麥看門遇到「軌死了、但畫面不在前面」：先提示，也排好回來再救
    const world = makeWorld();
    world.visibility = 'hidden';
    world.track().readyState = 'ended';
    world.voice._setMicOpen(true);
    await world.advance(1850);
    assert.strictEqual(world.gumCalls, 0);
    assert.deepStrictEqual(world.hints, ['microphoneTapToResume']);
    world.visibility = 'visible';
    await world.advance(Clock.MIC_RECOVERY.minGapMs + 50);
    assert.strictEqual(world.gumCalls, 1, 'the mic-open watch must also come back to a dead track once the page is visible');
    assert.strictEqual(world.hints[world.hints.length - 1], 'listening', 'and clear the tap hint it showed');
  }

  {
    // 13. 收音管還在等第一次要麥克風：不插手（那段歸撥號流程與開場看門）
    const world = makeWorld();
    world.voice._primeMicPromise = new Promise(() => {});
    world.track().systemEnd();
    await settle();
    assert.strictEqual(world.gumCalls, 0);
    assert.strictEqual(world.named('voice_mic_track_ended')[0].props.blockedBy, 'call_not_active');

    const noSocket = makeWorld();
    noSocket.voice.ws = { readyState: 0 };
    noSocket.track().systemEnd();
    await settle();
    assert.strictEqual(noSocket.gumCalls, 0);
  }

  {
    // 14. 開場看門照舊：最多 2 次、事件內容不變、不受通話中復原的次數影響
    const world = makeWorld();
    const { voice } = world;
    voice._micPackets = 0;
    voice._micRecoveries = 3;   // 通話中的額度用完也不影響開場看門
    world.framesFlowing = false;
    voice._armUplinkWatch();
    await world.advance(3050);
    assert.strictEqual(world.gumCalls, 1);
    assert.strictEqual(voice._micRebuilds, 1);
    await world.advance(3050);
    assert.strictEqual(world.gumCalls, 2);
    await world.advance(3050);
    await world.advance(3050);
    assert.strictEqual(world.gumCalls, 2, 'the opening watch still stops after 2 rebuilds');
    assert.strictEqual(voice._micRebuilds, 2);
    assert.strictEqual(voice._micRecoveries, 3, 'the opening watch must not touch the mid-call counter');
    assert.deepStrictEqual(world.named('voice_mic_uplink_rebuilt').map(item => item.props), [{ attempt: 1 }, { attempt: 2 }],
      'opening rebuild diagnostics keep their original shape');
    assert.deepStrictEqual(world.hints, ['listening', 'listening'], 'the opening rebuild still clears the hint as before');
  }

  {
    // 15. 判斷模組沒載到（舊快取）：退回原本的行為，不丟例外、不亂重建
    const world = makeWorld({ module: false });
    const { voice } = world;
    voice._bindAudioDeviceWatch();
    world.track().readyState = 'ended';
    world.changeDevice();
    await world.advance(1300);
    assert.strictEqual(world.gumCalls, 0);
    assert.strictEqual(world.named('voice_audio_device_changed')[0].props.blockedBy, 'no_module');
    voice._setMicOpen(true);
    await world.advance(1850);
    assert.deepStrictEqual(world.hints, ['microphoneTapToResume'], 'without the module the mic-open watch behaves exactly as before');
    world.tap();
    await settle();
    assert.strictEqual(world.gumCalls, 0);
    voice._unbindAudioDeviceWatch();
  }
}

// ── C. 原始碼守門 ────────────────────────────────────────────────────────
function sectionC() {
  const attach = slice('  _attachMicProcessor() {', '  // 收音管「先建後招呼」');
  assert(attach.includes('this._watchMicTrack();'), 'every attached microphone track must be watched for a system-initiated end');
  const processorAt = attach.indexOf('this.proc.onaudioprocess = e => {');
  assert(processorAt > 0 && attach.indexOf('this._micFrameAt = Date.now();', processorAt) > processorAt
    && attach.indexOf('this._micFrameAt = Date.now();', processorAt) < attach.indexOf('const inp = e.inputBuffer', processorAt),
    'the audio callback must stamp _micFrameAt first — packets stop by design while she speaks, so packets cannot prove the pipeline is alive');

  const start = slice('  async start(onListen, onSpeak, onDrop) {', '  stop() {');
  assert(start.includes('this._micRecoveries = 0;') && start.includes('this._micRecoverAt = 0;'), 'the mid-call recovery count restarts on every call');
  const onOpen = start.slice(start.indexOf('this.ws.onopen = async () => {'), start.indexOf('this.ws.onmessage = async ev => {'));
  assert(onOpen.includes('this._bindAudioDeviceWatch();'), 'device changes must be watched once the call socket is open');
  assert(onOpen.indexOf('this._bindAudioDeviceWatch();') > onOpen.indexOf('if (!micSetup.ok) {'),
    'do not watch device changes for a call whose microphone never came up');

  // app.js 裡不只一個 stop()：要的是通話物件自己的那一支（緊接在 start 後面）
  const liveVoiceTail = slice('  async start(onListen, onSpeak, onDrop) {', '\nwindow.MuneaLiveVoice = LiveVoice;');
  const stop = liveVoiceTail.slice(liveVoiceTail.indexOf('\n  stop() {'));
  assert(stop.startsWith('\n  stop() {'), 'app.js must keep LiveVoice.stop() right after start()');
  assert(stop.includes('this._unbindAudioDeviceWatch();'), 'hanging up must remove the devicechange listener');
  assert(stop.indexOf('this._unbindAudioDeviceWatch();') < stop.indexOf('this.mic.getTracks().forEach(t => t.stop())'),
    'pending recoveries must be cancelled before the microphone is released');

  // 開場那 2 次額度與它的判斷原樣留著
  assert(UPLINK_WATCH_BLOCK.includes('if ((this._micRebuilds || 0) >= 2) return;'), 'the opening watch keeps its own 2-rebuild limit');
  assert(UPLINK_WATCH_BLOCK.includes('await this._rebuildMicPipeline();'), 'the opening watch rebuilds without a mid-call reason');
  assert(RECOVERY_BLOCK.includes('if (!reason) this._micRebuilds = (this._micRebuilds || 0) + 1;'),
    'only the opening watch spends the opening quota');

  // 個資：只數數量，絕不讀裝置名稱／代號
  const code = RECOVERY_BLOCK.split('\n').filter(line => !line.trim().startsWith('//')).join('\n');
  assert(!/\.label\b|deviceId|groupId/.test(code), 'device labels and ids must never be read (labels often carry a person\'s name)');
  assert(code.includes("device.kind === 'audioinput'") && code.includes("device.kind === 'audiooutput'"));
  assert.strictEqual((app.match(/addEventListener\('devicechange'/g) || []).length, 1, 'one devicechange listener, owned by the call');
  assert.strictEqual((app.match(/removeEventListener\('devicechange'/g) || []).length, 1);

  // 不改畫面：只沿用既有的兩句提示，不新增任何提示鍵
  const hintKeys = new Set();
  (MIC_OPEN_BLOCK + RECOVERY_BLOCK).replace(/setLocalizedRuntimeHint\('([^']+)'/g, (_, key) => { hintKeys.add(key); return ''; });
  assert.deepStrictEqual(Array.from(hintKeys).sort(), ['listening', 'microphoneTapToResume']);

  // 測試有掛進上線前那一組
  const scripts = require('../package.json').scripts;
  assert(scripts['test:launch'].includes('node scripts/test-voice-mic-device-change.js'), 'this guard must run in test:launch');
  assert.strictEqual(scripts['test:voice-mic-device-change'], 'node scripts/test-voice-mic-device-change.js');
}

// 有一步永遠等不到結果時，Node 會安靜地以 0 結束——那不算通過。
let finished = false;
process.on('exit', code => {
  if (finished || code !== 0) return;
  console.error('FAIL the test stopped before finishing (a step never settled)');
  process.exitCode = 1;
});

(async () => {
  sectionA();
  await sectionB();
  sectionC();
  finished = true;
  console.log('PASS voice mic device change: recovery decision, track-ended / devicechange / mic-open watch, limits, cleanup, no device names in diagnostics');
})().catch(error => {
  console.error('FAIL', error && error.stack || error);
  process.exit(1);
});

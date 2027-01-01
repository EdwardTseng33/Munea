const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.resolve(__dirname, '..');
const app = fs.readFileSync(path.join(root, 'web', 'src', 'app.js'), 'utf8');

function extract(startMarker, endMarker) {
  const start = app.indexOf(startMarker);
  const end = app.indexOf(endMarker, start + startMarker.length);
  assert(start >= 0 && end > start, `Unable to isolate ${startMarker}`);
  return app.slice(start, end);
}

function extractFunction(startMarker) {
  const start = app.indexOf(startMarker);
  assert(start >= 0, `Unable to isolate ${startMarker}`);
  const open = app.indexOf('{', start + startMarker.length);
  let depth = 0;
  for (let index = open; index < app.length; index += 1) {
    if (app[index] === '{') depth += 1;
    else if (app[index] === '}') {
      depth -= 1;
      if (depth === 0) return app.slice(start, index + 1);
    }
  }
  throw new Error(`Unbalanced function ${startMarker}`);
}

function runAvatarFallbackContract() {
  const method = extract('_fallbackVoiceOnly(reason) {', '\n  stop() {');
  let stopCalls = 0;
  let closedTransports = 0;
  const marks = [];
  const storage = new Map();
  const nodes = {
    faceAud: { muted: false },
    faceVid: { muted: false },
  };
  const background = { classList: { remove() {} } };
  const context = {
    LiveVoice: { _sameLine: true, _sameLineFellBack: false },
    FaceIdle: { startCalls: 0, start() { this.startCalls += 1; } },
    voiceCallMark(name, outcome, detail) { marks.push({ name, outcome, detail }); },
    trackProductEvent() {},
    muneaT(_key, fallback) { return fallback; },
    setLocalizedRuntimeHint() {},
    localStorage: {
      setItem(key, value) { storage.set(key, value); },
    },
    document: {
      getElementById(id) { return nodes[id] || null; },
      querySelector(selector) { return selector === '#chat .face-bg' ? background : null; },
    },
    _fhComposite() {},
    clearInterval() {},
  };
  vm.createContext(context);
  vm.runInContext(`globalThis.holder = {${method}\n  };`, context);
  const avatar = context.holder;
  avatar.pc = { close() { closedTransports += 1; } };
  avatar.ws = { close() { closedTransports += 1; } };
  avatar.session = 'paired-call-session';
  avatar.stop = () => { stopCalls += 1; };
  avatar._diagNote = () => {};
  avatar._fallbackVoiceOnly('slow_face_lead');

  assert.strictEqual(stopCalls, 0, 'Voice-only fallback invoked Avatar.stop()');
  assert.strictEqual(closedTransports, 0, 'Voice-only fallback closed a paired transport');
  assert.strictEqual(avatar.session, 'paired-call-session', 'Voice-only fallback cleared the paired session');
  assert.strictEqual(context.LiveVoice._sameLineFellBack, true, 'Local voice playback was not enabled');
  assert.strictEqual(nodes.faceAud.muted, true, 'Avatar analyser audio remained audible');
  assert.strictEqual(nodes.faceVid.muted, true, 'Avatar player audio remained audible');
  assert.strictEqual(context.FaceIdle.startCalls, 1, 'Idle artwork did not replace the degraded face');
  assert(marks.some((event) => event.name === 'avatar_transport_preserved'),
    'Fallback did not emit transport-preserved evidence');
}

function runVisibilityContract() {
  const source = extract('let _hangupOnLeaveT = null;', "  // 忙線／失敗卡按鈕");
  let nextTimerId = 1;
  const timers = new Map();
  let hangups = 0;
  let fakeTaps = 0;
  let resumes = 0;
  const documentListeners = {};
  const windowListeners = {};
  const document = {
    visibilityState: 'visible',
    addEventListener(name, callback) { documentListeners[name] = callback; },
  };
  const context = {
    document,
    window: { addEventListener(name, callback) { windowListeners[name] = callback; } },
    callConnected: true,
    callDialing: false,
    callPreflightPending: false,
    LiveVoice: { _resumeAudio() { resumes += 1; } },
    trackProductEvent() {},
    // 2026-11-16：離開畫面滿 5 秒改由 App 自己收線（原因記 background_release），
    // 不再替使用者按通話鍵——那會被記成使用者自己掛的。
    releaseCallForBackground() { hangups += 1; return true; },
    showBackgroundReleaseNotice() { return false; },
    $(selector) {
      if (selector !== '#callToggle') return null;
      return { click() { fakeTaps += 1; } };
    },
    setTimeout(callback, delay) {
      const id = nextTimerId++;
      timers.set(id, { callback, delay });
      return id;
    },
    clearTimeout(id) { timers.delete(id); },
  };
  vm.createContext(context);
  vm.runInContext(source, context);

  document.visibilityState = 'hidden';
  documentListeners.visibilitychange();
  assert.strictEqual(hangups, 0, 'Transient hidden state hung up immediately');
  assert.strictEqual(timers.size, 1, 'Hidden state did not arm one bounded release timer');
  assert.strictEqual([...timers.values()][0].delay, 5000, 'Background release grace is not 5 seconds');

  document.visibilityState = 'visible';
  documentListeners.visibilitychange();
  assert.strictEqual(timers.size, 0, 'Returning visible did not cancel the pending hangup');
  assert.strictEqual(hangups, 0, 'Returning visible still caused a hangup');
  assert.strictEqual(resumes, 1, 'Returning visible did not resume the audio path');

  document.visibilityState = 'hidden';
  windowListeners.pagehide();
  assert.strictEqual(timers.size, 1, 'Sustained pagehide did not arm the release timer');
  const timer = [...timers.values()][0];
  timer.callback();
  assert.strictEqual(hangups, 1, 'Sustained background did not release the call once');
  assert.strictEqual(fakeTaps, 0, 'Background release must not fake a tap on the call button');
}

function runLocalPlaybackContinuityContract() {
  const method = extract('_noteMouthLevels(f, startAt) {', '\n  _setFaceAudioMuted(muted) {');
  const scheduled = [];
  const events = [];
  const context = {
    Avatar: { on: true },
    faceEngine() { return 'flashhead'; },
    localStorage: { getItem() { return null; } },
    trackProductEvent(name, props) { events.push({ name, props }); },
  };
  vm.createContext(context);
  vm.runInContext(`globalThis.holder = {${method}\n  };`, context);
  const voice = context.holder;
  voice.playCtx = {
    currentTime: 0,
    destination: {},
    createBuffer(_channels, length, rate) {
      return { duration: length / rate, getChannelData() { return { set() {} }; } };
    },
    createBufferSource() {
      return {
        buffer: null,
        connect() {},
        start(at) { scheduled.push({ at, duration: this.buffer.duration }); },
      };
    },
  };
  voice.playHead = 0;
  voice._playbackTurn = 1;
  voice._playbackUnderruns = 0;
  voice._turnHasScheduledAudio = false;
  voice._srcs = [];
  voice._ensureLocalPlaybackGain = () => null;
  voice._playbackLeadSeconds = () => 0.48;
  voice._toListening = () => {};

  // Production Voice evidence showed 136-147ms delivery gaps. Each modeled
  // PCM chunk carries 200ms, so the first-turn queue must absorb that jitter.
  for (let index = 0; index < 80; index += 1) {
    voice.playCtx.currentTime = index * 0.147;
    voice._scheduleLocalPlayback(new Float32Array(4800));
  }
  assert.strictEqual(voice._playbackUnderruns, 0, '147ms PCM jitter caused a local playback underrun');
  assert.strictEqual(scheduled.length, 80, 'Not every PCM chunk was scheduled');
  for (let index = 1; index < scheduled.length; index += 1) {
    const previousEnd = scheduled[index - 1].at + scheduled[index - 1].duration;
    assert(Math.abs(scheduled[index].at - previousEnd) < 1e-9,
      `PCM scheduling gap before chunk ${index}`);
  }

  // 嘴型照播放時鐘查音量：大聲→張、安靜→合、兩段中間的空檔也要合上。
  const loud = new Float32Array(4800).fill(0.3);
  loud.fill(0, 2400);                                    // 前 0.1 秒大聲、後 0.1 秒安靜
  voice._mouthLevels = [];
  voice.playCtx.currentTime = 100;
  assert.strictEqual(voice.mouthLevelNow(), -1, 'No playback record must fall back to the rhythm mouth');
  voice._turnHasScheduledAudio = false;
  voice._scheduleLocalPlayback(loud);
  const start = scheduled[scheduled.length - 1].at;
  voice.playCtx.currentTime = start - 0.2;
  assert.strictEqual(voice.mouthLevelNow(), 0, 'Mouth moves before her voice is played');
  voice.playCtx.currentTime = start;
  assert(voice.mouthLevelNow() > 0.25, 'Mouth misses the loud part');
  voice.playCtx.currentTime = start + 0.12;
  assert.strictEqual(voice.mouthLevelNow(), 0, 'Mouth stays open while she pauses');

  // 聲音晚到：記下他聽到的停頓與晚了多久。
  voice.playCtx.currentTime = start + 0.7;               // 上一段在 start+0.2 播完，晚了 0.5 秒
  voice._scheduleLocalPlayback(loud);
  assert.deepStrictEqual(JSON.parse(JSON.stringify(events[events.length - 1])), {
    name: 'voice_playback_underrun', props: { turn: 1, count: 1, gapMs: 980, lateMs: 500 },
  });
  assert.strictEqual((app.match(/_playbackUnderruns = 0/g) || []).length, 1,
    'The larger buffer after a gap must last for the whole call, not one turn');
}

function runMicGateContinuityContract() {
  const source = extractFunction('function speechActive()');
  let now = 0;
  const context = {
    performance: { now() { return now; } },
    window: { MuneaAvatar: { _faceAudLevel: 0.04 }, __muneaSpeechTs: 0 },
    Avatar: { _faceAudLevel: 0.04 },
    LiveVoice: { speaking: false, _playoutUntil: 0, _sameLine: true, _sameLineFellBack: false },
  };
  vm.createContext(context);
  vm.runInContext(`${source}\nglobalThis.readSpeechActive = speechActive;`, context);

  // A continuous Avatar idle track above the old 0.015 threshold must never
  // close the microphone. Sample the full three-minute acceptance window.
  let blockedIdleSamples = 0;
  for (let second = 0; second <= 180; second += 1) {
    now = second * 1000;
    if (context.readSpeechActive()) blockedIdleSamples += 1;
  }
  assert.strictEqual(blockedIdleSamples, 0,
    'Avatar idle audio kept speechActive true and would suppress microphone uplink');

  now = 181000;
  context.LiveVoice._playoutUntil = now + 1000;
  assert.strictEqual(context.readSpeechActive(), true, 'Known Voice PCM playout was not recognized as assistant speech');
  now += 900;
  assert.strictEqual(context.readSpeechActive(), true, 'Known Voice PCM playout ended early');
  now += 100;
  assert.strictEqual(context.readSpeechActive(), true, 'Same-line 120ms echo tail disappeared too early');
  now += 21;
  assert.strictEqual(context.readSpeechActive(), false, 'Same-line echo tail kept the microphone closed too long');
}

runAvatarFallbackContract();
runVisibilityContract();
runLocalPlaybackContinuityContract();
runMicGateContinuityContract();
console.log('Voice call state machine PASS: paired lease preserved, transient iOS hiding tolerated, 147ms PCM jitter continuous, 3-minute mic gate open');

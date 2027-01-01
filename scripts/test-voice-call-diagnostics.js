const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const source = fs.readFileSync(path.join(__dirname, '..', 'web', 'src', 'voice-call-diagnostics.js'), 'utf8');

function makeStorage(seed = {}) {
  const values = new Map(Object.entries(seed));
  return {
    getItem(key) { return values.has(key) ? values.get(key) : null; },
    setItem(key, value) { values.set(key, String(value)); },
    removeItem(key) { values.delete(key); },
    dump() { return Object.fromEntries(values); },
  };
}

function load(storage, reports) {
  const window = {
    crypto: { randomUUID: () => '11111111-2222-4333-8444-555555555555' },
    localStorage: storage,
    location: { href: 'https://app.munea.net/index.html' },
    console: { info() {} },
  };
  const context = vm.createContext({ window, URL, Date, Math, JSON, String, Number, Array, Object, RegExp });
  vm.runInContext(source, context, { filename: 'voice-call-diagnostics.js' });
  if (reports) window.MuneaVoiceDiagnostics.setReporter((eventName, properties) => reports.push({ eventName, properties }));
  return window.MuneaVoiceDiagnostics;
}

const storage = makeStorage();
const reports = [];
const diag = load(storage, reports);
diag.start({
  routeMode: 'gateway',
  voiceEndpoint: 'wss://voice.example/ws?token=do-not-store',
  avatarEndpoint: 'https://avatar.example/offer?key=do-not-store',
  transcript: 'private words',
});
diag.mark('gateway_assigned', 'pass', { gatewayCallId: 'call-123', token: 'secret-token' });
diag.mark('voice_socket_open', 'pass', { endpoint: 'wss://voice.example/ws?key=secret' });
diag.markTurn(2, 'last_human_voice', { observedAt: Date.now() - 900, basis: 'client_mic_rms' });
diag.markTurn(2, 'vad_stop', { afterLastVoiceMs: 650, targetMs: 800, turnClass: 'no_unfinished_signal' });
diag.markTurn(2, 'voice_first_pcm', { afterVadMs: 120, basis: 'voice_server_monotonic' });
diag.markTurn(2, 'avatar_pcm_received', { basis: 'avatar_audio_ws_ack' });
diag.markTurn(2, 'webrtc_playout', { basis: 'decoded_remote_audio_rms' });
diag.fail('voice_socket_closed', 'ws_4403', { closeCode: 4403, closeReason: 'call token required' });
const summary = diag.end('failed', { reason: 'voice_socket_closed' });

assert.strictEqual(summary.outcome, 'failed');
assert.strictEqual(summary.lastSuccessfulStage, 'voice_socket_open');
assert.strictEqual(summary.firstFailedStage, 'voice_socket_closed');
assert(summary.stages.some(stage => stage.stage === 'gateway_assigned'));
assert.strictEqual(summary.turnTimings.length, 1);
assert.strictEqual(summary.turnTimings[0].turn, 2);
const serialized = JSON.stringify(storage.dump());
assert(!serialized.includes('do-not-store'));
assert(!serialized.includes('secret-token'));
assert(!serialized.includes('private words'));
assert(reports.some(item => item.eventName === 'voice_call_stage_failed'));
assert(reports.some(item => item.eventName === 'voice_turn_e2e'));
const terminal = reports.find(item => item.eventName === 'voice_call_diagnostic');
assert(terminal, 'terminal diagnostic summary must be reported');
assert(terminal.properties.stages.some(stage => stage.stage === 'voice_socket_open'));

assert.strictEqual(terminal.properties.context.routeMode, 'gateway', 'call context must reach the report');
assert(!('transcript' in terminal.properties.context));

diag.start({ appVersion: '1.0.19' });
for (let i = 0; i < 40; i += 1) diag.mark('step_' + i, 'pass');
diag.end('completed', {});
assert(reports[reports.length - 1].properties.stages.some(stage => stage.stage === 'step_39'),
  'stages after the first dozen must reach the report');

diag.start({ appVersion: '1.0.19' });
const cancelled = diag.end('cancelled', { reason: 'user_cancelled' });
assert.strictEqual(cancelled.outcome, 'cancelled');

const abandonedStorage = makeStorage();
const firstLoad = load(abandonedStorage);
firstLoad.start({ routeMode: 'development_direct' });
firstLoad.mark('voice_socket_open', 'pass');
const recoveredReports = [];
load(abandonedStorage, recoveredReports);
const abandoned = recoveredReports.find(item => item.eventName === 'voice_call_diagnostic');
assert(abandoned, 'unfinished trace must be reported after the next launch');
assert.strictEqual(abandoned.properties.outcome, 'abandoned');
assert.strictEqual(abandoned.properties.reason, 'app_terminated_or_reloaded');

const appSource = fs.readFileSync(path.join(__dirname, '..', 'web', 'src', 'app.js'), 'utf8');
const indexSource = fs.readFileSync(path.join(__dirname, '..', 'web', 'index.html'), 'utf8');
assert(indexSource.indexOf('src/voice-call-diagnostics.js') < indexSource.indexOf('src/app.js'), 'diagnostics must load before the App module');
[
  'microphone_ready',
  'gateway_assigned',
  'voice_socket_open',
  'voice_ready',
  'opening_user_voice_detected',
  'opening_user_voice_acknowledged',
  'opening_user_voice_flushed',
  'avatar_offer_accepted',
  'avatar_first_frame',
  'opening_audio_ready',
  'voice_first_audio',
  'asr_first_caption',
  'call_connected',
  'microphone_uplink_slow',
  'microphone_uplink_rebuilt',
  'dead_line_reconnect',
  'face_stream_stalled',
  'face_fallback_voice_only',
  'barge_in_candidate_sent',
  'barge_in_server_ack',
  'voice_turn_avatar_pcm',
  'voice_turn_webrtc_playout',
].forEach(stage => assert(appSource.includes("'" + stage + "'"), 'missing App trace stage: ' + stage));
assert(appSource.includes("voiceCallMark('voice_turn_' + o.stage"),
  'per-turn VAD and Voice PCM markers are not forwarded from the Voice server');
assert(source.includes("mark('dial_tapped'"), 'trace must start at the call button tap');
assert(appSource.includes('closeCode: event.code') && appSource.includes('closeReason: event.reason'), 'WebSocket close code and reason must be captured');

console.log('Voice call diagnostics contracts: PASS');

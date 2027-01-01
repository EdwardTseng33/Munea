// 寧寧「在聽」與「被打斷馬上閉嘴」（2026-12-29）。用假的畫面和假的時鐘跑真的 companion-face.js。
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const root = path.join(__dirname, '..');
const code = fs.readFileSync(process.env.FACE_FILE || path.join(root, 'web/src/companion-face.js'), 'utf8');

function node() {
  const cls = new Set();
  return { style: {}, attrs: {}, children: [], naturalWidth: 1, complete: true,
    classList: { add: c => cls.add(c), remove: c => cls.delete(c), contains: c => cls.has(c), toggle: (c, on) => (on ? cls.add(c) : cls.delete(c)) },
    closest: () => null, querySelector: () => null, contains: () => false, remove() {},
    setAttribute(k, v) { this.attrs[k] = String(v); }, removeAttribute(k) { delete this.attrs[k]; }, getAttribute(k) { return this.attrs[k]; },
    appendChild(c) { this.children.push(c); return c; }, insertBefore(c) { this.children.push(c); return c; },
    set src(v) { this._src = v; if (this.onload) setImmediate(() => this.onload()); }, get src() { return this._src; } };
}
async function face(skin = 'avatars/ningning-rig/') {
  const sandbox = { console, Math, Promise, setTimeout, clearTimeout, setInterval: () => 0, clearInterval() {},
    performance: { now: () => 0 }, requestAnimationFrame: () => 0, cancelAnimationFrame() {},
    document: { createElement: node, createElementNS: () => node(), hidden: false, addEventListener() {} }, Image: function () { return node(); } };
  sandbox.window = sandbox;
  vm.runInNewContext(code, sandbox);
  const F = sandbox.MuneaFlatFace;
  F.mount(node());
  F.setSkin({ dir: skin, bg: '#BADDD6', aspect: 1536 / 2752 });
  await new Promise(r => setTimeout(r, 60));
  Object.assign(F, { _nextBlink: 1e9, _blinkUntil: 0, _secondBlinkAt: 0 });
  // 照時間軸一格一格跑（每格 1/60 秒），回傳每格的樣子
  F.play = (from, to, at) => { const out = []; for (let t = from; t < to; t += 1000 / 60) { const s = at(t);
    F.speaking = () => !!s.speaking; F.listening = () => !!s.listening; F.levelNow = () => (s.level === undefined ? -1 : s.level);
    F._frame(t); out.push({ t, mouth: F._mouth, eyes: F._eyesClosed, brow: !!F._attend }); } return out; };
  return F;
}

(async () => {
  // 1. 她講到一半被打斷：聲音清掉後 App 還會多算 0.4 秒「在講」，這段嘴要閉著
  for (let round = 0; round < 20; round++) {
    const F = await face();
    const run = F.play(10000, 12000, t => ({ speaking: true, level: 0.08 + 0.07 * Math.sin(t / 60) }));
    assert(run.some(f => f.mouth === 'open'), 'Her mouth must follow her own voice');
    const cut = F.play(12000, 12430, () => ({ speaking: true }));
    assert(cut.slice(2).every(f => f.mouth === 'closed'), 'Once her voice is cut off, her mouth must close at once instead of moving at random');
    if (round) continue;
    assert(F.play(12430, 14000, t => ({ speaking: true, level: 0.1 + 0.08 * Math.sin(t / 60) })).some(f => f.mouth === 'open'), 'Her next line must move her mouth again');
  }
  // 2. 聲音不是由手機播的那條線讀不到音量：照舊用講話節奏，不能變成不動嘴
  {
    const F = await face();
    assert(new Set(F.play(10000, 13000, () => ({ speaking: true })).map(f => f.mouth)).size === 3, 'Without any local level the rhythm mouth must still work');
  }
  // 3. 他開口：短短一聲不反應；連續講才抬眉，中間不亂眨；停下來短短眨一下；她開口就放下
  {
    const F = await face();
    assert(F.play(10000, 10700, () => ({ listening: true })).every(f => !f.brow), 'A cough or a word from the TV must not change her face');
    F.play(10700, 12000, () => ({}));
    F._nextBlink = 13500; F._blinkUntil = 11500;   // 上一次眨眼剛過，照原本的節奏會在他講到一半時眨
    const talk = F.play(12000, 16000, () => ({ listening: true }));
    assert(talk[talk.length - 1].brow && talk.find(f => f.brow).t < 13000, 'She must look attentive while he keeps talking');
    assert(talk.every(f => !f.eyes), 'She must not blink in the middle of his sentence');
    const pause = F.play(16000, 17500, () => ({}));
    const shut = pause.filter(f => f.eyes);
    assert(shut.length && shut[shut.length - 1].t - shut[0].t <= 200, 'When he pauses she gives one short blink, never a slow one');
    assert(pause.every(f => f.brow), 'A short pause must not make her look away');
    assert(F.play(17500, 17600, () => ({ speaking: true, level: 0.1 })).slice(-1)[0].brow === false, 'Her brows come down when she starts to answer');
    F._nextBlink = 20300; F._blinkUntil = 18000;
    assert(F.play(20000, 22000, () => ({ listening: true })).every(f => !f.eyes), 'She must not blink just as he starts to talk');
    assert(F.play(22000, 29000, () => ({})).slice(-1)[0].brow === false, 'With no answer her brows must come down by themselves');
    assert(F.play(30000, 50000, () => ({ listening: true })).some(f => f.eyes), 'She must still blink during a very long talk');
  }
  // 4. 沐沐沒有眉毛圖：只有眨眼的反應，不能出錯
  {
    const F = await face('avatars/mumu-rig/');
    assert(F.play(10000, 13000, () => ({ listening: true })).every(f => !f.brow) && F.play(13000, 14000, () => ({})).some(f => f.eyes), 'A companion without brow art still blinks when he pauses');
  }
  // 5. 接線：App 真的把「他在講」交給她；關著麥克風就不算在聽
  const app = fs.readFileSync(path.join(root, 'web/src/app.js'), 'utf8');
  assert(/face\.listening = \(\) => \{[^}]*callConnected[^}]*LiveVoice\.micOpen[^}]*LiveVoice\._userSpeechLatched/.test(app), 'The call must tell her when he is talking, only with the microphone open');
  // 6. 抬的只有眉毛
  const css = fs.readFileSync(path.join(root, 'web/src/styles.css'), 'utf8');
  const moves = css.match(/[^{}\n]*\.ff-[^{}\n]*\{[^}]*transform: (?:translateY|rotate|scale)[^}]*\}/g) || [];
  assert(moves.length === 3 && moves.every(m => /^\.ff-brow\.(up|care) \.ff-brow-[lr]/.test(m)) && css.includes('.ff-brow.up .ff-brow-l, .ff-brow.up .ff-brow-r { transform: translateY(-16px); }'), 'Only the brows may move');
  for (const f of ['cut-mouth-half', 'cut-mouth-open', 'cut-eyes-closed']) for (const d of ['ningning-rig', 'mumu-rig'])
    assert(fs.existsSync(path.join(root, 'web/avatars', d, f + '.webp')), `Missing ${d}/${f}`);
  console.log('companion listening: PASS');
})().catch(e => { console.error(e.message); process.exit(1); });

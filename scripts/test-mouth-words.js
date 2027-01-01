// 寧寧的嘴照她講的字動（2026-12-30）。用合成的聲音跑真的 mouth-words.js 與 companion-face.js。
// 送法照 2026-12-29 十通真通話量到的：每秒一段字幕（每輪第一段兩秒），聲音早 1.2 秒到。
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const root = path.join(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const SR = 24000;

const sandbox = { console, Math, Promise, Float32Array };
sandbox.window = sandbox;
vm.createContext(sandbox);
vm.runInContext(read('web/src/zh-mouth-table.js'), sandbox);
vm.runInContext(read('web/src/mouth-words.js'), sandbox);
const Z = sandbox.MuneaZhMouth;
const Words = sandbox.MuneaMouthWords;

// 每個字 0.2 秒、中間有低谷；標點停 0.4 秒。回傳聲音和每個字真正的時間
function speak(text) {
  const chars = [];
  let t = 0.1;
  for (const c of text) {
    if (/[，。？]/.test(c)) { t += 0.4; continue; }
    const len = 0.17 + 0.06 * ((c.codePointAt(0) * 7 % 11) / 10);   // 長短不一，不能靠平均攤就對
    chars.push({ c, a: t, b: t + len });
    t += len;
  }
  const x = new Float32Array(Math.round((t + 0.4) * SR));
  for (const w of chars) {
    const from = Math.round(w.a * SR), n = Math.round((w.b - w.a) * SR);
    for (let i = 0; i < n; i++) x[from + i] = 0.4 * Math.pow(Math.sin(Math.PI * (i + 0.5) / n), 0.6) * Math.sin(i * 0.05);
  }
  return { x, chars, text };
}
// 照主機的送法餵進去；late＝字幕比聲音早或晚幾秒；each(t, 整輪都收到了嗎) 在播放時鐘每 1/60 秒叫一次
function call(words, line, start, late, each) {
  const dur = line.x.length / SR, events = [];
  let i = 0, k = 0, last = -9;
  const text = [...line.text];
  for (let a = 0, first = true; a < dur; first = false) {
    const b = a + (first ? 2 : 1);
    let part = '';
    for (; i < text.length; i++) {
      if (!/[，。？]/.test(text[i])) { last = line.chars[k].a + late; if (last >= b) break; k++; }
      part += text[i];
    }
    for (let s = Math.round(a * SR), head = true; s < Math.min(line.x.length, Math.round(b * SR)); s += 5760, head = false) {
      events.push({ t: s / SR - 1.2, from: s, to: Math.min(line.x.length, Math.round(b * SR), s + 5760), text: head ? part : '' });
    }
    a = b;
  }
  for (let t = -1.25; t < dur; t += 1 / 60) {
    while (events.length && events[0].t <= t) {
      const e = events.shift();
      words.audio(line.x.subarray(e.from, e.to), start + e.from / SR, start + t);
      if (e.text) words.caption(e.text);
      if (!events.length) words.endTurn();
    }
    if (each && t >= 0) each(t, !events.length);
  }
}
const LINES = ['聽起來你心裡蠻掛念她的，這樣一直等著一定很不好受。', '冰箱只有這兩樣，剛好可以做個簡單又暖胃的晚餐。',
  '我幫你記下來了，明天早上七點提醒你吃魚油。', '不要緊，我們慢慢來，你剛剛說到哪裡了？'].map(speak);

// 1. 還沒聽準之前不猜；聽過一輪之後，字幕早到晚到都要排得準
for (const late of [-0.3, 0, 0.3]) {
  const w = new Words();
  let early = 0;
  call(w, LINES[0], 0, late, (t, received) => { if (!received && w.at(t)) early++; });
  assert.strictEqual(early, 0, 'Until a whole turn has been received, the word mouth must stay out of the way');
  let ok = 0, all = 0;
  LINES.slice(1).forEach((line, n) => {
    const start = (n + 1) * 20;
    call(w, line, start, late, t => {
      const now = line.chars.find(q => t >= q.a + 0.03 && t < q.b - 0.03);
      if (!now) return;
      all++;
      const seen = w.at(start + t);
      if (seen && Z[now.c].includes(seen)) ok++;
    });
  });
  assert(ok / all > 0.7, `Mouth shapes must follow the words being heard (caption offset ${late}s: ${(100 * ok / all).toFixed(0)}%)`);
  if (process.env.SHOW) console.log('時差', late, (100 * ok / all).toFixed(0) + '%');
}

// 2. 日文整輪不排（漢字念法不同）；被打斷就清空，但學到的時差留著
{
  const w = new Words();
  call(w, LINES[0], 0, 0);
  const lag = w.lag;
  w.audio(LINES[1].x.subarray(0, SR), 50, 49);
  w.caption('今日は膝が');
  for (let t = 50; t < 51; t += 0.02) assert.strictEqual(w.at(t), null, 'Japanese must fall back to loudness only');
  w.clear();
  assert.strictEqual(w.at(50.5), null, 'A cut-off sentence must leave nothing behind');
  assert.strictEqual(w.lag, lag, 'The learned caption offset must survive an interruption');
}

// 3. 臉：字決定哪一種嘴，聲音決定張多大；停頓一定閉上；沒有這幾張圖的角色照舊
function node() {
  return { style: {}, classList: { add() {}, remove() {}, toggle() {} }, closest: () => null, setAttribute() {}, removeAttribute() {},
    appendChild: c => c, set src(v) { if (this.onload) setImmediate(() => this.onload()); }, get src() { return ''; } };
}
async function face(dir) {
  const s = { console, Math, Promise, setTimeout, clearTimeout, setInterval: () => 0, clearInterval() {}, performance: { now: () => 0 },
    requestAnimationFrame: () => 0, cancelAnimationFrame() {}, document: { createElement: node, createElementNS: () => node() }, Image: function () { return node(); } };
  s.window = s;
  vm.runInNewContext(read('web/src/companion-face.js'), s);
  const F = s.MuneaFlatFace;
  F.mount(node());
  F.setSkin({ dir, bg: '#BADDD6', aspect: 1536 / 2752 });
  await new Promise(r => setTimeout(r, 40));
  F.speaking = () => true;
  let clock = 10000;
  F.show = (word, level) => { F.wordNow = () => word; F.levelNow = () => level; for (let i = 0; i < 20; i++) F._frame(clock += 1000 / 60); return F._mouth; };
  F.show(null, 0.3);
  return F;
}
(async () => {
  const F = await face('avatars/ningning-rig/');
  assert.deepStrictEqual(['U', 'O', 'I', 'H', 'A', 'M', null].map(w => F.show(w, 0.3)), ['oo', 'oh', 'ee', 'half', 'open', 'closed', 'open'], 'Each kind of sound must get its own mouth');
  assert.strictEqual(F.show('U', 0), 'closed', 'When she pauses her mouth must close, whatever the caption says');
  assert.strictEqual(F.show('A', 0.05), 'half', 'A soft syllable in the middle of a sentence must not shut her mouth');
  const mumu = await face('avatars/mumu-rig/');
  assert.deepStrictEqual(['U', 'I'].map(w => mumu.show(w, 0.3)), ['open', 'open'], 'A companion without the extra mouths must keep the loudness mouth');
  console.log('mouth words: ok');
})().catch(e => { console.error(e); process.exit(1); });

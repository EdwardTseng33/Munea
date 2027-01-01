// 寧寧的表情跟著話走（2026-12-30）。規則寧可少做、不可做錯：他講難過的事，那一輪她不可以笑。
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
const box = { console, Math, Float32Array };
box.window = box;
vm.createContext(box);
for (const f of ['zh-mouth-table', 'face-feeling', 'mouth-words']) vm.runInContext(read('web/src/' + f + '.js'), box);
const { read: face, hurts } = box.MuneaFeelingRules;

// 1. 他講的話：看整段意思，不是看到「痛」就揪眉
for (const t of ['我昨天晚上沒睡好，膝蓋又在痛。', '唉，今仔日一整天攏沒人跟我講話。', '……我老伴要是還在就好了。', '胸口悶悶的，一直冒冷汗。', '我就覺得自己愈來愈沒路用。'])
  assert(hurts(t), 'She must react to: ' + t);
for (const t of ['膝蓋不痛了，今天走三圈。', '那齣戲好好笑，我笑到肚子都痛了。', '腳麻的狀況好多了。', '冰箱只有高麗菜跟蛋，晚餐煮什麼？', '我媽說止痛藥放在抽屜。', '明天早上七點提醒我吃魚油。'])
  assert(!hurts(t), 'She must stay calm for: ' + t);

// 2. 她講的話：問「開不開心」不是開心；他難過的那一輪，再好聽的話也不笑
const want = [['哇，恭喜喔！', false, 'glad'], ['你今天不開心嗎？', false, null], ['最近有沒有什麼開心的事？', false, null], ['你有沒有哪裡不舒服？', false, null],
  ['聽起來你心裡一定很不好受。', false, 'care'], ['好，我幫你記下來了。', false, null], ['你孫子真的好可愛。', true, null], ['慢慢說，我在聽。', true, 'care'], ['慢慢講，不急。', false, null]];
for (const [t, upset, f] of want) assert.strictEqual(face(t, upset)[0], f, `Wrong face for "${t}" (upset=${upset})`);

// 3. 時間：講到那個字才換臉，笑一下就收；關心在講別的事時放下；被打斷就清空
const F = new box.MuneaFeeling();
const at = (from, len) => share => from + len * share;
F.her('早安。', at(10, 1));
assert.strictEqual(F.at(9.9, true), null, 'Her face must not get ahead of her voice');
assert.strictEqual(F.at(10.1, true), 'glad');
assert.strictEqual(F.at(12, true), null, 'A smile must fade by itself');
F.endTurn();
F.him('我膝蓋又在痛，整晚沒睡。', 20);
assert.strictEqual(F.at(20.1, false), 'care', 'She must look concerned when he says something hurts');
F.her('膝蓋又在痛，真的辛苦了。', at(21, 2));
F.her('冰箱裡有高麗菜。', at(23, 2));
assert.strictEqual(F.at(22.9, true), 'care');
assert.strictEqual(F.at(23.2, true), null, 'Concern must ease when she moves on to something ordinary');
F.endTurn();
F.him('那我膝蓋還是好痛。', 30);
assert.strictEqual(F.at(31, false), 'care');
assert.strictEqual(F.at(40, false), null, 'With nobody speaking, concern must not stay on her face forever');
F.him('孫子要結婚了，下個月。', 50);   // 她還沒回話，他又接著講：還是同一輪，先不笑
F.her('哇，恭喜！', at(51, 1));
assert.notStrictEqual(F.at(51.5, true), 'glad');
F.endTurn();
F.him('孫子下個月要結婚了啦。', 60);
F.her('哇，恭喜！', at(61, 1));
assert.strictEqual(F.at(61.5, true), 'glad', 'Good news in the next turn must be welcomed');
F.clear();
assert.strictEqual(F.at(61.5, true), null, 'An interrupted sentence must leave nothing on her face');

// 4. 接到嘴形那支：字幕一到就排好；沒有這兩張圖的角色照舊
const W = new box.MuneaMouthWords();
W.audio(new Float32Array(24000).fill(0.2), 100, 99);
W.caption('恭喜你！');
assert.strictEqual(W.feel.at(100.4, true), 'glad', 'Captions must reach her face through the same clock as her mouth');
W.clear();
assert.strictEqual(W.feel.at(100.4, true), null);

function node() {
  const c = new Set();
  return { style: {}, c, classList: { add: k => c.add(k), remove: k => c.delete(k), toggle: (k, on) => (on ? c.add(k) : c.delete(k)) }, closest: () => null, setAttribute() {}, removeAttribute() {},
    appendChild: x => x, set src(v) { if (this.onload) setImmediate(() => this.onload()); }, get src() { return ''; } };
}
async function her(dir) {
  const s = { console, Math, Promise, setTimeout, clearTimeout, setInterval: () => 0, clearInterval() {}, performance: { now: () => 0 }, requestAnimationFrame: () => 0, cancelAnimationFrame() {},
    document: { createElement: node, createElementNS: () => node() }, Image: function () { return node(); } };
  s.window = s;
  vm.runInNewContext(read('web/src/companion-face.js'), s);
  const f = s.MuneaFlatFace;
  f.mount(node());
  f.setSkin({ dir, bg: '#BADDD6', aspect: 1536 / 2752 });
  await new Promise(r => setTimeout(r, 40));
  let clock = 10000, feel = null, talking = false;
  f.feelNow = () => feel;
  f.speaking = () => talking;
  f.levelNow = () => (talking ? 0.3 : -1);
  f.play = (x, ms, t) => { feel = x; talking = !!t; const seen = []; for (const end = clock + ms; clock < end;) { f._frame(clock += 1000 / 60); seen.push({ care: f._care, glad: f._glad, eyes: f._eyesClosed, mouth: f._mouth }); } return seen; };
  return f;
}
(async () => {
  const f = await her('avatars/ningning-rig/');
  assert(f.play('care', 300, true).every(x => x.care && !x.glad) && f.brow.c.has('care'));
  assert(!f.play(null, 300, true).pop().care && !f.brow.c.has('care'), 'Her brows must relax again');
  const smile = f.play('glad', 600, true);
  assert(smile[0].eyes && smile.pop().glad, 'The change to smiling eyes must be hidden behind a blink');
  assert(f.play(null, 1500, false).some(x => x.mouth === 'glad'), 'After good news the corners of her mouth stay up for a moment');
  assert.strictEqual(f.play(null, 3000, false).pop().mouth, 'closed');
  const m = await her('avatars/mumu-rig/');
  assert(m.play('care', 300, true).concat(m.play('glad', 300, true)).every(x => !x.care && !x.glad), 'A companion without the art must keep an ordinary face');
  console.log('face feeling: ok');
})().catch(e => { console.error(e); process.exit(1); });

// 她說要掛電話就真的掛：等她道別完、他又開口就不掛、不會掛到下一通。
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const H = require('../web/src/voice-hangup.js');

function call() {
  const c = { t: 0, on: true, her: false, mic: 0, hung: 0, ticks: [] };
  c.h = H.create({
    inCall: () => c.on, speaking: () => c.her, mic: () => c.mic, hangUp: () => { c.hung += 1; }, now: () => c.t,
    every: (fn, ms) => { const k = { fn, ms }; c.ticks.push(k); return () => { c.ticks = c.ticks.filter((x) => x !== k); }; },
  });
  c.run = (ms) => { for (let i = 0; i < ms; i += 200) { c.t += 200; c.ticks.slice().forEach((k) => k.fn()); } };
  return c;
}

{ // 先問會不會掛：只回答，不動作
  const c = call(); assert.deepStrictEqual(c.h.request({ probe: true }), { ok: true }); c.run(30000);
  assert.strictEqual(c.hung, 0); assert.strictEqual(c.h.pending(), false);
}
{ // 一般：喇叭還在放她的道別 → 放完安靜 1.2 秒才掛，只掛一次
  const c = call(); c.her = true; assert.deepStrictEqual(c.h.request({ said: true }), { ok: true });
  c.run(3000); assert.strictEqual(c.hung, 0);
  c.her = false; c.run(1000); assert.strictEqual(c.hung, 0, '尾音還沒安靜就掛了');
  c.run(600); assert.strictEqual(c.hung, 1); c.run(5000); assert.strictEqual(c.hung, 1); assert.strictEqual(c.h.pending(), false);
}
{ // 聲音中間斷了一下（不到半秒）不算她又開口
  const c = call(); c.her = true; c.h.request({ said: true }); c.run(1000); c.her = false; c.run(200); c.her = true; c.run(1000);
  c.her = false; c.run(1600); assert.strictEqual(c.hung, 1);
}
{ // 他又開口、她接話了：不掛，繼續聊；之後再說要掛，還是掛得掉
  const c = call(); c.her = true; c.h.request({ said: true }); c.run(1000); c.her = false; c.mic = 0.3; c.run(1600); c.mic = 0; c.run(2000);
  assert.strictEqual(c.hung, 0, '他剛講完、她還沒接話就掛了'); c.her = true; c.run(3000); c.her = false; c.run(30000);
  assert.strictEqual(c.hung, 0); assert.strictEqual(c.h.pending(), false);
  c.her = true; c.h.request({ said: true }); c.run(600); c.her = false; c.run(1600); assert.strictEqual(c.hung, 1);
}
{ // 他只是咳一聲、回一聲「好」，她沒有再接話：多等一下，照掛
  const c = call(); c.h.request({ said: true }); c.mic = 0.3; c.run(600); c.mic = 0; c.run(3800); assert.strictEqual(c.hung, 0); c.run(600); assert.strictEqual(c.hung, 1);
}
{ // 她道別完、主機又要她講要緊的事（1925）：不掛
  const c = call(); c.h.request({ said: true }); c.run(800); c.her = true; c.run(6000); c.her = false; c.run(20000); assert.strictEqual(c.hung, 0);
}
{ // 她講話時喇叭的回音不算他開口
  const c = call(); c.her = true; c.mic = 0.5; c.h.request({ said: true }); c.run(2000); c.her = false; c.mic = 0; c.run(1600); assert.strictEqual(c.hung, 1);
}
{ // 他自己先掛了、或已經是下一通：什麼都不做
  const c = call(); c.h.request({ said: true }); c.on = false; c.run(8000); assert.strictEqual(c.hung, 0); assert.strictEqual(c.h.pending(), false);
  assert.deepStrictEqual(c.h.request({ said: true }), { ok: false, error: 'not_in_call' });
}
{ // 主機收回（他講了別的、亮了危機燈）：不掛；沒在等的時候收回也沒事；之後再說要掛還掛得掉
  const c = call(); c.h.request({ said: true }); c.run(1000); assert.deepStrictEqual(c.h.request({ cancel: true }), { ok: true });
  c.run(30000); assert.strictEqual(c.hung, 0); assert.strictEqual(c.h.pending(), false);
  assert.deepStrictEqual(c.h.request({ cancel: true }), { ok: true }); c.h.request({ said: true }); c.run(1600); assert.strictEqual(c.hung, 1);
}
{ // 安靜房間的底噪不算有人在講話，不然永遠掛不了
  const c = call(); c.mic = 0.1; c.h.request({ said: true }); c.run(1600); assert.strictEqual(c.hung, 1);
}
{ // 旁邊一直有聲音：20 秒後放棄，不硬切
  const c = call(); c.h.request({ said: true }); c.mic = 0.5; c.run(21000); c.mic = 0; c.run(8000); assert.strictEqual(c.hung, 0);
}
const root = path.join(__dirname, '..');
const app = fs.readFileSync(path.join(root, 'web/src/app.js'), 'utf8');
const html = fs.readFileSync(path.join(root, 'web/index.html'), 'utf8');
assert(/if \(action === 'end_call'\) return voiceHangUp\(args\);/.test(app), '主機叫掛電話要接得到');
assert(/hangUp: \(\) => \{ const b = \$\('#callToggle'\); if \(b\) b\.click\(\); \}/.test(app), '要跟他自己按「結束」走同一條路');
assert(html.indexOf('src/voice-hangup.js?v=') > 0 && html.indexOf('src/voice-hangup.js?v=') < html.indexOf('src/app.js?v='), '要排在 app.js 前面載入');
console.log('她說要掛就真的掛：通過');

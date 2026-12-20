
// ===== MUNEA iOS SIMULATOR SCENARIO (test builds only) =====
// Appended to the GENERATED ios/App/App/public/src/auth-config.js by the iOS simulator
// test workflow. Never part of web/ or of any shipped build. It seeds sample data, then walks
// through every inner page of the real App and stays on each long enough for a screenshot.
// Each stop prints its start/end wall-clock time; the host matches screenshots to stops afterwards.
(function () {
  if (window.__MUNEA_SIM_SCENARIO__) return;
  window.__MUNEA_SIM_SCENARIO__ = true;
  var q = function (s) { return document.querySelector(s); };
  var sleep = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };
  function log(tag, obj) { try { console.log('MUNEA_SIM ' + tag + ' ' + JSON.stringify(Object.assign({ at: Date.now() }, obj || {}))); } catch (e) {} }
  window.addEventListener('error', function (e) { log('JS_ERROR', { m: String(e && e.message).slice(0, 200) }); });
  window.addEventListener('unhandledrejection', function (e) { log('JS_REJECTION', { m: String(e && e.reason).slice(0, 200) }); });
  document.addEventListener('securitypolicyviolation', function (e) { log('CSP_VIOLATION', { d: e.violatedDirective, u: String(e.blockedURI).slice(0, 120) }); });

  function iso(d) { var x = new Date(Date.now() + d * 864e5); return [x.getFullYear(), String(x.getMonth() + 1).padStart(2, '0'), String(x.getDate()).padStart(2, '0')].join('-'); }
  var names = ['媽媽', '爸爸', '姊姊', '哥哥', '阿姨'];
  var asks = ['最近爬樓梯膝蓋會痛，要不要照片子', '兩種藥可以一起吃嗎', '半夜常常醒來好幾次'];

  // --- sample data, written before the App reads its storage ---
  try {
    if (window.MUNEA_DEV_CONFIG) window.MUNEA_DEV_CONFIG.seedFixtures = false;
    var mood = ['happy', 'glad', 'calm', 'down', 'anxious'], vitals = {};
    names.forEach(function (n, i) { vitals['p' + i] = { name: n, nick: n, day: '今天', updatedAt: Date.now(), mood: { key: mood[i], date: iso(0) }, steps: 7240, sleepHours: 6.8, hr: 72, spo2: 97, bpSys: 118, bpDia: 76, log: {} }; });
    var due = iso(2), base = { names: names.slice(0, 3), createdAt: Date.now(), dueISO: due, dateISO: due, dueAt: Date.now() + 2 * 864e5 };
    var act = function (o) { return Object.assign({}, base, o); };
    var day = new Date(Date.now() + 3 * 864e5), week = '日一二三四五六'[day.getDay()];
    var seed = {
      'munea.locale': 'zh-TW',
      'munea.familyGroupId': 'qa-fam',
      'munea.plan': 'pro',
      'munea.personProfile': JSON.stringify({ name: 'QA', nick: 'QA' }),
      'munea.circleMembers': JSON.stringify([{ name: 'QA', init: 'Q', tint: 'p-me', self: true }].concat(names.map(function (x, i) { return { name: x, personId: 'p' + i, init: x[0], tint: ['p-ama', 'p-mei', 'p-zhi', 'p-bao', 'p-lin'][i] }; }))),
      'munea.famVitals': JSON.stringify(vitals),
      'munea.meds': JSON.stringify(['脈優', '維生素D', '鈣片'].map(function (m, i) { return { id: 'm' + i, name: m, time: ['早餐後', '睡前', '午餐後'][i], days: '每天' }; })),
      'munea.visits': JSON.stringify([{ id: 1, title: '心臟科回診', dateISO: iso(3), time: '09:30', label: (day.getMonth() + 1) + '/' + day.getDate() + '（' + week + '）上午 9:30' }, { id: 2, title: '眼科', dateISO: iso(12), time: '14:00', label: '下午 2:00' }]),
      'munea.careQuestions': JSON.stringify(asks.map(function (x, i) { return { id: 'q' + i, text: x, at: Date.now() }; })),
      'munea.safetyContacts': JSON.stringify(['p0', 'p1']),
      'munea.activities': JSON.stringify([
        act({ id: 'walk', kind: 'walk', goal: 30000, days: 2, title: '一起走路', rewards: ['請吃晚餐', '咖啡一杯', ''], names: names }),
        act({ id: 'quiz', kind: 'quiz', q: 5, title: '' }),
        act({ id: 'vote', kind: 'vote', title: '週末去哪裡吃？', opts: ['火鍋', '壽司', '披薩'], votes: { '媽媽': '火鍋', '你': '壽司', '爸爸': '火鍋' } }),
        act({ id: 'event', kind: 'event', title: '阿嬤家吃中飯', place: '阿嬤家（花園路 12 號）', dateLabel: '週六 12:00', rsvp: { '媽媽': 'yes' } }),
      ]),
      'munea.familyBook': JSON.stringify([{ id: 'b1', title: '一起走路', result: '一起走完 30,000 步', people: names.slice(0, 4), endedAt: Date.now() - 864e5 }, { id: 'b2', title: '週末去哪裡吃？', result: '火鍋', people: names.slice(0, 3), endedAt: Date.now() - 5 * 864e5 }]),
    };
    Object.keys(seed).forEach(function (k) { localStorage.setItem(k, seed[k]); });
  } catch (e) { log('SEED_FAILED', { m: String(e).slice(0, 200) }); }

  // The sample account does not exist on the server: answer the three reads these pages need.
  var realFetch = window.fetch;
  window.fetch = function (input) {
    var url = typeof input === 'string' ? input : ((input && input.url) || ''), body = null;
    if (/\/care-week(\?|$)/.test(url)) body = { week: { displayName: '媽媽', period: { start: iso(-6), end: iso(0) }, contact: { calls: 5, longestGapDays: 2, lastCallDate: iso(-1) }, mood: { daily: [4, 5, 3, null, 2, 4, 4].map(function (l, i) { return { date: iso(i - 6), level: l }; }), lowestDay: { date: iso(-2), said: asks[0] } }, spokenHealth: { items: [asks[0], asks[2]] } }, anomalies: [{ fact: asks[2], suggestion: asks[1] }], partial: [] };
    if (/\/visit-summary(\?|$)/.test(url)) body = { summary: { periodDays: 14, from: iso(-13), to: iso(0), timeline: [{ date: iso(-2), kind: 'symptom', text: asks[0] }, { date: iso(-4), kind: 'vital', text: '血壓 148/92', detail: '平常 124/80' }, { date: iso(-5), kind: 'med', text: '脈優' }], timelineOmitted: 2, vitals: [], medication: [{ name: '脈優', scheduled: 14, taken: 14, missed: 0 }, { name: '維生素D', scheduled: 14, taken: 13, missed: 1 }], baselineNote: '', partial: ['symptoms'] } };
    if (body) return Promise.resolve(new Response(JSON.stringify(Object.assign({ ok: true }, body)), { status: 200, headers: { 'Content-Type': 'application/json' } }));
    return realFetch.apply(this, arguments);
  };

  function click(sel) { var el = q(sel); if (el) { el.click(); return true; } log('MISSING', { sel: sel }); return false; }
  async function waitFor(fn, ms) { var s = Date.now(); while (Date.now() - s < ms) { try { if (fn()) return true; } catch (e) {} await sleep(300); } return false; }
  function topLayer() { return [].slice.call(document.querySelectorAll('.modal-mask.show .modal, .reader-page.show, #onboarding:not([hidden])')).pop() || q('.screen.active') || document.body; }
  // What the eye would catch: anything wider than the sheet, text cut off, small tap targets, native fields.
  function layout() {
    var top = topLayer(), box = top.getBoundingClientRect(), over = [], cut = [], tap = [], fields = [];
    top.querySelectorAll('*').forEach(function (e) {
      if (!e.getClientRects().length) return;
      var r = e.getBoundingClientRect(), s = getComputedStyle(e); if (r.width < 2 || r.height < 2 || s.visibility === 'hidden') return;
      var own = [].some.call(e.childNodes, function (n) { return n.nodeType === 3 && n.textContent.trim(); });
      if ((own || e.matches('input,select,button')) && !e.closest('.hscroll-wrap, .onb-track, .fam-switch, [class*=scroll]') && (r.right > box.right + 1 || r.left < box.left - 1)) over.push((e.id || e.className || e.tagName) + ':' + Math.round(r.right - box.right));
      if (own && e.scrollWidth > e.clientWidth + 1 && s.overflow !== 'visible' && s.display !== 'inline') cut.push(e.textContent.trim().slice(0, 12));
      if (e.matches('button, select, [role=button]') && r.height < 43) tap.push((e.id || e.className) + ':' + Math.round(r.height));
      if (e.matches('input[type=date], input[type=time], select')) fields.push({ id: e.id, w: Math.round(r.width), h: Math.round(r.height), parent: Math.round(e.parentElement.getBoundingClientRect().width), align: s.textAlign });
    });
    var u = function (a) { return a.filter(function (x, i) { return a.indexOf(x) === i; }).slice(0, 8); };
    return { over: u(over), cut: u(cut), tap: u(tap), fields: fields.slice(0, 6), scrollW: top.scrollWidth - top.clientWidth, w: innerWidth, h: innerHeight };
  }
  async function stop(name, ms) { await sleep(1300); ms = window.__MUNEA_SIM_FAST ? 200 : (ms || 11000); log('STOP', { name: name, until: Date.now() + ms }); log('LAYOUT', { name: name, r: layout() }); await sleep(ms + 400); }
  function bottom() { var t = topLayer(), all = [t].concat([].slice.call(t.querySelectorAll('*'))); all.forEach(function (e) { if (e.scrollHeight > e.clientHeight + 40 && /auto|scroll/.test(getComputedStyle(e).overflowY)) e.scrollTop = e.scrollHeight; }); }
  function closeAll() {
    document.querySelectorAll('.modal-mask.show').forEach(function (m) { m.classList.remove('show'); });
    var back = q('.reader-page.show .nav-back, .reader-page.show .auth-close, .reader-page.show .sub-x'); if (back) back.click();
  }
  async function at(view, steps) { closeAll(); await sleep(500); click('.tab-btn[data-view="' + view + '"]'); await sleep(700); for (var i = 0; i < (steps || []).length; i++) { click(steps[i]); await sleep(700); } }

  async function firstRun() {
    var onb = q('#onboarding');
    for (var i = 0; i < 4 && onb && !onb.hidden; i++) {
      var next = q('#onbNext'), last = !next || next.hidden;
      await stop('開場' + (i + 1), i === 0 ? 24000 : 11000);
      click(last ? '#onbStart' : '#onbNext'); await sleep(1200);
    }
    await waitFor(function () { return q('#dataConsentSheet').classList.contains('show'); }, 8000);
    if (q('#dataConsentSheet').classList.contains('show')) { await stop('資料同意'); click('#dataConsentAgree'); await sleep(1200); } else log('NO_CONSENT_SHEET', {});
  }
  async function main() {
    await waitFor(function () { return q('#callToggle') && q('.tab-btn[data-view="chat"]') && window.MuneaI18n && window.MuneaI18n.initialized; }, 60000);
    await sleep(6000);
    await firstRun();
    try { if ((window.MuneaAuth.state() || {}).status !== 'signed-in') await window.MuneaAuth.signInAsDeveloper({ reason: 'sim_scenario' }); } catch (e) {}
    await sleep(1500);
    // SWEEP-BEGIN: one real sentence, every width, three ways of marking: none / after punctuation only (old) / also before an opening bracket (new).
    await at('settings', ['#planChangeBtn']); await sleep(800); bottom(); await stop('會員訂閱-下');
    var SWEEP = function () {
      var P = '，。、；：！？」）', O = '「『（';
      var after = new RegExp('([' + P + '])(?=[^\\s' + P + '])', 'g'), before = new RegExp('([^\\s\\u0000' + O + '])([' + O + '])', 'g');
      var host = [].slice.call(document.querySelectorAll('p, small, div')).filter(function (e) { return e.getClientRects().length && e.children.length < 12 && /iPhone「設定」/.test(e.textContent); }).pop();
      if (!host) return { error: 'no sentence' };
      var css = getComputedStyle(host), box = document.createElement('div'); box.className = host.className;
      box.style.cssText = 'position:fixed;left:0;top:0;margin:0;padding:0;border:0;visibility:hidden;display:block;font:' + css.font + ';letter-spacing:' + css.letterSpacing + ';word-break:' + css.wordBreak + ';overflow-wrap:' + css.overflowWrap + ';line-break:' + css.lineBreak + ';text-wrap:' + (css.textWrap || 'wrap');
      (host.parentNode || document.body).appendChild(box);
      var texts = { zh: '透過 Apple 帳號自動續訂，可隨時在 iPhone「設定」取消，取消後用到本期結束。', zh2: '暫時無法開啟訂閱管理，請到 iPhone「設定 → Apple 帳號 → 訂閱項目」操作。', zh3: '下載副本後，請在「我的資料」按下（確認）再刪除，資料就不會留下。', ja: 'iPhoneの「設定」でいつでも解約でき、解約後も現在の期間の終わりまで使えます。' };
      var W = '\u0000', J = '\u2060', old = function (t) { return t.replace(after, '$1' + W); }, now = function (t) { return old(t).replace(before, '$1' + W + '$2'); };
      var glue = function (t) { return t.replace(/([「『（])/g, '$1' + J); };
      var modes = {
        none: [function (t) { return t; }, ''], marks: [now, ''],
        strict: [function (t) { return t; }, 'strict'], strictMarks: [now, 'strict'], normal: [function (t) { return t; }, 'normal'],
        glue: [glue, ''], glueMarks: [function (t) { return glue(now(t)); }, ''], span: [now, '', true],
      };
      var res = { native: !document.querySelector('wbr.lb'), ua: (navigator.userAgent.match(/OS [0-9_]+|Version\/[0-9.]+/g) || []).join(' '), font: css.fontSize, hang: {}, lead: {}, over: {} };
      Object.keys(modes).forEach(function (m) { res.hang[m] = []; res.lead[m] = []; res.over[m] = []; Object.keys(texts).forEach(function (k) {
        box.style.lineBreak = modes[m][1] || css.lineBreak; box.textContent = '';
        modes[m][0](texts[k]).split(W).forEach(function (part, i) {
          if (i) box.appendChild(document.createElement('wbr'));
          if (modes[m][2] && O.indexOf(part[0]) >= 0) { var sp = document.createElement('span'); sp.style.whiteSpace = 'nowrap'; sp.textContent = part.slice(0, 2); box.appendChild(sp); part = part.slice(2); }
          box.appendChild(document.createTextNode(part));
        });
        var chars = [], w = document.createTreeWalker(box, NodeFilter.SHOW_TEXT), n; while ((n = w.nextNode())) for (var i = 0; i < n.nodeValue.length; i++) if (n.nodeValue[i] !== J) chars.push([n, i, n.nodeValue[i]]);
        var topOf = function (c) { var r = document.createRange(); r.setStart(c[0], c[1]); r.setEnd(c[0], c[1] + 1); var b = r.getClientRects()[0]; return b ? b.top : null; };
        var hang = 0, lead = 0, over = 0;
        for (var width = 180; width <= 440; width += 2) {
          box.style.width = width + 'px'; var tops = chars.map(topOf), h = false, l = false;
          for (var x = 1; x < chars.length; x++) { if (tops[x] - tops[x - 1] > 8) { if (O.indexOf(chars[x - 1][2]) >= 0) h = true; if (P.indexOf(chars[x][2]) >= 0) l = true; } }
          hang += h; lead += l; over += box.scrollWidth > box.clientWidth + 1;
        }
        res.hang[m].push(hang); res.lead[m].push(lead); res.over[m].push(over);
      }); });
      box.remove(); return res;
    };
    log('SWEEP', SWEEP());
    // SWEEP-END
    log('TOUR_DONE', {});
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', function () { main().catch(function (e) { log('SCENARIO_FAILED', { m: String(e).slice(0, 300) }); }); });
  else main().catch(function (e) { log('SCENARIO_FAILED', { m: String(e).slice(0, 300) }); });
})();

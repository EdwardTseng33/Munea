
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
    await at('home'); await stop('首頁');
    await at('settings'); await stop('設定');
    await at('settings', ['#medEntrySettings']); await stop('用藥');
    click('#medEditToggle'); await stop('用藥編輯'); click('#medEditToggle');
    click('#medAddOpen'); await sleep(600); bottom(); await stop('用藥新增');
    await at('settings', ['#visitEntry']); await stop('就診');
    click('#visitAddOpen'); await sleep(600); bottom(); await stop('就診新增');
    await at('settings', ['#visitSummaryRow']); await stop('就診摘要');
    await at('home'); try { window.__fireMedNow(); } catch (e) { log('MISSING', { sel: '__fireMedNow' }); } await stop('吃藥時間到');
    await at('settings', ['#profileRow']); await stop('個人資料');
    await at('settings', ['#privacyRow']); await stop('下載或刪除資料', 8000);
    await at('settings', ['#planChangeBtn']); await stop('會員訂閱');
    await at('settings', ['#notificationCenterRow']); await stop('通知中心');
    await at('settings', ['#safetyRow']); await stop('安全通知');
    await at('family'); await stop('家人');
    await at('family', ['#newChalBtn']); await stop('發起活動', 8000);
    click('.chal-type[data-kind="event"]'); await sleep(600); bottom(); await stop('揪一攤');
    await at('family', ['#newChalBtn', '.chal-type[data-kind="vote"]']); bottom(); await stop('投票表單');
    await at('family', ['[data-act-id="walk"]']); await stop('一起走路');
    await at('family', ['[data-act-id="vote"]']); await stop('投票');
    await at('family', ['#bookBtn']); await stop('記錄簿');
    await at('family', ['#careWeekBtn']); await stop('本週摘要');
    await at('family', ['#famManageBtn']); await stop('健康圈');
    await at('status'); await stop('狀態', 8000);
    document.documentElement.setAttribute('data-font-scale', 'xl');
    await at('settings', ['#medEntrySettings', '#medAddOpen']); bottom(); await stop('特大字-用藥新增');
    await at('settings', ['#visitEntry', '#visitAddOpen']); bottom(); await stop('特大字-就診新增');
    await at('family', ['#newChalBtn', '.chal-type[data-kind="event"]']); bottom(); await stop('特大字-揪一攤');
    log('TOUR_DONE', {});
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', function () { main().catch(function (e) { log('SCENARIO_FAILED', { m: String(e).slice(0, 300) }); }); });
  else main().catch(function (e) { log('SCENARIO_FAILED', { m: String(e).slice(0, 300) }); });
})();

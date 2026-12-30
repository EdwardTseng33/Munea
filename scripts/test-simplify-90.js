#!/usr/bin/env node
/* 2026-12-29 減法那一批畫面：最怕悄悄壞掉的幾件事。
 *
 *   A 沒設藥的首頁有「加第一種藥」，設了就收起來
 *   B 「我吃過了」從寧寧卡、提醒彈窗、計畫列三個地方按，寧寧卡都當場換成「記好了」
 *   C 恢復購買（蘋果規定）一定找得到：設定頁一列進去就是，免費的人也看得到，不收在要展開的地方
 *   D 家人頁「今天的藥」：不是今天送來的、或今天沒有藥，就不可以出現數字
 *   E 回診 14 天內就提；吃藥時間到的時候吃藥排前面
 *   F 分鐘用完的待機畫面直接講、給對的那顆鍵；還沒問到／訪客／通話中不可以說用完
 *   G 給人看的時間只有一種寫法（不再出現「下午 14:30」）
 *   H 回報問題不問「哪一區」，照樣送得出去
 *   L 狀態頁「用藥」那一格只是看；記與收回都對著按的那一筆，連按兩下不會剛記好又收回
 *   M 晚上才加的早餐藥從明天算，今天不會被算成漏一次；今天沒有藥時不寫「0／0 次」
 *     有設藥、但今天一次都不用吃（明天才開始、療程吃完）：首頁不打勾、不說「都完成了」
 *   N 提醒其實不會響的時候，不可以說「會提醒你」
 *
 * 跑的是真的 web/src/app.js 與 medication.js，假的只有畫面元件和時鐘。
 * 跑法：node scripts/test-simplify-90.js [程式庫根目錄]（帶舊版的根目錄可以證明這支真的抓得到） */
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(process.argv[2] || path.join(__dirname, '..'));
const read = file => fs.readFileSync(path.join(root, file), 'utf8').replace(/\r\n/g, '\n');
const app = read('web/src/app.js');
const html = read('web/index.html');
const zh = JSON.parse(read('web/src/i18n/zh-TW.json'));

// 抽出一支函式（沒有就回空字串，讓該項檢查自己講清楚少了什麼）
function grab(name) {
  const at = app.search(new RegExp(`^( *)(async )?function ${name}\\(`, 'm'));
  if (at < 0) return '';
  const indent = app.slice(at).match(/^ */)[0];
  const first = app.slice(at, app.indexOf('\n', at));
  if (/\}\s*(\/\/.*)?$/.test(first)) return first + '\n';
  return app.slice(at, app.indexOf('\n' + indent + '}', at) + indent.length + 2) + '\n';
}
function constant(name) {
  const hit = app.match(new RegExp(`^ *(?:const|let) ${name} = .*$`, 'm'));
  return hit ? hit[0].trim() + '\n' : '';
}
// 綁在某顆鍵上的動作，整段拿出來跑
function handler(selector) {
  const at = app.indexOf(`if ($('${selector}')) $('${selector}').addEventListener('click'`);
  if (at < 0) return '';
  const line = app.slice(at, app.indexOf('\n', at));
  return /\}\);\s*(\/\/.*)?$/.test(line) ? line : app.slice(at, app.indexOf('\n  });', at) + 6);
}
const word = (key, fallback, vars) => {
  const text = key in zh ? zh[key] : fallback;
  return String(text).replace(/\{(\w+)\}/g, (all, name) => (vars && name in vars ? String(vars[name]) : all));
};

function element(id) {
  const names = new Set(), listeners = {};
  return { id, hidden: false, textContent: '', innerHTML: '', style: {}, dataset: {}, listeners, offsetWidth: 1, disabled: false,
    classList: { add: (...n) => n.forEach(x => names.add(x)), remove: (...n) => n.forEach(x => names.delete(x)), contains: n => names.has(n),
      toggle: (n, on) => { const want = on === undefined ? !names.has(n) : !!on; if (want) names.add(n); else names.delete(n); return want; } },
    append(...parts) { this.textContent = parts.map(p => (typeof p === 'string' ? p : p.textContent)).join(''); }, replaceChildren(...parts) { this.append(...parts); },
    addEventListener(type, run) { listeners[type] = run; }, click() { if (listeners.click) listeners.click({ target: this }); },
    setAttribute() {}, removeAttribute() {}, querySelector: () => null, closest: () => null };
}

const NOW = '2026-12-29T09:00:00';   // 不寫時區：雲端那台是 UTC，要的是「那支手機的早上九點」
const DAY = '2026-12-29';
// 一支手機的首頁：真的用藥紀錄、真的打勾、真的排卡片順位
function phone({ meds = [], visits = [], now = NOW } = {}) {
  class Clock extends Date { constructor(...a) { if (a.length) super(...a); else super(now); } static now() { return new Date(now).getTime(); } }
  const disk = new Map([['munea.meds', JSON.stringify(meds)], ['munea.visits', JSON.stringify(visits)], ['munea.lastChatAt', String(new Date('2026-12-28T20:00:00').getTime())]]);
  const nodes = {};
  const node = id => nodes[id] || (nodes[id] = element(id));
  const pillRow = node('pillRow');
  pillRow.dataset.task = 'pill';
  const missing = [];
  const box = { console, JSON, Math, Map, Set, Promise, String, Number, Array, Object, Intl, parseInt, isNaN, performance: { now: () => 1e6 }, Date: Clock, clearTimeout() {}, setTimeout: run => { run(); return 1; },
    localStorage: { getItem: k => (disk.has(k) ? disk.get(k) : null), setItem: (k, v) => disk.set(k, String(v)), removeItem: k => disk.delete(k) },
    CustomEvent: class { constructor(type, init) { this.type = type; this.detail = init.detail; } },
    document: { querySelector: sel => box.$(sel), createElement: () => element('new') },
    $: sel => (sel === '#medRemindModal.show' ? (node('#medRemindModal').classList.contains('show') ? node('#medRemindModal') : null)
      : /data-task="pill"/.test(sel) ? pillRow : sel === '#home.active' ? node('#home') : node(sel)),
    $$: () => [], muneaT: word, muneaLocale: () => 'zh-TW', muneaListSeparator: () => '、', muneaSafeDisplayText: (x, y) => x || y, muneaEscapeHtml: x => String(x),
    loadMeds: () => JSON.parse(disk.get('munea.meds')), pillDateKey: () => DAY, _todayISO: () => DAY, canonicalMedicationSlot: s => s, medSlotLabel: s => String(s).replace('後', ''), localizedMedicationSlot: s => String(s).replace('後', ''),
    medClock: s => (/^\d\d:\d\d$/.test(s) ? s : ''), medScheduleTimes: m => [{ time: { 早餐後: '08:00', 午餐後: '12:30', 晚餐後: '18:30' }[m.time] || m.time }],
    homeRelayText: () => '', _muneaTodaySpo2: () => 0, realMedStreak: () => 0, streakLine: () => '', shouldShowProfileNudge: () => false, openCareQuestions: () => [], cname: () => '寧寧',
    _muneaSameCalendarDate: () => false, _muneaAskByHour: () => '', _muneaChattedTodayLine: () => '', _muneaNotChattedTodayLine: () => '平常的問候', _muneaHomeRelay: null, _homeMoodReply: null, _uncheckArm: null,
    PILL_SLOT_ORDER: ['早餐後', '午餐後', '晚餐後', '睡前'], medShowing: null, toast() {}, isLoggedIn: () => false, trackProductEvent() {}, pushFamilyFeed() {}, myFeedName: () => '', _lastMedFeed: { key: '', at: 0, lines: {} },
    refreshTaskProgress() {}, updateMedCount() {}, renderMedSlots() {}, homeCardCalm: () => true, localizedMedicationName: x => x };
  box.window = box; box.window.dispatchEvent = event => box.handleMedicationChange && box.handleMedicationChange(event);
  // 卡片第一則就是他眼前那一則
  box.renderCompanionGreeting = () => { box.top = box.buildHomeSlides(new Clock())[0]; };
  vm.createContext(box);
  vm.runInContext(read('web/src/medication.js'), box, { filename: 'medication.js' });
  const names = ['_muneaNextPillToday', '_muneaVisitWithinDays', '_visitDayShort', '_clock12', 'buildHomeSlides', 'homeTakenSlide', 'markDosesTaken', 'undoJustTaken', 'showDoseOnHome', 'holdPillRow', 'releasePillRow', 'popHomeNode', 'renderPillTask', 'handleMedicationChange', 'toggleTask'];
  const code = ['HOME_SLIDE_MAX', 'HOME_VISIT_DAYS', 'HOME_TAKEN_MS', 'PILL_HOLD_MS'].map(constant).join('') + 'var _homeTaken = null, _pillHold = 0;\n' + names.map(n => { const f = grab(n); if (!f) missing.push(n); return f; }).join('');
  vm.runInContext(code + '\n' + handler('#medTaken'), box, { filename: 'app.js' });
  box.renderCompanionGreeting();
  box.renderPillTask();
  return { box, node, pillRow, missing };
}
const MEDS = [{ id: 'm1', name: '血壓藥', time: '早餐後', days: '長期' }, { id: 'm2', name: '血脂藥', time: '晚餐後', days: '長期' }];

const tests = {
  'A 沒設藥的首頁有入口'() {
    const list = html.slice(html.indexOf('id="taskCard"'), html.indexOf('data-task="pill"'));
    assert(/id="firstMedRow"/.test(list), '「今天的計畫」第一列沒有加第一種藥的入口');
    assert.equal(zh['home.firstMedTitle'], '加第一種藥');
    assert.equal(phone().node('#firstMedRow').hidden, false, '沒設藥卻沒有露出入口');
    assert.equal(phone({ meds: MEDS }).node('#firstMedRow').hidden, true, '設過藥了入口還在');
    const go = handler('#firstMedRow');
    assert(go.includes('setReminders.click()') && /const setReminders = \$\('#medEntrySettings'\)/.test(app), '要走設定頁「用藥提醒」同一扇門');
  },
  'B 三個入口打勾，卡片都當場換'() {
    const entries = {
      寧寧卡: p => {
        const at = app.indexOf("e.target.closest('#bcTaken')");
        assert(at > 0, '寧寧卡沒有「我吃過了」');
        const run = app.slice(at, app.indexOf('return;\n    }', at)).match(/markDosesTaken\(.*\);/);
        assert(run, '寧寧卡那顆鍵沒有走共用的打勾動作');
        p.box._homeCard = { at: 0, slides: [p.box.top] };
        vm.runInContext(run[0], p.box);
      },
      提醒彈窗: p => {
        p.box.medShowing = { time: '早餐後', keys: ['早餐後|血壓藥'] };
        p.node('#medRemindModal').classList.add('show');
        p.node('#medTaken').click();
      },
      計畫列: p => p.box.toggleTask(p.pillRow),
    };
    const stuck = [];
    for (const [name, tap] of Object.entries(entries)) try {
      const p = phone({ meds: MEDS });
      assert.equal(p.box.top.title, '早餐的藥，吃了嗎？', `${name}：按之前`);
      tap(p);
      assert.equal(p.box.top.title, '記好了', `${name}按完，卡片還停在「${p.box.top.title}」`);
      assert(/晚餐/.test(p.box.top.body) && /18:30/.test(p.box.top.body), `${name}：要寫下一次什麼時候，現在是「${p.box.top.body}」`);
      p.box.toggleTask(p.pillRow);
      assert.equal(p.box.top.body, zh['home.hero.takenAll'], `${name}：最後一次吃完`);
    } catch (error) { stuck.push(error.message.split('\n')[0]); }
    assert(!stuck.length, stuck.join('\n'));
    // 他取消了那一筆：不可以還寫「記好了」
    const p = phone({ meds: MEDS.slice(0, 1) });
    p.box.toggleTask(p.pillRow);
    p.box.MuneaMedication.undoLast(p.box.loadMeds(), 'home-undo');
    assert.equal(p.box.top.title, '早餐的藥，吃了嗎？', '取消之後要回到還沒吃');
  },
  'C 恢復購買一定找得到'() {
    const plan = html.slice(html.indexOf('id="planModal"'), html.indexOf('id="planYes"'));
    const at = plan.indexOf('id="restoreBtn"');
    assert(at > 0, '方案頁裡沒有「恢復購買」');
    assert(!/<button[^>]*id="restoreBtn"[^>]*(hidden|display:\s*none)/.test(html), '「恢復購買」被藏起來了');
    const before = plan.slice(0, at);
    assert.equal((before.match(/<details/g) || []).length, (before.match(/<\/details>/g) || []).length, '「恢復購買」被收進要展開的地方');
    assert(plan.includes('id="planCancelBtn"') && plan.includes('id="planTopUpRow"') && plan.includes('id="planPick"'), '管理訂閱、加買分鐘、換方案要跟恢復購買在同一頁');
    assert(!/\$\('#restoreBtn'\)\.(hidden|style)|restore\.(hidden|style)/.test(app), '程式不可以把「恢復購買」藏起來');
    const css = read('web/src/styles.css');
    assert(!/#restoreBtn[^{}]*\{[^}]*display:\s*none/.test(css), '樣式不可以把「恢復購買」藏起來');
    // 設定頁只有一列進得去，那一列免費、付費、訪客都要在
    const row = html.slice(html.indexOf('id="planCard"'), html.indexOf('id="planCard"') + 1500).match(/<button[^>]*id="managePlanBtn"[^>]*>/);
    assert(row && !/hidden|display:\s*none/.test(row[0]), '設定頁沒有進方案頁的那一列');
    assert(!/#managePlanBtn[^{}]*\{[^}]*display:\s*none/.test(css), '有的人會看不到進方案頁的那一列');
    assert(handler('#restoreBtn').includes('MuneaStore.restore()'), '恢復購買要真的去問商店');
  },
  'D 家人今天的藥：沒有今天的資料就不出現數字'() {
    const code = grab('renderPersonMed');
    assert(code, '家人頁沒有「今天的藥」這一列');
    const show = vitals => {
      const nodes = {}, $ = id => nodes[id] || (nodes[id] = element(id));
      const box = { $, famVitalsFor: () => vitals, _todayISO: () => DAY, muneaT: word, Math };
      vm.runInNewContext(code + ';renderPersonMed("陳小姐")', box);
      return nodes['#famMed'].hidden ? null : nodes['#famMedLabel'].textContent + '｜' + nodes['#famMedValue'].textContent;
    };
    assert.equal(show({ med: { date: DAY, taken: 2, expected: 3 } }), '今天的藥｜2／3');
    assert.equal(show({ med: { date: DAY, taken: 5, expected: 3 } }), '今天的藥｜3／3', '不會出現 5／3');
    for (const [why, med] of [['他沒送用藥', undefined], ['空的', null], ['昨天送的', { date: '2026-12-28', taken: 2, expected: 3 }], ['今天沒有藥', { date: DAY, taken: 0, expected: 0 }], ['壞掉的資料', { date: DAY, taken: 'x', expected: 'y' }]]) {
      const said = show({ med });
      assert(said && !/\d/.test(said), `${why}：不該有數字，現在是「${said}」`);
    }
    assert(show({}).includes('今天還沒有紀錄'));
    assert.equal(show(null), null, '還沒連上的家人：整列不出現');
  },
  'E 回診三天內排第一則，14 天內排第二則，吃藥時間到吃藥優先'() {
    const visit = add => ({ title: '心臟科回診', dateISO: `2027-01-${String(add - 3 + 1).padStart(2, '0')}`, time: '10:00' });
    const order = add => phone({ visits: [visit(add)] }).box.buildHomeSlides(new Date(NOW)).map(s => s.kind).join();
    assert.equal(order(3), 'visit,greeting');
    assert.equal(order(4), 'greeting,visit', '還有 4 天以上只先提一下，不連占主卡');
    const near = phone({ visits: [visit(11)] }).box.buildHomeSlides(new Date(NOW))[1];
    assert.equal(near.title.replace(/\u00a0/g, ' '), '心臟科回診，還有 11 天');   // 「還有 11 天」用不斷行的空格，特大字才不會拆成兩行
    assert.equal(order(16), 'greeting', '還有 16 天，太早');
    const both = phone({ meds: MEDS, visits: [visit(8)] }).box;
    assert.equal(both.buildHomeSlides(new Date(NOW)).slice(0, 2).map(s => s.kind).join(), 'pill,visit');
  },
  'F 分鐘用完的待機畫面'() {
    const code = grab('chatOutOfMinutes') + grab('renderChatSay');
    assert(grab('chatOutOfMinutes'), '待機畫面不知道分鐘用完了');
    const look = ({ left = 0, signedIn = true, free = true, phase = 'idle', snap = false } = {}) => {
      const status = element('status'), chat = element('chat'), out = element('out');
      status.parentElement = element('line');
      chat.querySelector = sel => (sel === '.fn-status' ? status : null);
      const box = { document: { getElementById: id => ({ chat, chatOutBtn: out }[id] || null) }, window: { MMPLAN: { isFree: () => free } }, muneaT: word, chatPhase: () => phase, isLoggedIn: () => signedIn,
        POINTS: { serverRemaining: left }, _creditFromSnap: snap, isGatewayDeveloperProfile: () => false, chatDone: null, micMuted: false, chatSayState: '', captionsOn: false, CHAT_SAY_KEYS: {}, CHAT_SAY_OVER_CAPTION: new Set(), voiceRuntimeCopy: () => '', Number };
      vm.runInNewContext(code + ';renderChatSay()', box);
      return { say: status.textContent, button: out.hidden ? '' : out.textContent, swap: chat.classList.contains('no-minutes') };
    };
    assert.deepEqual(look(), { say: '分鐘用完了', button: '看看方案', swap: true });
    assert.deepEqual(look({ free: false }), { say: '分鐘用完了', button: '加買分鐘', swap: true });
    for (const [why, state] of [['還沒問到', { left: null }], ['上次留下來的舊數字', { snap: true }], ['還有分鐘', { left: 5 }], ['訪客', { signedIn: false }], ['通話中', { phase: 'call' }], ['撥號中', { phase: 'dialing' }]]) {
      const got = look(state);
      assert(got.say !== '分鐘用完了' && !got.button && !got.swap, `${why}：不可以說用完，也不可以把開始聊聊換掉`);
    }
    const door = handler('#chatOutBtn');
    assert(door.includes("'#managePlanBtn'") && door.includes("'#topUpBtn'") && !/connectCall|callToggle/.test(door), '要走現有的方案頁／加買分鐘，不碰撥號');
  },
  'G 時間只有一種寫法'() {
    assert(!/function (_clock24|fmtVisitTime)\(/.test(app), '另一種時間寫法還在');
    const box = { muneaLocale: () => 'zh-TW', Intl, Date, parseInt, isNaN, String };
    vm.runInNewContext(grab('_clock12'), box);
    assert.equal(box._clock12('14:30'), '14:30');
    assert.equal(box._clock12('00:05'), '00:05');
  },
  'I 還沒登入時，設定頁最上面就是登入'() {
    const order = signedIn => {
      const page = ['tiles', 'hero', 'list'];
      const at = name => ({ get nextElementSibling() { return nodes[page[page.indexOf(name) + 1]] || null; }, dataset: {}, closest: () => nodes.hero,
        after(x) { page.splice(page.indexOf(x.name), 1); page.splice(page.indexOf(name) + 1, 0, x.name); }, before(x) { page.splice(page.indexOf(x.name), 1); page.splice(page.indexOf(name), 0, x.name); }, name });
      const nodes = {}; ['tiles', 'hero', 'list'].forEach(n => { nodes[n] = at(n); });
      const code = grab('updateAuthUI').split("const setHero = ")[1].split("const status = ")[0];
      const box = { card: nodes.hero, signedIn, $: () => nodes.tiles };
      vm.runInNewContext('const setHero = ' + code + ';', box); vm.runInNewContext('{const setHero = ' + code + '}', box);
      return page.join();
    };
    assert.equal(order(false), 'hero,tiles,list');
    assert.equal(order(true), 'tiles,hero,list');
  },
  'J 寧寧卡一次只有一顆主按鈕，字剛換掉的那一下不算數'() {
    const paint = grab('paintHomeCard');
    const pick = paint.slice(paint.indexOf('const buttons = '), paint.indexOf("card.classList.toggle('has-relay'"));
    const shown = slide => {
      const node = { '#startCall': { hidden: false }, '#bcTaken': { hidden: true }, '#bcVisit': { hidden: true } };
      const box = { $: id => node[id], slide, _homeCard: {}, performance: { now: () => 5 } };
      vm.runInNewContext(pick, box);
      return Object.keys(node).filter(id => !node[id].hidden).join();
    };
    assert.equal(shown({ kind: 'greeting' }), '#startCall');
    assert.equal(shown({ kind: 'visit' }), '#bcVisit');
    assert.equal(shown({ kind: 'pill', due: ['早餐後|血壓藥'] }), '#bcTaken');
    assert.equal(shown({ kind: 'pill' }), '#startCall');
    assert(/closest\('\.video-btn'\) && performance\.now\(\) - \(_homeCard\.swappedAt \|\| 0\) < 700\) \{ e\.stopPropagation\(\)/.test(app), '卡片剛翻過來那一下還是會按到');
    assert(!/kind: 'visit',[\s\S]{0,900}?\blink:/.test(grab('buildHomeSlides')), '回診那一則又多了一個小連結');
  },
  'K 按錯了：只收回剛剛那一下記的，家人那則一起拿掉'() {
    const two = [{ id: 'a', name: '血壓藥', time: '早餐後', days: '長期' }, { id: 'b', name: '魚油', time: '早餐後', days: '長期' }, { id: 'c', name: '血脂藥', time: '晚餐後', days: '長期' }];
    const p = phone({ meds: two }), M = p.box.MuneaMedication, count = () => M.daySummary(DAY, two).taken;
    const feed = [];
    p.box.pushFamilyFeed = text => { feed.push(text); return text; };
    p.box.loadFeed = () => feed;
    p.box.removeFamilyFeedItem = at => feed.splice(at, 1);
    p.box.markDosesTaken(p.box.top.due);
    assert.deepEqual([count(), p.box.top.kind, p.box.top.link, feed.length], [2, 'taken', '按錯了', 1]);
    p.box.undoJustTaken();
    assert.deepEqual([count(), p.box.top.kind, feed.length], [0, 'pill', 0], '同一餐兩種藥要一起收回，家人那則也要拿掉');
    p.box.markDosesTaken(p.box.top.due);
    M.markNext(two, 'home');   // 接著又記了晚餐那筆（同一秒內算同一下）
    assert.equal(count(), 3);
    vm.runInContext('_homeTaken.at -= 5000', p.box);
    M.undoLast(two, 'home-undo'); M.markNext(two, 'home');
    p.box.undoJustTaken();
    assert.equal(count(), 2, '只收回最後那一下，早餐記好的不能動');
  },
  'L 看用藥不會動到紀錄；記的是按的那一筆'() {
    const p = phone({ meds: MEDS }), M = p.box.MuneaMedication, opened = [];
    const marks = () => M.dayEvents(MEDS, DAY).map(event => event.status === 'taken').join();
    const at = html.indexOf('window.MMMEDCLICK='), tap = html.slice(at, html.indexOf('\n', at));
    Object.assign(p.box, { mmMeds: () => MEDS, mmSlots: meds => M.slotsFor(meds, DAY), mmDoneMap: () => ({}), __muneaOpenMedToday: () => opened.push(1) });
    vm.runInContext(tap, p.box);
    for (let i = 0; i < 4; i += 1) p.box.MMMEDCLICK();
    assert.deepEqual([marks(), opened.length], ['false,false', 4], '點那一格就改到紀錄了');
    const clock = { now: 0 }, list = p.node('#medTodayList');
    p.box.document.querySelectorAll = () => [];
    vm.runInContext('var _medTodayLast = { key: "", at: 0 };' + ['renderMedToday', 'pressMedToday'].map(grab).join(''), p.box);
    vm.runInContext('Date.now = () => __clock.now', Object.assign(p.box, { __clock: clock }));
    const press = (i, to) => p.box.pressMedToday({ dataset: { dose: M.dayEvents(MEDS, DAY)[i].doseKey, to } });
    clock.now = 10000; press(1, 'taken');
    assert.equal(marks(), 'false,true', '按晚餐要記晚餐，不是記下一筆');
    assert(/記好了/.test(list.innerHTML) && /還沒記錄/.test(list.innerHTML) && /按錯了/.test(list.innerHTML), '記過、沒記過要分得出來，不能只靠顏色');
    clock.now += 200; press(1, 'scheduled');
    assert.equal(marks(), 'false,true', '連按兩下，剛記好又收回去了');
    clock.now += 100; press(0, 'taken');
    assert.equal(marks(), 'true,true', '換按另一種藥不用等');
    clock.now += 5000; press(1, 'scheduled');
    assert.equal(marks(), 'true,false', '收回晚餐，早餐不能動');
  },
  'M 晚上才加的早餐藥從明天算'() {
    const med = { id: 'n', name: '血壓藥', time: '早餐後', days: '長期' };
    const p = phone({ meds: [med], now: '2026-12-29T20:00:00' });
    Object.assign(p.box, { careClockMinutes: clock => Number(clock.slice(0, 2)) * 60 + Number(clock.slice(3)), MuneaMedicationScheduleI18n: { durationDays: () => null } });
    p.box.localStorage.removeItem('munea.medStartDates.v1');
    vm.runInContext(['careDayKey', 'startMedCourse'].map(grab).join(''), p.box);
    p.box.startMedCourse(med);
    assert.equal(p.box.MuneaMedication.slotsFor([med], DAY).length, 0, '今天早就過了的早餐，被算成漏一次');
    assert.equal(p.box.MuneaMedication.slotsFor([med], '2026-12-30').length, 1);
    const said = {}, start = html.indexOf('window.MMMED=function(period){'), code = html.slice(start, html.indexOf('\n};', start) + 3);
    const nodes = {}, box = { document: { getElementById: id => nodes[id] || (nodes[id] = Object.assign(element(id), { setAttribute: (k, v) => { said[k] = v; } })) },
      muneaUiT: word, mmMeds: () => [med], mmSlots: () => [], mmDoneMap: () => ({}), __muneaMedStartsText: () => '明天開始' };
    box.window = box;
    vm.runInNewContext(code + ';MMMED("today")', box);
    assert.deepEqual([nodes.medNum.textContent, nodes.medSub.textContent, said['aria-label']], ['', '明天開始', '用藥 明天開始']);
  },
  'M 今天一次都不用吃，就不可以說都完成了'() {
    const cases = {
      明天才開始: { id: 'n', name: '血壓藥', time: '早餐後', days: '長期', startDate: '2026-12-30' },
      療程昨天吃完: { id: 'f', name: '感冒藥', time: '早餐後', days: '7 天', startDate: '2026-12-22' },
    };
    for (const [name, med] of Object.entries(cases)) {
      const p = phone({ meds: [med] });
      assert.equal(p.box.MuneaMedication.slotsFor([med], DAY).length, 0, `${name}：題目出錯，今天應該沒有`);
      assert(!p.pillRow.classList.contains('done') && p.pillRow.style.display === 'none',
        `${name}：首頁打了勾寫「${p.node('#pillTitle').textContent}・${p.node('#pillSub').textContent}」，散步走完會跟家人說今天都完成了`);
      assert.equal(p.node('#firstMedRow').hidden, true, `${name}：已經有設藥，不用再請他加第一種`);
    }
    assert.notEqual(phone({ meds: MEDS }).pillRow.style.display, 'none', '今天有藥要吃，那一列不能不見');
  },
  async 'N 提醒不會響就不說會提醒你'() {
    const quiet = element('q'), promise = element('p');
    const paint = async (note, meds) => {
      const box = { $: () => quiet, document: { querySelector: () => promise }, loadMeds: () => meds, window: { MuneaNotify: { notRingingNote: async () => note } } };
      vm.runInNewContext(grab('paintMedQuiet'), box);
      await box.paintMedQuiet();
      return [quiet.hidden, promise.hidden];
    };
    assert.deepEqual(await paint('不會響', MEDS), [false, true], '不會響：要講實話，「手機會通知你」那句要收起來');
    assert.deepEqual(await paint('', MEDS), [true, false], '會響：不要多一塊');
    assert.deepEqual(await paint('不會響', []), [true, false], '還沒設藥先不講');
    const add = handler('#medAddBtn');
    assert(/quiet \? muneaT\('medicationManager\.quietSaved'/.test(add) && /notRingingNote\('medication'\)\.then\(say/.test(add), '存好那句還是一律說「會提醒你」');
    assert(!/會提醒你/.test(zh['medicationManager.quietSaved']));
  },
  async 'N 看提醒會不會響，不能變成一直問手機'() {
    // 跟手機上一樣：每問一次通知狀態，就會再收到一次「通知狀態」的消息
    const wired = app.match(/addEventListener\('munea:notification-permission', ([^\n]*)\);/)[1];
    const waiting = []; let asked = 0, status = 'not_determined';
    const box = { $: () => element('q'), document: { querySelector: () => element('p') }, loadMeds: () => MEDS, setTimeout: fn => waiting.push(fn) };
    box.window = { MuneaNotify: { notRingingNote: async () => { asked += 1; box.heard({ detail: { status } }); return ''; } } };
    vm.runInNewContext((app.includes('function recheckMedQuiet(') ? "let _medQuietPermission = '';" + grab('recheckMedQuiet') : '') + grab('paintMedQuiet') + ';heard = ' + wired, box);
    const settle = async () => { for (let i = 0; i < 12 && waiting.length; i++) { waiting.shift()(); await new Promise(done => setImmediate(done)); } };
    box.heard({ detail: { status } }); await settle();
    assert(asked <= 2 && !waiting.length, '通知狀態沒變，卻一直問手機：會耗電，讀螢幕的工具也會停不下來');
    const before = asked; status = 'authorized';
    box.heard({ detail: { status } }); await settle();
    assert(asked > before && asked <= before + 2, '他剛打開通知，那一列要跟著更新');
  },
  'H 回報問題不問哪一區'() {
    assert(!/id="fbCats?(Wrap)?"/.test(html), '「是哪一區的問題」還在');
    assert(handler('#fbSend').includes("const cat = _fbType === 'bug' ? '其他' : '';"), '沒有分類可選時，要給後台一個固定的值');
  },
};

(async () => {
let failed = 0;
for (const [name, run] of Object.entries(tests)) {
  try { await run(); console.log('PASS ' + name); }
  catch (error) { failed += 1; console.log('FAIL ' + name + '\n     ' + String(error.message).split('\n').slice(0, 6).join('\n     ')); }
}
console.log(failed ? `減法那一批：${failed}／${Object.keys(tests).length} 項沒過` : 'PASS 減法那一批畫面');
process.exit(failed ? 1 : 0);
})();

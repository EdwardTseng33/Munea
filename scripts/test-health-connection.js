const assert = require('assert');
const fs = require('fs');
const vm = require('vm');
const styles = fs.readFileSync('web/src/styles.css', 'utf8');

assert.match(
  styles,
  /\.cn-row\s*\{[^}]*display:\s*grid;[^}]*grid-template-columns:\s*48px minmax\(0,\s*1fr\)/,
  'The health card must keep a readable copy column beside the icon in every language at App XL (button on its own row)',
);
assert.match(
  styles,
  /\.cn-btn\s*\{[^}]*grid-column:\s*1 \/ -1;/,
  'The health connect button must sit below the copy so long text is never squeezed',
);

const values = new Map([['munea.health.last', '{"kept":true}']]);
global.localStorage = {
  getItem: key => values.has(key) ? values.get(key) : null,
  setItem: (key, value) => values.set(key, String(value)),
  removeItem: key => values.delete(key),
};

function element(label) {
  const classes = new Set();
  return {
    textContent: label || '',
    dataset: {},
    attributes: {},
    listeners: {},
    classList: {
      add: name => classes.add(name),
      remove: name => classes.delete(name),
      toggle: (name, on) => on ? classes.add(name) : classes.delete(name),
      contains: name => classes.has(name),
    },
    setAttribute(name, value) { this.attributes[name] = value; },
    addEventListener(name, handler) { this.listeners[name] = handler; },
  };
}

const elements = {
  cnHealthBtn: element('連接'),
  healthSettingsState: element(),
  healthSettingsStateLabel: element('未連接'),
  cnHealthDetail: element(),
  cnHealthHelp: element(),
  cnHealthReadState: element(),
};
elements.cnHealthBtn.dataset.label = '連接';

let summaryReads = 0;
let historyReads = 0;
let emptySummary = false;   // 模擬「授權過了、但一項都讀不到」
let summaryThrows = '';     // 模擬讀取整個失敗（要跟「沒資料」分得開）
let summaryErrors = null;   // 模擬原生端逐項回報的錯誤
let summaryErrorsKeepValues = false;
let openedHealthApp = 0;
global.document = {
  getElementById: id => elements[id] || null,
  addEventListener: () => {},
  removeEventListener: () => {},
  visibilityState: 'visible',
};
global.CustomEvent = function (name, options) { this.type = name; this.detail = options.detail; };
global.window = global;
window.dispatchEvent = () => {};
const windowListeners = {};
window.addEventListener = (name, handler) => { (windowListeners[name] = windowListeners[name] || []).push(handler); };
let consentPending = true;   // 還沒按過資料使用同意
window.__muneaDataConsentPending = () => consentPending;
window.__muneaSetHealth = () => {};
window.__muneaSetSteps = () => {};
window.__muneaSetHealthHistory = () => {};
window.Capacitor = {
  isNativePlatform: () => true,
  Plugins: { Health: {
    requestAuthorization: async () => ({ granted: true, available: true }),
    getSummary: async () => { summaryReads += 1; if (summaryThrows) throw new Error(summaryThrows); if (summaryErrors) return summaryErrorsKeepValues ? { available: true, steps: 1234, fields: ['steps'], errors: summaryErrors } : { available: true, fields: [], errors: summaryErrors }; return emptySummary ? { available: true, fields: [], errors: [] } : { available: true, steps: 1234, fields: ['steps'], errors: [] }; },
    getHistory: async () => { historyReads += 1; return { available: true, days: [] }; },
    openHealthApp: async () => { openedHealthApp += 1; return { opened: true }; },
  } },
};

vm.runInThisContext(fs.readFileSync('web/src/health.js', 'utf8'), { filename: 'health.js' });

(async () => {
  assert.strictEqual(MuneaHealth.connected(), false);
  assert.strictEqual(elements.cnHealthBtn.textContent, '連接');
  assert.strictEqual(elements.healthSettingsStateLabel.textContent, '未連接');

  // 還沒同意（或按了不同意）：開 App、切回來都不可以讀手機的健康資料，也不可以在手機留下任何一筆
  // （2026-12-22：同意畫面還蓋著就把步數、心跳、血壓讀出來存了；資安檢測 4.1.2.1.1／4.1.2.1.2）
  const before = JSON.stringify([...values]);
  MuneaHealth.boot();
  await MuneaHealth.refresh({ force: true });
  await new Promise(resolve => setTimeout(resolve, 1));
  assert.strictEqual(summaryReads, 0, 'health data must not be read before the user agrees');
  assert.strictEqual(JSON.stringify([...values]), before, 'nothing may be stored before the user agrees');
  // 按同意之後要自己補讀一次：重裝過、iPhone 授權還在的人不用再按一次「連接」
  consentPending = false;
  (windowListeners['munea:data-consent-given'] || []).forEach(handler => handler());
  await new Promise(resolve => setTimeout(resolve, 1));
  assert.ok(summaryReads > 0, 'agreeing must trigger the read that was held back');
  assert.strictEqual(MuneaHealth.connected(), true);
  // 下面照舊從「沒連過」開始驗
  MuneaHealth.disconnect();
  ['munea.health.askedAt', 'munea.health.disconnectedAt', 'munea.devicesOn', 'munea.health.hasData'].forEach(key => values.delete(key));
  await new Promise(resolve => setTimeout(resolve, 1));
  summaryReads = 0; historyReads = 0;

  const result = await MuneaHealth.connect();
  await new Promise(resolve => setTimeout(resolve, 1));
  assert.strictEqual(result.ok, true);
  assert.strictEqual(MuneaHealth.connected(), true);
  assert.strictEqual(elements.cnHealthBtn.textContent, '解除連接');
  assert.strictEqual(elements.healthSettingsStateLabel.textContent, '已連接');
  assert.strictEqual(summaryReads, 1);
  assert.strictEqual(historyReads, 1);

  await Promise.all([
    MuneaHealth.refresh({ force: true }),
    MuneaHealth.refresh({ force: true }),
    MuneaHealth.refresh({ force: true }),
  ]);
  assert.strictEqual(summaryReads, 2, 'concurrent HealthKit refreshes must share one native request');
  assert.strictEqual(historyReads, 2, 'concurrent HealthKit history reads must share one native request');
  await MuneaHealth.refresh();
  MuneaHealth.boot();
  await new Promise(resolve => setTimeout(resolve, 1));
  assert.strictEqual(summaryReads, 2, 'cooldown must suppress repeated startup/auth refreshes');
  assert.strictEqual(historyReads, 2, 'cooldown must suppress repeated history reads');
  const savedHistory = values.get('munea.health.last');

  const click = elements.cnHealthBtn.listeners.click;
  const event = { preventDefault() {}, stopImmediatePropagation() {} };
  click(event);
  assert.strictEqual(elements.cnHealthBtn.textContent, '再按一次解除');
  click(event);
  await new Promise(resolve => setTimeout(resolve, 1));
  assert.strictEqual(MuneaHealth.connected(), false);
  assert.strictEqual(elements.cnHealthBtn.textContent, '連接');
  assert.strictEqual(elements.healthSettingsStateLabel.textContent, '未連接');
  assert.strictEqual(values.get('munea.health.last'), savedHistory);

  await MuneaHealth.refresh();
  assert.strictEqual(summaryReads, 2, 'disconnect must stop future HealthKit reads');

  const translated = {
    'health.connect': 'Connect',
    'health.notConnected': 'Not connected',
    'health.availableDetail': 'Available health data',
    'health.notConnectedHelp': 'Connect to sync new health data.',
    'health.reconnectHelp': 'Open Health to turn Munea back on.',
  };
  window.MuneaI18n = {
    t: (key, values, fallback) => translated[key] || fallback,
  };
  MuneaHealth.renderConnectionState();
  assert.strictEqual(elements.cnHealthBtn.textContent, 'Connect');
  assert.strictEqual(elements.healthSettingsStateLabel.textContent, 'Not connected');
  assert.strictEqual(elements.cnHealthDetail.textContent, 'Available health data');
  assert.strictEqual(elements.cnHealthHelp.textContent, 'Open Health to turn Munea back on.',
    '斷線後已經問過授權，說明要走「帶你去健康 App」那句，不是第一次那句');

  window.MuneaI18n = null;   // 回到中文預設字，接著驗「讀不到資料」這條路

  // 使用者只有兩種狀態＋一個動作：未連接 / 已連接 / 解除連接。
  // 「已連接」＝真的讀得到資料；讀不到就是未連接，不另外發明狀態給使用者理解。
  const clickMain = () => elements.cnHealthBtn.listeners.click({ preventDefault() {}, stopImmediatePropagation() {} });

  // ① 連了卻一項都讀不到 → 對使用者就是「未連接」，按鍵維持「連接」
  emptySummary = true;
  const again = await MuneaHealth.connect();
  await new Promise(resolve => setTimeout(resolve, 1));
  assert.strictEqual(again.empty, true, '一項都讀不到必須回報 empty');
  assert.strictEqual(MuneaHealth.uiState(), 'off', '讀不到就是未連接，不得多發明一種狀態');
  assert.strictEqual(elements.healthSettingsStateLabel.textContent, '未連接');
  assert.strictEqual(elements.cnHealthBtn.textContent, '連接', '按鍵一律只有「連接」或「解除連接」兩種字');
  assert.strictEqual(elements.cnHealthBtn.dataset.action, 'openHealth',
    '授權視窗只跳一次，之後按「連接」要直接帶去健康 App');
  assert.ok(/健康/.test(elements.cnHealthHelp.textContent), '說明要講清楚去哪裡打開');
  assert.ok(!MuneaHealth.hasAnyValue({ available: true }), '空摘要不得算成有資料');
  assert.ok(
    Object.values(MuneaHealth.metricStates()).every(state => state === 'empty'),
    '讀不到時每一項都必須標成 empty，不得沿用舊值繼續宣稱',
  );
  assert.strictEqual(openedHealthApp, 0, '沒按按鍵之前不得自己跳去健康 App');
  clickMain();
  await new Promise(resolve => setTimeout(resolve, 1));
  assert.strictEqual(openedHealthApp, 1, '按「連接」必須帶去健康 App');
  assert.ok(/一項都沒有/.test(elements.cnHealthReadState.textContent), '讀取實況要讓人確定到底讀到沒');

  // ② 讀得到 → 已連接，按鍵變「解除連接」，說明講明它不會收回 iPhone 授權
  emptySummary = false;
  await MuneaHealth.refresh({ force: true });
  await new Promise(resolve => setTimeout(resolve, 1));
  assert.strictEqual(MuneaHealth.uiState(), 'on');
  assert.strictEqual(elements.healthSettingsStateLabel.textContent, '已連接');
  assert.strictEqual(elements.cnHealthBtn.textContent, '解除連接');
  assert.strictEqual(elements.cnHealthBtn.dataset.action, 'disconnect');
  assert.ok(/授權還是開著/.test(elements.cnHealthHelp.textContent), '解除連接必須講明 iPhone 授權沒被收回');
  assert.ok(/步數/.test(elements.cnHealthReadState.textContent), '讀取實況要列出讀到哪幾項');

  // ③ 本來讀得好好的、這次讀失敗 → 維持「已連接」。
  //    連線狀態沒有變，只是這一次沒讀到；跳成「未連接」等於謊報。
  //    失敗原因只寫在實況行給我們查，不變成使用者要理解的第三種狀態。
  summaryThrows = '健康資料暫時無法取得';
  await MuneaHealth.refresh({ force: true });
  await new Promise(resolve => setTimeout(resolve, 1));
  assert.strictEqual(MuneaHealth.uiState(), 'on', '偶發讀取失敗不得把已連接誤報成未連接');
  assert.strictEqual(elements.healthSettingsStateLabel.textContent, '已連接');
  assert.strictEqual(elements.cnHealthBtn.textContent, '解除連接');
  assert.ok(/健康資料暫時無法取得/.test(elements.cnHealthReadState.textContent), '失敗原因要留在實況行給我們查');

  // ④ 但「從頭到尾沒讀到過、而且讀失敗」→ 就是未連接（不能因為失敗過就宣稱已連接）
  MuneaHealth.disconnect();
  values.set('munea.devicesOn', '1');
  await MuneaHealth.refresh({ force: true });
  await new Promise(resolve => setTimeout(resolve, 1));
  assert.strictEqual(MuneaHealth.uiState(), 'off', '沒讀到過又讀失敗，必須是未連接');
  summaryThrows = '';

  // ④之二 2026-12-24 模擬器走真流程抓到：還沒問過授權，開 App 先探一次就被系統回「還沒授權」，
  //    連接頁於是對第一次來的人顯示一整段英文錯誤。還沒問過＝不是失敗，那一行要空著、收起來。
  const askedAt = values.get('munea.health.askedAt');
  const notAsked = ['steps', 'hr', 'spo2', 'bpSys', 'bpDia', 'sleep'].map(k => `${k}: Authorization not determined`);
  const freshNow = Date.now;
  Date.now = () => freshNow() + 30000;              // 跳過探測冷卻
  try {
    MuneaHealth.disconnect();
    ['munea.health.disconnectedAt', 'munea.devicesOn', 'munea.health.askedAt'].forEach(k => values.delete(k));
    summaryErrors = notAsked;
    let before = summaryReads;
    await MuneaHealth.refresh({ force: true });
    await new Promise(resolve => setTimeout(resolve, 1));
    assert.strictEqual(summaryReads, before + 1, '這一段要真的探過一次才算數');
    assert.strictEqual(elements.cnHealthReadState.textContent, '', '還沒問過授權，不可以把系統的英文錯誤給人看');
    assert.strictEqual(elements.cnHealthReadState.hidden, true, '沒有話要說的時候，那一行要整行收起來');

    // 問過了、一項都沒讀到、系統又真的回錯 → 照實說讀取失敗
    values.set('munea.health.askedAt', '1');
    values.set('munea.devicesOn', '1');
    await MuneaHealth.refresh({ force: true });
    await new Promise(resolve => setTimeout(resolve, 1));
    assert.ok(/讀取失敗/.test(elements.cnHealthReadState.textContent), '問過之後還讀不到，就要說讀取失敗');

    // 讀到幾項、只有一項出錯 → 講讀到哪幾項，不可以整行變成失敗
    summaryErrors = ['spo2: temporarily unavailable'];
    summaryErrorsKeepValues = true;
    await MuneaHealth.refresh({ force: true });
    await new Promise(resolve => setTimeout(resolve, 1));
    assert.ok(/讀到：.*步數/.test(elements.cnHealthReadState.textContent), '有讀到的就要列出來');
    assert.ok(!/讀取失敗/.test(elements.cnHealthReadState.textContent), '一項出錯不等於整次失敗');
  } finally {
    Date.now = freshNow;
    summaryErrors = null; summaryErrorsKeepValues = false;
    if (askedAt === undefined) values.delete('munea.health.askedAt'); else values.set('munea.health.askedAt', askedAt);
  }
  // 今天還沒走路時，蘋果的步數統計回的是「錯誤：沒有資料」；原生端要當成沒資料，不可以報成讀取失敗
  assert.match(fs.readFileSync('ios/App/App/HealthPlugin.swift', 'utf8'), /HKError\)\?\.code == \.errorNoData \{ return \}/,
    '今天還沒有步數不是讀取失敗');

  // ⑤ 2026-11-15 Edward 真機回報「我連接了，App 裡卻沒有顯示健康資料」。
  //    重裝後登入當下探一次讀不到（項目還沒開）；他去健康 App 把項目打開再切回來，
  //    必須再探一次並自動接回——不可以因為「這次啟動已經探過了」就永遠不讀。
  MuneaHealth.disconnect();
  values.delete('munea.health.disconnectedAt');   // 模擬重裝：旗子與解除紀錄都被清掉
  values.delete('munea.devicesOn');
  const healthEvents = [];
  window.dispatchEvent = ev => { healthEvents.push(ev); };
  const realNow = Date.now;
  let clockSkew = 60000;                            // 先跳過前面留下的讀取冷卻
  Date.now = () => realNow() + clockSkew;
  try {
    emptySummary = true;
    let readsBefore = summaryReads;
    await MuneaHealth.refresh({ force: true });     // 第一次探：項目還沒開
    await new Promise(resolve => setTimeout(resolve, 1));
    assert.strictEqual(summaryReads, readsBefore + 1, '沒立旗子時要先探一次');
    assert.strictEqual(MuneaHealth.connected(), false, '探不到值不得把人標成已連接');
    assert.ok(/一項都沒有/.test(elements.cnHealthReadState.textContent),
      '探測讀不到也要留下「幾點讀過、一項都沒有」——這是他判斷是不是項目沒開的唯一線索');

    emptySummary = false;                           // 他去健康 App 把項目打開了
    readsBefore = summaryReads;
    await MuneaHealth.refresh({ force: true });     // 馬上切回來：還在冷卻期，不重複打擾原生層
    assert.strictEqual(summaryReads, readsBefore, '15 秒冷卻期內不重複探測');
    clockSkew += 20000;                             // 過了冷卻期再切回來
    await MuneaHealth.refresh({ force: true });
    await new Promise(resolve => setTimeout(resolve, 1));
    assert.strictEqual(MuneaHealth.connected(), true,
      '同一次啟動裡，第一次探不到、之後項目打開了，回到前景必須自動接回');
    assert.strictEqual(MuneaHealth.uiState(), 'on');
    assert.strictEqual(elements.healthSettingsStateLabel.textContent, '已連接');

    // 開 App 時沒立旗子也要探一次（重裝後授權可能還在）；他自己按過解除的不准接回。
    MuneaHealth.disconnect();
    values.delete('munea.health.disconnectedAt');
    clockSkew += 120000;
    readsBefore = summaryReads;
    MuneaHealth.boot();
    await new Promise(resolve => setTimeout(resolve, 5));
    assert.ok(summaryReads > readsBefore, '開 App 時沒立旗子也要探一次，不能等使用者自己切出去再切回來');
    assert.strictEqual(MuneaHealth.connected(), true);
    MuneaHealth.disconnect();                       // 這次是他自己按的：留下解除紀錄
    clockSkew += 120000;
    readsBefore = summaryReads;
    MuneaHealth.boot();
    await new Promise(resolve => setTimeout(resolve, 5));
    assert.strictEqual(summaryReads, readsBefore, '他自己按過解除連接，開 App 不准自動接回');

    // ⑥ 2026-12-22：解除之後他自己再按「連接」，授權還在就要當場接回，不用去健康 App 繞一圈。
    let openedBefore = openedHealthApp;
    assert.strictEqual(elements.cnHealthBtn.dataset.action, 'openHealth');
    clickMain();
    await new Promise(resolve => setTimeout(resolve, 5));
    assert.strictEqual(MuneaHealth.uiState(), 'on', '解除後再按「連接」必須接得回來');
    assert.strictEqual(elements.healthSettingsStateLabel.textContent, '已連接');
    assert.strictEqual(openedHealthApp, openedBefore, '讀得到就不必帶去健康 App');

    //    解除之後項目被關掉：按「連接」帶去健康 App；他打開項目、切回來就要自己接上。
    MuneaHealth.disconnect();
    await new Promise(resolve => setTimeout(resolve, 5));
    emptySummary = true;
    clickMain();
    await new Promise(resolve => setTimeout(resolve, 5));
    assert.strictEqual(openedHealthApp, openedBefore + 1, '讀不到才帶去健康 App');
    assert.strictEqual(MuneaHealth.uiState(), 'off');
    emptySummary = false;
    clockSkew += 20000;
    await MuneaHealth.refresh({ force: true });     // 切回沐寧
    await new Promise(resolve => setTimeout(resolve, 5));
    assert.strictEqual(MuneaHealth.uiState(), 'on', '從健康 App 回來必須接得上，不可以被之前的解除紀錄擋住');

    // 2026-12-22 安卓模擬器走出來的：按「連接」被帶去開項目，十秒內就開好切回來——
    // 探測冷卻是 15 秒，切回來那一次被擋掉，畫面一直停在「未連接」，要再切出去一次才會好。
    // （上面那段先把時鐘往前撥 20 秒才切回來，所以沒抓到。）
    clockSkew += 60000;
    MuneaHealth.disconnect();
    await new Promise(resolve => setTimeout(resolve, 5));
    emptySummary = true;
    openedBefore = openedHealthApp;
    clickMain();                                    // 先直接讀一次：讀不到 → 帶他去開項目
    await new Promise(resolve => setTimeout(resolve, 5));
    assert.strictEqual(openedHealthApp, openedBefore + 1, '讀不到要帶他去開項目');
    assert.strictEqual(MuneaHealth.uiState(), 'off', '項目還沒開，不可以說已連接');
    emptySummary = false;
    clockSkew += 5000;                              // 五秒就開好
    await MuneaHealth.refresh({ force: true });     // 切回沐寧
    await new Promise(resolve => setTimeout(resolve, 5));
    assert.strictEqual(MuneaHealth.uiState(), 'on', '是我們帶他去開項目的，切回來那一次一定要讀，不可以被 15 秒冷卻擋掉');

    // 診斷事件：只有「讀到哪幾項、有沒有錯」，不可以帶任何數值出去。
    const reads = healthEvents.filter(ev => ev && ev.type === 'munea:health-read');
    assert.ok(reads.length >= 2, '每次真的讀過都要發診斷事件，後台才看得到手機讀到了什麼');
    reads.forEach(ev => {
      assert.deepStrictEqual(Object.keys(ev.detail).sort(), ['connected', 'fields', 'hasError', 'trigger'],
        '診斷事件只准帶這四個欄位');
      assert.ok(ev.detail.fields.every(name => typeof name === 'string'), '診斷事件只能帶項目名稱，不能帶數值');
    });
    assert.ok(reads.some(ev => ev.detail.fields.length === 0), '讀不到的那一次也要回報（空清單）');
    assert.ok(reads.some(ev => ev.detail.fields.indexOf('steps') >= 0), '讀到的項目名稱要回報');
  } finally {
    Date.now = realNow;
    window.dispatchEvent = () => {};
  }

  // 2026-07-31 Edward 實測回報：健康 App 顯示已授權、沐寧卻說未連結。
// 根因＝「已連結」看的是我們自己存在手機裡的旗子，重裝就被清掉；
// 但蘋果的授權還在（那個視窗一輩子只跳一次、補不回來）。
// 這幾條守住「自動接回」的三個分寸。
const healthSrc = fs.readFileSync('web/src/health.js', 'utf8');
assert.match(healthSrc, /relinkIfAlreadyAuthorized/, '缺少重裝後自動接回');
assert.match(healthSrc, /async function relinkIfAlreadyAuthorized\(\) \{\s*if \(connected\(\)\) return false;/,
  '自動接回不可以在已連線時執行');
assert.match(healthSrc, /Date\.now\(\) - relinkLastAt < RELINK_COOLDOWN_MS\) return false;/,
  '自動接回要有冷卻（不重複打擾原生層）');
assert.ok(!/relinkTried/.test(healthSrc),
  '自動接回不可以「一次啟動只試一次」——探不到之後他去健康 App 打開項目，這次啟動就再也接不回來');
assert.ok(!/if \(available\(\) && connected\(\)\) \{ refresh\(\); \}/.test(healthSrc),
  '開 App 時不可以要求先立旗子才讀——重裝過的人旗子是空的、授權可能還在');
assert.match(healthSrc, /munea\.health\.disconnectedAt[\s\S]{0,120}return false/,
  '他自己按過解除連接卻被自動接回——那是他的決定、不是重裝造成的失憶');
assert.match(healthSrc, /if \(!hasAnyValue\(s\)\) return false;/,
  '沒真的讀到值就把人標成已連線');

/* 2026-11-15 Edward 真機回報「連了卻沒資料」：後台要看得到手機讀到了什麼、上傳有沒有被拒收 */
const appSrc = fs.readFileSync('web/src/app.js', 'utf8');
assert.match(appSrc, /addEventListener\('munea:health-read'[\s\S]{0,900}?trackProductEvent\('health_read'/,
  'app.js 要把健康讀取診斷記成 health_read 事件');
{
  const block = appSrc.slice(appSrc.indexOf("addEventListener('munea:health-read'"));
  const body = block.slice(0, block.indexOf('});') + 3);
  assert.ok(!/\b(steps|hr|spo2|bpSys|bpDia|sleepHours)\s*:/.test(body),
    'health_read 事件只准帶項目名稱與狀態，不可以把健康數值送出去');
}
assert.match(appSrc, /async function postFamilyKey\([\s\S]{0,900}?response\.data\.ok === true;\s*if \(!ok\) noteFamilySyncRejected\(key, response\.status\)/,
  '家庭狀態上傳被後端拒收時必須留紀錄——2026-11-07 健康資料上傳被回 403，沒有任何人知道');
assert.match(appSrc, /function noteFamilySyncRejected\(key, status\)[\s\S]{0,500}?trackProductEvent\('family_sync_rejected', \{ stateKey: String\(key\), httpStatus:/,
  '拒收紀錄只帶鑰匙名與狀態碼，不帶內容');

/* 2026-08-01 Edward 實機回報的三件事，各留一道門 */

const html = fs.readFileSync('web/index.html', 'utf8');

// ① 那行說明的文字是程式依狀態算出來的（四種說法）。掛了 data-i18n 之後，語言每次重新套用
//    就把它蓋回「目前未同步」——不管連沒連、讀到沒讀到，畫面永遠寫著同一句假話。
assert.match(html, /id="cnHealthHelp"(?![^>]*data-i18n)/,
  '健康說明那行不可以掛 data-i18n——翻譯層會把程式算出來的真話蓋成寫死的預設句');
assert.ok(!/data-i18n="health\.helpNotSynced"/.test(html),
  'health.helpNotSynced 是程式從來不用的死文案，不可以綁回畫面上');

// ② 使用者常常是自己從桌面開健康 App 改設定再切回來，那條路以前沒人在聽，
//    畫面就停在改之前的狀態，看起來像「我明明開了它還說沒連」。
assert.match(healthSrc, /visibilitychange[\s\S]{0,420}?refresh\(\{ force: true \}\)/,
  '切回 App 就要重讀一次，不能只在「從沐寧按連接跳出去」那一次才聽');
// 前景重讀不可以先擋 connected()：解除過或重裝過的人旗子是關的、但 iPhone 的授權還在，
// refresh() 開頭本來就會探一次。在這裡擋掉，他們在健康 App 開什麼都不會被讀到。
assert.ok(!/visibilitychange[\s\S]{0,300}?!connected\(\)[\s\S]{0,24}?return;/.test(healthSrc),
  '前景重讀不可以用 connected() 當前提——那會把「權限還在但旗子關著」的人永遠鎖在沒資料');
// 「幾點讀的、讀到哪幾項」是他自己判斷「是我沒開對還是 App 沒讀」的唯一線索，
// 綁在 connected() 上會剛好在讀不到的時候整行消失。
assert.ok(!/function readEvidence\(\)\s*\{\s*if \(!connected\(\)/.test(healthSrc),
  '讀取實況那行不可以綁 connected()——最需要它的時候它會不見');

// ③ 蘋果沒有任何一條路能直接開到「健康 → App 與服務 → 沐寧」，所以路要用文字寫清楚
//    （Strava／MyFitnessPal 都是這個做法）。只在讀不到、而且授權視窗不會再跳時出現。
assert.match(healthSrc, /function renderHealthSteps\(on, firstTime, view\)[\s\S]{0,200}?const show = !on && !firstTime && view !== 'checking'/,
  '找不到「接下來點這幾下」的指示卡，或它的出現條件不對');
['health.stepsTitle', 'health.step1', 'health.step2', 'health.step3', 'health.step4', 'health.stepsAlt']
  .forEach(key => assert.ok(
    JSON.parse(fs.readFileSync('web/src/i18n/zh-TW.json', 'utf8'))[key],
    `健康指示卡缺文案：${key}`,
  ));

console.log('Apple Health connection state: ALL PASS');
})().catch(error => { console.error(error); process.exitCode = 1; });

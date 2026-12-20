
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
    var SWEEP = async function () {
      var P = '，。、；：！？」』）', O = '「『（', TEXTS = {"zh": ["12 答對最多（12 題）", "12並列第一（12 題）", "「12」結束了（12 有去），收進12", "「12」結算了——12 答對最多（12 題），收進12", "「12」開獎了——12 抽中（12 號）！", "「解除連接」是叫沐寧不要再讀，iPhone 給的授權還是開著的——要完全收回，請到「健康」App →個人照片→「App 與服務」→沐寧 關掉項目。", "也可以從手機的「設定」→「健康」→「資料取用與裝置」→「沐寧」進去，是同一個地方。開好之後切回沐寧就會自動重讀。", "付款驗證暫時失敗，請勿重複購買，稍後使用「恢復購買」。", "你填的稱呼、出生年月、所在縣市會安全同步到雲端（主機在國外），換手機登入也找得到；隨時能在這裡修改或清空。照片只留在這支手機、不會上傳。", "你說的話會送到 Google 的 AI（在國外）處理", "免費方案可以看「今天」的狀態；想看過去 7 天、30 天的身體與心情變化，升級 Plus 解鎖。", "圈裡還沒有家人。先到家人頁「邀請家人加入」，之後就能在這裡找他們一起。", "好，「12」12記下了，12會12提醒你", "家人打開 App 就會看到，回「去 / 沒空」；過了那天卡片會自動收進記錄簿", "家人打開 App 就會看到，回「去／沒空」", "家庭圈裡找不到「12」，請先確認家人名稱", "已經連上 Apple 健康，但我還讀不到資料。到「健康」App → 個人照片 →「App 與服務」→ 沐寧，把要給我看的項目打開就好。", "心情連續 12 天在 12 級以下（12）。", "心情連續 12 次有紀錄都在 12 級以下（12，中間幾天沒有紀錄）。", "想繼續聊，再按一次「開始聊聊」就好。", "我在用「沐寧 Munea」，AI 健康管家陪全家顧健康。我的家庭圈邀請碼是 12，打開沐寧的「家人」，點右上角、再點「我有邀請碼」輸入，我們就連上了！", "把家人給你的邀請碼打進去（例：MUNEA-284753）", "把要給沐寧看的項目一項一項打開（預設是關的）", "按「同意」之後才會開始蒐集和儲存。不同意的話，沐寧不會留下你的資料，也就沒辦法使用。", "按下「連接」後，把要給沐寧看的項目一項一項打開，再按允許。", "數據帳本開張了。今天的數據會自動記成歷史，明天起這裡就開始長出變化（目前累積第 12 天）。", "數據累積中（第 12 天）。每天的數據會自動記下來，這裡會長出趨勢。", "暫時無法開啟訂閱管理，請到 Google Play「個人頭像 → 付款與訂閱 → 訂閱」操作。", "暫時無法開啟訂閱管理，請到 iPhone「設定 → Apple 帳號 → 訂閱項目」操作。", "更早的（到 2025 年 8 月）也都在，往下會自動接著列。", "最後一次通話是 12，已經 12 天沒聯絡（設定：12 天提醒）。", "正在跟「健康」App 要今天的資料，稍等一下。", "沐寧目前讀不到資料。授權畫面只會跳一次，所以按「連接」我會帶你到「健康」App，在那裡把沐寧的項目打開就好。", "沐寧還讀不到任何一項。可能是授權時項目沒有打開，也可能是這支手機還沒有這些紀錄。按上面的按鍵去「健康」App 把項目打開就好。", "沒有連上，晚點在「連接裝置」再試一次也可以。", "用藥提醒已設定：12服用「12」", "看診提醒設好了：12 · 12（12）", "看醫生前我會提醒你（12 個問題）", "要停止自動續訂，請回上一頁按「管理訂閱」。", "記下來了，看醫生前我會提醒你（12 個問題）", "請到 Google Play「個人頭像 → 付款與訂閱 → 訂閱」管理或取消訂閱。", "請到 iPhone「設定 → Apple 帳號 → 訂閱項目」管理或取消訂閱。", "透過 Apple 帳號自動續訂，可隨時在 iPhone「設定」取消，取消後用到本期結束。詳見", "透過 Google Play 帳戶自動續訂，可隨時在 Google Play「訂閱」取消，取消後用到本期結束。詳見", "這個授權視窗只會跳一次，之後要改都在「健康」App 裡。按上面那顆鍵我帶你過去。", "這支手機目前登入著帳號，也存有你之前的資料。要清掉的話，請按下面的「登出並清除這支手機的資料」；雲端的資料不會被刪除。", "這次沒有讀成功。按「再試一次」；還是不行的話，到「健康」App 看看沐寧的項目是不是被關掉了。", "這段期間沒有任何通話紀錄（設定：12 天提醒）。", "連上 12，每次打開沐寧會讀你的步數、心跳、血壓（收縮壓、舒張壓）、血氧和睡眠。這不是醫療儀器，不舒服請看醫生。", "連上 Apple 健康後，每次打開 Munea 會讀你的步數、心跳、血壓（收縮壓、舒張壓）、血氧和睡眠。這不是醫療儀器，不舒服請看醫生。", "連上了，但我還讀不到資料。按上面那顆鍵過去，在清單裡點「沐寧」，把項目打開就好。", "選到「區」——天氣、附近餐廳與在地話題會更準", "點上面「發起活動」，揪全家走走、猜謎、投票或聚餐", "點上面「邀請」把家人拉進來，就看得到大家的狀態"], "ja": ["12が同率1位（12問）", "12さんがいちばん正解（12問）", "12さんが当選（12番）", "12と連携すると、Muneaを開くたびに歩数・心拍数・血圧（最高・最低）・血中酸素・睡眠を読み取ります。医療機器ではありません。体調がすぐれないときは医師にご相談ください。", "12のお薬「12」の時間です。飲んだら教えてください。", "12人（12は最大12人）", "Apple Accountを通じて自動更新されます。iPhoneの「設定」でいつでも解約でき、解約後も現在の期間の終わりまで使えます。詳しくは", "Appleヘルスケアとは連携済みですが、まだデータを読み取れません。ヘルスケアAppのプロフィールから「Appとサービス」→ Munea を開き、共有する項目をオンにしてください。", "Appleヘルスケアと連携すると、Muneaを開くたびに歩数・心拍数・血圧（最高・最低）・血中酸素・睡眠を読み取ります。医療機器ではありません。体調がすぐれないときは医師にご相談ください。", "Google Playの「プロフィール アイコン → お支払いと定期購入 → 定期購入」から管理または解約してください。", "Google Playアカウントを通じて自動更新されます。Google Playの「定期購入」でいつでも解約でき、解約後も現在の期間の終わりまで使えます。詳しくは", "Munea に見せたい項目を一つずつオンに（最初はすべてオフです）", "iPhoneの「設定 → Apple Account → サブスクリプション」から管理または解約してください。", "「12」の投票は終了しました——「12」が最多票。「12」に残ります。", "「12」の抽選結果——12さんが当選（12番）！", "「12」は終了しました——12がいちばん正解（12問）。「12」に残ります。", "「12」は終了しました——12さんがいちばん正解（12問）。「12」に残ります。", "「12」は終了しました。「12」に残ります。", "「12」は終了しました（参加：12）。「12」に残ります。", "「Munea」を使っています。家族みんなの健康を見守るAIパートナーです。招待コードは 12 です。Muneaの「家族」を開き、右上のボタンから「招待コードを持っています」で入力すると、つながります！", "「設定」→「ヘルスケア」→「データアクセスとデバイス」→「Munea」からでも同じ場所です。設定後に Munea に戻ると自動で読み直します。", "「連携」を押したら、Muneaに見せたい項目を一つずつオンにして「許可」を押してください。", "いちばん気分が沈んでいた日（12）の言葉：12", "いまデータを読み取れません。許可画面は一度しか出ないため、「連携」を押すとヘルスケアへご案内します。そこで Munea の項目をオンにしてください。", "お支払いの確認を一時的に行えません。再購入せず、後ほど「購入を復元」をお試しください。", "お茶の「あと味がいい」とはどういうこと？", "お薬のリマインダーを設定しました：12に「12」", "お薬の名前を入力してください（薬の袋のとおりで大丈夫です）。", "お話しした内容は、GoogleのAIに送られて処理されます（国外で処理されることがあります）", "このスマホはログイン中で、以前のデータが残っています。消すには下の「ログアウトしてこのスマホのデータを消す」を押してください。クラウドのデータは削除されません。", "この期間の通話記録はありません（12日でお知らせする設定）。", "この点数を選んだ理由は何ですか？（任意）", "ご家族からもらった招待コードを入力してください（例：MUNEA-284753）", "ご家族がアプリを開くと表示され、「行く / 行けない」で返信できます", "ご家族がアプリを開くと表示され、「行く / 行けない」で返信できます。当日を過ぎると、カードは「家族の記録」に移ります", "それ以前（2025年8月まで）もあります。下にスクロールすると続きます。", "つながりましたが、まだ読み取れません。上のボタンを押して、一覧から「Munea」を選び、項目をオンにしてください。", "つながりませんでした。あとで「機器と連携」からもう一度どうぞ。", "はい、「12」12を記録しました。12に12がお知らせします", "みんなが見たら「家族の記録」へ · 最大3日間", "サブスクリプション管理を開けませんでした。Google Playの「プロフィール アイコン → お支払いと定期購入 → 定期購入」から操作してください。", "サブスクリプション管理を開けませんでした。iPhoneの「設定 → Apple Account → サブスクリプション」から操作してください。", "テストアカウントのログインに失敗（12）", "データを記録中（12日目）。毎日のデータは自動で記録され、ここに傾向が表示されます。", "ロック解除がブロックされました（12）", "上の「招待」から家族を迎えると、みんなのようすが見られます", "上の「活動を始める」から、家族でお散歩・クイズ・投票・食事会を楽しみましょう", "下にスクロールして「App とサービス」", "今回は読み取れませんでした。「もう一度」を押してください。それでもだめなら、ヘルスケアで Munea の項目がオフになっていないか確認してください。", "今日の気分は​「12」のようです", "保存先は日本（東京）のクラウドです。機種変更しても引き継げます。写真はこの端末にだけ残ります", "健康の記録を始めました。今日のデータは履歴として残り、明日から変化が見え始めます（現在12日目）。", "元の録音は保存しません。記録は「設定」から保存や削除ができます。", "入力した呼び名・生年月・お住まいの地域は、クラウドに安全に保存されます（サーバーは海外にあります）。機種変更してもログインすれば引き継げ、ここでいつでも修正・消去できます。写真はこのスマホにだけ残り、アップロードされません。", "受診の前にお知らせします（質問 12 件）", "右上のご自分の写真（またはイニシャル）", "同一ラインからローカルに戻りました（12）。顔を閉じて待機します", "名前を変えました。これからは「12」です", "大阪のあいさつ「もうかりまっか」の意味は？", "家族サークルに「12」が見つかりません。お名前をご確認ください", "家族サークルにまだ誰もいません。まず「家族」ページから招待しましょう", "家族サークルにまだ誰もいません。まず「家族」ページの「家族を招待」から招待すると、ここで一緒に選べます。", "家族サークルに入るには、まずログインしてください（機種変更しても引き継げます）", "映像再生がブロックされました（12）", "昨日の気分は​「12」だったようです", "最後の通話は12で、12日間連絡がありません（12日でお知らせする設定）。", "機種変更してもログインすれば引き継げます。「設定」でいつでも確認・変更・削除できます", "気分が12日続けてレベル12以下でした（12）。", "気分の記録が12回続けてレベル12以下でした（12、間の日は記録なし）。", "無料プランでは「今日」のようすまで。過去7日・30日の体と気分の変化は、Plusで見られます。", "続きを話すときは、もう一度「お話を始める」を押してください。", "自動更新を止めるには、前の画面に戻って「サブスクリプションを管理」を押してください。", "記録しました。受診前にお知らせします（12件）。", "詳しい内容（具体的だと早く改善できます）", "送信しました。「ご家族のようす」に表示されます。", "通院リマインダーを設定しました：12 · 12（12）", "過去7日はおもに12。色は「ようす」画面の気分アイコンと同じです。", "音が出ていないと判断→ローカルへ（少し遅くなります）", "順位は1日だけ表示され、明日「家族の記録」に移ります", "顔が固まりました（音はあるのに4秒間新しいフレームなし）"]};
      var host = [].slice.call(document.querySelectorAll('p')).filter(function (e) { return e.getClientRects().length && getComputedStyle(e).wordBreak === 'keep-all'; })[0];
      if (!host) return { error: 'no host' };
      var css = getComputedStyle(host), box = document.createElement('div');
      box.style.cssText = 'position:fixed;left:0;top:0;margin:0;padding:0;border:0;visibility:hidden;display:block;font:' + css.font + ';letter-spacing:' + css.letterSpacing + ';word-break:keep-all;overflow-wrap:' + css.overflowWrap + ';line-break:' + css.lineBreak;
      document.body.appendChild(box);
      var lines = function () {
        var w = document.createTreeWalker(box, NodeFilter.SHOW_TEXT), n, out = [], top = null;
        while ((n = w.nextNode())) for (var i = 0; i < n.nodeValue.length; i++) {
          var r = document.createRange(); r.setStart(n, i); r.setEnd(n, i + 1);
          var rects = [].slice.call(r.getClientRects()).filter(function (b) { return b.width > 0; }), b = rects[rects.length - 1];
          if (b && (top === null || b.top - top > 8)) { out.push(''); top = b.top; }
          if (out.length) out[out.length - 1] += n.nodeValue[i];
        }
        return out.map(function (l) { return l.trim(); });
      };
      var res = { ua: (navigator.userAgent.match(/Version\/[0-9.]+|Chrome\/[0-9]+/g) || []).join(' '), apple: CSS.supports('-webkit-touch-callout', 'none'), marks: 0, checked: 0, hang: {}, lead: {}, sample: {} };
      var keys = Object.keys(TEXTS);
      for (var k = 0; k < keys.length; k++) for (var t = 0; t < TEXTS[keys[k]].length; t++) {
        // 真的 App 程式：放進頁面，讓它自己的觀察器補記號
        box.textContent = TEXTS[keys[k]][t]; await sleep(0); await sleep(0);
        var marks = box.querySelectorAll('wbr').length; res.marks += marks;
        ['app', 'bare'].forEach(function (mode) {
          if (mode === 'bare') { [].slice.call(box.querySelectorAll('wbr')).forEach(function (m) { m.remove(); }); box.normalize(); }
          [246, 294, 310, 342, 358, 392].forEach(function (width) {
            box.style.width = width + 'px'; var ls = lines(), key = keys[k] + ':' + mode; res.checked++;
            var h = ls.some(function (l, i) { return i < ls.length - 1 && O.indexOf(l[l.length - 1]) >= 0; }), d = ls.some(function (l, i) { return i && P.indexOf(l[0]) >= 0; });
            res.hang[key] = (res.hang[key] || 0) + h; res.lead[key] = (res.lead[key] || 0) + d;
            [['hang', h], ['lead', d]].forEach(function (x) { var q = x[0] + ':' + key; if (x[1] && (res.sample[q] = res.sample[q] || []).length < 2) res.sample[q].push(width + ' ' + ls.join('/')); });
          });
        });
      }
      box.remove(); return res;
    };
    log('SWEEP', await SWEEP());
    // SWEEP-END
    log('TOUR_DONE', {});
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', function () { main().catch(function (e) { log('SCENARIO_FAILED', { m: String(e).slice(0, 300) }); }); });
  else main().catch(function (e) { log('SCENARIO_FAILED', { m: String(e).slice(0, 300) }); });
})();

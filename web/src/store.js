/* 沐寧 · 商店內購網頁橋接
   - iPhone：蘋果內購（原生程式 ios/App/App/StorePlugin.swift）。
   - Android：Google Play 付款（原生程式 android/app/src/main/java/net/munea/app/StorePlugin.java，2026-12-16）。
     兩邊外掛同名（Store）、方法與回傳欄位對齊；差別只有「交給伺服器驗的憑證」：
     iPhone 是蘋果簽過名的交易，Android 是 Google 的購買憑證（purchaseToken）。
   - 只在 App 裡（有原生外掛）才會動；網頁預覽自動空轉、購買鈕維持示範行為。
   - 付款成功一律走 window.__muneaApplyPurchase(產品ID) 生效（app.js 已備好）。
   - 商品 ID 兩個商店共用同一組（Google 允許小寫英數加句點，不用另外對照）：
     docs/蘋果內購金流設定-Edward步驟單-2026-07-08.md 第 4 步表、
     docs/Google-Play-付款設定-步驟單-2026-12-16.md。 */
window.MuneaStore = (function () {
  var TX_KEY = 'munea.store.processedTransactions.v1';
  var BRAIN_URL = 'https://munea-brain-491603544409.asia-east1.run.app';
  // 2026-12-17（資安檢測 L3）：這裡原本有一把寫死的共用通行碼，已拿掉。
  // 交易驗證一定是登入後才送（下面 verify 沒有登入憑證就不送），雲端大門認登入憑證。
  var SUB = {
    'plus|month': 'net.munea.app.plus.monthly',
    'plus|year': 'net.munea.app.plus.yearly',
    'pro|month': 'net.munea.app.pro.monthly',
    'pro|year': 'net.munea.app.pro.yearly'
  };
  var PTS = {
    100: 'net.munea.app.points.200',
    300: 'net.munea.app.points.500',
    600: 'net.munea.app.points.1000',
    1000: 'net.munea.app.points.1800'
  };
  var PRODUCT_IDS = Object.freeze(
    Object.keys(SUB).map(function (key) { return SUB[key]; })
      .concat(Object.keys(PTS).map(function (key) { return PTS[key]; }))
  );
  var PRODUCT_CACHE = Object.create(null);
  function plugin() {
    return (window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.Store) || null;
  }
  // 現在跑在哪個商店上。問不到平台一律當 iPhone（原本就只有 iPhone 這條路）。
  function isAndroid() {
    try {
      var cap = window.Capacitor;
      return !!(cap && typeof cap.getPlatform === 'function' && cap.getPlatform() === 'android');
    } catch (e) { return false; }
  }
  function isPointsProduct(productId) { return String(productId || '').indexOf('.points.') >= 0; }
  // Android 外掛與伺服器回的原因，對到畫面已經會講的那幾種（web/src/i18n/purchase-flow.js）；
  // 原本的原因留在 storeReason，查問題時看得到。
  var ANDROID_REASON_ALIASES = {
    purchase_token_missing: 'signed_transaction_missing',
    network_error: 'server_unavailable',
    billing_unavailable: 'unsupported',
    item_unavailable: 'notfound',
    google_product_unknown: 'notfound',
    google_product_mismatch: 'notfound',
    google_purchase_pending: 'pending',
    google_account_id_mismatch: 'apple_account_token_mismatch',
    google_account_id_missing: 'apple_account_token_mismatch',
    google_purchase_token_missing: 'signed_transaction_missing',
    google_purchase_token_invalid: 'unverified',
    google_purchase_not_found: 'unverified',
    google_purchase_not_purchased: 'unverified',
    google_subscription_not_active: 'unverified',
    google_purchase_already_consumed: 'unverified',
    google_play_credentials_missing: 'server_verification_failed',
    google_play_credentials_invalid: 'server_verification_failed',
    google_play_auth_failed: 'server_verification_failed',
    google_play_api_forbidden: 'server_verification_failed',
    google_play_api_unavailable: 'server_verification_failed'
  };
  function androidReason(reason) {
    var known = ANDROID_REASON_ALIASES[String(reason || '')];
    return known ? { reason: known, storeReason: String(reason) } : { reason: reason };
  }
  function isDeveloperSimulation(state) {
    var dev = window.MUNEA_DEV_CONFIG || {};
    return dev.enabled === true && state && state.developerMode === true;
  }
  function knownProductIds(ids) {
    var requested = Array.isArray(ids) && ids.length ? ids : PRODUCT_IDS;
    return requested
      .map(function (value) { return String(value || ''); })
      .filter(function (value, index, all) {
        return PRODUCT_IDS.indexOf(value) >= 0 && all.indexOf(value) === index;
      });
  }
  async function getProducts(ids) {
    var requested = knownProductIds(ids);
    var p = plugin();
    if (!p || typeof p.getProducts !== 'function') {
      return {
        ok: false,
        reason: 'unsupported',
        products: [],
        missingProductIds: requested
      };
    }
    try {
      var result = await p.getProducts({ ids: requested });
      var received = result && Array.isArray(result.products) ? result.products : [];
      var products = received.map(function (item) {
        var productId = String((item && (item.productId || item.id)) || '');
        if (requested.indexOf(productId) < 0) return null;
        var normalized = Object.freeze({
          productId: productId,
          displayName: String(item.displayName || item.title || ''),
          description: String(item.description || ''),
          displayPrice: String(item.displayPrice || '')
        });
        if (!normalized.displayName || !normalized.displayPrice) return null;
        PRODUCT_CACHE[productId] = normalized;
        return normalized;
      }).filter(Boolean);
      var loadedIds = products.map(function (product) { return product.productId; });
      return {
        ok: products.length > 0,
        products: products,
        missingProductIds: requested.filter(function (productId) {
          return loadedIds.indexOf(productId) < 0;
        })
      };
    } catch (e) {
      return {
        ok: false,
        reason: 'store_products_unavailable',
        products: [],
        missingProductIds: requested
      };
    }
  }
  function applyDeveloperSimulation(pid) {
    if (typeof window.__muneaApplyPurchase !== 'function') {
      return { ok: false, reason: 'developer_simulation_unavailable' };
    }
    var ok = !!window.__muneaApplyPurchase(pid, { developmentSimulation: true });
    return { ok: ok, simulated: ok, verified: false, reason: ok ? '' : 'badid' };
  }
  function processedTransactions() {
    try {
      var value = JSON.parse(localStorage.getItem(TX_KEY) || '[]');
      return Array.isArray(value) ? value : [];
    } catch (e) { return []; }
  }
  // （iPhone）驗不過就再也不會過的原因：這種交易留在手機裡只會被蘋果一直重送，直接結案。
  // （2026-07-30 正式庫查到 168 筆全同一個帳號、最新一筆就發生在查詢當下＝一直在空轉打伺服器）
  var PERMANENT_FAILURES = [
    'invalid_signed_transaction',      // 憑證連格式都不對
    'apple_product_not_allowed',       // 不是我們賣的商品
    'apple_bundle_mismatch',           // 別的 App 的交易
    'apple_transaction_revoked',       // 蘋果已經撤銷（退款）
    'apple_transaction_id_invalid',
    'apple_transaction_id_mismatch'
  ];
  // 簽章驗不過（apple_signature_verification_failed）故意不列進來：那也可能是伺服器一時
  // 抓不到蘋果的驗證憑證，屬於「現在不行、等一下可能行」。結案＝用戶付的錢永遠拿不到東西。
  // v2（2026-12-24）：v1 把「連不上主機、還沒登入」也算進三次，付了錢的交易會被永遠放棄。
  // 換一把鑰匙重新計，被誤判放棄的那幾筆下次開 App 會自己再驗。
  var FAIL_KEY = 'munea.store.verifyFailures.v2';
  var MAX_VERIFY_ATTEMPTS = 3;
  function failureKey(txid, authUserId) { return String(txid || '') + '@' + String(authUserId || ''); }
  function verifyFailures() {
    try {
      var value = JSON.parse(localStorage.getItem(FAIL_KEY) || '{}');
      return value && typeof value === 'object' ? value : {};
    } catch (e) { return {}; }
  }
  function noteVerifyFailure(txid, authUserId) {
    if (!txid) return;
    var all = verifyFailures();
    var key = failureKey(txid, authUserId);
    all[key] = (all[key] || 0) + 1;
    try { localStorage.setItem(FAIL_KEY, JSON.stringify(all)); } catch (e) {}
  }
  // 次數綁在「這筆交易 ＋ 目前登入的人」上：換回原本買它的帳號就是新的一組、重新給 3 次機會
  function verifyAttemptsExhausted(txid, authUserId) {
    if (!txid) return false;
    return (verifyFailures()[failureKey(txid, authUserId)] || 0) >= MAX_VERIFY_ATTEMPTS;
  }
  // Android 專用：伺服器明講「這張憑證不會過」時，這個帳號就不再拿它去問。
  // 注意不能像 iPhone 那樣結案——在 Google 那邊，結案（確認／消耗）的意思是「貨給了」；
  // 沒入帳就不結案，Google 三天內會自動把錢退給使用者。
  function blockVerify(txid, authUserId) {
    if (!txid) return;
    var all = verifyFailures();
    all[failureKey(txid, authUserId)] = MAX_VERIFY_ATTEMPTS;
    try { localStorage.setItem(FAIL_KEY, JSON.stringify(all)); } catch (e) {}
  }
  function clearVerifyFailures(txid, authUserId) {
    if (!txid) return;
    var all = verifyFailures();
    if (!(failureKey(txid, authUserId) in all)) return;
    delete all[failureKey(txid, authUserId)];
    try { localStorage.setItem(FAIL_KEY, JSON.stringify(all)); } catch (e) {}
  }
  // 上架的 App 不認「本機設定改後端位置」這條開發捷徑（資安檢測 F4，2026-12-02；跟 app.js devShortcutsAllowed 同一條規則）
  // 瀏覽器也只在本機與區網認：公開網址打開的網頁版，不能被連結上的參數改掉連線主機（2026-12-20）。
  var DEV_HOST = /^(?:localhost|127(?:\.\d{1,3}){3}|10(?:\.\d{1,3}){3}|192\.168(?:\.\d{1,3}){2}|172\.(?:1[6-9]|2\d|3[01])(?:\.\d{1,3}){2})$/;
  function devOverrideAllowed() {
    try {
      var dev = window.MUNEA_DEV_CONFIG || {};
      if (dev.enabled === true) return true;
      if (window.Capacitor && (window.Capacitor.isNativePlatform ? window.Capacitor.isNativePlatform() : true)) return false;
      return /^https?:$/.test(location.protocol) && DEV_HOST.test(location.hostname);
    } catch (e) { return false; }
  }
  // 開發時改連別台伺服器的位址先驗過：只收 https；http 只給本機與區網（開發機）。
  // 登入憑證與購買憑證會送到這個位址，格式不對或協定不對一律退回正式位址。
  function checkedBase(candidate) {
    try {
      var url = new URL(String(candidate));
      var local = DEV_HOST.test(url.hostname);
      if (url.username || url.password) return BRAIN_URL;
      if (url.protocol === 'https:' || (url.protocol === 'http:' && local)) {
        return url.origin + url.pathname.replace(/\/$/, '');
      }
    } catch (e) {}
    return BRAIN_URL;
  }
  function brainBase() {
    try {
      var override = devOverrideAllowed() ? localStorage.getItem('munea.brainUrl') : null;
      if (override) return checkedBase(override);
      var dev = window.MUNEA_DEV_CONFIG || {};  // 開發包釘測試機（正式包沒這塊設定）
      if (dev.enabled === true && dev.brainUrl) return checkedBase(dev.brainUrl);
      return BRAIN_URL;
    } catch (e) { return BRAIN_URL; }
  }
  // 還沒按「資料使用同意」之前，購買憑證不往伺服器送（資安檢測 4.1.2.1.1／4.1.2.1.2；2026-12-23）。
  // 用等的、不當成失敗：交易留著，按了同意就接著驗。問不到（app.js 還沒載好）也先等。
  function consentPending() {
    try { return typeof window.__muneaDataConsentPending !== 'function' || window.__muneaDataConsentPending() === true; }
    catch (e) { return true; }
  }
  function untilConsent() {
    if (!consentPending()) return Promise.resolve();
    return new Promise(function (resolve) {
      function check() { if (!consentPending()) resolve(); }
      document.addEventListener('DOMContentLoaded', check);
      window.addEventListener('munea:data-consent-given', check);
    });
  }
  // 問不到答案（主機掛了、太忙、登入過期）不等於這筆購買有問題，不算進失敗次數
  function noVerdict(status) { return status >= 500 || status === 429 || status === 408 || status === 401; }
  async function verify(transaction) {
    await untilConsent();
    var auth = window.MuneaAuth;
    var state = auth && typeof auth.state === 'function' ? auth.state() : {};
    var token = auth && typeof auth.getAccessToken === 'function' ? await auth.getAccessToken() : null;
    if (!state.authUserId || !token) return { ok: false, reason: 'signin_required', transient: true };
    if (isAndroid()) return verifyGoogle(transaction, token);
    if (!transaction.signedTransaction) return { ok: false, reason: 'signed_transaction_missing' };
    try {
      var response = await fetch(brainBase() + '/apple/transaction', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': 'Bearer ' + token
        },
        body: JSON.stringify({
          signedTransaction: transaction.signedTransaction,
          transactionId: transaction.transactionId
        })
      });
      var payload = await response.json().catch(function () { return {}; });
      if (!response.ok || !payload.ok || !payload.verified) {
        return {
          ok: false,
          reason: (payload.error && payload.error.code) || 'server_verification_failed',
          transient: noVerdict(response.status)
        };
      }
      return { ok: true, payload: payload };
    } catch (e) {
      return { ok: false, reason: 'server_unavailable', transient: true };
    }
  }
  // Android：把 Google 的購買憑證交給伺服器，伺服器向 Google 查證後才入帳。
  async function verifyGoogle(transaction, token) {
    if (!transaction.purchaseToken) return androidReason('purchase_token_missing');
    try {
      var response = await fetch(brainBase() + '/google/transaction', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': 'Bearer ' + token
        },
        body: JSON.stringify({
          platform: 'android',
          purchaseToken: transaction.purchaseToken,
          productId: transaction.productId || '',
          orderId: transaction.orderId || ''
        })
      });
      var payload = await response.json().catch(function () { return {}; });
      if (!response.ok || !payload.ok || !payload.verified) {
        var failed = androidReason((payload.error && payload.error.code) || 'server_verification_failed');
        failed.ok = false;
        failed.transient = noVerdict(response.status);
        failed.permanent = !failed.transient && payload.retryable === false;
        return failed;
      }
      return { ok: true, payload: payload };
    } catch (e) {
      return { ok: false, reason: 'server_unavailable', transient: true };
    }
  }
  async function finish(transaction) {
    var p = plugin();
    if (!p || !p.finish || !transaction.transactionId) return;
    var args = { transactionId: String(transaction.transactionId) };
    if (isAndroid()) {
      // Google 要分「消耗（點數包）」與「確認（訂閱）」，外掛靠商品代號分
      args.purchaseToken = String(transaction.purchaseToken || transaction.transactionId);
      args.productId = String(transaction.productId || '');
    }
    try { await p.finish(args); } catch (e) {}
  }
  // 同一筆交易同時從兩條路進來（Android 付款視窗一關，「購買結果」與「補送未結案」會前後腳到）
  // 只處理一次，後到的拿同一個結果，免得畫面重複生效。
  var APPLY_IN_FLIGHT = Object.create(null);
  function apply(transaction, options) {
    var txid = String((transaction && typeof transaction === 'object' && transaction.transactionId) || '');
    if (!txid) return applyOnce(transaction, options);
    if (APPLY_IN_FLIGHT[txid]) return APPLY_IN_FLIGHT[txid];
    var running = applyOnce(transaction, options);
    APPLY_IN_FLIGHT[txid] = running;
    var release = function () { if (APPLY_IN_FLIGHT[txid] === running) delete APPLY_IN_FLIGHT[txid]; };
    running.then(release, release);
    return running;
  }
  async function applyOnce(transaction, options) {
    var data = typeof transaction === 'string' ? { productId: transaction } : (transaction || {});
    var pid = data.productId || '';
    var txid = String(data.transactionId || '');
    var seen = processedTransactions();
    var authState = window.MuneaAuth && typeof window.MuneaAuth.state === 'function' ? window.MuneaAuth.state() : {};
    var authUserId = authState && authState.authUserId;
    // 次數上限只擋商店在背景一直重送；使用者親手按購買或恢復購買，每次都真的去問
    var byHand = !!(options && options.userInitiated);
    if (!byHand && verifyAttemptsExhausted(txid, authUserId)) return { ok: false, reason: 'verify_retry_exhausted' };
    try {
      var verified = await verify(data);
      if (!verified.ok) {
        if (verified.transient) return verified;
        // 不結案的交易商店會在每次啟動時重送，於是同一筆錯誤會被送到天荒地老。
        // 分兩條路：這輩子都過不了的直接結案；還有機會的留著，但記次數、不要一直空打。
        if (isAndroid()) {
          // Android 不結案（見 blockVerify）；付款還在處理中不算失敗，不扣次數
          if (verified.permanent) blockVerify(txid, authUserId);
          else if (verified.reason !== 'pending') noteVerifyFailure(txid, authUserId);
        } else if (PERMANENT_FAILURES.indexOf(verified.reason) >= 0) await finish(data);
        else noteVerifyFailure(txid, authUserId);
        return verified;
      }
      // Android 訂閱的編號是購買憑證，續訂、重新訂閱都不會換；使用者親手按購買或回復時
      // （options.userInitiated）不能因為「這個編號看過」就不更新畫面。
      var skipSeen = byHand && isAndroid() && !isPointsProduct(pid);
      if (!skipSeen && txid && seen.indexOf(txid) >= 0) { await finish(data); return { ok: true, duplicate: true, verified: true }; }
      if (typeof window.__muneaApplyPurchase !== 'function') return { ok: false };
      if (verified.payload && verified.payload.billing) data.billing = verified.payload.billing;
      // 主機驗證完順手回的錢包摘要（合計、月額）也帶過去：畫面當場用它更新分鐘
      if (verified.payload && verified.payload.walletSummary) data.walletSummary = verified.payload.walletSummary;
      var ok = !!window.__muneaApplyPurchase(pid, data);
      if (!ok) return { ok: false };
      var wallet = verified.payload && verified.payload.walletSummary;
      if (wallet && typeof wallet.purchased === 'number') {
        try { localStorage.setItem('munea.ptsBought', String(wallet.purchased)); } catch (e) {}
      }
      if (txid && seen.indexOf(txid) < 0) {
        seen.push(txid);
        localStorage.setItem(TX_KEY, JSON.stringify(seen.slice(-200)));
        clearVerifyFailures(txid, authUserId);   // 過了就把先前的失敗次數清掉，別讓舊帳影響以後
      }
      await finish(data);
      return { ok: true, duplicate: !!verified.payload.idempotentReplay, verified: true };
    } catch (e) { return { ok: false }; }
  }
  // 沒結案的交易商店一次開機只給一次，沒驗成的先記著：登入好了接著驗、按恢復購買時一起再驗。
  // （點數包不在商店的「恢復購買」清單裡，不記著就沒有第二次機會）
  var UNSETTLED = Object.create(null);
  var unsettledWatching = false;
  async function applyFromStore(transaction, options) {
    var result = await apply(transaction, options);
    var txid = String(transaction.transactionId || '');
    if (!txid) return result;
    // 只有「還沒有答案」的要記；已入帳、永久無效的都不必再問
    if (!result.ok && result.reason && !result.permanent && PERMANENT_FAILURES.indexOf(result.reason) < 0) {
      UNSETTLED[txid] = { transaction: transaction, reason: result.reason };
      if (result.reason === 'signin_required') retryAfterSignIn();
    } else delete UNSETTLED[txid];
    return result;
  }
  function retryAfterSignIn() {
    if (unsettledWatching || typeof window.addEventListener !== 'function') return;
    unsettledWatching = true;
    window.addEventListener('munea:auth-state', function () {
      var state = window.MuneaAuth && typeof window.MuneaAuth.state === 'function' ? window.MuneaAuth.state() : {};
      if (!state || !state.authUserId) return;
      Object.keys(UNSETTLED).forEach(function (txid) {
        if (UNSETTLED[txid].reason === 'signin_required') void applyFromStore(UNSETTLED[txid].transaction);
      });
    });
  }
  // 背景到帳（自動續訂、家人核准後；Android：延後付款完成、上次沒結案的補送）→ 直接生效
  (function listen() {
    var p = plugin();
    if (p && p.addListener) {
        try { p.addListener('purchase', function (d) { if (d && d.productId) void applyFromStore(d); }); } catch (e) {}
    }
  })();

  // Android 訂閱對帳：Google 續訂不會產生新交易，手機要自己拿手上的訂閱去問伺服器，
  // 伺服器才知道新的到期日（之後接上 Google 的伺服器通知就不必靠這個）。
  // 靜靜做：不跳提示、不重複生效，只在對完後請畫面重讀一次方案。
  var SUBSCRIPTION_SYNC_INTERVAL_MS = 30 * 60 * 1000;
  var lastSubscriptionSyncAt = 0;
  var subscriptionSyncRunning = false;
  var subscriptionSyncWaitingConsent = false;
  async function syncAndroidSubscription() {
    var p = plugin();
    if (!isAndroid() || !p || typeof p.restore !== 'function' || subscriptionSyncRunning) return { ok: false, reason: 'skipped' };
    if (consentPending()) {
      if (!subscriptionSyncWaitingConsent) {
        subscriptionSyncWaitingConsent = true;
        void untilConsent().then(function () { subscriptionSyncWaitingConsent = false; return syncAndroidSubscription(); });
      }
      return { ok: false, reason: 'consent_pending' };
    }
    var authState = window.MuneaAuth && typeof window.MuneaAuth.state === 'function' ? window.MuneaAuth.state() : {};
    if (!authState || !authState.authUserId || isDeveloperSimulation(authState)) return { ok: false, reason: 'signin_required' };
    if (Date.now() - lastSubscriptionSyncAt < SUBSCRIPTION_SYNC_INTERVAL_MS) return { ok: false, reason: 'skipped' };
    subscriptionSyncRunning = true;
    lastSubscriptionSyncAt = Date.now();
    try {
      var owned = await p.restore();
      var subs = ((owned && owned.transactions) || []).filter(function (tx) { return tx && tx.productId && !isPointsProduct(tx.productId); });
      if (!subs.length) return { ok: false, reason: 'none' };
      var tx = subs[0];
      if (verifyAttemptsExhausted(String(tx.transactionId || ''), authState.authUserId)) return { ok: false, reason: 'verify_retry_exhausted' };
      var verified = await verify(tx);
      if (!verified.ok) {
        if (verified.permanent) blockVerify(String(tx.transactionId || ''), authState.authUserId);
        return verified;
      }
      await finish(tx);
      try {
        var bridge = window.__muneaSeatCodeBridge;
        if (bridge && typeof bridge.refreshPlan === 'function') bridge.refreshPlan();
      } catch (e) {}
      return { ok: true, productId: tx.productId };
    } catch (e) {
      return { ok: false, reason: 'error' };
    } finally {
      subscriptionSyncRunning = false;
    }
  }
  (function watchAndroidSubscription() {
    if (!isAndroid() || !plugin()) return;
    try {
      window.addEventListener('munea:auth-state', function () { void syncAndroidSubscription(); });
      document.addEventListener('visibilitychange', function () {
        if (document.visibilityState === 'visible') void syncAndroidSubscription();
      });
    } catch (e) {}
    void syncAndroidSubscription();
  })();

  // 跳商店付款視窗（iPhone：蘋果；Android：Google Play）；成功 → 伺服器驗證 → 生效 → {ok:true}
  async function purchase(pid) {
    var p = plugin();
    if (!p) return { ok: false, reason: 'unsupported' };
    if (!pid) return { ok: false, reason: 'badid' };
    try {
      var authState = window.MuneaAuth && typeof window.MuneaAuth.state === 'function' ? window.MuneaAuth.state() : {};
      // TEST 身分沒有可由伺服器驗證的真實會員 token，不能拿去綁商店交易。
      // 開發包在本機模擬方案／點數，既可驗 UI，也不會誤扣 Sandbox 或污染正式帳。
      if (isDeveloperSimulation(authState)) return applyDeveloperSimulation(pid);
      var android = isAndroid();
      // Android：沒登入就不開 Google 付款視窗（購買要綁登入帳號，伺服器才驗得出是誰買的）
      if (android && !authState.authUserId) return { ok: false, reason: 'signin_required' };
      var r = await p.purchase({ productId: pid, appAccountToken: authState.authUserId || '' });
      var st = (r && r.state) || 'error';
      if (st === 'purchased') {
        var applied = await applyFromStore(r, { userInitiated: true });
        if (android && r.recovered && applied.ok && applied.duplicate && isPointsProduct(pid)) {
          // 外掛交回來的是「上次已入帳、只差沒跟 Google 結案」的舊點數包；剛剛已補結案，
          // 使用者這次按購買要的是新的一包，所以再開一次付款視窗。
          r = await p.purchase({ productId: pid, appAccountToken: authState.authUserId || '' });
          st = (r && r.state) || 'error';
          if (st !== 'purchased') return Object.assign({ ok: false }, androidReason(st));
          applied = await applyFromStore(r, { userInitiated: true });
        }
        var outcome = { ok: !!applied.ok, duplicate: !!applied.duplicate, verified: !!applied.verified, reason: applied.reason, transactionId: r && r.transactionId };
        if (applied.storeReason) outcome.storeReason = applied.storeReason;
        return outcome;
      }
      if (android) return Object.assign({ ok: false }, androidReason(st));
      return { ok: false, reason: st }; // cancelled / pending / notfound / unverified
    } catch (e) {
      return { ok: false, reason: 'error', message: String(e) };
    }
  }

  // 換手機/重裝找回訂閱（只回復訂閱、點數是消耗品不會重複入帳）
  async function restore() {
    var p = plugin();
    if (!p) return { ok: false, reason: 'unsupported' };
    try {
      var r = await p.restore();
      var transactions = (r && r.transactions) || [];
      var subs = transactions.filter(function (tx) { return tx.productId && tx.productId.indexOf('.points.') < 0; });
      subs.sort(function (a, b) { return (b.productId.indexOf('.pro.') >= 0 ? 1 : 0) - (a.productId.indexOf('.pro.') >= 0 ? 1 : 0); });
      var main = null;
      if (subs.length) {
        var restored = await apply(subs[0], { userInitiated: true });
        main = { ok: !!restored.ok, restored: subs[0].productId, reason: restored.reason };
      }
      // 付了錢還沒入帳的那幾筆（多半是點數包）也趁這次再驗
      var waiting = Object.keys(UNSETTLED).filter(function (txid) { return !subs.length || txid !== String(subs[0].transactionId || ''); });
      for (var i = 0; i < waiting.length; i++) {
        var item = UNSETTLED[waiting[i]];
        if (!item) continue;
        var settled = await applyFromStore(item.transaction, { userInitiated: true });
        if (!main || (!main.ok && settled.ok)) main = { ok: !!settled.ok, restored: item.transaction.productId, reason: settled.reason };
      }
      return main || { ok: false, reason: 'none' };
    } catch (e) {
      return { ok: false, reason: 'error', message: String(e) };
    }
  }

  async function manageSubscriptions() {
    var p = plugin();
    if (!p || !p.manageSubscriptions) return { ok: false, reason: 'unsupported' };
    try {
      var result = await p.manageSubscriptions();
      return { ok: !!(result && result.ok) };
    } catch (e) {
      return { ok: false, reason: 'error', message: String(e) };
    }
  }

  /* 蘋果原生評分視窗。時機閘在 app.js 的 __muneaMaybeAskReview（只在開心時刻問）。
     蘋果規定：一年最多跳 3 次、跳不跳由系統決定，呼叫成功不等於畫面有出現。
     Android 版還沒接 Google 的評分視窗，外掛會回 not_supported。 */
  async function requestReview() {
    var p = plugin();
    if (!p || !p.requestReview) return { ok: false, reason: 'unsupported' };
    try {
      var result = await p.requestReview();
      if (result && result.reason === 'not_supported') return { ok: false, reason: 'unsupported' };
      return { ok: true, shown: !!(result && result.shown) };
    } catch (e) {
      return { ok: false, reason: 'error', message: String(e) };
    }
  }

  return {
    available: function () { return !!plugin(); },
    productIds: function () { return PRODUCT_IDS.slice(); },
    getProducts: getProducts,
    product: function (productId) { return PRODUCT_CACHE[String(productId || '')] || null; },
    subId: function (plan, cyc) { return SUB[plan + '|' + cyc] || null; },
    ptsId: function (n) { return PTS[n] || null; },
    purchase: purchase,
    restore: restore,
    manageSubscriptions: manageSubscriptions,
    syncSubscription: syncAndroidSubscription,
    requestReview: requestReview
  };
})();

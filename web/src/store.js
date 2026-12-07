/* 沐寧 · 蘋果內購網頁橋接（原生程式：ios/App/App/StorePlugin.swift）
   - 只在 App 裡（有原生外掛）才會動；網頁預覽自動空轉、購買鈕維持示範行為。
   - 付款成功一律走 window.__muneaApplyPurchase(產品ID) 生效（app.js 已備好）。
   - 商品 ID 唯一真相：docs/蘋果內購金流設定-Edward步驟單-2026-07-08.md 第 4 步表。 */
window.MuneaStore = (function () {
  var TX_KEY = 'munea.store.processedTransactions.v1';
  var BRAIN_URL = 'https://munea-brain-491603544409.asia-east1.run.app';
  var APP_KEY = 'mnk_03d3a1545a3c5215b924c162c54e83f2ecd059e5';
  // 給其他一般程式（notify.js）借用，不要再各抄一份通行碼（2026-11-20：鑰匙外洩掃描擋下第三份）。
  try { if (typeof window !== 'undefined') window.MuneaAppKey = APP_KEY; } catch (e) {}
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
  // 驗不過就再也不會過的原因：這種交易留在手機裡只會被蘋果一直重送，直接結案。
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
  var FAIL_KEY = 'munea.store.verifyFailures.v1';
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
  function clearVerifyFailures(txid, authUserId) {
    if (!txid) return;
    var all = verifyFailures();
    if (!(failureKey(txid, authUserId) in all)) return;
    delete all[failureKey(txid, authUserId)];
    try { localStorage.setItem(FAIL_KEY, JSON.stringify(all)); } catch (e) {}
  }
  // 上架的 App 不認「本機設定改後端位置」這條開發捷徑（資安檢測 F4，2026-12-02；跟 app.js devShortcutsAllowed 同一條規則）
  function devOverrideAllowed() {
    try {
      var dev = window.MUNEA_DEV_CONFIG || {};
      if (dev.enabled === true) return true;
      if (window.Capacitor && (window.Capacitor.isNativePlatform ? window.Capacitor.isNativePlatform() : true)) return false;
      return /^https?:$/.test(location.protocol);
    } catch (e) { return false; }
  }
  function brainBase() {
    try {
      var override = devOverrideAllowed() ? localStorage.getItem('munea.brainUrl') : null;
      if (override) return override.replace(/\/$/, '');
      var dev = window.MUNEA_DEV_CONFIG || {};  // 開發包釘測試機（正式包沒這塊設定）
      if (dev.enabled === true && dev.brainUrl) return String(dev.brainUrl).replace(/\/$/, '');
      return BRAIN_URL;
    } catch (e) { return BRAIN_URL; }
  }
  async function verify(transaction) {
    var auth = window.MuneaAuth;
    var state = auth && typeof auth.state === 'function' ? auth.state() : {};
    var token = auth && typeof auth.getAccessToken === 'function' ? await auth.getAccessToken() : null;
    if (!state.authUserId || !token) return { ok: false, reason: 'signin_required' };
    if (!transaction.signedTransaction) return { ok: false, reason: 'signed_transaction_missing' };
    try {
      var response = await fetch(brainBase() + '/apple/transaction', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': 'Bearer ' + token,
          'X-Munea-Key': APP_KEY
        },
        body: JSON.stringify({
          signedTransaction: transaction.signedTransaction,
          transactionId: transaction.transactionId
        })
      });
      var payload = await response.json().catch(function () { return {}; });
      if (!response.ok || !payload.ok || !payload.verified) {
        return { ok: false, reason: (payload.error && payload.error.code) || 'server_verification_failed' };
      }
      return { ok: true, payload: payload };
    } catch (e) {
      return { ok: false, reason: 'server_unavailable' };
    }
  }
  async function finish(transaction) {
    var p = plugin();
    if (!p || !p.finish || !transaction.transactionId) return;
    try { await p.finish({ transactionId: String(transaction.transactionId) }); } catch (e) {}
  }
  async function apply(transaction) {
    var data = typeof transaction === 'string' ? { productId: transaction } : (transaction || {});
    var pid = data.productId || '';
    var txid = String(data.transactionId || '');
    var seen = processedTransactions();
    var authState = window.MuneaAuth && typeof window.MuneaAuth.state === 'function' ? window.MuneaAuth.state() : {};
    var authUserId = authState && authState.authUserId;
    if (verifyAttemptsExhausted(txid, authUserId)) return { ok: false, reason: 'verify_retry_exhausted' };
    try {
      var verified = await verify(data);
      if (!verified.ok) {
        // 不結案的交易蘋果會在每次啟動時重送，於是同一筆錯誤會被送到天荒地老。
        // 分兩條路：這輩子都過不了的直接結案；還有機會的留著，但記次數、不要一直空打。
        if (PERMANENT_FAILURES.indexOf(verified.reason) >= 0) await finish(data);
        else noteVerifyFailure(txid, authUserId);
        return verified;
      }
      if (txid && seen.indexOf(txid) >= 0) { await finish(data); return { ok: true, duplicate: true, verified: true }; }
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
      if (txid) {
        seen.push(txid);
        localStorage.setItem(TX_KEY, JSON.stringify(seen.slice(-200)));
        clearVerifyFailures(txid, authUserId);   // 過了就把先前的失敗次數清掉，別讓舊帳影響以後
      }
      await finish(data);
      return { ok: true, duplicate: !!verified.payload.idempotentReplay, verified: true };
    } catch (e) { return { ok: false }; }
  }
  // 背景到帳（自動續訂、家人核准後）→ 直接生效
  (function listen() {
    var p = plugin();
    if (p && p.addListener) {
        try { p.addListener('purchase', function (d) { if (d && d.productId) void apply(d); }); } catch (e) {}
    }
  })();

  // 跳蘋果付款視窗；成功 → 生效 → {ok:true}
  async function purchase(pid) {
    var p = plugin();
    if (!p) return { ok: false, reason: 'unsupported' };
    if (!pid) return { ok: false, reason: 'badid' };
    try {
      var authState = window.MuneaAuth && typeof window.MuneaAuth.state === 'function' ? window.MuneaAuth.state() : {};
      // TEST 身分沒有可由伺服器驗證的真實會員 token，不能拿去綁 Apple 交易。
      // 開發包在本機模擬方案／點數，既可驗 UI，也不會誤扣 Sandbox 或污染正式帳。
      if (isDeveloperSimulation(authState)) return applyDeveloperSimulation(pid);
      var r = await p.purchase({ productId: pid, appAccountToken: authState.authUserId || '' });
      var st = (r && r.state) || 'error';
      if (st === 'purchased') {
        var applied = await apply(r);
        return { ok: !!applied.ok, duplicate: !!applied.duplicate, verified: !!applied.verified, reason: applied.reason, transactionId: r && r.transactionId };
      }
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
      if (subs.length) {
        var restored = await apply(subs[0]);
        return { ok: !!restored.ok, restored: subs[0].productId, reason: restored.reason };
      }
      return { ok: false, reason: 'none' };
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
     蘋果規定：一年最多跳 3 次、跳不跳由系統決定，呼叫成功不等於畫面有出現。 */
  async function requestReview() {
    var p = plugin();
    if (!p || !p.requestReview) return { ok: false, reason: 'unsupported' };
    try {
      var result = await p.requestReview();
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
    requestReview: requestReview
  };
})();

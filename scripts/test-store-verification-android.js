// Android（Google Play）內購橋接的行為測試：假的原生外掛＋假的伺服器，真的跑 web/src/store.js。
// iPhone 那條路由 scripts/test-store-verification.js 守；這支只看 Android 分支。
const assert = require('assert');
const fs = require('fs');
const vm = require('vm');
// 等不到東西時 node 會安靜結束、看起來像通過（2026-12-23 踩到）；沒跑到最後一行就算失敗
let reachedEnd = false;
process.on('exit', () => { if (!reachedEnd) { console.error('沒跑到最後就結束了'); process.exitCode = 1; } });

const AUTH_USER = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const POINTS = 'net.munea.app.points.200';
const PRO = 'net.munea.app.pro.monthly';
const source = fs.readFileSync('web/src/store.js', 'utf8');

function makeWorld(options = {}) {
  const storage = new Map();
  const world = {
    consentPending: !!options.consentPending,   // 還沒按過資料使用同意
    requests: [],
    applied: [],
    finishes: [],
    purchaseCalls: [],
    refreshes: 0,
    managed: 0,
    listeners: {},
    windowListeners: {},
    documentListeners: {},
    signedIn: options.signedIn !== false,
    purchaseResults: [],
    restoreTransactions: [],
    serverReply: () => ({ status: 200, body: { ok: true, verified: true, walletSummary: { purchased: 100 }, idempotentReplay: false } }),
    order: []
  };
  const plugin = {
    addListener(name, handler) { world.listeners[name] = handler; },
    async getProducts({ ids }) {
      return { products: ids.map(productId => ({ productId, displayName: `Play ${productId}`, description: '', displayPrice: 'NT$1' })) };
    },
    async purchase(args) {
      world.purchaseCalls.push(args);
      world.order.push('purchase');
      return { ...world.purchaseResults.shift() };
    },
    async finish(args) { world.finishes.push(args); world.order.push('finish'); return { ok: true }; },
    async restore() { return { transactions: world.restoreTransactions.map(tx => ({ ...tx })) }; },
    async manageSubscriptions() { world.managed += 1; return { ok: true }; },
    async requestReview() { return { shown: false, reason: 'not_supported' }; }
  };
  const windowObject = {
    MUNEA_DEV_CONFIG: { enabled: false },
    Capacitor: {
      Plugins: options.noPlugin ? {} : { Store: plugin },
      getPlatform() { return options.platform || 'android'; },
      isNativePlatform() { return true; }
    },
    MuneaAuth: {
      state() { return world.signedIn ? { authUserId: AUTH_USER } : {}; },
      async getAccessToken() { return world.signedIn ? 'test-access-token' : null; }
    },
    __muneaDataConsentPending: () => !!world.consentPending,
    __muneaApplyPurchase(productId, purchase) { world.applied.push({ productId, purchase }); world.order.push('apply'); return true; },
    __muneaSeatCodeBridge: { refreshPlan() { world.refreshes += 1; } },
    addEventListener(name, handler) { world.windowListeners[name] = handler; }
  };
  const context = {
    console,
    Date,
    localStorage: {
      getItem(key) { return storage.has(key) ? storage.get(key) : null; },
      setItem(key, value) { storage.set(key, String(value)); },
      removeItem(key) { storage.delete(key); }
    },
    location: { protocol: 'https:' },
    document: {
      visibilityState: 'visible',
      addEventListener(name, handler) { world.documentListeners[name] = handler; }
    },
    fetch: async (url, init) => {
      const request = { url, headers: init.headers, body: JSON.parse(init.body) };
      world.requests.push(request);
      world.order.push('verify');
      if (world.fetchGate) await world.fetchGate;
      const reply = world.serverReply(request);
      if (reply.throws) throw new Error('offline');
      return { ok: reply.status >= 200 && reply.status < 300, status: reply.status, async json() { return reply.body; } };
    },
    window: windowObject
  };
  vm.createContext(context);
  vm.runInContext(source, context);
  world.store = windowObject.MuneaStore;
  world.storage = storage;
  return world;
}

const purchased = (productId, token, extra = {}) => ({
  state: 'purchased', productId, transactionId: token, originalTransactionId: token,
  purchaseToken: token, orderId: 'GPA.0000-0000-0000-00001', platform: 'android', ...extra
});
const rejected = (code, retryable) => () => ({ status: 200, body: { ok: false, verified: false, retryable, error: { code } } });
const settle = () => new Promise(resolve => setTimeout(resolve, 0));

(async () => {
  // 1. 買點數包：先驗證、再生效、最後才結案（消耗）；送給伺服器的是購買憑證
  {
    const w = makeWorld();
    await settle();
    w.order.length = 0;
    w.purchaseResults.push(purchased(POINTS, 'token-points-1'));
    const result = await w.store.purchase(POINTS);
    assert.deepStrictEqual(JSON.parse(JSON.stringify(result)), { ok: true, duplicate: false, verified: true, transactionId: 'token-points-1' });
    assert.deepStrictEqual(w.order, ['purchase', 'verify', 'apply', 'finish']);
    assert.strictEqual(w.purchaseCalls[0].appAccountToken, AUTH_USER, '購買要綁登入帳號');
    const request = w.requests[0];
    assert.ok(request.url.endsWith('/google/transaction'), 'Android 要打 Google 驗證接口');
    assert.deepStrictEqual(request.body, { platform: 'android', purchaseToken: 'token-points-1', productId: POINTS, orderId: 'GPA.0000-0000-0000-00001' });
    assert.strictEqual(request.headers.Authorization, 'Bearer test-access-token');
    // 2026-12-17（資安檢測 L3）：安裝包不再內建通行碼，交易驗證只帶登入證。
    assert.ok(!Object.keys(request.headers).some(name => /munea-key/i.test(name)), '交易驗證不該再帶通行碼標頭');
    assert.deepStrictEqual(JSON.parse(JSON.stringify(w.finishes[0])), { transactionId: 'token-points-1', purchaseToken: 'token-points-1', productId: POINTS });
    assert.strictEqual(w.applied.length, 1);
    assert.deepStrictEqual(JSON.parse(JSON.stringify(w.applied[0].purchase.walletSummary)), { purchased: 100 });
  }

  // 2. 沒登入：不開 Google 付款視窗
  {
    const w = makeWorld({ signedIn: false });
    await settle();
    const result = await w.store.purchase(POINTS);
    assert.strictEqual(result.ok, false);
    assert.strictEqual(result.reason, 'signin_required');
    assert.strictEqual(w.purchaseCalls.length, 0, '未登入不可以叫出付款視窗');
    assert.strictEqual(w.requests.length, 0);
  }

  // 3. 使用者取消／付款處理中：不驗證、不生效、不結案
  for (const state of ['cancelled', 'pending']) {
    const w = makeWorld();
    await settle();
    w.purchaseResults.push({ state });
    const result = await w.store.purchase(POINTS);
    assert.strictEqual(result.ok, false);
    assert.strictEqual(result.reason, state);
    assert.strictEqual(w.requests.length + w.applied.length + w.finishes.length, 0);
  }

  // 4. 外掛回的商店狀態會對到畫面已經會講的原因，原本的原因留在 storeReason
  for (const [state, reason] of [['network_error', 'server_unavailable'], ['billing_unavailable', 'unsupported'], ['item_unavailable', 'notfound'], ['notfound', 'notfound']]) {
    const w = makeWorld();
    await settle();
    w.purchaseResults.push({ state });
    const result = await w.store.purchase(POINTS);
    assert.strictEqual(result.reason, reason, state);
    if (state !== reason) assert.strictEqual(result.storeReason, state);
  }

  // 5. 伺服器說「這張憑證不會過」：不生效、而且絕不結案（結案＝告訴 Google 貨給了）
  {
    const w = makeWorld();
    await settle();
    w.serverReply = rejected('google_account_id_mismatch', false);
    w.purchaseResults.push(purchased(POINTS, 'token-foreign'));
    const result = await w.store.purchase(POINTS);
    assert.strictEqual(result.ok, false);
    assert.strictEqual(result.reason, 'apple_account_token_mismatch', '畫面沿用「這筆購買屬於另一個帳號」那句');
    assert.strictEqual(result.storeReason, 'google_account_id_mismatch');
    assert.strictEqual(w.applied.length, 0);
    assert.strictEqual(w.finishes.length, 0, '沒入帳不可以結案，Google 才會自動退款');
    // 同一張憑證之後由外掛補送：不再打伺服器
    await w.listeners.purchase(purchased(POINTS, 'token-foreign'));
    await settle();
    assert.strictEqual(w.requests.length, 1);
  }

  // 6. 伺服器暫時驗不了（例如 Google 憑證還沒設定）：不生效、不結案，重試最多三次
  {
    const w = makeWorld();
    await settle();
    w.serverReply = rejected('google_play_credentials_missing', true);
    for (let attempt = 0; attempt < 5; attempt += 1) {
      w.listeners.purchase(purchased(POINTS, 'token-retry'));
      await settle(); await settle();
    }
    assert.strictEqual(w.requests.length, 3, '同一筆最多問三次');
    assert.strictEqual(w.applied.length + w.finishes.length, 0);
    w.purchaseResults.push(purchased(PRO, 'token-sub-fail'));
    const result = await w.store.purchase(PRO);
    assert.strictEqual(result.reason, 'server_verification_failed');
    assert.strictEqual(result.storeReason, 'google_play_credentials_missing');
  }

  // 6.5 主機 5xx、連不上都不扣次數；親手按購買不受次數上限限制、但永遠不結案（2026-12-24）
  {
    for (const down of [() => ({ status: 503, body: { ok: false } }), () => ({ throws: true })]) {
      const w = makeWorld();
      await settle();
      w.serverReply = down;
      for (let attempt = 0; attempt < 5; attempt += 1) {
        w.listeners.purchase(purchased(POINTS, 'token-down'));
        await settle(); await settle();
      }
      assert.strictEqual(w.requests.length, 5, '主機掛掉不可以把已付款的交易永遠放棄');
      assert.strictEqual(w.applied.length + w.finishes.length, 0);
    }
    const w = makeWorld();
    await settle();
    w.serverReply = rejected('google_play_credentials_missing', true);
    for (let attempt = 0; attempt < 5; attempt += 1) {
      w.listeners.purchase(purchased(PRO, 'token-hand'));
      await settle(); await settle();
    }
    assert.strictEqual(w.requests.length, 3);
    w.restoreTransactions = [purchased(PRO, 'token-hand')];
    await w.store.restore();
    assert.strictEqual(w.requests.length, 4, '按恢復購買要真的再問一次');
    assert.strictEqual(w.finishes.length, 0, 'Android 沒入帳永遠不結案');
    w.serverReply = () => ({ status: 200, body: { ok: true, verified: true, idempotentReplay: false } });
    w.purchaseResults.push(purchased(PRO, 'token-hand'));
    assert.strictEqual((await w.store.purchase(PRO)).ok, true, '親手按購買也一樣');
  }

  // 7. 付款還在處理中（伺服器回 pending）與連不上：不扣重試次數的只有 pending
  {
    const w = makeWorld();
    await settle();
    w.serverReply = rejected('google_purchase_pending', true);
    for (let attempt = 0; attempt < 5; attempt += 1) {
      w.listeners.purchase(purchased(POINTS, 'token-pending'));
      await settle(); await settle();
    }
    assert.strictEqual(w.requests.length, 5, '付款處理中不算失敗，之後還要能再問');
    assert.strictEqual(w.finishes.length, 0);
    w.serverReply = () => ({ throws: true });
    w.purchaseResults.push(purchased(POINTS, 'token-offline'));
    assert.strictEqual((await w.store.purchase(POINTS)).reason, 'server_unavailable');
    assert.strictEqual(w.finishes.length, 0);
  }

  // 8. 同一筆同時從「購買結果」與「補送」兩條路進來：只生效一次
  {
    const w = makeWorld();
    await settle();
    w.purchaseResults.push(purchased(POINTS, 'token-race'));
    let openGate;
    w.fetchGate = new Promise(resolve => { openGate = resolve; });
    const viaPurchase = w.store.purchase(POINTS);
    await settle();   // 第一條路已經在等伺服器回覆
    w.listeners.purchase(purchased(POINTS, 'token-race'));
    await settle();
    openGate();
    w.fetchGate = null;
    await viaPurchase; await settle(); await settle();
    assert.strictEqual(w.applied.length, 1, '同一筆不可以生效兩次');
    assert.strictEqual(w.requests.length, 1);
    // 之後外掛又補送同一筆：只補結案，不再生效
    await w.listeners.purchase(purchased(POINTS, 'token-race'));
    await settle(); await settle();
    assert.strictEqual(w.applied.length, 1);
    assert.ok(w.finishes.length >= 2);
  }

  // 9. 外掛交回「上次已入帳但沒結案」的舊點數包：補結案後，再開一次付款視窗買新的
  {
    const w = makeWorld();
    await settle();
    w.purchaseResults.push(purchased(POINTS, 'token-old'));
    await w.store.purchase(POINTS);
    w.serverReply = request => ({ status: 200, body: { ok: true, verified: true, walletSummary: { purchased: 200 }, idempotentReplay: request.body.purchaseToken === 'token-old' } });
    w.purchaseResults.push(purchased(POINTS, 'token-old', { recovered: true }), purchased(POINTS, 'token-new'));
    const result = await w.store.purchase(POINTS);
    assert.strictEqual(result.ok, true);
    assert.strictEqual(result.transactionId, 'token-new');
    assert.strictEqual(w.purchaseCalls.length, 3);
    assert.strictEqual(w.applied.length, 2, '舊的那包不重複生效，新的那包生效');
  }

  // 10. 訂閱：同一張憑證（續訂、重新訂閱不換編號）使用者再按一次購買／回復，畫面仍要更新
  {
    const w = makeWorld();
    await settle();
    const billing = { activePlan: 'pro', subscription: { status: 'active', expiresAt: '2027-01-15T00:00:00Z' } };
    w.serverReply = () => ({ status: 200, body: { ok: true, verified: true, billing, walletSummary: { includedMonthly: 200 }, idempotentReplay: false } });
    w.purchaseResults.push(purchased(PRO, 'token-sub'));
    assert.strictEqual((await w.store.purchase(PRO)).ok, true);
    assert.deepStrictEqual(JSON.parse(JSON.stringify(w.applied[0].purchase.billing)), billing);
    w.restoreTransactions = [purchased('net.munea.app.plus.monthly', 'token-plus'), purchased(PRO, 'token-sub')];
    const restored = await w.store.restore();
    assert.strictEqual(restored.ok, true);
    assert.strictEqual(restored.restored, PRO, '有兩個訂閱時先回復 Pro');
    assert.strictEqual(w.applied.length, 2, '親手按回復要更新畫面');
    // 背景補送同一筆訂閱則不重複生效（不重複跳「訂閱成功」）
    await w.listeners.purchase(purchased(PRO, 'token-sub'));
    await settle(); await settle();
    assert.strictEqual(w.applied.length, 2);
    w.restoreTransactions = [];
    assert.strictEqual((await w.store.restore()).reason, 'none');
  }

  // 11. 開 App 靜靜對帳：有訂閱就拿去問伺服器（續訂才會更新到期日），不跳提示、不重複生效
  {
    const w = makeWorld();
    w.restoreTransactions = [purchased(PRO, 'token-sub')];
    w.storage.clear();
    const first = await w.store.syncSubscription();
    // 載入時已自動跑過一次（當時沒有訂閱），半小時內不重複問
    assert.strictEqual(first.reason, 'skipped');
    const fresh = makeWorld({ signedIn: false });
    fresh.restoreTransactions = [purchased(PRO, 'token-sub')];
    assert.strictEqual((await fresh.store.syncSubscription()).reason, 'signin_required');
    fresh.signedIn = true;
    fresh.windowListeners['munea:auth-state']();
    await settle(); await settle(); await settle();
    assert.strictEqual(fresh.requests.length, 1, '登入後自動對帳一次');
    assert.ok(fresh.requests[0].url.endsWith('/google/transaction'));
    assert.strictEqual(fresh.requests[0].body.purchaseToken, 'token-sub');
    assert.strictEqual(fresh.applied.length, 0, '靜靜對帳不可以跳「訂閱成功」');
    assert.strictEqual(fresh.finishes.length, 1, '順手補確認，免得 Google 三天後退款');
    assert.strictEqual(fresh.refreshes, 1, '對完請畫面重讀方案');
    fresh.documentListeners.visibilitychange();
    await settle(); await settle();
    assert.strictEqual(fresh.requests.length, 1, '半小時內回到前景不重複問');
  }

  // 11.5 還沒按資料使用同意：購買憑證不往伺服器送，也不算失敗；按了同意就接著驗（資安檢測 4.1.2.1.1）
  {
    const w = makeWorld({ consentPending: true });
    w.restoreTransactions = [purchased(PRO, 'token-wait')];
    w.windowListeners['munea:auth-state']();
    w.documentListeners.visibilitychange();
    await settle(); await settle(); await settle();
    assert.strictEqual(w.requests.length, 0, '沒同意就把購買憑證送出去了');
    w.consentPending = false;
    w.windowListeners['munea:data-consent-given']();
    await settle(); await settle(); await settle();
    assert.strictEqual(w.requests.length, 1, '按了同意要接著對帳一次');
    assert.strictEqual(w.finishes.length, 1);
  }

  // 12. 管理訂閱、評分、沒有外掛
  {
    const w = makeWorld();
    assert.strictEqual((await w.store.manageSubscriptions()).ok, true);
    assert.strictEqual(w.managed, 1);
    assert.deepStrictEqual(JSON.parse(JSON.stringify(await w.store.requestReview())), { ok: false, reason: 'unsupported' });
    const bare = makeWorld({ noPlugin: true });
    assert.strictEqual(bare.store.available(), false);
    assert.strictEqual((await bare.store.purchase(POINTS)).reason, 'unsupported');
    assert.strictEqual(Object.keys(bare.windowListeners).length, 0);
  }

  // 13. iPhone 不受影響：同一份程式在 iPhone 上仍打蘋果驗證接口、不啟動 Android 對帳
  {
    const w = makeWorld({ platform: 'ios' });
    await settle();
    assert.strictEqual(Object.keys(w.windowListeners).length, 0);
    w.purchaseResults.push({ state: 'purchased', productId: POINTS, transactionId: '100000000000009', signedTransaction: 'a.b.c' });
    const result = await w.store.purchase(POINTS);
    assert.strictEqual(result.ok, true);
    assert.ok(w.requests[0].url.endsWith('/apple/transaction'));
    assert.deepStrictEqual(w.requests[0].body, { signedTransaction: 'a.b.c', transactionId: '100000000000009' });
    assert.deepStrictEqual(JSON.parse(JSON.stringify(w.finishes[0])), { transactionId: '100000000000009' });
  }

  // 14. 商品代號兩個商店共用，而且符合 Google 的命名規則（小寫英數、底線、句點；開頭是小寫英數）
  {
    const w = makeWorld();
    const ids = w.store.productIds();
    assert.strictEqual(ids.length, 8);
    for (const id of ids) assert.ok(/^[a-z0-9][a-z0-9_.]*$/.test(id), id);
    const native = fs.readFileSync('android/app/src/main/java/net/munea/app/StorePlugin.java', 'utf8');
    assert.ok(native.includes('@CapacitorPlugin(name = "Store")'), 'Android 外掛名稱要跟 iPhone 一樣叫 Store');
    for (const method of ['getProducts', 'purchase', 'restore', 'manageSubscriptions', 'finish', 'requestReview']) {
      assert.ok(new RegExp(`@PluginMethod\\s+public void ${method}\\(PluginCall call\\)`).test(native), `Android 外掛缺 ${method}`);
    }
    const activity = fs.readFileSync('android/app/src/main/java/net/munea/app/MainActivity.java', 'utf8');
    assert.ok(activity.includes('registerPlugin(StorePlugin.class);'));
    assert.ok(activity.indexOf('registerPlugin(StorePlugin.class);') < activity.indexOf('super.onCreate('), '外掛要在 super.onCreate 之前登記');
    const manifest = fs.readFileSync('android/app/src/main/AndroidManifest.xml', 'utf8');
    assert.ok(manifest.includes('android:name="com.android.vending.BILLING"'));
    const gradle = fs.readFileSync('android/app/build.gradle', 'utf8');
    assert.ok(/implementation "com\.android\.billingclient:billing:\d+\.\d+\.\d+"/.test(gradle));
  }

  // 開發時改連別台伺服器的位址：只收 https，http 只給本機與區網；其他一律退回正式位址
  // （登入憑證與購買憑證會送到這個位址，不能被帶去別的地方）。
  {
    const match = source.match(/function checkedBase\(candidate\) \{[\s\S]*?\n  \}\r?\n/);
    const devHost = source.match(/var DEV_HOST = .*;/);
    assert.ok(match && devHost, 'store.js lost checkedBase() or DEV_HOST');
    const sandbox = { BRAIN_URL: 'https://prod.example', URL };
    vm.createContext(sandbox);
    vm.runInContext(devHost[0] + match[0] + ';this.checkedBase = checkedBase;', sandbox);
    const expected = {
      'https://staging.example.run.app/': 'https://staging.example.run.app',
      'http://localhost:8787': 'http://localhost:8787',
      'http://192.168.1.20:8787/': 'http://192.168.1.20:8787',
      'http://evil.example': 'https://prod.example',
      'http://10.evil.example': 'https://prod.example',   // 開頭長得像區網的外部網域
      'javascript:alert(1)': 'https://prod.example',
      'https://user:pw@evil.example': 'https://prod.example',
      '//evil.example': 'https://prod.example',
      '': 'https://prod.example',
    };
    for (const [input, want] of Object.entries(expected)) {
      assert.strictEqual(sandbox.checkedBase(input), want, 'checkedBase(' + JSON.stringify(input) + ')');
    }
    assert.ok(!/override\.replace\(|String\(dev\.brainUrl\)\.replace\(/.test(source), 'brainBase() must go through checkedBase()');
  }

  reachedEnd = true;
  console.log('Android store verification PASS');
})().catch(error => { console.error(error); process.exit(1); });

const fs = require('fs');
const vm = require('vm');
// 等不到東西時 node 會安靜結束、看起來像通過（2026-12-23 踩到）；沒跑到最後一行就算失敗
let reachedEnd = false;
process.on('exit', () => { if (!reachedEnd) { console.error('沒跑到最後就結束了'); process.exitCode = 1; } });

const appSource = fs.readFileSync('web/src/app.js', 'utf8');
const localizedExpiryBinding = "muneaT('subscription.expiryDate', '訂閱到期日：{date}', { date })";
const localizedExpiryBindingCount = appSource.split(localizedExpiryBinding).length - 1;
if (localizedExpiryBindingCount < 2) {
  throw new Error(
    'settings plan card and subscription summary must keep the verified expiry date visible through the localized copy contract',
  );
}
for (const locale of ['zh-TW', 'en', 'ja', 'es']) {
  const catalog = JSON.parse(fs.readFileSync(`web/src/i18n/${locale}.json`, 'utf8'));
  const template = catalog['subscription.expiryDate'];
  if (typeof template !== 'string' || !template.includes('{date}')) {
    throw new Error(`${locale} subscription.expiryDate must preserve the verified date placeholder`);
  }
}

const storage = new Map();
let serverCalls = 0;
let applied = 0;
let finished = 0;
let managed = 0;
let nativePurchases = 0;
let productLoads = 0;
let deliverFromStore = null;          // 商店在背景補送交易的那條路
let serverStatus = 200;
let networkDown = false;
let signedIn = true;
const authListeners = [];
let loadedProductIds = [];
let serverAllows = true;
let serverFailureCode = 'apple_signature_verification_failed';
let restoreTransactions = [];
let appliedPurchase = null;
const appliedIds = [];
let currentTransaction = {
  state: 'purchased',
  productId: 'net.munea.app.points.200',
  transactionId: '100000000000001',
  originalTransactionId: '100000000000001',
  signedTransaction: 'header.payload.signature'
};

const plugin = {
  addListener(name, handler) { if (name === 'purchase') deliverFromStore = handler; },
  async getProducts({ ids }) {
    productLoads += 1;
    loadedProductIds = ids.slice();
    return {
      products: ids.map(productId => ({
        productId,
        displayName: `Localized ${productId}`,
        description: 'Localized product description',
        displayPrice: productId.includes('.monthly') ? '$19.99' : '$99.99'
      }))
    };
  },
  async purchase() { nativePurchases += 1; return { ...currentTransaction }; },
  async finish() { finished += 1; return { ok: true }; },
  async restore() { return { transactions: restoreTransactions.map(tx => ({ ...tx })) }; },
  async manageSubscriptions() { managed += 1; return { ok: true }; }
};

const context = {
  console,
  localStorage: {
    getItem(key) { return storage.has(key) ? storage.get(key) : null; },
    setItem(key, value) { storage.set(key, String(value)); },
    removeItem(key) { storage.delete(key); }
  },
  fetch: async () => {
    serverCalls += 1;
    if (networkDown) throw new Error('offline');
    return {
      ok: serverAllows && serverStatus === 200,
      status: serverStatus,
      async json() {
        return serverAllows
          ? {
              ok: true,
              verified: true,
              walletSummary: { purchased: 200 },
              idempotentReplay: serverCalls > 1,
              billing: currentTransaction.productId.includes('.plus.')
                ? { subscription: { status: 'active', expiresAt: '2026-08-14T00:00:00Z' } }
                : null
            }
          : { ok: false, verified: false, error: { code: serverFailureCode } };
      }
    };
  },
  window: {
    MUNEA_DEV_CONFIG: { enabled: false },
    Capacitor: { Plugins: { Store: plugin } },
    MuneaAuth: {
      state() { return { authUserId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' }; },
      async getAccessToken() { return signedIn ? 'test-access-token' : null; }
    },
    addEventListener(name, handler) { if (name === 'munea:auth-state') authListeners.push(handler); },
    __muneaDataConsentPending: () => false,   // 已經按過資料使用同意的人
    __muneaApplyPurchase(_productId, purchase) { applied += 1; appliedIds.push(purchase.transactionId); appliedPurchase = purchase; return true; }
  }
};
context.window.window = context.window;
context.window.localStorage = context.localStorage;
context.window.fetch = context.fetch;

vm.createContext(context);
vm.runInContext(fs.readFileSync('web/src/store.js', 'utf8'), context);

(async () => {
  const expectedPointProducts = {
    100: 'net.munea.app.points.200',
    300: 'net.munea.app.points.500',
    600: 'net.munea.app.points.1000',
    1000: 'net.munea.app.points.1800'
  };
  for (const [points, productId] of Object.entries(expectedPointProducts)) {
    if (context.window.MuneaStore.ptsId(Number(points)) !== productId) {
      throw new Error(`point package ${points} is not mapped to ${productId}`);
    }
  }
  const expectedAllProducts = [
    'net.munea.app.plus.monthly',
    'net.munea.app.plus.yearly',
    'net.munea.app.pro.monthly',
    'net.munea.app.pro.yearly',
    ...Object.values(expectedPointProducts)
  ];
  const localizedProducts = await context.window.MuneaStore.getProducts();
  if (!localizedProducts.ok || localizedProducts.products.length !== 8 ||
      productLoads !== 1 || loadedProductIds.join('|') !== expectedAllProducts.join('|')) {
    throw new Error('StoreKit localized product query did not load the exact 8-product set');
  }
  const cachedProduct = context.window.MuneaStore.product('net.munea.app.plus.monthly');
  if (!cachedProduct || cachedProduct.displayPrice !== '$19.99' ||
      cachedProduct.displayName !== 'Localized net.munea.app.plus.monthly') {
    throw new Error('localized StoreKit product metadata was not cached for App UI use');
  }

  const first = await context.window.MuneaStore.purchase(currentTransaction.productId);
  if (!first.ok || !first.verified || serverCalls !== 1 || applied !== 1 || finished !== 1) {
    throw new Error('verified purchase did not follow verify/apply/finish order');
  }

  const duplicate = await context.window.MuneaStore.purchase(currentTransaction.productId);
  if (!duplicate.ok || !duplicate.duplicate || serverCalls !== 2 || applied !== 1 || finished !== 2) {
    throw new Error('duplicate transaction was applied more than once or skipped server verification');
  }

  serverAllows = false;
  currentTransaction = { ...currentTransaction, transactionId: '100000000000002' };
  const rejected = await context.window.MuneaStore.purchase(currentTransaction.productId);
  if (rejected.ok || applied !== 1 || finished !== 2) {
    throw new Error('rejected transaction reached local entitlement or StoreKit finish');
  }

  serverAllows = true;
  currentTransaction = {
    ...currentTransaction,
    productId: 'net.munea.app.plus.monthly',
    transactionId: '100000000000003'
  };
  const subscription = await context.window.MuneaStore.purchase(currentTransaction.productId);
  if (!subscription.ok || applied !== 2 || finished !== 3 || !appliedPurchase.billing ||
      appliedPurchase.billing.subscription.expiresAt !== '2026-08-14T00:00:00Z') {
    throw new Error('verified subscription expiry was not forwarded to the app UI');
  }

  restoreTransactions = [{
    state: 'purchased',
    productId: 'net.munea.app.plus.monthly',
    transactionId: '100000000000004',
    originalTransactionId: '100000000000004',
    signedTransaction: 'header.payload.signature'
  }];
  const restored = await context.window.MuneaStore.restore();
  // 前面那包驗不過的點數（…002）也趁恢復購買再驗一次：這次主機肯收，一起入帳（2026-12-24）
  if (!restored.ok || restored.restored !== 'net.munea.app.plus.monthly' || applied !== 4 || finished !== 5 ||
      appliedIds.slice(-2).join('|') !== '100000000000004|100000000000002') {
    throw new Error('restore did not verify, apply, and finish the active subscription');
  }

  const manageResult = await context.window.MuneaStore.manageSubscriptions();
  if (!manageResult.ok || managed !== 1) {
    throw new Error('native subscription management was not opened');
  }

  const callsBeforeSimulation = serverCalls;
  const nativeBeforeSimulation = nativePurchases;
  context.window.MUNEA_DEV_CONFIG = { enabled: true };
  context.window.MuneaAuth.state = () => ({
    authUserId: '00000000-0000-4000-8000-000000000104',
    developerMode: true
  });
  const simulated = await context.window.MuneaStore.purchase('net.munea.app.pro.monthly');
  if (!simulated.ok || !simulated.simulated || serverCalls !== callsBeforeSimulation ||
      nativePurchases !== nativeBeforeSimulation || applied !== 5) {
    throw new Error('developer purchase must simulate locally without Apple charge or server verification');
  }

  // ── 驗不過的交易不准無限重送（2026-07-30）────────────────────────────────────
  // 正式庫累積 168 筆 apple_transaction_rejected、全同一個帳號、最新一筆就發生在查詢當下：
  // 舊寫法驗不過就直接 return，交易沒結案 → 蘋果每次啟動都重送同一筆 → 永遠空轉。
  // 上面驗開發模擬時把身分換成 developerMode，這裡要換回真的使用者，否則購買不會走伺服器驗證
  context.window.MUNEA_DEV_CONFIG = { enabled: false };
  context.window.MuneaAuth.state = () => (signedIn ? { authUserId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' } : {});
  serverAllows = false;
  // 商店背景補送一筆，等它處理完
  const settle = async () => { for (let i = 0; i < 20; i += 1) await new Promise(resolve => setTimeout(resolve, 0)); };
  const redeliver = async () => { deliverFromStore({ ...currentTransaction }); await settle(); };

  // ① 「現在不行、之後可能行」（帳號記號對不上＝這筆是用另一個帳號買的）：
  //    絕不能結案（結案＝用戶付的錢永遠拿不到東西），但要有次數上限、不要一直打伺服器
  serverFailureCode = 'apple_account_token_mismatch';
  currentTransaction = {
    ...currentTransaction,
    productId: 'net.munea.app.points.200',
    transactionId: '100000000000010'
  };
  const finishedBeforeRecoverable = finished;
  const callsBeforeRecoverable = serverCalls;
  for (let attempt = 0; attempt < 3; attempt += 1) await redeliver();
  if (finished !== finishedBeforeRecoverable) {
    throw new Error('a recoverable failure must never finish the transaction');
  }
  if (serverCalls !== callsBeforeRecoverable + 3) {
    throw new Error('the first three attempts must still reach the server; actual=' + (serverCalls - callsBeforeRecoverable));
  }
  await redeliver();
  if (serverCalls !== callsBeforeRecoverable + 3 || finished !== finishedBeforeRecoverable) {
    throw new Error('a transaction that already failed three times must stop hammering the server');
  }
  // 次數上限只擋背景重送：使用者親手按購買，還是要真的去問（2026-12-24）
  const byHand = await context.window.MuneaStore.purchase(currentTransaction.productId);
  if (serverCalls !== callsBeforeRecoverable + 4 || byHand.reason !== 'apple_account_token_mismatch') {
    throw new Error('a purchase the user started by hand must reach the server; reason=' + byHand.reason);
  }

  // ② 永遠不會過的（不是我們賣的商品）：結案，讓蘋果別再送
  serverFailureCode = 'apple_product_not_allowed';
  currentTransaction = { ...currentTransaction, transactionId: '100000000000011' };
  const finishedBeforePermanent = finished;
  const permanent = await context.window.MuneaStore.purchase(currentTransaction.productId);
  if (permanent.ok || finished !== finishedBeforePermanent + 1) {
    throw new Error('a permanently invalid transaction must be finished so StoreKit stops resending it');
  }

  // ③ 簽章驗不過可能只是伺服器一時抓不到蘋果的憑證 → 不准結案
  serverFailureCode = 'apple_signature_verification_failed';
  currentTransaction = { ...currentTransaction, transactionId: '100000000000012' };
  const finishedBeforeSignature = finished;
  await context.window.MuneaStore.purchase(currentTransaction.productId);
  if (finished !== finishedBeforeSignature) {
    throw new Error('a signature failure may be temporary and must not be finished');
  }

  // ④ 主機連不上、主機掛了、還沒登入：不是這筆購買的問題，不計次、不結案，之後要驗得過（2026-12-24）
  const outages = [
    ['連不上主機', () => { networkDown = true; }],
    ['主機 5xx', () => { serverAllows = false; serverStatus = 503; }],
    ['還沒登入', () => { signedIn = false; }]
  ];
  for (let i = 0; i < outages.length; i += 1) {
    const [label, breakIt] = outages[i];
    currentTransaction = { ...currentTransaction, transactionId: '10000000000002' + i };
    const finishedBefore = finished;
    const appliedBefore = applied;
    serverAllows = true;
    breakIt();
    for (let attempt = 0; attempt < 4; attempt += 1) await redeliver();
    if (finished !== finishedBefore || applied !== appliedBefore) throw new Error(label + '：不可以結案或生效');
    networkDown = false; serverStatus = 200; serverAllows = true; signedIn = true;
    await redeliver();
    if (applied !== appliedBefore + 1 || finished !== finishedBefore + 1) {
      throw new Error(label + '四次以後，恢復正常卻驗不過了（付了錢拿不到東西）');
    }
  }

  // ⑤ 開 App 時還沒登入好、商店只補送一次：登入完成後要自己接著驗
  {
    currentTransaction = { ...currentTransaction, transactionId: '100000000000030' };
    const appliedBefore = applied;
    signedIn = false;
    await redeliver();
    signedIn = true;
    authListeners.forEach(handler => handler());
    await settle();
    if (applied !== appliedBefore + 1) throw new Error('登入後沒有接著驗那筆已付款的交易');
    authListeners.forEach(handler => handler());
    await settle();
    if (applied !== appliedBefore + 1) throw new Error('驗過的不可以再生效一次');
  }

  // ⑥ 點數包背景驗到次數用完：按「恢復購買」要再驗一次（商店的恢復清單裡沒有點數包）
  {
    restoreTransactions = [];
    currentTransaction = { ...currentTransaction, transactionId: '100000000000031' };
    serverAllows = false;
    serverFailureCode = 'apple_signature_verification_failed';
    for (let attempt = 0; attempt < 4; attempt += 1) await redeliver();
    serverAllows = true;
    const recovered = await context.window.MuneaStore.restore();
    if (!recovered.ok || appliedIds.filter(id => id === '100000000000031').length !== 1) {
      throw new Error('按恢復購買沒有把付過錢的點數包再驗一次：' + JSON.stringify(recovered));
    }
    if ((await context.window.MuneaStore.restore()).reason !== 'none') throw new Error('都入帳了就回到「沒有可恢復的」');
  }

  // ⑦ 舊版已經誤判放棄的（v1 記滿三次）：更新後背景要能自己再驗
  {
    currentTransaction = { ...currentTransaction, transactionId: '100000000000032' };
    storage.set('munea.store.verifyFailures.v1', JSON.stringify({ '100000000000032@aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa': 3 }));
    const appliedBefore = applied;
    await redeliver();
    if (applied !== appliedBefore + 1) throw new Error('舊版放棄的交易更新後仍然卡住');
  }
  if (!/'munea\.store\.verifyFailures\.v2',/.test(appSource)) throw new Error('換帳號清理要保留這把次數紀錄（綁交易編號）');

  serverAllows = true;
  serverFailureCode = 'apple_signature_verification_failed';

  reachedEnd = true;
  console.log('Store server verification PASS', {
    serverCalls,
    applied,
    finished,
    managed,
    nativePurchases,
    productLoads
  });
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});

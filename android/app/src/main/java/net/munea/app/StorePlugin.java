package net.munea.app;

import android.app.Activity;
import android.content.Intent;
import android.net.Uri;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;

import androidx.annotation.NonNull;
import androidx.annotation.Nullable;

import com.android.billingclient.api.AcknowledgePurchaseParams;
import com.android.billingclient.api.BillingClient;
import com.android.billingclient.api.BillingClientStateListener;
import com.android.billingclient.api.BillingFlowParams;
import com.android.billingclient.api.BillingResult;
import com.android.billingclient.api.ConsumeParams;
import com.android.billingclient.api.PendingPurchasesParams;
import com.android.billingclient.api.ProductDetails;
import com.android.billingclient.api.Purchase;
import com.android.billingclient.api.QueryProductDetailsParams;
import com.android.billingclient.api.QueryPurchasesParams;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;

/**
 * 沐寧 · Google Play 付款原生橋接（2026-12-16）
 *
 * 跟 iPhone 的 ios/App/App/StorePlugin.swift 是一對：外掛同名（Store）、方法與回傳欄位對齊，
 * 網頁層 web/src/store.js 兩邊共用同一套流程。
 *
 * 守的規矩：
 *  - 沒帶登入帳號編號（appAccountToken）就不開付款視窗；編號會放進 Google 的 obfuscatedAccountId，
 *    伺服器驗證時靠它確認「這筆是現在登入的這個人買的」。
 *  - 這裡只負責「付款」與「把購買憑證交給網頁層」；入不入帳由伺服器向 Google 查證後決定。
 *  - finish（點數包＝消耗、訂閱＝確認）只在伺服器驗過之後由網頁層呼叫。沒結案的購買
 *    Google 三天內會自動退款，所以驗不過的絕不能結案。
 *  - 付款處理中（PENDING，例如超商付款）不算買到；等 Google 通知完成才送 purchase 事件。
 *
 * 商品種類靠代號分：含 ".points." 的是一次性點數包（消耗型），其餘是訂閱。
 * 用的 Google Play Billing Library 寫法以 8.0 起就穩定的介面為準（依賴版本見 android/app/build.gradle）。
 */
@CapacitorPlugin(name = "Store")
public class StorePlugin extends Plugin {

    private static final String PLAY_STORE_PACKAGE = "com.android.vending";
    private static final String SUBSCRIPTIONS_URL = "https://play.google.com/store/account/subscriptions";
    private static final long CONNECT_TIMEOUT_MS = 15_000L;
    private static final long STALE_PURCHASE_CALL_MS = 10 * 60_000L;

    private interface Ready {
        void run(boolean ok, int responseCode);
    }

    private interface OwnedCallback {
        void run(List<Purchase> owned, boolean ok);
    }

    private final Handler main = new Handler(Looper.getMainLooper());
    // 以下狀態只在主執行緒上讀寫（所有進入點與 Google 的回呼都先轉回主執行緒）
    private BillingClient client;
    private boolean connecting = false;
    private final List<Ready> waiters = new ArrayList<>();
    private PluginCall pendingPurchaseCall;
    private String pendingProductId = "";
    private long pendingSince = 0L;
    // 這次開啟期間已經交給網頁層的購買憑證：同一筆不重複送
    private final Set<String> deliveredTokens = new HashSet<>();

    @Override
    public void load() {
        onMain(() -> {
            client = BillingClient.newBuilder(getContext())
                .setListener((billingResult, purchases) -> onMain(() -> handlePurchasesUpdated(billingResult, purchases)))
                .enablePendingPurchases(PendingPurchasesParams.newBuilder().enableOneTimeProducts().build())
                .enableAutoServiceReconnection()
                .build();
            // 先連上；連上後會把上次沒結案的購買補送給網頁層
            whenReady((ok, code) -> { });
        });
    }

    @Override
    protected void handleOnResume() {
        super.handleOnResume();
        // 回到 App（含從 Google Play 付款頁、訂閱管理頁回來）：補送還沒結案的購買
        onMain(this::sweepUnfinished);
    }

    @Override
    protected void handleOnDestroy() {
        onMain(() -> {
            finishPurchaseCall("error");
            flushWaiters(false, BillingClient.BillingResponseCode.SERVICE_DISCONNECTED);
            if (client != null) {
                try {
                    client.endConnection();
                } catch (Exception ignored) {
                    // 關閉時出錯不影響 App 結束
                }
                client = null;
            }
        });
        super.handleOnDestroy();
    }

    // ───────────────────────── 給網頁層的方法 ─────────────────────────

    /** 商品名稱與在地價格（價格由 Google 依使用者的商店地區給，App 不寫死）。 */
    @PluginMethod
    public void getProducts(PluginCall call) {
        final List<String> ids = readIds(call);
        onMain(() -> whenReady((ok, code) -> {
            if (!ok) {
                call.reject("Google Play 商店暫時連不上", stateFor(code));
                return;
            }
            final Map<String, ProductDetails> found = new HashMap<>();
            queryDetails(ids, found, () -> {
                JSArray products = new JSArray();
                for (String id : ids) {
                    ProductDetails details = found.get(id);
                    if (details == null) continue;
                    JSObject item = new JSObject();
                    item.put("id", details.getProductId());
                    item.put("productId", details.getProductId());
                    item.put("title", details.getTitle());
                    item.put("displayName", details.getName());
                    item.put("description", details.getDescription());
                    item.put("displayPrice", displayPrice(details));
                    products.put(item);
                }
                JSObject result = new JSObject();
                result.put("products", products);
                call.resolve(result);
            });
        }));
    }

    /**
     * 開 Google Play 付款視窗。回 state：
     * purchased（附購買憑證，交給伺服器驗）／cancelled／pending／notfound／signin_required／
     * network_error／billing_unavailable／item_unavailable／already_owned／busy／error。
     */
    @PluginMethod
    public void purchase(PluginCall call) {
        final String productId = safe(call.getString("productId", ""));
        final String accountId = safe(call.getString("appAccountToken", ""));
        onMain(() -> {
            if (productId.isEmpty()) {
                resolveState(call, "notfound");
                return;
            }
            // 交易前要已登入：沒有登入帳號編號就不開付款視窗
            if (accountId.isEmpty() || accountId.length() > 64) {
                resolveState(call, "signin_required");
                return;
            }
            if (pendingPurchaseCall != null) {
                if (SystemClock.elapsedRealtime() - pendingSince < STALE_PURCHASE_CALL_MS) {
                    resolveState(call, "busy");
                    return;
                }
                finishPurchaseCall("error");
            }
            pendingPurchaseCall = call;
            pendingProductId = productId;
            pendingSince = SystemClock.elapsedRealtime();
            whenReady((ok, code) -> {
                if (pendingPurchaseCall != call) return;
                if (!ok) {
                    finishPurchaseCall(stateFor(code));
                    return;
                }
                queryOwned((owned, ownedOk) -> {
                    if (pendingPurchaseCall != call) return;
                    if (!ownedOk) {
                        finishPurchaseCall("network_error");
                        return;
                    }
                    Purchase same = findByProduct(owned, productId);
                    if (same != null) {
                        // 這個 Google 帳號手上已經有這項（上次付了款但沒完成入帳，或訂閱還有效）：
                        // 不重複收錢，把那一筆交回去讓伺服器驗
                        if (same.getPurchaseState() == Purchase.PurchaseState.PURCHASED) {
                            deliverToCall(same, true);
                        } else {
                            finishPurchaseCall("pending");
                        }
                        return;
                    }
                    final Map<String, ProductDetails> found = new HashMap<>();
                    queryDetails(Collections.singletonList(productId), found, () -> {
                        if (pendingPurchaseCall != call) return;
                        ProductDetails details = found.get(productId);
                        if (details == null) {
                            finishPurchaseCall("notfound");
                            return;
                        }
                        launch(details, accountId, owned);
                    });
                });
            });
        });
    }

    /** 換手機／重裝：回這個 Google 帳號目前有效的訂閱（點數包是消耗品，不在回復範圍）。 */
    @PluginMethod
    public void restore(PluginCall call) {
        onMain(() -> whenReady((ok, code) -> {
            if (!ok) {
                call.reject("Google Play 商店暫時連不上", stateFor(code));
                return;
            }
            queryOwned((owned, ownedOk) -> {
                if (!ownedOk) {
                    call.reject("讀不到 Google Play 的購買紀錄", "network_error");
                    return;
                }
                JSArray productIds = new JSArray();
                JSArray transactions = new JSArray();
                for (Purchase purchase : owned) {
                    if (purchase.getPurchaseState() != Purchase.PurchaseState.PURCHASED) continue;
                    String productId = firstProduct(purchase);
                    if (productId.isEmpty() || isPointsProduct(productId)) continue;
                    productIds.put(productId);
                    transactions.put(purchaseData(purchase, true));
                }
                JSObject result = new JSObject();
                result.put("productIds", productIds);
                result.put("transactions", transactions);
                call.resolve(result);
            });
        }));
    }

    /** 開 Google Play 的訂閱管理頁（使用者在那裡取消訂閱）。 */
    @PluginMethod
    public void manageSubscriptions(PluginCall call) {
        onMain(() -> whenReady((ok, code) -> {
            if (!ok) {
                openSubscriptions(call, "");
                return;
            }
            queryOwned((owned, ownedOk) -> {
                String productId = "";
                for (Purchase purchase : owned) {
                    String candidate = firstProduct(purchase);
                    if (!candidate.isEmpty() && !isPointsProduct(candidate)) {
                        productId = candidate;
                        break;
                    }
                }
                openSubscriptions(call, productId);
            });
        }));
    }

    /**
     * 結案：伺服器驗過、入了帳之後才呼叫。點數包＝消耗（之後才能再買同一包）、訂閱＝確認。
     * 參數：purchaseToken（或 transactionId，同一個值）、productId。
     */
    @PluginMethod
    public void finish(PluginCall call) {
        final String token = safe(call.getString("purchaseToken", call.getString("transactionId", "")));
        final String claimedProductId = safe(call.getString("productId", ""));
        onMain(() -> {
            if (token.isEmpty()) {
                call.reject("缺少購買憑證");
                return;
            }
            whenReady((ok, code) -> {
                if (!ok) {
                    call.reject("Google Play 商店暫時連不上", stateFor(code));
                    return;
                }
                if (isPointsProduct(claimedProductId)) {
                    consume(call, token);
                    return;
                }
                queryOwned((owned, ownedOk) -> {
                    if (!ownedOk) {
                        call.reject("讀不到 Google Play 的購買紀錄", "network_error");
                        return;
                    }
                    Purchase target = findByToken(owned, token);
                    if (target == null) {
                        resolveFinished(call, true);
                        return;
                    }
                    if (isPointsProduct(firstProduct(target))) {
                        consume(call, token);
                        return;
                    }
                    if (target.isAcknowledged()) {
                        resolveFinished(call, true);
                        return;
                    }
                    if (target.getPurchaseState() != Purchase.PurchaseState.PURCHASED) {
                        call.reject("付款還沒完成，不能結案", "pending");
                        return;
                    }
                    acknowledge(call, token);
                });
            });
        });
    }

    /** Android 版還沒接 Google 的評分視窗。 */
    @PluginMethod
    public void requestReview(PluginCall call) {
        JSObject result = new JSObject();
        result.put("shown", false);
        result.put("reason", "not_supported");
        call.resolve(result);
    }

    // ───────────────────────── 連線 ─────────────────────────

    private void onMain(Runnable task) {
        if (Looper.myLooper() == Looper.getMainLooper()) {
            task.run();
        } else {
            main.post(task);
        }
    }

    private void whenReady(Ready ready) {
        final BillingClient current = client;
        if (current == null) {
            ready.run(false, BillingClient.BillingResponseCode.BILLING_UNAVAILABLE);
            return;
        }
        if (current.isReady()) {
            ready.run(true, BillingClient.BillingResponseCode.OK);
            return;
        }
        waiters.add(ready);
        if (connecting) return;
        connecting = true;
        main.postDelayed(() -> {
            if (!waiters.isEmpty() && (client == null || !client.isReady())) {
                connecting = false;
                flushWaiters(false, BillingClient.BillingResponseCode.SERVICE_UNAVAILABLE);
            }
        }, CONNECT_TIMEOUT_MS);
        try {
            current.startConnection(new BillingClientStateListener() {
                @Override
                public void onBillingSetupFinished(@NonNull BillingResult billingResult) {
                    onMain(() -> {
                        connecting = false;
                        int code = billingResult.getResponseCode();
                        boolean ok = code == BillingClient.BillingResponseCode.OK;
                        flushWaiters(ok, code);
                        if (ok) sweepUnfinished();
                    });
                }

                @Override
                public void onBillingServiceDisconnected() {
                    onMain(() -> {
                        connecting = false;
                        flushWaiters(false, BillingClient.BillingResponseCode.SERVICE_DISCONNECTED);
                    });
                }
            });
        } catch (Exception e) {
            connecting = false;
            flushWaiters(false, BillingClient.BillingResponseCode.BILLING_UNAVAILABLE);
        }
    }

    private void flushWaiters(boolean ok, int code) {
        if (waiters.isEmpty()) return;
        List<Ready> pending = new ArrayList<>(waiters);
        waiters.clear();
        for (Ready ready : pending) {
            try {
                ready.run(ok, code);
            } catch (Exception ignored) {
                // 一個等待者出錯不拖累其他人
            }
        }
    }

    // ───────────────────────── 查詢 ─────────────────────────

    private void queryDetails(List<String> ids, Map<String, ProductDetails> into, Runnable done) {
        List<String> subscriptions = new ArrayList<>();
        List<String> points = new ArrayList<>();
        for (String id : ids) {
            if (id == null || id.isEmpty()) continue;
            if (isPointsProduct(id)) points.add(id); else subscriptions.add(id);
        }
        // Google 規定一次查詢只能同一種商品，所以分兩次
        queryDetailsOfType(subscriptions, BillingClient.ProductType.SUBS, into,
            () -> queryDetailsOfType(points, BillingClient.ProductType.INAPP, into, done));
    }

    private void queryDetailsOfType(List<String> ids, String productType, Map<String, ProductDetails> into, Runnable done) {
        final BillingClient current = client;
        if (ids.isEmpty() || current == null) {
            done.run();
            return;
        }
        List<QueryProductDetailsParams.Product> products = new ArrayList<>();
        for (String id : ids) {
            products.add(QueryProductDetailsParams.Product.newBuilder()
                .setProductId(id)
                .setProductType(productType)
                .build());
        }
        QueryProductDetailsParams params = QueryProductDetailsParams.newBuilder().setProductList(products).build();
        try {
            current.queryProductDetailsAsync(params, (billingResult, result) -> onMain(() -> {
                if (billingResult.getResponseCode() == BillingClient.BillingResponseCode.OK && result != null) {
                    for (ProductDetails details : result.getProductDetailsList()) {
                        into.put(details.getProductId(), details);
                    }
                }
                done.run();
            }));
        } catch (Exception e) {
            done.run();
        }
    }

    private void queryOwned(OwnedCallback callback) {
        final BillingClient current = client;
        final List<Purchase> all = new ArrayList<>();
        if (current == null) {
            callback.run(all, false);
            return;
        }
        try {
            current.queryPurchasesAsync(
                QueryPurchasesParams.newBuilder().setProductType(BillingClient.ProductType.SUBS).build(),
                (subsResult, subs) -> onMain(() -> {
                    final boolean subsOk = subsResult.getResponseCode() == BillingClient.BillingResponseCode.OK;
                    if (subsOk && subs != null) all.addAll(subs);
                    try {
                        current.queryPurchasesAsync(
                            QueryPurchasesParams.newBuilder().setProductType(BillingClient.ProductType.INAPP).build(),
                            (itemsResult, items) -> onMain(() -> {
                                boolean itemsOk = itemsResult.getResponseCode() == BillingClient.BillingResponseCode.OK;
                                if (itemsOk && items != null) all.addAll(items);
                                callback.run(all, subsOk && itemsOk);
                            }));
                    } catch (Exception e) {
                        callback.run(all, false);
                    }
                }));
        } catch (Exception e) {
            callback.run(all, false);
        }
    }

    // ───────────────────────── 購買 ─────────────────────────

    private void launch(ProductDetails details, String accountId, List<Purchase> owned) {
        final BillingClient current = client;
        final Activity activity = getActivity();
        if (current == null || activity == null) {
            finishPurchaseCall("error");
            return;
        }
        boolean subscription = BillingClient.ProductType.SUBS.equals(details.getProductType());
        String offerToken = offerToken(details);
        if (subscription && offerToken.isEmpty()) {
            // 訂閱在 Play Console 還沒有啟用中的基本方案
            finishPurchaseCall("notfound");
            return;
        }
        try {
            BillingFlowParams.ProductDetailsParams.Builder item =
                BillingFlowParams.ProductDetailsParams.newBuilder().setProductDetails(details);
            if (!offerToken.isEmpty()) item.setOfferToken(offerToken);

            BillingFlowParams.Builder flow = BillingFlowParams.newBuilder()
                .setProductDetailsParamsList(Collections.singletonList(item.build()))
                .setObfuscatedAccountId(accountId);
            if (subscription) {
                // 已經有另一個方案（例如 Plus 換 Pro、月繳換年繳）：請 Google 用「換方案」處理，
                // 不要變成同時扣兩筆。換法用 Google 的預設（剩餘天數按比例折抵）。
                Purchase currentSubscription = activeSubscription(owned);
                if (currentSubscription != null) {
                    flow.setSubscriptionUpdateParams(
                        BillingFlowParams.SubscriptionUpdateParams.newBuilder()
                            .setOldPurchaseToken(currentSubscription.getPurchaseToken())
                            .build());
                }
            }
            BillingResult result = current.launchBillingFlow(activity, flow.build());
            if (result.getResponseCode() != BillingClient.BillingResponseCode.OK) {
                finishPurchaseCall(stateFor(result.getResponseCode()));
            }
            // 成功開出付款視窗：結果由 handlePurchasesUpdated 接
        } catch (Exception e) {
            finishPurchaseCall("error");
        }
    }

    private void handlePurchasesUpdated(BillingResult billingResult, @Nullable List<Purchase> purchases) {
        int code = billingResult.getResponseCode();
        final PluginCall call = pendingPurchaseCall;
        final String wanted = pendingProductId;
        if (code == BillingClient.BillingResponseCode.OK && purchases != null) {
            Purchase match = null;
            for (Purchase purchase : purchases) {
                if (call != null && match == null && purchase.getProducts().contains(wanted)) {
                    match = purchase;
                } else {
                    // 不是這次按的那一筆（例如先前延後付款的完成了）：走事件交給網頁層
                    emitIfUnfinished(purchase);
                }
            }
            if (call == null) return;
            if (match == null) {
                finishPurchaseCall("error");
            } else if (match.getPurchaseState() == Purchase.PurchaseState.PURCHASED) {
                deliverToCall(match, false);
            } else {
                finishPurchaseCall("pending");
            }
            return;
        }
        if (call == null) return;
        if (code == BillingClient.BillingResponseCode.ITEM_ALREADY_OWNED) {
            queryOwned((owned, ok) -> {
                if (pendingPurchaseCall != call) return;
                Purchase same = findByProduct(owned, wanted);
                if (same != null && same.getPurchaseState() == Purchase.PurchaseState.PURCHASED) {
                    deliverToCall(same, true);
                } else {
                    finishPurchaseCall("already_owned");
                }
            });
            return;
        }
        // 使用者按取消也走這裡：回 cancelled，不扣款、不入帳
        finishPurchaseCall(stateFor(code));
    }

    private void deliverToCall(Purchase purchase, boolean recovered) {
        final PluginCall call = pendingPurchaseCall;
        clearPendingCall();
        deliveredTokens.add(purchase.getPurchaseToken());
        if (call != null) call.resolve(purchaseData(purchase, recovered));
    }

    private void finishPurchaseCall(String state) {
        final PluginCall call = pendingPurchaseCall;
        clearPendingCall();
        if (call != null) resolveState(call, state);
    }

    private void clearPendingCall() {
        pendingPurchaseCall = null;
        pendingProductId = "";
        pendingSince = 0L;
    }

    /** 補送：付了款但還沒結案的購買（點數包沒消耗、訂閱沒確認）交給網頁層去驗。 */
    private void sweepUnfinished() {
        final BillingClient current = client;
        if (current == null || !current.isReady() || pendingPurchaseCall != null) return;
        queryOwned((owned, ok) -> {
            if (pendingPurchaseCall != null) return;
            for (Purchase purchase : owned) emitIfUnfinished(purchase);
        });
    }

    private void emitIfUnfinished(Purchase purchase) {
        if (purchase.getPurchaseState() != Purchase.PurchaseState.PURCHASED) return;
        String productId = firstProduct(purchase);
        if (productId.isEmpty()) return;
        if (!isPointsProduct(productId) && purchase.isAcknowledged()) return;
        if (!deliveredTokens.add(purchase.getPurchaseToken())) return;
        // 第三個參數 true：網頁層還沒掛上監聽時先留著，掛上後補送
        notifyListeners("purchase", purchaseData(purchase, true), true);
    }

    private void consume(PluginCall call, String token) {
        final BillingClient current = client;
        if (current == null) {
            call.reject("Google Play 商店暫時連不上", "billing_unavailable");
            return;
        }
        try {
            current.consumeAsync(
                ConsumeParams.newBuilder().setPurchaseToken(token).build(),
                (billingResult, purchaseToken) -> onMain(() -> {
                    int code = billingResult.getResponseCode();
                    if (code == BillingClient.BillingResponseCode.OK) {
                        resolveFinished(call, false);
                    } else if (code == BillingClient.BillingResponseCode.ITEM_NOT_OWNED) {
                        // 伺服器已經先消耗過了：一樣算結案
                        resolveFinished(call, true);
                    } else {
                        call.reject("點數包結案失敗", stateFor(code));
                    }
                }));
        } catch (Exception e) {
            call.reject("點數包結案失敗", "error");
        }
    }

    private void acknowledge(PluginCall call, String token) {
        final BillingClient current = client;
        if (current == null) {
            call.reject("Google Play 商店暫時連不上", "billing_unavailable");
            return;
        }
        try {
            current.acknowledgePurchase(
                AcknowledgePurchaseParams.newBuilder().setPurchaseToken(token).build(),
                billingResult -> onMain(() -> {
                    if (billingResult.getResponseCode() == BillingClient.BillingResponseCode.OK) {
                        resolveFinished(call, false);
                    } else {
                        call.reject("訂閱結案失敗", stateFor(billingResult.getResponseCode()));
                    }
                }));
        } catch (Exception e) {
            call.reject("訂閱結案失敗", "error");
        }
    }

    private void openSubscriptions(PluginCall call, String productId) {
        String url = SUBSCRIPTIONS_URL;
        if (!productId.isEmpty()) {
            url += "?sku=" + Uri.encode(productId) + "&package=" + Uri.encode(getContext().getPackageName());
        }
        Intent intent = new Intent(Intent.ACTION_VIEW, Uri.parse(url));
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        intent.setPackage(PLAY_STORE_PACKAGE);
        try {
            getContext().startActivity(intent);
        } catch (Exception playStoreMissing) {
            // 沒有 Google Play 商店 App：改用瀏覽器開同一頁
            intent.setPackage(null);
            try {
                getContext().startActivity(intent);
            } catch (Exception e) {
                call.reject("開不了 Google Play 的訂閱管理頁");
                return;
            }
        }
        JSObject result = new JSObject();
        result.put("ok", true);
        call.resolve(result);
    }

    // ───────────────────────── 小工具 ─────────────────────────

    private static String safe(@Nullable String value) {
        return value == null ? "" : value.trim();
    }

    private static boolean isPointsProduct(@Nullable String productId) {
        return productId != null && productId.contains(".points.");
    }

    private static String firstProduct(Purchase purchase) {
        List<String> products = purchase.getProducts();
        return products == null || products.isEmpty() ? "" : safe(products.get(0));
    }

    @Nullable
    private static Purchase findByProduct(List<Purchase> owned, String productId) {
        for (Purchase purchase : owned) {
            if (purchase.getProducts().contains(productId)) return purchase;
        }
        return null;
    }

    @Nullable
    private static Purchase findByToken(List<Purchase> owned, String token) {
        for (Purchase purchase : owned) {
            if (token.equals(purchase.getPurchaseToken())) return purchase;
        }
        return null;
    }

    @Nullable
    private static Purchase activeSubscription(List<Purchase> owned) {
        for (Purchase purchase : owned) {
            if (purchase.getPurchaseState() != Purchase.PurchaseState.PURCHASED) continue;
            String productId = firstProduct(purchase);
            if (!productId.isEmpty() && !isPointsProduct(productId)) return purchase;
        }
        return null;
    }

    /** 訂閱：基本方案本身（沒有優惠代號的那個）；點數包：預設的那個購買選項。沒有就回空字串。 */
    private static String offerToken(ProductDetails details) {
        if (BillingClient.ProductType.SUBS.equals(details.getProductType())) {
            ProductDetails.SubscriptionOfferDetails offer = baseOffer(details);
            return offer == null ? "" : safe(offer.getOfferToken());
        }
        ProductDetails.OneTimePurchaseOfferDetails oneTime = details.getOneTimePurchaseOfferDetails();
        return oneTime == null ? "" : safe(oneTime.getOfferToken());
    }

    @Nullable
    private static ProductDetails.SubscriptionOfferDetails baseOffer(ProductDetails details) {
        List<ProductDetails.SubscriptionOfferDetails> offers = details.getSubscriptionOfferDetails();
        if (offers == null || offers.isEmpty()) return null;
        for (ProductDetails.SubscriptionOfferDetails offer : offers) {
            if (offer.getOfferId() == null) return offer;
        }
        return offers.get(0);
    }

    /** 畫面上顯示的價格＝付款視窗實際會收的價格（訂閱取基本方案的續訂價）。 */
    private static String displayPrice(ProductDetails details) {
        if (BillingClient.ProductType.SUBS.equals(details.getProductType())) {
            ProductDetails.SubscriptionOfferDetails offer = baseOffer(details);
            if (offer == null) return "";
            List<ProductDetails.PricingPhase> phases = offer.getPricingPhases().getPricingPhaseList();
            return phases.isEmpty() ? "" : safe(phases.get(phases.size() - 1).getFormattedPrice());
        }
        ProductDetails.OneTimePurchaseOfferDetails oneTime = details.getOneTimePurchaseOfferDetails();
        return oneTime == null ? "" : safe(oneTime.getFormattedPrice());
    }

    private static JSObject purchaseData(Purchase purchase, boolean recovered) {
        String token = purchase.getPurchaseToken();
        JSObject data = new JSObject();
        data.put("state", "purchased");
        data.put("platform", "android");
        data.put("productId", firstProduct(purchase));
        // 跟 iPhone 對齊的兩格；在 Google 這邊「交易編號」就是購買憑證
        data.put("transactionId", token);
        data.put("originalTransactionId", token);
        data.put("purchaseToken", token);
        data.put("orderId", safe(purchase.getOrderId()));
        data.put("acknowledged", purchase.isAcknowledged());
        data.put("purchaseTime", purchase.getPurchaseTime());
        data.put("recovered", recovered);
        return data;
    }

    private static void resolveState(PluginCall call, String state) {
        JSObject result = new JSObject();
        result.put("state", state);
        call.resolve(result);
    }

    private static void resolveFinished(PluginCall call, boolean alreadyFinished) {
        JSObject result = new JSObject();
        result.put("ok", true);
        if (alreadyFinished) result.put("alreadyFinished", true);
        call.resolve(result);
    }

    private static String stateFor(int responseCode) {
        switch (responseCode) {
            case BillingClient.BillingResponseCode.USER_CANCELED:
                return "cancelled";
            case BillingClient.BillingResponseCode.NETWORK_ERROR:
            case BillingClient.BillingResponseCode.SERVICE_UNAVAILABLE:
            case BillingClient.BillingResponseCode.SERVICE_DISCONNECTED:
                return "network_error";
            case BillingClient.BillingResponseCode.BILLING_UNAVAILABLE:
            case BillingClient.BillingResponseCode.FEATURE_NOT_SUPPORTED:
                return "billing_unavailable";
            case BillingClient.BillingResponseCode.ITEM_UNAVAILABLE:
                return "item_unavailable";
            case BillingClient.BillingResponseCode.ITEM_ALREADY_OWNED:
                return "already_owned";
            default:
                return "error";
        }
    }

    private static List<String> readIds(PluginCall call) {
        List<String> ids = new ArrayList<>();
        JSArray raw = call.getArray("ids");
        if (raw == null) return ids;
        try {
            for (Object value : raw.toList()) {
                String id = value == null ? "" : String.valueOf(value).trim();
                if (!id.isEmpty() && !ids.contains(id)) ids.add(id);
            }
        } catch (Exception ignored) {
            // 格式不對就當作沒有要查的商品
        }
        return ids;
    }
}

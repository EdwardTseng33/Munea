"""購買紀錄（給使用者自己看的）。

資安檢測基準 V4.0 的交易類項目要求 App 提供查詢交易記錄的管道：
- 4.1.3.2.2：交易記錄至少有「交易商品名稱、交易時間、交易金額」。
- 4.1.3.2.3：預授權交易（訂閱自動續扣）要查得到記錄，包含金額。

做法：商店驗證過的每一筆收據，把「買了什麼、什麼時候、付了多少」跟著點數帳一起存
（credit_transactions.metadata.purchase，不用改資料庫欄位），這裡再整理成一張清單。
金額只認商店簽過名的收據裡的數字；收據沒帶金額就留空，不拿牌價去猜。
"""

from __future__ import annotations

STORE_PROVIDERS = {
    "apple_storekit2": "apple",
    "google_play": "google",
}

_STORES = frozenset(STORE_PROVIDERS.values())
_KINDS = ("subscription", "points")


def _canonical_store(value):
    text = str(value or "").strip().lower()
    if text in _STORES:
        return text
    return STORE_PROVIDERS.get(text)
_MAX_HISTORY = 100


def _clean_text(value, limit):
    return str(value or "").strip()[:limit]


def _clean_price_milli(value):
    """商店給的金額是「千分之一元」的整數（Apple price、Google priceAmountMicros/1000）。"""
    if value is None or isinstance(value, bool):
        return None
    try:
        number = int(value)
    except (TypeError, ValueError):
        return None
    if number < 0 or number > 10**12:
        return None
    return number


def normalize_purchase(purchase):
    """只留白名單欄位；不是字典或沒有交易編號就當作沒有。"""
    if not isinstance(purchase, dict):
        return None
    transaction_id = _clean_text(purchase.get("transactionId"), 120)
    if not transaction_id:
        return None
    kind = _clean_text(purchase.get("kind"), 20)
    currency = _clean_text(purchase.get("currency"), 3).upper()
    record = {
        # 商店名稱只留兩種寫法（apple／google）；帳本裡的 provider 寫法（apple_storekit2／google_play）也認
        "store": _canonical_store(purchase.get("store")),
        "transactionId": transaction_id,
        "originalTransactionId": _clean_text(purchase.get("originalTransactionId"), 120) or None,
        "productId": _clean_text(purchase.get("productId"), 120) or None,
        "kind": kind if kind in _KINDS else None,
        "plan": _clean_text(purchase.get("plan"), 20) or None,
        "purchasedAt": _clean_text(purchase.get("purchasedAt"), 40) or None,
        "expiresAt": _clean_text(purchase.get("expiresAt"), 40) or None,
        "priceMilli": _clean_price_milli(purchase.get("priceMilli")),
        "currency": currency if len(currency) == 3 and currency.isalpha() else None,
        "environment": _clean_text(purchase.get("environment"), 20) or None,
    }
    if record["priceMilli"] is None or record["currency"] is None:
        # 金額與幣別要成對才有意義；缺一個就兩個都不留
        record["priceMilli"] = None
        record["currency"] = None
    return record


def apple_purchase(verified):
    """把驗證過的 Apple 收據（交易或伺服器通知）轉成購買紀錄。"""
    transaction_id = _clean_text(getattr(verified, "transactionId", ""), 120)
    if not transaction_id:
        return None
    return normalize_purchase({
        "store": "apple",
        "transactionId": transaction_id,
        "originalTransactionId": getattr(verified, "originalTransactionId", "") or None,
        "productId": getattr(verified, "productId", "") or None,
        "kind": getattr(verified, "kind", "") or None,
        "plan": getattr(verified, "plan", "") or None,
        "purchasedAt": getattr(verified, "purchaseDate", None),
        "expiresAt": getattr(verified, "expiresDate", None),
        "priceMilli": getattr(verified, "price", None),
        "currency": getattr(verified, "currency", "") or None,
        "environment": getattr(verified, "environment", "") or None,
    })


def _legacy_purchase(tx, products):
    """這個功能上線前的舊紀錄：帳上只有點數與時間，沒有商品代號與金額。

    商品只在對得上唯一一個時才補（點數包靠點數對；訂閱分不出月繳年繳就不填）。
    """
    store = STORE_PROVIDERS.get(str(tx.get("provider") or ""))
    transaction_id = _clean_text(tx.get("providerTransactionId"), 120)
    if not store or not transaction_id:
        return None
    wallet_type = str(tx.get("walletType") or "")
    reason = str(tx.get("reason") or "")
    kind = "subscription" if wallet_type == "included_monthly" or "subscription" in reason or "allowance" in reason else "points"
    amount = tx.get("amount") or 0
    product_id = None
    plan = None
    if kind == "points":
        matches = [pid for pid, product in (products or {}).items()
                   if product.get("kind") == "points" and float(product.get("points") or 0) == float(amount)]
        product_id = matches[0] if len(matches) == 1 else None
    else:
        plans = {product.get("plan") for product in (products or {}).values()
                 if product.get("kind") == "subscription" and float(product.get("monthlyPoints") or 0) == float(amount)}
        plan = plans.pop() if len(plans) == 1 else None
    return normalize_purchase({
        "store": store,
        "transactionId": transaction_id,
        "productId": product_id,
        "kind": kind,
        "plan": plan,
        "purchasedAt": tx.get("createdAt"),
    })


def history_from_transactions(transactions, products=None, limit=_MAX_HISTORY):
    """從點數帳整理出購買紀錄：一筆商店交易一列，新的在前。

    同一筆訂閱收據會被記好幾次（App 送一次、商店通知一次、年繳每月發點數各一次），
    這裡以「商店＋交易編號」為準只留最早那一筆。
    """
    refunded = set()
    records = {}
    for tx in transactions or []:
        if not isinstance(tx, dict):
            continue
        store = STORE_PROVIDERS.get(str(tx.get("provider") or ""))
        if not store:
            continue
        tx_type = str(tx.get("type") or "")
        provider_tx = _clean_text(tx.get("providerTransactionId"), 120)
        if tx_type == "refund" and provider_tx:
            refunded.add((store, provider_tx))
            continue
        if tx_type == "refund_reversal" and provider_tx:
            refunded.discard((store, provider_tx))
            continue
        if tx_type != "grant":
            continue
        # 沒帶購買資料的舊帳只有 Apple 有（這個功能上線前的購買），才用點數去回推；
        # Google 從第一天就帶購買資料，沒帶的列是年繳每月補發的分鐘，不是一筆扣款。
        purchase = normalize_purchase(tx.get("purchase")) or (_legacy_purchase(tx, products) if store == "apple" else None)
        if not purchase:
            continue
        # 以帳本的 provider 為準：收據上自稱的商店不能把紀錄掛到另一家名下
        purchase["store"] = store
        key = (purchase["store"], purchase["transactionId"])
        recorded_at = str(tx.get("createdAt") or "")
        credits = tx.get("amount") or 0
        existing = records.get(key)
        if existing and existing["_recordedAt"] <= recorded_at:
            # 已有較早的一筆；只把後來才知道的金額／商品補上
            for field in ("productId", "plan", "priceMilli", "currency", "purchasedAt", "expiresAt"):
                if existing.get(field) is None and purchase.get(field) is not None:
                    existing[field] = purchase[field]
            continue
        records[key] = {
            **purchase,
            "credits": round(float(credits), 4),
            "_recordedAt": recorded_at,
        }
    rows = []
    for key, record in records.items():
        recorded_at = record.pop("_recordedAt")
        record["purchasedAt"] = record.get("purchasedAt") or recorded_at or None
        record["status"] = "refunded" if key in refunded else "completed"
        rows.append(record)
    rows.sort(key=lambda row: str(row.get("purchasedAt") or ""), reverse=True)
    try:
        limit = max(1, min(int(limit or _MAX_HISTORY), _MAX_HISTORY))
    except (TypeError, ValueError):
        limit = _MAX_HISTORY
    return rows[:limit]

"""後台「營收」頁的花費：每個月 AI 與雲端主機花多少、AI 預付餘額還剩多少（2026-12-28）。

數字是每週從 Google 帳單頁與 AI Studio 帳務頁抄進來的，不是估的。不另開資料表：跟「處理好了」記號一樣，
一次記一筆進 audit_events，同一個月以最後記的那筆為準（帳單會補入帳，重記就是更正）。
這裡只有純計算，讀寫資料庫在 server.py。
"""
import calendar
import re
from datetime import date, timedelta

COST_EVENT = "admin_costs_recorded"
MAX_TWD = 10_000_000
MONTHS_SHOWN = 6


def _amount(value, low=0.0):
    """數字才收；空的回 None，不合理的丟 ValueError（寧可退回，不要記一筆錯的）。"""
    if value is None or value == "":
        return None
    if isinstance(value, bool):
        raise ValueError("not_a_number")
    number = float(value)
    if not low <= number <= MAX_TWD:  # NaN 也會在這裡被擋下
        raise ValueError("out_of_range")
    return round(number, 2)


def clean_cost_record(data, today):
    """進來的一筆 → 可以存的樣子；缺 AI 或雲端、日期對不上就丟 ValueError。"""
    data = data or {}
    month = str(data.get("month") or "")
    if not re.fullmatch(r"20\d\d-(0[1-9]|1[0-2])", month):
        raise ValueError("month")
    as_of = date.fromisoformat(str(data.get("asOf") or ""))
    if as_of > today or as_of.isoformat()[:7] < month:
        raise ValueError("as_of")
    record = {"month": month, "asOf": as_of.isoformat(), "aiTwd": _amount(data.get("aiTwd")), "cloudTwd": _amount(data.get("cloudTwd"))}
    if record["aiTwd"] is None or record["cloudTwd"] is None:
        raise ValueError("amount")
    # 餘額會是負的（2026-11-12 就到過 −9）
    for key, low in (("aiBalanceTwd", -MAX_TWD), ("databaseUsd", 0.0)):
        amount = _amount(data.get(key), low)
        if amount is not None:
            record[key] = amount
    return record


def _daily_ai_pace(months):
    """最近一天花多少 AI：這個月滿 7 天就看這個月，不然看上一個整月（月初幾天算不準）。"""
    for row in months:
        year, month = (int(part) for part in row["month"].split("-"))
        month_days = calendar.monthrange(year, month)[1]
        as_of = date.fromisoformat(row["asOf"])
        days = as_of.day if (as_of.year, as_of.month) == (year, month) else month_days
        if days >= 7:
            return row["aiTwd"] / days
    return None


def cost_summary(events):
    """events＝存過的花費紀錄（順序不拘）。沒有紀錄就回空的，前端要說「還沒有紀錄」，不能畫成 0。"""
    by_month, balance, database = {}, None, None
    for event in sorted(events or [], key=lambda e: str(e.get("createdAt") or "")):
        row = event.get("details") or {}
        if not row.get("month") or not row.get("asOf") or row.get("aiTwd") is None or row.get("cloudTwd") is None:
            continue
        by_month[row["month"]] = {"month": row["month"], "asOf": row["asOf"], "aiTwd": row["aiTwd"], "cloudTwd": row["cloudTwd"],
                                  "totalTwd": round(row["aiTwd"] + row["cloudTwd"], 2)}
        # 補記舊月份時，不能讓舊的餘額蓋掉新的
        if row.get("aiBalanceTwd") is not None and (balance is None or row["asOf"] >= balance["asOf"]):
            balance = {"amountTwd": row["aiBalanceTwd"], "asOf": row["asOf"]}
        if row.get("databaseUsd") is not None and (database is None or row["asOf"] >= database["asOf"]):
            database = {"amountUsd": row["databaseUsd"], "asOf": row["asOf"]}
    months = sorted(by_month.values(), key=lambda row: row["month"], reverse=True)
    if balance:
        pace = _daily_ai_pace(months)
        balance["lastsUntil"] = None
        if pace and balance["amountTwd"] > 0:
            days = min(3650, int(balance["amountTwd"] / pace))
            balance["lastsUntil"] = (date.fromisoformat(balance["asOf"]) + timedelta(days=days)).isoformat()
    return {"months": months[:MONTHS_SHOWN], "aiBalance": balance, "database": database}

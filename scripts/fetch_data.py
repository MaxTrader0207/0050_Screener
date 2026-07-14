#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
抓取 TWSE 三大法人買賣超（T86）與融資融券餘額（MI_MARGN），
找出最近 3 個交易日的資料，篩選出 data/stocklist.json 內的股票，
輸出 data/latest.json 給前端（index.html + app.js）直接讀取使用。

此腳本設計為在 GitHub Actions（伺服器端）執行，
不受瀏覽器 CORS 限制，比在前端直接呼叫 TWSE API 更穩定。

用法：
    python scripts/fetch_data.py
"""
import json
import sys
import time
import urllib.request
import urllib.error
from datetime import datetime, timedelta, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
STOCKLIST_PATH = ROOT / "data" / "stocklist.json"
OUTPUT_PATH = ROOT / "data" / "latest.json"

TAIPEI_TZ = timezone(timedelta(hours=8))
HEADERS = {
    "User-Agent": "Mozilla/5.0 (compatible; twse-0050-screener/1.0; +https://github.com/)"
}
REQUIRED_TRADING_DAYS = 3
MAX_LOOKBACK_DAYS = 25


def http_get_json(url: str, retries: int = 3, delay: float = 1.5):
    last_err = None
    for attempt in range(retries):
        try:
            req = urllib.request.Request(url, headers=HEADERS)
            with urllib.request.urlopen(req, timeout=20) as resp:
                raw = resp.read()
                return json.loads(raw.decode("utf-8", errors="replace"))
        except (urllib.error.URLError, json.JSONDecodeError, TimeoutError) as e:
            last_err = e
            time.sleep(delay)
    raise RuntimeError(f"GET failed after {retries} retries: {url} ({last_err})")


def to_num(s):
    if s is None:
        return 0.0
    if isinstance(s, (int, float)):
        return float(s)
    s = str(s).replace(",", "").strip()
    if s in ("", "-", "--"):
        return 0.0
    try:
        return float(s)
    except ValueError:
        return 0.0


def clean_code(raw):
    if raw is None:
        return ""
    s = str(raw).strip()
    # TWSE 有些欄位會用 ="0050" 這種 Excel 防轉數字格式包起來
    if s.startswith('="') and s.endswith('"'):
        s = s[2:-1]
    return s.strip()


def find_table(data: dict, must_contain_field: str):
    """
    TWSE 部分報表（如 MI_MARGN）內含多個子表格，可能有以下幾種型態：
      1. 直接 fields / data
      2. 編號版 fields1/data1、fields2/data2 ...
      3. data['tables'] 為陣列，每個元素是 {title, fields, data}
    掃描所有可能位置，回傳「欄位陣列中包含 must_contain_field」的那一組 (fields, rows)。
    """
    fields = data.get("fields")
    rows = data.get("data")
    if isinstance(fields, list) and isinstance(rows, list) and must_contain_field in fields:
        return fields, rows

    for i in range(1, 13):
        fields_i = data.get(f"fields{i}")
        rows_i = data.get(f"data{i}")
        if isinstance(fields_i, list) and isinstance(rows_i, list) and must_contain_field in fields_i:
            return fields_i, rows_i

    tables = data.get("tables")
    if isinstance(tables, list):
        for t in tables:
            if not isinstance(t, dict):
                continue
            f = t.get("fields")
            d = t.get("data")
            if isinstance(f, list) and isinstance(d, list) and must_contain_field in f:
                return f, d

    return None, None


def fetch_t86(date_str: str):
    """回傳 {code: 外資買賣超股數} ；找不到資料回傳 None（代表非交易日或尚未公布）。"""
    url = f"https://www.twse.com.tw/rwd/zh/fund/T86?date={date_str}&selectType=ALL&response=json"
    data = http_get_json(url)
    if not data or data.get("stat") != "OK":
        return None
    fields, rows = find_table(data, "證券代號")
    if rows is None:
        fields, rows = find_table(data, "外資買賣超股數")
    if rows is None:
        return None
    foreign_idx = fields.index("外資買賣超股數") if "外資買賣超股數" in fields else 8
    result = {}
    for row in rows:
        code = clean_code(row[0]) if len(row) > 0 else ""
        if not code:
            continue
        result[code] = to_num(row[foreign_idx]) if len(row) > foreign_idx else 0.0
    return result


def fetch_margin(date_str: str):
    """回傳 {code: 融資今日餘額(張)} ；找不到資料回傳 None。"""
    url = f"https://www.twse.com.tw/exchangeReport/MI_MARGN?date={date_str}&selectType=ALL&response=json"
    data = http_get_json(url)
    if not data or data.get("stat") != "OK":
        return None
    fields, rows = find_table(data, "代號")
    if rows is None:
        return None
    # 欄位：代號,名稱,買進,賣出,現金償還,前日餘額,今日餘額,次一營業日限額,(融券...)
    # 融資與融券欄位名稱重複，第一個出現的「今日餘額」為融資今日餘額
    idx = fields.index("今日餘額") if "今日餘額" in fields else 6
    result = {}
    for row in rows:
        code = clean_code(row[0]) if len(row) > 0 else ""
        if not code:
            continue
        result[code] = to_num(row[idx]) if len(row) > idx else 0.0
    return result


def find_recent_trading_dates(n: int):
    """從今天（台北時區）往回找，最多 MAX_LOOKBACK_DAYS 天，找出最近 n 個有 T86 資料的交易日。
    回傳日期由舊到新排序的 'YYYYMMDD' 字串陣列，同時回傳對應的 T86 map，避免重複打 API。"""
    dates = []
    t86_cache = {}
    cursor = datetime.now(TAIPEI_TZ).date()
    attempts = 0
    while len(dates) < n and attempts < MAX_LOOKBACK_DAYS:
        attempts += 1
        if cursor.weekday() < 5:  # 0=Mon ... 4=Fri
            ds = cursor.strftime("%Y%m%d")
            print(f"  檢查 {ds} ...", file=sys.stderr)
            try:
                t86 = fetch_t86(ds)
            except RuntimeError as e:
                print(f"    T86 抓取失敗：{e}", file=sys.stderr)
                t86 = None
            if t86:
                dates.append(ds)
                t86_cache[ds] = t86
                print(f"    OK，共 {len(t86)} 檔", file=sys.stderr)
            else:
                print("    無資料（假日或尚未公布），略過", file=sys.stderr)
        cursor -= timedelta(days=1)
    dates.reverse()
    return dates, t86_cache


def main():
    if not STOCKLIST_PATH.exists():
        print(f"找不到成分股清單：{STOCKLIST_PATH}", file=sys.stderr)
        sys.exit(1)

    stocklist = json.loads(STOCKLIST_PATH.read_text(encoding="utf-8"))
    stock_codes = {s["code"]: s["name"] for s in stocklist}

    print("尋找最近 3 個交易日...", file=sys.stderr)
    trading_dates, t86_cache = find_recent_trading_dates(REQUIRED_TRADING_DAYS)
    if len(trading_dates) < REQUIRED_TRADING_DAYS:
        print("錯誤：找不到足夠的交易日資料", file=sys.stderr)
        sys.exit(1)
    print(f"交易日：{trading_dates}", file=sys.stderr)

    foreign_maps = []
    for d in trading_dates:
        foreign_maps.append(t86_cache.get(d) or fetch_t86(d) or {})

    margin_maps = []
    for d in trading_dates:
        print(f"抓取融資餘額 {d} ...", file=sys.stderr)
        m = fetch_margin(d)
        if m is None:
            print(f"  警告：{d} 融資資料抓取失敗，該日以空值處理", file=sys.stderr)
            m = {}
        else:
            print(f"  OK，共 {len(m)} 檔", file=sys.stderr)
        margin_maps.append(m)

    stocks_out = {}
    for code, name in stock_codes.items():
        foreign_vals = [fm.get(code) for fm in foreign_maps]
        margin_vals = [mm.get(code) for mm in margin_maps]
        if any(v is None for v in foreign_vals) or any(v is None for v in margin_vals):
            # 該股票在某一天沒有資料（可能剛上市、下市或非融資融券標的），略過
            continue
        stocks_out[code] = {
            "name": name,
            "foreign": foreign_vals,   # [D-2, D-1, D0] 外資買賣超股數
            "margin": margin_vals,     # [D-2, D-1, D0] 融資今日餘額（張）
        }

    output = {
        "updated_at": datetime.now(TAIPEI_TZ).isoformat(),
        "trading_dates": trading_dates,  # [D-2, D-1, D0]
        "stock_count": len(stocks_out),
        "stocks": stocks_out,
    }

    OUTPUT_PATH.parent.mkdir(parents=True, exist_ok=True)
    OUTPUT_PATH.write_text(
        json.dumps(output, ensure_ascii=False, indent=2), encoding="utf-8"
    )
    print(f"完成，寫入 {OUTPUT_PATH}（{len(stocks_out)} 檔有效資料）", file=sys.stderr)


if __name__ == "__main__":
    main()

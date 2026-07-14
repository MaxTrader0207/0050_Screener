# 0050 成分股選股器｜外資連買 + 融資減少

一個部署在 GitHub Pages 的手機優先選股小工具。每個交易日由 GitHub Actions
在伺服器端抓取證交所（TWSE）公開資料，前端只讀取算好的結果 JSON，
不會有瀏覽器 CORS 或跨網域被擋的問題，開啟即用、手機上滑動順暢。

## 架構

```
.
├── index.html                     手機優先的主頁面
├── style.css                      樣式（深色主題，手機優先）
├── app.js                         前端邏輯：讀 data/latest.json 並計算篩選結果
├── data/
│   ├── stocklist.json             0050 成分股清單（可編輯，需定期核對）
│   └── latest.json                每日自動更新的篩選來源資料（由 Actions 產生）
├── scripts/
│   └── fetch_data.py              抓取 TWSE T86 + MI_MARGN 並寫出 data/latest.json
└── .github/workflows/
    └── update-data.yml            排程：週一至週五自動執行 fetch_data.py 並提交
```

## 篩選邏輯

- **外資買超**：可選「當日 / 連續2日 / 連續3日」外資買賣超股數皆 > 0
- **融資減少**：今日融資餘額（D0）< 昨日融資餘額（D-1）
- 兩者需同時成立才會標記「✓ 符合」

## 部署到 GitHub Pages

1. 建一個新的 GitHub repo（例如 `0050-screener`），把這個資料夾內容全部推上去。
2. Repo 設定 → **Settings → Pages** → Source 選 `Deploy from a branch`，Branch 選
   `main` / `/(root)`，儲存。等一兩分鐘後就能用
   `https://<你的帳號>.github.io/<repo名稱>/` 打開。
3. Repo 設定 → **Settings → Actions → General** → 在 "Workflow permissions" 選擇
   **Read and write permissions**，這樣 Actions 才能把每日更新的
   `data/latest.json` 自動 commit 回 repo。
4. 到 **Actions** 分頁，選擇「Update 0050 screener data」這個 workflow，
   點 **Run workflow** 手動跑一次，確認會成功產生 `data/latest.json`
   並自動 commit。之後就會照排程（平日台北時間 21:00）自動更新。

## 本機測試

`index.html` 是用 `fetch()` 讀取同目錄下的 `data/*.json`，直接用瀏覽器打開
`file://` 會因為瀏覽器安全限制讀不到，本機測試請先啟動一個簡易伺服器：

```bash
python3 -m http.server 8000
# 瀏覽器開 http://localhost:8000
```

## 更新 0050 成分股清單

`data/stocklist.json` 是預設清單，`scripts/fetch_data.py` 只會抓這份清單裡的
股票代號。0050 每季（3、6、9、12月）會調整成分股，請定期對照
[元大投信官網持股比重](https://www.yuantaetfs.com/product/detail/0050/ratio)
更新這份檔案（改完直接 commit，下次 Actions 執行就會套用新清單）。

使用者也可以在網頁上「編輯成分股清單」直接貼上自己整理好的名單，
這份清單只會存在該裝置瀏覽器的 localStorage，不會影響 repo 裡的預設清單，
也不會同步到其他裝置。

## 已知限制

- TWSE 的 API 回應格式在不同報表之間並不一致（例如 MI_MARGN 把資料包在
  `tables` 陣列裡），`fetch_data.py` 用「掃描所有可能位置，找出欄位含
  『代號』的表格」這種較保守的方式解析，盡量減少因欄位改版而整批失敗的風險，
  但無法保證證交所未來改版後仍然相容。
- 若證交所當日尚未公布融資融券資料（通常在收盤後一段時間才更新），
  Actions 排程時間點如抓不到，該股票當天會被視為缺資料而略過，
  下次排程執行時會自動補上。
- 本工具僅整理公開資料供研究參考，不構成任何投資建議。

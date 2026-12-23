# 沐寧 Munea 系統架構

> 更新：2026-12-23（照程式現況重寫；上一版停在 2026-06-29 的本機試做階段）
> 這份講「東西分成哪幾塊、各自負責什麼、新程式該放哪」。會變的事實（目前線上是哪一版）看
> [RELEASE-STATE](RELEASE-STATE.md)，雲端服務與上線入口看
> [SERVICE-TOPOLOGY](../deploy/cloudrun/SERVICE-TOPOLOGY.md)。

## 一眼看懂

```mermaid
flowchart LR
  App["App（iOS／Android）<br/>Capacitor 殼＋網頁畫面"]
  Brain["大腦<br/>munea-brain"]
  Control["通話總機<br/>munea-call-control"]
  Voice["語音<br/>munea-voice"]
  DB[("Supabase<br/>Postgres＋RLS")]
  AI["Gemini<br/>文字／即時語音／念稿"]
  Push["Apple／Google 推播"]
  Store["App Store／Google Play"]

  App -->|"登入憑證"| Brain
  App -->|"撥號"| Control
  App <-->|"通話聲音（WebSocket）"| Voice
  Control --> DB
  Voice -->|"內部憑證"| Brain
  Voice --> Control
  Voice <--> AI
  Brain --> DB
  Brain --> AI
  Brain --> Push
  Brain --> Store
```

一通電話的順序：App 向**通話總機**撥號 → 總機確認身分與可用分鐘，發一張短效通行證 → App 拿通行證連**語音** →
語音向**大腦**要這個人的記憶、健康脈絡與說明書，接上即時語音模型 → 結束後總機結算分鐘、大腦整理重點與記憶。

## 五個服務

| 服務 | 做什麼 | 程式 |
|---|---|---|
| 大腦 `munea-brain` | App 的所有資料接口、記憶、健康、家人圈、訂閱、推播、後台、機構端 | `engine/server.py` |
| 語音 `munea-voice` | 即時通話：聲音進出、插話、通話中查詢與設定 | `engine/live_voice_server.py` |
| 通話總機 `munea-call-control` | 撥號、排隊、心跳、分鐘結算 | `deploy/gateway/` |
| 看門狗 `munea-gateway-monitor` | 定時檢查上面三個，出事發工程警示；不對外 | `deploy/gateway/monitor*.py` |
| 資料庫 | 帳號、家人圈、健康、記憶、帳務；每張表都有列級權限 | `supabase/sql/`（照編號套用） |

測試環境是另外一套 `*-staging`。寧寧的臉在手機上畫，不需要顯示卡；早期擬真人臉的程式封存在
`deploy/runpod-avatar/`、`deploy/flashhead-*`，沒有在用，也不要刪。

## App 端（`web/` ＋ `ios/`、`android/`）

畫面是網頁，外面包原生殼。原生殼只做網頁做不到的事：麥克風與音訊、推播、健康資料、內購、加密儲存、敏感畫面防截圖。

| 檔 | 負責 |
|---|---|
| `src/app.js` | 主程式：頁面、聊聊、健康、家人圈（最大的一支，見「拆檔進度」） |
| `src/auth.js` | 登入與登出 |
| `src/secure-store.js` | 手機上的資料先加密再存；必須是整頁第一個執行的程式 |
| `src/health.js`、`src/medication.js` | 健康資料、用藥 |
| `src/notify.js`、`src/notify-android.js` | 推播與手機自己響的提醒 |
| `src/store.js` | 內購 |
| `src/companion-face.js` | 寧寧的臉 |
| `src/voice-*.js` | 通話的輪替規則、聲音時鐘、診斷 |
| `src/i18n/` | 中、英、日字串與檢查清單 |
| `src/admin.js`、`src/org.js` | 營運後台、機構端。**不進 App 安裝檔** |

安裝檔在打包時會經過 `scripts/clean-app-bundle.js`：拿掉開發註解、內部資料檔與非 App 頁面，成品再拆開查一次。

## 大腦（`engine/`）

| 主題 | 模組 |
|---|---|
| 入口與路由 | `server.py` |
| 後台報表（只讀） | `admin_reports.py`、`admin_data_quality.py` |
| 資料庫讀寫 | `supabase_adapter.py`、`cloud_resync.py`（斷線時的補寫） |
| 說明書與人格 | `chat_engine.py`、`characters.json`、`localization.py` |
| 記憶 | `memory_engine.py` |
| 感知（時間、天氣、今日簡報） | `perception_engine.py`、`live_lookup.py` |
| 健康與衛教 | `health_*.py`、`clinic_visits.py`、`visit_summary.py`、`care_*.py` |
| 訂閱與分鐘 | `credit_allowance.py`、`apple_store.py`、`google_play_store.py`、`purchase_records.py` |
| 推播 | `notification_service.py`、`apns_service.py`（iPhone）、`fcm_service.py`（安卓） |
| 企業席次與機構端 | `enterprise_*.py`、`org_*.py` |
| 語音輔助 | `voice_*.py` |
| 模型名稱 | `gemini_models.py`（文字、念稿的模型名只寫這一處） |

### 三個責任

「三顆腦」是責任分工，不是三個模型：

- **反射**：即時聊聊。聽、說、被打斷、接回來。
- **管家**：背景準備。記憶、提醒、家人的近況、今天的簡報。
- **守護**：安全界線。先用規則判斷，拿不準再請文字模型複判。不診斷、不開藥、不取代專業。
  使用者設了緊急聯絡人，通知送給那個人；我們不承攬緊急呼叫。

回話公式：`reply = persona + memory + perception + current conversation + safety`。

## 身分與信任界線

- 一般用戶：Supabase 登入憑證。大腦與總機都自己驗，不信 App 傳來的帳號編號。
- 服務之間：各自的內部憑證，只放雲端保險箱。App 安裝檔裡沒有任何通行碼。
- 後台：獨立的管理憑證；全部後台接口登記在 `server.py` 的 `ADMIN_POST_ROUTES`，進門前先驗。
- 機構端：登入者只看得到自己機構、而且席次本人同意過的內容。
- 付費狀態、分鐘、家人圈上限一律由伺服器決定，App 只負責顯示。
- 新增的資料表要有列級權限，並補進 `supabase/` 的檢查。

## 新程式放哪

1. 一個主題一個模組。不要再往 `server.py`、`app.js` 裡加整塊功能；入口只留路由與接線。
2. 模型名稱、版本號、方案規則各只寫一處，其他地方引用。
3. 會動資料的動作跟只讀的報表分開放。
4. 每個模組配一支 `engine/test_*.py` 或 `scripts/test-*.js`，並加進 `npm run test:launch`。
5. 動到通話路徑（App 撥號、總機、語音）要在 PR 標 call-path risk，規則見 [AGENTS.md](../AGENTS.md)。

### 拆檔進度

| 檔 | 現在 | 下一步 |
|---|---|---|
| `engine/server.py` | 約 11,400 行；後台報表已搬到 `admin_reports.py` | 把共用小工具獨立成一支，`admin_reports.py` 就不必再向 `server.py` 借；接著搬家人圈與健康接口 |
| `web/src/app.js` | 約 16,000 行 | 還有多個 PR 在改同一支，等它們收掉再照頁面拆 |

搬家的規矩：只搬、不順手改；搬完逐支比對內容一字不差，並在搬前、搬後各起一台打同一批接口比對回應。

## 上線與檢查

- 每個 PR 跑：`npm run test:launch`（160 多項）、安卓建置與模擬器流程、iOS 27 模擬器開機、程式掃描、鑰匙外洩掃描。
- 主機上線：先開 0% 的候選版驗過，再切流量；每次都留退回點。入口只有 `deploy/cloudrun/` 那幾支。
- App 出版：`.github/workflows/ios-release.yml`、`android-release.yml`。

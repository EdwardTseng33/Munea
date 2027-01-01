# Munea 沐寧

> 會記得你，也在乎你在乎的人。

沐寧是全家人的 AI 健康管家：打開就能用說的聊，記得每位家人，提醒吃藥與回診，把看診要用的紀錄整理好。
iOS 已在 App Store 上架，Android 準備上架中。介面支援繁體中文、英文、日文。

沐寧**不是醫療器材**，不診斷、不開藥、不取代醫師，也不承攬緊急救援。

## 從哪裡開始看

| 想知道 | 看這份 |
|---|---|
| 這個程式庫的文件怎麼找 | [docs/00-總綱-從這裡開始.md](docs/00-總綱-從這裡開始.md) |
| 系統分成哪幾塊、新程式放哪 | [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) |
| 怎麼一起改這個程式庫 | [AGENTS.md](AGENTS.md)、[協作看板](docs/協作看板-雙AI分工.md) |
| 聊聊怎麼運作 | [docs/AI聊聊-總覽-架構與迭代指南.md](docs/AI聊聊-總覽-架構與迭代指南.md)，**改聊聊之前必讀** |
| 現在線上是哪一版 | [docs/RELEASE-STATE.md](docs/RELEASE-STATE.md) |

## 程式庫地圖

```text
web/            App 的畫面（也放營運後台與機構端；這兩個不進安裝檔）
ios/ android/   原生殼與原生外掛
engine/         大腦與語音主機，以及它們的檢查
deploy/         通話總機、雲端上線、監看
supabase/       資料庫格式與權限，照編號套用
scripts/        打包、檢查、出版用的工具
app-site/       官網（由 site-src/ 產生）
munea-b2b/      企業版網站（由 b2b-src/ 產生）
docs/           文件
```

## 在自己電腦上跑

需要 Python 3.12 以上、Node.js 22。鑰匙放 `engine/.env.local`，這個檔不會進版控。

```powershell
npm ci
python engine/server.py              # App 與大腦  http://localhost:8200
python engine/live_voice_server.py   # 語音        ws://localhost:8201
```

Windows 也可以直接點 `run-munea-app.bat`。

## 檢查

```powershell
npm run test:launch      # 上線前整套檢查
npm run smoke:no-api     # 不需要鑰匙的基本檢查
npm run ai:doctor        # 看本機讀不讀得到模型鑰匙（不印出鑰匙）
npm run supabase:doctor  # 看本機接的是哪個資料庫
```

每個 PR 會自動跑整套檢查、兩個平台的模擬器與程式掃描。主機上線與 App 出版的入口寫在
[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) 的「上線與檢查」。

## 產品規則的正本

- **方案與分鐘**（Free / Plus / Pro）：[BILLING-CREDITS-ENTITLEMENT-v1.md](docs/BILLING-CREDITS-ENTITLEMENT-v1.md)
- **登入與開通**（Auth and onboarding）：[docs/AUTH-ONBOARDING-ARCHITECTURE-v1.md](docs/AUTH-ONBOARDING-ARCHITECTURE-v1.md)
- **AI 服務設計**：[docs/AI-SERVICE-DESIGN-v1.md](docs/AI-SERVICE-DESIGN-v1.md)
- **人格**：[COMPANION-PERSONA-LAYER-v1.md](docs/COMPANION-PERSONA-LAYER-v1.md)，回話公式
  `reply = persona + memory + perception + current conversation + safety`
- **雲端服務**：[deploy/cloudrun/SERVICE-TOPOLOGY.md](deploy/cloudrun/SERVICE-TOPOLOGY.md)

方案、價格、免費額度與寧寧的身分，改之前要產品負責人同意。

## 安全

鑰匙、用戶資料與內部紀錄不進這個程式庫。`engine/.env.local`、簽章檔與雲端設定只放在各自的保險箱。

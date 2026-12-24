# Munea Product Alignment Register

更新：`2026-07-28 17:26 Asia/Taipei`

來源基準：`origin/main@5d2008c` + `codex/app-store-1.0.44-build492-20260728`

本表回答產品承諾、App、source、AI、服務、資料與真人驗收是否仍描述同一個產品。易變的版本／revision 以 [`RELEASE-STATE.md`](./RELEASE-STATE.md) 為準，品質分數以 [`PRODUCT-QUALITY-CONFIDENCE.md`](./PRODUCT-QUALITY-CONFIDENCE.md) 為準。

## Alignment vocabulary

| State | Meaning |
|---|---|
| `aligned-source` | 權威文件與 current source 一致；不代表已部署或真人通過 |
| `partial` | 部分層級一致，仍缺 package、runtime、data 或 human proof |
| `runtime-behind` | serving runtime 的可驗身分落後 current source |
| `blocked` | 已知依賴阻止產品旅程完成 |
| `unknown` | 權威來源無法證明 |

## Distribution and service alignment

| Surface | Source / product truth | Runtime / external truth | Alignment | Next gate |
|---|---|---|---|---|
| App source lane | `1.0.80 (Build 578)`（2026-12-24 準備中：改送資安檢測的版本；每通電話各管各的、斷線也結得了帳（#915），斷網的改動會補送、每個人的用藥與回診分開存（#918），Apple 健康的錯誤訊息（#913）；要配 b32eefde 之後的語音主機；實機驗收 App E2E pending。前一版 `1.0.79 (Build 577)`＝2026-12-24 準備、兩個平台都打包過、沒有送檢也沒有上架：原定資安送測版，兩個平台與正式主機同一個存檔點；安裝檔不帶開發註解與內部紀錄（#905）、「點數」文案改「分鐘」（#902）；實機驗收 App E2E pending。前一版 `1.0.78 (Build 576)`＝2026-12-23 準備：安卓手機收得到緊急聯絡人的通知（#888）、資料使用同意只問一次與開場不閃（#890、#880）、健康資料解除後接得回來（#876、#879）；先打包安卓，iPhone 未打包；實機驗收 App E2E pending。`1.0.77` 只用在資安送測版，不上架。前一版 `1.0.76 (Build 569)`＝2026-12-21 App Store 開放：會員訂閱與用藥、就診、就診摘要、資料、家庭活動、健康圈、邀請、開場三頁、安全通知、連接裝置等內頁換成新設計；同一餐的藥一次提醒；吃藥提醒關掉十分鐘後再提醒；實機驗收 App E2E pending。前一版 `1.0.75 (Build 568)`＝2026-12-20 送審用的版本、尚未上架：全部頁面換成新設計（首頁、狀態、聊聊、家人、設定與 31 個小頁）、資料使用同意畫面、通話中換聲音裝置麥克風自己接回、點通知先收掉蓋在上面的子頁、Android 返回鍵關最上面一層、付費分鐘快用完畫面先提醒、購買前確認與購買紀錄；真機待驗）；前一版 `1.0.73 (Build 563)`（2026-11-26 雲端打包送審、2026-11-27 過審並上架；同日後端 munea-brain-00228-xuz 與資料庫 035 已上線：設定頁 B 案與方案頁改版、免費改成登入送一次 5 分鐘且各帳號各扣各的分鐘（Edward 11/26：取消家人圈共用分鐘與「前 7 天每天、之後每週」）、背景回來下一通有麥克風、心情趨勢與通知不再被擋、程式寫的真話不再被翻譯層蓋掉、長輩可讀性字級；真機待驗）；前一版 `1.0.72 (Build 547)`（2026-11-20 雲端打包送審、2026-11-21 過審並上架，546 因網頁快取版號沒對齊中途取消：當時上線家人圈共用分鐘與免費前 7 天每天 10 分鐘之後每週 10 分鐘（已被 1.0.73 推翻）、付費頁改版改講分鐘、App 標題改粗體黑體）；前一版 `1.0.71 (Build 543)`（2026-11-08 重新打包：加通話中螢幕不睡、換人登入清本機資料、開場文案；2026-11-09 上架）；前一包 `1.0.71 (Build 542)`（2026-11-05 雲端打包上傳 TestFlight；修切背景後第二通收音、寧寧先開口、商店名稱加 Munea）；前一版 `1.0.70 (Build 541)`（2026-10-29 首次雲端打包上傳 App Store Connect、處理完成 VALID；2026-10-30 過審並發布，App Store 公開版＝1.0.70；含寧寧 Rive 新臉、通話改走手機端臉不佔顯示卡）；前一候選 1.0.66／Build 537 內容：；下一個唯一候選，撥號即接真麥克風並暫存首句，Voice 可續接精確 1008 中斷，Avatar 健康通話不跳回待機並採原生 512 | App Store Connect 最新上傳是 `1.0.61 (Build 532)`；current review lane 則是 `1.0.55 (Build 525)`，兩者都不是 current source；安裝版 1.0.65／536 已判 FAIL | `partial` | Build 537 通過完整發行檢查與 exact-main 服務 Gate 後，由 Mac Archive／Export；安裝 Gate 通過前不送審 |
| App Store lane | latest uploaded `1.0.61 (Build 532)`；selected review `1.0.55 (Build 525)` | Build 532 `VALID` 但未被 1.0.55 審核版本選用；1.0.55 為 `WAITING_FOR_REVIEW`，尚未核准／公開 | `partial` | Build 533 上傳後核對 exact IPA identity，再決定建立／替換審核版本 |
| Draft call／purchase fixes | 已全數收攏進 #188：#174 0 點預檢、#175 TEST 購買與 Apple mismatch UX 於 2026-07-20 比對差異為空後關閉 | #188 另含點數預檢靜默化與開發者 0 點旁路；仍未 merged／packaged | `partial` | 合併 #188 後鎖定 next candidate |
| Production Brain | current source `1.0.41` | 02:10 manifest：`1.0.36@d6a72a1` | `runtime-behind` | 定價／購買 compatibility canary；不要為追版號盲目部署 |
| Production Voice | current source 含 speaker echo 防誤判、單一 speaker arbiter 與 `call_protocol=3` | `munea-voice-00103-suy@52a21fb7` 100%；正式預設入口第一聲 `890ms`，underrun／自主重複／意外斷線 `0` | `partial` | Build 533 exact installed-iPhone Voice Gate |
| Production Gateway | App 正式路徑要求 Gateway | auth boundary 可觀察；release identity／真 client trace 未知 | `partial` | release identity＋lease／ready／cleanup trace |
| Staging Brain／Voice | current main `1.0.41` | 02:10 manifest：兩者皆 `1.0.34@136dc81`；Cloud Run metadata Ready | `runtime-behind` | 僅在有核准變更時 canary；驗證 exact commit |
| Avatar fleet | FlashHead／Call Control contract 存在 | serving worker identity、capacity freshness與真 App path 未列入 release snapshot | `unknown` | Gateway-to-worker identity＋長聊／故障 Gate |

## Product, AI, data, and operations alignment

| Capability | Current authority | Evidence gap / conflict | Alignment | Next gate |
|---|---|---|---|---|
| Pricing / entitlement | [`BILLING-CREDITS-ENTITLEMENT-v1.md`](./BILLING-CREDITS-ENTITLEMENT-v1.md)：Plus 100、Pro 200、packs 100／300／600／1000；policy v4 | App Store 商品與 Tokyo `019` 未證明；production Brain 落後 App source | `blocked` | ASC 商品＋DB ledger／post-check＋Sandbox purchase |
| Google login | 原生優先＋PKCE fallback 已進 Build 47 | 缺 Build 47 選帳／callback／session／登出重登完整紀錄 | `partial` | exact-build iPhone acceptance |
| Purchase / membership | StoreKit 與 server verification contract 存在 | 使用者回報身份不變、後續不可見；#175 內容已收攏進 #188（#188 尚未 merged）；Apple account-token mismatch 需帳號處理 | `blocked` | TEST local simulation＋新 Sandbox Apple ID 真交易 |
| 0-credit call UX | 應先查點數，0 點顯示原因，不進「撥通中」 | latest uploaded Build 47 未含此修正；已收攏進 #188、尚未 merged。2026-07-20 改為靜默預檢：畫面不再出現「點數」字樣，開發者 profile 0 點不阻擋 | `blocked` | next candidate 0 點真人 Gate |
| Authenticated Voice＋Avatar | 永久 App E2E Gate 已寫入 Release State／協作看板 | 沒有 exact Build＋production identities 的完整成功紀錄 | `blocked` | 有點數真帳號完整 call＋cleanup |
| Reflex / realtime voice | Gemini Live path、turn policy與 Guardian gate 存在 | production Voice 落後、model/config與真人體感未綁 release evidence | `partial` | safe model metadata＋真人長聊 |
| Butler | 產品文件曾宣告 Claude Sonnet；可執行路徑仍混合 deterministic／Google GenAI | provider authority、成本、安全與 deployed trace 不一致 | `blocked` | 拍板 provider SSOT，對齊 adapter／測試／telemetry／文件 |
| Guardian | deterministic rules＋semantic review source 存在 | 多 provider safety claim、red-team與 production audit evidence 不完整 | `partial` | provider authority＋red-team＋audit freshness |
| Migration / data | source head `019`，manifest 本輪補登 | live `017`／`018`／`019` 無新 ledger；不能由 source 推論 live | `blocked` | backup／approval／apply／read-only post-check |
| Operations console | staging shell／asset hash／security headers 已進 manifest；9 個 read endpoints 無 token 全回 403 | privileged source、data freshness、RBAC／MFA、empty-state truth 未驗 | `partial` | 具名 operator read-only smoke＋freshness SLA |

## Confirmed drift to remove

| Drift | Current action |
|---|---|
| 2026-07-16 Health scorecard 仍顯示 77、Build 38 與舊 runtime | 已標 historical；current score 改由 `PRODUCT-QUALITY-CONFIDENCE.md` 管理 |
| source 版號前進時 current 文件立刻過期 | 本輪新增 `CURRENT-AUTHORITIES.json`、alignment validator、負向測試、CI 與 release gate；latest source `1.0.41 (48)`、latest uploaded `1.0.40 (47)` 分 lane |
| `019` SQL 存在但 migration manifest 未列 | 本輪補入 checksum 與 order 20；需 CI／review 通過後才算 merged governance |
| Billing SSOT 方案已改，但 data model 段落仍稱 policy v3 | 本輪改為 policy v4／migration `019`，保留 v3 為歷史 migration |
| App source `1.0.41` 與 production Brain `1.0.36`／Voice `1.0.31` | 不以盲目部署消除版號差；以 compatibility canary＋App E2E 決定 rollout |
| runtime identity 靠人工抄寫，無 freshness／target config 綁定 | 新增 `RELEASE-EVIDENCE-TARGETS.json`、secret-free capture、latest manifest、24 小時 strict check 與 CI 負向測試 |

## 90-point alignment gates

1. App Store selected Build、source commit、packaged targets、商品價格／描述與 Apple state 都有權威證據。
2. Production Brain／Voice／Gateway／Avatar 可回報 exact release identity，並與 approved manifest 一致。
3. Tokyo DB 有不可變 migration ledger，`017`／`018`／`019` 的 backup、apply 與 post-check 完整。
4. Google 登入、會員／點數、0 點提示、有點數聊聊四條旅程在同一候選 Build 通過。
5. AI provider 宣告、實際 adapter、deployed model、成本與 safety telemetry 一致。
6. 營運後台能顯示服務／DB／指標版本、資料來源與 freshness，並有具名 RBAC／MFA 稽核。
7. current SSOT 零個已知版本、價格、點數、功能、AI 或服務狀態矛盾。

## Update protocol

1. 先更新對應 authority，再更新本 register；不要把 register 當成原始證據。
2. `merged`、`packaged`、`deployed`、`human-verified` 分欄保存，不使用單一「完成」。
3. App Store、runtime 與 DB 易變事實超過 24 小時，任何發版決策前重查。
4. 新 FAIL 立即降級；修正 PR 在新 Build／deployment 與 required Gate 通過前不得升級。

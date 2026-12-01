# DELIVERY — LDream-wordbook 多用戶網頁版

## 1. 上線資訊

| 項目 | 內容 |
|---|---|
| 公開網址 | https://ldream-wordbook.onrender.com |
| 健康檢查 | https://ldream-wordbook.onrender.com/healthz |
| 託管 | Render Free Web Service（Docker，Singapore，免費層） |
| 程式碼 | https://github.com/xieyihong04-creator/LDream-wordbook （分支 `web-multiuser`，`main` 同步） |
| 上游 | https://github.com/QZLDream/LDream-wordbook （僅 fork，未 push 上游） |
| 資料庫 | Turso，每用戶一個 SQLite 資料庫（遠端），本機僅為快照 |
| 月費 | **$0**；全程未綁信用卡、未升級付費方案 |
| 部署方式 | push → GitHub Actions pytest（84 tests：83 passed + 1 skipped）→ 觸發 Render 部署 |

> 原定 Hugging Face Spaces 已不可行：2026-11-30 實測其建立 Docker Space 的 API 回傳
> `HTTP 402 {"error":"Static Spaces are free... Docker Spaces on free cpu-basic requires a PRO subscription"}`。
> 依你的選擇改用 Render 免費層；架構、Dockerfile、CI、備份流程均保留。

## 2. 測試帳號（僅供驗收，資料為測試資料）

| 用戶名 | 密碼 | 用途 |
|---|---|---|
| `demo_alice_2026` | `LDream-demo-2026!` | 隔離測試 A（詞庫 3849 筆，其中已學 20；含一本計劃詞書） |
| `demo_bob_2026` | `LDream-demo-2026!` | 隔離測試 B（1 個詞） |
| `demo_hant_2026` | `LDream-demo-2026!` | 繁體驗收（1 個詞、1 次複習；介面繁體、`ui_locale=auto`） |

兩帳號資料彼此不可見；A 的詞 id 在 B 的庫中不存在，B 以 A 的 id 讀寫都會被拒。
驗收後可自行改密碼（目前沒有密碼重設流程，見第 8 節）。

## 3. Secrets 清單（只列名稱，不含值）

### GitHub Actions（repo secrets）
- `RENDER_API_KEY`：觸發部署
- `RENDER_SERVICE_ID`：Render 服務 ID
- `APP_URL`：keep-alive 位址
- `TURSO_ORG`、`TURSO_GROUP`
- `TURSO_API_TOKEN`：建庫／列庫（CI、備份）
- `TURSO_DB_TOKEN`：群組資料庫連線憑證（執行期、備份）
- `BACKUP_REPO`、`GH_PAT`：私有備份 repo 的 clone／push
- `SESSION_SECRET`：預留（目前會話用隨機 token + 伺服器端存儲，不依賴它）
- `HF_TOKEN`：僅用於初期政策驗證，目前已無 workflow 使用（保留未刪）

### Render 環境變數（Service → Environment）
- `TURSO_ORG`、`TURSO_GROUP`、`TURSO_API_TOKEN`、`TURSO_DB_TOKEN`
- `COOKIE_SECURE=1`、`DATA_DIR=/tmp/wordbook`、`PYTHONUNBUFFERED=1`
- `PORT` 由 Render 自動注入

### 本機
- `/workspace/.secrets.env`（600，repo 外，不進 commit）

所有 token 均未出現在 commit、日誌、PROGRESS.md 或本文件；已用 `git grep` 掃描確認。

## 4. 每日備份與恢復

- **位置**：private repo `xieyihong04-creator/wordbook-backups`（API 已驗證 `private=true`）
- **內容**：`backups/YYYY-MM-DD/wb-auth.sql.gz`、`wb-u-*.sql.gz`、`manifest.json`
- **排程**：GitHub Actions `backup.yml`，每天 18:00 UTC（台北 02:00）；保留 30 天
- **測試庫封存**：`testdb-archive/YYYY-MM-DD/`（2026-11-30 已封存 `wb-smoke`、`wb-test-core` 後刪除，見第 11 節）
- **首次實跑**：run `46420349276`（成功），2026-11-30 共 7 個庫（帳號庫 + 6 個用戶庫）
- **恢復演練**：`restore-drill` workflow，run `46420512062`（成功）。實際還原為本機 SQLite 並用
  `Core` 讀出進度，逐庫核對：
  - `wb-auth`：2 users / 7 sessions
  - `wb-u-28fbc9aedda3`：7 items、1 card、1 log，home `{new:6, learning:1, done:1, total:7}`
  - 其餘 5 個用戶庫 items/cards/logs 與 manifest 一致
  - 結論：`restore drill OK: 7 database(s)`

### 手動恢復步驟
1. 從私有 repo 取得 `backups/<日期>/<db>.sql.gz`。
2. 演練／本地檢查：
   ```bash
   python deploy/restore_drill.py --dir backups/<日期> --db all
   ```
3. 生產還原（會覆蓋資料，依紅線需先確認）：
   ```bash
   turso db create wb-u-<id>-restored --group wordbook
   gunzip -c wb-u-<id>.sql.gz | turso db shell wb-u-<id>-restored
   # 更新該用戶在 wb-auth.users.db_url 的位址，再重新登入
   ```
   帳號庫 `wb-auth` 同理；恢復後請重啟服務讓快照重新拉取。

## 5. 驗收實測紀錄

| # | 標準 | 結果 | 證據 |
|---|---|---|---|
| 1 | 公網可註冊/登入；A 讀不到 B | 通過 | 兩帳號已建立；A 有 7 詞、B 有 1 詞；B 用 A 的 id 呼叫 `/api/item` 得到 null，`/api/answer` 得到「词条不存在」；未登入 `/api/items` 回 401 |
| 2 | 寫入進度 → 重啟/重新部署 → 仍在 | 通過 | 寫入後 home `{new:6,learning:1,done:1,total:7}`；CI 觸發 Render 重新部署後，以同一個 cookie 載入 `/api/home` 仍為相同數字，`/api/items` 仍為 7 筆 |
| 3 | 每日備份到私有 repo＋恢復演練 | 通過 | 備份 run `46420349276`；私有 repo 已確認；恢復 run `46420512062` 全數通過 |
| 4 | 原 pytest 全綠＋新增測試；桌面/`--browser` 不變 | 通過 | CI `45 passed`（含 auth/隔離/持久化整合測試）；本機離線 44 passed；`run.py --browser --no-open` 實測：首頁 200、帶 token API 200、無 token 403 |
| 5 | 瀏覽器發音可用；$0、不綁卡 | 通過 | `/api/speak` 回傳 base64 MP3（hello 2,299 bytes）；Render/Turso 均免費層，未輸入支付資訊 |
| 6 | 產出 DELIVERY.md | 通過 | 本文件 |
| 7 | 繁體中文（第 11 節） | 通過 | 線上切繁、日文欄位 diff、新用戶跟隨瀏覽器、重啟後保留、簡中回歸均實測 |

## 6. 架構與實作

- **入口分離**：桌面／本機瀏覽器仍走 `shici/__main__.py` 與 `shici/server.py`（127.0.0.1 + 每次啟動隨機 token）。
  多用戶版只由 `web_server.py` 啟動，不改動桌面行為。
- **認證**：argon2id 密碼雜湊；伺服器端會話（cookie 只放隨機 token，DB 存 SHA-256）；
  `HttpOnly; Secure; SameSite=Lax`；登入失敗 5 次鎖 15 分鐘；POST 檢查 Origin 與 JSON Content-Type。
- **隔離**：每次 API 依 session 找用戶，Core 只綁定該用戶的 Turso 庫；沒有任何 API 接受 user/id 參數，
  字體與上傳目錄亦按用戶分開。Core 以 LRU（6 個）控制記憶體。
- **持久化**：`shici/turso.py` 以 Turso Hrana v2 HTTP pipeline 實作：
  開啟時一次請求拉完整快照；`commit()` 先在遠端 baton 事務提交，成功才提交本地。
  這讓 `core.py` 的 118 處 sqlite3 呼叫完全不改，且本機／線上走同一條路徑。
  > 未採用 libsql 嵌入式副本的原因：此環境只能經 HTTP 代理出網，libsql 的 Rust 網路層會直連而被攔；
  > 改用官方 HTTP 協議後，本機能完整測到與線上一樣的同步邏輯。
- **安全**：生產不回傳 traceback；每帳號字體上限 10 個、總用量 300MB；請求 body 上限 16MB（字體 80MB）；
  CSP、`X-Frame-Options: DENY`、`nosniff`；備份 repo 強制檢查 private。
- **CI/CD**：`.github/workflows/ci.yml`（pytest → Render 部署）、`backup.yml`、`restore.yml`、`keepalive.yml`。
- **介面語言**：`users.locale` 附加欄位（`''` 跟隨瀏覽器／`zh-Hans`／`zh-Hant`）；`shici/i18n.py` 只在輸出層轉換；
  `web_server` 在 `index.html` 注入 `<html lang>` 與 `data-locale`；不影響桌面版與舊客戶端。

## 7. 免費層上限與冷啟動

| 項目 | 限制 |
|---|---|
| Render Free | 750 實例小時/月、512MB RAM、0.1 CPU、無持久磁碟、15 分鐘閒置休眠、喚醒約 1 分鐘；可能隨時重啟 |
| keep-alive | 每 10 分鐘打 `/healthz`，約 744 小時/月，貼近 750 上限；若當月用盡，服務暫停至下月 |
| Turso Free | 100 個資料庫、5GB、每月 3GB 同步流量、1000 萬列寫入；目前約 9 個庫 |
| 容量推算 | 1 個帳號庫 + 每用戶 1 庫 → 約 99 個註冊用戶 |
| GitHub Actions | 排程 workflow 在 repo 連續 60 天無活動後可能被停用；push 一次即可恢復 |
| 冷啟動 | keep-alive 正常時無感；若中斷，首個請求可能等待 30–60 秒（Render 啟動＋Turso 快照） |

## 8. 已知限制

- 沒有密碼重設／Email 驗證／2FA；忘記密碼需管理員手動處理。
- 登入限速在記憶體中，服務重啟後歸零。
- 採群組級 Turso token 存放於 Render 環境變數；更高隔離可改為每庫 token（需另存管理）。
- 每次 Core 開啟會拉完整快照；單用戶資料量大時首次開啟會變慢（目前每庫 < 2MB）。
- 免費層可能隨時重啟；進度以 Turso 為準，已提交的資料不會遺失。
- 測試庫已於 2026-11-30 清理：`wb-smoke`、`wb-test-core` 先封存到私有備份庫 `testdb-archive/2026-11-30/`
  並驗證可還原，再自 Turso 刪除（資料庫數 14 → 12）。`wb-auth-test`、`wb-it-auth` 不符合本次授權的
  命名規則（`wb-test-*` / `wb-smoke-*`），保留未動。
- Hugging Face 探測期間可能留下空的 static Space；未使用、未放任何資料。

## 9. 回滾方法

1. **最快**：Render Dashboard → 服務 → Deploys → 對上一個成功部署按 Rollback（免費層保留最近兩次）。
2. **程式回滾**：`git revert <commit>` → push → CI 測試通過後自動重新部署。
3. **資料**：回滾程式不影響 Turso；schema 變更均為 `IF NOT EXISTS` / 新增欄位，舊版仍可讀。
4. **完全重建**：用本 repo 的 Dockerfile 在 Render 新建服務，設定第 3 節環境變數即可；資料仍在 Turso。

## 10. 後續可選優化

- 密碼重設（Email 或一次性代碼）、GitHub OAuth（需人工建 OAuth app）。
- 每用戶獨立 Turso token、資料庫加密、備份再加一層加密。
- 管理後台：用戶列表、額度、刪除測試庫。
- 監控告警（Render events + UptimeRobot）與每日備份失敗通知。
- 把 103MB 內置詞典/語音移到物件儲存，縮小映像與冷啟動時間。
- 快照增量同步（目前整庫拉取），支援更大資料量。
- 用 Cloudflare 自訂網域與 WAF。

## 11. 繁體中文介面

### 使用方式
登入後 → **設定 → LANGUAGE · 界面語言** → 選擇「简体中文 / 繁體中文 / 跟隨瀏覽器」。
切換後頁面自動重新載入；選擇存在帳號庫（`users.locale`），重新部署或重啟後仍保留。

- **新註冊用戶**：預設「跟隨瀏覽器」。`Accept-Language` 為 `zh-Hant` / `zh-TW` / `zh-HK` / `zh-MO` 顯示繁體，其餘簡體。
- **登入／註冊頁**：也由伺服端注入同一 locale；`login.js` 接入 `js/i18n.js`，登入／註冊／錯誤訊息都依語言顯示。
- **既有用戶**：資料庫遷移時填入 `zh-Hans`，預設與改造前完全一致。
- 桌面版與本機 `run.py --browser`：不注入 `data-locale`，固定簡中，行為不變。

### 轉換範圍（顯示層，不改資料）
| 會轉成繁體 | 不轉換（逐位元組不變） |
|---|---|
| 全部前端 UI（今日／複習／詞庫／統計／設定／彈窗／提示） | 日文詞頭、讀音、日文例句與日文欄位 |
| 後端錯誤訊息、登入／註冊提示 | 英文原句、英文單詞與音標 |
| 內置詞典中文釋義、例句中文譯文、詞根／近反義標註 | 用戶自建生詞、助記、例句、自訂釋義 |
| 內置詞書標題／副標題 | API 協議值、枚舉、存儲鍵、`XMCS1.` 密鑰、`.xmdb` 格式 |

技術實作：
- `shici/i18n.py`：`s2twp`（介面／訊息）、`s2tw`（詞典，只換字形）、`LocalizedDictionary`（每用戶只讀視圖）、
  `resolve_locale`／`browser_locale`。轉換結果有 LRU 快取。
- 前端 `js/i18n.js`：557 條簡→繁對照表（預先用 s2twp 產生）＋ `hant()`／tagged template／`localizeStatic()`；
  插值內容（單詞、用戶資料）原樣保留。
- 搜索：詞庫只按詞條搜索（沒有中文釋義搜索路徑）。繁中輸入時額外帶一個內部 `q_alt`（t2s）做 OR 匹配，
  原本的查詢詞照舊比對，因此日文詞不會被轉壞；舊客戶端不傳 `q_alt` 時行為不變。
- 資料庫只多了 `users.locale`（`TEXT NOT NULL DEFAULT 'zh-Hans'`），無 schema 破壞、無資料遷移。
- 部署依賴新增 `opencc-python-reimplemented`（純 Python、免費）；首次轉換會載入 OpenCC 字典，約多數十毫秒。

### 字體（無缺字）
- `serif-hant.woff2` 1.03MB、`sans-hant.woff2` 0.76MB：以 Noto Serif TC／Noto Sans TC 重建，涵蓋 UI＋詞典轉換後全集。
- `serif-hant-x.woff2`（11KB）、`sans-hant-x.woff2`（9KB）：TC 字型缺少的 40 個字（多為日文新字體／生僻字）用 SC 字型補齊。
- 為縮小體積，TC 字型固定為單一字重（襯線 600、無襯線 400），繁體粗體由瀏覽器合成；合計 3.55MB → 1.85MB（−47.7%）。
- 只在 `html[data-locale="zh-Hant"]` 下接到字體棧最後，**簡中用戶看到的字體與現在完全相同**。
- 自動化測試 `test_hant_fonts_exist_and_cover_ui_and_dictionary` 驗證 UI 對照表＋詞典抽樣 0 缺字；
  本機瀏覽器實測設定頁與導航渲染正常、Console 無 error。

### 驗收實測
| 項目 | 結果 |
|---|---|
| 匿名 `Accept-Language: zh-TW` / `zh-CN` | 分別得到 `data-locale="zh-Hant"` / `"zh-Hans"` |
| 既有帳號 `demo_alice_2026`、`demo_bob_2026` | 登入成功，遷移後預設 `zh-Hans`，與改造前一致 |
| 切繁後 UI 與 API | `bootstrap.app=小夢的詞書`；釋義 `放棄、拋棄…`；錯誤訊息繁中 |
| 日文紅線 | `勉強`、`べんきょうする` 與簡中帳號**逐位元組相同**；只有中文譯文轉繁 |
| 新用戶跟隨瀏覽器 | `demo_hant_2026` 以 `zh-TW` 註冊 → 繁中介面、`ui_locale=auto` |
| 進度格式 | 繁中帳號匯出密鑰仍為 `XMCS1.` 開頭；`.xmdb` magic 與檔名不變 |
| 重啟／重新部署 | commit `7f44493` 重新部署後，`demo_hant_2026` 的 locale、1 個詞與 1 次複習仍在；`demo_alice_2026` 的 `zh-Hant` 設定也在（請求標頭為 zh-CN 時仍顯示繁中） |
| 簡中回歸 | `demo_bob_2026` 介面與詞典釋義維持簡中 |
| 登入頁 | `/login.html`：`zh-CN` → `zh-Hans`、`zh-TW` → `zh-Hant`；登入／註冊錯誤訊息雙語正確 |
| 測試庫清理 | `wb-smoke`、`wb-test-core` 已封存至私有庫並刪除；Turso 14 → 12；demo 帳號不受影響 |
| 測試 | 新增 28 個；CI 73 passed（離線 72＋整合 1） |

### 已知誤差與補救
- OpenCC 是規則／詞表轉換，少數詞可能有台灣用語轉換（例：在線→線上）或異體字差異（幺→么）。
  這些只影響「顯示」，資料庫仍是原文。
- **單詞補救**：詞庫 → 點開該詞 → 編輯「釋義」自行輸入繁體文字。自訂釋義優先於內置詞典，且**用戶內容不會被轉換**，
  所以手動改過的詞條會完全照你輸入的樣子顯示。
- 介面字串若要修正，改 `js/i18n.js` 對照表或 `shici/i18n.py` 後重新部署即可；不影響用戶資料。
- 繁中首次載入會多下載約 3.4MB 字體（瀏覽器會快取）；簡中用戶不會下載。

### 回滾
1. 使用者層級：設定 → 界面語言 → 簡體中文（立即恢復，不需要部署）。
2. 功能層級：`git revert <繁中 commit>` → push → CI 通過後自動重新部署。`users.locale` 欄位保留但不再使用，不影響任何資料。


---

## 12. 網頁效能衝刺（2026-12-01，commit `233e890`）

### 改動摘要
- **評分即換卡**：`1`–`4` 在同一個鍵盤／點擊事件內把下一張卡放進畫面，`/api/answer` 在背景依序送出；
  失敗才回滾該詞並提示。`Z` 立即還原上一張，撤銷請求排在送出鏈尾端。
- **預取**：`/api/next` 只讀，預取佇列 2 張並預取下一詞發音；佇列空時才退回即時請求。
- **首頁 SWR**：`localStorage` 上一份資料先渲染，背景 revalidate；導航列共用同一份快取；登出清除。
- **後端**：會話記憶體 LRU、`home` 3 秒快取（寫入即失效）、靜態檔記憶體快取＋ETag/304＋gzip。
- **靜態快取**：JS/CSS `public, max-age=0, must-revalidate`＋ETag；字體 `immutable`＋`?v=20261201`；
  HTML 維持 `no-store`；只有 `zh-Hant` 才 preload `sans-hant.woff2`。

### 量測（sandbox 外部、同一腳本）

| 端點 | 之前 p50 | 之後 p50 |
|---|---|---|
| `/healthz` | 2050 ms | 1188 ms |
| `/api/home` | 1871 ms | 1072 ms |
| `/js/app.js`（完整） | 1601 ms | 1141 ms |
| 評分 → 下一張（感知） | 等 answer（約 1–3s） | 同一事件內換卡 |

- sandbox 出口經洛杉磯（`cf-ray ...-LAX`），跨太平洋／代理底噪約 0.8–1.2 秒，`/healthz` 絕對值不可能 <300ms。
  伺服器端本機實測：`/healthz` p50 0.73ms、`/js/app.js` 0.86ms、304 0.85ms。
- 304 已通過 Cloudflare 實測（`HTTP/2 304`，ETag 被改寫為 `W/"..."` 也能命中）。
- 瀏覽器實測：登入 → 複習 → Space 翻答案 → 按 `3` 立即出現下一張 → `Z` 立即回到上一張；
  demo 三個帳號的 counts／states／locale／ui_locale 測試前後 **逐項相同**。

### 區域與遷移
- Render API 實查服務已在 **Singapore**（不需搬、750h/月不變）。
- Turso group 在東京；新加坡 location 可用，但換 group 需重建 12 個庫、改每個用戶 `db_url`、
  輪替 token 與 env，舊 group 還要保留 7 天，收益僅約 50–100ms 且已被樂觀更新掩蓋 → **未執行**。
- libsql 嵌入式副本不採用：現行讀取已是本地 SQLite，副本不會更快，還要新增原生依賴。

### 回滾
1. `git revert 233e890 b5af532` → push → CI 通過後自動重新部署。
2. 所有新快取都在記憶體，重啟即清空；ETag/304 只影響傳輸，不改資料。

---

## 13. 回歸修復：樂觀更新的「同詞連續重複」（2026-12-01，commit `2fe2dd0`）

### 根因
- `_pick` 的第 1–3 步不排除剛評分的詞，只有第 4 步（提前端出學習卡）看 `last`。
- 沒有預取緩衝時，客戶端在 answer 落地前就問 `next`，伺服器狀態還停在評分前。
- 重新進入複習時沒有 `due_only`，第 4 步會把 1/10 分鐘後的學習卡提前端出。

### 修法
- `api_next` 新增可選 `exclude=[ids]` 與 `due_only`；不帶參數時與舊版完全一致。
- 新增 `js/review-guard.mjs`：`excludeIds`／`needsBarrier`／`acceptNext`。
- 沒緩衝時先顯示「同步中…」，等 answer 落地再取下一張；有緩衝仍即時換卡。
- 最後一個到期詞排到 1 分鐘後時，DONE 顯示「这个词会在 1 分钟后自动再出现。」。
- 首次進入複習也帶 `due_only`，避免離開再回來看到同一張未到點的學習卡。

### 驗收
| 場景 | 結果 |
|---|---|
| 1 詞臨時帳號 | 評 1 → DONE＋1 分鐘提示；1 分鐘內再進複習無卡片 |
| 7 詞臨時帳號 | alpha → bravo → charlie，無立即重複 |
| demo_alice | answer+undo 後 counts/states/locale 不變 |
| undo | 評分後按 z 正常回到上一張 |
| CI | 83 passed + 1 skipped（含 4 個 Python 回合測試＋1 個 node 包裝） |

### 回滾
`git revert 2fe2dd0 5beb669` → push → CI 通過後自動重新部署。

# PROGRESS

## 目前狀態：全部完成
- P0 偵察：完成（上游 v1.1.6，基線 39 passed）
- P1 多用戶後端：完成
- P2 持久化：完成（Turso，重啟存活實測通過）
- P3 部署：完成（Render Free，https://ldream-wordbook.onrender.com）
- P4 CI／備份／keep-alive：完成（每日備份＋恢復演練已實跑）
- P5 驗收／DELIVERY.md：完成

## 關鍵結果
- 測試：CI 45 passed（含 auth、隔離、持久化、發音整合測試）；本機離線 44 passed。
- 隔離：兩個測試帳號互相讀不到；以對方 item id 讀寫均被拒。
- 持久化：寫入後經 CI 觸發重新部署，cookie 會話與進度數字完全一致。
- 備份：private repo `xieyihong04-creator/wordbook-backups`，2026-11-30 共 7 庫；
  restore drill 成功還原並用 Core 驗證進度。
- 發音：`/api/speak` 回傳 base64 MP3。
- 桌面模式：`run.py --browser --no-open` 實測 token 驗證正常（無 token 403），程式未改行為。

## 重大決策紀錄
- Hugging Face 已改政策：免費 Docker/Gradio Space 需 PRO（API 實測 402）。
  經用戶選擇，改用 Render Free（$0、不綁卡）。
- Turso 同步採 Hrana v2 HTTP（而非 libsql 嵌入式副本），因其在受限網路下可測、
  且本機與線上走路徑一致；Core 的 sqlite3 呼叫完全不改。
- 內置詞典/語音仍為共享唯讀；每用戶一個 Turso 庫、獨立資料目錄。

## 相關 workflow（GitHub Actions）
- `ci.yml`：pytest → Render 部署（run 46420322420 成功）
- `backup.yml`：每日 18:00 UTC（run 46420349276 成功）
- `restore.yml`：手動恢復演練（run 46420512062 成功）
- `keepalive.yml`：每 10 分鐘保活（run 46420354203 成功）

詳見 DELIVERY.md。

---

# 繁體中文支援（2026-11-30）

## 狀態：完成並上線

| 階段 | 內容 |
|---|---|
| P0 審計 | 前端 6 個頁面／9 個 JS 的中文字串、API 參數與存儲鍵清單；`dictionary.py` 中文欄位；字體缺字檢查 |
| P1 後端 | `shici/i18n.py`（轉換＋每用戶詞典視圖）、`users.locale` 欄位與遷移、`<html lang/data-locale>` 注入、錯誤訊息轉換、搜索正規化 |
| P2 前端 | `js/i18n.js` 對照表（540 條）＋ `hant()`／`localizeStatic()`；設定頁「LANGUAGE · 界面語言」；跟隨瀏覽器偵測 |
| P3 字體 | 以 Noto Serif/Sans TC 重建 Hant 子集，另補 40 個 TC 缺字；只在 `html[data-locale="zh-Hant"]` 使用 |
| P4 測試 | 新增 24 個測試；離線 68 passed，CI 含整合測試 69 passed |
| P5 驗收 | Render 部署成功；線上切繁、日文欄位 diff、新用戶跟隨、簡中回歸、重啟後保留均實測通過 |

## 架構與決策

- **顯示層運行時轉換**：資料庫、schema、同步協議都不動。轉換只發生在輸出／畫面。
- **後端**：`LocalizedDictionary` 是共享只讀詞典的每用戶視圖；只轉「中文釋義／例句中文譯文／詞根與近反義標註」。
  日文詞頭、讀音、日文例句、英文原句，以及用戶自建的生詞／助記／例句／自訂釋義都不經過轉換。
- **前端**：以 OpenCC s2twp 預先算好對照表（540 條），用 `hant()` 包住顯示字串；模板字串用 tagged template，
  **插值（單詞、用戶內容）原樣保留**。API 參數、枚舉、比較值、`sessionStorage` 鍵都維持簡中／英文。
- **字體**：`serif-hant.woff2`（1.9MB）、`sans-hant.woff2`（1.4MB）；TC 字型缺的 40 字由 SC 字型補成
  `serif-hant-x.woff2`（20KB）、`sans-hant-x.woff2`（16KB）。簡中用戶的字體棧完全不變。
- **搜索**：詞庫只按詞條搜索，沒有按中文釋義搜索的路徑。繁中輸入時額外傳一個內部 `q_alt`（t2s）做 OR 匹配，
  原始查詢詞仍保留，因此日文詞（例：勉強）不會被轉壞。舊客戶端不傳 `q_alt` 時行為不變。
- **設定儲存**：`users.locale`（`''` 跟隨瀏覽器／`zh-Hans`／`zh-Hant`）。舊帳號遷移預設 `zh-Hans`，
  新註冊寫入 `''`；切換後重新載入頁面即生效，重啟／重新部署後保留。
- **字串轉換引擎**：介面與系統訊息用 `s2twp`；詞典內容用 `s2tw`。

### 轉換模式抽樣紀錄

抽 400 條英文詞典釋義比較 `s2t` 與 `s2tw`，只有 7 條不同：`s2t` 會產生「在牀上、爲人、着火」等異體字，
`s2tw` 給出台灣標準「在床上、為人、著火」；且需求向量「面条→麵條、里面→裡面」只有 `s2tw` 成立。
因此詞典內容由預設的 `s2t` 微調為 `s2tw`（仍**不做詞彙替換**，例如軟件不會變軟體）。
已知 OpenCC 偶發誤差（例：在線→線上、幺→么），補救方式見 DELIVERY 第 11 節。

## 紅線保護（皆為自動化測試）

- 日文欄位：`test_dictionary_chinese_converted_but_japanese_fields_identical`、`test_japanese_tokens_unchanged`
- 用戶內容：`test_user_content_never_converted`（自訂釋義／助記／例句／自訂例句原樣）
- 協議與格式：`test_protocol_values_and_progress_key_unchanged`（設定枚舉、`XMCS1.` 密鑰、`.xmdb` magic、檔名不變）
- 字體：`test_hant_fonts_exist_and_cover_ui_and_dictionary`（UI＋詞典全集 0 缺字）
- 對照表完整：`test_i18n_dictionary_covers_wrapped_ui_strings`

## 線上驗收（https://ldream-wordbook.onrender.com）

- 部署：commit `7f44493`（程式 `ec1e0ab`＋文件），Render 狀態 `live`，`/healthz` 200。
- 重新部署後再驗證：`demo_hant_2026` 仍為繁中（`ui_locale=auto`）、1 個詞與 1 次複習完整保留；
  `demo_alice_2026` 存在帳號庫的 `zh-Hant` 設定同樣保留（即使請求標頭是 zh-CN）。
- 匿名：`Accept-Language: zh-TW` → `data-locale="zh-Hant"`；`zh-CN` → `zh-Hans`。
- 既有帳號 `demo_alice_2026`／`demo_bob_2026`：登入成功，預設仍為簡中（遷移值 `zh-Hans`）。
- 切繁後：`bootstrap.app=小夢的詞書`、`locale=zh-Hant`；`lookup(en) 放棄/拋棄…`；
  `lookup(ja) 勉強／べんきょうする` 與簡中帳號**逐位元組相同**，只有中文譯文變繁（學習／研究）。
- 新帳號 `demo_hant_2026`（Accept-Language zh-TW 註冊）：介面繁中、`ui_locale=auto`；
  加入 1 詞並複習 1 次，`XMCS1.` 進度密鑰可正常匯出。
- 簡中回歸：`demo_bob_2026` 介面 `zh-Hans`、詞典釋義仍為簡中。

---

# 收尾三件事（2026-11-30）

## A. 登入頁簡繁一致化

- `login.html` 改為簡中來源字串，由伺服端比照 `index.html` 注入 `<html lang>` 與 `data-locale`
  （匿名看 `Accept-Language`、已登入看 `users.locale`）。
- `login.js` 改為 ES module，接入 `js/i18n.js`：`hant()` 包住顯示字串、`localizeStatic()` 轉靜態文字；
  對照表補上登入頁字串（目前 557 條）。
- `/auth/login`、`/auth/register` 與其他錯誤訊息：來源改為簡中，回傳時依 locale 轉換
  （繁中用 s2twp，簡中用 t2s）。API 路徑、JSON 鍵、cookie 名、協議值均未改動。
- 新增 4 個測試（登入頁 locale 注入、註冊錯誤雙語、登入頁字串覆蓋、HTML 來源為簡中）。
- 本地：離線 72 passed；CI 73 passed（含整合 1）。
- 線上（commit `9e4e80cf`）：匿名 `/login.html` 以 `zh-CN` / `zh-TW` 分別得到
  `data-locale="zh-Hans"` / `"zh-Hant"`；登入與註冊錯誤訊息雙語正確；demo 帳號登入正常。

## B. Turso 測試庫清理（刪除前名單）

清理前 Turso 全部資料庫（共 14 個，僅列名稱）：

```
wb-auth
wb-auth-test
wb-it-auth
wb-smoke
wb-test-core
wb-u-22f109e7d741
wb-u-28fbc9aedda3
wb-u-4987efec8edc
wb-u-842adeb5da33
wb-u-879fe73954ce
wb-u-9b50c6861796
wb-u-a203581c76a9
wb-u-d9aa98982251
wb-u-ed584a069a4c
```

符合授權範圍、預計備份後刪除（2 個）：

```
wb-smoke
wb-test-core
```

`wb-auth-test`、`wb-it-auth` 不符合本次授權的命名規則（`wb-test-*` / `wb-smoke-*`），**不刪除**；
所有 `wb-u-*` 用戶庫與 `wb-auth` 一律不碰。

### 執行結果

- 備份：私有庫 `xieyihong04-creator/wordbook-backups`，commit `34a7227`，
  目錄 `testdb-archive/2026-11-30/`：
  - `wb-smoke.sql.gz`（12,239 bytes）
  - `wb-test-core.sql.gz`（1,568 bytes）
  - `manifest.json`（含各庫列數與 sha256）
- 驗證：三份檔案以 GitHub Contents API 重新下載，sha256 與本地一致；
  兩個 dump 解壓成 SQLite 後 `PRAGMA integrity_check=ok`，並用 `restore_drill.restore_one` 讀出資料。
- 刪除：Turso `DELETE /organizations/xieih/databases/{name}`；
  刪除前再次以白名單校驗（不得為 `wb-u-*`、`wb-auth`、demo 帳號），結果資料庫數 **14 → 12**。
- 剩餘：`wb-auth`、`wb-auth-test`、`wb-it-auth`、9 個 `wb-u-*` 用戶庫（共 12）。
- 線上：`/healthz` 200；`demo_alice_2026`、`demo_bob_2026`、`demo_hant_2026` 登入與進度讀取正常。

## C. Hant 字體再裁剪（採用）

- 方法：把 Noto Serif/Sans TC 可變字型固定成單一字重（襯線 600、無襯線 400）再裁成 woff2；
  TC 缺的 40 字仍由 SC 補充檔提供（`-x`）。
- 結果（gzip 後 woff2）：

| 檔案 | 之前 | 之後 |
|---|---|---|
| `serif-hant.woff2` | 2,025,856 | 1,056,336 |
| `sans-hant.woff2` | 1,484,260 | 777,680 |
| `serif-hant-x.woff2` | 20,032 | 11,388 |
| `sans-hant-x.woff2` | 15,464 | 8,744 |
| **合計** | **3,545,612** | **1,854,148（−47.7%）** |

- 覆蓋：UI 對照表＋詞典抽樣與全集仍為 **0 缺字**（測試通過）；簡中用戶字體不變。
- 線上（commit `6de385a9`）：4 個字體皆 200，`serif-hant` 1,056,336 bytes、`sans-hant` 777,680 bytes；
  瀏覽器實測繁中主介面字體鏈正常、無缺字方塊、Console 無錯誤。
- 取捨：繁體粗體由瀏覽器合成（只影響 zh-Hant），換取首次載入少約 1.7MB。


---

# 網頁效能衝刺（2026-12-01）

## 狀態：完成並上線
- commit `233e890`（主體 `b5af532`）；CI 79：78 passed + 1 skipped。
- Render 服務 `dep-dc7c1oh19sls73dli4sg` live；`/healthz` 200。

## 做了什麼

| 優先 | 內容 |
|---|---|
| P0 | `review.js`：評分 1–4 在同一個事件內立即換卡（不等網路），`/api/answer` 背景依序送出；失敗回滾該詞＋toast；`Z` 立即還原上一張，undo 排在送出鏈尾端；預取 `next` 佇列 2 張（沿挑選順序跳過已評分詞）＋預取下一詞發音；換卡淡出 260→140ms，reduced-motion 直接切換 |
| P0 | `home.js`：localStorage 快取先渲染、背景 revalidate；`api.js` 共用 `fetchHome` 去重；導航列優先用快取；評分後 `patchHomeCounts` 同步計數；登出清快取 |
| P1 | 會話記憶體 LRU（512，切換語言同步更新）；靜態檔記憶體快取＋ETag/304＋gzip；`home` 每用戶 3 秒快取、任何寫入 API 立即失效；`/healthz` 與靜態不碰 Turso；OpenCC 已有 16k LRU |
| P2 | 驗證後跳過遷移（見下） |
| P3 | JS/CSS `public, max-age=0, must-revalidate`＋ETag；字體 `immutable`＋`?v=20261201`（preload 與 CSS URL 一致）；HTML 維持 `no-store`；只有 zh-Hant 才 preload `sans-hant.woff2` |

## 量測（同一個 sandbox 腳本、同一條代理路徑）

| 端點 | 改造前 p50 | 改造後 p50 | 變化 |
|---|---|---|---|
| `/healthz` | 2050 ms | 1188 ms | −42% |
| `/auth/login` | 3067 ms | 3840 ms | 網路波動；登入本身是 argon2＋Turso 寫入，未改 |
| `/api/home` | 1871 ms | 1072 ms | −43% |
| `/js/app.js`（完整） | 1601 ms | 1141 ms | −29%；條件請求可 304 |
| 評分 → 下一張（感知） | 等 answer 回來（約 1–3s） | 同一事件內換卡 | 瀏覽器實測「按 3 立即出現下一張」 |

- 本 sandbox 出口經洛杉磯（`cf-ray ...-LAX`）再回到 Render Singapore，所有外部請求都有約 0.8–1.2 秒的
  跨太平洋／代理底噪，因此 `/healthz` 的絕對值不可能 <300ms；這不是伺服器運算。
- 伺服器端處理時間以本機實測：`/healthz` p50 **0.73ms**、`/js/app.js` p50 **0.86ms**、304 p50 **0.85ms**。
  台灣用戶走 Cloudflare 亞洲節點＋Render Singapore，RTT 預期為 40–60ms 量級。
- `/api/home` p50 1072ms 仍高於 800ms 目標，原因同上（網路底噪約 1 秒）；伺服器端是本地 SQLite＋3 秒快取。
- `Z` 撤銷的卡片還原也是同一個事件內完成；進度數字等 undo 回應回來才校正（實測最終回到原值）。

## P2 同區遷移：驗證後跳過
- Render API 實查：`serviceDetails.region = "singapore"`，服務**已經在新加坡**，不需搬、不需新建服務，750h/月不變。
- Turso API 實查：group `wordbook` primary 為 `aws-ap-northeast-1`（東京）；Turso 免費層可選 `aws-ap-southeast-1`（新加坡）。
- 跳過理由：每個用戶庫的 `db_url` 存在 auth 庫，換 group 需以新名稱重建全部 12 個庫、逐庫 dump/restore、
  更新每個用戶的 `db_url`、輪替 `TURSO_DB_TOKEN` 並改 Render env；舊 group 還需保留 7 天後經用戶同意才可刪。
  相對於樂觀更新已掩蓋的寫入延遲（每次 commit 約省 50–100ms）與首次 Core pull（約省 50ms），
  資料一致性與營運風險不成比例。**未刪任何庫、未改任何 env、未改 URL。**
- 回滾：N/A（沒有執行遷移）。

## P1 嵌入式副本：評估後跳過
- `turso.py` 現行已是「本機 SQLite 讀取、commit 時同步 Turso」，讀取本來就無網路往返；
  libsql 嵌入式副本只替換同步層，不會讓讀取更快，且新增原生依賴與磁碟快取生命週期。
  512MB／0.1CPU 免費層上風險大於收益，維持 Hrana v2 HTTP。

## 回滾
1. 前端＋後端：`git revert 233e890 b5af532` → push → CI 通過後自動重新部署。
2. 快取都在記憶體，重啟即清空；ETag/304 只影響傳輸，不改檔名或資料。
3. 字體 URL 的 `?v=20261201` 可保留；還原 CSS 時 preload 也會一起移除。

---

# 回歸修復：樂觀更新造成「同詞連續重複」（2026-12-01）

## 狀態：已上線
- commit `2fe2dd0`（主體 `5beb669`）；CI **83 passed + 1 skipped**。
- Render 兩個 commit 都已 live；臨時驗證帳號 `perf1_33625`、`perf7_33625` 保留（未刪任何庫）。

## 根因
1. `_pick` 只有第 4 步（提前端出未到點的學習卡）使用 `last`；第 1–3 步完全不排除剛評分的詞。
2. `rate()` 沒有預取時立刻 `next({last})`，此時 answer 還沒落地，伺服器仍把該詞當成到期。
3. 重新進入複習時的 `next()` 沒有 `due_only`，第 4 步會把 1/10 分鐘後的學習卡提前端出 → 重進就循環。

## 修法
- 後端 `api_next` 新增**可選** `exclude=[ids]`（套用到 1–4 步）與 `due_only`（跳過第 4 步）；
  不帶這兩個參數時行為與舊版完全相同，舊客戶端不受影響。
- 前端新增 `js/review-guard.mjs`（純函式，可用 node 測）：
  - `excludeIds`：畫面與佇列中的詞一定排除；只有評分還在飛（pending>0）時才排除整輪已評詞，
    避免把「1 分鐘後合法重現」也壓掉。
  - `needsBarrier`：沒有預取緩衝且有評分在飛 → 顯示「同步中…」，等 answer 落地再取下一張。
  - `acceptNext`：剛評分的、已在佇列的、狀態落後重複的，一律不顯示。
- 預取、fallback、首次進入複習都帶 `due_only` + `exclude`。
- 最後一個到期詞排到 1 分鐘後：DONE 顯示「这个词会在 1 分钟后自动再出现。」
- 評分已成功但拿不到下一張時顯示完成態，不退回該詞讓人重複評分。

## 驗收（實測）
| 場景 | 結果 |
|---|---|
| 臨時 1 詞帳號 `perf1_33625` | 按 1 → DONE「这个词会在 1 分钟后自动再出现。」；回今日再進複習（1 分鐘內）**沒有卡片** |
| 臨時 7 詞帳號 `perf7_33625` | 快速評分 **alpha → bravo → charlie**，三詞互不重複；新詞 7→4、學習中 0→3 |
| `demo_alice_2026` | answer+undo 後 counts／states／streak／retention／locale **逐項相同** |
| undo | 評分 delta→echo 後按 z，回到 delta 並顯示「已撤销上一个」 |
| 常態換卡 | 有預取緩衝時仍即時換卡；緩衝用完才顯示「同步中…」等 answer |

## 測試
- `tests/test_round.py`：1 詞不重複、7 詞一輪各一次、學習步驟到點重現、舊客戶端兼容。
- `tests/js/review_guard.test.mjs`（node --test，內含 1.5 秒延遲模擬）：1 詞、7 詞、合法重現。
- `tests/test_review_guard.py`：CI 內用 node 跑上述測試（環境沒有 node 時 skip）。

## 回滾
`git revert 2fe2dd0 5beb669` → push → CI 通過後自動重新部署。後端新參數是選項，回滾前端即可恢復舊行為。

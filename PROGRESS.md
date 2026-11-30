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

# PROGRESS

## 目前狀態
- P0 偵察：完成
- P1 多用戶後端：完成（本機實測通過）
- P2 持久化：完成（Turso 同步層，本機重啟存活實測通過）
- P3 部署：**受阻，等待用戶決策**
- P4 CI / 備份：程式與 workflow 設計完成，待部署後接上
- P5 驗收 / DELIVERY.md：待部署

## 已完成（可重現）
- 基線：上游 v1.1.6，Python 3.12，`pytest` 39 passed；新增測試後離線 44 passed。
- 新增 `shici/turso.py`：Turso Hrana v2 HTTP 同步層，Core 仍使用 sqlite3；
  開啟時拉遠端快照、`commit()` 時於遠端事務提交，失敗即拋錯不假成功。
  本地 `--browser` / 桌面模式完全不變。
- 新增 `shici/accounts.py`：argon2id 密碼、伺服器端會話（cookie 只存隨機 token）、登入限速、
  每用戶自動建立 Turso 資料庫。
- 新增 `shici/webserver.py`、`web_server.py`：cookie 認證、每用戶 Core LRU、字體/上傳隔離與配額、
  生產環境不回傳 traceback、`/healthz`。
- 前端新增登入/註冊頁、401 自動導向、設定頁登出；`/api/speak` 瀏覽器發音沿用。
- 測試：`tests/test_auth_unit.py`（離線）、`tests/test_web_integration.py`（Turso 實測：
  兩帳號隔離、重啟後進度與會話仍存在、發音回傳 MP3）。
- Dockerfile / requirements-web.txt 完成。

## 阻塞原因（2026-11-30 實測）
Hugging Face 已變更免費層政策。從 GitHub Actions 實際呼叫建立 Space API 得到：

```
HTTP 402
{"error":"Static Spaces are free for everyone, but hosting Gradio and Docker Spaces
on free cpu-basic requires a PRO subscription. Subscribe at https://huggingface.co/pro"}
```

因此「HF Spaces Docker + $0 + 不綁卡」已不可行（Static Space 仍免費，但無法執行本專案的 Python 後端）。
全程未輸入任何支付資訊、未升級方案、未綁卡。

## 待決策
見對話中的託管方案選項（Render 免費層 / HF PRO / 自架 + Tunnel / 暫緩部署）。

#!/usr/bin/env python3
"""多用戶 Web 版入口（Hugging Face Spaces / Docker）。

    TURSO_ORG=... TURSO_API_TOKEN=... TURSO_DB_TOKEN=... python web_server.py

桌面模式與本機 `python run.py --browser` 完全不受影響，仍走 shici/__main__.py。
"""
from __future__ import annotations

import logging
import os
import signal
import sys
import time
from pathlib import Path

from shici.accounts import AccountStore
from shici.turso import TursoAdmin
from shici.webserver import WebServer

AUTH_DB = "wb-auth"


def main() -> int:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
    org = os.environ.get("TURSO_ORG", "").strip()
    api_token = os.environ.get("TURSO_API_TOKEN", "").strip()
    db_token = os.environ.get("TURSO_DB_TOKEN", "").strip()
    group = os.environ.get("TURSO_GROUP", "wordbook").strip() or "wordbook"
    data = Path(os.environ.get("DATA_DIR", "/tmp/wordbook"))
    port = int(os.environ.get("PORT", "7860"))
    secure = os.environ.get("COOKIE_SECURE", "1") != "0"

    missing = [k for k, v in (("TURSO_ORG", org), ("TURSO_API_TOKEN", api_token), ("TURSO_DB_TOKEN", db_token)) if not v]
    if missing:
        print("缺少環境變數：" + ", ".join(missing), file=sys.stderr)
        return 2

    admin = TursoAdmin(api_token, org, group)
    auth_url = admin.ensure_database(AUTH_DB)
    accounts = AccountStore(data / "accounts", auth_url, db_token, admin)
    server = WebServer(accounts, data, port=port, db_token=db_token, cookie_secure=secure)

    def _stop(*_):
        logging.getLogger("shici.web").info("收到停止訊號，正在關閉並同步資料…")
        try:
            server.stop()
        finally:
            accounts.close()
        sys.exit(0)

    signal.signal(signal.SIGTERM, _stop)
    signal.signal(signal.SIGINT, _stop)

    server.start()
    print(f"小梦的词书 Web 版已啟動：http://0.0.0.0:{server.port}（資料目錄 {data}）", flush=True)
    while True:
        time.sleep(3600)


if __name__ == "__main__":
    sys.exit(main())

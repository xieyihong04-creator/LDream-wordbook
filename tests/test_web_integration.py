"""多用戶整合測試：需要 Turso 憑證（TURSO_API_TOKEN / TURSO_DB_TOKEN / TURSO_ORG）。

在 GitHub Actions 會帶 secrets 執行；本機沒有憑證時自動跳過，不影響原有測試。
"""
import base64
import http.cookiejar
import json
import os
import tempfile
import urllib.error
import urllib.request
import uuid
from pathlib import Path

import pytest

from shici.accounts import AccountStore
from shici.turso import TursoAdmin

pytestmark = pytest.mark.integration

ORG = os.environ.get("TURSO_ORG", "")
API_TOKEN = os.environ.get("TURSO_API_TOKEN", "")
DB_TOKEN = os.environ.get("TURSO_DB_TOKEN", "")
GROUP = os.environ.get("TURSO_GROUP", "wordbook")
PASSWORD = "Test-pass-12345"


def _cfg():
    if not (ORG and API_TOKEN and DB_TOKEN):
        pytest.skip("沒有 Turso 憑證，跳過整合測試")
    return TursoAdmin(API_TOKEN, ORG, GROUP)


class Site:
    def __init__(self, root):
        self.root = Path(root)
        self.admin = _cfg()
        self.auth_url = self.admin.ensure_database("wb-it-auth")
        self.accounts = None
        self.server = None
        self.start()

    def start(self):
        from shici.webserver import WebServer
        self.accounts = AccountStore(self.root / "accounts", self.auth_url, DB_TOKEN, self.admin)
        self.server = WebServer(self.accounts, self.root / "data", port=0, db_token=DB_TOKEN,
                                cookie_secure=False)
        self.server.start()
        self.base = f"http://127.0.0.1:{self.server.port}"

    def stop(self):
        self.server.stop()
        self.accounts.close()

    def client(self):
        jar = http.cookiejar.CookieJar()
        return urllib.request.build_opener(urllib.request.HTTPCookieProcessor(jar))

    def post(self, op, path, body):
        req = urllib.request.Request(self.base + path, data=json.dumps(body).encode(),
                                     headers={"Content-Type": "application/json"})
        try:
            with op.open(req, timeout=180) as r:
                return r.status, json.loads(r.read())
        except urllib.error.HTTPError as e:
            return e.code, json.loads(e.read() or b"{}")


def ensure_user(site, op, username):
    status, data = site.post(op, "/auth/register", {"username": username, "password": PASSWORD})
    if status != 200:
        status, data = site.post(op, "/auth/login", {"username": username, "password": PASSWORD})
    assert status == 200 and data["ok"], data


def terms(site, op):
    status, data = site.post(op, "/api/items", {})
    assert status == 200 and data["ok"], data
    return {x["term"] for x in data["data"]["items"]}


def test_isolation_persistence_and_speech():
    root = tempfile.mkdtemp()
    site = Site(root)
    try:
        a, b = site.client(), site.client()
        ensure_user(site, a, "ci_alice")
        ensure_user(site, b, "ci_bob")

        tag = uuid.uuid4().hex[:8]
        ta, tb = f"alpha-{tag}", f"bravo-{tag}"
        assert site.post(a, "/api/add_word", {"term": ta, "definition": "A"})[1]["ok"]
        assert site.post(b, "/api/add_word", {"term": tb, "definition": "B"})[1]["ok"]

        # A 看不到 B 的詞，B 也看不到 A 的詞（所有 API 都只作用在 session 對應的庫）
        assert ta in terms(site, a) and tb not in terms(site, a)
        assert tb in terms(site, b) and ta not in terms(site, b)

        # 未登入不能讀任何資料
        anon = urllib.request.build_opener()
        assert site.post(anon, "/api/items", {})[0] == 401

        # 瀏覽器發音：內置語音包直接回 base64 MP3
        status, sp = site.post(a, "/api/speak", {"text": "hello", "lang": "en", "web": True})
        assert status == 200 and sp["ok"]
        assert sp["data"]["audio"] and len(base64.b64decode(sp["data"]["audio"])) > 400

        # 重啟：新的帳號庫與 Core，全部從 Turso 拉回；cookie 會話也仍然有效
        site.stop()
        site.start()
        assert ta in terms(site, a) and tb not in terms(site, a)
        assert tb in terms(site, b) and ta not in terms(site, b)
        me = site.post(a, "/api/bootstrap", {})[1]["data"]
        assert me.get("web") is True and me.get("username") == "ci_alice"
    finally:
        site.stop()

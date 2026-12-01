"""效能衝刺：靜態快取、首頁快取與會話快取的行為測試。"""
from __future__ import annotations

import gzip
import json
import urllib.error
import urllib.request
from pathlib import Path

from shici.accounts import AccountStore
from shici.webserver import WebServer

ROOT = Path(__file__).resolve().parents[1]
WEB = ROOT / "shici" / "web"


class StubAdmin:
    def ensure_database(self, name):
        return f"https://stub.invalid/{name}"


def _serve(tmp_path):
    s = AccountStore(tmp_path / "accounts", None, None, StubAdmin())
    r = s.register("perf_user", "password-123")
    s.db.execute("UPDATE users SET db_url='' WHERE id=?", (r["user"]["id"],))
    s.db.commit()
    srv = WebServer(s, tmp_path / "data", port=0, db_token="x", cookie_secure=False)
    srv.start()
    return s, srv, r["token"]


def _get(url: str, headers: dict | None = None) -> tuple[int, bytes, dict]:
    req = urllib.request.Request(url, headers=headers or {})
    try:
        with urllib.request.urlopen(req) as r:
            return r.status, r.read(), dict(r.headers)
    except urllib.error.HTTPError as e:
        return e.code, e.read(), dict(e.headers)


def _post(url: str, payload: dict, token: str) -> tuple[int, dict]:
    req = urllib.request.Request(url, data=json.dumps(payload).encode(), headers={
        "Content-Type": "application/json", "Cookie": f"wb_session={token}"})
    with urllib.request.urlopen(req) as r:
        return r.status, json.loads(r.read())


def test_static_js_etag_and_304(tmp_path):
    s, srv, _ = _serve(tmp_path)
    try:
        url = f"http://127.0.0.1:{srv.port}/js/app.js"
        code, body, head = _get(url)
        assert code == 200
        assert "must-revalidate" in head.get("Cache-Control", "")
        etag = head.get("ETag")
        assert etag and body
        # 帶上 ETag 再請求：伺服器只回 304，不會重新傳檔案內容
        code2, body2, head2 = _get(url, {"If-None-Match": etag})
        assert code2 == 304
        assert body2 == b""
        assert head2.get("ETag") == etag
        # 反向代理（Cloudflare）可能把 ETag 改寫成 W/"..."：弱驗證器也要能命中 304
        code3, body3, _ = _get(url, {"If-None-Match": "W/" + etag})
        assert code3 == 304 and body3 == b""
    finally:
        srv.stop()
        s.close()


def test_static_js_gzip(tmp_path):
    s, srv, _ = _serve(tmp_path)
    try:
        code, body, head = _get(f"http://127.0.0.1:{srv.port}/js/app.js",
                                {"Accept-Encoding": "gzip"})
        assert code == 200
        assert head.get("Content-Encoding") == "gzip"
        assert gzip.decompress(body) == (WEB / "js" / "app.js").read_bytes()
    finally:
        srv.stop()
        s.close()


def test_fonts_are_immutable(tmp_path):
    s, srv, _ = _serve(tmp_path)
    try:
        code, body, head = _get(f"http://127.0.0.1:{srv.port}/fonts/sans-hant.woff2?v=20261201")
        assert code == 200 and body
        cache = head.get("Cache-Control", "")
        assert "immutable" in cache and "max-age=31536000" in cache
    finally:
        srv.stop()
        s.close()


def test_hant_font_preload_only_for_hant(tmp_path):
    s, srv, _ = _serve(tmp_path)
    try:
        base = f"http://127.0.0.1:{srv.port}/"
        _, hant, _ = _get(base, {"Accept-Language": "zh-TW"})
        _, hans, _ = _get(base, {"Accept-Language": "zh-CN"})
        marker = b'rel="preload" href="fonts/sans-hant.woff2?v=20261201"'
        assert marker in hant
        assert marker not in hans
        # HTML 仍然不能快取（語言是依請求注入的）
        _, _, head = _get(base, {"Accept-Language": "zh-TW"})
        assert head.get("Cache-Control") == "no-store"
    finally:
        srv.stop()
        s.close()


def test_session_cache_survives_and_tracks_locale(tmp_path):
    s = AccountStore(tmp_path / "accounts", None, None, StubAdmin())
    try:
        r = s.register("cache_user", "password-123")
        token, uid = r["token"], r["user"]["id"]
        assert s.user_for_token(token)["locale"] == ""
        # 快取建立後直接改資料庫（繞過 set_locale），仍然回傳快取中的使用者
        s.db.execute("UPDATE users SET locale='zh-Hant' WHERE id=?", (uid,))
        s.db.commit()
        assert s.user_for_token(token)["locale"] == ""
        # 正常切換語言會同步更新快取，下一個請求立即生效
        s.set_locale(uid, "zh-Hant")
        assert s.user_for_token(token)["locale"] == "zh-Hant"
        # 登出會清掉快取，舊 token 不能再驗證
        s.logout(token)
        assert s.user_for_token(token) is None
    finally:
        s.close()


class _FakeCore:
    def __init__(self, home):
        self.home = home
        self.calls: list[str] = []
        self.n = 0

    def call(self, name, params):
        self.calls.append(name)
        if name == "home":
            self.n += 1
            return dict(self.home, counts=dict(self.home["counts"], done=self.n))
        return {}


def test_home_cache_reused_and_invalidated(tmp_path):
    s, srv, token = _serve(tmp_path)
    fake = _FakeCore({"counts": {"new": 1, "learning": 0, "review": 2, "done": 0, "total": 3},
                      "streak": 1, "today": {}, "states": {}, "retention": {"rate": None},
                      "forecast": [], "next_due": None, "now": 0, "has_items": True})
    srv.pool.get = lambda user: fake
    try:
        base = f"http://127.0.0.1:{srv.port}"
        _, a = _post(base + "/api/home", {}, token)
        _, b = _post(base + "/api/home", {}, token)
        assert a["data"]["counts"] == b["data"]["counts"]  # 第二次走快取，內容一致
        assert fake.calls.count("home") == 1
        # 任何寫入 API 都會讓首頁快取失效
        _post(base + "/api/item_update", {"id": 123456, "note": "x"}, token)
        _, c = _post(base + "/api/home", {}, token)
        assert fake.calls.count("home") == 2
        assert c["data"]["counts"]["done"] == 2  # 重新查詢，拿到最新內容
    finally:
        srv.stop()
        s.close()

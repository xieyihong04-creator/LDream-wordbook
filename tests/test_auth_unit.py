"""帳號與會話的離線單元測試（不需要網路）。"""
import json
import urllib.error
import urllib.request

import pytest

from shici.accounts import AccountStore, AuthError
from shici.webserver import WebServer


class StubAdmin:
    def ensure_database(self, name):
        return f"https://stub.invalid/{name}"


def store(tmp_path):
    return AccountStore(tmp_path / "accounts", None, None, StubAdmin())


def test_register_login_session_and_logout(tmp_path):
    s = store(tmp_path)
    r = s.register("alice_1", "password-123")
    assert r["user"]["username"] == "alice_1"
    assert s.user_for_token(r["token"])["username"] == "alice_1"

    r2 = s.login("alice_1", "password-123")
    assert s.user_for_token(r2["token"])["username"] == "alice_1"
    s.logout(r2["token"])
    assert s.user_for_token(r2["token"]) is None
    assert s.user_for_token(r["token"]) is not None
    s.close()


def test_register_validation_and_duplicate(tmp_path):
    s = store(tmp_path)
    for bad in ("ab", "a" * 33, "bad name", "bad/name", ""):
        with pytest.raises(AuthError):
            s.register(bad, "password-123")
    for bad in ("short", "x" * 129):
        with pytest.raises(AuthError):
            s.register("bob_1", bad)
    with pytest.raises(AuthError):
        s.register("bob_1", "bob_1")
    s.register("bob_1", "password-123")
    with pytest.raises(AuthError) as e:
        s.register("BOB_1", "password-456")
    assert e.value.status == 409
    s.close()


def test_wrong_password_and_rate_limit(tmp_path):
    s = store(tmp_path)
    s.register("carol_1", "password-123")
    for _ in range(5):
        with pytest.raises(AuthError) as e:
            s.login("carol_1", "wrong-password")
        assert e.value.status == 401
    with pytest.raises(AuthError) as e:
        s.login("carol_1", "wrong-password")
    assert e.value.status == 429
    with pytest.raises(AuthError) as e:
        s.login("carol_1", "password-123")
    assert e.value.status == 429
    s.close()


def test_cookie_flags(tmp_path):
    s = store(tmp_path)
    srv = WebServer(s, tmp_path / "data", port=0, db_token="x", cookie_secure=True)
    srv.start()
    try:
        req = urllib.request.Request(
            f"http://127.0.0.1:{srv.port}/auth/register",
            data=json.dumps({"username": "dave_1", "password": "password-123"}).encode(),
            headers={"Content-Type": "application/json"})
        with urllib.request.urlopen(req) as r:
            cookie = r.headers.get("Set-Cookie") or ""
            body = json.loads(r.read())
        assert body["ok"] is True
        assert "HttpOnly" in cookie and "SameSite=Lax" in cookie and "Secure" in cookie
    finally:
        srv.stop()
        s.close()


def test_api_requires_session(tmp_path):
    s = store(tmp_path)
    srv = WebServer(s, tmp_path / "data", port=0, db_token="x", cookie_secure=False)
    srv.start()
    try:
        req = urllib.request.Request(f"http://127.0.0.1:{srv.port}/api/items",
                                     data=b"{}", headers={"Content-Type": "application/json"})
        with pytest.raises(urllib.error.HTTPError) as e:
            urllib.request.urlopen(req)
        assert e.value.code == 401
        with urllib.request.urlopen(f"http://127.0.0.1:{srv.port}/healthz") as r:
            assert json.loads(r.read())["ok"] is True
    finally:
        srv.stop()
        s.close()

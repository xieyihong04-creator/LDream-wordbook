"""帳號、會話與每用戶 Turso 資料庫的建立。"""
from __future__ import annotations

import hashlib
import re
import secrets
import sqlite3
import threading
import time
import uuid
from collections import OrderedDict
from pathlib import Path

from argon2 import PasswordHasher
from argon2.exceptions import InvalidHashError, VerificationError, VerifyMismatchError

from .turso import TursoAdmin, connect as connect_db

SCHEMA = """
CREATE TABLE IF NOT EXISTS users(
    id TEXT PRIMARY KEY,
    username TEXT NOT NULL UNIQUE COLLATE NOCASE,
    pw TEXT NOT NULL,
    created INTEGER NOT NULL,
    db_name TEXT NOT NULL,
    db_url TEXT NOT NULL,
    locale TEXT NOT NULL DEFAULT 'zh-Hans'
);
CREATE TABLE IF NOT EXISTS sessions(
    token_hash TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    created INTEGER NOT NULL,
    expires INTEGER NOT NULL,
    ip TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_sessions_exp ON sessions(expires);
"""

USERNAME_RE = re.compile(r"^[A-Za-z0-9_-]{3,32}$")
SESSION_TTL = 30 * 86400
FAIL_WINDOW = 15 * 60
FAIL_LIMIT = 5
_DUMMY_HASH = None


class AuthError(Exception):
    def __init__(self, message: str, status: int = 400):
        super().__init__(message)
        self.message = message
        self.status = status


class AccountStore:
    def __init__(self, data_dir: Path | str, remote_url: str | None = None, remote_token: str | None = None,
                 admin: TursoAdmin | None = None):
        self.dir = Path(data_dir)
        self.dir.mkdir(parents=True, exist_ok=True)
        self.admin = admin
        self.db = connect_db(self.dir / "auth.db", remote_url, remote_token)
        self.db.row_factory = sqlite3.Row
        self.db.executescript(SCHEMA)
        # 舊帳號庫升級：既有用戶維持簡中（欄位預設值），新註冊的用戶寫入 ''（跟隨瀏覽器）
        if "locale" not in {r[1] for r in self.db.execute("PRAGMA table_info(users)")}:
            self.db.execute("ALTER TABLE users ADD COLUMN locale TEXT NOT NULL DEFAULT 'zh-Hans'")
        self.db.commit()
        self.lock = threading.RLock()
        self.hasher = PasswordHasher()
        self._fails: dict[str, list[float]] = {}
        # 會話快取：每次 API 都查一次本地 SQLite 不划算，熱會話留在記憶體（上限 512，淘汰最舊）
        self._tok_cache: OrderedDict[str, tuple[dict, int]] = OrderedDict()
        global _DUMMY_HASH
        if _DUMMY_HASH is None:
            _DUMMY_HASH = self.hasher.hash("not-a-real-password")

    # ------------------------------------------------------------ 註冊 / 登入
    def register(self, username: str, password: str, ip: str = "") -> dict:
        username = (username or "").strip()
        if not USERNAME_RE.match(username):
            raise AuthError("用户名需为 3~32 个英文字母、数字、下划线或连字符")
        if not (8 <= len(password or "") <= 128):
            raise AuthError("密码长度需为 8~128 个字符")
        if password.lower() == username.lower():
            raise AuthError("密码不能和用户名相同")
        with self.lock:
            if self.db.execute("SELECT 1 FROM users WHERE username=?", (username,)).fetchone():
                raise AuthError("这个用户名已经被使用了", 409)
        uid = uuid.uuid4().hex
        db_name = "wb-u-" + uid[:12]
        if not self.admin:
            raise AuthError("服务器尚未设置数据库服务", 503)
        db_url = self.admin.ensure_database(db_name)  # 先建庫；失敗就不會留下帳號
        pw = self.hasher.hash(password)
        now = int(time.time())
        with self.lock:
            try:
                self.db.execute(
                    "INSERT INTO users(id, username, pw, created, db_name, db_url, locale) VALUES(?,?,?,?,?,?,?)",
                    (uid, username, pw, now, db_name, db_url, ""))  # '' = 跟隨瀏覽器
                self.db.commit()
            except sqlite3.IntegrityError:
                self.db.rollback()
                raise AuthError("这个用户名已经被使用了", 409) from None
            user = self.db.execute("SELECT * FROM users WHERE id=?", (uid,)).fetchone()
        token = self._new_session(user, ip)
        return {"user": _public(user), "token": token}

    def login(self, username: str, password: str, ip: str = "") -> dict:
        username = (username or "").strip()
        key = f"{username.lower()}|{ip}"
        self._check_limit(key)
        with self.lock:
            user = self.db.execute("SELECT * FROM users WHERE username=?", (username,)).fetchone()
        if not user:
            try:
                self.hasher.verify(_DUMMY_HASH, password or "")
            except (VerifyMismatchError, VerificationError, InvalidHashError):
                pass
            self._fail(key)
            raise AuthError("用户名或密码不正确", 401)
        try:
            self.hasher.verify(user["pw"], password or "")
        except (VerifyMismatchError, VerificationError, InvalidHashError):
            self._fail(key)
            raise AuthError("用户名或密码不正确", 401)
        if self.hasher.check_needs_rehash(user["pw"]):
            with self.lock:
                self.db.execute("UPDATE users SET pw=? WHERE id=?", (self.hasher.hash(password), user["id"]))
                self.db.commit()
        token = self._new_session(user, ip)
        return {"user": _public(user), "token": token}

    def user_for_token(self, token: str | None) -> dict | None:
        if not token:
            return None
        h = hashlib.sha256(token.encode("utf-8")).hexdigest()
        now = int(time.time())
        with self.lock:
            hit = self._tok_cache.get(h)
            if hit:
                user, expires = hit
                if expires >= now:
                    self._tok_cache.move_to_end(h)
                    return user
                self._tok_cache.pop(h, None)
            row = self.db.execute(
                "SELECT u.*, s.expires FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=?",
                (h,)).fetchone()
            if not row:
                return None
            if int(row["expires"]) < now:
                self.db.execute("DELETE FROM sessions WHERE token_hash=?", (h,))
                self.db.commit()
                return None
            user = _public(row)
            self._tok_cache[h] = (user, int(row["expires"]))
            if len(self._tok_cache) > 512:
                self._tok_cache.popitem(last=False)
            return user

    def logout(self, token: str | None) -> None:
        if not token:
            return
        h = hashlib.sha256(token.encode("utf-8")).hexdigest()
        with self.lock:
            self._tok_cache.pop(h, None)
            self.db.execute("DELETE FROM sessions WHERE token_hash=?", (h,))
            self.db.commit()

    def user_by_id(self, uid: str) -> dict | None:
        with self.lock:
            row = self.db.execute("SELECT * FROM users WHERE id=?", (uid,)).fetchone()
        return _public(row) if row else None

    def set_locale(self, uid: str, value: str) -> None:
        """儲存介面語言：'' 跟隨瀏覽器 / zh-Hans / zh-Hant。"""
        value = value or ""
        with self.lock:
            self.db.execute("UPDATE users SET locale=? WHERE id=?", (value, uid))
            self.db.commit()
            # 會話快取裡的使用者也要同步，否則切換語言後下一個請求還是舊語言
            for h, (user, expires) in list(self._tok_cache.items()):
                if user["id"] == uid:
                    self._tok_cache[h] = (dict(user, locale=value), expires)

    # ------------------------------------------------------------ 內部
    def _new_session(self, user, ip: str) -> str:
        token = secrets.token_urlsafe(32)
        now = int(time.time())
        with self.lock:
            self.db.execute("DELETE FROM sessions WHERE expires<?", (now,))
            self.db.execute(
                "INSERT INTO sessions(token_hash, user_id, created, expires, ip) VALUES(?,?,?,?,?)",
                (hashlib.sha256(token.encode("utf-8")).hexdigest(), user["id"], now, now + SESSION_TTL, ip[:64]))
            self.db.commit()
        return token

    def _check_limit(self, key: str) -> None:
        now = time.time()
        with self.lock:
            fails = [t for t in self._fails.get(key, []) if now - t < FAIL_WINDOW]
            self._fails[key] = fails
            if len(fails) >= FAIL_LIMIT:
                raise AuthError("尝试次数过多，请 15 分钟后再试", 429)

    def _fail(self, key: str) -> None:
        with self.lock:
            self._fails.setdefault(key, []).append(time.time())

    def close(self) -> None:
        self.db.close()


def _public(row) -> dict:
    return {"id": row["id"], "username": row["username"], "created": row["created"],
            "db_name": row["db_name"], "db_url": row["db_url"],
            "locale": row["locale"] if "locale" in row.keys() else "zh-Hans"}

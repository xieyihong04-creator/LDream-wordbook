"""Turso（libSQL）远端同步：讓 core.py 繼續用 sqlite3，只在提交時把改動同步到雲端。

設計：
- 本機仍是一個普通 SQLite 檔案，讀取全部走本機，延遲與桌面版相同。
- 開啟時從 Turso 拉一份完整快照（一次 HTTP pipeline，所有表一起查）。
- 寫入先在本地執行；`commit()` 時用一個遠端事務（baton）提交同一批 SQL，
  遠端成功後才提交本地。任何一步失敗都會讓本次 API 呼叫失敗，不會假裝成功。
- 本地 `--browser`／桌面模式不傳 url，就完全是原本的 sqlite3，行為不變。

之所以不用 libsql 嵌入式副本：此執行環境只能經 HTTP 代理出網，libsql 的 Rust
網路層會直連 Turso 而被阻擋；改用 Turso 官方的 Hrana v2 HTTP pipeline，兩端
（本機測試與 HF Space）走完全相同的程式路徑，避免「本地測一套、線上跑另一套」。
"""
from __future__ import annotations

import base64
import json
import os
import re
import sqlite3
import tempfile
import threading
import urllib.error
import urllib.request
from pathlib import Path

WRITE_RE = re.compile(r"^\s*(INSERT|UPDATE|DELETE|REPLACE|CREATE|ALTER|DROP|VACUUM)\b", re.I)


def _is_write(sql: str) -> bool:
    """判斷是否寫入語句（忽略開頭的 -- 註解行）。"""
    s = sql.lstrip()
    while s.startswith("--"):
        nl = s.find("\n")
        if nl < 0:
            return False
        s = s[nl + 1:].lstrip()
    return bool(WRITE_RE.match(s))


class RemoteError(RuntimeError):
    """Turso 連線或 SQL 執行失敗。"""


def _encode(value):
    if value is None:
        return {"type": "null"}
    if isinstance(value, bool):
        return {"type": "integer", "value": "1" if value else "0"}
    if isinstance(value, int):
        return {"type": "integer", "value": str(value)}
    if isinstance(value, float):
        return {"type": "float", "value": value}
    if isinstance(value, (bytes, bytearray, memoryview)):
        return {"type": "blob", "base64": base64.b64encode(bytes(value)).decode("ascii")}
    return {"type": "text", "value": str(value)}


def _decode(cell):
    kind = cell.get("type")
    if kind == "null":
        return None
    if kind == "integer":
        return int(cell["value"])
    if kind == "float":
        return float(cell["value"])
    if kind == "blob":
        return base64.b64decode(cell.get("base64") or "")
    return cell.get("value")


def _stmt(sql: str, params=()) -> dict:
    return {"type": "execute", "stmt": {"sql": sql, "args": [_encode(p) for p in params]}}


def _split_script(script: str) -> list[str]:
    """把 executescript 的內容拆成單條 SQL（保留完整語句，忽略只有註解的空段）。"""
    out, buf = [], ""
    for line in script.splitlines(keepends=True):
        buf += line
        if sqlite3.complete_statement(buf):
            stmt = buf.strip()
            if stmt:
                out.append(stmt)
            buf = ""
    if buf.strip():
        out.append(buf.strip())
    return out


class TursoDB:
    """Turso Hrana v2 HTTP 連線（同步版）。"""

    def __init__(self, url: str, token: str, timeout: float = 30.0):
        base = url.rstrip("/")
        if base.startswith("libsql://"):
            base = "https://" + base[len("libsql://"):]
        self.endpoint = base + "/v2/pipeline"
        self.token = token
        self.timeout = timeout

    def _post(self, requests: list[dict], baton: str | None = None) -> dict:
        body = {"requests": requests}
        if baton:
            body["baton"] = baton
        data = json.dumps(body, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        req = urllib.request.Request(self.endpoint, data=data, headers={
            "Authorization": "Bearer " + self.token,
            "Content-Type": "application/json",
            "User-Agent": "LDream-wordbook-web/1.0",
        })
        try:
            with urllib.request.urlopen(req, timeout=self.timeout) as r:
                return json.loads(r.read() or b"{}")
        except urllib.error.HTTPError as e:
            detail = e.read()[:400].decode("utf-8", "replace")
            raise RemoteError(f"Turso HTTP {e.code}: {detail}") from None
        except Exception as e:  # 網路中斷、代理錯誤、逾時
            raise RemoteError(f"Turso 連線失敗: {type(e).__name__}: {e}") from None

    @staticmethod
    def _check(res: dict) -> None:
        for i, item in enumerate(res.get("results") or []):
            if item.get("type") != "ok":
                msg = (item.get("error") or {}).get("message") or "unknown error"
                raise RemoteError(f"Turso SQL 失敗（第 {i + 1} 條）: {msg}")

    def transaction(self, statements: list[tuple[str, tuple]], chunk: int = 1200) -> None:
        """在一個遠端事務中執行一批寫入；任何錯誤都回滾並拋出。"""
        if not statements:
            return
        first = statements[:chunk]
        baton = None
        res = self._post([_stmt("BEGIN")] + [_stmt(s, p) for s, p in first])
        try:
            self._check(res)
            baton = res.get("baton")
            if not baton:
                raise RemoteError("Turso 未回傳交易 baton")
            for i in range(chunk, len(statements), chunk):
                res = self._post([_stmt(s, p) for s, p in statements[i:i + chunk]], baton)
                self._check(res)
                baton = res.get("baton") or baton
            res = self._post([_stmt("COMMIT")], baton)
            self._check(res)
        except Exception:
            if baton:
                try:
                    self._post([_stmt("ROLLBACK")], baton)
                except Exception:
                    pass
            raise

    def query(self, sql: str, params=()) -> tuple[list[str], list[list]]:
        res = self._post([_stmt(sql, params)])
        self._check(res)
        result = res["results"][0]["response"]["result"]
        cols = [c["name"] for c in result.get("cols") or []]
        rows = [[_decode(c) for c in row] for row in result.get("rows") or []]
        return cols, rows

    def query_many(self, statements: list[tuple[str, tuple]]) -> list[tuple[list[str], list[list]]]:
        """一次 HTTP 請求取回多個查詢結果（用於拉快照）。"""
        res = self._post([_stmt(s, p) for s, p in statements])
        self._check(res)
        out = []
        for item in res.get("results") or []:
            result = item["response"]["result"]
            cols = [c["name"] for c in result.get("cols") or []]
            rows = [[_decode(c) for c in row] for row in result.get("rows") or []]
            out.append((cols, rows))
        return out

    def pull(self, path: Path) -> None:
        """從遠端拉一份完整快照，原子地替換本地檔案。"""
        path = Path(path)
        path.parent.mkdir(parents=True, exist_ok=True)
        _, schema = self.query(
            "SELECT type, name, sql FROM sqlite_master "
            "WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%' "
            "ORDER BY CASE type WHEN 'table' THEN 0 ELSE 1 END")
        tables = [name for typ, name, _sql in schema if typ == "table"]
        selects = [(f'SELECT * FROM "{_qi(name)}"', ()) for name in tables]
        data = self.query_many(selects) if selects else []

        fd, tmp_name = tempfile.mkstemp(prefix=path.name + ".", suffix=".tmp", dir=str(path.parent))
        os.close(fd)
        tmp = Path(tmp_name)
        try:
            con = sqlite3.connect(tmp)
            try:
                for typ, name, sql in schema:
                    if typ in ("table", "index"):
                        con.execute(sql)
                for (cols, rows), name in zip(data, tables):
                    if not rows:
                        continue
                    marks = ",".join("?" * len(cols))
                    con.executemany(f'INSERT INTO "{_qi(name)}" VALUES({marks})', rows)
                con.commit()
            finally:
                con.close()
            os.replace(tmp, path)
        finally:
            tmp.unlink(missing_ok=True)


def _qi(name: str) -> str:
    return name.replace('"', '""')


class SyncedDB:
    """sqlite3 連線的薄包裝：讀本地，commit 時同步到 Turso。"""

    def __init__(self, path: Path, remote: TursoDB):
        self._conn = sqlite3.connect(str(path), check_same_thread=False)
        self._remote = remote
        self._buf: list[tuple[str, tuple]] = []
        self._lock = threading.RLock()

    # --- sqlite3.Connection 相容介面 ---
    @property
    def row_factory(self):
        return self._conn.row_factory

    @row_factory.setter
    def row_factory(self, value):
        self._conn.row_factory = value

    def execute(self, sql: str, params=()):
        with self._lock:
            cur = self._conn.execute(sql, params)
            if _is_write(sql):
                self._buf.append((sql, tuple(params)))
            return cur

    def executemany(self, sql: str, seq):
        with self._lock:
            rows = list(seq)
            cur = self._conn.executemany(sql, rows)
            if _is_write(sql):
                self._buf.extend((sql, tuple(p)) for p in rows)
            return cur

    def executescript(self, script: str):
        with self._lock:
            self._conn.executescript(script)
            for stmt in _split_script(script):
                if _is_write(stmt):
                    self._buf.append((stmt, ()))

    def commit(self) -> None:
        with self._lock:
            if self._buf:
                self._remote.transaction(self._buf)
                self._buf.clear()
            self._conn.commit()

    def rollback(self) -> None:
        with self._lock:
            self._buf.clear()
            self._conn.rollback()

    def close(self) -> None:
        with self._lock:
            try:
                self.commit()
            finally:
                self._conn.close()

    def backup(self, dst) -> None:
        with self._lock:
            self._conn.backup(dst)

    def __getattr__(self, name):
        return getattr(self._conn, name)

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        self.close()


def connect(path: Path, url: str | None = None, token: str | None = None):
    """有 url 時回傳同步連線；否則就是原本的 sqlite3（桌面／單機模式）。"""
    if not url:
        return sqlite3.connect(str(path), check_same_thread=False)
    if not token:
        raise RemoteError("缺少 Turso 連線憑證")
    remote = TursoDB(url, token)
    remote.pull(Path(path))
    return SyncedDB(Path(path), remote)


class TursoAdmin:
    """Turso Platform API：建庫、列出資料庫、產生群組 token（部署／備份用）。"""

    API = "https://api.turso.tech/v1"

    def __init__(self, api_token: str, org: str, group: str = "wordbook", timeout: float = 60.0):
        self.token = api_token
        self.org = org
        self.group = group
        self.timeout = timeout

    def _call(self, method: str, path: str, body: dict | None = None) -> dict:
        data = json.dumps(body).encode("utf-8") if body is not None else None
        req = urllib.request.Request(self.API + path, method=method, data=data, headers={
            "Authorization": "Bearer " + self.token,
            "Content-Type": "application/json",
            "User-Agent": "LDream-wordbook-web/1.0",
        })
        try:
            with urllib.request.urlopen(req, timeout=self.timeout) as r:
                raw = r.read()
                return json.loads(raw) if raw else {}
        except urllib.error.HTTPError as e:
            detail = e.read()[:400].decode("utf-8", "replace")
            raise RemoteError(f"Turso API {e.code}: {detail}") from None
        except Exception as e:
            raise RemoteError(f"Turso API 連線失敗: {type(e).__name__}: {e}") from None

    def databases(self) -> list[dict]:
        return self._call("GET", f"/organizations/{self.org}/databases").get("databases") or []

    def ensure_database(self, name: str) -> str:
        """建立資料庫（已存在則沿用），回傳 https://<hostname>。"""
        try:
            res = self._call("POST", f"/organizations/{self.org}/databases",
                             {"name": name, "group": self.group})
            db = res.get("database") or {}
            host = db.get("Hostname")
            if host:
                return "https://" + host
        except RemoteError as e:
            if "409" not in str(e) and "already exists" not in str(e).lower():
                raise
        for db in self.databases():
            if db.get("Name") == name or db.get("name") == name:
                host = db.get("Hostname") or db.get("hostname")
                if host:
                    return "https://" + host
        raise RemoteError(f"找不到資料庫 {name}")

    def create_group_token(self, expiration: str = "never") -> str:
        res = self._call("POST", f"/organizations/{self.org}/groups/{self.group}/auth/tokens?authorization=full-access"
                         + (f"&expiration={expiration}" if expiration else ""))
        return res.get("jwt") or ""

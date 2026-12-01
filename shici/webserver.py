"""多用戶 Web 服務：cookie 會話、每用戶一個 Core（LRU）、靜態檔案與發音。

桌面版仍用 server.py（127.0.0.1 + 每次啟動隨機 token），這裡是獨立入口，
只在 web_server.py 啟動時使用，兩者互不影響。
"""
from __future__ import annotations

import gzip
import hashlib
import json
import logging
import mimetypes
import os
import secrets
import threading
import time
import traceback
from collections import OrderedDict
from http.cookies import SimpleCookie
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlparse

from .accounts import AccountStore, AuthError
from .core import ApiError, Core
from .dictionary import Dictionary
from .i18n import HANS, HANT, LocalizedDictionary, is_hant, normalize_locale, resolve_locale, to_hans, to_hant
from .paths import resource_dir
from .server import MIME
from .turso import RemoteError

LOG = logging.getLogger("shici.web")
COOKIE = "wb_session"
MAX_BODY = 16 * 1024 * 1024
FONT_BODY = 80 * 1024 * 1024
MAX_FONTS = 10
MAX_USER_BYTES = 300 * 1024 * 1024
HOME_TTL = 3.0
# 這些 API 只讀（不改學習進度），不必讓首頁快取失效
READ_APIS = {"home", "next", "practice", "bootstrap", "books", "items", "item_ids", "item",
             "lookup", "peek", "stats", "fonts", "speak", "update_check", "sync_status"}
TEXT_SUFFIX = {".js", ".mjs", ".css", ".html", ".svg", ".json", ".txt", ".map"}


class CorePool:
    """每個用戶一個 Core；太久沒用就關掉，內存不會隨用戶數無限增長。"""

    def __init__(self, root: Path, dictionary: Dictionary, db_token: str, size: int = 6):
        self.root = Path(root)
        self.dict = dictionary
        self.token = db_token
        self.size = size
        self._items: "OrderedDict[str, Core]" = OrderedDict()
        self._lock = threading.RLock()

    def get(self, user: dict) -> Core:
        uid = user["id"]
        locale = user.get("locale") or HANS
        with self._lock:
            core = self._items.pop(uid, None)
            if core is None:
                core = Core(self.root / uid, dictionary=LocalizedDictionary(self.dict, locale),
                            db_url=user["db_url"], db_token=self.token)
            else:
                # 同一個用戶切換介面語言後，直接換掉只讀視圖，不用重建 Core
                try:
                    core.dict.locale = locale
                except Exception:
                    LOG.exception("更新用戶介面語言失敗")
            self._items[uid] = core
            while len(self._items) > self.size:
                _, old = self._items.popitem(last=False)
                try:
                    old.close()
                except Exception:
                    LOG.exception("關閉閑置 Core 失敗")
            return core

    def drop(self, uid: str) -> None:
        with self._lock:
            core = self._items.pop(uid, None)
        if core:
            try:
                core.close()
            except Exception:
                LOG.exception("關閉 Core 失敗")

    def close(self) -> None:
        with self._lock:
            items = list(self._items.values())
            self._items.clear()
        for core in items:
            try:
                core.close()
            except Exception:
                LOG.exception("關閉 Core 失敗")


class WebServer:
    def __init__(self, accounts: AccountStore, data_root: Path | str, port: int = 7860,
                 db_token: str = "", web_dir: Path | None = None, cookie_secure: bool = True):
        self.accounts = accounts
        self.data_root = Path(data_root)
        self.data_root.mkdir(parents=True, exist_ok=True)
        self.web = (web_dir or resource_dir() / "web").resolve()
        self.dictionary = Dictionary()
        self.pool = CorePool(self.data_root / "users", self.dictionary, db_token)
        self.cookie_secure = cookie_secure
        self._reg: dict[str, list[float]] = {}
        self._reg_lock = threading.Lock()
        # 靜態檔案快取：第一次讀檔後常駐記憶體（含 ETag 與 gzip），重啟或檔案改動才重讀
        self._static: dict[str, dict] = {}
        self._static_lock = threading.Lock()
        # 首頁快取：同一個用戶 3 秒內重複進首頁（導航列 + 頁面本身）只查一次
        self._home_cache: dict[str, tuple[float, dict]] = {}
        self._home_lock = threading.Lock()
        outer = self

        class Handler(BaseHTTPRequestHandler):
            protocol_version = "HTTP/1.1"

            def log_message(self, fmt, *args):
                LOG.info("%s %s", self.address_string(), fmt % args)

            # ---------------------------------------------------- 基礎輸出
            def _send(self, code: int, body: bytes, ctype: str, cache: str = "no-store", extra: dict | None = None):
                try:
                    self.send_response(code)
                    self.send_header("Content-Type", ctype)
                    self.send_header("Content-Length", str(len(body)))
                    self.send_header("Cache-Control", cache)
                    self.send_header("X-Content-Type-Options", "nosniff")
                    self.send_header("Referrer-Policy", "same-origin")
                    self.send_header("X-Frame-Options", "DENY")
                    for k, v in (extra or {}).items():
                        self.send_header(k, v)
                    self.end_headers()
                    if self.command != "HEAD":
                        self.wfile.write(body)
                except (BrokenPipeError, ConnectionResetError):
                    pass

            def _not_modified(self, etag: str, cache: str):
                # 304 不帶 body；瀏覽器沿用本機快取，重載時不用重新下載 JS/CSS
                try:
                    self.send_response(304)
                    self.send_header("ETag", etag)
                    self.send_header("Cache-Control", cache)
                    self.send_header("Vary", "Accept-Encoding")
                    self.end_headers()
                except (BrokenPipeError, ConnectionResetError):
                    pass

            def _json(self, code: int, obj, extra: dict | None = None):
                if isinstance(obj, dict) and obj.get("error"):
                    # 錯誤訊息統一按當前介面語言轉換：簡中用戶看到簡中，繁中用戶看到繁中
                    text = str(obj["error"])
                    obj = dict(obj, error=to_hant(text) if is_hant(self._error_locale()) else to_hans(text))
                self._send(code, json.dumps(obj, ensure_ascii=False).encode("utf-8"),
                           "application/json; charset=utf-8", extra=extra)

            def _cookie_token(self) -> str | None:
                raw = self.headers.get("Cookie")
                if not raw:
                    return None
                jar = SimpleCookie()
                try:
                    jar.load(raw)
                except Exception:
                    return None
                morsel = jar.get(COOKIE)
                return morsel.value if morsel else None

            def _user(self) -> dict | None:
                return outer.accounts.user_for_token(self._cookie_token())

            def _accept(self) -> str | None:
                return self.headers.get("Accept-Language")

            def _locale(self, user: dict | None = None) -> str:
                if user is None:
                    user = self._user()
                return resolve_locale((user or {}).get("locale"), self._accept())

            def _error_locale(self) -> str:
                # 錯誤訊息也要用對應語言；只有真的要回錯誤時才查一次
                if getattr(self, "_loc", None) is None:
                    self._loc = self._locale()
                return self._loc

            def _set_cookie(self, token: str) -> dict:
                bits = [f"{COOKIE}={token}", "Path=/", "HttpOnly", "SameSite=Lax", "Max-Age=2592000"]
                if outer.cookie_secure:
                    bits.append("Secure")
                return {"Set-Cookie": "; ".join(bits)}

            def _clear_cookie(self) -> dict:
                bits = [f"{COOKIE}=", "Path=/", "HttpOnly", "SameSite=Lax", "Max-Age=0"]
                if outer.cookie_secure:
                    bits.append("Secure")
                return {"Set-Cookie": "; ".join(bits)}

            def _origin_ok(self) -> bool:
                origin = self.headers.get("Origin")
                if not origin:
                    return True  # curl / 同源舊瀏覽器
                host = self.headers.get("Host") or ""
                try:
                    o = urlparse(origin)
                except ValueError:
                    return False
                return o.netloc.lower() == host.lower() and o.scheme in ("http", "https")

            def _body(self, limit: int) -> dict:
                n = int(self.headers.get("Content-Length") or 0)
                if n > limit:
                    raise AuthError("请求内容太大", 413)
                if n <= 0:
                    return {}
                raw = self.rfile.read(n)
                try:
                    data = json.loads(raw.decode("utf-8"))
                except Exception:
                    raise AuthError("请求格式不正确", 400) from None
                if not isinstance(data, dict):
                    raise AuthError("请求格式不正确", 400)
                return data

            def _security_headers(self, ctype: str) -> dict:
                if not ctype.startswith("text/html"):
                    return {}
                return {"Content-Security-Policy":
                        "default-src 'self'; img-src 'self' data: blob:; media-src 'self' data: blob:; "
                        "style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; "
                        "font-src 'self' data:; frame-ancestors 'none'",}

            # ---------------------------------------------------- GET
            def do_HEAD(self):
                self.do_GET()

            def do_GET(self):
                self._loc = None
                path = self.path.split("?", 1)[0]
                if path == "/healthz":
                    return self._json(200, {"ok": True})
                if path == "/auth/me":
                    user = self._user()
                    if not user:
                        return self._json(401, {"ok": False, "error": "未登录"})
                    return self._json(200, {"ok": True, "data": {"username": user["username"]}})
                if path == "/auth/logout":
                    # 方便直接點連結；真正的登出仍以 POST 為主
                    return self._json(405, {"ok": False, "error": "请用 POST"})
                if path.startswith("/userfonts/"):
                    user = self._user()
                    if not user:
                        return self._json(401, {"ok": False, "error": "未登录"})
                    try:
                        core = outer.pool.get(user)
                        f = core.fonts.path(path[len("/userfonts/"):])
                    except Exception:
                        LOG.exception("讀取用戶字體失敗")
                        return self._send(404, b"not found", "text/plain")
                    if not f:
                        return self._send(404, b"not found", "text/plain")
                    ctype = {".ttf": "font/ttf", ".otf": "font/otf", ".woff": "font/woff", ".woff2": "font/woff2"}[f.suffix]
                    return self._send(200, f.read_bytes(), ctype, "max-age=31536000")
                rel = "index.html" if path in ("/", "") else path.lstrip("/")
                target = (outer.web / rel).resolve()
                if (outer.web not in target.parents and target != outer.web) or not target.is_file():
                    return self._send(404, b"not found", "text/plain")
                if target.name in ("index.html", "login.html") and target.parent == outer.web:
                    # 介面語言在伺服器注入：<html lang> 與 data-locale 決定前端要不要轉繁中
                    loc = self._locale()
                    lang = "zh-Hant" if loc == HANT else "zh-CN"
                    html = target.read_text(encoding="utf-8").replace(
                        '<html lang="zh-CN"', f'<html lang="{lang}" data-locale="{loc}"', 1)
                    if target.name == "index.html" and loc == HANT:
                        # 繁體介面才預載繁中無襯線字體，簡中用戶不付這筆流量
                        preload = ('<link rel="preload" href="fonts/sans-hant.woff2?v=20261201" as="font" '
                                   'type="font/woff2" crossorigin>\n')
                        html = html.replace('<link rel="stylesheet" href="css/app.css">',
                                            preload + '<link rel="stylesheet" href="css/app.css">', 1)
                    return self._send(200, html.encode("utf-8"), "text/html; charset=utf-8", "no-store",
                                      self._security_headers("text/html"))
                ent = outer._asset(rel, target)
                inm = (self.headers.get("If-None-Match") or "").strip()
                if inm.startswith("W/"):
                    inm = inm[2:].strip()  # Cloudflare 會把 ETag 改寫成弱驗證器，數值仍是我們算的雜湊
                if inm and inm == ent["etag"]:
                    return self._not_modified(ent["etag"], ent["cache"])
                extra = dict(self._security_headers(ent["ctype"]))
                extra["ETag"] = ent["etag"]
                extra["Vary"] = "Accept-Encoding"
                body = ent["data"]
                if ent["gz"] and "gzip" in (self.headers.get("Accept-Encoding") or "").lower():
                    body = ent["gz"]
                    extra["Content-Encoding"] = "gzip"
                self._send(200, body, ent["ctype"], ent["cache"], extra)

            # ---------------------------------------------------- POST
            def do_POST(self):
                self._loc = None
                path = self.path.split("?", 1)[0]
                if not self._origin_ok():
                    return self._json(403, {"ok": False, "error": "不允许的来源"})
                if not (self.headers.get("Content-Type") or "").lower().startswith("application/json"):
                    return self._json(415, {"ok": False, "error": "请用 JSON 送出"})
                try:
                    if path == "/auth/register":
                        return self._auth_register()
                    if path == "/auth/login":
                        return self._auth_login()
                    if path == "/auth/logout":
                        return self._auth_logout()
                    if not path.startswith("/api/"):
                        return self._json(404, {"ok": False, "error": "找不到"})
                    return self._api(path[5:])
                except AuthError as e:
                    return self._json(e.status, {"ok": False, "error": e.message})
                except Exception:
                    LOG.error("未處理的請求錯誤 %s\n%s", path, traceback.format_exc())
                    return self._json(500, {"ok": False, "error": "服务器发生错误，请稍后再试"})

            def _auth_register(self):
                p = self._body(64 * 1024)
                ip = self.client_address[0]
                with outer._reg_lock:
                    now = time.time()
                    hits = [t for t in outer._reg.get(ip, []) if now - t < 3600]
                    outer._reg[ip] = hits
                    if len(hits) >= 10:
                        raise AuthError("注册过于频繁，请稍后再试", 429)
                res = outer.accounts.register(p.get("username") or "", p.get("password") or "", ip)
                with outer._reg_lock:
                    outer._reg.setdefault(ip, []).append(now)
                return self._json(200, {"ok": True, "data": {"username": res["user"]["username"]}},
                                  self._set_cookie(res["token"]))

            def _auth_login(self):
                p = self._body(64 * 1024)
                res = outer.accounts.login(p.get("username") or "", p.get("password") or "",
                                           self.client_address[0])
                return self._json(200, {"ok": True, "data": {"username": res["user"]["username"]}},
                                  self._set_cookie(res["token"]))

            def _auth_logout(self):
                outer.accounts.logout(self._cookie_token())
                return self._json(200, {"ok": True, "data": {}}, self._clear_cookie())

            def _api(self, name: str):
                user = self._user()
                if not user:
                    return self._json(401, {"ok": False, "error": "请先登录"})
                loc = self._loc = resolve_locale(user.get("locale"), self._accept())
                stored_locale = normalize_locale(user.get("locale"))
                limit = FONT_BODY if name == "font_import" else MAX_BODY
                p = self._body(limit)
                if name == "settings_set" and "ui_locale" in p:
                    asked = str(p.get("ui_locale") or "")
                    if asked not in ("auto", "zh-Hans", "zh-Hant"):
                        return self._json(400, {"ok": False, "error": "界面語言取值不對"})
                    stored_locale = normalize_locale(asked)
                    outer.accounts.set_locale(user["id"], stored_locale)
                    user = dict(user, locale=stored_locale)
                    loc = self._loc = resolve_locale(stored_locale, self._accept())
                if is_hant(loc) and name in ("items", "item_ids") and p.get("q"):
                    # 繁體查詢詞再用簡體形式比對一次；日文原詞仍原樣保留，不會被轉壞
                    alt = to_hans(str(p["q"]))
                    if alt != p["q"]:
                        p["q_alt"] = alt
                if name == "home":
                    cached = outer._home_cached(user["id"])
                    if cached is not None:
                        return self._json(200, {"ok": True, "data": cached})
                elif name not in READ_APIS:
                    outer._home_invalidate(user["id"])
                core = outer.pool.get(user)
                try:
                    outer._check_quota(core, name)
                    data = core.call(name, p)
                    if isinstance(data, dict) and name in ("bootstrap", "settings_set"):
                        settings = data.get("settings")
                        if isinstance(settings, dict):
                            data["settings"] = dict(settings, ui_locale=stored_locale or "auto")
                        data["locale"] = loc
                    if name == "bootstrap" and isinstance(data, dict):
                        data["web"] = True
                        data["username"] = user["username"]
                        if is_hant(loc):
                            data["app"] = to_hant(str(data.get("app") or ""))
                    if name == "home":
                        outer._home_store(user["id"], data)
                except ApiError as e:
                    return self._json(200, {"ok": False, "error": str(e)})
                except RemoteError:
                    LOG.warning("用戶 %s 的資料庫暫時無法連線", user["id"])
                    return self._json(503, {"ok": False, "error": "数据库暂时无法连接，请稍后再试"})
                except Exception:
                    LOG.error("API %s 失敗（用戶 %s）\n%s", name, user["id"], traceback.format_exc())
                    return self._json(500, {"ok": False, "error": "服务器发生错误，请稍后再试"})
                return self._json(200, {"ok": True, "data": data})

        self.httpd = ThreadingHTTPServer(("0.0.0.0", port), Handler)
        self.httpd.daemon_threads = True
        self.port = self.httpd.server_address[1]

    # ------------------------------------------------------------ 靜態快取
    @staticmethod
    def _cache_for(suffix: str) -> str:
        if suffix == ".woff2":
            # 字體檔名帶版本號（app.css 裡的 ?v=），可以永久快取
            return "public, max-age=31536000, immutable"
        if suffix in (".js", ".mjs", ".css"):
            # 沒有內容雜湊的檔名：交給 ETag 協商，命中時只回 304，不會重下載
            return "public, max-age=0, must-revalidate"
        if suffix in (".png", ".jpg", ".jpeg", ".gif", ".svg", ".webp", ".ico"):
            return "public, max-age=86400"
        return "no-store"

    def _asset(self, rel: str, target: Path) -> dict:
        """讀取（並快取）一個靜態檔：原始位元組、gzip、ETag、內容類型、快取策略。"""
        st = target.stat()
        stamp = (st.st_mtime_ns, st.st_size)
        with self._static_lock:
            ent = self._static.get(rel)
            if ent and ent["stamp"] == stamp:
                return ent
        data = target.read_bytes()
        suffix = target.suffix.lower()
        ctype = MIME.get(suffix) or mimetypes.guess_type(target.name)[0] or "application/octet-stream"
        if ctype.startswith("text/") or ctype == "application/json":
            ctype += "; charset=utf-8"
        ent = {
            "stamp": stamp,
            "data": data,
            "gz": gzip.compress(data, 6) if suffix in TEXT_SUFFIX and len(data) > 1024 else None,
            "etag": '"%s"' % hashlib.sha1(data).hexdigest()[:16],
            "ctype": ctype,
            "cache": self._cache_for(suffix),
        }
        with self._static_lock:
            self._static[rel] = ent
            # 只留最近的幾百個檔案，避免內存無限增長（字體也就幾 MB）
            if len(self._static) > 600:
                self._static.pop(next(iter(self._static)))
        return ent

    # ------------------------------------------------------------ 首頁快取
    def _home_cached(self, uid: str) -> dict | None:
        with self._home_lock:
            hit = self._home_cache.get(uid)
            if hit and time.time() - hit[0] < HOME_TTL:
                return hit[1]
        return None

    def _home_store(self, uid: str, data: dict) -> None:
        with self._home_lock:
            self._home_cache[uid] = (time.time(), data)
            if len(self._home_cache) > 256:
                self._home_cache.pop(next(iter(self._home_cache)))

    def _home_invalidate(self, uid: str) -> None:
        with self._home_lock:
            self._home_cache.pop(uid, None)

    # ------------------------------------------------------------ 配額
    @staticmethod
    def _check_quota(core: Core, name: str) -> None:
        if name == "font_import":
            if len(core.fonts.list()) >= MAX_FONTS:
                raise ApiError(f"每個帳號最多 {MAX_FONTS} 個字體")
        if name in ("font_import", "backup", "export", "import_commit", "progress_export"):
            try:
                used = sum(f.stat().st_size for f in core.dir.rglob("*") if f.is_file())
            except OSError:
                used = 0
            if used > MAX_USER_BYTES:
                raise ApiError("這個帳號的儲存空間已滿")

    # ------------------------------------------------------------ 生命週期
    def start(self) -> None:
        threading.Thread(target=self.httpd.serve_forever, name="shici-web", daemon=True).start()

    def stop(self) -> None:
        self.httpd.shutdown()
        self.httpd.server_close()
        self.pool.close()

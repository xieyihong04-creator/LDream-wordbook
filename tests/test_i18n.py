"""繁體中文支援：轉換、紅線、介面語言與字體覆蓋。"""
from __future__ import annotations

import base64
import json
import re
import sqlite3
import urllib.error
import urllib.request
from pathlib import Path

import pytest
from fontTools.ttLib import TTFont

from shici.accounts import SCHEMA, AccountStore
from shici.core import FILE_MAGIC, KEY_PREFIX, Core
from shici.dictionary import Dictionary
from shici.i18n import (DICT, HANS, HANT, LocalizedDictionary, browser_locale, normalize_locale,
                        resolve_locale, to_hans, to_hant)
from shici.webserver import WebServer

ROOT = Path(__file__).resolve().parents[1]
WEB = ROOT / "shici" / "web"


class StubAdmin:
    def ensure_database(self, name):
        return f"https://stub.invalid/{name}"


def make_store(tmp_path) -> AccountStore:
    return AccountStore(tmp_path / "accounts", None, None, StubAdmin())


def http_json(url: str, payload: dict, token: str | None = None,
              accept: str | None = None) -> tuple[int, dict]:
    headers = {"Content-Type": "application/json"}
    if token:
        headers["Cookie"] = f"wb_session={token}"
    if accept:
        headers["Accept-Language"] = accept
    req = urllib.request.Request(url, data=json.dumps(payload).encode(), headers=headers)
    try:
        with urllib.request.urlopen(req) as r:
            return r.status, json.loads(r.read())
    except urllib.error.HTTPError as e:
        return e.code, json.loads(e.read())


def http_text(url: str, token: str | None = None, accept: str | None = None) -> str:
    headers = {}
    if token:
        headers["Cookie"] = f"wb_session={token}"
    if accept:
        headers["Accept-Language"] = accept
    with urllib.request.urlopen(urllib.request.Request(url, headers=headers)) as r:
        return r.read().decode("utf-8")


# ------------------------------------------------------------------ 轉換向量
def test_dict_conversion_vectors():
    for simple, hant in (("头发", "頭髮"), ("后面", "後面"), ("面条", "麵條"), ("干燥", "乾燥"),
                         ("树干", "樹幹"), ("里面", "裡面")):
        assert to_hant(simple, DICT) == hant
        assert to_hans(hant) == simple


def test_ui_conversion_uses_taiwan_phrases():
    assert to_hant("设置") == "設定"
    assert to_hant("软件") == "軟體"
    assert to_hant("统计") == "統計"
    # 詞典內容只換字形，不做詞彙替換（避免把原文改成另一個詞）
    assert to_hant("软件", DICT) == "軟件"


def test_japanese_tokens_unchanged():
    for word in ("勉強", "単語", "食べる", "日本語"):
        assert to_hant(word) == word
        assert to_hant(word, DICT) == word


# ------------------------------------------------------------------ 語言判定
@pytest.mark.parametrize("header,expected", [
    ("zh-TW,zh;q=0.9,en;q=0.8", HANT),
    ("zh-HK", HANT),
    ("zh-Hant", HANT),
    ("zh-MO,zh;q=0.9", HANT),
    ("en;q=0.9,zh-TW;q=0.8", HANT),
    ("zh;q=0.5,zh-TW;q=0.9", HANT),
    ("zh-CN,zh;q=0.9,en;q=0.8", HANS),
    ("zh-SG", HANS),
    ("en-US,en;q=0.9", HANS),
    ("", HANS),
])
def test_browser_locale(header, expected):
    assert browser_locale(header) == expected


def test_resolve_locale_precedence():
    assert resolve_locale("", "zh-TW") == HANT        # 新用戶跟隨瀏覽器
    assert resolve_locale("auto", "zh-HK") == HANT
    assert resolve_locale("zh-Hans", "zh-TW") == HANS  # 明確選擇優先
    assert resolve_locale("zh-Hant", "zh-CN") == HANT
    assert normalize_locale("zh-TW") == HANT
    assert normalize_locale("auto") == ""
    assert normalize_locale("fr-FR") == ""


# ------------------------------------------------------------------ 詞典紅線
def test_dictionary_chinese_converted_but_japanese_fields_identical():
    base = Dictionary()
    loc = LocalizedDictionary(base, HANT)
    zh = base.lookup("en", "abandon")
    out = loc.lookup("en", "abandon")
    assert out["word"] == zh["word"] and out["phonetic"] == zh["phonetic"]
    assert out["translation"] != zh["translation"]
    assert out["translation"] == to_hant(zh["translation"], DICT)

    jp = base.lookup("ja", "勉強")
    jp_out = loc.lookup("ja", "勉強")
    assert jp_out["word"] == jp["word"]
    assert jp_out["phonetic"] == jp["phonetic"]
    assert jp_out["translation"] == to_hant(jp["translation"], DICT)

    # 共用 gloss 調成「用日文解釋英文」時，釋義是日文，絕不能轉
    base.gloss["en"] = "ja"
    try:
        ja_text = base.lookup("en", "abandon")["translation"]
        assert loc.lookup("en", "abandon")["translation"] == ja_text
        assert loc.examples("en", "abandon", 2) == base.examples("en", "abandon", 2)
    finally:
        base.gloss["en"] = "zh"


def test_dictionary_examples_and_roots_converted():
    base = Dictionary()
    loc = LocalizedDictionary(base, HANT)
    ex = loc.examples("en", "abandon", 2)
    base_ex = base.examples("en", "abandon", 2)
    assert ex[0]["en"] == base_ex[0]["en"]            # 英文原句不動
    assert ex[0]["zh"] == to_hant(base_ex[0]["zh"], DICT)
    morph = loc.morph("transport")
    assert morph and morph["parts"]
    assert " ".join(p["t"] for p in morph["parts"]) == "trans port"  # 英文詞根不動


# ------------------------------------------------------------------ 用戶內容
def test_user_content_never_converted(tmp_path):
    base = Dictionary()
    core = Core(tmp_path, dictionary=LocalizedDictionary(base, HANT))
    try:
        note = "我的助记：考试常考"
        r = core.api_add_word({"term": "abandon", "lang": "en", "definition": "放弃；抛弃", "note": note})
        core.api_item_update({"id": r["id"], "examples": [{"en": "He abandoned it.", "zh": "他放弃了那个计划。"}]})
        full = core.api_item({"id": r["id"]})
        assert full["definition"] == "放弃；抛弃"
        assert full["note"] == note
        assert full["my_examples"][0]["zh"] == "他放弃了那个计划。"
        assert full["examples"][0]["zh"] == "他放弃了那个计划。"       # 用戶例句原樣
        # 同時內置詞典的例句譯文必須是繁體
        assert full["examples"][1]["zh"] == to_hant(base.examples("en", "abandon", 1)[0]["zh"], DICT)
    finally:
        core.close()


def test_protocol_values_and_progress_key_unchanged(tmp_path):
    core = Core(tmp_path, dictionary=LocalizedDictionary(Dictionary(), HANT))
    try:
        boot = core.api_bootstrap({})
        assert boot["app"] == "小梦的词书"  # Core 仍回原始常數；只在 web 輸出層轉顯示
        assert boot["settings"]["theme"] in ("light", "dark", "auto")
        assert boot["settings"]["order"] in ("freq", "alpha")
        core.api_add_word({"term": "abandon", "lang": "en", "definition": "放弃"})
        key = core.api_progress_export({})["key"]
        assert key.startswith(KEY_PREFIX)
        blob = core.api_progress_export({"as_file": True})
        assert blob["filename"].startswith("小梦的词书-进度-")
        assert blob["filename"].endswith(".xmdb")
        assert base64.b64decode(blob["data"]).startswith(FILE_MAGIC)
    finally:
        core.close()


def test_search_matches_hant_query_without_breaking_japanese(tmp_path):
    core = Core(tmp_path, dictionary=LocalizedDictionary(Dictionary(), HANT))
    try:
        core.api_add_word({"term": "头发", "lang": "en", "definition": "hair"})
        core.api_add_word({"term": "勉強", "lang": "ja"})
        assert core.api_items({"q": "頭髮", "q_alt": to_hans("頭髮")})["total"] == 1
        found = core.api_items({"q": "勉強", "q_alt": to_hans("勉強")})
        assert found["total"] == 1 and found["items"][0]["term"] == "勉強"
    finally:
        core.close()


# ------------------------------------------------------------------ 用戶設定
def test_existing_users_default_simplified_and_new_users_follow(tmp_path):
    # 模擬舊版資料庫：users 表沒有 locale 欄位
    old_schema = SCHEMA.replace(",\n    locale TEXT NOT NULL DEFAULT 'zh-Hans'", "")
    assert "locale" not in old_schema
    db_path = tmp_path / "accounts" / "auth.db"
    db_path.parent.mkdir(parents=True)
    db = sqlite3.connect(db_path)
    db.executescript(old_schema)
    db.execute("INSERT INTO users(id, username, pw, created, db_name, db_url) VALUES(?,?,?,?,?,?)",
               ("old1", "old_user", "x", 1, "wb-u-old", "https://stub.invalid/old"))
    db.commit()
    db.close()

    s = AccountStore(tmp_path / "accounts", None, None, StubAdmin())
    try:
        assert s.user_by_id("old1")["locale"] == "zh-Hans"   # 既有用戶維持簡中
        r = s.register("new_user", "password-123")
        assert r["user"]["locale"] == ""                     # 新用戶跟隨瀏覽器
        s.set_locale(r["user"]["id"], HANT)
        assert s.user_for_token(r["token"])["locale"] == HANT
    finally:
        s.close()
    s2 = AccountStore(tmp_path / "accounts", None, None, StubAdmin())
    try:
        assert s2.user_by_id(r["user"]["id"])["locale"] == HANT  # 重開後保留
    finally:
        s2.close()


# ------------------------------------------------------------------ Web 整合
def _serve(tmp_path):
    s = make_store(tmp_path)
    r = s.register("web_user", "password-123")
    uid = r["user"]["id"]
    s.db.execute("UPDATE users SET db_url='' WHERE id=?", (uid,))
    s.db.commit()
    srv = WebServer(s, tmp_path / "data", port=0, db_token="x", cookie_secure=False)
    srv.start()
    return s, srv, r["token"]


def test_index_locale_injection_and_persistence(tmp_path):
    s, srv, token = _serve(tmp_path)
    try:
        base_url = f"http://127.0.0.1:{srv.port}"
        assert 'data-locale="zh-Hant"' in http_text(base_url + "/", accept="zh-TW")
        assert 'data-locale="zh-Hans"' in http_text(base_url + "/", accept="zh-CN")
        # 新用戶預設跟隨瀏覽器
        assert 'data-locale="zh-Hant"' in http_text(base_url + "/", token=token, accept="zh-TW")
        assert 'data-locale="zh-Hans"' in http_text(base_url + "/", token=token, accept="zh-CN")
        code, body = http_json(base_url + "/api/settings_set", {"ui_locale": "zh-Hant"}, token)
        assert code == 200 and body["data"]["locale"] == HANT
        assert body["data"]["settings"]["ui_locale"] == "zh-Hant"
        assert 'data-locale="zh-Hant"' in http_text(base_url + "/", token=token, accept="zh-CN")
        code, body = http_json(base_url + "/api/settings_set", {"ui_locale": "auto"}, token)
        assert code == 200 and body["data"]["settings"]["ui_locale"] == "auto"
        assert 'data-locale="zh-Hans"' in http_text(base_url + "/", token=token, accept="zh-CN")
        # 重啟後（同一個帳號庫）設定仍然保留
        http_json(base_url + "/api/settings_set", {"ui_locale": "zh-Hant"}, token)
        srv.stop()
        srv2 = WebServer(s, tmp_path / "data", port=0, db_token="x", cookie_secure=False)
        srv2.start()
        try:
            url = f"http://127.0.0.1:{srv2.port}"
            assert 'data-locale="zh-Hant"' in http_text(url + "/", token=token, accept="zh-CN")
            code, body = http_json(url + "/api/bootstrap", {}, token)
            assert code == 200 and body["data"]["locale"] == HANT
            assert body["data"]["settings"]["ui_locale"] == "zh-Hant"
            assert body["data"]["app"] == "小夢的詞書"
        finally:
            srv2.stop()
    finally:
        srv.stop()
        s.close()


def test_api_errors_follow_locale(tmp_path):
    s, srv, token = _serve(tmp_path)
    try:
        base_url = f"http://127.0.0.1:{srv.port}"
        code, body = http_json(base_url + "/api/item_update", {"id": 999999}, token, accept="zh-TW")
        assert code == 200 and body["ok"] is False and "詞條不存在" in body["error"]
        code, body = http_json(base_url + "/api/item_update", {"id": 999999}, token, accept="zh-CN")
        assert code == 200 and body["ok"] is False and "词条不存在" in body["error"]
        # 登入錯誤訊息（還沒有帳號設定時跟隨瀏覽器）
        code, body = http_json(base_url + "/auth/login", {"username": "web_user", "password": "wrong-pass"},
                               accept="zh-TW")
        assert code == 401 and "密碼" in body["error"] and "密码" not in body["error"]
        code, body = http_json(base_url + "/auth/login", {"username": "web_user", "password": "wrong-pass"},
                               accept="zh-CN")
        assert code == 401 and "密码" in body["error"] and "密碼" not in body["error"]
    finally:
        srv.stop()
        s.close()


def test_login_page_locale_injection(tmp_path):
    s, srv, token = _serve(tmp_path)
    try:
        base_url = f"http://127.0.0.1:{srv.port}"
        assert 'data-locale="zh-Hans"' in http_text(base_url + "/login.html", accept="zh-CN")
        assert 'data-locale="zh-Hant"' in http_text(base_url + "/login.html", accept="zh-TW")
        # 已登入用戶以帳號設定優先（即使標頭是 zh-CN）
        uid = s.user_for_token(token)["id"]
        s.set_locale(uid, HANT)
        assert 'data-locale="zh-Hant"' in http_text(base_url + "/login.html", token=token, accept="zh-CN")
    finally:
        srv.stop()
        s.close()


def test_register_errors_follow_locale(tmp_path):
    s, srv, token = _serve(tmp_path)
    try:
        base_url = f"http://127.0.0.1:{srv.port}"
        code, body = http_json(base_url + "/auth/register", {"username": "ab", "password": "password-123"},
                               accept="zh-TW")
        assert code == 400 and "使用者名稱" in body["error"] and "用户名" not in body["error"]
        code, body = http_json(base_url + "/auth/register", {"username": "ab", "password": "password-123"},
                               accept="zh-CN")
        assert code == 400 and "用户名" in body["error"] and "使用者名稱" not in body["error"]
    finally:
        srv.stop()
        s.close()


def test_login_html_source_is_simplified():
    html = (WEB / "login.html").read_text(encoding="utf-8")
    assert '<html lang="zh-CN"' in html
    for s in ("登录", "注册", "用户名", "密码", "确认密码", "免费使用", "不需要信用卡"):
        assert s in html
    for s in ("登入", "註冊", "用戶名", "密碼", "免費使用"):
        assert s not in html
    assert 'type="module"' in html and "js/login.js" in html


def test_login_page_strings_are_covered():
    text = (WEB / "js" / "i18n.js").read_text(encoding="utf-8")
    start = text.index("const HANT = ") + len("const HANT = ")
    end = text.index(";\nconst LOCALE")
    mapping = json.loads(text[start:end])
    for simple in ("登录", "注册", "用户名", "密码", "确认密码", "创建账号",
                   "两次输入的密码不一样", "请稍候…", "登录失败，请稍后重试"):
        assert simple in mapping and mapping[simple] != simple
    assert "尾本" not in "".join(mapping.values())  # 不允许出现乱转的「尾本」


# ------------------------------------------------------------------ 字體覆蓋
def _font_chars(*names: str) -> set[int]:
    chars: set[int] = set()
    for name in names:
        chars |= set(TTFont(WEB / "fonts" / name).getBestCmap())
    return chars


def _i18n_values() -> list[str]:
    text = (WEB / "js" / "i18n.js").read_text(encoding="utf-8")
    start = text.index("const HANT = ") + len("const HANT = ")
    end = text.index(";\nconst LOCALE")
    return list(json.loads(text[start:end]).values())


def test_hant_fonts_exist_and_cover_ui_and_dictionary():
    for name in ("serif-hant.woff2", "sans-hant.woff2", "serif-hant-x.woff2", "sans-hant-x.woff2"):
        p = WEB / "fonts" / name
        assert p.is_file() and 0 < p.stat().st_size < 3_500_000
    required = set()
    for value in _i18n_values():
        required |= {ord(c) for c in value if "一" <= c <= "鿿"}
    for lang in ("en", "ja"):
        db = sqlite3.connect(ROOT / "shici" / "data" / f"dict_{lang}.db")
        cols = ("translation", "translation_zh") if lang == "en" else ("translation_zh",)
        for col in cols:
            try:
                rows = db.execute(f"SELECT {col} FROM entries WHERE {col} IS NOT NULL LIMIT 3000")
            except sqlite3.OperationalError:
                continue
            for (v,) in rows:
                required |= {ord(c) for c in to_hant(v, DICT) if "一" <= c <= "鿿"}
        db.close()
    serif = _font_chars("serif-hant.woff2", "serif-hant-x.woff2")
    sans = _font_chars("sans-hant.woff2", "sans-hant-x.woff2")
    assert required - serif == set()
    assert required - sans == set()
    css = (WEB / "css" / "app.css").read_text(encoding="utf-8")
    assert 'html[data-locale="zh-Hant"]' in css and "serif-hant.woff2" in css


def _js_unescape(s: str) -> str:
    table = {"n": "\n", "t": "\t", "r": "\r", "b": "\b", "f": "\f", "v": "\v",
             '"': '"', "'": "'", "`": "`", "\\": "\\", "$": "$"}
    return re.sub(r"\\(.)", lambda m: table.get(m.group(1), m.group(1)), s)


def test_i18n_dictionary_covers_wrapped_ui_strings():
    """每個被 hant() 包住的中文字串，若轉換後不同，都必須在對照表裡。"""
    text = (WEB / "js" / "i18n.js").read_text(encoding="utf-8")
    start = text.index("const HANT = ") + len("const HANT = ")
    end = text.index(";\nconst LOCALE")
    mapping = json.loads(text[start:end])
    missing = []
    for p in list((WEB / "js").glob("*.js")) + list((WEB / "js" / "pages").glob("*.js")):
        if p.name == "i18n.js":
            continue
        src = p.read_text(encoding="utf-8")
        for raw in re.findall(r'hant\("((?:[^"\\]|\\.)*)"\)', src):
            s = _js_unescape(raw)
            if any("一" <= c <= "鿿" for c in s) and to_hant(s) != s and s not in mapping:
                missing.append((p.name, s))
    assert missing == []

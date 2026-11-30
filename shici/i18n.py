"""繁簡轉換與介面語言：只在顯示層轉換，不動資料庫、協議值或日文 / 用戶內容。

- 介面與系統訊息用 s2twp（台灣常用詞，如「軟體」「設定」）。
- 內置詞典裡的中文釋義 / 譯文 / 標註用 s2tw（只換字形，不做詞彙替換，避免短語被誤轉）。
- 日文詞頭、讀音、日文例句，以及用戶自己寫的助記 / 釋義 / 例句，一律不經過這裡。
"""
from __future__ import annotations

import copy
from functools import lru_cache

try:  # 純 Python 實作；沒裝時退回原文，桌面版仍可正常使用
    from opencc import OpenCC
except Exception:  # pragma: no cover - 依賴缺失時的保險
    OpenCC = None  # type: ignore[assignment]

HANT = "zh-Hant"
HANS = "zh-Hans"
UI = "s2twp"     # 介面 / 系統訊息
DICT = "s2tw"    # 詞典內容：只轉字形

_cc_cache: dict[str, object] = {}


def _cc(mode: str):
    if OpenCC is None:
        return None
    cc = _cc_cache.get(mode)
    if cc is None:
        cc = _cc_cache[mode] = OpenCC(mode)
    return cc


@lru_cache(maxsize=16384)
def _convert(mode: str, text: str) -> str:
    cc = _cc(mode)
    return text if cc is None else cc.convert(text)


def to_hant(text: str | None, mode: str = UI) -> str:
    """簡體 → 繁體；None / 空字串原樣返回。"""
    return text if not text else _convert(mode, text)


def to_hans(text: str | None) -> str:
    """繁體 → 簡體（搜索詞正規化用）。"""
    return text if not text else _convert("t2s", text)


def is_hant(locale: str | None) -> bool:
    return locale == HANT


def normalize_locale(value: str | None) -> str:
    """把外部設定值收斂成 ''（跟隨瀏覽器）/ zh-Hans / zh-Hant。"""
    v = (value or "").strip()
    if v in ("", "auto"):
        return ""
    if v in (HANS, HANT):
        return v
    low = v.lower().replace("_", "-")
    if low.startswith("zh-hant") or low.startswith("zh-tw") or low.startswith("zh-hk") or low.startswith("zh-mo"):
        return HANT
    if low.startswith("zh"):
        return HANS
    return ""


def browser_locale(accept_language: str | None) -> str:
    """從 Accept-Language 挑介面語言：有 zh-Hant / zh-TW / zh-HK / zh-MO 用繁體，其餘簡體。"""
    items: list[tuple[float, str]] = []
    for part in (accept_language or "").split(","):
        bits = part.strip().split(";")
        tag = bits[0].strip().lower().replace("_", "-")
        if not tag:
            continue
        q = 1.0
        for b in bits[1:]:
            b = b.strip()
            if b.startswith("q="):
                try:
                    q = float(b[2:])
                except ValueError:
                    q = 0.0
        if q > 0:
            items.append((q, tag))
    for _, tag in sorted(items, key=lambda x: -x[0]):
        if tag.startswith("zh"):
            if "hant" in tag or tag.startswith(("zh-tw", "zh-hk", "zh-mo")):
                return HANT
            return HANS
    return HANS


def resolve_locale(stored: str | None, accept_language: str | None) -> str:
    """用戶設定優先；選「跟隨瀏覽器」時看請求標頭。既有用戶預設 zh-Hans。"""
    fixed = normalize_locale(stored)
    return fixed or browser_locale(accept_language)


class LocalizedDictionary:
    """共享只讀詞典的每用戶視圖：只轉中文釋義 / 譯文 / 詞根近反義標註。

    日文 / 英文欄位與用戶自己寫的內容完全不在這裡出現，因此逐位元組不變。
    """

    def __init__(self, base, locale: str = HANS):
        object.__setattr__(self, "_base", base)
        object.__setattr__(self, "locale", locale)

    # ---- 共享設定（考題：兩個用戶的 gloss 目前已是共用狀態，這裡保持原行為） ----
    @property
    def gloss(self):
        return self._base.gloss

    @gloss.setter
    def gloss(self, value):
        self._base.gloss = value

    @property
    def show_domain(self):
        return self._base.show_domain

    @show_domain.setter
    def show_domain(self, value):
        self._base.show_domain = value

    def __getattr__(self, name):
        return getattr(self._base, name)

    # ---- 內部 ----
    @property
    def active(self) -> bool:
        return is_hant(self.locale)

    def _zh(self, lang: str) -> bool:
        return self._base.gloss.get(lang, "zh") == "zh"

    def _h(self, text: str | None) -> str:
        return to_hant(text, DICT) if self.active else (text or "")

    # ---- 查詞 ----
    def lookup(self, lang: str, term: str):
        entry = self._base.lookup(lang, term)
        if entry and self.active and self._zh(lang):
            entry = dict(entry)
            entry["translation"] = self._h(entry.get("translation"))
        return entry

    def peek(self, lang: str, text: str, index: int):
        entries, span = self._base.peek(lang, text, index)
        if entries and self.active and self._zh(lang):
            entries = [dict(e, translation=self._h(e.get("translation"))) for e in entries]
        return entries, span

    def examples(self, lang: str, term: str, limit: int = 3):
        rows = self._base.examples(lang, term, limit)
        if rows and self.active and self._zh(lang):
            rows = [dict(r, zh=self._h(r.get("zh"))) for r in rows]
        return rows

    def short_gloss(self, word: str) -> str:
        text = self._base.short_gloss(word)
        return self._h(text) if self.active and self._zh("en") else text

    def morph(self, word: str):
        data = self._base.morph(word)
        if not data or not (self.active and self._zh("en")):
            return data
        data = copy.deepcopy(data)
        for part in data.get("parts") or []:
            if part.get("m"):
                part["m"] = self._h(part["m"])
        for fam in data.get("family") or []:
            if fam.get("g"):
                fam["g"] = self._h(fam["g"])
        return data

    def related(self, word: str):
        data = self._base.related(word)
        if not data or not (self.active and self._zh("en")):
            return data
        data = copy.deepcopy(data)
        for key in ("syn", "ant"):
            for item in data.get(key) or []:
                if item.get("g"):
                    item["g"] = self._h(item["g"])
        return data

    def suggest(self, lang: str, prefix: str, limit: int = 8):
        rows = self._base.suggest(lang, prefix, limit)
        if rows and self.active and self._zh(lang):
            rows = [dict(r, translation=self._h(r.get("translation"))) for r in rows]
        return rows

    # ---- 詞書 ----
    def books(self):
        return [dict(b, title=self._h(b.get("title")), subtitle=self._h(b.get("subtitle")))
                for b in self._base.books()]

    def book(self, book_id: str):
        b = next((x for x in self.books() if x["id"] == book_id), None)
        return b

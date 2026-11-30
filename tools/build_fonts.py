"""把界面用到的字体裁剪成小体积的 woff2（shici/web/fonts/）。

普通用户不需要运行。改了界面文字、想让新出现的汉字也用上衬线标题字体时再运行：

    pip install fonttools brotli
    python tools/build_fonts.py --src <字体目录>

<字体目录> 里放 Google Fonts 仓库 (github.com/google/fonts, 均为 SIL OFL 1.1) 里的四个可变字体：
    NotoSerifSC[wght].ttf   NotoSerifJP[wght].ttf   Inter[opsz,wght].ttf   JetBrainsMono[wght].ttf

繁体介面只需要补字形时（不动现有四套字体）：

    python tools/build_fonts.py --hant-src <目录>

<目录> 里放 NotoSerifTC[wght].ttf 与 NotoSansTC[wght].ttf，生成 serif-hant.woff2 / sans-hant.woff2，
只作为 zh-Hant 的兜底字体（簡中用戶完全不受影響）。
"""
from __future__ import annotations

import argparse
import re
import sqlite3
from pathlib import Path

from fontTools import subset
from fontTools.ttLib import TTFont
from fontTools.varLib import instancer

ROOT = Path(__file__).resolve().parent.parent
WEB = ROOT / "shici" / "web"
OUT = WEB / "fonts"

LATIN = set(range(0x20, 0x7F)) | set(range(0xA0, 0x180)) | set(range(0x2010, 0x2040)) | {0x2190, 0x2191, 0x2192, 0x2193, 0x2212, 0x00D7, 0xFF0B}
IPA = set(range(0x250, 0x370)) | {0x3B8, 0x3B2, 0x1D4A}
CJK_PUNCT = set(range(0x3000, 0x3040)) | set(range(0xFF00, 0xFFF0))
KANA = set(range(0x3040, 0x3100))


def ui_chars() -> set[int]:
    """界面源码里出现过的所有汉字。"""
    chars: set[int] = set()
    for p in list(WEB.rglob("*.html")) + list(WEB.rglob("*.js")) + list(WEB.rglob("*.css")):
        chars |= {ord(c) for c in p.read_text(encoding="utf-8") if "一" <= c <= "鿿"}
    return chars


def jlpt_chars() -> set[int]:
    db = sqlite3.connect(ROOT / "shici" / "data" / "dict_ja.db")
    text = "".join(r[0] for r in db.execute("SELECT word FROM entries"))
    return {ord(c) for c in text if "㐀" <= c <= "鿿"}


HANT_PUNCT = {ord(c) for c in "，。、！？；：「」『』（）《》〈〉—…·～"}


def hant_chars() -> set[int]:
    """繁體介面與詞典轉換後會出現的漢字（只給 zh-Hant 的兜底字體用）。"""
    from opencc import OpenCC

    tw, twd = OpenCC("s2twp"), OpenCC("s2tw")
    chars: set[int] = set(HANT_PUNCT)
    # 界面：源碼（i18n.js 裡已是繁體）逐字轉成繁體後收集。只收轉換結果，避免把簡體專用字形塞進來。
    for p in list(WEB.rglob("*.html")) + list(WEB.rglob("*.js")):
        for ch in p.read_text(encoding="utf-8"):
            if "一" <= ch <= "鿿":
                chars |= {ord(c) for c in tw.convert(ch) if "一" <= c <= "鿿"}
    # 詞典：只取中文欄位（英語詞的 translation / translation_zh；日語詞的 translation_zh 才是中文）
    for lang in ("en", "ja"):
        db = sqlite3.connect(ROOT / "shici" / "data" / f"dict_{lang}.db")
        cols = {r[1] for r in db.execute("PRAGMA table_info(entries)")}
        use = ("translation", "translation_zh") if lang == "en" else ("translation_zh",)
        for col in use:
            if col in cols:
                for (v,) in db.execute(f"SELECT {col} FROM entries WHERE {col} IS NOT NULL"):
                    chars |= {ord(c) for c in twd.convert(v) if "一" <= c <= "鿿"}
        scols = {r[1] for r in db.execute("PRAGMA table_info(sentences)")}
        if "zh" in scols:
            for (v,) in db.execute("SELECT zh FROM sentences WHERE zh IS NOT NULL"):
                chars |= {ord(c) for c in twd.convert(v) if "一" <= c <= "鿿"}
    return chars


def make(src: Path, out: str, unicodes: set[int], limits: dict, features=("kern", "mark", "mkmk", "ccmp", "locl")) -> None:
    font = TTFont(src)
    opts = subset.Options()
    opts.layout_features = list(features)
    opts.name_IDs = [1, 2, 3, 4, 6, 13, 14]
    opts.notdef_outline = True
    opts.hinting = False
    opts.drop_tables += ["vhea", "vmtx", "VVAR", "VORG", "STAT", "meta"]  # 横排用不到竖排度量
    sub = subset.Subsetter(opts)
    sub.populate(unicodes=sorted(unicodes))
    sub.subset(font)  # 先裁剪字符再固定字重范围，速度快很多
    font = instancer.instantiateVariableFont(font, limits)
    font.flavor = "woff2"
    font.save(OUT / out)
    have = set(font.getBestCmap())
    print(f"{out}: {(OUT / out).stat().st_size / 1024:.0f} KB, {len(have)} 字符, 缺 {len(unicodes - have)} 个")


if __name__ == "__main__":
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--src", type=Path)
    ap.add_argument("--hant-src", type=Path, help="只生成繁體兜底字體（NotoSerifTC / NotoSansTC）")
    a = ap.parse_args()
    OUT.mkdir(parents=True, exist_ok=True)
    if a.hant_src:
        find = lambda pat: next(p for p in a.hant_src.iterdir() if re.search(pat, p.name))  # noqa: E731
        chars = hant_chars()
        # 繁體兜底字體固定字重：可變字型換成靜態實例，woff2 約小一半；粗體由瀏覽器合成
        make(find(r"NotoSerifTC.*\.ttf$"), "serif-hant.woff2", chars, {"wght": 600})
        make(find(r"NotoSansTC.*\.ttf$"), "sans-hant.woff2", chars, {"wght": 400})
        # 少數日文新字體 / 生僻字在 TC 字型裡沒有，用 SC 字型補一個很小的補充檔
        missing = chars - set(TTFont(OUT / "serif-hant.woff2").getBestCmap())
        if missing:
            make(find(r"NotoSerifSC.*\.ttf$"), "serif-hant-x.woff2", missing, {"wght": 600})
            make(find(r"NotoSansSC.*\.ttf$"), "sans-hant-x.woff2", missing, {"wght": 400})
        raise SystemExit(0)
    if not a.src:
        ap.error("需要 --src 或 --hant-src")
    find = lambda pat: next(p for p in a.src.iterdir() if re.search(pat, p.name))  # noqa: E731
    make(find(r"NotoSerifSC.*\.ttf$"), "serif.woff2", LATIN | CJK_PUNCT | ui_chars(), {"wght": (500, 900)})
    make(find(r"NotoSerifJP.*\.ttf$"), "serif-jp.woff2", KANA | CJK_PUNCT | jlpt_chars(), {"wght": 700})
    make(find(r"Inter.*\.ttf$"), "sans.woff2", LATIN | IPA, {"opsz": 14, "wght": (300, 800)})
    make(find(r"JetBrainsMono.*\.ttf$"), "mono.woff2", LATIN, {"wght": (400, 700)})

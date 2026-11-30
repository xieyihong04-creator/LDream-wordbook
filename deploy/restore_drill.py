#!/usr/bin/env python3
"""恢復演練：把備份 repo 裡的 dump 還原成一份本機 SQLite，並用 Core 讀出學習進度。

用法：
    python deploy/restore_drill.py --dir /path/to/backups/2026-11-30 --db wb-u-xxxx
    python deploy/restore_drill.py --dir ... --db all
"""
from __future__ import annotations

import argparse
import gzip
import json
import sqlite3
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from shici.core import Core  # noqa: E402


def restore_one(folder: Path, name: str) -> dict:
    src = folder / f"{name}.sql.gz"
    if not src.exists():
        raise SystemExit(f"找不到備份：{src}")
    with gzip.open(src, "rt", encoding="utf-8") as f:
        script = f.read()
    tmp = Path(tempfile.mkdtemp())
    db = tmp / "user.db"
    con = sqlite3.connect(db)
    try:
        con.executescript(script)
        con.commit()
    finally:
        con.close()
    result = {"db": name, "bytes": src.stat().st_size}
    if name == "wb-auth":
        con = sqlite3.connect(db)
        try:
            result["users"] = con.execute("SELECT COUNT(*) FROM users").fetchone()[0]
            result["sessions"] = con.execute("SELECT COUNT(*) FROM sessions").fetchone()[0]
        finally:
            con.close()
    else:
        core = Core(tmp, db_url=None)
        try:
            q = lambda sql: core.db.execute(sql).fetchone()[0]  # noqa: E731
            result.update(items=q("SELECT COUNT(*) FROM items"), cards=q("SELECT COUNT(*) FROM cards"),
                          logs=q("SELECT COUNT(*) FROM logs"))
            result["home"] = core.call("home", {}).get("counts")
        finally:
            core.close()
    return result


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--dir", required=True)
    ap.add_argument("--db", default="all")
    a = ap.parse_args()
    folder = Path(a.dir)
    manifest = folder / "manifest.json"
    if manifest.exists():
        print("manifest:", json.dumps(json.loads(manifest.read_text()), ensure_ascii=False)[:800])
    targets = [p.name[:-7] for p in folder.glob("*.sql.gz")] if a.db == "all" else [a.db]
    if not targets:
        raise SystemExit("沒有可還原的備份")
    for name in sorted(targets):
        print("restore:", json.dumps(restore_one(folder, name), ensure_ascii=False))
    print("restore drill OK:", len(targets), "database(s)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

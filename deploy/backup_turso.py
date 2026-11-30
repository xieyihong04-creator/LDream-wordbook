#!/usr/bin/env python3
"""把 Turso 上所有用戶資料庫導出成 SQL dump，寫進備份資料夾。

只用標準函式庫 + shici.turso；不會把任何 token 寫進檔案或輸出。
"""
from __future__ import annotations

import argparse
import gzip
import json
import os
import shutil
import sys
import time
import urllib.request
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from shici.turso import TursoAdmin, TursoDB  # noqa: E402

KEEP_DAYS = 30


def literal(value) -> str:
    if value is None:
        return "NULL"
    if isinstance(value, bool):
        return "1" if value else "0"
    if isinstance(value, (int, float)):
        return repr(value)
    if isinstance(value, (bytes, bytearray, memoryview)):
        return "X'" + bytes(value).hex() + "'"
    return "'" + str(value).replace("'", "''") + "'"


def dump(client: TursoDB) -> tuple[str, dict]:
    _, schema = client.query(
        "SELECT type, name, sql FROM sqlite_master "
        "WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%' "
        "ORDER BY CASE type WHEN 'table' THEN 0 ELSE 1 END")
    tables = [name for typ, name, _ in schema if typ == "table"]
    out = ["PRAGMA foreign_keys=OFF;", "BEGIN TRANSACTION;"]
    for _typ, _name, sql in schema:
        out.append(sql.rstrip().rstrip(";") + ";")
    counts = {}
    for table in tables:
        cols, rows = client.query(f'SELECT * FROM "{table.replace(chr(34), chr(34) * 2)}"')
        counts[table] = len(rows)
        if not rows:
            continue
        head = f'INSERT INTO "{table}" (' + ",".join(f'"{c}"' for c in cols) + ") VALUES "
        for row in rows:
            out.append(head + "(" + ",".join(literal(v) for v in row) + ");")
    out.append("COMMIT;")
    return "\n".join(out) + "\n", counts


def ensure_private(repo: str, token: str) -> None:
    req = urllib.request.Request(f"https://api.github.com/repos/{repo}", headers={
        "Authorization": "Bearer " + token, "Accept": "application/vnd.github+json"})
    with urllib.request.urlopen(req, timeout=30) as r:
        data = json.loads(r.read())
    if not data.get("private"):
        raise SystemExit(f"拒絕備份：{repo} 不是 private repo")


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", required=True, help="備份根目錄（通常是備份 repo 的 backups/）")
    a = ap.parse_args()
    org = os.environ["TURSO_ORG"]
    api_token = os.environ["TURSO_API_TOKEN"]
    db_token = os.environ["TURSO_DB_TOKEN"]
    group = os.environ.get("TURSO_GROUP", "wordbook")
    repo = os.environ.get("BACKUP_REPO", "")
    gh = os.environ.get("GH_PAT", "")
    if repo and gh:
        ensure_private(repo, gh)

    admin = TursoAdmin(api_token, org, group)
    names = [d.get("Name") for d in admin.databases()]
    targets = sorted(n for n in names if n and (n == "wb-auth" or n.startswith("wb-u-")))
    if not targets:
        print("沒有找到任何用戶資料庫")
        return 0

    day = time.strftime("%Y-%m-%d", time.gmtime())
    out_dir = Path(a.out) / day
    out_dir.mkdir(parents=True, exist_ok=True)
    manifest = {"date": day, "databases": {}}
    for name in targets:
        host = next(d.get("Hostname") for d in admin.databases() if d.get("Name") == name)
        sql, counts = dump(TursoDB("https://" + host, db_token))
        path = out_dir / f"{name}.sql.gz"
        with gzip.open(path, "wt", encoding="utf-8") as f:
            f.write(sql)
        size = path.stat().st_size
        manifest["databases"][name] = {"counts": counts, "bytes": size}
        print(f"backup {name}: {sum(counts.values())} rows, {size} bytes")

    (out_dir / "manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=1), encoding="utf-8")

    cutoff = time.time() - KEEP_DAYS * 86400
    for d in Path(a.out).iterdir():
        if d.is_dir() and len(d.name) == 10:
            try:
                ts = time.mktime(time.strptime(d.name, "%Y-%m-%d"))
            except ValueError:
                continue
            if ts < cutoff:
                shutil.rmtree(d, ignore_errors=True)
                print("pruned", d.name)
    print("done", day, len(targets), "databases")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

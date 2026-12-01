"""用 node --test 跑前端出牌守門邏輯的回歸測試（沒有 node 的環境跳過）。"""
import shutil
import subprocess
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]


def test_review_guard_js():
    node = shutil.which("node")
    if not node:
        pytest.skip("node 未安裝，跳過前端守門邏輯測試")
    r = subprocess.run([node, "--test", str(ROOT / "tests" / "js" / "review_guard.test.mjs")],
                       capture_output=True, text=True, timeout=90)
    assert r.returncode == 0, r.stdout + r.stderr

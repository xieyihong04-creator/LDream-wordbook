"""複習回合不回捲：樂觀更新期間 next 不得立刻重複同一張卡，但到點的學習步驟要能重現。"""
from datetime import datetime, timedelta

import pytest

from shici.core import Core


class Clock:
    def __init__(self):
        self.t = datetime(2026, 11, 16, 9, 0).timestamp()

    def __call__(self):
        return self.t

    def add(self, **kw):
        self.t += timedelta(**kw).total_seconds()


@pytest.fixture
def core(tmp_path):
    clock = Clock()
    c = Core(tmp_path, clock=clock)
    c.clock_obj = clock
    yield c
    c.close()


def _add(core, terms):
    return [core.call("add_word", {"term": t, "definition": "n. 测试词"})["id"] for t in terms]


def test_one_word_library_does_not_repeat_immediately(core):
    wid = _add(core, ["zephyrus"])[0]
    n = core.call("next")
    assert n["card"]["id"] == wid

    # 模擬樂觀更新：評分送出但伺服器狀態還停在評分前，next 仍會端出同一張
    stale = core.call("next")
    assert stale["card"]["id"] == wid

    # 客戶端用 exclude + due_only 問：剛評分的詞不能再出
    r = core.call("next", {"exclude": [wid], "due_only": True})
    assert r["card"] is None

    # 學習步驟到點（1 分鐘後）仍會合法重現
    core.clock_obj.add(minutes=1, seconds=5)
    r = core.call("next", {"due_only": True})
    assert r["card"]["id"] == wid


def test_one_word_library_after_answer_waits_for_learning_step(core):
    wid = _add(core, ["quixotic"])[0]
    n = core.call("next")
    core.call("answer", {"id": wid, "rating": 1})       # 忘记 → 1 分钟后再来
    # answer 的回應仍可能提前端出同一張（舊行為）；新客戶端改用 due_only 自己問
    r = core.call("next", {"exclude": [wid], "due_only": True})
    assert r["card"] is None
    # 重新進入複習（不帶 exclude）也不能把還沒到點的卡提前端出
    assert core.call("next", {"due_only": True})["card"] is None
    core.clock_obj.add(seconds=61)
    r = core.call("next", {"due_only": True})
    assert r["card"]["id"] == wid


def test_seven_word_library_each_word_once_per_round(core):
    ids = set(_add(core, [f"word{i}" for i in range(7)]))
    seen = []
    for _ in range(7):
        r = core.call("next", {"due_only": True, "exclude": seen})
        assert r["card"] is not None
        assert r["card"]["id"] not in seen, "同一輪重複出牌"
        assert r["card"]["id"] in ids
        seen.append(r["card"]["id"])
        core.call("answer", {"id": r["card"]["id"], "rating": 3})

    # 這一輪的詞都排到未來（學習步驟），due_only 不提前端出
    r = core.call("next", {"due_only": True, "exclude": seen})
    assert r["card"] is None

    # 到點後，學習步驟合法重現
    core.clock_obj.add(minutes=15)
    r = core.call("next", {"due_only": True})
    assert r["card"] is not None and r["card"]["id"] in seen


def test_next_without_exclude_keeps_old_behaviour(core):
    wid = _add(core, ["soliloquy"])[0]
    core.call("next")
    # 舊客戶端只傳 last / 什麼都不傳：行為不變（仍可提前端出學習中的卡）
    n = core.call("next", {"last": wid})
    assert n["card"]["id"] == wid
    # 不合法的 exclude 不會讓 API 出錯
    n = core.call("next", {"exclude": ["x", None, 10 ** 12]})
    assert n["card"]["id"] == wid

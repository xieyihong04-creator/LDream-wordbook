import test from "node:test";
import assert from "node:assert/strict";

import { needsBarrier, excludeIds, acceptNext } from "../../shici/web/js/review-guard.mjs";

test("1 詞庫：answer 延遲 1.5 秒＋快速評分，不會立即重複同一張", async () => {
  let pending = 1;
  const card = { id: 7 };
  const history = [{ card, r: 1 }];
  const slow = new Promise((resolve) => setTimeout(() => { pending -= 1; resolve(); }, 1500));

  // 評分剛送出、伺服器狀態還停在評分前：必須先等 answer，且排除這張
  assert.equal(needsBarrier([], pending), true);
  assert.equal(acceptNext({ id: 7 }, { current: card, prefetch: [], history, pending }), null);
  assert.deepEqual(excludeIds({ current: card, prefetch: [], history, pending }), [7]);

  await slow;
  // 落地後用 due_only 問，伺服器回 null → 顯示「1 分鐘後再出現」，不是同一張
  assert.equal(needsBarrier([], pending), false);
  assert.equal(acceptNext(null, { current: card, prefetch: [], history, pending }), null);
});

test("7 詞庫：快速評分一輪，每張卡在本輪只會被接受一次", () => {
  const cards = Array.from({ length: 7 }, (_, i) => ({ id: i + 1 }));
  const history = [];
  let pending = 0;

  for (const card of cards) {
    pending += 1;
    history.push({ card, r: 3 });

    // 伺服器狀態落後時回傳剛評分的詞：一律拒絕
    assert.equal(acceptNext(card, { current: card, prefetch: [], history, pending }), null);
    // 之前評過的詞在 pending 期間也要拒絕
    for (const h of history.slice(0, -1)) {
      assert.equal(acceptNext(h.card, { current: card, prefetch: [], history, pending }), null);
    }
    // 還沒出現過的詞可以接受
    const fresh = cards.find((c) => !history.some((h) => h.card.id === c.id));
    if (fresh) {
      assert.equal(acceptNext(fresh, { current: card, prefetch: [], history, pending }), fresh);
    }
    pending -= 1;
  }

  assert.equal(history.length, 7);
  assert.equal(new Set(history.map((h) => h.card.id)).size, 7);
});

test("學習步驟到點後，同一個詞可以合法重現", () => {
  const card = { id: 9 };
  const due = { id: 9 };
  const history = [{ card, r: 1 }];
  // pending 已經清空：伺服器狀態可信，due_only 回傳的到期卡就是合法重現
  assert.deepEqual(excludeIds({ current: null, prefetch: [], history, pending: 0 }), []);
  assert.equal(acceptNext(due, { current: null, prefetch: [], history, pending: 0 }), due);
});

test("預取佇列與畫面上的詞永遠排除", () => {
  const current = { id: 1 }, queued = { id: 2 };
  const ex = excludeIds({ current, prefetch: [queued], history: [{ card: { id: 3 }, r: 1 }], pending: 0 });
  assert.deepEqual(ex.sort(), [1, 2]);
  assert.equal(acceptNext({ id: 2 }, { current, prefetch: [queued] }), null);
});

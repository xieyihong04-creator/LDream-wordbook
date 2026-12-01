// 複習出牌的純判斷邏輯（不碰 DOM，方便用 node --test 做回歸測試）。
// 背景：樂觀更新時 answer 還沒送到，伺服器仍把剛評分的詞當成到期；
// 直接拿 /api/next 的回應就會立刻重複同一張卡。

// 沒有預取緩衝、而且還有評分在飛時，要先等 answer 落地再問下一張。
export function needsBarrier(prefetch = [], pending = 0) {
  return prefetch.length === 0 && pending > 0;
}

// 要傳給 /api/next 的排除清單：
// - 畫面上的詞與已預取的詞永遠排除；
// - 只有評分還在飛（伺服器狀態可能落後）時，才排除整輪已評詞，避免把合法到點重現的詞也壓掉。
export function excludeIds({ current = null, prefetch = [], history = [], pending = 0 } = {}) {
  const ids = new Set();
  if (current?.id) ids.add(current.id);
  for (const c of prefetch) if (c?.id) ids.add(c.id);
  if (pending > 0) for (const h of history) if (h?.card?.id) ids.add(h.card.id);
  return [...ids];
}

// 伺服器回來的卡能不能顯示：剛評分的、已在佇列的、或狀態落後時重複的，一律不顯示。
export function acceptNext(card, { current = null, prefetch = [], history = [], pending = 0 } = {}) {
  if (!card) return null;
  const id = card.id;
  if (current?.id === id) return null;
  if (prefetch.some((c) => c.id === id)) return null;
  if (pending > 0 && history.some((h) => h.card?.id === id)) return null;
  return card;
}

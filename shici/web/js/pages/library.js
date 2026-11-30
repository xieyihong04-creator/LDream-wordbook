import { hant } from "../i18n.js";
// 词库：词书、我的词表、单词列表、单词详情、添加单词、导入词表。
import { api, speak } from "../api.js";
import { h, $, fill, icons, defBlock, exampleEl, toast, fail, openLayer, ask, fmtDue, pct, STATUS, debounce, bindTips, wordExtras } from "../ui.js";
import { app, refreshNav } from "../app.js";
import { curveChart } from "../charts.js";

const FILTERS = [["all", hant("全部")], ["new", hant("未学")], ["learning", hant("学习中")], ["young", hant("复习中")], ["mature", hant("已掌握")], ["suspended", hant("已搁置")]];
const PAGE = 60;

export async function mount(root) {
  const S = { q: "", filters: new Set(), source: null, sort: "due", offset: 0, total: 0, now: Date.now() / 1000,
              selecting: false, sel: new Set(), last: -1 };
  const filterParam = () => (S.filters.size ? [...S.filters] : "all");
  const booksEl = h("div", { class: "books scroll" });
  let booksShown = false;
  const wordsEl = h("div", { class: "words scroll" });
  const headEl = h("div", { class: "words-head rise", style: { "--i": 3 } }, [hant("单词"), hant("读音"), hant("释义"), hant("状态"), hant("下次复习")].map((t) => h("span", { class: "label", text: t })));
  // 列表右边有滚动条，会比表头窄一截；量出滚动条宽度补到表头和排序按钮上，
  // 让表头的线、每一行（包括悬停高亮）和排序按钮右端对齐
  const alignHead = () => { headEl.style.marginRight = sortSeg.style.marginRight = Math.max(0, wordsEl.offsetWidth - wordsEl.clientWidth) + "px"; };
  const ro = new ResizeObserver(alignHead);
  ro.observe(wordsEl);
  const titleEl = h("h2", { class: "h2", text: hant("全部单词") });
  const countEl = h("span", { class: "label" });
  // 手机上词书列表放不下：顶部放一张“当前词书”卡片，点开后从底部弹出完整的词书列表（就是电脑版左栏那份）
  const phone = () => matchMedia("(max-width: 720px)").matches;
  const pickTitle = h("b", { class: "pick-t", text: hant("全部单词") }), pickMeta = h("span", { class: "pick-m" });
  const pickEl = h("button", { class: "book-pick rise", style: { "--i": 1 }, onclick: () => openPicker() },
    h("span", { class: "pick-txt" }, h("span", { class: "label", text: hant("BOOK · 当前词书") }), pickTitle, pickMeta),
    h("span", { class: "pick-go" }, hant("切换"), h("i", { html: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 6l6 6-6 6"/></svg>' })));
  let sheet = null;
  function openPicker() {
    const home = booksEl.parentNode;
    sheet = openLayer("sheet", (close) => [
      h("div", { class: "sheet-head" }, h("i", { class: "grab" }),
        h("div", {}, h("span", { class: "label", text: hant("BOOKS · 词书") }), h("h3", { class: "h2", text: hant("选择词书") })),
        h("button", { class: "icon-btn", "aria-label": hant("关闭"), html: icons.close, onclick: close })),
      h("p", { class: "sheet-tip", text: hant("点一本词书查看它的单词；点右边的按钮加入或移出学习计划。") }),
      h("div", { class: "sheet-body scroll" }, booksEl),
    ], { onClose: () => { home.append(booksEl); sheet = null; } });
  }
  // 筛选标签可以同时选几个（比如“未学 + 学习中”）；点“全部”清空
  const chips = h("div", { class: "chips" }, FILTERS.map(([k, t]) => h("button", { class: "chip" + (k === "all" ? " on" : ""), "data-f": k, text: t,
    onclick: () => {
      if (k === "all") S.filters.clear(); else if (S.filters.has(k)) S.filters.delete(k); else S.filters.add(k);
      [...chips.children].forEach((c) => c.classList.toggle("on", c.dataset.f === "all" ? !S.filters.size : S.filters.has(c.dataset.f)));
      loadWords(true);
    } })));
  // 手机上：上面那排标签太挤还要横着滑，换成排序右边的一个下拉菜单（可以多选，和标签是同一套逻辑）
  const fLabel = h("span");
  const fItems = FILTERS.map(([k, t]) => h("button", { class: "fitem", "data-f": k, onclick: (e) => {
    e.stopPropagation();
    chips.querySelector(`[data-f="${k}"]`).click();
    if (k === "all") closeMenu();
  } }, h("span", { text: t }), h("i", { class: "tick" })));
  const fMenu = h("div", { class: "fmenu", role: "menu" }, fItems);
  const syncFilter = () => {
    const on = FILTERS.filter(([k]) => S.filters.has(k));
    fLabel.textContent = !on.length ? hant("全部状态") : on.length === 1 ? on[0][1] : hant`${on[0][1]} 等 ${on.length} 项`;
    fItems.forEach((b) => b.classList.toggle("on", b.dataset.f === "all" ? !on.length : S.filters.has(b.dataset.f)));
    fBtn.classList.toggle("active", !!on.length);
  };
  const closeMenu = () => { fWrap.classList.remove("open"); document.removeEventListener("pointerdown", outside, true); };
  const outside = (e) => { if (!fWrap.contains(e.target)) closeMenu(); };
  const fBtn = h("button", { class: "fbtn", "aria-haspopup": "menu", onclick: () => {
    if (fWrap.classList.contains("open")) return closeMenu();
    // 下面放不下（离底部标签栏太近）就往上展开
    const r = fBtn.getBoundingClientRect(), tabs = document.querySelector("#tabs")?.getBoundingClientRect().top ?? innerHeight;
    fWrap.classList.toggle("up", r.bottom + fMenu.offsetHeight + 70 > tabs);
    fWrap.classList.add("open");
    document.addEventListener("pointerdown", outside, true);
  } }, fLabel, h("i", { html: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 9l6 6 6-6"/></svg>' }));
  const fWrap = h("div", { class: "fwrap" }, fBtn, fMenu);
  chips.addEventListener("click", () => syncFilter());
  syncFilter();
  const search = h("input", { class: "field", type: "search", placeholder: hant("搜索单词"), "aria-label": hant("搜索单词") });
  search.addEventListener("input", debounce(() => { S.q = search.value; loadWords(true); }));
  // 搜索范围（手机版显示在搜索框右边）：在所有词里搜，还是只在当前选的词书里搜。电脑版不显示，保持只搜当前词书
  S.scope = phone() ? "all" : "book";
  const scopeSeg = h("div", { class: "sscope", role: "group", "aria-label": hant("搜索范围") }, [["all", hant("全部")], ["book", hant("本书")]].map(([k, t]) =>
    h("button", { "data-k": k, class: S.scope === k ? "on" : "", text: t, title: k === "all" ? hant("在所有词里搜索") : hant("只在当前词书里搜索"), onclick: () => {
      S.scope = k; [...scopeSeg.children].forEach((b) => b.classList.toggle("on", b.dataset.k === k));
      search.placeholder = k === "all" ? hant("在全部单词里搜索") : hant("在当前词书里搜索");
      if (S.q) loadWords(true);
    } })));
  const searchBox = h("div", { class: "search" }, h("span", { html: icons.search }), search, scopeSeg);
  const syncScope = () => {
    searchBox.classList.toggle("scoped", S.source !== null);  // 选的是“全部单词”时两种范围一样，不显示切换
    search.placeholder = S.source === null ? hant("搜索单词") : S.scope === "all" ? hant("在全部单词里搜索") : hant("在当前词书里搜索");
  };
  const sortSeg = h("div", { class: "seg" }, [["due", hant("到期")], ["term", hant("字母")], ["added", hant("最近添加")]].map(([k, t]) =>
    h("button", { class: k === "due" ? "on" : "", text: t, onclick: (e) => { S.sort = k; [...sortSeg.children].forEach((b) => b.classList.toggle("on", b === e.target)); loadWords(true); } })));

  // ---- 多选：勾选一批词，一起优先学 / 搁置 / 恢复 / 重新学 / 删除 ----
  const multiBtn = h("button", { class: "chip multi", title: hant("勾选多个词一起操作（按住 Shift 点击可以连选）"), onclick: () => setSelecting(!S.selecting) }, h("i"), h("span", { text: hant("多选") }));
  const cntEl = h("b", { text: "0" });
  const bulkBtns = {};
  const bulkBtn = (key, text, cls) => (bulkBtns[key] = h("button", { class: cls || "", "data-k": key, text, onclick: () => bulk(key) }));
  const allBtn = h("button", { text: hant("全选"), onclick: () => selectAll() });
  const bulkbar = h("div", { class: "bulkbar", "data-sfx": "bar" },
    h("span", { class: "cnt" }, hant("已选"), cntEl, hant("个")), allBtn, h("span", { class: "sepv" }),
    bulkBtn("prioritize", hant("优先学")), bulkBtn("suspend", hant("搁置")), bulkBtn("resume", hant("恢复")), bulkBtn("reset", hant("重新学")), bulkBtn("delete", hant("删除"), "warn"),
    h("span", { class: "sepv" }), h("button", { text: hant("完成"), onclick: () => setSelecting(false) }));
  let mainEl;
  function setSelecting(on) {
    S.selecting = on; S.last = -1;
    app.backHook = on ? () => setSelecting(false) : null;  // 安卓返回键先退出多选
    if (!on) S.sel.clear();
    mainEl.classList.toggle("selecting", on);
    mainEl.parentElement.classList.toggle("selecting", on);
    multiBtn.classList.toggle("on", on);
    multiBtn.lastChild.textContent = on ? hant("退出多选") : hant("多选");
    paintSel();
  }
  function paintSel() {
    if (S.selecting) cntEl.textContent = S.sel.size.toLocaleString("en-US");  // 退出多选时不把数字改成 0（栏正在淡出）
    for (const b of Object.values(bulkBtns)) b.disabled = !S.sel.size;
    const allOn = S.total && S.sel.size >= S.total;
    allBtn.textContent = allOn ? hant("全不选") : phone() ? hant("全选") : hant`全选 ${S.total.toLocaleString("en-US")} 个`;  // 手机上不写个数，一排放得下
    for (const r of wordsEl.querySelectorAll(".word-row")) r.classList.toggle("picked", S.sel.has(+r.dataset.id));
  }
  function pick(row, e) {
    const rows = [...wordsEl.querySelectorAll(".word-row")], i = rows.indexOf(row), id = +row.dataset.id;
    if (e.shiftKey && S.last >= 0 && S.last < rows.length) {      // Shift 连选：从上次点的那一行到这一行
      const on = !S.sel.has(id), [a, b] = [Math.min(S.last, i), Math.max(S.last, i)];
      for (let k = a; k <= b; k++) on ? S.sel.add(+rows[k].dataset.id) : S.sel.delete(+rows[k].dataset.id);
    } else if (S.sel.has(id)) S.sel.delete(id); else S.sel.add(id);
    S.last = i;
    paintSel();
  }
  // 长按一个词：进入多选并选中它（手机上没有“多选”按钮，靠长按；电脑上也能用）
  let holdT = 0, holdXY = null;
  const cancelHold = () => { clearTimeout(holdT); holdT = 0; };
  wordsEl.addEventListener("pointerdown", (e) => {
    const row = e.target.closest(".word-row");
    S.held = false;  // 长按后手机有时不再触发 click，下一次按下时清掉标记，免得吞掉下一次点击
    if (!row || e.button > 0) return;
    holdXY = [e.clientX, e.clientY];
    cancelHold();
    holdT = setTimeout(() => {
      holdT = 0; S.held = true;
      if (!S.selecting) setSelecting(true);
      if (!S.sel.has(+row.dataset.id)) pick(row, {});
      if (app.settings.haptic) try { window.ShiciAndroid?.vibrate("hard"); } catch { /* 旧版外壳 */ }
    }, 460);
  });
  wordsEl.addEventListener("pointermove", (e) => { if (holdT && Math.hypot(e.clientX - holdXY[0], e.clientY - holdXY[1]) > 8) cancelHold(); });
  for (const t of ["pointerup", "pointercancel", "pointerleave"]) wordsEl.addEventListener(t, cancelHold);
  wordsEl.addEventListener("contextmenu", (e) => { if (e.target.closest(".word-row")) e.preventDefault(); });
  async function selectAll() {
    try {
      if (S.total && S.sel.size >= S.total) S.sel.clear();
      else S.sel = new Set((await api("item_ids", { q: S.q, filter: filterParam(), source: S.source })).ids);   // 包括还没滚动加载出来的
      paintSel();
    } catch (e) { fail(e); }
  }
  async function bulk(action) {
    const n = S.sel.size, ids = [...S.sel];
    if (!n) return;
    const sure = { reset: [hant("重新学这 ") + n + hant(" 个词？"), hant("它们的学习记录会清零，当作新词重新出现。"), { ok: hant("重新学") }],
                   delete: [hant("删除这 ") + n + hant(" 个词？"), hant("这些词和它们的学习记录会从词库里删掉，不能恢复。"), { ok: hant("删除"), danger: true }] }[action];
    if (sure && !(await ask(...sure))) return;
    try {
      await api("items_bulk", { ids, action });
      toast({ prioritize: hant`${n} 个词已排到新词最前面`, suspend: hant`已搁置 ${n} 个词，不会再出现在复习里`, resume: hant`已恢复 ${n} 个词`,
              reset: hant`${n} 个词已重置为新词`, delete: hant`已删除 ${n} 个词` }[action]);
      S.sel.clear(); S.last = -1;
      await reload();
    } catch (e) { fail(e); }
  }

  root.append(h("div", { class: "library" },
    h("aside", { class: "lib-side" },
      h("div", { class: "rise" }, h("span", { class: "label", html: hant("<b>02</b> / LIBRARY<span class=\"sep\">·</span>词库") })),
      h("div", { class: "acts rise", style: { "--i": 1 } },
        h("button", { class: "btn sm", onclick: () => addWordModal(reload) }, hant("＋ 添加单词")),
        h("button", { class: "btn ghost sm", onclick: () => importModal(reload) }, hant("导入词表"))),
      pickEl, booksEl),
    h("div", { class: "lib-main" },
      h("div", { class: "lib-head rise", style: { "--i": 1 } }, h("div", {}, countEl, titleEl), multiBtn),
      h("div", { class: "lib-tools rise", style: { "--i": 2 } }, searchBox, chips, sortSeg, fWrap),
      headEl,
      wordsEl, bulkbar)));
  mainEl = root.querySelector(".lib-main");
  syncScope();
  // 手机上搜索框放到最上面（标题下面、添加单词按钮上面）
  if (phone()) {
    root.querySelector(".lib-side > .rise").after(h("div", { class: "lib-search rise", style: { "--i": 1 } }, searchBox));
    // 当前词书卡片、添加/导入按钮固定在最下面（单词列表在中间单独滚动）
    const acts = root.querySelector(".lib-side .acts");
    acts.classList.remove("rise"); pickEl.classList.remove("rise");
    root.querySelector(".library").append(h("div", { class: "lib-dock rise", style: { "--i": 3 } }, pickEl, h("div", { class: "acts-wrap" }, acts, bulkbar)));  // 多选栏正好盖在两个按钮的位置上，大小一样
  }
  app.keyHandler = (e, typing) => {
    if (!S.selecting) return false;
    if (e.key === "Escape") { setSelecting(false); return true; }
    if (!typing && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "a") { selectAll(); return true; }
    return false;
  };

  async function loadBooks() {
    const d = await api("books");
    const row = (b, src, isBook) => {
      const p = b.in_plan ? b.learned / b.in_plan : 0;
      const el = h("div", { class: "book" + (S.source === src ? " sel" : ""), onclick: () => select(src, b.title) },
        h("div", { class: "t" }, h("span", { text: b.title, title: b.title }), isBook && b.subtitle !== b.title ? h("small", { text: b.subtitle }) : null),
        h("div", { class: "m", text: b.enabled === false ? hant`${b.count.toLocaleString("en-US")} 词` : hant`已学 ${b.learned} / ${b.in_plan.toLocaleString("en-US")}` }),
        h("button", { class: "plan" + (b.enabled !== false && isBook ? " on" : ""), text: b.enabled !== false ? (isBook ? hant("计划中") : hant("移出")) : hant("加入计划"),
          title: b.enabled !== false ? hant("点击移出学习计划（学过的词会保留）") : hant("加入学习计划"),
          onclick: (e) => { e.stopPropagation(); toggle(b, src, isBook, e.target); } }),
        h("div", { class: "bar" }, h("i")));
      requestAnimationFrame(() => el.style.setProperty("--p", p));
      return el;
    };
    const en = d.books.filter((b) => b.lang === "en"), ja = d.books.filter((b) => b.lang === "ja");
    const cur = S.source === null ? null : [...d.lists.map((b) => [b.id, b]), ...d.books.map((b) => ["book:" + b.id, b])].find(([k]) => k === S.source)?.[1];
    const inPlan = d.lists.length + d.books.filter((b) => b.enabled !== false).length;
    pickTitle.textContent = cur ? cur.title : hant("全部单词");
    pickMeta.textContent = !cur ? (inPlan ? hant`${inPlan} 本在学习计划中 · 共 ${d.lists.length + d.books.length} 本可选` : hant`还没有词书在计划中 · 共 ${d.books.length} 本可选`)
      : cur.enabled === false ? hant`${cur.count.toLocaleString("en-US")} 词 · 未加入计划` : hant`已学 ${cur.learned} / ${cur.in_plan.toLocaleString("en-US")}`;
    fill(booksEl, 
      h("div", { class: "book" + (S.source === null ? " sel" : ""), onclick: () => select(null, hant("全部单词")) }, h("div", { class: "t", text: hant("全部单词") }), h("div", { class: "m", text: hant("词库里的所有词") })),
      d.lists.length ? [h("h4", { class: "label", text: hant("我的词表") }), d.lists.map((b) => row(b, b.id, false))] : null,
      h("h4", { class: "label", text: hant("英语词书") }), en.map((b) => row(b, "book:" + b.id, true)),
      h("h4", { class: "label", text: hant("日语词书 · JLPT") }), ja.map((b) => row(b, "book:" + b.id, true)));
    // 第一次进入词库时，侧栏的词书和右边的单词行一样依次浮现；之后刷新（加入/移出计划）不再重播
    if (!booksShown) {
      booksShown = true;
      [...booksEl.children].forEach((el, i) => {
        el.classList.add("rise");
        el.style.setProperty("--i", Math.min(i + 2, 14));
        el.style.animationDuration = ".6s";
        const done = (e) => {
          if (e.target !== el) return;
          el.removeEventListener("animationend", done);
          el.classList.remove("rise"); el.style.removeProperty("--i"); el.style.animationDuration = "";
        };
        el.addEventListener("animationend", done);
      });
    }
  }

  async function toggle(b, src, isBook, btn) {
    btn.disabled = true;
    try {
      if (b.enabled === false) {
        const r = await api("book_enable", { id: b.id });
        toast(hant`《${b.title}》已加入计划，新增 ${r.added} 词`);
      } else {
        const r = await api("source_remove", { id: src });
        toast(hant`已移出《${b.title}》：删除 ${r.removed} 个没学过的词${r.kept ? hant`，保留 ${r.kept} 个学过的` : ""}`);
        if (S.source === src) { S.source = null; titleEl.textContent = hant("全部单词"); }
      }
      await reload();
    } catch (e) { fail(e); btn.disabled = false; }
  }

  function select(src, title) {
    sheet?.close();
    S.source = src;
    syncScope();
    titleEl.textContent = title;
    [...booksEl.querySelectorAll(".book")].forEach((el) => el.classList.remove("sel"));
    loadBooks();
    loadWords(true);
  }

  async function loadWords(reset) {
    if (reset) { S.offset = 0; wordsEl.scrollTop = 0; }
    const d = await api("items", { q: S.q, filter: filterParam(), source: S.q && S.scope === "all" ? null : S.source, sort: S.sort, offset: S.offset, limit: PAGE });
    S.total = d.total; S.now = Date.now() / 1000;
    countEl.textContent = `${d.total.toLocaleString("en-US")} WORDS`;
    const rows = d.items.map((it, i) => h("button", { class: "word-row rise" + (S.sel.has(it.id) ? " picked" : ""), "data-id": it.id,
      style: { "--i": Math.min(i, 14), "--d": "0ms", "animation-duration": ".5s" }, onclick: (e) => { if (S.held) { S.held = false; return; } S.selecting ? pick(e.currentTarget, e) : detail(it.id); } },
      h("i", { class: "ck" }), h("span", { class: "w", lang: it.lang, text: it.term }), h("span", { class: "r", text: it.reading }), h("span", { class: "d", text: it.definition }),
      h("span", { class: "s" }, h("i", { class: "dot " + it.status }), STATUS[it.status]),
      h("span", { class: "due", text: it.status === "new" || it.status === "suspended" ? "—" : fmtDue(it.due, S.now) })));
    if (reset) fill(wordsEl, rows); else { $(".more", wordsEl)?.remove(); wordsEl.append(...rows); }
    S.offset += d.items.length;
    if (S.selecting) paintSel();
    if (!d.total) {
      fill(wordsEl, h("div", { class: "empty" }, h("p", { class: "h3", text: S.q || S.filters.size ? hant("没有符合条件的词") : hant("这里还没有词") }),
        h("p", { text: S.q || S.filters.size ? hant("换个搜索词或筛选条件试试。") : phone() ? hant("选一本词书加入学习计划，或者添加、导入自己的词。") : hant("在左边把一本词书加入计划，或者添加、导入自己的词。") }),
        !S.q && !S.filters.size && phone() ? h("button", { class: "btn sm", style: { "margin-top": "18px" }, onclick: () => openPicker() }, hant("选择词书")) : null));
    } else if (S.offset < d.total) {
      wordsEl.append(h("button", { class: "btn ghost sm more", onclick: () => loadWords(false) }, hant`再显示 ${Math.min(PAGE, d.total - S.offset)} 个`));
    }
  }

  async function reload() { await Promise.all([loadBooks(), loadWords(true)]); refreshNav(); }
  const detail = (id) => itemDrawer(id, () => { loadBooks(); loadWords(true); refreshNav(); });
  await reload();
  alignHead();
  return () => ro.disconnect();
}

// ------------------------------------------------------------------ 单词详情
export async function itemDrawer(id, onChange) {
  let it;
  try { it = await api("item", { id }); } catch (e) { return fail(e); }
  let dirty = false;
  const save = async (patch, msg) => { try { it = await api("item_update", { id, ...patch }); dirty = true; if (msg) toast(msg); render(); } catch (e) { fail(e); } };
  const body = h("div", { class: "drawer-body scroll" });
  const foot = h("div", { class: "drawer-foot" });
  const layer = openLayer("drawer", (close) => [
    h("div", { class: "drawer-head" }, h("span", { class: "label", text: hant("WORD · 单词详情") }), h("button", { class: "icon-btn", "aria-label": hant("关闭"), html: icons.close, onclick: close })),
    body, foot], { onClose: () => dirty && onChange?.() });
  bindTips(layer.box);

  function render() {
    const c = it.card, now = Date.now() / 1000;
    const def = h("textarea", { class: "field", rows: 3, placeholder: hant("留空则使用内置词典的释义") });
    def.value = it.custom_definition ? it.definition : "";
    const note = h("textarea", { class: "field", rows: 2, placeholder: hant("写一句帮自己记住它的话…") });
    note.value = it.note;
    const exEn = h("input", { class: "field", placeholder: hant("例句（原文）") }), exZh = h("input", { class: "field", placeholder: hant("译文（可不填）"), style: { "margin-top": "8px" } });
    const kv = (k, v) => h("div", {}, h("span", { class: "label", text: k }), h("span", { class: "num", text: v }));
    fill(body, 
      h("span", { class: "label", style: { display: "flex", gap: "8px", "align-items": "center", "margin-top": "14px" } }, h("i", { class: "dot " + it.status }), STATUS[it.status], it.sources.length ? " · " + it.sources.join(" / ") : ""),
      h("h2", { class: "term", lang: it.lang, text: it.term }),
      h("div", { class: "reading" }, it.reading ? (it.lang === "ja" ? it.reading : `/${it.reading}/`) : "",
        h("button", { class: "icon-btn", "aria-label": hant("朗读"), html: icons.speaker, onclick: () => speak(it.term, it.lang) })),
      h("section", {}, h("span", { class: "label", text: hant("DEFINITION · 释义") }), defBlock(it.definition, 12, { style: { "max-height": "none" } }),
        it.auto_def ? h("p", { class: "auto-def", text: hant("这条中文释义是程序自动匹配的，仅供参考。") }) : null),
      wordExtras(it) ? h("section", {}, h("span", { class: "label", text: hant("WORD FAMILY · 词根与近反义") }), wordExtras(it)) : null,
      c ? h("section", {}, h("span", { class: "label", text: hant("MEMORY · 记忆状态") }),
        h("div", { class: "kv" }, kv(hant("现在还记得"), pct(c.recall)), kv(hant("稳定度"), c.stability < 10 ? c.stability.toFixed(1) + hant(" 天") : Math.round(c.stability) + hant(" 天")),
          kv(hant("下次复习"), fmtDue(c.due, now)), kv(hant("复习 / 遗忘"), `${c.reps} / ${c.lapses}`)),
        h("div", { class: "chart", style: { padding: "18px 0 0" } }, curveChart(c.curve, { retention: c.retention, height: 200, width: 490,
          marks: [{ t: c.elapsed_days, label: hant("现在"), accent: true }, ...(c.due_days > c.elapsed_days + c.span * 0.06 ? [{ t: c.due_days, label: hant("下次复习") }] : [])] })),
        it.logs.length ? h("div", { style: { "margin-top": "14px" } }, h("span", { class: "label", style: { display: "block", "margin-bottom": "10px" }, text: hant("最近的评分（新 → 旧）") }),
          h("div", { class: "hist" }, it.logs.map((l) => h("i", { class: "r" + l.rating, "data-tip": `${new Date(l.ts * 1000).toLocaleDateString("zh-CN")}<br>${["", hant("忘记"), hant("模糊"), hant("认识"), hant("太简单")][l.rating]}${l.mode === "spell" ? hant(" · 拼写") : ""}` })))) : null) : null,
      h("section", {}, h("span", { class: "label", text: hant("EXAMPLES · 例句") }),
        it.examples.length ? it.examples.map((ex, i) => {
          const el = exampleEl(ex, it.term, it.lang);
          if (i < it.my_examples.length) el.append(h("button", { class: "link", style: { "margin-top": "4px" }, text: hant("删除这条"), onclick: () => save({ examples: it.my_examples.filter((_, j) => j !== i) }, hant("例句已删除")) }));
          return el;
        }) : h("p", { class: "mute small", text: hant("暂时没有例句。") }),
        h("div", { style: { "margin-top": "12px" } }, exEn, exZh,
          h("button", { class: "btn ghost sm", style: { "margin-top": "10px" }, onclick: () => exEn.value.trim() ? save({ examples: [...it.my_examples, { en: exEn.value, zh: exZh.value }] }, hant("例句已添加")) : exEn.focus() }, hant("添加例句")))),
      h("section", {}, h("span", { class: "label", text: hant("MEMO · 助记") }), note),
      h("section", {}, h("span", { class: "label", text: hant("CUSTOM · 自定义释义") }), def,
        h("button", { class: "btn sm", style: { "margin-top": "12px" }, onclick: () => save({ note: note.value, definition: def.value }, hant("已保存")) }, hant("保存助记和释义"))));
    fill(foot, 
      h("button", { class: "btn ghost sm", onclick: () => save({ suspended: !it.suspended }, it.suspended ? hant("已恢复，会重新出现在复习里") : hant("已搁置，不会再出现在复习里")) }, it.suspended ? hant("恢复学习") : hant("搁置（已经很熟）")),
      c ? h("button", { class: "btn ghost sm", onclick: async () => (await ask(hant("重新学这个词？"), hant("它的学习记录会清零，当作新词重新出现。"), { ok: hant("重新学") })) && save({ reset: true }, hant("已重置为新词")) }, hant("重新学")) : null,
      h("button", { class: "btn danger sm", style: { "margin-left": "auto" }, onclick: async () => {
        if (!(await ask(hant`删除「${it.term}」？`, hant("这个词和它的学习记录会从词库里删掉，不能恢复。"), { ok: hant("删除"), danger: true }))) return;
        try { await api("item_delete", { ids: [id] }); dirty = true; toast(hant("已删除")); layer.close(); } catch (e) { fail(e); } } }, hant("删除")));
  }
  render();
}

// ------------------------------------------------------------------ 添加单词
function addWordModal(onDone) {
  let lang = "auto", added = 0;
  const term = h("input", { class: "big-input", placeholder: hant("输入单词"), autofocus: true, autocomplete: "off", spellcheck: "false" });
  const reading = h("input", { class: "field", placeholder: hant("音标或假名（可不填）") });
  const def = h("textarea", { class: "field", rows: 3, placeholder: hant("释义。词典里有的词会自动填上，可以改。") });
  const note = h("input", { class: "field", placeholder: hant("助记（可不填）") });
  const sugg = h("div", { class: "sugg" });
  const status = h("span", { class: "label grow" });
  let auto = { def: "", reading: "" };
  const lookup = debounce(async () => {
    const t = term.value.trim();
    if (!t) { fill(sugg, ); status.textContent = ""; return; }
    try {
      const r = await api("lookup", { term: t, lang });
      if (term.value.trim() !== t) return;
      const e = r.entry && r.entry.word.toLowerCase() === t.toLowerCase() ? r.entry : null;
      if (def.value === auto.def) { def.value = auto.def = e?.translation || ""; }
      if (reading.value === auto.reading) { reading.value = auto.reading = e?.phonetic || ""; }
      status.textContent = r.exists ? hant("已经在词库里了") : e ? hant("词典里有这个词") : (r.entry ? hant`词典里有它的原形 ${r.entry.word}` : hant("词典里没有，请自己填释义"));
      fill(sugg, ...r.suggest.filter((s) => s.word.toLowerCase() !== t.toLowerCase()).map((s) => h("button", { class: "chip", text: s.word, onclick: () => { term.value = s.word; lookup(); term.focus(); } })));
    } catch (e) { fail(e); }
  }, 180);
  term.addEventListener("input", lookup);
  const submit = async () => {
    try {
      const r = await api("add_word", { term: term.value, lang, reading: reading.value, definition: def.value, note: note.value });
      toast(r.added ? hant`已添加「${r.term}」` : hant`「${r.term}」已在词库里，已提到前面优先学`);
      added++;
      term.value = def.value = reading.value = note.value = ""; auto = { def: "", reading: "" };
      fill(sugg, ); status.textContent = ""; term.focus();
    } catch (e) { fail(e); }
  };
  const seg = h("div", { class: "seg" }, [["auto", hant("自动")], ["en", hant("英语")], ["ja", hant("日语")]].map(([k, t]) =>
    h("button", { class: k === "auto" ? "on" : "", text: t, onclick: (e) => { lang = k; [...seg.children].forEach((b) => b.classList.toggle("on", b === e.target)); lookup(); } })));
  openLayer("modal", (close) => {
    const form = h("form", { onsubmit: (e) => { e.preventDefault(); submit(); } },
      h("div", { class: "modal-head" }, h("div", {}, h("span", { class: "label", text: hant("ADD · 添加单词") }), h("h3", { class: "h2", style: { "margin-top": "10px" }, text: hant("加一个生词") })),
        h("button", { class: "icon-btn", type: "button", "aria-label": hant("关闭"), html: icons.close, onclick: close })),
      h("div", { class: "modal-body" },
        h("div", { class: "form-row" }, term, sugg),
        h("div", { class: "form-row" }, h("span", { class: "label", text: hant("语言") }), seg),
        h("div", { class: "form-row" }, h("span", { class: "label", text: hant("读音") }), reading),
        h("div", { class: "form-row" }, h("span", { class: "label", text: hant("释义") }), def),
        h("div", { class: "form-row" }, h("span", { class: "label", text: hant("助记") }), note)),
      h("div", { class: "modal-foot" }, status, h("button", { class: "btn ghost sm", type: "button", onclick: close }, hant("完成")), h("button", { class: "btn sm", type: "submit" }, hant("添加"), h("kbd", { text: "ENTER" }))));
    def.addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); submit(); } });
    return form;
  }, { onClose: () => added && onDone() });
}

// ------------------------------------------------------------------ 导入词表
function importModal(onDone) {
  let imported = false, preview = null, withMissing = false;
  const body = h("div", { class: "modal-body" });
  const foot = h("div", { class: "modal-foot" });
  const file = h("input", { type: "file", accept: ".txt,.csv,.tsv,.xlsx", style: { display: "none" } });
  const name = h("input", { class: "field", placeholder: hant("给这个词表起个名字") });

  const read = (f) => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result.split(",")[1] || ""); r.onerror = rej; r.readAsDataURL(f); });
  async function take(f) {
    if (!f) return;
    if (f.size > 8e6) return toast(hant("文件太大了（上限 8 MB）"));
    try {
      preview = await api("import_preview", { filename: f.name, data: await read(f) });
      if (!preview.total) return toast(hant("没有在文件里找到单词"));
      name.value = f.name.replace(/\.[^.]+$/, "");
      step2();
    } catch (e) { fail(e); }
  }
  file.addEventListener("change", () => take(file.files[0]));

  function step1() {
    const drop = h("div", { class: "drop", tabindex: 0, onclick: () => file.click(), onkeydown: (e) => e.key === "Enter" && file.click() },
      h("span", { html: icons.upload }), h("b", { text: app.info.android ? hant("点击选择文件") : hant("点击选择文件，或把文件拖到这里") }), h("span", { class: "small mute", text: hant("支持 .txt  .csv  .tsv  .xlsx") }));
    drop.addEventListener("dragover", (e) => { e.preventDefault(); drop.classList.add("over"); });
    drop.addEventListener("dragleave", () => drop.classList.remove("over"));
    drop.addEventListener("drop", (e) => { e.preventDefault(); drop.classList.remove("over"); take(e.dataTransfer.files[0]); });
    fill(body, drop, file,
      h("p", { class: "small mute", style: { "margin-top": "16px" }, html: hant("每行一个单词就可以，释义会从内置词典自动补上。<br>也可以写成“单词 + 释义”两列（用制表符、逗号或两个以上空格隔开），带表头的表格会自动识别列。") }));
    fill(foot, );
  }

  function step2() {
    const usable = () => preview.rows.filter((r) => r.ok || withMissing);  // 已在词库的词也算：会归到这个词表并提前学
    const btn = h("button", { class: "btn sm" });
    const refresh = () => { const n = usable().length; btn.textContent = hant`导入 ${n} 个词`; btn.disabled = !n; };
    const sum = (n, t) => h("span", {}, h("b", { class: "num", text: n }), t);
    const chk = h("button", { class: "toggle", role: "switch", "aria-checked": "false", "aria-label": hant("也导入缺释义的词"),
      onclick: () => { withMissing = !withMissing; chk.setAttribute("aria-checked", withMissing); refresh(); } });
    fill(body, 
      h("div", { class: "sumline small mute" }, sum(preview.total, hant("个词")), sum(preview.found, hant("个有释义")), sum(preview.missing, hant("个缺释义")), sum(preview.existing, hant("个已在词库"))),
      h("div", { class: "pv scroll" }, preview.rows.slice(0, 300).map((r) => h("div", { class: "pv-row" },
        h("b", { lang: r.lang, text: r.term }), h("span", { text: r.definition || r.dict || "—" }),
        h("span", { class: "tag" + (r.exists ? " dup" : r.ok ? "" : " miss"), text: r.exists ? hant("已在词库") : r.ok ? (r.definition ? hant("自带释义") : hant("词典")) : hant("缺释义") }))),
        preview.total > 300 ? h("div", { class: "pv-row" }, h("span", { class: "mute", text: hant`…还有 ${preview.total - 300} 个` })) : null),
      preview.missing ? h("div", { class: "set-row", style: { padding: "6px 0 14px", border: 0 } },
        h("div", { class: "txt" }, h("b", { text: hant("也导入缺释义的词") }), h("span", { text: hant("导入后可以在词库里给它们补上释义。") })), chk) : null,
      h("div", { class: "form-row" }, h("span", { class: "label", text: hant("词表名称") }), name));
    btn.onclick = async () => {
      btn.disabled = true;
      try {
        const r = await api("import_commit", { name: name.value, rows: usable() });
        imported = true;
        toast(hant`「${r.name}」：新增 ${r.added} 个词${r.existed ? hant`，另有 ${r.existed} 个原来就在词库` : ""}，都会优先学`);
        layer.close();
      } catch (e) { fail(e); btn.disabled = false; }
    };
    fill(foot, h("button", { class: "link grow", type: "button", text: hant("换一个文件"), onclick: step1 }), btn);
    refresh();
  }

  const layer = openLayer("modal", (close) => [
    h("div", { class: "modal-head" }, h("div", {}, h("span", { class: "label", text: hant("IMPORT · 导入词表") }), h("h3", { class: "h2", style: { "margin-top": "10px" }, text: hant("导入自己的词表") })),
      h("button", { class: "icon-btn", "aria-label": hant("关闭"), html: icons.close, onclick: close })),
    body, foot], { width: "680px", onClose: () => imported && onDone() });
  step1();
}

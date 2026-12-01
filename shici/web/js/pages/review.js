import { hant } from "../i18n.js";
// 复习：看词回忆 → 显示答案 → 忘记 / 模糊 / 认识。也负责拼写模式和自由拼写练习。
import { api, speak, prefetchSpeech, patchHomeCounts } from "../api.js";
import { h, $, fill, icons, letters, fitTerm, defBlock, exampleEl, wordExtras, toast, fail, ms, EASE, reduced, countUp } from "../ui.js";
import { app, refreshNav } from "../app.js";
import * as sfx from "../sfx.js";

const RATES = [
  { r: 1, cls: "again", name: hant("忘记") },
  { r: 2, cls: "hard", name: hant("模糊") },
  { r: 3, cls: "good", name: hant("认识") },
];
const norm = (s) => (s || "").trim().toLowerCase().replace(/\s+/g, " ");

export async function mount(root, query) {
  const mode = ["spell", "practice"].includes(query.mode) ? query.mode : "recall";
  const S = { mode, card: null, counts: null, revealed: false, busy: true, done: false, shownAt: 0, stage: null, spell: null,
              session: { n: 0, right: 0, start: Date.now() }, practice: [], practiceTotal: 0,
              // 樂觀更新：預取好的下一張、本地評分歷史（撤銷用）、背景送出鏈
              prefetch: [], history: [], chain: Promise.resolve(), canUndo: false, prefetching: false, pg: 0 };

  const bar = h("i");
  const nums = { new: h("b", { class: "num", text: "0" }), learning: h("b", { class: "num", text: "0" }), review: h("b", { class: "num", text: "0" }) };
  const undoBtn = h("button", { class: "icon-btn", title: hant("撤销上一个 (Z)"), "aria-label": hant("撤销"), html: icons.undo, onclick: () => undo() });
  const host = h("div", { class: "rv-host" });
  const modeName = { recall: hant("REVIEW<span class=\"sep\">·</span>复习"), spell: hant("SPELL<span class=\"sep\">·</span>拼写"), practice: hant("PRACTICE<span class=\"sep\">·</span>自由拼写") }[mode];
  root.append(h("div", { class: "review" },
    h("div", { class: "rv-top rise" },
      h("div", { class: "rv-bar" }, bar),
      h("span", { class: "label", html: `<b>01</b> / ${modeName}` }),
      h("div", { class: "rv-counts" },
        mode === "practice" ? null : [[hant("新词"), "new"], [hant("学习中"), "learning"], [hant("待复习"), "review"]].map(([t, k]) => h("span", {}, h("span", { class: "label", text: t }), nums[k])),
        mode === "practice" ? null : undoBtn,
        h("a", { class: "icon-btn", href: "#/home", title: hant("退出 (Esc)"), "aria-label": hant("退出"), html: icons.close })),
    ),
    host));

  let barShown = false;
  function setBar(v) {
    // 第一次：先让浏览器按 0 画一遍，再设成实际进度，进度条才会从左边长出来（否则和页面同一帧设好，直接就是满的）
    if (!barShown) { barShown = true; void bar.offsetWidth; }
    bar.style.transform = `scaleX(${v})`;
  }
  function updateTop() {
    const c = S.counts;
    if (mode === "practice") {
      setBar(S.practiceTotal ? S.session.n / S.practiceTotal : 0);
      return;
    }
    if (!c) return;
    for (const k of Object.keys(nums)) {
      if (nums[k].textContent !== String(c[k])) {
        nums[k].textContent = c[k];
        nums[k].classList.add("bump");
        setTimeout(() => nums[k].classList.remove("bump"), 500);
      }
    }
    const all = c.done + c.total;
    setBar(all ? c.done / all : 0);
    undoBtn.style.visibility = S.canUndo || S.history.length ? "visible" : "hidden";
    refreshNav(c);
  }

  const speakCard = () => { if (S.card) S.wordSay = speak(S.card.term, S.card.lang); };
  // 自动朗读例句：翻开答案后，等单词读完再读第一条例句。系统朗读不知道什么时候读完，按 1.1 秒估
  async function sayExample(stage) {
    const btn = stage.querySelector(".ex-say");
    if (!btn) return;
    const t0 = performance.now();
    const waited = await (S.wordSay || Promise.resolve(true)).catch(() => false);
    const rest = (waited ? 0 : Math.max(0, 1100 - (performance.now() - t0))) + 380;
    await new Promise((r) => setTimeout(r, rest));
    if (S.stage === stage && S.revealed) btn.click();
  }

  // ---------------------------------------------------------------- 預取
  // /api/next 只讀，可以先把後面 1~2 張卡抓好（含發音）；評分時直接換上，不用等後端。
  // next 一次只能排除一個 id，所以沿著挑選順序往下走，跳過剛評分 / 佇列裡已有的詞。
  const known = (id) => S.card?.id === id || S.prefetch.some((c) => c.id === id) || S.history.some((h) => h.card.id === id);
  function prefetchAudio(card) {
    if (card?.term) prefetchSpeech(card.term, card.lang, "word").catch(() => {});
  }
  function resetPrefetch() {
    S.pg++;
    S.prefetch = [];
  }
  function ensurePrefetch(base) {
    if (mode === "practice" || S.prefetching) return;
    S.prefetching = true;
    const gen = S.pg;
    (async () => {
      let cursor = S.prefetch.length ? S.prefetch[S.prefetch.length - 1].id : base?.id;
      let tries = 0;
      while (S.pg === gen && S.prefetch.length < 2 && tries < 5) {
        tries++;
        const r = await api("next", cursor ? { last: cursor } : {});
        if (S.pg !== gen || !r.card) break;
        cursor = r.card.id;
        if (known(r.card.id)) continue;
        S.prefetch.push(r.card);
        prefetchAudio(S.prefetch[0]);  // 佇列最前面那張（馬上要顯示的）先取發音
      }
    })().catch(() => { /* 預取失敗就等真正需要時再取 */ })
      .finally(() => { S.prefetching = false; });
  }

  // ---------------------------------------------------------------- 出牌
  // 舊卡淡出不再擋住新卡：新卡立刻接上，舊卡在背景淡掉，點擊到下一張的時間幾乎為零
  async function show(card, back = false) {
    const old = S.stage;
    if (old) {
      old.classList.add("out");
      old.style.pointerEvents = "none";
      if (reduced()) old.remove();
      else setTimeout(() => old.remove(), 220);
    }
    S.card = card; S.revealed = false; S.spell = null;
    if (!card) return showDone();
    const useSpell = mode !== "recall" && !card.is_new;
    const stage = useSpell ? buildSpell(card) : buildRecall(card);
    if (back) stage.classList.add("in-back");
    host.append(stage);
    S.stage = stage;
    S.shownAt = performance.now();
    S.busy = false;
    if (useSpell) S.spell.input.focus();
    else if (app.settings.autoplay) speakCard();
  }

  function tagText(card) {
    const src = card.sources?.[0] ? ` · ${card.sources[0]}` : "";
    if (card.is_new) return hant("NEW · 新词") + src;
    if (card.state !== 2) return hant("LEARNING · 学习中") + src;
    return hant`REVIEW · 第 ${card.reps + 1} 次` + src;
  }
  const isLong = (card) => card.term.length > (card.lang === "ja" ? 6 : 13);
  const readingText = (card) => (card.reading ? (card.lang === "ja" ? card.reading : `/${card.reading}/`) : "");

  function buildRecall(card) {
    const word = h("div", { class: "rv-word" },
      h("span", { class: "label rv-tag", text: tagText(card) }),
      h("h1", { class: "term" + (isLong(card) ? " long" : ""), lang: card.lang }, letters(card.term)),
      h("div", { class: "reading" }, readingText(card),
        h("button", { class: "icon-btn", title: hant("朗读 (R)"), "aria-label": hant("朗读"), html: icons.speaker, onclick: (e) => { e.stopPropagation(); speakCard(); } })));
    const examples = app.settings.show_examples ? card.examples.slice(0, 2) : [];
    const extras = wordExtras(card, true);  // 词根、近反义词（设置里打开才有）
    const note = h("textarea", { class: "note-box", placeholder: hant("写一句帮自己记住它的话…"), rows: 2 });
    note.value = card.note || "";
    note.addEventListener("change", () => api("item_update", { id: card.id, note: note.value }).then(() => { card.note = note.value; toast(hant("助记已保存")); }).catch(fail));
    const iv = card.intervals;
    const stage = h("div", { class: "rv-stage" },
      h("div", { class: "rv-main", "data-sfx": "none", onclick: () => reveal() },
        word,
        h("div", { class: "rv-hint" },
          h("span", { class: "label", text: hant("在心里回忆发音和释义") }),
          h("button", { class: "btn ghost" }, hant("显示答案"), h("kbd", { text: "SPACE" }))),
        h("div", { class: "rv-answer" }, h("div", { class: "rule red" }), defBlock(card.definition, 6, { class: "scroll" }),
          card.auto_def ? h("p", { class: "auto-def", text: hant("这条中文释义是程序自动匹配的，仅供参考；可在设置里切换成英日释义。") }) : null)),
      h("div", { class: "rv-side" },
        h("div", { class: "slab" }, h("div", { class: "inner" },
          h("div", {}, h("span", { class: "label", text: hant("EXAMPLES · 例句") }),
            examples.length ? examples.map((ex) => exampleEl(ex, card.term, card.lang)) : h("div", { class: "ex none", text: hant("这个词暂时没有例句，可以在词库里自己加。") })),
          extras ? h("div", {}, h("span", { class: "label", text: hant("WORD FAMILY · 词根与近反义") }), extras) : null,
          h("div", {}, h("span", { class: "label", text: hant("MEMO · 助记") }), note),
          h("div", { class: "rv-meta" },
            h("div", {}, h("span", { class: "label", text: hant("已复习") }), h("span", { class: "num", text: hant`${card.reps} 次` })),
            h("div", {}, h("span", { class: "label", text: hant("遗忘") }), h("span", { class: "num", text: hant`${card.lapses} 次` })),
            h("div", {}, h("span", { class: "label", text: hant("认识后下次") }), h("span", { class: "num", text: iv["3"] }))))),
        h("div", { class: "slash" })),
      h("div", { class: "rv-actions", "data-sfx": "none" }, RATES.map((x, i) => {
        const btn = h("button", { class: `rate ${x.cls}`, "data-r": x.r, style: { "--i": i }, onclick: () => { if (btn._skip) { btn._skip = false; return; } rate(x.r); } },
          h("span", { class: "top" }, h("span", { class: "name", text: x.name }), h("kbd", { text: x.r })),
          h("span", { class: "iv", text: iv[String(x.r)] + hant("后") }));
        if (x.r === 3) holdEasy(btn, iv);
        return btn;
      })),
      h("button", { class: "rv-easy", "data-sfx": "none", onclick: () => rate(4) }, hant("太简单了"), h("kbd", { text: "4" }), hant`直接安排到 ${iv["4"]}后`));
    stage._word = word;
    stage._note = note;
    return stage;
  }

  function reveal() {
    if (S.revealed || S.busy || !S.stage || S.spell) return;
    S.revealed = true;
    sfx.play("flip");
    const stage = S.stage, word = stage._word, term = $(".term", word);
    const a = word.getBoundingClientRect(), aw = term.getBoundingClientRect().width;
    stage.classList.add("revealed");
    fitTerm(term);  // 翻开后字号变了，重新按一行量一次（要在量位置做滑动动画之前）
    stage.scrollTop = 0;
    const b = word.getBoundingClientRect(), bw = term.getBoundingClientRect().width;
    // 手机上不做这个滑动：单词还在半路时释义已经出现，两者会叠在一起。手机改成整张答案从下往上浮现（phone.css）
    if (!reduced() && bw > 0 && !matchMedia("(max-width: 720px)").matches) {
      // 单词从屏幕中央滑到左上角：先量出前后位置，再用 transform 补间
      word.animate([{ transform: `translate(${a.left - b.left}px, ${a.top - b.top}px) scale(${aw / bw})` }, { transform: "none" }],
        { duration: 820, easing: EASE });
    }
    if (!app.settings.autoplay) speakCard();
    if (app.settings.autoplay_example) sayExample(stage);
  }

  // ---------------------------------------------------------------- 评分
  // 长按“认识”：按钮变成“熟识”（显示更长的间隔），松手就按“太简单了”记（评分 4）；按住时手指移开就取消
  function holdEasy(btn, iv) {
    let t = 0, held = false, done = false;
    const name = btn.querySelector(".name"), ivEl = btn.querySelector(".iv");
    const reset = () => {
      clearTimeout(t); t = 0;
      if (!held || done) return;
      held = false; btn.classList.remove("hold"); name.textContent = hant("认识"); ivEl.textContent = iv["3"] + hant("后");
    };
    btn.addEventListener("pointerdown", () => {
      clearTimeout(t);
      t = setTimeout(() => {
        held = true; btn.classList.add("hold"); name.textContent = hant("熟识"); ivEl.textContent = iv["4"] + hant("后");
        if (app.settings.haptic) try { window.ShiciAndroid?.vibrate("easy"); } catch { /* 旧版外壳 */ }
      }, 420);
    });
    btn.addEventListener("pointerup", () => {
      clearTimeout(t);
      if (held && !done) { done = true; btn._skip = true; rate(4); }
    });
    btn.addEventListener("pointerleave", reset);
    btn.addEventListener("pointercancel", reset);
    btn.addEventListener("contextmenu", (e) => e.preventDefault());
  }

  async function rate(r) {
    if (S.busy || !S.card || (!S.revealed && !S.spell)) return;
    const card = S.card, elapsed = Math.round(performance.now() - S.shownAt), kind = S.spell ? "spell" : "recall";
    S.busy = true;
    S.stage.querySelector(`.rate[data-r="${r}"]`)?.classList.add("picked");
    if (!S.spell) sfx.play(["again", "hard", "good", "easy"][r - 1]);
    S.session.n++;
    if (r > 1) S.session.right++;

    if (mode === "practice") {
      updateTop();
      await show(S.practice.shift() || null);
      return;
    }

    // 下一張優先用手上預取好的卡，立刻換上；沒有預取才臨時向後端要
    let next = S.prefetch.shift() || null;
    if (S.prefetch[0]) prefetchAudio(S.prefetch[0]);
    if (!next) {
      try {
        const r2 = await api("next", { last: card.id });
        S.counts = r2.counts; S.canUndo = r2.can_undo;
        next = r2.card;
      } catch (e) {
        fail(e);
        S.session.n--;
        if (r > 1) S.session.right--;
        S.stage?.querySelector(".picked")?.classList.remove("picked");
        S.busy = false;
        return;
      }
    }
    S.history.push({ card, r });
    if (S.history.length > 50) S.history.shift();
    updateTop();
    await show(next);
    ensurePrefetch(next);

    // 評分在背景按順序送出：使用者已經看到下一張，不等後端。失敗才退回該詞
    S.chain = S.chain.then(async () => {
      const res = await api("answer", { id: card.id, rating: r, elapsed_ms: elapsed, mode: kind });
      S.counts = res.counts; S.canUndo = res.can_undo;
      patchHomeCounts(res.counts);
      updateTop();
    }).catch((e) => rollback(card, r, e));
  }

  // 背景送出失敗：把該詞放回畫面並提示，讓使用者重新評分
  function rollback(card, r, err) {
    console.error(err);
    const i = S.history.findIndex((x) => x.card === card);
    if (i < 0) return;  // 已經被撤銷或已處理
    S.history.splice(i, 1);
    S.session.n = Math.max(0, S.session.n - 1);
    if (r > 1) S.session.right = Math.max(0, S.session.right - 1);
    toast(hant("这个评分没保存上，已退回该词"));
    if (S.done || mode === "practice") return;
    S.done = false;
    resetPrefetch();
    show(card, true);
    ensurePrefetch(card);
  }

  function undo() {
    if (S.busy || mode === "practice") return;
    const last = S.history.pop();
    if (!last) return toast(hant("没有可以撤销的"));
    S.session.n = Math.max(0, S.session.n - 1);
    if (last.r > 1) S.session.right = Math.max(0, S.session.right - 1);
    S.done = false;
    resetPrefetch();
    updateTop();
    show(last.card, true);
    ensurePrefetch(last.card);
    // undo 與評分排在同一條送出鏈：先送完前面的評分，伺服器才知道要撤銷哪一筆
    S.chain = S.chain.then(async () => {
      const r = await api("undo");
      if (!r.undone) return;
      S.counts = r.counts; S.canUndo = r.can_undo;
      patchHomeCounts(r.counts);
      updateTop();
    }).catch(fail);
    toast(hant("已撤销上一个"));
  }

  // ---------------------------------------------------------------- 拼写
  function buildSpell(card) {
    const input = h("input", { type: "text", autocomplete: "off", autocapitalize: "off", spellcheck: "false", placeholder: "· · · · ·", lang: card.lang, "aria-label": hant("输入单词") });
    const verdict = h("div", { class: "verdict" });
    const prompt = (card.definition || "").split("\n").slice(0, 3).join("　");
    const box = h("div", { class: "spell" },
      h("span", { class: "label rv-tag", text: mode === "practice" ? hant("PRACTICE · 练习") + (card.sources?.[0] ? ` · ${card.sources[0]}` : "") : tagText(card).replace(/^[A-Z]+/, "SPELL") }),
      h("p", { class: "prompt rise", text: prompt || hant("（这个词还没有释义）") }),
      h("div", { class: "slots rise", style: { "--i": 1 } }, input),
      verdict,
      h("div", { class: "tools rise", style: { "--i": 2 } },
        h("button", { class: "btn ghost sm", onclick: () => { speakCard(); input.focus(); } }, hant("听发音")),
        h("button", { class: "btn ghost sm", onclick: () => hint() }, hant("提示"), h("kbd", { text: "TAB" })),
        h("button", { class: "btn ghost sm", onclick: () => check(true) }, hant("不会")),
        h("button", { class: "btn sm", onclick: () => enter() }, hant("确认"), h("kbd", { text: "ENTER" }))));
    S.spell = { input, verdict, box, hinted: false, checked: false, wrong: false };
    return h("div", { class: "rv-stage" }, h("div", { class: "rv-main" }, box));
  }

  function hint() {
    const sp = S.spell, card = S.card;
    if (!sp || sp.checked) return;
    sp.hinted = true;
    const answer = card.lang === "ja" && card.reading ? card.reading : card.term;
    fill(sp.verdict, h("span", { class: "label rise", text: hant`提示：${answer[0]}${" ·".repeat(Math.max(0, answer.length - 1))}　共 ${answer.length} 个字` }));
    sp.input.focus();
  }

  function check(giveUp = false) {
    const sp = S.spell, card = S.card;
    if (!sp || sp.checked || S.busy) return;
    const val = norm(sp.input.value);
    if (!val && !giveUp) return sp.input.focus();
    const answers = [card.term, card.lang === "ja" ? card.reading : null].filter(Boolean).map(norm);
    const ok = !giveUp && answers.includes(val);
    sp.checked = true;
    sp.input.readOnly = true;
    const truth = h("span", { class: "truth", lang: card.lang });
    if (ok) truth.textContent = card.term;
    else [...card.term].forEach((ch, i) => truth.append(val[i] === ch.toLowerCase() ? ch : h("u", { text: ch })));
    sp.box.classList.add(ok ? "ok" : "bad");
    sfx.play(ok ? "ok" : "error");
    fill(sp.verdict, 
      h("span", { class: "label rise", text: ok ? (sp.hinted ? hant("对了 · 用了提示") : hant("对了")) : (giveUp ? hant("正确拼写") : hant("不对 · 正确拼写")) }),
      h("span", { class: "rise", style: { "--i": 1 } }, truth, readingText(card) ? h("span", { class: "reading", style: { "margin-left": "14px" }, text: readingText(card) }) : null),
      ok ? null : h("span", { class: "label rise", style: { "--i": 2 }, text: hant("按 ENTER 继续") }));
    speakCard();
    sp.box.querySelectorAll(".tools .ghost").forEach((b) => (b.style.display = "none"));
    if (ok) { sp.box.querySelector(".tools").style.visibility = "hidden"; setTimeout(() => rate(sp.hinted ? 2 : 3), ms(950)); }
    else { sp.wrong = true; sp.box.querySelector(".tools .btn:last-child").firstChild.textContent = hant("继续"); }
  }
  const enter = () => { const sp = S.spell; if (!sp) return; if (!sp.checked) check(); else if (sp.wrong) rate(1); };

  // ---------------------------------------------------------------- 结束
  function showDone() {
    S.done = true; S.busy = false; S.spell = null;
    const n = S.session.n, mins = Math.max(1, Math.round((Date.now() - S.session.start) / 60000));
    const br = () => h("br");
    let title, sub;
    if (mode === "practice") {
      title = n ? [hant("练习"), br(), hant("结束了。")] : [hant("还没有"), br(), hant("学过的词。")];
      sub = n ? hant("自由练习不会改动复习安排。") : hant("先背几个词，再回来练拼写。");
    } else if (n) {
      title = [hant("今天的词"), br(), hant("背完了。")];
      sub = hant("到期的词明天会自己回来，不用惦记。");
    } else {
      title = [hant("现在没有"), br(), hant("要背的词。")];
      sub = hant("可以去词库加一本词书，或者做一组自由拼写练习。");
    }
    const stat = (name, val, suffix = "") => { const el = h("span", { class: "num", text: "0" }); countUp(el, val, { fmt: (v) => Math.round(v) + suffix }); return h("div", {}, h("span", { class: "label", text: name }), el); };
    // 文字包一层：手机上让两个按钮正好落在屏幕中间（文字在按钮上方），电脑版布局不变
    const stage = h("div", { class: "rv-stage" }, h("div", { class: "done" }, h("div", { class: "done-text" },
      h("span", { class: "label rise", html: hant("<b>01</b> / DONE<span class=\"sep\">·</span>完成") }),
      h("h1", { class: "display rise", style: { "--i": 1 } }, title),
      h("p", { class: "home-sub rise", style: { "--i": 2 }, text: sub }),
      n ? h("div", { class: "done-stats rise", style: { "--i": 3 } }, stat(hant("本次"), n, hant(" 次")), stat(hant("用时"), mins, hant(" 分")), stat(hant("记住"), Math.round((S.session.right / n) * 100), "%")) : h("div", { class: "done-gap", style: { height: "36px" } })),
      h("div", { class: "home-cta rise", style: { "--i": 4 } },
        h("a", { class: "btn", href: "#/home" }, hant("回到今日"), h("span", { class: "arr", text: "→" })),
        mode === "practice" ? (n ? h("button", { class: "btn ghost", onclick: () => restartPractice() }, hant("再练一组")) : null)
                            : h("a", { class: "btn ghost", href: "#/review?mode=practice" }, hant("自由拼写练习")))));
    host.append(stage);
    S.stage = stage;
    if (n) setTimeout(() => sfx.play("done"), 260);
    if (mode !== "practice") refreshNav();
  }

  async function restartPractice() {
    S.session = { n: 0, right: 0, start: Date.now() };
    S.done = false;
    S.practice = (await api("practice", { n: 20 })).cards;
    S.practiceTotal = S.practice.length;
    updateTop();
    show(S.practice.shift() || null);
  }

  // ---------------------------------------------------------------- 键盘
  app.keyHandler = (e, typing) => {
    const k = e.key.toLowerCase();
    if (k === "escape") { location.hash = "#/home"; return true; }
    if (k === "z" && !typing && !S.spell) { undo(); return true; }  // 背完後也可以撤回最後一張
    if (S.done) { if (k === "enter" && !typing) { location.hash = "#/home"; return true; } return false; }
    if (S.spell) {
      if (k === "enter") { enter(); return true; }
      if (k === "tab") { hint(); return true; }
      return false;
    }
    if (typing) { if (k === "enter" && !e.shiftKey) { e.target.blur(); return true; } return false; }
    if (e.ctrlKey || e.metaKey || e.altKey) return false;
    if (k === "r") { speakCard(); return true; }
    if (k === "t" && S.revealed) { S.stage?.querySelector(".ex-say")?.click(); return true; }  // 读第一条例句
    if (!S.revealed) { if (k === " " || k === "enter") { reveal(); return true; } return false; }
    if ("1234".includes(k)) { rate(+k); return true; }
    if (k === "e") { S.stage?._note?.focus(); return true; }
    return k === " ";
  };

  // ---------------------------------------------------------------- 开始
  try {
    if (mode === "practice") await restartPractice();
    else {
      const r = await api("next");
      S.counts = r.counts; S.canUndo = r.can_undo;
      updateTop();
      await show(r.card);
      ensurePrefetch(r.card);  // 先把後面兩張卡（和發音）準備好
    }
  } catch (e) { fail(e); }
}

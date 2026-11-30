import { hant } from "./i18n.js";
// 界面小工具：创建元素、图标、提示、浮层、数字滚动等。

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

export function h(tag, attrs, ...kids) {
  const el = tag === "svg" || attrs?.svg ? document.createElementNS("http://www.w3.org/2000/svg", tag) : document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false || k === "svg") continue;
    if (k === "class") el.setAttribute("class", v);
    else if (k === "text") el.textContent = v;
    else if (k === "html") el.innerHTML = v;
    else if (k === "style" && typeof v === "object") for (const [p, val] of Object.entries(v)) el.style.setProperty(p, val);
    else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? "" : v);
  }
  for (const kid of kids.flat(Infinity)) if (kid != null && kid !== false) el.append(kid.nodeType ? kid : document.createTextNode(kid));
  return el;
}

// 用新内容替换元素的全部子节点（和 h 一样接受嵌套数组，忽略 null / false）
export function fill(el, ...kids) {
  el.replaceChildren(...kids.flat(Infinity).filter((k) => k != null && k !== false));
  return el;
}

const I = (d, extra = "") => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" ${extra}>${d}</svg>`;
export const icons = {
  speaker: I('<path d="M4 9.5v5h3.5L12 18V6L7.5 9.5H4z"/><path d="M15.5 9a4 4 0 0 1 0 6"/><path d="M18 6.5a7.5 7.5 0 0 1 0 11"/>'),
  close: I('<path d="M6 6l12 12M18 6L6 18"/>'),
  search: I('<circle cx="11" cy="11" r="6.5"/><path d="M16 16l4 4"/>'),
  upload: I('<path d="M12 16V4M7 9l5-5 5 5"/><path d="M4 16v3a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-3"/>'),
  moon: I('<path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z"/>'),
  sun: I('<circle cx="12" cy="12" r="4"/><path d="M12 2.5v2.5M12 19v2.5M2.5 12H5M19 12h2.5M5.3 5.3l1.8 1.8M16.9 16.9l1.8 1.8M5.3 18.7l1.8-1.8M16.9 7.1l1.8-1.8"/>'),
  undo: I('<path d="M9.5 4.75L4.75 9.5l4.75 4.75"/><path d="M4.75 9.5h8.75a4.75 4.75 0 0 1 0 9.5h-3.75"/>'),  // 和关闭图标一样大、居中，整个图形在 24×24 以内（以前尾巴超出被裁掉）
};
export const icon = (name, attrs = {}) => h("span", { class: "ico", html: icons[name], style: { display: "inline-grid" }, ...attrs });

// quiet：同步后悄悄刷新页面时临时打开，这期间不播入场动画
export const reduced = () => document.documentElement.dataset.motion === "reduced" || document.documentElement.classList.contains("quiet") ||
  matchMedia("(prefers-reduced-motion: reduce)").matches;
export const ms = (n) => (reduced() ? 0 : n);
export const wait = (n) => new Promise((r) => setTimeout(r, ms(n)));
export const EASE = "cubic-bezier(.22,1,.36,1)";

export function toast(msg, life = 2600) {
  const el = h("div", { class: "toast", text: msg });
  $("#toasts").append(el);
  setTimeout(() => exit(el, [{ opacity: 0, transform: "translate3d(0, 8px, 0)" }], 320).then(() => el.remove()), life);
}

// 退场动画。入场用的 CSS 动画带 fill-mode: both，会一直压着元素的最终状态，
// 所以退场不能靠加类名触发过渡（那样会直接消失），这里用脚本动画从“当前样子”过渡到 to。
export function exit(el, to, dur, easing = "cubic-bezier(.4, 0, .9, .6)") {
  const d = ms(dur);
  const cs = getComputedStyle(el);
  const from = { opacity: cs.opacity, transform: cs.transform === "none" ? "none" : cs.transform };
  el.style.animation = "none";
  if (!d || !el.animate) return Promise.resolve();
  const anim = el.animate([from, ...to], { duration: d, easing, fill: "forwards" });
  return anim.finished.catch(() => {});
}

// 入场动画先暂停，等内容排好版、画出第一帧之后再开始计时，免得打开时第一帧跳一大截
function startWhenPainted(...els) {
  els.forEach((el) => (el.style.animationPlayState = "paused"));
  requestAnimationFrame(() => requestAnimationFrame(() => els.forEach((el) => (el.style.animationPlayState = "running"))));
}

export const fail = (e) => toast(e?.message || String(e), 4200);

// 抽屉 / 弹窗。build(close) 返回内容元素；按 Esc 或点遮罩关闭最上面一层。
const layers = [];
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && layers.length) { e.stopPropagation(); e.preventDefault(); layers[layers.length - 1](); }
}, true);
// 关掉最上面一层（安卓返回键用）。没有打开的层时返回 false
export function closeTopLayer() {
  if (!layers.length) return false;
  layers[layers.length - 1]();
  return true;
}
export function openLayer(kind, build, opts = {}) {
  const layer = $("#layer");
  const scrim = h("div", { class: "scrim" });
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    layers.splice(layers.indexOf(close), 1);
    scrim.style.pointerEvents = box.style.pointerEvents = "none";
    const slide = kind === "drawer" || kind === "sheet";
    const out = kind === "drawer"
      ? exit(box, [{ transform: "translate3d(100%, 0, 0)" }], 380, "cubic-bezier(.55, 0, .75, .25)")
      : kind === "sheet"  // 手机上从底部弹出的面板：往下收回去
        ? exit(box, [{ transform: "translate3d(0, 100%, 0)" }], 340, "cubic-bezier(.55, 0, .75, .25)")
        : exit(box, [{ opacity: 0, transform: "translate(-50%, calc(-50% + 14px)) scale(.985)" }], 240);
    exit(scrim, [{ opacity: 0 }], slide ? 360 : 240, "ease-out");
    out.then(() => { scrim.remove(); box.remove(); opts.onClose?.(); });
  };
  const box = h("div", { class: kind, role: "dialog", "aria-modal": "true", tabindex: -1, style: opts.width ? { "--w": opts.width } : null }, build(close));
  // 每多开一层就整体往上叠：后打开的（比如抽屉里点“删除”弹出的确认框）一定在最上面，它的遮罩也会盖住下面的抽屉。
  // 不能只靠同一个 z-index 加上元素先后顺序——不同浏览器内核处理带 will-change 的元素时结果不一样。
  const depth = layers.length;
  scrim.style.zIndex = String(100 + depth * 10);
  box.style.zIndex = String(101 + depth * 10);
  scrim.addEventListener("click", close);
  layers.push(close);
  layer.append(scrim, box);
  startWhenPainted(scrim, box);
  setTimeout(() => {
    const el = box.querySelector("[autofocus]") || box;
    // 按钮是程序替用户聚焦的：不画键盘焦点框（启动时还没点过鼠标，浏览器会把它当成键盘操作画一圈蓝框）。
    // 用户之后按了键（比如 Tab）再显示，方便键盘操作
    if (el.tagName === "BUTTON") {
      el.dataset.quietFocus = "";
      const loud = (e) => { if (e.key !== "Enter" && e.key !== " ") { delete el.dataset.quietFocus; removeEventListener("keydown", loud, true); } };
      addEventListener("keydown", loud, true);
    }
    el.focus?.({ preventScroll: true });
  }, 60);
  return { close, box };
}
// 确认框：返回 Promise<boolean>
export function ask(title, text, { ok = hant("确定"), danger = false } = {}) {
  return new Promise((resolve) => {
    let answer = false;
    openLayer("modal", (close) => [
      h("div", { class: "modal-head" }, h("h3", { class: "h3", style: { "font-size": "22px" }, text: title })),
      h("div", { class: "modal-body" }, h("p", { class: "mute", text })),
      h("div", { class: "modal-foot" }, h("button", { class: "btn ghost sm", onclick: close }, hant("取消")),
        h("button", { class: "btn sm" + (danger ? " danger" : ""), autofocus: true, onclick: () => { answer = true; close(); } }, ok)),
    ], { width: "440px", onClose: () => resolve(answer) });
  });
}
export const layerOpen = () => $("#layer").childElementCount > 0;

export function countUp(el, to, { dur = 1100, fmt = (v) => Math.round(v).toLocaleString("en-US") } = {}) {
  if (reduced() || !isFinite(to)) { el.textContent = fmt(to); return; }
  const t0 = performance.now();
  const step = (t) => {
    const p = Math.min(1, (t - t0) / dur), e = 1 - Math.pow(1 - p, 4);
    el.textContent = fmt(to * e);
    if (p < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

// 鼠标悬停提示：元素上写 data-tip="文字"
let tipEl;
export function bindTips(root) {
  if (!tipEl) { tipEl = h("div", { class: "tip" }); document.body.append(tipEl); }
  root.addEventListener("mousemove", (e) => {
    const t = e.target.closest?.("[data-tip]");
    if (!t) return tipEl.classList.remove("show");
    tipEl.innerHTML = t.dataset.tip;
    tipEl.style.left = Math.max(70, Math.min(innerWidth - 70, e.clientX)) + "px";
    tipEl.style.top = e.clientY + "px";
    tipEl.classList.add("show");
  });
  root.addEventListener("mouseleave", () => tipEl.classList.remove("show"));
}
export const hideTip = () => tipEl?.classList.remove("show");

// 把单词拆成逐字母升起的动画
export function letters(text) {
  // 每个单词包成一组不换行（以前字母之间也能断行，长单词会被拆到第二行）；只在词组的空格处换行
  let n = 0;
  const out = [];
  text.split(" ").forEach((w, k) => {
    if (k) out.push(" ");
    if (w) out.push(h("span", { class: "w" }, [...w].map((c) => h("span", { class: "ch" }, h("i", { style: { "--n": n++ }, text: c })))));
  });
  return out;
}

// 单词太长、一行放不下时，按比例缩小字号让它正好放进一行；放得下的词不动
export function fitTerm(el) {
  if (!el || !el.isConnected) return;
  el.style.fontSize = "";
  const box = el.clientWidth;
  if (!box) return;
  let widest = 0;
  const groups = el.querySelectorAll(".w");
  if (groups.length) groups.forEach((g) => { widest = Math.max(widest, g.scrollWidth); });
  else if (!/\s/.test(el.textContent.trim())) {  // 纯文字（词库详情里的词）
    const r = document.createRange(); r.selectNodeContents(el); widest = r.getBoundingClientRect().width;
  }
  if (widest > box + 1) {
    const fs = parseFloat(getComputedStyle(el).fontSize);
    el.style.fontSize = Math.floor(fs * box / widest * 0.98) + "px";
  }
}
export function fitTerms(root = document) { root.querySelectorAll(".term").forEach(fitTerm); }

// “vt. 放弃, 抛弃\nn. 放任” → 带词性标签的几行。没有任何词性标签时整块去掉标签列（父元素加 plain 类）。
export function defLines(definition, max = 6) {
  const lines = (definition || "").split("\n").map((s) => s.trim()).filter(Boolean).slice(0, max);
  if (!lines.length) return [h("p", { class: "mute", text: hant("还没有释义，可以在词库里补上。") })];
  return lines.map((ln, i) => {
    const m = ln.match(/^((?:[a-z]{1,5}\.)(?:\s*[/&]\s*[a-z]{1,5}\.)*|\[[^\]]{1,6}\])\s*(.+)$/i);
    return h("div", { class: "def rise", style: { "--i": i } }, h("span", { class: "pos", text: m ? m[1].replace(/\s/g, "") : "" }), h("span", { text: m ? m[2] : ln }));
  });
}
export function defBlock(definition, max = 6, attrs = {}) {
  const lines = defLines(definition, max);
  const plain = !lines.some((el) => el.querySelector?.(".pos")?.textContent);
  return h("div", { ...attrs, class: `defs ${attrs.class || ""}${plain ? " plain" : ""}` }, lines);
}

export function exampleEl(ex, term, lang = "en") {
  const p = h("p", { lang: lang === "ja" ? "ja" : null });
  const hit = (start, len) => { p.append(ex.en.slice(0, start), h("mark", { text: ex.en.slice(start, start + len) }), ex.en.slice(start + len)); };
  if (lang === "ja") {
    // 动词、形容词会变形：从完整词形开始，逐字去掉词尾，直到在句子里找到
    let stem = term.replace(/[()（）～〜]/g, ""), at = ex.en.indexOf(stem);
    while (at < 0 && stem.length > 1) { stem = stem.slice(0, -1); at = ex.en.indexOf(stem); }
    if (at >= 0 && (stem.length > 1 || /[\u3400-\u9fff]/.test(stem))) hit(at, stem.length); else p.append(ex.en);
  } else {
    const stem = term.length > 4 ? term.slice(0, -2) : term;
    const re = new RegExp("\\b(" + stem.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "[a-z]*)", "gi");
    let last = 0, m;
    while ((m = re.exec(ex.en))) { p.append(ex.en.slice(last, m.index), h("mark", { text: m[1] })); last = m.index + m[1].length; }
    p.append(ex.en.slice(last));
  }
  // 例句朗读：点小喇叭读整句（第一次要联网取，之后存在本机）
  const say = h("button", { class: "ex-say", type: "button", title: hant("朗读例句"), "aria-label": hant("朗读例句"), html: icons.speaker });
  say.addEventListener("click", async (e) => {
    e.stopPropagation();
    say.classList.add("playing");
    const { speak } = await import("./api.js");
    const waited = await speak(ex.en, lang, "sentence");
    setTimeout(() => say.classList.remove("playing"), waited ? 0 : ms(1400));
  });
  p.append(" ", say);
  bindPeek(p, ex.en, lang);
  // 机器翻译的译文后面标一个小小的「机翻」
  const tr = ex.zh ? h("p", { lang: /[\u3040-\u30ff]/.test(ex.zh) ? "ja" : null }, ex.zh, ex.mt ? h("span", { class: "mt-tag", title: hant("这句译文是机器翻译的，仅供参考"), text: hant("机翻") }) : null) : null;
  return h("div", { class: "ex" }, p, tr);
}

// ---- 例句里长按一个词（电脑上也可以双击）：弹出小气泡，显示读音、释义，可以发音、加入词库 ----
let peekClose = null;
function textIndexAt(p, x, y) {
  const r = document.caretRangeFromPoint?.(x, y);
  if (!r || r.startContainer.nodeType !== 3 || !p.contains(r.startContainer) || r.startContainer.parentElement.closest(".ex-say")) return -1;
  // 按到字的右半边时 caret 在字后面：用按住的那个字本身
  let idx = 0, n;
  const walker = document.createTreeWalker(p, NodeFilter.SHOW_TEXT);
  while ((n = walker.nextNode())) {
    if (n === r.startContainer) return idx + r.startOffset;
    idx += n.data.length;
  }
  return -1;
}
function rangeOf(p, a, b) {
  const r = document.createRange();
  let idx = 0, n, set = 0;
  const walker = document.createTreeWalker(p, NodeFilter.SHOW_TEXT);
  while ((n = walker.nextNode()) && set < 2) {
    const len = n.data.length;
    if (!set && a < idx + len) { r.setStart(n, a - idx); set = 1; }
    if (set === 1 && b <= idx + len) { r.setEnd(n, b - idx); set = 2; }
    idx += len;
  }
  return set === 2 ? r : null;
}
function bindPeek(p, text, lang) {
  let timer = 0, sx = 0, sy = 0, fired = false;
  const cancel = () => clearTimeout(timer);
  p.classList.add("peekable");
  p.addEventListener("pointerdown", (e) => {
    if (e.button !== 0 || e.target.closest(".ex-say")) return;
    sx = e.clientX; sy = e.clientY; fired = false;
    cancel();
    timer = setTimeout(() => { fired = true; showPeek(p, text, lang, sx, sy); }, 430);
  });
  p.addEventListener("pointermove", (e) => { if (Math.hypot(e.clientX - sx, e.clientY - sy) > 9) cancel(); });
  for (const ev of ["pointerup", "pointercancel", "pointerleave"]) p.addEventListener(ev, cancel);
  p.addEventListener("click", (e) => { if (fired) { e.stopPropagation(); e.preventDefault(); fired = false; } }, true);
  p.addEventListener("contextmenu", (e) => e.preventDefault());
  p.addEventListener("dblclick", (e) => {
    if (e.target.closest(".ex-say")) return;
    getSelection()?.removeAllRanges();
    showPeek(p, text, lang, e.clientX, e.clientY);
  });
}
async function showPeek(p, text, lang, x, y) {
  let at = textIndexAt(p, x, y);
  if (at < 0) return;
  // caret 可能落在字的后面；落在空格、标点上时往前挪一个字
  if (at >= text.length || /[\s.,!?;:"'。、！？「」（）]/.test(text[at] || "")) at = Math.max(0, at - 1);
  const { api } = await import("./api.js");
  let r;
  try { r = await api("peek", { lang, text, index: at }); } catch { return; }
  if (!r.entries.length) { toast(hant("词典里没有找到这个词")); return; }
  peekClose?.();
  const { play } = await import("./sfx.js");
  play("tap");  // 开着震动反馈时也会震一下
  // 高亮按住的词
  const marks = [];
  const range = r.span?.length ? rangeOf(p, r.span[0], r.span[1]) : null;
  const rects = range ? [...range.getClientRects()] : [{ left: x - 10, top: y - 12, width: 20, height: 24, right: x + 10, bottom: y + 12 }];
  for (const rc of rects) {
    marks.push(document.body.appendChild(h("div", { class: "peek-mark", style: {
      left: rc.left - 3 + "px", top: rc.top - 1 + "px", width: rc.width + 6 + "px", height: rc.height + 2 + "px" } })));
  }
  const box = h("div", { class: "peek", role: "dialog" });
  let cur = 0;
  const paint = () => {
    const e = r.entries[cur];
    const say = h("button", { class: "peek-say", type: "button", "aria-label": hant("发音"), html: icons.speaker, onclick: async () => {
      const { speak } = await import("./api.js");
      speak(e.word, lang);
    } });
    const add = h("button", { class: "btn sm" + (e.exists ? " ghost" : ""), type: "button", disabled: e.exists ? "" : null,
      text: e.exists ? hant("已在词库") : hant("加入词库"), onclick: async () => {
        try {
          await api("add_word", { term: e.word, lang });
          e.exists = true; paint();
          toast(hant`已把「${e.word}」加入词库`);
          document.dispatchEvent(new CustomEvent("shici-words"));
        } catch (err) { toast(err.message || String(err)); }
      } });
    fill(box,
      r.entries.length > 1 ? h("div", { class: "peek-chips" }, r.entries.map((x, i) =>
        h("button", { type: "button", class: "peek-chip" + (i === cur ? " on" : ""), text: x.word, onclick: () => { cur = i; paint(); } }))) : null,
      h("div", { class: "peek-head" }, h("b", { class: "peek-word", lang: lang === "ja" ? "ja" : null, text: e.word }),
        e.phonetic ? h("span", { class: "peek-ph", lang: lang === "ja" ? "ja" : null, text: lang === "ja" ? e.phonetic : `/${e.phonetic}/` }) : null, say),
      defBlock(e.translation, 3, { class: "peek-def" }),
      h("div", { class: "peek-foot" }, add));
  };
  paint();
  box.style.visibility = "hidden";
  document.body.append(box);
  const place = () => {
    const rc = rects[0], W = innerWidth, H = innerHeight;
    const bw = Math.min(340, W - 24);
    box.style.width = bw + "px";
    const bh = box.offsetHeight;
    const left = Math.max(12, Math.min(W - bw - 12, rc.left + rc.width / 2 - bw / 2));
    const above = rc.top - bh - 12 > 8;
    const top = above ? rc.top - bh - 12 : Math.min(H - bh - 8, rc.bottom + 12);
    box.style.left = left + "px";
    box.style.top = top + "px";
    box.style.setProperty("--ax", Math.max(18, Math.min(bw - 18, rc.left + rc.width / 2 - left)) + "px");
    box.classList.toggle("below", !above);
  };
  place();
  box.style.visibility = "";
  const close = () => {
    if (peekClose !== close) return;
    peekClose = null;
    layers.splice(layers.indexOf(close), 1);
    document.removeEventListener("pointerdown", outside, true);
    document.removeEventListener("scroll", close, true);
    removeEventListener("resize", close);
    removeEventListener("keydown", esc, true);
    box.classList.add("out");
    marks.forEach((m) => m.remove());
    setTimeout(() => box.remove(), reduced() ? 0 : 160);
  };
  const outside = (e) => { if (!box.contains(e.target)) close(); };
  const esc = (e) => { if (e.key === "Escape") { e.stopPropagation(); close(); } };
  peekClose = close;
  layers.push(close);
  setTimeout(() => {
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("scroll", close, true);
    addEventListener("resize", close);
    addEventListener("keydown", esc, true);
  }, 0);
}

export function fmtDue(ts, now) {
  if (!ts) return "—";
  const d = (ts - now) / 86400;
  if (d <= 0) return hant("到期");
  if (d < 1) return d * 24 < 1 ? Math.max(1, Math.round(d * 1440)) + hant(" 分钟") : Math.round(d * 24) + hant(" 小时");
  if (d < 30.5) return Math.round(d) + hant(" 天");
  if (d < 365) return (d / 30.4).toFixed(1).replace(/\.0$/, "") + hant(" 个月");
  return (d / 365).toFixed(1).replace(/\.0$/, "") + hant(" 年");
}
export const pct = (v, digits = 0) => (v == null ? "—" : (v * 100).toFixed(digits) + "%");
export const STATUS = { new: hant("未学"), learning: hant("学习中"), young: hant("复习中"), mature: hant("已掌握"), suspended: hant("已搁置") };
export const debounce = (fn, t = 220) => { let id; return (...a) => { clearTimeout(id); id = setTimeout(() => fn(...a), t); }; };

// 网页现在用的是哪张显卡（从 WebGL 读出来，比如 “NVIDIA GeForce RTX 4060 Ti”）
export function gpuRenderer() {
  try {
    const gl = document.createElement("canvas").getContext("webgl");
    const ext = gl && gl.getExtension("WEBGL_debug_renderer_info");
    let r = gl ? gl.getParameter(ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER) : "";
    gl?.getExtension("WEBGL_lose_context")?.loseContext();
    const m = r.match(/^ANGLE \((.*)\)$/);            // ANGLE (NVIDIA, NVIDIA GeForce RTX 4060 Ti (0x00002803) Direct3D11 vs_5_0 ps_5_0, D3D11)
    if (m) r = m[1].split(", ").length >= 2 ? m[1].split(", ")[1] : m[1];
    return r.replace(/\s*\(0x[0-9a-f]+\)/i, "").replace(/\s+(Direct3D\d+|OpenGL).*$/i, "").replace(/\/PCIe.*$/i, "").trim() || hant("未知");
  } catch { return hant("未知"); }
}


// 英语单词的词根拆分、同根词、近义词、反义词（设置里打开才有数据）。compact：复习页里只显示少几个
export function wordExtras(it, compact = false) {
  const r = it.roots, rel = it.related;
  const rows = [];
  const words = (list, n) => h("span", { class: "wx-words" }, list.slice(0, n).map((x) =>
    h("span", { class: "wx-w" }, h("b", { text: x.w }), x.g ? h("i", { text: x.g }) : null)));
  if (r && r.parts?.length) {
    const show = (p) => (p.k === "p" ? p.t + "-" : p.k === "s" ? "-" + p.t : p.t);
    const parts = [];
    r.parts.forEach((p, i) => {
      if (i) parts.push(h("span", { class: "wx-plus", text: "+" }));
      parts.push(h("span", { class: "wx-part k-" + p.k }, h("b", { text: show(p) }), p.m ? h("i", { text: p.m }) : null));
    });
    rows.push(h("div", { class: "wx-row" }, h("span", { class: "wx-k", text: hant("词根") }), h("span", { class: "wx-parts" }, parts)));
    if (r.family?.length) rows.push(h("div", { class: "wx-row fam" }, h("span", { class: "wx-k", text: hant("同根") }), words(r.family, compact ? 4 : 6)));
  }
  if (rel?.syn?.length) rows.push(h("div", { class: "wx-row" }, h("span", { class: "wx-k", text: hant("近义") }), words(rel.syn, compact ? 4 : 6)));
  if (rel?.ant?.length) rows.push(h("div", { class: "wx-row" }, h("span", { class: "wx-k", text: hant("反义") }), words(rel.ant, compact ? 3 : 4)));
  return rows.length ? h("div", { class: "wx" + (compact ? " compact" : "") }, rows) : null;
}

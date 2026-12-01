import { hant } from "../i18n.js";
// 今日：今天要背多少、连续天数、遗忘曲线示意。
import { fetchHome, homeCached } from "../api.js";
import { h, countUp, pct } from "../ui.js";
import { app, refreshNav } from "../app.js";
import { memoryIllustration } from "../charts.js";

export async function mount(root) {
  const cached = homeCached();
  let d = cached;
  if (cached) draw(root, cached);
  app.keyHandler = (e, typing) => {
    if (typing || !d) return false;
    if ((e.key === "Enter" || e.key === " ") && d.counts.total > 0) { location.hash = "#/review"; return true; }
    return false;
  };
  try {
    const fresh = await fetchHome();
    if (!cached || homeChanged(cached, fresh)) draw(root, fresh);
    d = fresh;
  } catch (e) {
    if (!d) throw e;  // 有快取就先讓使用者看到內容，網路錯誤下次再更新
  }
}

// 只比對會影響畫面的欄位；完全一樣就不要重畫（避免首頁內容閃一下）
function homeChanged(a, b) {
  const pick = (x) => JSON.stringify([x.counts, x.streak, x.today, x.states, x.retention, x.has_items]);
  return pick(a) !== pick(b);
}

function draw(root, d) {
  root.replaceChildren();
  const c = d.counts, st = d.states;
  refreshNav(c);
  const learned = st.learning + st.young + st.mature;
  const tomorrow = d.forecast[1]?.count ?? 0;

  let label = "00 / TODAY", title, sub, cta;
  const numEl = h("em", { text: "0" });
  if (!d.has_items) {
    title = [hant("从一本词书"), h("br"), hant("开始。")];
    sub = hant("选一本词书，或者导入你自己的词表。每天花十来分钟，剩下的交给遗忘曲线。");
    cta = [h("a", { class: "btn", href: "#/library" }, hant("去选词书"), h("span", { class: "arr", text: "→" }))];
  } else if (c.total > 0) {
    title = c.done > 0 ? [hant("还剩 "), numEl, hant(" 个词，"), h("br"), hant("慢慢来。")] : [hant("今天有 "), numEl, hant(" 个词"), h("br"), hant("等你回来。")];
    sub = c.done > 0 ? hant`今天已经背了 ${c.done} 次。不用赶，背完为止。` : hant("先复习到期的词，再学新词。想不起来也没关系，照实选就好。");
    cta = [
      h("a", { class: "btn", href: "#/review" }, c.done > 0 ? hant("继续复习") : hant("开始复习"), h("span", { class: "arr", text: "→" })),
      h("a", { class: "btn ghost", href: "#/review?mode=spell" }, hant("拼写模式")),
    ];
  } else if (c.done > 0) {
    title = [hant("今天的词"), h("br"), hant("背完了。")];
    sub = tomorrow ? hant`明天有 ${tomorrow} 个词到期。今天可以到此为止，也可以再练练拼写。` : hant("今天可以到此为止，也可以再练练拼写。");
    cta = [h("a", { class: "btn", href: "#/review?mode=practice" }, hant("自由拼写练习"), h("span", { class: "arr", text: "→" })),
           h("a", { class: "btn ghost", href: "#/stats" }, hant("看看统计"))];
  } else {
    title = [hant("今天没有"), h("br"), hant("要背的词。")];
    sub = c.unseen > 0 ? hant("每日新词数现在是 0，可以在设置里调高。") : hant("词库里的词都学过了，可以再加一本词书。");
    cta = [h("a", { class: "btn", href: c.unseen > 0 ? "#/settings" : "#/library" }, c.unseen > 0 ? hant("去设置") : hant("去词库"), h("span", { class: "arr", text: "→" }))];
  }

  const q = (name, n, i) => { const el = h("span", { class: "num", text: "0" }); countUp(el, n); return h("div", { class: "rise", style: { "--i": i } }, h("span", { class: "label", text: name }), el); };
  // 名称里“ · 30 天”这类补充说明手机上放不下，单独包一层（phone.css 里隐藏）
  const strip = (name, text) => { const [main, more] = name.split(" · ");
    return h("div", {}, h("span", { class: "label" }, main, more ? h("span", { class: "aux", text: " · " + more }) : null),
      typeof text === "string" ? h("span", { class: "num", text }) : h("span", { class: "num" }, text)); };
  // 今日用时：单位用小一号的字、和数字连在一起不换行；满 100 分钟改成小时
  const mins = (m) => !m ? "—" : m >= 100 ? [String(+(m / 60).toFixed(1)), h("small", { text: hant("小时") })] : [String(m), h("small", { text: hant("分") })];
  const streakEl = h("span", { text: "0" });

  root.append(h("div", { class: "home" },
    h("div", { class: "home-main" },
      h("span", { class: "label rise", style: { "--i": 0 }, html: hant`<b>00</b> / TODAY<span class="sep">·</span>今日` }),
      h("h1", { class: "display rise", style: { "--i": 1 } }, title),
      h("p", { class: "home-sub rise", style: { "--i": 2 }, text: sub }),
      d.has_items ? h("div", { class: "home-queue" }, q(hant("待复习"), c.review, 3), q(hant("学习中"), c.learning, 4), q(hant("新词"), c.new, 5)) : h("div", { class: "home-queue" }),
      h("div", { class: "home-cta rise", style: { "--i": 6 } }, cta),
      h("div", { class: "home-strip rise", style: { "--i": 8 } },
        h("div", { class: "rule", style: { "--d": "700ms" } }),
        strip(hant("已学"), learned.toLocaleString("en-US")), strip(hant("已掌握"), st.mature.toLocaleString("en-US")),
        strip(hant("保持率 · 30 天"), pct(d.retention.rate)), strip(hant("今日用时"), mins(d.today.minutes))),
    ),
    h("div", { class: "home-dark" },
      h("div", { class: "slab" }, h("div", { class: "inner" },
        h("span", { class: "label rise", style: { "--d": "500ms" }, text: hant("STREAK · 连续学习") }),
        h("div", { class: "big rise", style: { "--d": "600ms" } }, streakEl, h("small", { text: "DAYS" })),
        h("div", { class: "home-curve rise", style: { "--d": "800ms" } },
          memoryIllustration(),
          h("div", { class: "cap" }, h("span", { class: "label", text: hant("遗忘曲线 · 每复习一次，忘得更慢") }), h("span", { class: "label", text: `FSRS · ${Math.round(app.settings.retention * 100)}%` }))),
      )),
      h("div", { class: "slash" }),
    ),
  ));
  // 手机上把四个数字放进下面那张“连续学习”卡片里，合成一张
  if (matchMedia("(max-width: 720px)").matches) {
    root.querySelector(".home-dark .inner").append(root.querySelector(".home-strip"));
    root.querySelector(".home").append(root.querySelector(".home-cta"));  // 两个按钮放到最下面（卡片下方）
  }
  countUp(numEl, c.total);
  countUp(streakEl, d.streak, { fmt: (v) => String(Math.round(v)).padStart(2, "0") });
}

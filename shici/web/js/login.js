// 登录 / 注册页。只用同源 fetch，成功后带着 HttpOnly cookie 进主页。
import { hant, localizeStatic } from "./i18n.js";

localizeStatic();

let mode = "login";
const $ = (id) => document.getElementById(id);
const msg = (text) => { $("msg").textContent = text || ""; };

function switchMode(next) {
  mode = next;
  const reg = mode === "register";
  $("tabLogin").classList.toggle("on", !reg);
  $("tabRegister").classList.toggle("on", reg);
  $("confirmWrap").classList.toggle("hidden", !reg);
  $("submit").textContent = reg ? hant("创建账号") : hant("登录");
  $("password").setAttribute("autocomplete", reg ? "new-password" : "current-password");
  msg("");
}

$("tabLogin").addEventListener("click", () => switchMode("login"));
$("tabRegister").addEventListener("click", () => switchMode("register"));

$("form").addEventListener("submit", async (ev) => {
  ev.preventDefault();
  msg("");
  const username = $("username").value.trim();
  const password = $("password").value;
  if (mode === "register" && password !== $("confirm").value) {
    msg(hant("两次输入的密码不一样"));
    return;
  }
  const btn = $("submit");
  btn.disabled = true;
  const old = btn.textContent;
  btn.textContent = hant("请稍候…");
  try {
    const res = await fetch(mode === "register" ? "/auth/register" : "/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username, password }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok) throw new Error(data.error || hant("登录失败，请稍后重试"));
    location.href = "/";
  } catch (e) {
    msg(hant(e.message || hant("连接失败，请稍后重试")));
    btn.disabled = false;
    btn.textContent = old;
  }
});

// 已经登录就直接进主页
fetch("/auth/me").then((r) => { if (r.ok) location.href = "/"; }).catch(() => {});
$("username").focus();

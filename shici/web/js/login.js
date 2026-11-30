// 登入 / 註冊頁。只用同源 fetch，成功後帶著 HttpOnly cookie 進主頁。
let mode = "login";
const $ = (id) => document.getElementById(id);
const msg = (text) => { $("msg").textContent = text || ""; };

function switchMode(next) {
  mode = next;
  const reg = mode === "register";
  $("tabLogin").classList.toggle("on", !reg);
  $("tabRegister").classList.toggle("on", reg);
  $("confirmWrap").classList.toggle("hidden", !reg);
  $("submit").textContent = reg ? "建立帳號" : "登入";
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
    msg("兩次輸入的密碼不一樣");
    return;
  }
  const btn = $("submit");
  btn.disabled = true;
  const old = btn.textContent;
  btn.textContent = "請稍候…";
  try {
    const res = await fetch(mode === "register" ? "/auth/register" : "/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username, password }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok) throw new Error(data.error || "登入失敗，請稍後再試");
    location.href = "/";
  } catch (e) {
    msg(e.message || "連線失敗，請稍後再試");
    btn.disabled = false;
    btn.textContent = old;
  }
});

// 已經登入就直接進主頁
fetch("/auth/me").then((r) => { if (r.ok) location.href = "/"; }).catch(() => {});
$("username").focus();

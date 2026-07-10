// popup.js

// ── View routing ─────────────────────────────────────────────────────────────
function showView(id) {
  document.querySelectorAll(".view").forEach(v => v.classList.remove("active"));
  document.getElementById(id).classList.add("active");
}

// ── Init ─────────────────────────────────────────────────────────────────────
async function init() {
  showView("view-loading");

  await msg("ADOPT_NATIVE_SESSION");

  let status = await msg("GET_STATUS");
  if (!status) {
    console.warn("GET_STATUS returned nothing; defaulting to auth view");
    status = { loggedIn: false };
  }
  msg("REFRESH_TIER");

  showDebug(status);

  if (!status.loggedIn) {
    showView("view-auth");
    return;
  }

  showView("view-main");
  renderMain(status);
}

async function showDebug(status) {
  const debug = await msg("GET_DEBUG");
  const box = document.createElement("div");
  box.style.cssText = "position:fixed;bottom:0;left:0;right:0;background:#fffbe6;border-top:2px solid #f0c000;font-size:10px;padding:8px;max-height:140px;overflow:auto;white-space:pre-wrap;z-index:9999;font-family:monospace;color:#333;";
  box.textContent = "DEBUG\n" +
    "loggedIn: " + status.loggedIn + "\n" +
    "bridge: " + JSON.stringify(debug, null, 1);
  document.body.appendChild(box);
}

init();

// ── Render main view ─────────────────────────────────────────────────────────
function renderMain(status) {
  const { enabled, tier, email, customRules = [], allowlist = [] } = status;

  document.getElementById("main-toggle").checked = enabled;
  document.getElementById("status-dot").className = "dot" + (enabled ? "" : " off");
  document.getElementById("status-text").textContent = enabled ? "Blocking AI requests" : "Blocking paused";
  document.getElementById("account-email").textContent = email || "—";

  const pill = document.getElementById("tier-pill");
  pill.textContent = tier === "pro" ? "PRO" : "FREE";
  pill.className = "tier-pill " + (tier === "pro" ? "tier-pro" : "tier-free");

  const isPro = tier === "pro";
  document.getElementById("pro-features").style.display = isPro ? "block" : "none";
  document.getElementById("upgrade-banner").style.display = isPro ? "none" : "block";

  if (isPro) {
    renderTags("custom-list", customRules, "custom");
    renderTags("allow-list", allowlist, "allow");
  }
}

function renderTags(containerId, items, type) {
  const container = document.getElementById(containerId);
  container.innerHTML = "";
  if (!items.length) {
    const hint = document.createElement("span");
    hint.className = "empty-hint";
    hint.textContent = "None added";
    container.appendChild(hint);
    return;
  }
  items.forEach(domain => {
    const tag = document.createElement("span");
    tag.className = "tag" + (type === "allow" ? " allow" : "");
    tag.innerHTML = `${domain} <button class="tag-x" data-domain="${domain}" data-type="${type}">×</button>`;
    container.appendChild(tag);
  });
}

// ── Main toggle ──────────────────────────────────────────────────────────────
document.getElementById("main-toggle").addEventListener("change", async (e) => {
  const enabled = e.target.checked;
  await msg("SET_ENABLED", { value: enabled });
  document.getElementById("status-dot").className = "dot" + (enabled ? "" : " off");
  document.getElementById("status-text").textContent = enabled ? "Blocking AI requests" : "Blocking paused";
});

// ── Custom rules ─────────────────────────────────────────────────────────────
document.getElementById("add-custom-btn").addEventListener("click", async () => {
  const input = document.getElementById("custom-input");
  const domain = input.value.trim();
  if (!domain) return;
  const res = await msg("ADD_CUSTOM_RULE", { domain });
  if (res.error === "pro_required") return showUpgradeNudge();
  if (res.ok) { renderTags("custom-list", res.customRules, "custom"); input.value = ""; }
});

document.getElementById("custom-input").addEventListener("keydown", e => {
  if (e.key === "Enter") document.getElementById("add-custom-btn").click();
});

// ── Allowlist ────────────────────────────────────────────────────────────────
document.getElementById("add-allow-btn").addEventListener("click", async () => {
  const input = document.getElementById("allow-input");
  const domain = input.value.trim();
  if (!domain) return;
  const res = await msg("ADD_ALLOWLIST", { domain });
  if (res.error === "pro_required") return showUpgradeNudge();
  if (res.ok) { renderTags("allow-list", res.allowlist, "allow"); input.value = ""; }
});

document.getElementById("allow-input").addEventListener("keydown", e => {
  if (e.key === "Enter") document.getElementById("add-allow-btn").click();
});

// ── Remove tags (delegation) ─────────────────────────────────────────────────
document.addEventListener("click", async (e) => {
  if (!e.target.classList.contains("tag-x")) return;
  const { domain, type } = e.target.dataset;
  if (type === "custom") {
    const res = await msg("REMOVE_CUSTOM_RULE", { domain });
    if (res.ok) renderTags("custom-list", res.customRules, "custom");
  } else {
    const res = await msg("REMOVE_ALLOWLIST", { domain });
    if (res.ok) renderTags("allow-list", res.allowlist, "allow");
  }
});

// ── Upgrade ──────────────────────────────────────────────────────────────────
document.getElementById("upgrade-btn")?.addEventListener("click", async () => {
  await msg("START_CHECKOUT");
  // After checkout opens, start polling for tier upgrade
  pollForUpgrade();
});

function showUpgradeNudge() {
  document.getElementById("upgrade-banner").style.display = "block";
  document.getElementById("upgrade-banner").scrollIntoView({ behavior: "smooth" });
}

async function pollForUpgrade() {
  const maxAttempts = 20;
  for (let i = 0; i < maxAttempts; i++) {
    await sleep(3000);
    const tierData = await msg("REFRESH_TIER");
    if (tierData.tier === "pro") {
      const status = await msg("GET_STATUS");
      renderMain(status);
      return;
    }
  }
}

// ── Sign out ─────────────────────────────────────────────────────────────────
document.getElementById("signout-btn").addEventListener("click", async () => {
  await msg("SIGN_OUT");
  showView("view-auth");
});

// ── Auth form ────────────────────────────────────────────────────────────────
let authMode = "signin"; // or "signup"

document.getElementById("auth-switch-btn").addEventListener("click", () => {
  authMode = authMode === "signin" ? "signup" : "signin";
  const isSignIn = authMode === "signin";
  document.getElementById("auth-title").textContent = isSignIn ? "Sign in" : "Create account";
  document.getElementById("auth-submit-btn").textContent = isSignIn ? "Sign in" : "Create account";
  document.getElementById("auth-switch-text").textContent = isSignIn ? "Don't have an account?" : "Already have an account?";
  document.getElementById("auth-switch-btn").textContent = isSignIn ? "Sign up" : "Sign in";
  document.getElementById("auth-error").textContent = "";
});

document.getElementById("auth-submit-btn").addEventListener("click", async () => {
  const email = document.getElementById("auth-email").value.trim();
  const password = document.getElementById("auth-password").value;
  const errorEl = document.getElementById("auth-error");
  const btn = document.getElementById("auth-submit-btn");

  if (!email || !password) { errorEl.textContent = "Please fill in all fields."; return; }

  btn.textContent = ""; btn.innerHTML = '<span class="spinner"></span>';
  btn.disabled = true;
  errorEl.textContent = "";

  const msgType = authMode === "signin" ? "SIGN_IN" : "SIGN_UP";
  const res = await msg(msgType, { email, password });

  btn.disabled = false;
  btn.textContent = authMode === "signin" ? "Sign in" : "Create account";

  if (!res.ok) {
    errorEl.textContent = res.error || "Something went wrong.";
    return;
  }

  if (res.confirmEmail) {
    errorEl.style.color = "#15803d";
    errorEl.textContent = "Check your email to confirm your account.";
    return;
  }

  const status = await msg("GET_STATUS");
  showView("view-main");
  renderMain(status);
});

document.getElementById("auth-password").addEventListener("keydown", e => {
  if (e.key === "Enter") document.getElementById("auth-submit-btn").click();
});

// ── Helpers ──────────────────────────────────────────────────────────────────
function msg(type, data = {}) {
  return new Promise(resolve => {
    let settled = false;
    const done = v => { if (!settled) { settled = true; resolve(v); } };
    const timer = setTimeout(() => done(undefined), 5000); // never hang
    try {
      const p = chrome.runtime.sendMessage({ type, ...data }, r => { clearTimeout(timer); done(r); });
      if (p && typeof p.then === "function") {
        p.then(r => { clearTimeout(timer); done(r); }).catch(() => { clearTimeout(timer); done(undefined); });
      }
    } catch (e) {
      clearTimeout(timer);
      done(undefined);
    }
  });
}

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

// popup.js

// ── View routing ─────────────────────────────────────────────────────────────
function showView(id) {
  document.querySelectorAll(".view").forEach(v => v.classList.remove("active"));
  document.getElementById(id).classList.add("active");
}

// ── Init ─────────────────────────────────────────────────────────────────────
async function init() {
  showView("view-loading");
  renderMain(await getStatus());
  showView("view-main");

  // Then check the account, synced settings and blocklist. What changes shows
  // up through the storage listener below.
  await msg("REFRESH_ALL");
}

async function getStatus() {
  const status = await msg("GET_STATUS");
  if (status) return status;
  // The background worker didn't answer, so show what is saved.
  console.warn("GET_STATUS returned nothing; reading saved state");
  const { enabled } = await chrome.storage.local.get("enabled");
  return { enabled: enabled !== false, loggedIn: false };
}

let trialAvailable = false;
let renderTimer;
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "local") return;
  clearTimeout(renderTimer);
  renderTimer = setTimeout(async () => renderMain(await getStatus()), 50);
});

init();

// ── Render main view ─────────────────────────────────────────────────────────
function renderSwitch(enabled) {
  document.getElementById("main-toggle").checked = enabled;
  document.getElementById("status-dot").className = "dot" + (enabled ? "" : " off");
  document.getElementById("status-text").textContent = enabled ? "Blocking AI requests" : "Blocking paused";
}

function show(id, visible, display = "block") {
  document.getElementById(id).style.display = visible ? display : "none";
}

// On iPhone and iPad everything but the switch is in the app.
const onPhone = location.protocol === "safari-web-extension:" && CSS.supports("-webkit-touch-callout", "none");

function renderMain(status) {
  const { enabled, loggedIn, tier, email, customRules = [], allowlist = [] } = status;
  const isPro = loggedIn && tier === "pro";

  renderSwitch(enabled);

  document.getElementById("account-email").textContent =
    loggedIn ? email || "—" : "Blocking works without an account";
  const pill = document.getElementById("tier-pill");
  pill.textContent = isPro ? "PRO" : "FREE";
  pill.className = "tier-pill " + (isPro ? "tier-pro" : "tier-free");

  show("tier-pill", loggedIn, "inline");
  show("signin-btn", !loggedIn && !onPhone, "inline-block");
  show("signout-btn", loggedIn && !(onPhone && status.fromApp), "inline");
  show("pro-features", isPro && !onPhone);
  show("phone-note", isPro && onPhone);
  show("upgrade-banner", loggedIn && !isPro && !onPhone);

  // Safari users get their review prompt from the iPhone app instead.
  const fromChrome = location.protocol === "chrome-extension:";
  show("review-card", fromChrome && !!status.firstUsedAt && !status.reviewDismissed, "flex");

  trialAvailable = !!status.tierData?.trial_available;
  renderTrialNote();

  const plan = status.tierData || {};
  const webPlan = isPro && plan.source === "stripe" && !plan.lifetime;
  show("plan-section", webPlan);
  if (webPlan) {
    const end = new Date(plan.current_period_end)
      .toLocaleDateString(undefined, { month: "long", day: "numeric", year: "numeric" });
    document.getElementById("plan-line").textContent =
      plan.subscription_status === "trialing" ? `Your free trial ends on ${end}.` : `Your plan runs until ${end}, then renews unless you cancel.`;
  }

  if (isPro) {
    document.getElementById("detect-toggle").checked = status.detectAI !== false;
    renderTags("custom-list", customRules, "custom");
    renderTags("allow-list", allowlist, "allow");
    renderFreshness(status);
  }
}

function renderFreshness({ remoteCount, blocklistCheckedAt, settingsSyncedAt, settingsSyncFailed }) {
  const when = (t) => new Date(t).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  document.getElementById("blocklist-info").textContent = blocklistCheckedAt
    ? `Blocklist: ${remoteCount} extra ${remoteCount === 1 ? "site" : "sites"}, checked ${when(blocklistCheckedAt)}`
    : "Blocklist: not checked yet";
  document.getElementById("sync-info").textContent = settingsSyncFailed
    ? "Settings: saved here, will sync later"
    : settingsSyncedAt ? `Settings: synced ${when(settingsSyncedAt)}` : "Settings: not synced yet";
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
    const remove = document.createElement("button");
    remove.className = "tag-x";
    remove.dataset.domain = domain;
    remove.dataset.type = type;
    remove.setAttribute("aria-label", `Remove ${domain}`);
    remove.textContent = "×";
    tag.append(domain, " ", remove);
    container.appendChild(tag);
  });
}

// ── Main toggle ──────────────────────────────────────────────────────────────
document.getElementById("main-toggle").addEventListener("change", async (e) => {
  const enabled = e.target.checked;
  const res = (await msg("SET_ENABLED", { value: enabled })) || (await setEnabledHere(enabled));
  // If the change didn't go through, put the switch back.
  renderSwitch(res.ok ? enabled : !enabled);
});

// The switch has to work even when the background worker doesn't answer.
async function setEnabledHere(enabled) {
  const ids = ["ruleset_ai"];
  try {
    await chrome.declarativeNetRequest.updateEnabledRulesets(
      enabled ? { enableRulesetIds: ids } : { disableRulesetIds: ids }
    );
    await chrome.storage.local.set({ enabled });
    return { ok: true };
  } catch (e) {
    console.error("setEnabledHere failed:", e);
    return { ok: false };
  }
}

// ── Free trial and plan ───────────────────────────────────────────────────────
function renderTrialNote() {
  const input = document.querySelector('input[name="plan"]:checked');
  const price = input.closest("label").querySelector("b").textContent;
  const trial = trialAvailable && input.value !== "lifetime";
  document.getElementById("trial-note").textContent = trial
    ? `Free for 3 days, then ${price} until you cancel. Cancel before it ends and you won't be charged.`
    : "";
  document.getElementById("upgrade-btn").textContent = trial ? "Start 3-day free trial →" : "Upgrade to Pro →";
}
for (const input of document.querySelectorAll('input[name="plan"]')) {
  input.addEventListener("change", renderTrialNote);
}

document.getElementById("manage-btn").addEventListener("click", async () => {
  const errorEl = document.getElementById("manage-error");
  errorEl.textContent = "";
  const res = await msg("MANAGE_PLAN");
  if (res && !res.ok) errorEl.textContent = res.error;
});

document.getElementById("detect-toggle").addEventListener("change", async (e) => {
  const value = e.target.checked;
  const res = await msg("SET_DETECT", { value });
  if (!res?.ok) e.target.checked = !value;
});

for (const id of ["review-link", "review-close"]) {
  document.getElementById(id).addEventListener("click", () => msg("DISMISS_REVIEW"));
}

// ── Custom rules ─────────────────────────────────────────────────────────────
document.getElementById("add-custom-btn").addEventListener("click", async () => {
  const input = document.getElementById("custom-input");
  const domain = input.value.trim();
  if (!domain) return;
  const res = await msg("ADD_CUSTOM_RULE", { domain });
  if (res?.error === "pro_required") return showUpgradeNudge();
  document.getElementById("custom-error").textContent = res?.ok ? "" : res?.error || "Could not save. Try again.";
  if (res?.ok) { renderTags("custom-list", res.customRules, "custom"); input.value = ""; }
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
  if (res?.error === "pro_required") return showUpgradeNudge();
  document.getElementById("allow-error").textContent = res?.ok ? "" : res?.error || "Could not save. Try again.";
  if (res?.ok) { renderTags("allow-list", res.allowlist, "allow"); input.value = ""; }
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
    if (res?.ok) renderTags("custom-list", res.customRules, "custom");
  } else {
    const res = await msg("REMOVE_ALLOWLIST", { domain });
    if (res?.ok) renderTags("allow-list", res.allowlist, "allow");
  }
});

// ── Upgrade ──────────────────────────────────────────────────────────────────
document.getElementById("upgrade-btn")?.addEventListener("click", async () => {
  const plan = document.querySelector('input[name="plan"]:checked').value;
  const errorEl = document.getElementById("upgrade-error");
  errorEl.textContent = "";
  const res = await msg("START_CHECKOUT", { plan });
  // No answer can just mean a slow connection, so only stop on a clear error.
  if (res && !res.ok) { errorEl.textContent = res.error; return; }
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
    if (tierData?.tier === "pro") {
      await msg("REFRESH_ALL");
      return;
    }
  }
}

// ── Sign out ─────────────────────────────────────────────────────────────────
document.getElementById("signout-btn").addEventListener("click", async () => {
  await msg("SIGN_OUT");
  renderMain(await getStatus());
});

document.getElementById("signin-btn").addEventListener("click", () => showView("view-auth"));
document.getElementById("auth-back-btn").addEventListener("click", () => showView("view-main"));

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

  if (!res?.ok) {
    errorEl.textContent = res?.error || "Something went wrong.";
    return;
  }

  if (res.confirmEmail) {
    errorEl.style.color = "#15803d";
    errorEl.textContent = "Check your email to confirm your account.";
    return;
  }

  document.getElementById("auth-password").value = "";
  renderMain(await getStatus());
  showView("view-main");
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

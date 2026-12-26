self.addEventListener("error", (e) => {
  console.error("[BGW error]", e.message, e.filename, e.lineno, e.colno);
});
self.addEventListener("unhandledrejection", (e) => {
  console.error("[BGW rejection]", e.reason && (e.reason.stack || e.reason.message || e.reason));
});
console.log("[BGW] top of file reached");


// background.js — AI Blocker Pro service worker

console.log("WORKER ALIVE", Date.now());

const CONFIG = {
  SUPABASE_URL: "https://vxngjzuqvxwvnbokcpvh.supabase.co",
  SUPABASE_ANON_KEY: "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InZ4bmdqenVxdnh3dm5ib2tjcHZoIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODEzNzUwNjksImV4cCI6MjA5Njk1MTA2OX0.uSbTFI2-YP_dnaxu5KIb6sD1R0J_LqucgbNFcvRJ7AM",
  SITE_URL: "https://aiblocker.netlify.app",
};

const RULESET_ID = "ruleset_ai";

// ─── Static ruleset ──────────────────────────────────────────────────────────
async function setRulesetEnabled(enabled) {
  await chrome.declarativeNetRequest.updateEnabledRulesets(
    enabled
      ? { enableRulesetIds: [RULESET_ID] }
      : { disableRulesetIds: [RULESET_ID] }
  );
}

// Match the ruleset to the saved on/off switch. Safari silently drops static
// rulesets, and an extension update turns them back on, so check on every start.
async function ensureRuleset() {
  try {
    const { enabled } = await chrome.storage.local.get("enabled");
    const wanted = enabled !== false;
    const active = await chrome.declarativeNetRequest.getEnabledRulesets();
    if (active.includes(RULESET_ID) !== wanted) {
      await setRulesetEnabled(wanted);
      console.log("[AI Blocker] ruleset", wanted ? "enabled" : "disabled");
    }
  } catch (e) {
    console.error("[AI Blocker] ensureRuleset failed:", e);
  }
}

chrome.runtime.onStartup.addListener(ensureRuleset);
// ensureRuleset(); // run immediately on worker load

// ─── Init ────────────────────────────────────────────────────────────────────

chrome.runtime.onInstalled.addListener(async () => {
  const existing = await chrome.storage.local.get(["enabled", "customRules", "allowlist", "session"]);
  if (existing.enabled === undefined) {
    await chrome.storage.local.set({
      enabled: true,
      customRules: [],
      allowlist: [],
      blockedCount: 0,
      session: null,
      tier: "free",
    });
  }
  await ensureRuleset();
});

// ─── Message Router ──────────────────────────────────────────────────────────

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  const handlers = {
    GET_STATUS:        () => getStatus().then(sendResponse),
    ADOPT_NATIVE_SESSION: () => adoptNativeSession().then((ok) => sendResponse({ ok })),
    SET_ENABLED:       () => setEnabled(msg.value).then(sendResponse),
    SIGN_IN:           () => signIn(msg.email, msg.password).then(sendResponse),
    SIGN_UP:           () => signUp(msg.email, msg.password).then(sendResponse),
    SIGN_OUT:          () => signOut().then(sendResponse),
    REFRESH_TIER:      () => refreshTier().then(sendResponse),
    START_CHECKOUT:    () => startCheckout().then(sendResponse),
    ADD_CUSTOM_RULE:   () => requirePro(sendResponse, () => addCustomRule(msg.domain).then(sendResponse)),
    REMOVE_CUSTOM_RULE:() => removeCustomRule(msg.domain).then(sendResponse),
    ADD_ALLOWLIST:     () => requirePro(sendResponse, () => addAllowlist(msg.domain).then(sendResponse)),
    REMOVE_ALLOWLIST:  () => removeAllowlist(msg.domain).then(sendResponse),
    RESET_COUNT:       () => chrome.storage.local.set({ blockedCount: 0 }).then(() => sendResponse({ ok: true })),
  };
  const handler = handlers[msg.type];
  if (handler) { handler(); return true; }
});

// ─── Auth ────────────────────────────────────────────────────────────────────

async function supabaseFetch(path, options = {}, token = null) {
  const headers = {
    "Content-Type": "application/json",
    "apikey": CONFIG.SUPABASE_ANON_KEY,
    ...(token ? { "Authorization": `Bearer ${token}` } : { "Authorization": `Bearer ${CONFIG.SUPABASE_ANON_KEY}` }),
    ...options.headers,
  };
  const res = await fetch(`${CONFIG.SUPABASE_URL}${path}`, { ...options, headers });
  const data = await res.json().catch(() => ({}));
  return { ok: res.ok, status: res.status, data };
}

async function signIn(email, password) {
  const { ok, data } = await supabaseFetch("/auth/v1/token?grant_type=password", {
    method: "POST",
    body: JSON.stringify({ email, password }),
  });
  if (!ok) return { ok: false, error: data.error_description || "Sign in failed" };
  await chrome.storage.local.set({ session: data });
  await refreshTier(data.access_token);
  return { ok: true };
}

async function signUp(email, password) {
  const { ok, data } = await supabaseFetch("/auth/v1/signup", {
    method: "POST",
    body: JSON.stringify({ email, password }),
  });
  if (!ok) return { ok: false, error: data.error_description || "Sign up failed" };
  // Auto sign in after signup
  if (data.access_token) {
    await chrome.storage.local.set({ session: data });
    await refreshTier(data.access_token);
    return { ok: true };
  }
  return { ok: true, confirmEmail: true };
}

async function signOut() {
  const { session } = await chrome.storage.local.get("session");
  if (session?.access_token) {
    await supabaseFetch("/auth/v1/logout", { method: "POST" }, session.access_token).catch(() => {});
  }
  await chrome.storage.local.set({ session: null, tier: "free" });
  await syncDynamicRules();
  return { ok: true };
}


// ─── Native session bridge (Safari/iOS) ──────────────────────────────────────
// On iOS the container app owns sign-in. It writes the Supabase session into a
// shared App Group; SafariWebExtensionHandler hands it to us here. Chrome has no
// sendNativeMessage, so this is a no-op there and normal in-popup auth applies.
async function adoptNativeSession() {
  const rt = (typeof browser !== "undefined" && browser.runtime) || chrome.runtime;
  if (!rt || typeof rt.sendNativeMessage !== "function") return false;

  try {
    const reply = await new Promise((resolve, reject) => {
      try {
        rt.sendNativeMessage("application.id", { type: "GET_SESSION" }, (r) => {
          const err = chrome.runtime.lastError;
          if (err) reject(err); else resolve(r);
        });
      } catch (e) { reject(e); }
    });

    const session = reply && reply.session;
    if (!session || !session.access_token) return false;

    const existing = await chrome.storage.local.get("session");
    if (existing.session?.access_token === session.access_token) return true; // already current

    await chrome.storage.local.set({ session });
    await refreshTier(session.access_token);
    console.log("[AI Blocker] adopted native session for", session.user?.email);
    return true;
  } catch (e) {
    console.log("[AI Blocker] no native session:", e?.message || e);
    return false;
  }
}

async function refreshTier(token = null) {
  if (!token) {
    const { session } = await chrome.storage.local.get("session");
    token = session?.access_token;
  }
  if (!token) {
    await chrome.storage.local.set({ tier: "free" });
    return { tier: "free" };
  }
  try {
    const res = await fetch(
      `${CONFIG.SUPABASE_URL}/functions/v1/verify-subscription`,
      { headers: { "Authorization": `Bearer ${token}`, "Content-Type": "application/json" } }
    );
    if (res.status === 401 || res.status === 403) {
      // Token invalid — the account was likely deleted or the session expired.
      // Fully sign the extension out rather than leaving a dead session cached.
      await chrome.storage.local.set({ session: null, tier: "free" });
      return { tier: "free", signedOut: true };
    }
    if (!res.ok) {
      await chrome.storage.local.set({ tier: "free" });
      return { tier: "free" };
    }
    const data = await res.json();
    await chrome.storage.local.set({ tier: data.tier, tierData: data });
    await syncDynamicRules();
    return data;
  } catch {
    return { tier: "free" };
  }
}

// ─── Checkout ────────────────────────────────────────────────────────────────

async function startCheckout() {
  const { session } = await chrome.storage.local.get("session");
  if (!session?.access_token) return { ok: false, error: "Not signed in" };

  const res = await fetch(`${CONFIG.SUPABASE_URL}/functions/v1/create-checkout`, {
    method: "POST",
    headers: {
      "Authorization": `Bearer ${session.access_token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      success_url: `${CONFIG.SITE_URL}/success`,
      cancel_url: `${CONFIG.SITE_URL}/#pricing`,
    }),
  });

  const data = await res.json();
  if (!res.ok || !data.url) return { ok: false, error: "Could not create checkout" };

  // Open Stripe checkout in a new tab
  await chrome.tabs.create({ url: data.url });
  return { ok: true };
}

// ─── Guard ───────────────────────────────────────────────────────────────────

async function requirePro(sendResponse, fn) {
  const { tier } = await chrome.storage.local.get("tier");
  if (tier !== "pro") {
    sendResponse({ ok: false, error: "pro_required" });
    return;
  }
  fn();
}

// ─── Status ──────────────────────────────────────────────────────────────────

async function getStatus() {
  const data = await chrome.storage.local.get([
    "enabled", "customRules", "allowlist", "blockedCount", "session", "tier", "tierData"
  ]);
  return {
    ...data,
    loggedIn: !!data.session?.access_token,
    email: data.tierData?.email || null,
  };
}

// ─── Toggle ──────────────────────────────────────────────────────────────────

async function setEnabled(enabled) {
  try {
    await setRulesetEnabled(enabled);
  } catch (e) {
    console.error("[AI Blocker] setEnabled failed:", e);
    return { ok: false, error: "Could not change blocking" };
  }
  await chrome.storage.local.set({ enabled });
  await syncDynamicRules();
  return { ok: true };
}

// ─── Rules sync ──────────────────────────────────────────────────────────────

async function syncDynamicRules() {
  const { enabled, customRules = [], allowlist = [], tier } = await chrome.storage.local.get([
    "enabled", "customRules", "allowlist", "tier"
  ]);

  const existing = await chrome.declarativeNetRequest.getDynamicRules();
  const existingIds = existing.map(r => r.id);
  if (existingIds.length > 0) {
    await chrome.declarativeNetRequest.updateDynamicRules({ removeRuleIds: existingIds });
  }

  if (!enabled) return;

  const newRules = [];
  let id = 1000;

  // Pro-only: custom block rules
  if (tier === "pro") {
    for (const domain of customRules) {
      newRules.push({
        id: id++,
        priority: 1,
        action: { type: "block" },
        condition: {
          urlFilter: `||${domain}^`,
          resourceTypes: ["xmlhttprequest", "main_frame", "sub_frame"],
        },
      });
    }

    // Pro-only: allowlist (higher priority than blocks)
    for (const domain of allowlist) {
      newRules.push({
        id: id++,
        priority: 10,
        action: { type: "allow" },
        condition: {
          urlFilter: `||${domain}^`,
          resourceTypes: ["xmlhttprequest", "main_frame", "sub_frame"],
        },
      });
    }
  }

  if (newRules.length > 0) {
    await chrome.declarativeNetRequest.updateDynamicRules({ addRules: newRules });
  }
}

// ─── Custom rules ────────────────────────────────────────────────────────────

function cleanDomain(d) {
  return d.replace(/^https?:\/\//, "").replace(/\/$/, "").toLowerCase().trim();
}

async function addCustomRule(domain) {
  domain = cleanDomain(domain);
  const { customRules = [] } = await chrome.storage.local.get("customRules");
  if (!customRules.includes(domain)) {
    customRules.push(domain);
    await chrome.storage.local.set({ customRules });
    await syncDynamicRules();
  }
  return { ok: true, customRules };
}

async function removeCustomRule(domain) {
  const { customRules = [] } = await chrome.storage.local.get("customRules");
  const updated = customRules.filter(d => d !== domain);
  await chrome.storage.local.set({ customRules: updated });
  await syncDynamicRules();
  return { ok: true, customRules: updated };
}

async function addAllowlist(domain) {
  domain = cleanDomain(domain);
  const { allowlist = [] } = await chrome.storage.local.get("allowlist");
  if (!allowlist.includes(domain)) {
    allowlist.push(domain);
    await chrome.storage.local.set({ allowlist });
    await syncDynamicRules();
  }
  return { ok: true, allowlist };
}

async function removeAllowlist(domain) {
  const { allowlist = [] } = await chrome.storage.local.get("allowlist");
  const updated = allowlist.filter(d => d !== domain);
  await chrome.storage.local.set({ allowlist: updated });
  await syncDynamicRules();
  return { ok: true, allowlist: updated };
}

// ─── AI Mode redirect ────────────────────────────────────────────────────────
// Google's "AI Mode" (udm=50) loads via in-page history navigation, which the
// declarativeNetRequest main_frame redirect can't intercept (no network request
// fires). webNavigation sees these history updates at the browser level, so we
// catch them here and force the search back to plain Web results (udm=14).

const AI_MODE_UDM = "50";
const WEB_UDM = "14";

async function redirectGoogleAI(details) {
  if (details.frameId !== 0) return; // top-level frame only

  let url;
  try { url = new URL(details.url); } catch { return; }
  if (url.hostname !== "www.google.com") return;
  if (url.pathname !== "/search") return;

  const udm = url.searchParams.get("udm");

  // Already plain Web results -> nothing to do (also prevents redirect loops).
  if (udm === WEB_UDM) return;

  // Act on AI Mode (udm=50) AND on normal searches that would show an
  // AI Overview (no udm, or any udm other than 14). Safari's declarativeNetRequest
  // queryTransform redirect (rules.json rule 21) is silently ignored, so we do the
  // udm=14 rewrite here in the worker via webNavigation instead.

  const { enabled } = await chrome.storage.local.get("enabled");
  if (enabled === false) return;

  url.searchParams.set("udm", WEB_UDM);
  chrome.tabs.update(details.tabId, { url: url.toString() });
}

const AI_MODE_FILTER = { url: [{ pathPrefix: "/search" }] };

// onBeforeNavigate catches full navigations; onHistoryStateUpdated catches the
// in-page tab click (pushState) that was slipping through before.

function registerWebNavigation() {
  if (!globalThis.chrome || !chrome.webNavigation) {
    console.warn("[AI Blocker] chrome.webNavigation unavailable; AI Mode redirect disabled");
    return;
  }
  if (registerWebNavigation._done) return;
  registerWebNavigation._done = true;
  chrome.webNavigation.onBeforeNavigate.addListener(redirectGoogleAI, AI_MODE_FILTER);
  chrome.webNavigation.onHistoryStateUpdated.addListener(redirectGoogleAI, AI_MODE_FILTER);
  console.log("[AI Blocker] webNavigation listeners registered");
}
setTimeout(registerWebNavigation, 0);
chrome.runtime.onStartup.addListener(registerWebNavigation);
chrome.runtime.onStartup.addListener(() => { adoptNativeSession(); });
setTimeout(() => { adoptNativeSession(); }, 0);
chrome.runtime.onInstalled.addListener(registerWebNavigation);

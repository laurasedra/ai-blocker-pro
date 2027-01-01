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

const REFRESH_ALARM = "refresh";
const REFRESH_MINUTES = 6 * 60;         // background check for Pro status, settings and blocklist
const BLOCKLIST_MAX_AGE = 60 * 60_000;  // opening the popup re-checks the blocklist after an hour
const MAX_ENTRIES = 500;                // per list; the database enforces the same limit

// A plain site name such as "example.com". Same rule as is_domain() in the database.
const DOMAIN_PATTERN = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]([a-z0-9-]{0,61}[a-z0-9])$/;
const isDomain = (d) => typeof d === "string" && DOMAIN_PATTERN.test(d);

// Runs storage read-then-write steps one at a time, so a sync that finishes
// while the user is editing can't overwrite the edit. Never nest calls.
let lockTail = Promise.resolve();
function locked(fn) {
  const run = lockTail.then(fn);
  lockTail = run.catch(() => {});
  return run;
}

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
    const saved = await chrome.storage.local.get(["enabled", "tier", "allowlist"]);
    const wanted = saved.enabled !== false && !(await keptBuiltInRules(saved));
    const active = await chrome.declarativeNetRequest.getEnabledRulesets();
    if (active.includes(RULESET_ID) !== wanted) {
      await setRulesetEnabled(wanted);
      console.log("[AI Blocker] ruleset", wanted ? "enabled" : "disabled");
    }
  } catch (e) {
    console.error("[AI Blocker] ensureRuleset failed:", e);
  }
}

// Safari has let built-in block rules win over allow rules, so an allowed site
// must not be blocked by any rule at all. The built-in rules can't be edited, so
// when one of their sites is allowed they are switched off, and the others are
// added as dynamic rules instead. Returns those, or null to use the built-in ones.
let builtInRules;
async function keptBuiltInRules({ enabled, tier, allowlist = [] }) {
  if (enabled === false || tier !== "pro" || !allowlist.length) return null;
  builtInRules ??= fetch(chrome.runtime.getURL("rules.json")).then((res) => res.json());
  let rules;
  try {
    rules = await builtInRules;
  } catch (e) {
    builtInRules = undefined;
    throw e;
  }
  const allowed = allowedSites(allowlist);
  const kept = rules.filter((rule) => {
    const site = rule.condition.urlFilter.replace(/^\|\|/, "").split(/[\^/]/)[0];
    return !isCovered(site, allowed);
  });
  return kept.length < rules.length ? kept : null;
}

const withoutWww = (d) => d.replace(/^www\./, "");
const isCovered = (site, sites) => sites.some((d) => site === d || site.endsWith(`.${d}`));

// Other addresses a service needs. Typing claude.com ends up at claude.ai.
const ALSO_ALLOW = {
  "claude.ai": ["claude.com", "api.anthropic.com"],
  "claude.com": ["claude.ai", "api.anthropic.com"],
  "chatgpt.com": ["chat.com", "chat.openai.com"],
  "chat.com": ["chatgpt.com", "chat.openai.com"],
  "chat.openai.com": ["chatgpt.com"],
  "openai.com": ["chatgpt.com"],
  "copilot.com": ["copilot.microsoft.com"],
  "copilot.microsoft.com": ["copilot.com"],
};
function allowedSites(allowlist) {
  const sites = allowlist.map(withoutWww);
  return [...new Set(sites.flatMap((d) => [d, ...(ALSO_ALLOW[d] || [])]))];
}

chrome.runtime.onStartup.addListener(ensureRuleset);
// Safari doesn't reliably fire onStartup or onInstalled, so also check on every load.
const rulesetReady = Promise.resolve().then(ensureRuleset); // after this file has loaded

// ─── Init ────────────────────────────────────────────────────────────────────

chrome.runtime.onInstalled.addListener(async () => {
  const existing = await chrome.storage.local.get("enabled");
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
  await refreshAll();
});

// ─── Background refresh ──────────────────────────────────────────────────────

async function ensureAlarm() {
  if (!chrome.alarms) return;
  const alarm = await chrome.alarms.get(REFRESH_ALARM);
  if (alarm?.periodInMinutes !== REFRESH_MINUTES) {
    await chrome.alarms.create(REFRESH_ALARM, { periodInMinutes: REFRESH_MINUTES });
  }
}

// Bring Pro status, synced settings and the blocklist up to date. Each part
// keeps its last good copy if the server can't be reached.
async function refreshAll({ blocklistMaxAge = 0 } = {}) {
  await adoptNativeSession();
  const result = await refreshTier();
  if (result.tier === "pro") {
    await Promise.all([syncSettings(), refreshBlocklist(blocklistMaxAge)]);
  }
  return result;
}

chrome.alarms?.onAlarm.addListener((alarm) => {
  if (alarm.name === REFRESH_ALARM) refreshAll();
  if (alarm.name === APP_ALARM) checkApp();
});
chrome.runtime.onStartup.addListener(() => { refreshAll(); });
ensureAlarm().catch((e) => console.error("[AI Blocker] alarm failed:", e));

// ─── Message Router ──────────────────────────────────────────────────────────

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  const handlers = {
    GET_STATUS:        () => getStatus().then(sendResponse),
    REFRESH_ALL:       () => refreshAll({ blocklistMaxAge: BLOCKLIST_MAX_AGE }).then(sendResponse),
    SET_ENABLED:       () => setEnabled(msg.value).then(sendResponse),
    SIGN_IN:           () => signIn(msg.email, msg.password).then(sendResponse),
    SIGN_UP:           () => signUp(msg.email, msg.password).then(sendResponse),
    SIGN_OUT:          () => signOut().then(sendResponse),
    REFRESH_TIER:      () => refreshTier().then(sendResponse),
    START_CHECKOUT:    () => startCheckout(msg.plan).then(sendResponse),
    MANAGE_PLAN:       () => managePlan().then(sendResponse),
    SET_DETECT:        () => requirePro(sendResponse, () => setDetect(msg.value).then(sendResponse)),
    SEARCH_CLEANED:    () => noteFirstUse().then(() => sendResponse({ ok: true })),
    DISMISS_REVIEW:    () => chrome.storage.local.set({ reviewDismissed: true }).then(() => sendResponse({ ok: true })),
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
  // Give up on a stuck connection. (AbortSignal.timeout needs Safari 16.)
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), 15_000);
  try {
    const res = await fetch(`${CONFIG.SUPABASE_URL}${path}`, { ...options, headers, signal: abort.signal });
    const data = await res.json().catch(() => ({}));
    return { ok: res.ok, status: res.status, data };
  } finally {
    clearTimeout(timer);
  }
}

async function signIn(email, password) {
  const { ok, data } = await supabaseFetch("/auth/v1/token?grant_type=password", {
    method: "POST",
    body: JSON.stringify({ email, password }),
  });
  if (!ok) return { ok: false, error: data.error_description || data.msg || "Sign in failed" };
  await startSession(data);
  return { ok: true };
}

async function signUp(email, password) {
  const { ok, data } = await supabaseFetch("/auth/v1/signup", {
    method: "POST",
    body: JSON.stringify({ email, password }),
  });
  if (!ok) return { ok: false, error: data.error_description || data.msg || "Sign up failed" };
  // Auto sign in after signup
  if (data.access_token) {
    await startSession(data);
    return { ok: true };
  }
  return { ok: true, confirmEmail: true };
}

async function signOut() {
  const { session } = await chrome.storage.local.get("session");
  // Sign out this browser only. A session shared by the iOS app stays valid
  // there, so it is only forgotten here.
  if (session?.access_token && !session.fromApp) {
    await supabaseFetch("/auth/v1/logout?scope=local", { method: "POST" }, session.access_token).catch(() => {});
  }
  await endSession();
  return { ok: true };
}

// ─── Session ─────────────────────────────────────────────────────────────────

class TemporaryError extends Error {}

// Save a new sign-in, then load that account's Pro status, settings and blocklist.
async function startSession(session) {
  await chrome.storage.local.set({ session });
  await claimSettings();
  const { tier } = await refreshTier();
  if (tier === "pro") {
    // Don't hold up the sign-in screen for these.
    syncSettings();
    refreshBlocklist();
  }
}

// Forget the session. When one is passed in, do nothing if the user has signed
// in again since.
async function endSession(expected = null) {
  await locked(async () => {
    const { session } = await chrome.storage.local.get("session");
    if (expected && session?.access_token !== expected.access_token) return;
    await chrome.storage.local.set({
      session: null, tier: "free", tierData: null, endedToken: expected?.access_token || null,
    });
  });
  await syncDynamicRules();
}

function readToken(token) {
  try {
    const part = token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
    return JSON.parse(atob(part));
  } catch {
    return {};
  }
}

// Sign-ins last an hour, so renew them as needed. Returns null when signed out.
// Throws TemporaryError when the server can't be reached.
let renewing = null;
async function getAccessToken({ force = false } = {}) {
  const { session } = await chrome.storage.local.get("session");
  if (!session?.access_token) return null;
  const { exp } = readToken(session.access_token);
  if (!force && exp && exp * 1000 > Date.now() + 60_000) return session.access_token;

  // One renewal at a time: each refresh token works only once.
  renewing ??= renewSession(session).finally(() => { renewing = null; });
  return renewing;
}

async function renewSession(session) {
  if (!session.refresh_token) {
    await endSession(session);
    return null;
  }
  let res;
  try {
    res = await supabaseFetch("/auth/v1/token?grant_type=refresh_token", {
      method: "POST",
      body: JSON.stringify({ refresh_token: session.refresh_token }),
    });
  } catch (e) {
    throw new TemporaryError(e.message);
  }
  if (res.status === 400 || res.status === 403) {
    // The account was deleted or the sign-in was ended.
    await endSession(session);
    return null;
  }
  if (!res.ok || !res.data.access_token) throw new TemporaryError(`status ${res.status}`);

  const renewed = { ...session, ...res.data };
  const saved = await locked(async () => {
    const { session: current } = await chrome.storage.local.get("session");
    if (current?.access_token !== session.access_token) return false;
    await chrome.storage.local.set({ session: renewed });
    return true;
  });
  if (!saved) return (await chrome.storage.local.get("session")).session?.access_token || null;
  if (session.fromApp) {
    // Keep the app's copy current, because the old refresh token no longer works.
    await sendNative({
      type: "SAVE_SESSION",
      previousAccessToken: session.access_token,
      accessToken: renewed.access_token,
      refreshToken: renewed.refresh_token,
    }).catch(() => {});
  }
  return renewed.access_token;
}

// ─── Native session bridge (Safari/iOS) ──────────────────────────────────────
// On iOS the container app owns sign-in. It writes the Supabase session into a
// shared App Group; SafariWebExtensionHandler hands it to us here. Chrome has no
// sendNativeMessage, so this is a no-op there and normal in-popup auth applies.
function sendNative(message) {
  const rt = (typeof browser !== "undefined" && browser.runtime) || chrome.runtime;
  if (!rt || typeof rt.sendNativeMessage !== "function") {
    return Promise.reject(new Error("not available"));
  }
  return new Promise((resolve, reject) => {
    setTimeout(() => reject(new Error("no answer")), 3000);
    rt.sendNativeMessage("application.id", message, (reply) => {
      const err = chrome.runtime.lastError;
      if (err) reject(err); else resolve(reply);
    });
  });
}

// Returns the app's settings, or nothing if there is no app.
async function adoptNativeSession() {
  let reply;
  try {
    reply = await sendNative({ type: "GET_SESSION" });
  } catch {
    return; // no app to ask
  }
  if (!reply || !("session" in reply)) return;
  await takeAppSession(reply.session);
  const settings = reply.settings || {};
  const { detectAI } = await chrome.storage.local.get("detectAI");
  if (typeof settings.detectAI === "boolean" && settings.detectAI !== (detectAI !== false)) {
    await setDetect(settings.detectAI);
  }
  return settings;
}

async function takeAppSession(shared) {
  const { session: current, appSessionId, endedToken } =
    await chrome.storage.local.get(["session", "appSessionId", "endedToken"]);

  if (!shared?.access_token) {
    // Signed out in the app, so sign out here too.
    if (current?.fromApp) await endSession(current);
    await chrome.storage.local.remove("appSessionId");
    return;
  }
  // The server already refused this one. Wait for the app to renew it.
  if (!current && shared.access_token === endedToken) return;
  // While signed in, take each app sign-in once, then only tokens it renewed.
  // Signed out means we lost a session the app still has, so take it again.
  const { session_id: sharedId = shared.access_token, exp } = readToken(shared.access_token);
  if (current && sharedId === appSessionId) {
    if (current?.fromApp && exp > readToken(current.access_token).exp) {
      await chrome.storage.local.set({ session: { ...current, ...shared } });
    }
    return;
  }

  await chrome.storage.local.set({ appSessionId: sharedId });
  if (current?.access_token === shared.access_token) {
    await chrome.storage.local.set({ session: { ...current, fromApp: true } });
    return;
  }
  await startSession({ ...shared, fromApp: true });
}

// Changes made in the app. Its edits go to the account, so a new stamp means
// "check the account again". The stamp is only kept once that has worked.
let appCheckedAt = 0;
let appChecking = null;
function checkApp() {
  if (appChecking || Date.now() - appCheckedAt < 1000) return appChecking;
  appChecking = (async () => {
    const settings = await adoptNativeSession();
    if (!settings) return;
    const { appSettingsStamp } = await chrome.storage.local.get("appSettingsStamp");
    if (!settings.stamp || settings.stamp === appSettingsStamp) return;
    const { tier, known } = await refreshTier();
    if (!known) return; // offline, so try again next time
    if (tier === "pro") {
      await Promise.all([syncSettings(), refreshBlocklist(BLOCKLIST_MAX_AGE)]);
      const { settingsSyncFailed } = await chrome.storage.local.get("settingsSyncFailed");
      if (settingsSyncFailed) return;
    }
    await chrome.storage.local.set({ appSettingsStamp: settings.stamp });
  })()
    .catch((e) => console.error("[AI Blocker] app check failed:", e))
    .finally(() => { appChecking = null; appCheckedAt = Date.now(); });
  return appChecking;
}

// The app can't call the extension, so ask it whenever something happens in
// Safari. A page load alone isn't enough: a page that is still blocked may never
// count as loading, which is just when a site has been allowed. The alarm is the
// backstop. Only the timing is used, never the page's address.
const APP_ALARM = "app";
function watchForAppChanges() {
  if (self.location.protocol !== "safari-web-extension:") return;
  const check = () => { checkApp(); };
  for (const event of [
    chrome.tabs?.onUpdated, chrome.tabs?.onActivated, chrome.tabs?.onCreated,
    chrome.windows?.onFocusChanged,
    chrome.webNavigation?.onBeforeNavigate, chrome.webNavigation?.onErrorOccurred,
  ]) {
    try {
      event?.addListener(check);
    } catch (e) {
      console.error("[AI Blocker] watchForAppChanges failed:", e);
    }
  }
  ensureAppAlarm().catch((e) => console.error("[AI Blocker] app alarm failed:", e));
}
async function ensureAppAlarm() {
  if (!chrome.alarms) return;
  const alarm = await chrome.alarms.get(APP_ALARM);
  if (!alarm) await chrome.alarms.create(APP_ALARM, { periodInMinutes: 1 });
}
watchForAppChanges();

// ─── Pro status ──────────────────────────────────────────────────────────────

const verifySubscription = (token) =>
  supabaseFetch("/functions/v1/verify-subscription", {}, token);

async function refreshTier() {
  let token, res;
  try {
    token = await getAccessToken();
    if (!token) return await signedOutTier();
    res = await verifySubscription(token);
    if (res.status === 401 || res.status === 403) {
      token = await getAccessToken({ force: true });
      if (!token) return await signedOutTier();
      res = await verifySubscription(token);
    }
  } catch {
    return lastKnownTier();
  }
  if (res.status === 401 || res.status === 403) {
    // Still refused with a new token, so the account is gone.
    const { session } = await chrome.storage.local.get("session");
    if (session?.access_token === token) await endSession(session);
    return { tier: "free", signedOut: true };
  }
  if (!res.ok || !res.data.tier) return lastKnownTier();

  await locked(async () => {
    const { session } = await chrome.storage.local.get("session");
    if (session?.access_token !== token) return; // signed out or switched meanwhile
    await chrome.storage.local.set({ tier: res.data.tier, tierData: res.data });
  });
  await syncDynamicRules();
  return { ...res.data, known: true };
}

async function signedOutTier() {
  await chrome.storage.local.set({ tier: "free", tierData: null });
  await syncDynamicRules();
  return { tier: "free", signedOut: true, known: true };
}

// The server couldn't answer. Someone who paid keeps Pro until the end of the
// period we last saw.
async function lastKnownTier() {
  const { tier, tierData } = await chrome.storage.local.get(["tier", "tierData"]);
  if (tier === "pro" && (tierData?.lifetime || new Date(tierData?.current_period_end) > new Date())) return { tier };
  await chrome.storage.local.set({ tier: "free" });
  await syncDynamicRules();
  return { tier: "free" };
}

// ─── Checkout ────────────────────────────────────────────────────────────────

// Stripe's own page for cancelling, changing plan or updating a card.
async function managePlan() {
  const token = await getAccessToken().catch(() => null);
  if (!token) return { ok: false, error: "Not signed in" };
  try {
    const res = await fetch(`${CONFIG.SUPABASE_URL}/functions/v1/billing-portal`, {
      method: "POST",
      headers: { "Authorization": `Bearer ${token}`, "Content-Type": "application/json" },
    });
    const { url } = await res.json();
    if (!url) throw new Error("no url");
    await chrome.tabs.create({ url });
    return { ok: true };
  } catch {
    return { ok: false, error: "Could not open your plan. Please try again, or email laurasedra9@gmail.com to cancel." };
  }
}

async function startCheckout(plan = "monthly") {
  const token = await getAccessToken().catch(() => null);
  if (!token) return { ok: false, error: "Not signed in" };

  const res = await fetch(`${CONFIG.SUPABASE_URL}/functions/v1/create-checkout`, {
    method: "POST",
    headers: {
      "Authorization": `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      plan,
      trial: true, // the server decides who still has one
      success_url: `${CONFIG.SITE_URL}/success`,
      cancel_url: `${CONFIG.SITE_URL}/#pricing`,
    }),
  });

  const data = await res.json().catch(() => ({}));
  if (data.error === "already_pro") return { ok: false, error: "This account already has Pro. Close and reopen this window." };
  if (!res.ok || !data.url) return { ok: false, error: "Could not open checkout. Please try again." };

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
    "enabled", "customRules", "allowlist", "blockedCount", "session", "tier", "tierData",
    "remoteBlocklist", "blocklistCheckedAt", "settingsSyncedAt", "settingsSyncFailed",
    "detectAI", "firstUsedAt", "reviewDismissed"
  ]);
  const { session, remoteBlocklist = [], ...status } = data;
  return {
    ...status,
    enabled: data.enabled !== false,
    detectAI: data.detectAI !== false,
    loggedIn: !!session?.access_token,
    fromApp: !!session?.fromApp,
    email: data.tierData?.email || session?.user?.email || null,
    remoteCount: remoteBlocklist.length,
  };
}

// ─── Toggle ──────────────────────────────────────────────────────────────────

async function setEnabled(enabled) {
  await rulesetReady; // or the check on load could undo this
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

async function setDetect(detectAI) {
  await chrome.storage.local.set({ detectAI });
  await syncDynamicRules();
  return { ok: true };
}

// ─── Rules sync ──────────────────────────────────────────────────────────────

const RULES_VERSION = 2;       // raise this when the rules are built differently
const BUILT_IN_RULE_ID = 50000;
const DETECT_RULE_ID = 100000; // well above the ids used for site rules
const RESOURCE_TYPES = ["xmlhttprequest", "main_frame", "sub_frame"];

// AI detection (Pro). Addresses that AI services share, whatever site they are
// on. The browser matches these itself, so we still never see what is visited.
// Keep them specific: a loose pattern breaks ordinary sites.
const AI_REQUEST_PATTERNS = [
  "/chat/completions",         // OpenAI format, copied by most AI services
  "/v1/completions",
  "/v1/embeddings",
  "/v1/images/generations",
  "/openai/deployments/",      // Azure OpenAI
  ":generateContent",          // Gemini and Vertex AI
  ":streamGenerateContent",
];

// One update at a time, so two callers can't add the same rule ids.
let rulesTail = Promise.resolve();
function syncDynamicRules() {
  rulesTail = rulesTail.then(applyDynamicRules).catch((e) => {
    console.error("[AI Blocker] rules update failed:", e);
  });
  return rulesTail;
}

// An app update can change how rules are built, so rebuild what is saved once.
setTimeout(async () => {
  const { rulesVersion } = await chrome.storage.local.get("rulesVersion");
  if (rulesVersion === RULES_VERSION) return;
  await syncDynamicRules();
  await chrome.storage.local.set({ rulesVersion: RULES_VERSION });
}, 0);

async function applyDynamicRules() {
  const { enabled, customRules = [], allowlist = [], remoteBlocklist = [], tier, detectAI } =
    await chrome.storage.local.get(["enabled", "customRules", "allowlist", "remoteBlocklist", "tier", "detectAI"]);

  const allowed = allowedSites(allowlist);
  const addRules = [];
  const add = (domain, type, priority) => addRules.push({
    id: 1000 + addRules.length,
    priority,
    action: { type },
    condition: { urlFilter: `||${domain}^`, resourceTypes: RESOURCE_TYPES },
  });

  if (enabled !== false && tier === "pro") {
    // One unusable entry would make the browser refuse every rule.
    const usable = (d) => /^[!-~]+$/.test(d);
    for (const d of new Set([...customRules, ...remoteBlocklist].map(withoutWww))) {
      if (usable(d) && !isCovered(d, allowed)) add(d, "block", 1);
    }
    // Still needed to allow one part of a blocked site, such as docs.example.com.
    for (const d of allowed) if (usable(d)) add(d, "allow", 10);
  }
  const kept = await keptBuiltInRules({ enabled, tier, allowlist });
  for (const rule of kept || []) addRules.push({ ...rule, id: BUILT_IN_RULE_ID + rule.id });

  const existing = await chrome.declarativeNetRequest.getDynamicRules();
  if (existing.length || addRules.length) await chrome.declarativeNetRequest.updateDynamicRules({
    removeRuleIds: existing.map((r) => r.id),
    addRules,
  });

  await ensureRuleset();

  // Added separately, so a browser that refuses these keeps the rules above.
  if (enabled === false || tier !== "pro" || detectAI === false) return;
  const excluded = allowed.filter(isDomain);
  await chrome.declarativeNetRequest.updateDynamicRules({
    addRules: AI_REQUEST_PATTERNS.map((urlFilter, i) => ({
      id: DETECT_RULE_ID + i,
      priority: 1,
      action: { type: "block" },
      condition: {
        urlFilter,
        resourceTypes: ["xmlhttprequest"],
        // An allowed site may also use AI that is hosted elsewhere.
        ...(excluded.length ? { excludedInitiatorDomains: excluded } : {}),
      },
    })),
  });
}

// ─── Auto-updated blocklist (Pro) ────────────────────────────────────────────

async function refreshBlocklist(maxAge = 0) {
  const { blocklistCheckedAt = 0 } = await chrome.storage.local.get("blocklistCheckedAt");
  if (maxAge && Date.now() - blocklistCheckedAt < maxAge) return;
  try {
    const token = await getAccessToken();
    if (!token) return;
    const { ok, status, data } = await supabaseFetch(
      "/rest/v1/blocklist_domains?select=domain&order=domain", {}, token
    );
    if (!ok || !Array.isArray(data)) throw new Error(`status ${status}`);
    await chrome.storage.local.set({
      remoteBlocklist: data.map((row) => row.domain).filter(isDomain),
      blocklistCheckedAt: Date.now(),
    });
    await syncDynamicRules();
  } catch (e) {
    console.log("[AI Blocker] blocklist check failed, keeping the last copy:", e?.message || e);
  }
}

// ─── Settings sync (Pro) ─────────────────────────────────────────────────────
// customRules and allowlist belong to one account (settingsOwner). settingsBase
// is what the server had at the last sync. Comparing against it shows what
// changed on this device, so edits made on two devices are both kept.

const emptySettings = () => ({ customRules: [], allowlist: [] });

// Make the lists on this device belong to the signed-in account. Lists made
// before any sync are taken over. Another account's lists are set aside until
// that account signs in again.
function claimSettings() {
  return locked(async () => {
    const saved = await chrome.storage.local.get([
      "session", "customRules", "allowlist", "settingsOwner", "settingsBase", "settingsStash",
    ]);
    const owner = saved.session?.user?.id;
    if (!owner || owner === saved.settingsOwner) return owner;

    const stash = saved.settingsStash || {};
    let next = saved;
    if (saved.settingsOwner) {
      stash[saved.settingsOwner] = {
        customRules: saved.customRules, allowlist: saved.allowlist, settingsBase: saved.settingsBase,
      };
      next = stash[owner] || {};
      delete stash[owner];
    }
    await chrome.storage.local.set({
      settingsOwner: owner,
      settingsStash: stash,
      customRules: next.customRules || [],
      allowlist: next.allowlist || [],
      settingsBase: next.settingsBase || emptySettings(),
      settingsSyncedAt: 0,
      settingsSyncFailed: false,
    });
    return owner;
  });
}

// The server's list, plus what was added here, minus what was removed here.
function mergeList(base, local, remote) {
  const added = local.filter((d) => isDomain(d) && !base.includes(d));
  const removed = new Set(base.filter((d) => !local.includes(d)));
  return [...new Set([...remote, ...added])].filter((d) => !removed.has(d));
}

const sameList = (a, b) => a.length === b.length && a.every((d) => b.includes(d));

let syncing = null;
let syncAgain = false;
function syncSettings() {
  if (syncing) { syncAgain = true; return syncing; }
  syncing = (async () => {
    do {
      syncAgain = false;
      try {
        await syncSettingsOnce();
      } catch (e) {
        console.log("[AI Blocker] settings sync failed, will retry:", e?.message || e);
        await chrome.storage.local.set({ settingsSyncFailed: true });
      }
    } while (syncAgain);
  })().finally(() => { syncing = null; });
  return syncing;
}

async function syncSettingsOnce() {
  const owner = await claimSettings();
  if (!owner) return;
  const row = `/rest/v1/user_settings?user_id=eq.${owner}`;

  // Another device can save between our read and our save. Then read again.
  for (let attempt = 0; attempt < 4; attempt++) {
    const token = await getAccessToken();
    if (!token || readToken(token).sub !== owner) return; // signed out or switched

    const got = await supabaseFetch(`${row}&select=custom_rules,allowlist,revision`, {}, token);
    if (!got.ok || !Array.isArray(got.data)) throw new Error(`read status ${got.status}`);
    const found = got.data[0];
    const remote = found
      ? { customRules: found.custom_rules, allowlist: found.allowlist }
      : emptySettings();

    const merged = await locked(async () => {
      const local = await chrome.storage.local.get(["customRules", "allowlist", "settingsBase", "settingsOwner"]);
      if (local.settingsOwner !== owner) return null;
      const base = local.settingsBase || emptySettings();
      const result = {};
      const update = { settingsBase: remote };
      for (const key of ["customRules", "allowlist"]) {
        const mine = local[key] || [];
        result[key] = mergeList(base[key], mine, remote[key]);
        // Older versions accepted entries with paths. Those stay on this device.
        update[key] = [...result[key], ...mine.filter((d) => !isDomain(d))];
      }
      await chrome.storage.local.set(update);
      return result;
    });
    if (!merged) return;
    await syncDynamicRules();

    let done = sameList(merged.customRules, remote.customRules) && sameList(merged.allowlist, remote.allowlist);
    if (!done) {
      const lists = { custom_rules: merged.customRules, allowlist: merged.allowlist };
      const saved = await supabaseFetch(
        found ? `${row}&revision=eq.${found.revision}` : "/rest/v1/user_settings",
        {
          method: found ? "PATCH" : "POST",
          headers: { "Prefer": "return=representation" },
          body: JSON.stringify(found ? lists : { user_id: owner, ...lists }),
        },
        token
      );
      if (!saved.ok && saved.status !== 409) throw new Error(`save status ${saved.status}`);
      done = saved.ok && saved.data.length === 1;
    }
    if (done) {
      await locked(async () => {
        const { settingsOwner } = await chrome.storage.local.get("settingsOwner");
        if (settingsOwner !== owner) return;
        await chrome.storage.local.set({
          settingsBase: merged, settingsSyncedAt: Date.now(), settingsSyncFailed: false,
        });
      });
      return;
    }
  }
  throw new Error("other devices kept saving");
}

// ─── Custom rules and allowlist ──────────────────────────────────────────────

// "https://Example.com/page" becomes "example.com". Returns null if there is no
// site name in it.
function cleanDomain(input) {
  const text = String(input).trim().replace(/^[a-z][a-z0-9+.-]*:\/\//i, "").replace(/^\*\./, "");
  try {
    const host = new URL(`http://${text}`).hostname.replace(/\.$/, "");
    return isDomain(host) ? host : null;
  } catch {
    return null;
  }
}

async function editList(key, edit) {
  const result = await locked(async () => {
    const saved = await chrome.storage.local.get(key);
    const list = edit(saved[key] || []);
    if (list.length > MAX_ENTRIES) return { ok: false, error: `You can add up to ${MAX_ENTRIES} sites.` };
    await chrome.storage.local.set({ [key]: list });
    return { ok: true, [key]: list };
  });
  if (result.ok) {
    await syncDynamicRules();
    const { tier } = await chrome.storage.local.get("tier");
    if (tier === "pro") syncSettings(); // in the background; retried later if offline
  }
  return result;
}

async function addToList(key, input) {
  const domain = cleanDomain(input);
  if (!domain) return { ok: false, error: "Enter a site, like example.com" };
  return editList(key, (list) => (list.includes(domain) ? list : [...list, domain]));
}

const removeFromList = (key, domain) => editList(key, (list) => list.filter((d) => d !== domain));

const addCustomRule = (domain) => addToList("customRules", domain);
const removeCustomRule = (domain) => removeFromList("customRules", domain);
const addAllowlist = (domain) => addToList("allowlist", domain);
const removeAllowlist = (domain) => removeFromList("allowlist", domain);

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
  // AI Overview (no udm). Leave Images, Videos, Shopping, News and the other
  // tabs alone: those use their own udm or tbm value. Safari's declarativeNetRequest
  // queryTransform redirect (rules.json rule 21) is silently ignored, so we do the
  // udm=14 rewrite here in the worker via webNavigation instead.

  const otherTab = (udm && udm !== AI_MODE_UDM) || (!udm && url.searchParams.get("tbm"));
  if (otherTab) return;

  const { enabled } = await chrome.storage.local.get("enabled");
  if (enabled === false) return;

  url.searchParams.set("udm", WEB_UDM);
  chrome.tabs.update(details.tabId, { url: url.toString() });
  noteFirstUse();
}

// The first time the blocker does something the user can see. The popup (Chrome)
// and the iPhone app ask for a review after this, not before. Only the fact that
// it happened is kept, not the search.
async function noteFirstUse() {
  const { firstUsedAt } = await chrome.storage.local.get("firstUsedAt");
  if (firstUsedAt) return;
  await chrome.storage.local.set({ firstUsedAt: Date.now() });
  await sendNative({ type: "FIRST_USE" }).catch(() => {});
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
  // Never let an error escape: this runs as the file loads, so it would stop the
  // whole worker, and with it the on/off switch and sign-in.
  try {
    chrome.webNavigation.onBeforeNavigate?.addListener(redirectGoogleAI, AI_MODE_FILTER);
    // Safari has no onHistoryStateUpdated; google.js covers that case there.
    chrome.webNavigation.onHistoryStateUpdated?.addListener(redirectGoogleAI, AI_MODE_FILTER);
  } catch (e) {
    console.error("[AI Blocker] webNavigation failed:", e);
  }
  console.log("[AI Blocker] webNavigation listeners registered");
}
// Must run right away: when Safari wakes the sleeping worker for a search, it only
// tells listeners that are added as the file loads. Try again shortly after, for
// a Safari that doesn't have webNavigation ready yet.
registerWebNavigation();
setTimeout(registerWebNavigation, 0);
chrome.runtime.onStartup.addListener(registerWebNavigation);
setTimeout(checkApp, 0);
chrome.runtime.onInstalled.addListener(registerWebNavigation);

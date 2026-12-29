// Runs on Google searches before the page draws, and opens them as plain Web
// results (udm=14) instead of AI Overviews or AI Mode. background.js does the
// same, but the browser puts it to sleep when idle, so this can't depend on it.
// Images, Videos, News and the other tabs are left alone.

function webResultsUrl(href) {
  const url = new URL(href);
  if (url.pathname !== "/search") return null;
  const udm = url.searchParams.get("udm");
  if (udm ? udm !== "50" : url.searchParams.get("tbm")) return null;
  url.searchParams.set("udm", "14");
  return url.toString();
}

async function openWebResults() {
  if (!webResultsUrl(location.href)) return;
  const { enabled } = await chrome.storage.local.get("enabled");
  const target = webResultsUrl(location.href); // it may have changed meanwhile
  if (enabled === false || !target) return;
  chrome.runtime.sendMessage({ type: "SEARCH_CLEANED" }).catch(() => {});
  location.replace(target);
}

openWebResults();
// AI Mode can also open without loading a new page.
globalThis.navigation?.addEventListener("navigatesuccess", openWebResults);

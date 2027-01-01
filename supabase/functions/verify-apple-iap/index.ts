// verify-apple-iap: records an App Store purchase on the user's profile.
//
// The signed transaction is verified in apple-jws.ts. After that we check the
// bundle, the product and the account token before writing to the profile.

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { verifyAppleJws } from "./apple-jws.ts";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_ROLE = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const BUNDLE_ID = Deno.env.get("APPLE_BUNDLE_ID")!;
const LIFETIME_ID = "com.laurasedra.aiblockerpro.pro.lifetime";
const PRODUCT_IDS = [
  "com.laurasedra.aiblockerpro.pro.monthly",
  "com.laurasedra.aiblockerpro.pro.yearly",
  LIFETIME_ID,
];

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });

  try {
    const { signedTransaction, userId } = await req.json();
    if (!signedTransaction || !userId) {
      return json({ error: "Missing signedTransaction or userId" }, 400);
    }

    // --- Verify the certificate chain and signature, and get the payload ---
    const decoded = await verifyAppleJws(signedTransaction);
    console.log("DECODED OK", JSON.stringify({
      bundleId: decoded.bundleId,
      productId: decoded.productId,
      appAccountToken: decoded.appAccountToken,
      environment: decoded.environment,
      expiresDate: decoded.expiresDate,
    }));

    // --- Sanity checks ---
    if (decoded.bundleId !== BUNDLE_ID) {
      return json({ error: `Bundle ID mismatch: ${decoded.bundleId}` }, 400);
    }
    if (!PRODUCT_IDS.includes(String(decoded.productId))) {
      return json({ error: `Unexpected product: ${decoded.productId}` }, 400);
    }
    const token = String(decoded.appAccountToken ?? "").toLowerCase();
    if (!token || token !== String(userId).toLowerCase()) {
      return json({ error: `Account token mismatch: ${token} vs ${userId}` }, 403);
    }

    // --- Active? ---
    const now = Date.now();
    const expiresMs = Number(decoded.expiresDate ?? 0);
    const revoked = decoded.revocationDate != null;
    const lifetime = decoded.productId === LIFETIME_ID;  // bought once, never expires
    const isActive = !revoked && (lifetime || expiresMs > now);

    // --- Write to Supabase ---
    const admin = createClient(SUPABASE_URL, SERVICE_ROLE);
    const update = lifetime
      ? { apple_lifetime: isActive, ...(isActive ? { tier: "pro", entitlement_source: "apple" } : {}) }
      : isActive
      ? {
          tier: "pro",
          apple_original_transaction_id: String(decoded.originalTransactionId ?? ""),
          apple_subscription_status: "active",
          apple_current_period_end: new Date(expiresMs).toISOString(),
          entitlement_source: "apple",
        }
      : {
          apple_subscription_status: revoked ? "revoked" : "expired",
          apple_current_period_end: expiresMs ? new Date(expiresMs).toISOString() : null,
        };

    const { error, count } = await admin
      .from("profiles")
      .update(update, { count: "exact" })
      .eq("id", userId);

    if (error) return json({ error: `DB update failed: ${error.message}` }, 500);
    console.log("DB updated rows:", count, "isActive:", isActive);

    return json({ ok: true, tier: isActive ? "pro" : "free", rows: count });
  } catch (e) {
    const msg = e instanceof Error ? (e.message || e.name || "unknown") : String(e);
    console.error("VERIFY FAILED:", msg, e instanceof Error ? e.stack : "");
    return json({ error: `Verification failed: ${msg}` }, 400);
  }
});

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

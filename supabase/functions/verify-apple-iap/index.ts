// supabase/functions/verify-apple-iap/index.ts
//
// Receives a StoreKit 2 signed transaction (JWS) from the iOS app, verifies it
// with Apple's App Store Server Library, extracts the appAccountToken (= the
// Supabase user UUID) and product/expiry, and writes tier='pro' onto that
// user's profiles row so Pro syncs across iPhone, Chrome, and Safari.

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import {
  SignedDataVerifier,
  Environment,
} from "https://esm.sh/@apple/app-store-server-library@1.4.0";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_ROLE = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const BUNDLE_ID = Deno.env.get("APPLE_BUNDLE_ID")!;
const APPLE_ENV = (Deno.env.get("APPLE_ENVIRONMENT") ?? "Sandbox");

const PRO_PRODUCT_ID = "com.laurasedra.aiblockerpro.pro.monthly";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type",
};

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  try {
    const { signedTransaction, userId } = await req.json();

    if (!signedTransaction || !userId) {
      return json({ error: "Missing signedTransaction or userId" }, 400);
    }

    const environment =
      APPLE_ENV === "Production" ? Environment.PRODUCTION : Environment.SANDBOX;

    const verifier = new SignedDataVerifier(
      appleRootCerts(),
      true,
      environment,
      BUNDLE_ID,
    );

    const decoded = await verifier.verifyAndDecodeTransaction(signedTransaction);

    if (decoded.bundleId !== BUNDLE_ID) {
      return json({ error: "Bundle ID mismatch" }, 400);
    }
    if (decoded.productId !== PRO_PRODUCT_ID) {
      return json({ error: "Unexpected product" }, 400);
    }
    if (
      !decoded.appAccountToken ||
      decoded.appAccountToken.toLowerCase() !== String(userId).toLowerCase()
    ) {
      return json({ error: "Account token mismatch" }, 403);
    }

    const now = Date.now();
    const expiresMs = decoded.expiresDate ?? 0;
    const revoked = decoded.revocationDate != null;
    const isActive = !revoked && expiresMs > now;

    const admin = createClient(SUPABASE_URL, SERVICE_ROLE);

    const update = isActive
      ? {
          tier: "pro",
          apple_original_transaction_id: decoded.originalTransactionId,
          apple_subscription_status: "active",
          apple_current_period_end: new Date(expiresMs).toISOString(),
          entitlement_source: "apple",
        }
      : {
          apple_subscription_status: revoked ? "revoked" : "expired",
          apple_current_period_end: expiresMs
            ? new Date(expiresMs).toISOString()
            : null,
        };

    const { error } = await admin
      .from("profiles")
      .update(update)
      .eq("id", userId);

    if (error) {
      return json({ error: `DB update failed: ${error.message}` }, 500);
    }

    return json({ ok: true, tier: isActive ? "pro" : "free", active: isActive });
  } catch (e) {
    return json({ error: `Verification failed: ${e instanceof Error ? e.message : String(e)}`, stack: e instanceof Error ? e.stack : undefined }, 400);
  }
});

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

function appleRootCerts(): Uint8Array[] {
  const b64 = Deno.env.get("APPLE_ROOT_CERTS_B64");
  if (!b64) return [];
  return b64.split(",").map((s) =>
    Uint8Array.from(atob(s.trim()), (c) => c.charCodeAt(0))
  );
}

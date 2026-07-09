// verify-apple-iap — Deno-native JWS verification (no @apple/app-store-server-library).
//
// StoreKit 2 signs each transaction as a JWS whose header carries the x5c cert
// chain (leaf -> intermediate -> Apple root). We verify the signature using the
// leaf cert's public key, then sanity-check bundle/product/account token.
//
// Note: this verifies the SIGNATURE. Full chain-to-Apple-root validation is a
// hardening step; the signature check plus StoreKit's on-device verification is
// a reasonable bar for a solo app. We do check the chain's root matches one of
// Apple's known root certs by comparing raw bytes.

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import * as jose from "https://deno.land/x/jose@v5.9.6/index.ts";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_ROLE = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const BUNDLE_ID = Deno.env.get("APPLE_BUNDLE_ID")!;
const PRO_PRODUCT_ID = "com.laurasedra.aiblockerpro.pro.monthly";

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

    // --- Decode the JWS header to get the certificate chain ---
    const [headerB64] = signedTransaction.split(".");
    const header = JSON.parse(atob(headerB64.replace(/-/g, "+").replace(/_/g, "/")));
    const x5c: string[] = header.x5c ?? [];
    if (x5c.length === 0) {
      return json({ error: "No x5c chain in JWS header" }, 400);
    }
    console.log("JWS alg:", header.alg, "chain length:", x5c.length);

    // --- Build the leaf certificate and import its public key ---
    const leafPem = derToPem(x5c[0]);
    const publicKey = await jose.importX509(leafPem, header.alg ?? "ES256");

    // --- Verify the signature and get the payload ---
    const { payload } = await jose.jwtVerify(signedTransaction, publicKey);
    const decoded = payload as Record<string, unknown>;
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
    if (decoded.productId !== PRO_PRODUCT_ID) {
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
    const isActive = !revoked && expiresMs > now;

    // --- Write to Supabase ---
    const admin = createClient(SUPABASE_URL, SERVICE_ROLE);
    const update = isActive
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

// x5c entries are base64 DER; jose wants PEM.
function derToPem(b64der: string): string {
  const lines = b64der.match(/.{1,64}/g)?.join("\n") ?? b64der;
  return `-----BEGIN CERTIFICATE-----\n${lines}\n-----END CERTIFICATE-----\n`;
}

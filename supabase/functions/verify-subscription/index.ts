// supabase/functions/verify-subscription/index.ts
// Verifies a user's JWT and returns their subscription tier.
// Called by the extension on every popup open.

import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  try {
    const authHeader = req.headers.get("Authorization");
    if (!authHeader) {
      return new Response(JSON.stringify({ error: "No auth header" }), {
        status: 401, headers: { ...corsHeaders, "Content-Type": "application/json" }
      });
    }

    const supabase = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!
    );

    // Verify the JWT and get the user
    const token = authHeader.replace("Bearer ", "");
    const { data: { user }, error: authError } = await supabase.auth.getUser(token);

    if (authError || !user) {
      return new Response(JSON.stringify({ error: "Invalid token" }), {
        status: 401, headers: { ...corsHeaders, "Content-Type": "application/json" }
      });
    }

    // Fetch profile
    const { data: profile, error: profileError } = await supabase
      .from("profiles")
      .select("tier, stripe_lifetime, apple_lifetime, subscription_status, current_period_end, apple_subscription_status, apple_current_period_end, apple_original_transaction_id, entitlement_source")
      .eq("id", user.id)
      .single();

    if (profileError || !profile) {
      return new Response(JSON.stringify({ tier: "free" }), {
        status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" }
      });
    }

    // Pro if EITHER payment source has an active, unexpired subscription.
    // Stripe (web) and Apple (iOS IAP) both write to this profile; neither
    // should be able to mask the other.
    const now = new Date();

    const stripeActive =
      ["active", "trialing"].includes(profile.subscription_status) &&
      profile.current_period_end &&
      new Date(profile.current_period_end) > now;

    const appleActive =
      profile.apple_subscription_status === "active" &&
      profile.apple_current_period_end &&
      new Date(profile.apple_current_period_end) > now;

    const lifetime = profile.stripe_lifetime || profile.apple_lifetime;
    const isProActive = lifetime || stripeActive || appleActive;

    return new Response(
      JSON.stringify({
        tier: isProActive ? "pro" : "free",
        lifetime,
        // Same rule as in create-checkout.
        trial_available: !isProActive && !profile.subscription_status && !profile.apple_original_transaction_id,
        source: profile.stripe_lifetime ? "stripe" : profile.apple_lifetime ? "apple" : stripeActive ? "stripe" : (appleActive ? "apple" : null),
        subscription_status: stripeActive
          ? profile.subscription_status
          : profile.apple_subscription_status,
        current_period_end: stripeActive
          ? profile.current_period_end
          : profile.apple_current_period_end,
        email: user.email,
      }),
      { status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );
  } catch (err) {
    return new Response(JSON.stringify({ error: "Internal error" }), {
      status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" }
    });
  }
});

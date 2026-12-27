// supabase/functions/create-checkout/index.ts
// Creates a Stripe Checkout session for upgrading to Pro.
// Body: { plan?: "monthly" | "yearly" | "lifetime", trial?: boolean }. Older
// extensions send neither, and get monthly with no trial: they have no button
// for cancelling one.

import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import Stripe from "https://esm.sh/stripe@13.10.0?target=deno";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

const PRICE_ENV: Record<string, string> = {
  monthly: "STRIPE_PRICE_ID",
  yearly: "STRIPE_PRICE_ID_YEARLY",
  lifetime: "STRIPE_PRICE_ID_LIFETIME",
};

const TRIAL_DAYS = 3;

const fail = (error: string, status: number) =>
  new Response(JSON.stringify({ error }), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });

serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  try {
    const authHeader = req.headers.get("Authorization");
    if (!authHeader) {
      return new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401, headers: corsHeaders });
    }

    const supabase = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!
    );

    const token = authHeader.replace("Bearer ", "");
    const { data: { user }, error } = await supabase.auth.getUser(token);
    if (error || !user) {
      return new Response(JSON.stringify({ error: "Invalid token" }), { status: 401, headers: corsHeaders });
    }

    const { plan = "monthly", trial, success_url, cancel_url } = await req.json().catch(() => ({}));
    if (!Object.hasOwn(PRICE_ENV, plan)) return fail("unknown_plan", 400);
    const price = Deno.env.get(PRICE_ENV[plan]);
    if (!price) {
      console.error(`${PRICE_ENV[plan]} is not set`);
      return fail("plan_unavailable", 503);
    }

    const stripe = new Stripe(Deno.env.get("STRIPE_SECRET_KEY")!, {
      apiVersion: "2023-10-16",
    });

    // Get or create Stripe customer
    const { data: profile, error: profileError } = await supabase
      .from("profiles")
      .select("stripe_customer_id, stripe_lifetime, apple_lifetime, subscription_status, current_period_end, apple_subscription_status, apple_current_period_end, apple_original_transaction_id")
      .eq("id", user.id)
      .single();
    if (profileError) throw profileError;

    // Don't charge someone twice for what they already have.
    const running = (status: string | null, end: string | null) =>
      (status === "active" || status === "trialing") && !!end && new Date(end) > new Date();
    if (
      profile.stripe_lifetime || profile.apple_lifetime ||
      running(profile.subscription_status, profile.current_period_end) ||
      running(profile.apple_subscription_status, profile.apple_current_period_end)
    ) {
      return fail("already_pro", 409);
    }

    let customerId = profile?.stripe_customer_id;

    if (!customerId) {
      const customer = await stripe.customers.create({
        email: user.email!,
        metadata: { supabase_user_id: user.id },
      });
      customerId = customer.id;

      await supabase
        .from("profiles")
        .update({ stripe_customer_id: customerId })
        .eq("id", user.id);
    }

    const lifetime = plan === "lifetime";
    // One trial per account, and only for people who have never subscribed.
    // Same rule as trial_available in verify-subscription.
    const freeTrial = trial === true && !lifetime &&
      !profile.subscription_status && !profile.apple_original_transaction_id;
    const metadata = { supabase_user_id: user.id, plan };
    const session = await stripe.checkout.sessions.create({
      customer: customerId,
      mode: lifetime ? "payment" : "subscription",
      metadata,
      payment_method_types: ["card"],
      line_items: [
        {
          price,
          quantity: 1,
        },
      ],
      success_url: success_url || `${Deno.env.get("SITE_URL")}/success?session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: cancel_url || `${Deno.env.get("SITE_URL")}/#pricing`,
      ...(lifetime ? {} : {
        subscription_data: { metadata, ...(freeTrial ? { trial_period_days: TRIAL_DAYS } : {}) },
      }),
    });

    return new Response(JSON.stringify({ url: session.url }), {
      status: 200,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  } catch (err) {
    console.error(err);
    return new Response(JSON.stringify({ error: "Internal error" }), {
      status: 500,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
});

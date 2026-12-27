// supabase/functions/stripe-webhook/index.ts
// Handles Stripe events to keep subscription status in sync.
// Register this URL in Stripe Dashboard → Webhooks.

import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import Stripe from "https://esm.sh/stripe@13.10.0?target=deno";

serve(async (req) => {
  const stripe = new Stripe(Deno.env.get("STRIPE_SECRET_KEY")!, {
    apiVersion: "2023-10-16",
  });

  const signature = req.headers.get("stripe-signature");
  const body = await req.text();

  let event: Stripe.Event;

  try {
    // Must be the async version: the sync one always throws on Deno.
    event = await stripe.webhooks.constructEventAsync(
      body,
      signature!,
      Deno.env.get("STRIPE_WEBHOOK_SECRET")!
    );
  } catch (err) {
    console.error("Webhook signature verification failed:", err);
    return new Response("Invalid signature", { status: 400 });
  }

  const supabase = createClient(
    Deno.env.get("SUPABASE_URL")!,
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!
  );

  async function updateProfile(customerId: string, updates: Record<string, unknown>) {
    const { error } = await supabase
      .from("profiles")
      .update(updates)
      .eq("stripe_customer_id", customerId);
    if (error) throw new Error(`Profile update failed: ${error.message}`);
  }

  // Events arrive in the webhook's own API version, where the renewal date has
  // moved. Asking Stripe gives the shape this code was written for, and the
  // current state even when events arrive out of order.
  async function syncSubscription(id: string) {
    const sub = await stripe.subscriptions.retrieve(id);
    const isActive = sub.status === "active" || sub.status === "trialing";
    await updateProfile(sub.customer as string, {
      tier: isActive ? "pro" : "free",
      subscription_status: sub.status,
      subscription_id: sub.id,
      current_period_end: new Date(sub.current_period_end * 1000).toISOString(),
    });
  }

  // Nobody should pay and not get Pro, so on an error answer 500 and Stripe retries.
  async function setLifetime(column: string, value: string, updates: Record<string, unknown>) {
    const { data, error } = await supabase
      .from("profiles").update(updates).eq(column, value).select("id");
    if (error) throw new Error(`Lifetime update failed: ${error.message}`);
    return data.length;
  }

  try {
  switch (event.type) {
    // One-time lifetime purchase. Subscriptions are handled by their own events.
    case "checkout.session.completed": {
      const session = event.data.object as Stripe.Checkout.Session;
      const userId = session.metadata?.supabase_user_id;
      if (session.mode !== "payment" || session.metadata?.plan !== "lifetime" || !userId) break;
      if (session.payment_status !== "paid") break;
      const rows = await setLifetime("id", userId, {
        tier: "pro",
        stripe_lifetime: true,
        stripe_lifetime_payment: session.payment_intent as string,
      });
      if (!rows) console.error("Lifetime purchase for a missing account:", userId, session.id);
      break;
    }

    // "refunded" is only true for a full refund. Subscription refunds match no row.
    case "charge.refunded": {
      const charge = event.data.object as Stripe.Charge;
      if (!charge.refunded || !charge.payment_intent) break;
      await setLifetime("stripe_lifetime_payment", charge.payment_intent as string, {
        stripe_lifetime: false,
      });
      break;
    }

    case "customer.subscription.created":
    case "customer.subscription.updated": {
      await syncSubscription((event.data.object as Stripe.Subscription).id);
      break;
    }

    case "customer.subscription.deleted": {
      const sub = event.data.object as Stripe.Subscription;
      await updateProfile(sub.customer as string, {
        tier: "free",
        subscription_status: "canceled",
        subscription_id: null,
        current_period_end: null,
      });
      break;
    }

    case "invoice.payment_failed": {
      const invoice = event.data.object as Stripe.Invoice;
      await updateProfile(invoice.customer as string, {
        subscription_status: "past_due",
      });
      break;
    }

    case "invoice.payment_succeeded": {
      // Newer API versions moved the subscription under "parent".
      // deno-lint-ignore no-explicit-any
      const invoice = event.data.object as any;
      const id = invoice.subscription ?? invoice.parent?.subscription_details?.subscription;
      if (id) await syncSubscription(id);
      break;
    }

    default:
      console.log(`Unhandled event type: ${event.type}`);
  }
  } catch (err) {
    console.error(err);
    return new Response("Update failed", { status: 500 });
  }

  return new Response(JSON.stringify({ received: true }), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
});

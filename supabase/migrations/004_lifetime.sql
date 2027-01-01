-- ============================================================
-- AI Blocker Pro: lifetime access
-- Safe to run more than once. Does not change existing rows.
-- Run this BEFORE deploying the edge functions that read these columns.
-- ============================================================

begin;

alter table public.profiles
  add column if not exists stripe_lifetime boolean not null default false,
  add column if not exists stripe_lifetime_payment text unique,  -- payment intent, to match refunds
  add column if not exists apple_lifetime boolean not null default false;

-- Same rule as the verify-subscription function: lifetime access, or an
-- active and unexpired subscription from Stripe or Apple.
create or replace function public.is_pro()
returns boolean
language sql stable security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.profiles p
    where p.id = auth.uid()
      and (
        p.stripe_lifetime
        or p.apple_lifetime
        or (p.subscription_status = 'active' and p.current_period_end > now())
        or (p.apple_subscription_status = 'active' and p.apple_current_period_end > now())
      )
  );
$$;

commit;

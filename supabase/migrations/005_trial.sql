-- ============================================================
-- AI Blocker Pro: count a free trial as Pro
-- Safe to run more than once. Only replaces a function.
-- ============================================================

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
        or (p.subscription_status in ('active', 'trialing') and p.current_period_end > now())
        or (p.apple_subscription_status = 'active' and p.apple_current_period_end > now())
      )
  );
$$;

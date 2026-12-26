-- ============================================================
-- AI Blocker Pro: auto-updated blocklist and settings sync
-- Safe to run more than once. Does not change existing tables or rows.
-- ============================================================

begin;

-- ─── Helpers ────────────────────────────────────────────────

-- A plain lowercase site name such as "example.com". No paths or wildcards.
-- Keep in step with DOMAIN_PATTERN in extension/background.js.
create or replace function public.is_domain(value text)
returns boolean
language sql immutable
set search_path = ''
as $$
  select coalesce(
    length(value) <= 253
    and value ~ '^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]([a-z0-9-]{0,61}[a-z0-9])$',
    false
  );
$$;

-- At most 500 valid site names.
create or replace function public.is_domain_list(list text[])
returns boolean
language sql immutable
set search_path = ''
as $$
  select list is not null
    and cardinality(list) <= 500
    and not exists (
      select 1 from unnest(list) as entry where not public.is_domain(entry)
    );
$$;

-- Whether the signed-in user has Pro right now. Same rule as the
-- verify-subscription function: Stripe or Apple, active and not expired.
create or replace function public.is_pro()
returns boolean
language sql stable security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.profiles p
    where p.id = auth.uid()
      and (
        (p.subscription_status = 'active' and p.current_period_end > now())
        or (p.apple_subscription_status = 'active' and p.apple_current_period_end > now())
      )
  );
$$;

revoke all on function public.is_pro() from public, anon;
grant execute on function public.is_pro() to authenticated, service_role;

-- ─── Auto-updated blocklist ─────────────────────────────────
-- To block a new AI service for every Pro user, add a row in the Supabase
-- Table Editor. To stop blocking one, untick "active".

create table if not exists public.blocklist_domains (
  domain text primary key check (public.is_domain(domain)),
  service text not null,
  active boolean not null default true,
  added_at timestamptz not null default now()
);

alter table public.blocklist_domains enable row level security;
revoke all on public.blocklist_domains from anon, authenticated;
grant select on public.blocklist_domains to authenticated;
grant all on public.blocklist_domains to service_role;

drop policy if exists "Pro users can read the blocklist" on public.blocklist_domains;
create policy "Pro users can read the blocklist"
  on public.blocklist_domains for select to authenticated
  using (active and (select public.is_pro()));

-- ─── Settings sync ──────────────────────────────────────────
-- One row per user. "revision" goes up on every save, so a device can tell
-- that another device saved first and merge instead of overwriting it.

create table if not exists public.user_settings (
  user_id uuid primary key references auth.users(id) on delete cascade,
  custom_rules text[] not null default '{}' check (public.is_domain_list(custom_rules)),
  allowlist text[] not null default '{}' check (public.is_domain_list(allowlist)),
  revision bigint not null default 1,
  updated_at timestamptz not null default now()
);

create or replace function public.bump_settings_revision()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.revision = old.revision + 1;
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists user_settings_revision on public.user_settings;
create trigger user_settings_revision
  before update on public.user_settings
  for each row execute procedure public.bump_settings_revision();

alter table public.user_settings enable row level security;
revoke all on public.user_settings from anon, authenticated;
grant select, delete on public.user_settings to authenticated;
grant insert (user_id, custom_rules, allowlist) on public.user_settings to authenticated;
grant update (custom_rules, allowlist) on public.user_settings to authenticated;
grant all on public.user_settings to service_role;

-- People can always read and delete their own settings. Saving needs Pro.
drop policy if exists "Users can view own settings" on public.user_settings;
create policy "Users can view own settings"
  on public.user_settings for select to authenticated
  using (user_id = (select auth.uid()));

drop policy if exists "Users can delete own settings" on public.user_settings;
create policy "Users can delete own settings"
  on public.user_settings for delete to authenticated
  using (user_id = (select auth.uid()));

drop policy if exists "Pro users can add own settings" on public.user_settings;
create policy "Pro users can add own settings"
  on public.user_settings for insert to authenticated
  with check (user_id = (select auth.uid()) and (select public.is_pro()));

drop policy if exists "Pro users can change own settings" on public.user_settings;
create policy "Pro users can change own settings"
  on public.user_settings for update to authenticated
  using (user_id = (select auth.uid()) and (select public.is_pro()))
  with check (user_id = (select auth.uid()) and (select public.is_pro()));

commit;

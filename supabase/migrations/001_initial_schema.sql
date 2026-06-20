-- ============================================================
-- AI Blocker Pro — Initial Schema
-- Run this in Supabase SQL editor or via supabase db push
-- ============================================================

-- Profiles table (extends Supabase auth.users)
create table if not exists public.profiles (
  id uuid references auth.users(id) on delete cascade primary key,
  email text not null,
  stripe_customer_id text unique,
  tier text not null default 'free' check (tier in ('free', 'pro')),
  subscription_status text default null, -- active, canceled, past_due, etc.
  subscription_id text unique,           -- Stripe subscription ID
  current_period_end timestamptz default null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Auto-create profile on user signup
create or replace function public.handle_new_user()
returns trigger as $$
begin
  insert into public.profiles (id, email)
  values (new.id, new.email);
  return new;
end;
$$ language plpgsql security definer;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute procedure public.handle_new_user();

-- Updated_at auto-update
create or replace function public.update_updated_at()
returns trigger as $$
begin
  new.updated_at = now();
  return new;
end;
$$ language plpgsql;

drop trigger if exists profiles_updated_at on public.profiles;
create trigger profiles_updated_at
  before update on public.profiles
  for each row execute procedure public.update_updated_at();

-- Row-level security
alter table public.profiles enable row level security;

-- Users can only read their own profile
create policy "Users can view own profile"
  on public.profiles for select
  using (auth.uid() = id);

-- Service role (edge functions) can update profiles
create policy "Service role can update profiles"
  on public.profiles for update
  using (true)
  with check (true);

-- Index for Stripe lookups
create index if not exists profiles_stripe_customer_id_idx
  on public.profiles(stripe_customer_id);

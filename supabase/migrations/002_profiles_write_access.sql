-- ============================================================
-- AI Blocker Pro: profiles are written by the server only
-- Safe to run more than once. Does not change any existing rows.
-- ============================================================

-- The service role (edge functions) bypasses row-level security, so it needs
-- no policy here. Users keep read access to their own profile.
drop policy if exists "Service role can update profiles" on public.profiles;

revoke insert, update, delete, truncate on public.profiles from anon, authenticated;

// supabase/functions/delete-account/index.ts
//
// Deletes the authenticated user's account entirely — required by Apple
// Guideline 5.1.1(v) for any app that supports account creation. Verifies the
// caller's JWT, then uses the service role to delete the auth.users row (the
// profiles row cascades via "on delete cascade" already in the schema).

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_ROLE = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });

  try {
    const authHeader = req.headers.get("Authorization");
    if (!authHeader) {
      return json({ error: "No auth header" }, 401);
    }
    const token = authHeader.replace("Bearer ", "");

    // Verify the caller's identity with an anon-scoped client (checks the JWT).
    const anonKey = Deno.env.get("SUPABASE_ANON_KEY");
    const authClient = createClient(SUPABASE_URL, anonKey ?? SERVICE_ROLE);
    const { data: { user }, error: authError } = await authClient.auth.getUser(token);

    if (authError || !user) {
      return json({ error: "Invalid token" }, 401);
    }

    // Delete with the service role (required — clients can't delete auth.users).
    const admin = createClient(SUPABASE_URL, SERVICE_ROLE);

    // profiles row cascades on delete (see: id references auth.users(id) on delete cascade)
    const { error: deleteError } = await admin.auth.admin.deleteUser(user.id);

    if (deleteError) {
      return json({ error: `Delete failed: ${deleteError.message}` }, 500);
    }

    return json({ ok: true });
  } catch (e) {
    return json({ error: `Internal error: ${e instanceof Error ? e.message : String(e)}` }, 500);
  }
});

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

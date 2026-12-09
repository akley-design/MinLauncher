import { createClient } from "npm:@supabase/supabase-js@2";
import {
  installationDayHash,
  parseLaunchBody,
  utcDate,
} from "../_shared/game-stats.mjs";
import { corsHeaders, json } from "../_shared/http.ts";

Deno.serve(async (request: Request) => {
  if (request.method === "OPTIONS")
    return new Response("ok", { headers: corsHeaders });
  if (request.method !== "POST")
    return json({ error: "Method not allowed" }, 405);

  const url = Deno.env.get("SUPABASE_URL");
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !serviceKey)
    return json({ error: "Analytics service is not configured" }, 503);

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return json({ error: "Invalid JSON" }, 400);
  }
  const installationId = parseLaunchBody(body);
  if (!installationId) return json({ error: "Invalid installation id" }, 400);

  try {
    const admin = createClient(url, serviceKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const hash = await installationDayHash(installationId);
    const { error } = await admin.rpc("record_minlauncher_game_launch", {
      p_install_hash: hash,
      p_played_on: utcDate(),
    });
    if (error) {
      console.error("Could not record an anonymous game launch", error);
      return json({ error: "Could not record launch" }, 500);
    }
    return json({ recorded: true });
  } catch (error) {
    console.error("Could not record an anonymous game launch", error);
    return json({ error: "Could not record launch" }, 500);
  }
});

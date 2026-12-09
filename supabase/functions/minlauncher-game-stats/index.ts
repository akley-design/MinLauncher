import { createClient } from "npm:@supabase/supabase-js@2";
import { corsHeaders, json } from "../_shared/http.ts";
import { recentUtcDates } from "../_shared/game-stats.mjs";

Deno.serve(async (request: Request) => {
  if (request.method === "OPTIONS")
    return new Response("ok", { headers: corsHeaders });
  if (request.method !== "GET")
    return json({ error: "Method not allowed" }, 405);

  const url = Deno.env.get("SUPABASE_URL");
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !serviceKey)
    return json({ error: "Statistics are not configured" }, 503);

  try {
    const admin = createClient(url, serviceKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { data, error } = await admin.rpc("minlauncher_recent_game_stats");
    if (error) {
      console.error("Could not read public game statistics", error);
      return json({ error: "Could not read statistics" }, 500);
    }
    const counts = new Map(
      (data ?? []).map(
        (row: { played_on: string; unique_installs: number }) => [
          row.played_on,
          row.unique_installs,
        ],
      ),
    );
    const days = recentUtcDates().map((date) => ({
      date,
      unique_installs: counts.get(date) ?? 0,
    }));
    return json(
      { days, has_data: days.some((day) => day.unique_installs > 0) },
      200,
    );
  } catch (error) {
    console.error("Could not read public game statistics", error);
    return json({ error: "Could not read statistics" }, 500);
  }
});

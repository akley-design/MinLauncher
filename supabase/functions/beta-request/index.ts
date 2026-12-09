import { createClient } from "npm:@supabase/supabase-js@2";
import { createBetaRequestHandler } from "./handler.mjs";

const supabaseUrl = Deno.env.get("SUPABASE_URL");
const anonKey = Deno.env.get("SUPABASE_ANON_KEY");
const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
const botSecret = Deno.env.get("MINLAUNCHER_BOT_SECRET");
const telegramBotToken = Deno.env.get("TELEGRAM_BOT_TOKEN");
const telegramAdminIds = Deno.env.get("TELEGRAM_ADMIN_IDS");

if (
  !supabaseUrl ||
  !anonKey ||
  !serviceRoleKey ||
  !botSecret ||
  !telegramBotToken ||
  !telegramAdminIds
) {
  Deno.serve((request) => {
    const headers = {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Headers":
        "authorization, apikey, x-client-info, content-type, x-minlauncher-bot-secret",
      "Access-Control-Allow-Methods": "POST, OPTIONS",
      "Cache-Control": "no-store",
      "Content-Type": "application/json; charset=utf-8",
    };
    if (request.method === "OPTIONS") {
      return new Response(JSON.stringify({ ok: true }), { headers });
    }
    return new Response(JSON.stringify({ error: "service_unavailable" }), {
      status: 503,
      headers,
    });
  });
} else {
  const admin = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const adminIds = telegramAdminIds
    .split(",")
    .map((part) => Number(part.trim()))
    .filter((id) => Number.isSafeInteger(id) && id > 0);

  const handler = createBetaRequestHandler({
    botSecret,
    async getUser(accessToken) {
      const userClient = createClient(supabaseUrl, anonKey, {
        auth: { persistSession: false, autoRefreshToken: false },
      });
      const {
        data: { user },
        error,
      } = await userClient.auth.getUser(accessToken);
      if (!error) return user?.id ?? null;
      const status = (error as { status?: number }).status;
      if (status === 401 || status === 403) return null;
      throw new Error("Supabase auth verification failed");
    },
    store: {
      async findTelegramLink(userId) {
        const { data, error } = await admin
          .from("minlauncher_telegram_links")
          .select("telegram_user_id")
          .eq("user_id", userId)
          .maybeSingle();
        if (error) throw new Error("Telegram link lookup failed");
        return typeof data?.telegram_user_id === "number"
          ? data.telegram_user_id
          : null;
      },
      async createRequest(userId, telegramUserId, comment) {
        const { data, error } = await admin.rpc(
          "minlauncher_beta_request_create",
          {
            p_user_id: userId,
            p_telegram_user_id: telegramUserId,
            p_comment: comment,
          },
        );
        if (error) throw new Error("Beta request creation failed");
        if (data !== "created") return { result: data };
        const { data: row, error: rowError } = await admin
          .from("minlauncher_beta_requests")
          .select("id, created_at")
          .eq("user_id", userId)
          .eq("status", "pending")
          .order("created_at", { ascending: false })
          .limit(1)
          .maybeSingle();
        if (rowError || !row) throw new Error("Beta request lookup failed");
        return { result: "created", id: row.id, createdAt: row.created_at };
      },
      async findLatestByUserId(userId) {
        const { data, error } = await admin
          .from("minlauncher_beta_requests")
          .select("id, status")
          .eq("user_id", userId)
          .order("created_at", { ascending: false })
          .limit(1)
          .maybeSingle();
        if (error) throw new Error("Beta request lookup failed");
        return data ? { id: data.id, status: data.status } : null;
      },
      async decideRequest(requestId, decision) {
        const { data, error } = await admin.rpc(
          "minlauncher_beta_request_decide",
          { p_request_id: requestId, p_decision: decision },
        );
        if (error) throw new Error("Beta request decision failed");
        return data;
      },
    },
    async notifyAdmins(card) {
      if (adminIds.length === 0) return false;
      const comment =
        card.comment.length > 200
          ? `${card.comment.slice(0, 200)}…`
          : card.comment;
      const text = [
        "Заявка на бета-доступ MinLauncher",
        `Telegram ID: ${card.telegramUserId}`,
        `Создана: ${card.createdAt}`,
        comment ? `Комментарий: ${comment}` : "Без комментария",
      ].join("\n");
      let delivered = 0;
      for (const chatId of adminIds) {
        try {
          const response = await fetch(
            `https://api.telegram.org/bot${telegramBotToken}/sendMessage`,
            {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                chat_id: chatId,
                text,
                reply_markup: {
                  inline_keyboard: [
                    [
                      {
                        text: "✅ Одобрить",
                        callback_data: `beta:approve:${card.requestId}`,
                      },
                      {
                        text: "❌ Отклонить",
                        callback_data: `beta:reject:${card.requestId}`,
                      },
                    ],
                  ],
                },
              }),
              signal: AbortSignal.timeout(8000),
            },
          );
          if (response.ok) delivered += 1;
        } catch {
          // One unreachable admin must not fail the others.
        }
      }
      return delivered > 0;
    },
    log(event, code) {
      console.warn(event, code);
    },
  });

  Deno.serve(handler);
}

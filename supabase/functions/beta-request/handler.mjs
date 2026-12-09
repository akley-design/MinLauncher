const BOT_HEADER = "x-minlauncher-bot-secret";
export const MAX_BETA_REQUEST_BYTES = 4096;
const MAX_COMMENT_LENGTH = 500;
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const AUTH_TOKEN_PATTERN = /^[^\s]{1,8192}$/;

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, apikey, x-client-info, content-type, x-minlauncher-bot-secret",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Cache-Control": "no-store",
  Vary: "Origin",
};

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...corsHeaders,
      "Content-Type": "application/json; charset=utf-8",
    },
  });
}

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

async function readBoundedBody(request) {
  const contentLength = request.headers.get("content-length");
  if (contentLength && /^\d+$/.test(contentLength)) {
    if (Number(contentLength) > MAX_BETA_REQUEST_BYTES)
      return { tooLarge: true };
  }

  if (!request.body) return { text: "" };
  const reader = request.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_BETA_REQUEST_BYTES) {
        await reader.cancel();
        return { tooLarge: true };
      }
      chunks.push(value);
    }
  } catch {
    return { invalid: true };
  }

  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }

  try {
    return { text: new TextDecoder("utf-8", { fatal: true }).decode(bytes) };
  } catch {
    return { invalid: true };
  }
}

function parseRequest(value) {
  if (!isRecord(value) || typeof value.action !== "string") return null;
  const keys = Object.keys(value);

  if (value.action === "create") {
    if (
      (keys.length !== 1 && keys.length !== 2) ||
      (keys.length === 2 &&
        (!keys.includes("comment") || typeof value.comment !== "string")) ||
      (typeof value.comment === "string" &&
        value.comment.length > MAX_COMMENT_LENGTH)
    ) {
      return null;
    }
    return { action: "create", comment: value.comment ?? "" };
  }

  if (value.action === "status") {
    return keys.length === 1 ? { action: "status" } : null;
  }

  if (value.action === "decide") {
    if (
      keys.length !== 3 ||
      typeof value.request_id !== "string" ||
      !UUID_PATTERN.test(value.request_id) ||
      (value.decision !== "approved" && value.decision !== "rejected")
    ) {
      return null;
    }
    return {
      action: "decide",
      requestId: value.request_id,
      decision: value.decision,
    };
  }

  return null;
}

function sameSecret(candidate, expected) {
  if (!candidate || !expected) return false;
  const left = new TextEncoder().encode(candidate);
  const right = new TextEncoder().encode(expected);
  let difference = left.length ^ right.length;
  const length = Math.max(left.length, right.length);
  for (let index = 0; index < length; index += 1) {
    difference |= (left[index] ?? 0) ^ (right[index] ?? 0);
  }
  return difference === 0;
}

function parseBearer(request) {
  const match = /^Bearer\s+([^\s]+)$/i.exec(
    request.headers.get("authorization") ?? "",
  );
  return match?.[1] ?? null;
}

/**
 * Build the beta-access request handler. `store` talks to Supabase with a
 * service client, `notifyAdmins` delivers the admin card to Telegram.
 * @param {{botSecret: string, getUser: (token: string) => Promise<string | null>, store: {findTelegramLink: (userId: string) => Promise<number | null>, createRequest: (userId: string, telegramUserId: number, comment: string) => Promise<{result: string, id?: string, createdAt?: string}>, findLatestByUserId: (userId: string) => Promise<{id: string, status: string} | null>, decideRequest: (requestId: string, decision: string) => Promise<{result: string, telegram_user_id?: number, comment?: string} | null>}, notifyAdmins: (card: {requestId: string, telegramUserId: number, comment: string, createdAt: string}) => Promise<boolean>, log?: (event: string, code: string) => void}} dependencies
 */
export function createBetaRequestHandler({
  botSecret,
  getUser,
  store,
  notifyAdmins,
  log = () => {},
}) {
  return async function handleBetaRequest(request) {
    if (request.method === "OPTIONS") return json({ ok: true });
    if (request.method !== "POST")
      return json({ error: "method_not_allowed" }, 405);
    if (
      !/^application\/json(?:\s*;|$)/i.test(
        request.headers.get("content-type") ?? "",
      )
    ) {
      return json({ error: "invalid_request" }, 415);
    }

    const body = await readBoundedBody(request);
    if (body.tooLarge) return json({ error: "request_too_large" }, 413);
    if (body.invalid) return json({ error: "invalid_request" }, 400);
    let decoded;
    try {
      decoded = JSON.parse(body.text);
    } catch {
      return json({ error: "invalid_request" }, 400);
    }
    const operation = parseRequest(decoded);
    if (!operation) return json({ error: "invalid_request" }, 400);

    if (operation.action === "decide") {
      if (!sameSecret(request.headers.get(BOT_HEADER) ?? "", botSecret)) {
        return json({ error: "unauthorized" }, 401);
      }
      let outcome;
      try {
        outcome = await store.decideRequest(
          operation.requestId,
          operation.decision,
        );
      } catch {
        log("beta_request_decide_failed", "store_unavailable");
        return json({ error: "service_unavailable" }, 503);
      }
      if (!outcome || typeof outcome.result !== "string") {
        log("beta_request_decide_failed", "invalid_store_response");
        return json({ error: "service_unavailable" }, 503);
      }
      if (outcome.result === "not_found") {
        return json({ error: "request_not_found" }, 404);
      }
      if (outcome.result === "invalid") {
        return json({ error: "invalid_request" }, 400);
      }
      return json({
        result: outcome.result,
        telegram_user_id: outcome.telegram_user_id ?? null,
        comment: outcome.comment ?? "",
      });
    }

    const token = parseBearer(request);
    if (!token || !AUTH_TOKEN_PATTERN.test(token)) {
      return json({ error: "unauthorized" }, 401);
    }
    let userId;
    try {
      userId = await getUser(token);
    } catch {
      log("beta_request_auth_failed", "upstream_unavailable");
      return json({ error: "service_unavailable" }, 503);
    }
    if (typeof userId !== "string" || !UUID_PATTERN.test(userId)) {
      return json({ error: "unauthorized" }, 401);
    }

    if (operation.action === "status") {
      let latest;
      try {
        latest = await store.findLatestByUserId(userId);
      } catch {
        log("beta_request_status_failed", "store_unavailable");
        return json({ error: "service_unavailable" }, 503);
      }
      if (!latest) return json({ status: "none" });
      return json({ status: latest.status, id: latest.id });
    }

    let telegramUserId;
    try {
      telegramUserId = await store.findTelegramLink(userId);
    } catch {
      log("beta_request_link_lookup_failed", "store_unavailable");
      return json({ error: "service_unavailable" }, 503);
    }
    if (typeof telegramUserId !== "number" || telegramUserId <= 0) {
      return json({ error: "telegram_not_linked" }, 403);
    }

    let created;
    try {
      created = await store.createRequest(
        userId,
        telegramUserId,
        operation.comment,
      );
    } catch {
      log("beta_request_create_failed", "store_unavailable");
      return json({ error: "service_unavailable" }, 503);
    }
    if (!created || typeof created.result !== "string") {
      log("beta_request_create_failed", "invalid_store_response");
      return json({ error: "service_unavailable" }, 503);
    }
    if (created.result === "duplicate") {
      return json({ error: "already_requested" }, 409);
    }
    if (created.result !== "created") {
      return json({ error: "service_unavailable" }, 503);
    }

    let notified = false;
    try {
      notified = await notifyAdmins({
        requestId: created.id,
        telegramUserId,
        comment: operation.comment,
        createdAt: created.createdAt ?? new Date().toISOString(),
      });
    } catch {
      notified = false;
    }
    if (!notified) {
      log("beta_request_notify_failed", "telegram_unavailable");
      return json({ error: "service_unavailable" }, 503);
    }
    return json({ status: "pending", id: created.id }, 201);
  };
}

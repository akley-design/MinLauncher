import assert from "node:assert/strict";
import test from "node:test";

import {
  createBetaRequestHandler,
  MAX_BETA_REQUEST_BYTES,
} from "./handler.mjs";

const USER_ID = "7b7c68b1-12d1-4f7e-a299-a89c63250b31";
const REQUEST_ID = "45d615bb-d572-41cd-a77d-0b46d902a331";
const TOKEN = "header.payload.signature";
const BOT_SECRET = "test-bot-secret";

function fixture({
  userId = USER_ID,
  link = 123456789,
  createResult,
  latest = null,
  decideResult,
  notified = true,
} = {}) {
  const calls = [];
  const logs = [];
  const cards = [];
  const handler = createBetaRequestHandler({
    botSecret: BOT_SECRET,
    async getUser(token) {
      assert.equal(token, TOKEN);
      return userId;
    },
    store: {
      async findTelegramLink(user) {
        calls.push({ name: "findTelegramLink", user });
        return link;
      },
      async createRequest(user, telegramUserId, comment) {
        calls.push({ name: "createRequest", user, telegramUserId, comment });
        return (
          createResult ?? {
            result: "created",
            id: REQUEST_ID,
            createdAt: "2026-11-25T10:00:00.000Z",
          }
        );
      },
      async findLatestByUserId(user) {
        calls.push({ name: "findLatestByUserId", user });
        return latest;
      },
      async decideRequest(requestId, decision) {
        calls.push({ name: "decideRequest", requestId, decision });
        return (
          decideResult ?? {
            result: decision,
            telegram_user_id: 123456789,
            comment: "",
          }
        );
      },
    },
    async notifyAdmins(card) {
      cards.push(card);
      return notified;
    },
    log: (...event) => logs.push(event),
  });
  return { handler, calls, logs, cards };
}

function post(body, { token = TOKEN, botSecret, headers = {}, rawBody } = {}) {
  const merged = { ...headers };
  if (token) merged.authorization = `Bearer ${token}`;
  if (botSecret) merged["x-minlauncher-bot-secret"] = botSecret;
  return new Request("https://example.test/functions/v1/beta-request", {
    method: "POST",
    headers: { "content-type": "application/json", ...merged },
    body: rawBody ?? JSON.stringify(body),
  });
}

test("requires POST JSON and answers preflight without touching auth", async () => {
  const { handler, calls } = fixture();
  const getResponse = await handler(
    new Request("https://example.test", { method: "GET" }),
  );
  assert.equal(getResponse.status, 405);

  const textResponse = await handler(
    new Request("https://example.test", {
      method: "POST",
      headers: {
        authorization: `Bearer ${TOKEN}`,
        "content-type": "text/plain",
      },
      body: "{}",
    }),
  );
  assert.equal(textResponse.status, 415);

  const preflight = await handler(
    new Request("https://example.test", { method: "OPTIONS" }),
  );
  assert.equal(preflight.status, 200);
  assert.equal(calls.length, 0);
});

test("rejects oversized and malformed bodies", async () => {
  const { handler } = fixture();
  const oversized = await handler(
    post(
      {},
      { headers: { "content-length": String(MAX_BETA_REQUEST_BYTES + 1) } },
    ),
  );
  assert.equal(oversized.status, 413);

  const malformed = await handler(post({}, { rawBody: "{nope" }));
  assert.equal(malformed.status, 400);

  const unknownAction = await handler(post({ action: "delete" }));
  assert.equal(unknownAction.status, 400);

  const longComment = await handler(
    post({ action: "create", comment: "x".repeat(501) }),
  );
  assert.equal(longComment.status, 400);

  const badDecide = await handler(
    post(
      { action: "decide", request_id: REQUEST_ID, decision: "maybe" },
      { token: null, botSecret: BOT_SECRET },
    ),
  );
  assert.equal(badDecide.status, 400);
});

test("user actions require a signed-in user", async () => {
  const { handler } = fixture();
  const missing = await handler(post({ action: "status" }, { token: null }));
  assert.equal(missing.status, 401);
});

test("status reports none or the latest request", async () => {
  const empty = fixture();
  const none = await empty.handler(post({ action: "status" }));
  assert.equal(none.status, 200);
  assert.deepEqual(await none.json(), { status: "none" });

  const pending = fixture({ latest: { id: REQUEST_ID, status: "pending" } });
  const response = await pending.handler(post({ action: "status" }));
  assert.deepEqual(await response.json(), {
    status: "pending",
    id: REQUEST_ID,
  });
});

test("create requires a linked telegram and refuses duplicates", async () => {
  const unlinked = fixture({ link: null });
  const denied = await unlinked.handler(post({ action: "create" }));
  assert.equal(denied.status, 403);
  assert.deepEqual(await denied.json(), { error: "telegram_not_linked" });

  const duplicate = fixture({ createResult: { result: "duplicate" } });
  const conflict = await duplicate.handler(
    post({ action: "create", comment: "hi" }),
  );
  assert.equal(conflict.status, 409);
  assert.deepEqual(await conflict.json(), { error: "already_requested" });
});

test("create notifies admins and returns the pending request", async () => {
  const { handler, cards } = fixture();
  const response = await handler(
    post({ action: "create", comment: "хочу тестить" }),
  );
  assert.equal(response.status, 201);
  assert.deepEqual(await response.json(), {
    status: "pending",
    id: REQUEST_ID,
  });
  assert.equal(cards.length, 1);
  assert.equal(cards[0].requestId, REQUEST_ID);
  assert.equal(cards[0].telegramUserId, 123456789);
});

test("create fails loudly when admins cannot be notified", async () => {
  const { handler, logs } = fixture({ notified: false });
  const response = await handler(post({ action: "create" }));
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), { error: "service_unavailable" });
  assert.deepEqual(logs[0], [
    "beta_request_notify_failed",
    "telegram_unavailable",
  ]);
});

test("decide requires the bot secret and answers idempotently", async () => {
  const { handler } = fixture();
  const forged = await handler(
    post(
      { action: "decide", request_id: REQUEST_ID, decision: "approved" },
      { token: null, botSecret: "wrong-secret" },
    ),
  );
  assert.equal(forged.status, 401);

  const missing = fixture({
    decideResult: { result: "not_found" },
  });
  const notFound = await missing.handler(
    post(
      { action: "decide", request_id: REQUEST_ID, decision: "rejected" },
      { token: null, botSecret: BOT_SECRET },
    ),
  );
  assert.equal(notFound.status, 404);

  const approved = await handler(
    post(
      { action: "decide", request_id: REQUEST_ID, decision: "approved" },
      { token: null, botSecret: BOT_SECRET },
    ),
  );
  assert.equal(approved.status, 200);
  assert.deepEqual(await approved.json(), {
    result: "approved",
    telegram_user_id: 123456789,
    comment: "",
  });

  const replay = fixture({
    decideResult: {
      result: "approved",
      telegram_user_id: 123456789,
      comment: "",
    },
  });
  const again = await replay.handler(
    post(
      { action: "decide", request_id: REQUEST_ID, decision: "approved" },
      { token: null, botSecret: BOT_SECRET },
    ),
  );
  assert.deepEqual(await again.json(), {
    result: "approved",
    telegram_user_id: 123456789,
    comment: "",
  });
});

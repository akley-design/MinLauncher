/**
 * Local in-process benchmark of the activity-progress handler.
 *
 * It measures only the JavaScript handler with stubbed auth and RPC.
 * It is not a Supabase/Deno/PostgreSQL benchmark and must not be
 * presented as production throughput.
 */

import { performance } from "node:perf_hooks";

import { createActivityProgressHandler } from "../supabase/functions/activity-progress/handler.mjs";

const USER_ID = "123e4567-e89b-42d3-a456-426614174000";
const SESSION_ID = "223e4567-e89b-42d3-a456-426614174000";

function percentile(sorted, fraction) {
  if (sorted.length === 0) return 0;
  const index = Math.min(sorted.length - 1, Math.ceil(fraction * sorted.length) - 1);
  return sorted[index];
}

async function main() {
  const runs = Number(process.argv[2] ?? 1000);
  const concurrency = Number(process.argv[3] ?? 100);
  const handler = createActivityProgressHandler({
    getUser: async () => USER_ID,
    rpc: async () => ({
      data: {
        total_milliseconds: "1000000",
        curve_version: 1,
        equipped_atlas_ids: [],
        credited_milliseconds: 1000,
        duplicate: false,
        interval_status: "accepted",
      },
    }),
  });

  const samples = [];
  const failures = [];
  let next = 0;

  async function worker() {
    while (next < runs) {
      const sequence = ++next;
      const body = JSON.stringify({
        action: "heartbeat",
        session_id: SESSION_ID,
        seq: sequence,
      });
      const request = new Request("http://localhost/activity-progress", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: "Bearer synthetic-token",
        },
        body,
      });
      const started = performance.now();
      try {
        const response = await handler(request);
        await response.arrayBuffer();
        if (response.status !== 200) failures.push(response.status);
        samples.push(performance.now() - started);
      } catch (error) {
        failures.push(error instanceof Error ? error.message : String(error));
      }
    }
  }

  const started = performance.now();
  await Promise.all(Array.from({ length: Math.min(concurrency, runs) }, () => worker()));
  const total = performance.now() - started;
  samples.sort((left, right) => left - right);

  console.log(
    JSON.stringify(
      {
        runs,
        concurrency,
        failures: failures.length,
        total_ms: Math.round(total * 100) / 100,
        p50_ms: Math.round(percentile(samples, 0.5) * 1000) / 1000,
        p95_ms: Math.round(percentile(samples, 0.95) * 1000) / 1000,
        p99_ms: Math.round(percentile(samples, 0.99) * 1000) / 1000,
      },
      null,
      2,
    ),
  );
}

await main();

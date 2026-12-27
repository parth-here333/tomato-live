import { randomUUID } from "node:crypto";
import { setTimeout, clearTimeout } from "node:timers";
import { setTimeout as sleep } from "node:timers/promises";
import { readConfig } from "../config/env.js";
import { createServices } from "../config/services.js";
import { createGeo, repairLocations } from "../modules/riders/geo.js";
import { claim } from "../queues/jobs.js";
import { processJob } from "../modules/dispatch/process.js";

export async function runBatch(pool, geo, settings, worker) {
  const jobs = await claim(pool, worker, settings);
  const recovered = jobs.filter((job) => job.recovered).length;
  if (recovered)
    console.log(
      JSON.stringify({ event: "leases_recovered", count: recovered }),
    );
  const results = [];
  async function consume() {
    while (jobs.length) {
      const job = jobs.shift();
      try {
        results.push(await processJob(pool, geo, settings, job));
      } catch {
        console.error(
          JSON.stringify({ event: "dispatch_job_failed", job: job.id }),
        );
        results.push("recover-by-lease");
      }
    }
  }
  await Promise.all(
    Array.from(
      { length: Math.min(settings.concurrency, jobs.length) },
      consume,
    ),
  );
  if (results.length)
    console.log(JSON.stringify({ event: "dispatch_batch", outcomes: results }));
  return results;
}

async function main() {
  const config = readConfig();
  const { dispatch: settings } = config;
  const { pool, redis, close } = await createServices(config);
  const geo = createGeo(redis, settings);
  const worker = randomUUID();
  const controller = new globalThis.AbortController();
  let deadline;
  function stop() {
    if (controller.signal.aborted) return;
    controller.abort();
    deadline = setTimeout(() => process.exit(1), config.shutdownTimeoutMs);
  }
  process.once("disconnect", stop);
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  console.log(
    JSON.stringify({ event: "worker_started", pid: process.pid, worker }),
  );
  let nextRepair = 0,
    nextHeartbeat = 0;
  try {
    while (!controller.signal.aborted) {
      let delay = settings.pollMs;
      try {
        if (Date.now() >= nextRepair) {
          try {
            await repairLocations(pool, geo);
            nextRepair = Date.now() + 10000;
          } catch {
            console.warn(JSON.stringify({ event: "geo_repair_failed" }));
            nextRepair = Date.now() + settings.retryMs;
          }
        }
        if (controller.signal.aborted) break;
        const results = await runBatch(pool, geo, settings, worker);
        if (process.connected && Date.now() >= nextHeartbeat) {
          process.send("poll");
          nextHeartbeat = Date.now() + 2000;
        }
        if (results.length === settings.batch) continue;
      } catch {
        console.error(JSON.stringify({ event: "worker_poll_failed" }));
        delay = settings.maxRetryMs;
      }
      await sleep(delay, null, { signal: controller.signal }).catch((error) => {
        if (error.name !== "AbortError") throw error;
      });
    }
  } finally {
    process.off("disconnect", stop);
    await close();
    clearTimeout(deadline);
    console.log(JSON.stringify({ event: "worker_stopped", worker }));
  }
}

if (import.meta.main)
  await main().catch(() => {
    console.error(JSON.stringify({ event: "worker_failed" }));
    process.exitCode = 1;
  });

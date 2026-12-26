import { spawn } from "node:child_process";
import { once } from "node:events";
import { randomBytes } from "node:crypto";
import { isolated } from "../../tests/database.js";
import { isolatedGeo } from "../../tests/dispatch-fixture.js";
import { readConfig } from "../../src/config/env.js";

export function random(seed) {
  let n = seed;
  return () => {
    n = (Math.imul(n, 1664525) + 1013904223) >>> 0;
    return n / 4294967296;
  };
}

export async function local(options, cleanup) {
  const settings = readConfig();
  if (
    [settings.postgres.host, settings.redis.host].some(
      (host) => !["127.0.0.1", "::1"].includes(host),
    )
  )
    throw Error("Simulator requires loopback PostgreSQL and Redis");
  const t = { after: (fn) => cleanup.unshift(fn) };
  const { pool, config, name } = await isolated(t);
  const { redis } = await isolatedGeo(t, config, name);
  const env = {
    PGHOST: config.postgres.host,
    PGPORT: String(config.postgres.port),
    PGUSER: config.postgres.user,
    PGDATABASE: config.postgres.database,
    PGPASSWORD: config.postgres.password,
    PGOPTIONS: config.postgres.options,
    REDIS_HOST: config.redis.host,
    REDIS_PORT: String(config.redis.port),
    REDIS_NAMESPACE: name,
    AI_ENABLED: "false",
    JWT_SECRET: randomBytes(40).toString("hex"),
    PAYMENT_WEBHOOK_SECRET: randomBytes(32).toString("hex"),
    ENABLE_EVAL_ENDPOINTS: "true",
    WORKER_CONCURRENCY: String(options.concurrency),
    WORKER_BATCH_SIZE: String(options.batch),
    WORKER_POLL_MS: String(options.poll),
  };
  async function child(args) {
    const proc = spawn(process.execPath, args, {
      env,
      stdio: ["ignore", "pipe", "inherit"],
    });
    const exit = once(proc, "exit");
    t.after(async () => {
      if (proc.exitCode === null) proc.kill("SIGTERM");
      await exit;
    });
    const [message] = await once(proc.stdout, "data", {
      signal: globalThis.AbortSignal.timeout(10000),
    });
    proc.stdout.resume();
    return JSON.parse(message.toString().split("\n")[0]);
  }
  const { port } = await child([
    "--input-type=module",
    "-e",
    `
 import {start} from "./src/server.js";
 import {readConfig} from "./src/config/env.js";
 import {random} from "./scripts/simulator/local.js";
 await start({...readConfig(),port:0,actorRandom:random(${options.seed})});`,
  ]);
  for (let i = 0; i < options.workers; i++)
    await child(["src/workers/dispatch.js"]);
  const postgres = (await pool.query("SHOW server_version")).rows[0]
    .server_version;
  const version = (await redis.info("server")).match(
    /redis_version:([^\r\n]+)/,
  )[1];
  const active = readConfig(env);
  return {
    pool,
    base: "http://127.0.0.1:" + port + "/api/",
    config: active,
    versions: { postgres, redis: version, node: process.version },
  };
}

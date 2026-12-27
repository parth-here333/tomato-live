import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import { createPool } from "../src/config/postgres.js";
import { readConfig } from "../src/config/env.js";
import { migrate } from "../src/db/migrate.js";

export async function isolated(t, apply = true) {
  const env = { ...parseEnv(readFileSync(".env", "utf8")), ...process.env };
  const config = readConfig(env);
  if (
    [config.postgres.host, config.redis.host].some(
      (host) => !["localhost", "127.0.0.1", "::1"].includes(host),
    )
  )
    throw Error("Integration fixtures require local PostgreSQL and Redis");
  const name = "test_" + randomUUID().replaceAll("-", "");
  const admin = createPool(config.postgres);
  // The only SQL identifier interpolated here is generated locally. No public fallback.
  try {
    await admin.query("CREATE SCHEMA " + name);
  } catch (error) {
    await admin.end();
    throw error;
  }
  config.postgres.options = "-c search_path=" + name;
  const pool = createPool(config.postgres);
  t.after(async () => {
    await pool.end();
    try {
      await admin.query("DROP SCHEMA " + name + " CASCADE");
    } finally {
      await admin.end();
    }
  });
  if (apply) await migrate(pool);
  return { pool, config, name };
}

import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { URL } from "node:url";
import { readConfig } from "../config/env.js";
import { createPool } from "../config/postgres.js";
import { transaction } from "./transaction.js";

const directory = new URL("../../database/migrations/", import.meta.url);
class MigrationError extends Error {}

export async function readMigrations() {
  const names = (await readdir(directory))
    .filter((name) => name.endsWith(".sql"))
    .sort();
  return Promise.all(
    names.map(async (name) => ({
      name,
      sql: await readFile(new URL(name, directory), "utf8"),
    })),
  );
}

export async function migrate(pool, { statusOnly = false, files } = {}) {
  const plan = files ?? (await readMigrations());
  const entries = plan.map(({ name, sql }, i) => {
    if (
      !/^\d{4}_[a-z0-9_]+\.sql$/.test(name) ||
      (i && name.slice(0, 4) <= plan[i - 1].name.slice(0, 4))
    )
      throw new MigrationError(
        "Expected unique ascending NNNN_name.sql migrations",
      );
    return {
      name,
      sql,
      checksum: createHash("sha256").update(sql).digest("hex"),
    };
  });
  return transaction(pool, async (db) => {
    // Serialize history inspection and DDL on the same connection.
    await db.query(
      "SELECT pg_advisory_xact_lock(846029, hashtext(current_schema()::text))",
    );
    const exists = (
      await db.query(
        "SELECT to_regclass('schema_migrations') IS NOT NULL AS found",
      )
    ).rows[0].found;
    if (!exists && !statusOnly)
      await db.query(`CREATE TABLE schema_migrations (
      name text PRIMARY KEY, checksum text NOT NULL, applied_at timestamptz NOT NULL DEFAULT clock_timestamp()
    )`);
    const applied = exists
      ? (
          await db.query(
            "SELECT name,checksum FROM schema_migrations ORDER BY name",
          )
        ).rows
      : [];
    for (const [i, row] of applied.entries()) {
      if (entries[i]?.name !== row.name || entries[i].checksum !== row.checksum)
        throw new MigrationError(
          "Missing, reordered or modified migration: " + row.name,
        );
    }
    if (!statusOnly) {
      for (const entry of entries.slice(applied.length)) {
        try {
          await db.query(entry.sql);
          await db.query(
            "INSERT INTO schema_migrations(name,checksum) VALUES ($1,$2)",
            [entry.name, entry.checksum],
          );
        } catch (error) {
          throw new MigrationError(
            `Migration ${entry.name} failed (${error.code ?? "SQL error"})`,
            { cause: error },
          );
        }
      }
    }
    return entries.map(({ name }, i) => ({
      name,
      state:
        i < applied.length ? "applied" : statusOnly ? "pending" : "installed",
    }));
  });
}

if (import.meta.main) {
  const pool = createPool({ ...readConfig().postgres, max: 1 });
  try {
    const rows = await migrate(pool, {
      statusOnly: process.argv[2] === "status",
    });
    for (const { name, state } of rows)
      console.log(
        process.send
          ? JSON.stringify({ event: "migration", name, state })
          : state + " " + name,
      );
  } catch (error) {
    console.error(
      process.send
        ? JSON.stringify({ event: "migration_failed" })
        : error instanceof MigrationError
          ? error.message
          : "Migration command failed: " + (error.code ?? "unknown error"),
    );
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}

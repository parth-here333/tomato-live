import { Pool } from "pg";

export function createPool(options) {
  const pool = new Pool({ ...options, connectionTimeoutMillis: 5000 });
  pool.on("error", () =>
    console.error(JSON.stringify({ event: "postgres_idle_error" })),
  );
  return pool;
}

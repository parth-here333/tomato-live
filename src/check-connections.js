import { pool } from "./config/postgres.js";
import { redis } from "./config/redis.js";

try {
  await pool.query("SELECT 1");
  console.log("PostgreSQL OK");
} catch (error) {
  console.error("PostgreSQL failed", error.code || error.message);
  process.exitCode = 1;
} finally {
  await pool.end();
}

try {
  await redis.connect();
  const reply = await redis.ping();
  if (reply !== "PONG") throw new Error("Expected PONG");
  console.log("Redis OK");
} catch (error) {
  console.error("Redis failed", error.code || error.message);
  process.exitCode = 1;
} finally {
  redis.disconnect();
}

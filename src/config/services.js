import { clearTimeout, setTimeout } from "node:timers";
import { createPool } from "./postgres.js";
import { createRedis } from "./redis.js";

// Driver timeouts cover individual stages. Bound the entire probe as well.
async function bounded(name, check, timeoutMs, onTimeout) {
  let timer;
  try {
    const deadline = new Promise((resolve) => {
      timer = setTimeout(() => {
        resolve(false);
        onTimeout?.();
      }, timeoutMs);
    });
    if (await Promise.race([check(), deadline])) return true;
  } catch {
    // Driver exceptions can include connection details.
  } finally {
    clearTimeout(timer);
  }
  console.error(
    JSON.stringify({ event: "readiness_failed", dependency: name }),
  );
  return false;
}

export async function createServices(
  config,
  factories = { createPool, createRedis },
) {
  const pool = factories.createPool(config.postgres);
  let redis;
  try {
    redis = factories.createRedis(config.redis);
  } catch (error) {
    await pool.end();
    throw error;
  }

  async function pingRedis() {
    if (redis.status === "wait" || redis.status === "end")
      await redis.connect();
    return (await redis.ping()) === "PONG";
  }

  let previous;
  async function probe() {
    const timeout = config.readinessTimeoutMs;
    const [postgres, cache] = await Promise.all([
      bounded(
        "postgres",
        async () => {
          await pool.query({ text: "SELECT 1", query_timeout: timeout });
          return true;
        },
        timeout,
      ),
      bounded("redis", pingRedis, timeout, () => redis.disconnect()),
    ]);
    const current = JSON.stringify({
      event: "dependencies",
      postgres,
      redis: cache,
    });
    if (config.production && current !== previous) console.log(current);
    previous = current;
    return { postgres, redis: cache };
  }

  // Concurrent readiness requests share a single pair of network calls.
  let pending;
  return {
    pool,
    redis,
    check() {
      pending ??= probe().finally(() => {
        pending = undefined;
      });
      return pending;
    },
    async close() {
      try {
        redis.disconnect();
      } finally {
        await pool.end();
      }
    },
  };
}

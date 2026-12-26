import { Redis } from "ioredis";

export function createRedis(options) {
  const redis = new Redis({
    ...options,
    lazyConnect: true,
    enableOfflineQueue: false,
    connectTimeout: 5000,
    commandTimeout: 5000,
    // A command timeout alone leaves the stalled socket and reply queue alive.
    socketTimeout: 5000,
    // A later probe can reconnect without a background retry loop.
    retryStrategy: () => null,
  });
  redis.on("error", () =>
    console.error(JSON.stringify({ event: "redis_connection_failed" })),
  );
  return redis;
}

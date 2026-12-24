import { Redis } from "ioredis";

export const redis = new Redis({
  host: process.env.REDIS_HOST,
  port: Number(process.env.REDIS_PORT || 6379),
  lazyConnect: true,
  connectTimeout: 5000,
  commandTimeout: 5000,
  retryStrategy: () => null,
});

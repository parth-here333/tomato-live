import { ApiError } from "./http.js";

// First request anchors the fixed window. Later hits never extend it.
const hit = `
local count=redis.call('INCR',KEYS[1])
if count==1 then redis.call('PEXPIRE',KEYS[1],ARGV[1]) end
return {count,redis.call('PTTL',KEYS[1])}`;

export function limiter(redis, connect, config) {
  let lastWarning = 0;
  return (policy) => async (req, res, next) => {
    // Factory-only tests may omit infrastructure. The server supplies both clients.
    if (!redis) return next();
    const { windowMs, ...limits } = config.limits;
    const limit = limits[policy];
    const key = `{${config.dispatch.namespace}}:quota:${policy}:${req.actor?.id ?? req.ip}`;
    let result;
    try {
      await connect();
      result = await redis.eval(hit, 1, key, windowMs);
    } catch {
      if (Date.now() - lastWarning > 10000) {
        console.warn(
          JSON.stringify({ event: "quota_store_unavailable", policy }),
        );
        lastWarning = Date.now();
      }
      if (["actors", "support", "demoStart", "demoGlobal"].includes(policy))
        throw new ApiError(503, "UNAVAILABLE", "Quota check unavailable");
      return next();
    }
    const [count, ttl] = result;
    const seconds = Math.max(1, Math.ceil(ttl / 1000));
    res.set({
      "RateLimit-Limit": String(limit),
      "RateLimit-Remaining": String(Math.max(0, limit - count)),
      "RateLimit-Reset": String(seconds),
    });
    if (count > limit) {
      res.set("Retry-After", String(seconds));
      throw new ApiError(429, "RATE_LIMIT_EXCEEDED", "Too many requests");
    }
    next();
  };
}

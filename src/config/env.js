export function readConfig(env = process.env) {
  function required(name) {
    if (!env[name]?.trim()) throw new Error(`Missing configuration: ${name}`);
    return env[name];
  }

  function positive(name, fallback, max = 2147483647) {
    const value = env[name] ?? String(fallback);
    if (!/^\d+$/.test(value) || Number(value) < 1 || Number(value) > max) {
      throw new Error(
        `Invalid ${name.endsWith("PORT") ? "port" : "setting"}: ${name}`,
      );
    }
    return Number(value);
  }

  function decimal(name, fallback, min, max) {
    const value = Number(env[name] ?? fallback);
    if (!Number.isFinite(value) || value < min || value > max)
      throw new Error("Invalid setting: " + name);
    return value;
  }
  const minSpeed = decimal("ETA_MIN_MPS", 2, 0.1, 100);
  const maxSpeed = decimal("ETA_MAX_MPS", 20, minSpeed, 100);
  const radius = Number(env.DISPATCH_RADIUS_KM ?? 5);
  if (!Number.isFinite(radius) || radius <= 0 || radius > 20000)
    throw new Error("Invalid DISPATCH_RADIUS_KM");
  const namespace = env.REDIS_NAMESPACE ?? "tomato";
  if (!/^[A-Za-z0-9_-]{1,80}$/.test(namespace))
    throw new Error("Invalid REDIS_NAMESPACE");
  const retryMs = positive("DISPATCH_RETRY_MS", 500);
  const maxRetryMs = positive("DISPATCH_MAX_RETRY_MS", 5000);
  if (maxRetryMs < retryMs) throw new Error("Invalid DISPATCH_MAX_RETRY_MS");
  const evalEnabled = env.ENABLE_EVAL_ENDPOINTS === "true";
  if (
    (evalEnabled || env.JWT_SECRET) &&
    (env.JWT_SECRET?.trim().length ?? 0) < 32
  ) {
    throw new Error("JWT_SECRET requires at least 32 characters");
  }
  const port = (name, fallback) => positive(name, fallback, 65535);
  return {
    evalEnabled,
    limits: {
      windowMs: positive("RATE_WINDOW_MS", 60000),
      orders: positive("RATE_ORDERS", 600),
      location: positive("RATE_LOCATION", 120),
      offers: positive("RATE_OFFERS", 600),
      accept: positive("RATE_ACCEPT", 300),
      support: positive("RATE_SUPPORT", 30),
      actors: positive("RATE_ACTORS", 60),
      general: positive("RATE_GENERAL", 1200),
      webhook: positive("RATE_WEBHOOK", 3000),
    },
    ai: {
      enabled: (env.AI_ENABLED ?? "true") === "true",
      provider: env.AI_PROVIDER ?? "gemini",
      key: env.GEMINI_API_KEY?.trim(),
      model: env.GEMINI_MODEL?.trim() || "gemini-3.5-flash-lite",
      timeout: positive("AI_TIMEOUT_MS", 8000, 60000),
    },
    delays: {
      payment: positive("DELAY_PAYMENT_SECONDS", 300),
      acceptance: positive("DELAY_ACCEPTANCE_SECONDS", 180),
      preparation: positive("DELAY_PREPARATION_SECONDS", 1200),
      assignment: positive("DELAY_ASSIGNMENT_SECONDS", 120),
      pickup: positive("DELAY_PICKUP_SECONDS", 600),
      delivery: positive("DELAY_DELIVERY_SECONDS", 1800),
    },
    tracking: {
      heartbeat: positive("TRACK_HEARTBEAT_MS", 15000),
      reconcile: positive("TRACK_RECONCILE_MS", 5000),
      factor: decimal("ETA_ROAD_FACTOR", 1.25, 1, 5),
      speed: decimal("ETA_SPEED_MPS", 6, minSpeed, maxSpeed),
      minSpeed,
      maxSpeed,
      pickup: decimal("ETA_PICKUP_SECONDS", 120, 0, 3600),
    },
    dispatch: {
      radius,
      namespace,
      retryMs,
      maxRetryMs,
      concurrency: positive("WORKER_CONCURRENCY", 4, 32),
      batch: positive("WORKER_BATCH_SIZE", 8, 100),
      pollMs: positive("WORKER_POLL_MS", 250),
      leaseMs: positive("WORKER_LEASE_MS", 15000),
    },
    payment: {
      secret: env.PAYMENT_WEBHOOK_SECRET,
      tolerance: positive("PAYMENT_WEBHOOK_TOLERANCE_SECONDS", 300),
    },
    jwt: {
      secret: env.JWT_SECRET,
      issuer: env.JWT_ISSUER?.trim() || "tomato",
      audience: env.JWT_AUDIENCE?.trim() || "tomato-api",
      ttl: positive("JWT_TTL_SECONDS", 86400),
    },
    readinessTimeoutMs: positive("READINESS_TIMEOUT_MS", 5000),
    shutdownTimeoutMs: positive("SHUTDOWN_TIMEOUT_MS", 15000),
    port: port("PORT", 3000),
    postgres: {
      max: positive("PG_POOL_MAX", 10),
      host: required("PGHOST"),
      port: port("PGPORT", 5432),
      database: required("PGDATABASE"),
      user: required("PGUSER"),
      password: required("PGPASSWORD"),
    },
    redis: { host: required("REDIS_HOST"), port: port("REDIS_PORT", 6379) },
  };
}

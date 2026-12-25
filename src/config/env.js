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

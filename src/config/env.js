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

  const port = (name, fallback) => positive(name, fallback, 65535);
  return {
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

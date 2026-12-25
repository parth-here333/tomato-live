import assert from "node:assert/strict";
import test from "node:test";
import { spawnSync } from "node:child_process";
import { createServices } from "../src/config/services.js";
import { createPool } from "../src/config/postgres.js";
import { createRedis } from "../src/config/redis.js";
import { readConfig } from "../src/config/env.js";

const env = {
  PGHOST: "127.0.0.1",
  PGUSER: "tester",
  PGDATABASE: "test",
  PGPASSWORD: "dummy-only",
  REDIS_HOST: "127.0.0.1",
};

test("config defaults, overrides and missing values", () => {
  const config = readConfig(env);
  assert.equal(config.port, 3000);
  assert.equal(config.redis.port, 6379);
  assert.equal(config.postgres.port, 5432);
  assert.equal(readConfig({ ...env, PORT: "4000" }).port, 4000);
  for (const key of Object.keys(env)) {
    assert.throws(() => readConfig({ ...env, [key]: " " }), new RegExp(key));
  }
  for (const key of ["PORT", "PGPORT", "REDIS_PORT"]) {
    for (const value of ["", "0", "65536", "3.5", "1e3", "8080x"]) {
      assert.throws(
        () => readConfig({ ...env, [key]: value }),
        new RegExp(key),
      );
    }
  }
});

test("required keys must exist and pool and deadline settings must be positive integers", () => {
  for (const key of Object.keys(env)) {
    const input = { ...env };
    delete input[key];
    assert.throws(() => readConfig(input), new RegExp(key));
  }
  for (const key of [
    "READINESS_TIMEOUT_MS",
    "SHUTDOWN_TIMEOUT_MS",
    "PG_POOL_MAX",
  ]) {
    for (const value of ["0", "-1", "1.5", "", "NaN", "2147483648"]) {
      assert.throws(
        () => readConfig({ ...env, [key]: value }),
        new RegExp(key),
      );
    }
  }
  const config = readConfig({
    ...env,
    READINESS_TIMEOUT_MS: "20",
    SHUTDOWN_TIMEOUT_MS: "100",
    PG_POOL_MAX: "2",
  });
  assert.equal(config.postgres.max, 2);
  assert.equal(config.readinessTimeoutMs, 20);
  assert.equal(config.shutdownTimeoutMs, 100);
});

test("imports and app construction neither bind listeners nor dial dependencies", () => {
  const result = spawnSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `
    import {Server, Socket} from "node:net";
    import assert from "node:assert/strict";
    let calls=0;
    Server.prototype.listen=Socket.prototype.connect=()=>{calls++; throw Error("Unexpected network access")};
    await import("./src/server.js");
    await import("./src/check-connections.js");
    const {createApp}=await import("./src/app.js");
    const app=createApp(()=>calls++);
    assert.equal(typeof app,"function");
    assert.equal(calls,0);
  `,
    ],
    { env: {}, encoding: "utf8", timeout: 5000 },
  );
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, "");
});

test("pool initialization failure stops setup and Redis initialization failure releases the pool", async (t) => {
  const config = readConfig(env);
  const fail = () => {
    throw Error("init failed");
  };
  const createRedis = t.mock.fn(() => ({}));
  await assert.rejects(
    createServices(config, { createPool: fail, createRedis }),
    /init failed/,
  );
  assert.equal(createRedis.mock.callCount(), 0);
  const end = t.mock.fn(async () => {});
  await assert.rejects(
    createServices(config, { createPool: () => ({ end }), createRedis: fail }),
    /init failed/,
  );
  assert.equal(end.mock.callCount(), 1);
});

test("Redis disables offline queuing and automatic retries, including after disconnect", () => {
  const client = createRedis(readConfig(env).redis);
  assert.equal(client.status, "wait");
  assert.equal(client.options.enableOfflineQueue, false);
  assert.equal(client.options.retryStrategy(1), null);
  assert.equal(client.options.retryStrategy(100), null);
  assert.equal(client.options.connectTimeout, 5000);
  assert.equal(client.options.commandTimeout, 5000);
  client.disconnect();
  assert.equal(client.status, "end");
});

test(
  "stalled Redis connect and PostgreSQL query time out, clear and recover on demand",
  { timeout: 2000 },
  async (t) => {
    const logs = t.mock.method(console, "error", () => {});
    const never = new Promise(() => {});
    let stuck = true;
    const redis = {
      status: "wait",
      connect: t.mock.fn(async () => {
        if (stuck) return never;
        redis.status = "ready";
      }),
      ping: async () => "PONG",
      disconnect: t.mock.fn(() => {
        redis.status = "end";
      }),
    };
    const pool = {
      query: () => (stuck ? never : Promise.resolve()),
      end: t.mock.fn(async () => {}),
    };
    const services = await createServices(
      { readinessTimeoutMs: 25 },
      { createPool: () => pool, createRedis: () => redis },
    );
    assert.deepEqual(await services.check(), { postgres: false, redis: false });
    assert.equal(redis.disconnect.mock.callCount(), 1);
    stuck = false;
    assert.deepEqual(await services.check(), { postgres: true, redis: true });
    assert.equal(redis.connect.mock.callCount(), 2);
    await services.close();
    assert.equal(pool.end.mock.callCount(), 1);
    assert.equal(redis.disconnect.mock.callCount(), 2);
    assert.deepEqual(
      logs.mock.calls.map((c) => JSON.parse(c.arguments[0]).dependency).sort(),
      ["postgres", "redis"],
    );
  },
);

test("driver error events log fixed fields without sensitive values", async (t) => {
  const logs = t.mock.method(console, "error", () => {});
  const config = readConfig(env);
  const pool = createPool(config.postgres);
  const client = createRedis(config.redis);
  try {
    const error = Error("postgres://tester:dummy-only@private-host/test");
    pool.emit("error", error);
    client.emit("error", error);
    assert.deepEqual(
      logs.mock.calls.map((c) => JSON.parse(c.arguments[0])),
      [{ event: "postgres_idle_error" }, { event: "redis_connection_failed" }],
    );
  } finally {
    client.disconnect();
    await pool.end();
  }
});

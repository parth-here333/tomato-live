import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { readConfig } from "../src/config/env.js";
import { createApp } from "../src/app.js";

const env = {
  NODE_ENV: "production",
  JWT_SECRET: "x".repeat(40),
  PAYMENT_WEBHOOK_SECRET: "fixture",
  DATABASE_URL:
    "postgresql://user:a%40b@db.example/app?sslmode=require&channel_binding=require",
  REDIS_URL: "rediss://user:a%2Fb@cache.example:6380/1",
  ENABLE_EVAL_ENDPOINTS: "true",
  ENABLE_LOCAL_DEMO: "true",
};
test("hosted options verify TLS and reject unsafe URL overrides without exposing values", () => {
  const config = readConfig(env);
  assert.equal(config.postgres.ssl.rejectUnauthorized, true);
  assert.equal(config.postgres.password, "a@b");
  assert.equal(config.redis.tls.servername, "cache.example");
  assert.equal(config.redis.tls.rejectUnauthorized, true);
  assert.equal(config.redis.password, "a/b");
  assert.equal(config.localDemo, false);
  for (const DATABASE_URL of [
    "broken-private",
    env.DATABASE_URL + "&sslmode=disable",
    env.DATABASE_URL + "&sslkey=private",
  ])
    assert.throws(() => readConfig({ ...env, DATABASE_URL }), {
      message: "Invalid setting: DATABASE_URL",
    });
  assert.throws(() => readConfig({ ...env, JWT_SECRET: "" }));
  assert.throws(() => readConfig({ ...env, PAYMENT_WEBHOOK_SECRET: "" }));
});
test("public OpenAPI operations match the evaluation router", () => {
  const app = createApp(async () => ({}), undefined, {
    config: readConfig({ ...env, ENABLE_PUBLIC_DEMO: "true" }),
    redis: {},
  });
  const routes = app.router.stack.flatMap(({ route }) =>
    route &&
    typeof route.path === "string" &&
    !["/tomato.svg", "/food.png"].includes(route.path)
      ? Object.keys(route.methods).map(
          (m) => m + " " + route.path.replace(/:(\w+)/g, "{$1}"),
        )
      : [],
  );
  const document = readFileSync("docs/openapi.yaml", "utf8");
  const operations = [];
  let path;
  for (const line of document.split("\n")) {
    if (/^  \//.test(line)) path = line.trim().slice(0, -1);
    if (/^    (get|post|put|patch|delete):/.test(line))
      operations.push(line.trim().slice(0, -1) + " " + path);
  }
  assert.deepEqual(routes.sort(), operations.sort());
});

test("proxy trust is restricted to explicitly listed peers", () => {
  for (const value of ["true", "*", "0.0.0.0/0", "1", "loopback"])
    assert.throws(() => readConfig({ ...env, TRUSTED_PROXY_IPS: value }));
  const config = readConfig({ ...env, TRUSTED_PROXY_IPS: "10.0.0.2,10.0.0.3" });
  const app = createApp(async () => ({}), undefined, { config });
  assert.equal(app.get("trust proxy fn")("10.0.0.2"), true);
  assert.equal(app.get("trust proxy fn")("10.0.0.4"), false);
});

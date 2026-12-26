import { randomBytes, randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import express from "express";
import assert from "node:assert/strict";
import { createApp } from "../src/app.js";
import { createRedis } from "../src/config/redis.js";
import { createGeo } from "../src/modules/riders/geo.js";
import { runBatch } from "../src/workers/dispatch.js";
import { isolated } from "./database.js";
import { serve } from "./http.js";
import { expectCode, pay } from "./order-fixture.js";

export async function isolatedGeo(t, config, name) {
  assert.match(name, /^test_[a-f0-9]{32}$/);
  config.dispatch.namespace = name;
  const redis = createRedis(config.redis);
  await redis.connect();
  const geo = createGeo(redis, config.dispatch);
  t.after(async () => {
    try {
      if (redis.status === "end") await redis.connect();
      await redis.del(...geo.keys);
    } finally {
      redis.disconnect();
    }
  });
  return { redis, geo };
}

export async function until(check, timeout = 5000) {
  const stop = Date.now() + timeout;
  do {
    const value = await check();
    if (value) return value;
    await sleep(15);
  } while (Date.now() < stop);
  assert.fail("Condition timed out");
}

export async function dispatchFixture(
  t,
  {
    riders = 2,
    capacity = 2,
    customers = 1,
    tracking = {},
    supportProvider,
    ai,
  } = {},
) {
  const { pool, config, name } = await isolated(t);
  const { redis, geo } = await isolatedGeo(t, config, name);
  const settings = config.dispatch;
  Object.assign(settings, {
    radius: 5,
    concurrency: 4,
    batch: 8,
    retryMs: 50,
    maxRetryMs: 300,
    leaseMs: 15000,
  });
  config.evalEnabled = true;
  config.jwt.secret = randomBytes(48).toString("hex");
  config.payment.secret = randomBytes(32).toString("hex");
  const harness = express();
  let gate;
  function barrier(count) {
    gate = { remaining: count, ...Promise.withResolvers() };
  }
  harness.use(async (req, res, next) => {
    if (gate?.remaining) {
      if (--gate.remaining === 0) gate.resolve();
      await gate.promise;
    }
    next();
  });
  Object.assign(config.tracking, tracking);
  if (ai) Object.assign(config.ai, ai);
  const app = createApp(async () => ({}), undefined, {
    pool,
    redis,
    config,
    supportProvider,
  });
  harness.use(app);
  t.after(() => app.locals.tracking.close());
  const request = await serve(t, harness);
  async function call(path, { actor, body, headers = {}, method } = {}) {
    const response = await request("/api/" + path, {
      method: method ?? (body === undefined ? "GET" : "POST"),
      headers: {
        "content-type": "application/json",
        ...(actor && { authorization: "Bearer " + actor.token }),
        ...headers,
      },
      body: typeof body === "string" ? body : JSON.stringify(body),
    });
    return { code: response.status, data: await response.json() };
  }
  const actors = await expectCode(
    call("eval/actors", {
      body: {
        riders,
        restaurants: 1,
        customers,
        rider_capacity: capacity,
        near: { lat: 23, lng: 72 },
      },
    }),
    200,
  );
  const [customer] = actors.customers;
  const [restaurant] = actors.restaurants;
  const rows = async (sql, ...values) => (await pool.query(sql, values)).rows;
  const [pickup] = await rows(
    "SELECT lat,lng FROM restaurants WHERE id=$1",
    restaurant.id,
  );
  const location = (rider, body, actor = rider) =>
    call("riders/" + rider.id + "/location", { actor, body });
  const offers = (rider, actor = rider) =>
    call("riders/" + rider.id + "/offers", { actor });
  const accept = (rider, id, actor = rider) =>
    call("riders/" + rider.id + "/offers/" + id + "/accept", {
      actor,
      method: "POST",
    });
  const change = (id, status, actor = restaurant) =>
    call("orders/" + id + "/status", { actor, body: { status } });
  async function ready() {
    const { id } = await expectCode(
      call("orders", {
        actor: customer,
        body: { restaurant_id: restaurant.id, total: 500 },
        headers: { "Idempotency-Key": randomUUID() },
      }),
      201,
    );
    await expectCode(pay({ call, config }, id), 200);
    await expectCode(change(id, "ACCEPTED"), 200);
    await expectCode(change(id, "READY"), 200);
    return id;
  }
  async function batch(worker = randomUUID(), index = geo) {
    const result = await runBatch(pool, index, settings, worker);
    assert.ok(
      !result.includes("recover-by-lease"),
      "worker transaction failed",
    );
    return result;
  }
  async function due() {
    await rows(
      "UPDATE dispatch_jobs SET run_at=clock_timestamp() WHERE status='pending'",
    );
  }
  async function expire(id) {
    await rows(
      "UPDATE rider_offers SET created_at=statement_timestamp()-interval '30 seconds',expires_at=statement_timestamp() WHERE id=$1",
      id,
    );
    await due();
  }
  return {
    request,
    gateway: app.locals.tracking,
    pool,
    name,
    config,
    redis,
    geo,
    settings,
    rows,
    call,
    actors,
    customer,
    restaurant,
    pickup,
    location,
    offers,
    accept,
    change,
    ready,
    batch,
    due,
    expire,
    barrier,
  };
}

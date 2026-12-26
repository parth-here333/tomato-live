import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { dispatchFixture, until } from "./dispatch-fixture.js";
import { createApp } from "../src/app.js";
import { createRedis } from "../src/config/redis.js";
import { serve } from "./http.js";

test("two HTTP instances enforce one concurrent rider window, independent identities, expiry and Retry-After", async (t) => {
  const f = await dispatchFixture(t, { customers: 2 });
  Object.assign(f.config.limits, { offers: 4, orders: 1, windowMs: 1500 });
  const redis = createRedis(f.config.redis);
  t.after(() => redis.disconnect());
  const other = await serve(
    t,
    createApp(async () => ({}), undefined, {
      pool: f.pool,
      redis,
      config: f.config,
    }),
  );
  const [r, s] = f.actors.riders;
  const poll = (request, rider) =>
    request("/api/riders/" + rider.id + "/offers", {
      headers: { authorization: "Bearer " + rider.token },
    });
  const responses = await Promise.all(
    Array.from({ length: 30 }, (_, i) => poll(i % 2 ? f.request : other, r)),
  );
  assert.equal(responses.filter((res) => res.status === 200).length, 4);
  for (const res of responses) {
    if (res.status === 200) {
      await res.json();
      continue;
    }
    assert.equal(res.status, 429);
    assert.ok(Number(res.headers.get("retry-after")) >= 1);
    assert.equal(res.headers.get("ratelimit-remaining"), "0");
    assert.equal((await res.json()).error.code, "RATE_LIMIT_EXCEEDED");
  }
  assert.equal((await poll(other, s)).status, 200);
  const key = "{" + f.name + "}:quota:offers:" + r.id;
  assert.ok((await redis.pttl(key)) > 0);
  await until(async () => (await redis.exists(key)) === 0);
  assert.equal((await poll(f.request, r)).status, 200);
  const create = (actor) =>
    f.call("orders", {
      actor,
      headers: { "Idempotency-Key": randomUUID() },
      body: { total: 500, restaurant_id: f.restaurant.id },
    });
  assert.equal((await create(f.customer)).code, 201);
  assert.equal((await create(f.customer)).code, 429);
  assert.equal((await create(f.actors.customers[1])).code, 201);
});

test("socket IP cannot be overridden by forwarded headers and health bypasses quotas", async (t) => {
  const f = await dispatchFixture(t);
  f.config.limits.actors = 1;
  const result = await f.call("eval/actors", {
    headers: { "X-Forwarded-For": "192.0.2.20" },
    body: {},
  });
  assert.equal(result.code, 429);
  assert.equal((await f.request("/health")).status, 200);
  assert.equal((await f.request("/ready")).status, 503);
});

test("quota store outage preserves delivery paths and fails closed on support and evaluation", async (t) => {
  const f = await dispatchFixture(t, { ai: { enabled: false } });
  const id = await f.ready();
  t.mock.method(f.redis, "eval", async () => {
    throw Error("offline");
  });
  const log = t.mock.method(console, "warn", () => {});
  assert.equal((await f.offers(f.actors.riders[0])).code, 200);
  assert.equal((await f.call("eval/actors", { body: {} })).code, 503);
  assert.equal(
    (
      await f.call("support/ask", {
        actor: f.customer,
        body: { order_id: id, question: "Where is my food?" },
      })
    ).code,
    503,
  );
  assert.equal(log.mock.callCount(), 1);
});

test("webhook limits preserve signature checks while support and ping quotas are independent", async (t) => {
  const f = await dispatchFixture(t, { ai: { enabled: false } });
  Object.assign(f.config.limits, {
    webhook: 2,
    location: 1,
    support: 1,
    accept: 1,
  });
  const id = await f.ready();
  const unsigned = () => f.call("payments/webhook", { body: {} });
  assert.equal((await unsigned()).code, 401);
  assert.equal((await unsigned()).code, 429);
  const [a, b] = f.actors.riders;
  assert.equal((await f.location(a, f.pickup)).code, 200);
  assert.equal((await f.location(a, f.pickup)).code, 429);
  assert.equal(
    (await f.location(b, { ...f.pickup, lat: f.pickup.lat + 0.01 })).code,
    200,
  );
  assert.deepEqual(await f.batch(), ["offered"]);
  const [offer] = (await f.offers(a)).data.offers;
  assert.equal((await f.accept(a, offer.offer_id)).code, 200);
  assert.equal((await f.accept(a, offer.offer_id)).code, 429);
  t.mock.method(console, "warn", () => {});
  const ask = () =>
    f.call("support/ask", {
      actor: f.customer,
      body: { question: "Where is my food?", order_id: id },
    });
  assert.equal((await ask()).code, 200);
  assert.equal((await ask()).code, 429);
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { runBatch } from "../src/workers/dispatch.js";
import { createHmac, randomUUID } from "node:crypto";
import { isolated } from "./database.js";
import { isolatedGeo } from "./dispatch-fixture.js";
import { createApp } from "../src/app.js";
import { serve } from "./http.js";
test("demo routes are absent by default", async (t) => {
  const request = await serve(
    t,
    createApp(async () => ({})),
  );
  assert.equal((await request("/api/demo/state")).status, 404);
});
test("demo snapshots isolate batches and concurrent signed payments commit once", async (t) => {
  const { pool, config, name } = await isolated(t);
  const { redis } = await isolatedGeo(t, config, name);
  config.evalEnabled = config.localDemo = true;
  config.jwt.secret = randomUUID();
  config.payment.secret = randomUUID();
  const app = createApp(
    async () => ({ postgres: true, redis: true }),
    undefined,
    { pool, redis, config },
  );
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  config.port = server.address().port;
  t.after(() => {
    app.locals.tracking.close();
    server.close();
  });
  const request = (path, actor, body, session = "") =>
    globalThis.fetch("http://127.0.0.1:" + config.port + "/api/" + path, {
      method: body ? "POST" : "GET",
      headers: {
        "x-demo-session": session,
        "content-type": "application/json",
        "idempotency-key": randomUUID(),
        ...(actor ? { authorization: "Bearer " + actor.token } : {}),
      },
      body: JSON.stringify(body),
    });
  const actors = () =>
    request("eval/actors", null, {
      customers: 1,
      riders: 1,
      restaurants: 1,
      rider_capacity: 1,
      near: { lat: 23, lng: 72 },
    }).then(async (r) => ({
      ...(await r.json()),
      session: r.headers.get("x-demo-session"),
    }));
  const [a, b] = await Promise.all([actors(), actors()]);
  const owner = a.customers[0],
    other = b.customers[0];
  assert.equal((await request("demo/state")).status, 401);
  assert.equal((await request("demo/state", a.riders[0])).status, 401);
  const { id } = await (
    await request("orders", owner, {
      restaurant_id: a.restaurants[0].id,
      total: 29900,
    })
  ).json();
  const pay = (c) => request("demo/payment", c, { order_id: id });
  assert.equal((await pay(other)).status, 403);
  assert.deepEqual(
    (await Promise.all([pay(owner), pay(owner)])).map((r) => r.status).sort(),
    [200, 409],
  );
  assert.equal((await request("demo/state", owner)).status, 401);
  const state = (c) =>
    request("demo/state", null, undefined, c.session).then((r) => r.json());
  assert.equal((await state(b)).orders.length, 0);
  assert.ok((await state(a)).orders[0].paid_at);
});

test("public demo enforces session boundaries, signed payment, quotas and dispatch across colocated fleets", async (t) => {
  const { pool, config, name } = await isolated(t);
  const { redis, geo } = await isolatedGeo(t, config, name);
  config.publicDemo = config.evalEnabled = true;
  config.jwt.secret = randomUUID();
  config.payment.secret = randomUUID();
  const app = createApp(
    async () => ({ postgres: true, redis: true }),
    undefined,
    { pool, config, redis },
  );
  t.after(() => app.locals.tracking.close());
  const fetch = await serve(t, app);
  const call = (path, body, actor, session) =>
    fetch("/api/" + path, {
      method: body ? "POST" : "GET",
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": randomUUID(),
        ...(actor && { Authorization: "Bearer " + actor.token }),
        ...(session && { "X-Demo-Session": session }),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
  const start = async () => {
    const r = await call("demo/session", {});
    assert.equal(r.status, 200);
    return { ...(await r.json()), session: r.headers.get("X-Demo-Session") };
  };
  const [a, b] = await Promise.all([start(), start()]);
  const ev = await call("eval/actors", {
    customers: 1,
    riders: 1,
    restaurants: 1,
    rider_capacity: 2,
    near: { lat: 23.0225, lng: 72.5714 },
  });
  assert.equal(ev.headers.has("X-Demo-Session"), false);
  const c = await ev.json();
  const order = (buyer, shop) =>
    call(
      "orders",
      { restaurant_id: shop.restaurants[0].id, total: 300 },
      buyer.customers[0],
    );
  for (const pair of [
    [a, b],
    [c, a],
    [a, c],
  ])
    assert.equal((await order(...pair)).status, 404);
  const responses = await Promise.all(
    Array.from({ length: 7 }, () => order(a, a)),
  );
  assert.deepEqual(
    responses.map((r) => r.status).sort(),
    [201, 201, 201, 201, 201, 429, 429],
  );
  const { id } = await responses.find((r) => r.ok).json();
  const pay = (buyer) =>
    call("demo/payment", { order_id: id }, buyer.customers[0]);
  for (const buyer of [b, c]) assert.equal((await pay(buyer)).status, 403);
  const event = {
    id: randomUUID(),
    type: "payment.succeeded",
    data: { order_id: id, amount: 300 },
  };
  const time = Math.floor(Date.now() / 1000);
  const sig = createHmac("sha256", config.payment.secret)
    .update(time + "." + JSON.stringify(event))
    .digest("hex");
  assert.equal(
    (
      await fetch("/api/payments/webhook", {
        method: "POST",
        headers: { "X-Signature": "t=" + time + ",v1=" + sig },
        body: JSON.stringify(event),
      })
    ).status,
    404,
  );
  assert.deepEqual(
    (await Promise.all([pay(a), pay(a)])).map((r) => r.status).sort(),
    [200, 409],
  );
  for (const status of ["ACCEPTED", "READY"])
    assert.equal(
      (await call("orders/" + id + "/status", { status }, a.restaurants[0]))
        .status,
      200,
    );
  await runBatch(pool, geo, config.dispatch, randomUUID());
  const state = async (x) =>
    (await call("demo/state", null, null, x.session)).json();
  const snapshot = await state(a);
  assert.equal(snapshot.offers.length, 1);
  assert.ok(a.riders.some((r) => r.id === snapshot.offers[0].rider_id));
  assert.equal((await state(b)).orders.length, 0);
  await pool.query(
    "UPDATE users SET demo_until=now()-interval '1 second' WHERE id=$1",
    [a.customers[0].id],
  );
  await pool.query("UPDATE dispatch_jobs SET run_at=now() WHERE order_id=$1", [
    id,
  ]);
  await runBatch(pool, geo, config.dispatch, randomUUID());
  assert.equal((await state(a)).jobs[0].status, "completed");
  assert.equal((await order(a, a)).status, 403);
  assert.equal(
    (await call("orders/" + id + "/track", null, b.customers[0])).status,
    403,
  );
  assert.equal((await call("demo/quota", null, a.customers[0])).status, 404);
  assert.equal((await call("demo/session", { customers: 30 })).status, 400);
  await start();
  assert.equal((await call("demo/session", {})).status, 429);
});

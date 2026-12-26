import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { dispatchFixture, until } from "./dispatch-fixture.js";
import { expectCode, pay } from "./order-fixture.js";

const bounded = { timeout: 20000 };
function request(f, id, actor) {
  return f.request("/api/orders/" + id + "/track", {
    headers: actor ? { authorization: "Bearer " + actor.token } : {},
    signal: globalThis.AbortSignal.timeout(12000),
  });
}
async function subscribe(f, id, actor = f.customer) {
  const res = await request(f, id, actor);
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-type"), /^text\/event-stream/);
  assert.equal(res.headers.get("cache-control"), "no-cache, no-transform");
  assert.equal(res.headers.get("x-accel-buffering"), "no");
  const reader = res.body
    .pipeThrough(new globalThis.TextDecoderStream())
    .getReader();
  let buf = "";
  async function next() {
    while (!buf.includes("\n\n")) {
      const { done, value } = await reader.read();
      if (done) {
        assert.equal(buf, "");
        return null;
      }
      buf += value;
    }
    const at = buf.indexOf("\n\n");
    const raw = buf.slice(0, at);
    buf = buf.slice(at + 2);
    if (raw.startsWith(":")) return { type: "heartbeat" };
    const [event, data] = raw.split("\n");
    const value = JSON.parse(data.slice(6));
    assert.equal(value.order_id, id);
    return { type: event.slice(7), value, raw };
  }
  async function event(type) {
    let item;
    do {
      item = await next();
    } while (item?.type === "heartbeat");
    assert.equal(item?.type, type);
    return item.value;
  }
  return { next, event, close: () => reader.cancel() };
}
async function create(f, actor = f.customer) {
  const order = await expectCode(
    f.call("orders", {
      actor,
      headers: { "Idempotency-Key": randomUUID() },
      body: {
        restaurant_id: f.restaurant.id,
        total: 500,
        delivery: { lat: 23.02, lng: 72 },
      },
    }),
    201,
  );
  return order.id;
}
async function child(t, f, api = false) {
  const args = api
    ? [
        "--input-type=module",
        "-e",
        'import {start} from "./src/server.js";import {readConfig} from "./src/config/env.js";await start({...readConfig(),port:0});',
      ]
    : ["src/workers/dispatch.js"];
  const processChild = spawn(process.execPath, ["--env-file=.env", ...args], {
    env: {
      ...process.env,
      PGOPTIONS: f.config.postgres.options,
      REDIS_NAMESPACE: f.name,
      JWT_SECRET: f.config.jwt.secret,
      WORKER_POLL_MS: "75",
      DISPATCH_RADIUS_KM: "5",
      TRACK_RECONCILE_MS: "30000",
    },
  });
  const exit = once(processChild, "close");
  t.after(() => {
    if (processChild.exitCode === null) processChild.kill("SIGKILL");
  });
  const [line] = await once(processChild.stdout, "data");
  const { port } = JSON.parse(line);
  return {
    request: (path, opts) =>
      globalThis.fetch("http://127.0.0.1:" + port + path, opts),
    async stop() {
      processChild.kill("SIGTERM");
      assert.deepEqual(await exit, [0, null]);
    },
  };
}

test(
  "tracking smoke with separate worker from PLACED through delivery and terminal replay",
  bounded,
  async (t) => {
    const f = await dispatchFixture(t, { riders: 1, customers: 2 });
    const [r] = f.actors.riders;
    const worker = await child(t, f);
    const id = await create(f);
    for (const [key, actor, code] of [
      [id, null, 401],
      [id, { token: "invalid" }, 401],
      [id, f.actors.customers[1], 403],
      [id, r, 403],
      [id, f.restaurant, 403],
      [randomUUID(), f.customer, 404],
      ["oops", f.customer, 400],
    ]) {
      const res = await request(f, key, actor);
      assert.equal(res.status, code);
      assert.ok((await res.json()).error.code);
    }
    const s = await subscribe(f, id);
    const first = await s.event("snapshot");
    assert.equal(first.status, "PLACED");
    assert.equal(first.rider, null);
    assert.equal(first.eta_seconds, null);
    t.diagnostic("event: snapshot\ndata: " + JSON.stringify(first));
    await expectCode(pay(f, id), 200);
    assert.equal((await s.event("status")).status, "PLACED");
    for (const status of ["ACCEPTED", "READY"]) {
      await expectCode(f.change(id, status), 200);
      assert.equal((await s.event("status")).status, status);
    }
    const offer = await until(async () => (await f.offers(r)).data.offers[0]);
    await expectCode(f.accept(r, offer.offer_id), 200);
    const assigned = await s.event("assignment");
    assert.equal(assigned.rider.id, r.id);
    assert.ok(assigned.eta_seconds > 0);
    const durations = [];
    async function ping(lat) {
      const start = process.hrtime.bigint();
      const sent = f.location(r, { lat, lng: 72 });
      const value = await s.event("location");
      durations.push(Number(process.hrtime.bigint() - start) / 1e6);
      const response = await expectCode(sent, 200);
      assert.equal(value.location_updated_at, response.received_at);
      assert.equal(value.rider.lat, lat);
      return value;
    }
    await ping(23.001);
    await ping(23.002);
    await expectCode(f.change(id, "PICKED_UP", r), 200);
    const picked = await s.event("status");
    assert.equal(picked.status, "PICKED_UP");
    const nearer = await ping(23.01);
    assert.ok(nearer.eta_seconds < picked.eta_seconds);
    t.diagnostic("event: location\ndata: " + JSON.stringify(nearer));
    assert.ok((await ping(23.019)).eta_seconds < nearer.eta_seconds);
    t.diagnostic(
      "HTTP ping start to SSE read ms " +
        durations.map((n) => n.toFixed(2)).join(", "),
    );
    await expectCode(f.change(id, "DELIVERED", r), 200);
    const done = await s.event("completed");
    assert.equal(done.eta_seconds, 0);
    assert.equal(done.rider, null);
    assert.equal(await s.next(), null);
    const replay = await subscribe(f, id);
    assert.deepEqual(await replay.event("snapshot"), done);
    assert.equal(await replay.next(), null);
    assert.equal(f.gateway.size, 0);
    await worker.stop();
  },
);

test(
  "heartbeat, disconnect cycles, fanout, isolation, cancellation and terminal reconnect",
  bounded,
  async (t) => {
    const f = await dispatchFixture(t, {
      customers: 2,
      tracking: { heartbeat: 75 },
    });
    const id = await create(f);
    for (let i = 0; i < 5; i++) {
      const s = await subscribe(f, id);
      await s.event("snapshot");
      if (!i) assert.equal((await s.next()).type, "heartbeat");
      await s.close();
      await until(() => f.gateway.size === 0);
      assert.equal(f.gateway.subscriber, undefined);
    }
    const a = await subscribe(f, id),
      b = await subscribe(f, id);
    assert.deepEqual(await a.event("snapshot"), await b.event("snapshot"));
    assert.equal(f.gateway.size, 1);
    const other = await create(f, f.actors.customers[1]);
    await expectCode(f.change(other, "CANCELLED"), 200);
    await expectCode(f.change(id, "CANCELLED"), 200);
    for (const s of [a, b]) {
      const last = await s.event("cancelled");
      assert.equal(last.status, "CANCELLED");
      assert.equal(last.eta_seconds, null);
      assert.equal(await s.next(), null);
    }
    const s = await subscribe(f, id);
    assert.equal((await s.event("snapshot")).status, "CANCELLED");
    assert.equal(await s.next(), null);
    assert.equal(f.gateway.size, 0);
  },
);

test(
  "shared rider updates stay scoped, stale position disappears, late signals and unrelated pings cannot regress tracking",
  bounded,
  async (t) => {
    const f = await dispatchFixture(t, {
      customers: 2,
      tracking: { reconcile: 100 },
    });
    const [r, other] = f.actors.riders;
    await expectCode(f.location(r, f.pickup), 200);
    const streams = [];
    for (const customer of f.actors.customers) {
      const id = await create(f, customer);
      await expectCode(pay(f, id), 200);
      await expectCode(f.change(id, "ACCEPTED"), 200);
      await expectCode(f.change(id, "READY"), 200);
      await f.batch();
      const [offer] = (await f.offers(r)).data.offers;
      await expectCode(f.accept(r, offer.offer_id), 200);
      const s = await subscribe(f, id, customer);
      streams.push(s);
      assert.equal((await s.event("snapshot")).rider.id, r.id);
    }
    await expectCode(f.location(other, { lat: 15, lng: 72 }), 200);
    await expectCode(f.location(r, { lat: 23.001, lng: 72 }), 200);
    for (const s of streams)
      assert.equal((await s.event("location")).rider.lat, 23.001);
    await f.redis.publish(f.gateway.channel, "rider:" + r.id);
    await f.rows(
      "UPDATE riders SET last_seen_at=clock_timestamp()-interval '60 seconds' WHERE id=$1",
      r.id,
    );
    for (const s of streams) {
      const stale = await s.event("location");
      assert.equal(stale.rider.lat, null);
      assert.equal(stale.rider.lng, null);
      assert.equal(stale.eta_seconds, null);
    }
    await expectCode(f.location(r, { lat: 23.003, lng: 72 }), 200);
    for (const s of streams) {
      assert.equal((await s.event("location")).rider.lat, 23.003);
      await s.close();
    }
    await until(() => !f.gateway.size);
  },
);

test(
  "lost publication does not undo commit, reconciliation restores state and reconnect reads latest",
  bounded,
  async (t) => {
    const f = await dispatchFixture(t, { tracking: { reconcile: 100 } });
    const id = await create(f);
    const s = await subscribe(f, id);
    await s.event("snapshot");
    const publish = t.mock.method(f.redis, "publish", async () => {
      throw Error("lost");
    });
    await expectCode(pay(f, id), 200);
    await s.event("status");
    await expectCode(f.change(id, "ACCEPTED"), 200);
    assert.equal((await s.event("status")).status, "ACCEPTED");
    assert.ok(publish.mock.callCount() > 0);
    // Simulate a missed change directly in the isolated schema.
    await f.rows(
      "UPDATE orders SET status='READY',ready_at=clock_timestamp(),version=version+1 WHERE id=$1",
      id,
    );
    assert.equal((await s.event("status")).status, "READY");
    await s.close();
    await until(() => !f.gateway.size);
    const latest = await subscribe(f, id);
    assert.equal((await latest.event("snapshot")).status, "READY");
    await latest.close();
  },
);

test(
  "subscriber reconnects and resubscribes, second API sees committed changes then SIGTERM closes stream",
  bounded,
  async (t) => {
    const f = await dispatchFixture(t, { tracking: { reconcile: 30000 } });
    const id = await create(f);
    const s = await subscribe(f, id);
    await s.event("snapshot");
    const subscribers = async () =>
      Number((await f.redis.pubsub("NUMSUB", f.gateway.channel))[1]);
    await until(async () => (await subscribers()) === 1);
    const sub = f.gateway.subscriber;
    const ready = once(sub, "ready");
    sub.disconnect(true);
    await ready;
    await until(async () => (await subscribers()) === 1);
    await f.rows(
      "UPDATE orders SET updated_at=clock_timestamp() WHERE id=$1",
      id,
    );
    await f.redis.publish(f.gateway.channel, "order:" + id);
    assert.equal((await s.event("status")).status, "PLACED");
    const api = await child(t, f, true);
    const remote = await subscribe(api, id, f.customer);
    await remote.event("snapshot");
    await until(async () => (await subscribers()) === 2);
    await expectCode(pay(f, id), 200);
    await remote.event("status");
    await expectCode(f.change(id, "ACCEPTED"), 200);
    assert.equal((await remote.event("status")).status, "ACCEPTED");
    await api.stop();
    assert.equal(await remote.next(), null);
    await s.close();
    await until(async () => (await subscribers()) === 0);
  },
);

test(
  "commit during snapshot read is reconciled and rolled back READY never emits",
  bounded,
  async (t) => {
    const f = await dispatchFixture(t, { tracking: { reconcile: 30000 } });
    const id = await create(f);
    await expectCode(pay(f, id), 200);
    const read = Promise.withResolvers(),
      release = Promise.withResolvers();
    const query = f.pool.query.bind(f.pool);
    t.mock.method(f.pool, "query", async (sql, ...args) => {
      const result = await query(sql, ...args);
      if (typeof sql === "string" && sql.includes("AS observed_at")) {
        read.resolve();
        await release.promise;
      }
      return result;
    });
    const opening = subscribe(f, id);
    await read.promise;
    try {
      await expectCode(f.change(id, "ACCEPTED"), 200);
    } finally {
      release.resolve();
    }
    const s = await opening;
    assert.equal((await s.event("snapshot")).status, "PLACED");
    assert.equal((await s.event("status")).status, "ACCEPTED");
    const notify = t.mock.method(f.gateway, "notify");
    await f.rows(
      "ALTER TABLE dispatch_jobs ADD CONSTRAINT forced_failure CHECK(false)",
    );
    await expectCode(f.change(id, "READY"), 500);
    assert.equal(notify.mock.callCount(), 0);
    await expectCode(f.change(id, "CANCELLED"), 200);
    assert.equal((await s.event("cancelled")).status, "CANCELLED");
    assert.equal(await s.next(), null);
  },
);

test(
  "silence cutoff emits unavailable coordinates without another signal or periodic poll",
  bounded,
  async (t) => {
    const f = await dispatchFixture(t, {
      riders: 1,
      tracking: { reconcile: 30000 },
    });
    const id = await f.ready();
    await f.batch();
    const rider = f.actors.riders[0];
    const [offer] = (await f.offers(rider)).data.offers;
    await expectCode(f.accept(rider, offer.offer_id), 200);
    await f.rows(
      "UPDATE riders SET last_seen_at=clock_timestamp()-interval '59 seconds'",
    );
    const s = await subscribe(f, id);
    assert.ok(Number.isFinite((await s.event("snapshot")).rider.lat));
    const stale = await s.event("location");
    assert.equal(stale.rider.lat, null);
    assert.equal(stale.eta_seconds, null);
    await expectCode(f.change(id, "CANCELLED"), 200);
    await s.event("cancelled");
    assert.equal(await s.next(), null);
  },
);

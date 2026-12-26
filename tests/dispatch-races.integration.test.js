import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer, createConnection } from "node:net";
import { createRedis } from "../src/config/redis.js";
import { once } from "node:events";
import { dispatchFixture, until } from "./dispatch-fixture.js";
import { audit as historyAudit } from "../scripts/simulator/audit.js";
import { expectCode, signed, paymentEvent } from "./order-fixture.js";
import { claim } from "../src/queues/jobs.js";
import { processJob } from "../src/modules/dispatch/process.js";
import { createGeo, repairLocations } from "../src/modules/riders/geo.js";

async function pending(f, rider) {
  return (await expectCode(f.offers(rider), 200)).offers;
}
async function assignable(f) {
  const rider = f.actors.riders[0];
  await expectCode(f.location(rider, f.pickup), 200);
  const id = await f.ready();
  assert.deepEqual(await f.batch(), ["offered"]);
  const [offer] = await pending(f, rider);
  assert.equal(offer.order_id, id);
  return { rider, id, offer: offer.offer_id };
}
async function audit(f) {
  const [counts] =
    await f.rows(`WITH live AS (SELECT * FROM rider_assignments WHERE released_at IS NULL)
 SELECT (SELECT count(*)::int FROM live) AS assigned,
 (SELECT count(*)::int FROM (SELECT order_id FROM live GROUP BY order_id HAVING count(*)>1) q) AS duplicates,
 (SELECT count(*)::int FROM (SELECT rider_id,slot FROM live GROUP BY rider_id,slot HAVING count(*)>1) q) AS collisions,
 (SELECT count(*)::int FROM live a JOIN orders o ON o.id=a.order_id WHERE o.status='CANCELLED') AS cancelled,
 (SELECT count(*)::int FROM live a JOIN riders r ON r.id=a.rider_id WHERE a.slot NOT BETWEEN 1 AND r.capacity) AS invalid,
 (SELECT count(*)::int FROM riders r WHERE r.capacity <
   (SELECT count(*) FROM live a WHERE a.rider_id=r.id) +
   (SELECT count(*) FROM rider_offers f WHERE f.rider_id=r.id AND status='open' AND expires_at>clock_timestamp())) AS overbooked`);
  assert.deepEqual(counts, {
    assigned: counts.assigned,
    duplicates: 0,
    collisions: 0,
    cancelled: 0,
    invalid: 0,
    overbooked: 0,
  });
  return counts.assigned;
}

test("competing workers claim once, exact offer contract and 30 overlapping acceptance retries share one assignment", async (t) => {
  const f = await dispatchFixture(t);
  const [a, b] = f.actors.riders;
  await expectCode(f.location(a, f.pickup), 200);
  const id = await f.ready();
  assert.deepEqual(await f.offers(a), { code: 200, data: { offers: [] } });
  const results = (
    await Promise.all(Array.from({ length: 5 }, () => f.batch()))
  ).flat();
  assert.deepEqual(results, ["offered"]);
  const [offer] = await f.rows(
    "SELECT id,expires_at-created_at AS duration FROM rider_offers WHERE status='open'",
  );
  assert.equal(offer.duration.seconds, 30);
  assert.deepEqual(await pending(f, a), [{ offer_id: offer.id, order_id: id }]);
  await expectCode(f.offers(a, b), 403);
  await expectCode(f.offers(a, null), 401);
  await expectCode(f.accept(a, offer.id, b), 403);
  await expectCode(f.accept(b, offer.id), 403);
  await expectCode(f.accept(a, randomUUID()), 404);
  f.barrier(30);
  const outcomes = await Promise.all(
    Array.from({ length: 30 }, () => expectCode(f.accept(a, offer.id), 200)),
  );
  for (const outcome of outcomes)
    assert.deepEqual(outcome, {
      assignment_id: outcomes[0].assignment_id,
      rider_id: a.id,
      order_id: id,
    });
  assert.equal((await f.rows("SELECT id FROM rider_assignments")).length, 1);
  assert.equal(await audit(f), 1);
  assert.deepEqual(await pending(f, a), []);
  assert.deepEqual(await f.rows("SELECT status FROM orders"), [
    { status: "READY" },
  ]);
  assert.deepEqual(await f.rows("SELECT status FROM dispatch_jobs"), [
    { status: "completed" },
  ]);
});

test("expiry before cleanup rejects acceptance and advances the durable job to the next rider", async (t) => {
  const f = await dispatchFixture(t, { capacity: 1 });
  const [a, b] = f.actors.riders;
  const { id, offer } = await assignable(f);
  await f.expire(offer);
  assert.deepEqual(await pending(f, a), []);
  await expectCode(f.accept(a, offer), 409);
  assert.deepEqual(await f.rows("SELECT status FROM rider_offers"), [
    { status: "open" },
  ]);
  assert.deepEqual(await f.batch("replacement-worker"), ["offered"]);
  assert.deepEqual(
    await f.rows("SELECT status FROM rider_offers WHERE id=$1", offer),
    [{ status: "expired" }],
  );
  assert.equal((await pending(f, b))[0].order_id, id);
  await f.ready();
  await f.batch();
  assert.equal((await pending(f, a)).length, 1);
  assert.equal(await audit(f), 0);
});

test("acceptance blocked on the order uses the post-lock clock, not transaction start", async (t) => {
  const f = await dispatchFixture(t);
  const { rider, id, offer } = await assignable(f);
  const [boundary] = await f.rows(
    "SELECT offer_live(now(),now()) AS exact,offer_live(now()+interval '1 microsecond',now()) AS before",
  );
  assert.deepEqual(boundary, { exact: false, before: true });
  const lock = await f.pool.connect();
  let response;
  try {
    await lock.query("BEGIN");
    await lock.query("SELECT id FROM orders WHERE id=$1 FOR UPDATE", [id]);
    response = f.accept(rider, offer);
    await until(
      async () =>
        (
          await lock.query(
            "SELECT 1 FROM pg_locks WHERE NOT granted AND pg_backend_pid()=ANY(pg_blocking_pids(pid))",
          )
        ).rowCount,
    );
    // Set the deadline after the waiting transaction began, before it acquires the lock.
    await lock.query(
      "UPDATE rider_offers SET created_at=statement_timestamp()-interval '30 seconds', expires_at=statement_timestamp() WHERE id=$1",
      [offer],
    );
    await lock.query("UPDATE dispatch_jobs SET run_at=statement_timestamp()");
    await lock.query("COMMIT");
  } finally {
    await lock.query("ROLLBACK");
    lock.release();
  }
  await expectCode(response, 409);
  assert.equal(await audit(f), 0);
});

test("expiration races acceptance without dual winners, early acceptance survives a redundant job wakeup", async (t) => {
  const f = await dispatchFixture(t);
  const { rider, id, offer } = await assignable(f);
  await f.expire(offer);
  const [late] = await Promise.all([f.accept(rider, offer), f.batch()]);
  assert.equal(late.code, 409);
  const [replacement] = await pending(f, f.actors.riders[1]);
  assert.equal(replacement.order_id, id);
  await f.due();
  const [early] = await Promise.all([
    f.accept(f.actors.riders[1], replacement.offer_id),
    f.batch(),
  ]);
  assert.equal(early.code, 200);
  assert.deepEqual(
    await f.rows("SELECT status FROM rider_offers ORDER BY status"),
    [{ status: "accepted" }, { status: "expired" }],
  );
  assert.equal(await audit(f), 1);
});

test("cancellation and acceptance converge on no occupied slot, offer or active job", async (t) => {
  const f = await dispatchFixture(t);
  const { rider, id, offer } = await assignable(f);
  f.barrier(2);
  const [cancel, accept] = await Promise.all([
    f.change(id, "CANCELLED"),
    f.accept(rider, offer),
  ]);
  assert.equal(cancel.code, 200);
  assert.ok([200, 409].includes(accept.code));
  assert.deepEqual(await f.rows("SELECT status FROM orders"), [
    { status: "CANCELLED" },
  ]);
  assert.equal(await audit(f), 0);
  assert.deepEqual(
    await f.rows("SELECT id FROM rider_offers WHERE status='open'"),
    [],
  );
  assert.deepEqual(
    await f.rows(
      "SELECT id FROM dispatch_jobs WHERE status IN ('claimed','pending')",
    ),
    [],
  );
  const newer = await assignable(f);
  await expectCode(f.change(newer.id, "CANCELLED"), 200);
  await expectCode(f.accept(newer.rider, newer.offer), 409);
});

test("lost lease and cancellation during Redis search fence stale worker writes", async (t) => {
  const f = await dispatchFixture(t);
  for (const mode of ["crash", "cancel"]) {
    const id = await f.ready();
    const [job] = await claim(f.pool, "original", f.settings);
    const blocked = Promise.withResolvers();
    const resume = Promise.withResolvers();
    const delayed = {
      search: async (...args) => {
        blocked.resolve();
        await resume.promise;
        return f.geo.search(...args);
      },
    };
    const old = processJob(f.pool, delayed, f.settings, job);
    await blocked.promise;
    if (mode === "crash") {
      await f.rows(
        "UPDATE dispatch_jobs SET lease_until=clock_timestamp() WHERE id=$1",
        job.id,
      );
      const [other] = await claim(f.pool, "replacement", f.settings);
      assert.equal(other.attempts, 2);
      assert.notEqual(other.claim_token, job.claim_token);
      assert.equal(
        await processJob(f.pool, f.geo, f.settings, other),
        "offered",
      );
    } else await expectCode(f.change(id, "CANCELLED"), 200);
    resume.resolve();
    assert.equal(await old, "stale");
    assert.equal(
      (await f.rows("SELECT id FROM rider_offers WHERE order_id=$1", id))
        .length,
      mode === "crash" ? 1 : 0,
    );
  }
});

test("a silent rider cannot accept or win after stale discovery, and a fresh ping restores eligibility", async (t) => {
  const f = await dispatchFixture(t, { riders: 1 });
  const { rider, offer } = await assignable(f);
  await f.rows("UPDATE riders SET last_seen_at=now()-interval '60 seconds'");
  await expectCode(f.accept(rider, offer), 409);
  assert.deepEqual(await pending(f, rider), []);
  await expectCode(f.location(rider, f.pickup), 200);
  await expectCode(f.accept(rider, offer), 200);
  await f.ready();
  const [job] = await claim(f.pool, "stale", f.settings);
  await f.rows("UPDATE riders SET last_seen_at=now()-interval '60 seconds'");
  assert.equal(await processJob(f.pool, f.geo, f.settings, job), "waiting");
  assert.equal(await audit(f), 1);
});

test("Redis outage leaves durable work recoverable and reconnection requires no readiness traffic", async (t) => {
  const f = await dispatchFixture(t);
  const id = await f.ready();
  // Interrupt only this worker connection, leaving shared Redis untouched.
  let offline = true;
  const proxy = createServer((socket) => {
    if (offline) return socket.destroy();
    const upstream = createConnection(f.config.redis);
    socket.on("error", () => upstream.destroy());
    upstream.on("error", () => socket.destroy());
    socket.on("close", () => upstream.destroy());
    socket.pipe(upstream).pipe(socket);
  });
  proxy.listen(0, "127.0.0.1");
  await once(proxy, "listening");
  const client = createRedis({ host: "127.0.0.1", port: proxy.address().port });
  t.after(() => {
    client.disconnect();
    proxy.close();
  });
  const index = createGeo(client, f.settings);
  assert.deepEqual(await f.batch("offline", index), ["search-failed"]);
  assert.deepEqual(
    await f.rows("SELECT status,last_error_code FROM dispatch_jobs"),
    [{ status: "pending", last_error_code: "SEARCH_FAILED" }],
  );
  await f.redis.del(...f.geo.keys);
  offline = false;
  await until(async () => {
    try {
      await repairLocations(f.pool, index);
      return true;
    } catch {
      return false;
    }
  });
  await f.due();
  assert.deepEqual(await f.batch("online", index), ["offered"]);
  assert.equal(
    (await f.rows("SELECT order_id FROM rider_offers"))[0].order_id,
    id,
  );
});

async function contend(f, count) {
  const ids = await Promise.all(Array.from({ length: count }, () => f.ready()));
  assert.equal(new Set(ids).size, count);
}

async function fill(f, expected) {
  for (let attempt = 0; attempt < 30; attempt++) {
    // Advance retry schedules without changing active offer deadlines.
    await f.rows(`UPDATE dispatch_jobs j SET run_at=clock_timestamp() WHERE status='pending'
      AND NOT EXISTS(SELECT 1 FROM rider_offers o WHERE o.order_id=j.order_id AND o.status='open')`);
    await Promise.all(["one", "two", "three"].map((worker) => f.batch(worker)));
    await audit(f);
    const lists = await Promise.all(
      f.actors.riders.map(async (rider) => ({
        rider,
        offers: await pending(f, rider),
      })),
    );
    const accepting = lists.flatMap(({ rider, offers }) =>
      offers.map((offer) => [rider, offer.offer_id]),
    );
    if (accepting.length) {
      f.barrier(accepting.length);
      await Promise.all(
        accepting.map(([rider, id]) => expectCode(f.accept(rider, id), 200)),
      );
    }
    if ((await audit(f)) === expected) return;
  }
  assert.fail("insufficient assignments after bounded attempts");
}

async function deliver(f, id, rider) {
  await expectCode(f.change(id, "PICKED_UP", rider), 200);
  await expectCode(f.change(id, "DELIVERED", rider), 200);
}

test("capacity two under eight competing orders, no extra reservations and slot reuse after delivery", async (t) => {
  const f = await dispatchFixture(t, { riders: 1 });
  await contend(f, 8);
  await fill(f, 2);
  const rows = await f.rows(
    "SELECT slot,order_id FROM rider_assignments ORDER BY slot",
  );
  assert.deepEqual(
    rows.map((r) => r.slot),
    [1, 2],
  );
  await f.due();
  assert.ok((await f.batch()).every((state) => state === "waiting"));
  assert.equal(
    (await f.rows("SELECT id FROM dispatch_jobs WHERE status='pending'"))
      .length,
    6,
  );
  await deliver(f, rows[0].order_id, f.actors.riders[0]);
  await fill(f, 2);
  assert.equal(
    (await f.rows("SELECT id FROM rider_assignments WHERE slot=1")).length,
    2,
  );
});

test("10 riders, 30 READY orders and 3 worker loops fill 20 slots, then progress all 10 waiting orders", async (t) => {
  const f = await dispatchFixture(t, { riders: 10 });
  await contend(f, 30);
  await fill(f, 20);
  const live = await f.rows(
    "SELECT order_id,rider_id FROM rider_assignments WHERE released_at IS NULL",
  );
  assert.equal(live.length, 20);
  assert.equal(
    (await f.rows("SELECT id FROM dispatch_jobs WHERE status='pending'"))
      .length,
    10,
  );
  assert.deepEqual(
    await f.rows("SELECT id FROM rider_offers WHERE status='open'"),
    [],
  );
  const riders = new Map(f.actors.riders.map((r) => [r.id, r]));
  await Promise.all(
    live
      .slice(0, 10)
      .map((row) => deliver(f, row.order_id, riders.get(row.rider_id))),
  );
  assert.equal(await audit(f), 10);
  await fill(f, 20);
  assert.equal(
    (await f.rows("SELECT DISTINCT order_id FROM rider_assignments")).length,
    30,
  );
  assert.equal(
    (await f.rows("SELECT id FROM dispatch_jobs WHERE status='completed'"))
      .length,
    30,
  );
  assert.equal(
    (
      await f.rows(`SELECT 1 FROM rider_assignments a JOIN rider_assignments b ON a.id<b.id
   AND (a.order_id=b.order_id OR (a.rider_id=b.rider_id AND a.slot=b.slot))
   WHERE tstzrange(a.assigned_at,a.released_at) && tstzrange(b.assigned_at,b.released_at)`)
    ).length,
    0,
  );
});

test("a rediscovered candidate that becomes unavailable before insertion cannot get an offer", async (t) => {
  const f = await dispatchFixture(t, { riders: 1 });
  const id = await f.ready();
  const [job] = await claim(f.pool, "revalidate", f.settings);
  const hold = await f.pool.connect();
  try {
    await hold.query("BEGIN");
    await hold.query("UPDATE riders SET available=false");
    const pending = processJob(f.pool, f.geo, f.settings, job);
    await until(
      async () =>
        (
          await hold.query(
            "SELECT 1 FROM pg_locks WHERE NOT granted AND pg_backend_pid()=ANY(pg_blocking_pids(pid))",
          )
        ).rowCount,
    );
    await hold.query("COMMIT");
    assert.equal(await pending, "retry");
    assert.deepEqual(
      await f.rows("SELECT id FROM rider_offers WHERE order_id=$1", id),
      [],
    );
    assert.deepEqual(await f.rows("SELECT status FROM dispatch_jobs"), [
      { status: "pending" },
    ]);
  } finally {
    await hold.query("ROLLBACK");
    hold.release();
  }
});

test("no supply never abandons a READY order and a lone expired rider can enter a later round", async (t) => {
  const f = await dispatchFixture(t, { riders: 1, capacity: 1 });
  const { id, offer, rider } = await assignable(f);
  await f.expire(offer);
  assert.deepEqual(await f.batch(), ["waiting"]);
  const [job] = await f.rows(
    "SELECT status,dispatch_round,attempts FROM dispatch_jobs WHERE order_id=$1",
    id,
  );
  assert.deepEqual(job, { status: "pending", dispatch_round: 2, attempts: 2 });
  await f.due();
  assert.deepEqual(await f.batch(), ["offered"]);
  const [next] = await pending(f, rider);
  assert.notEqual(next.offer_id, offer);
  assert.equal(next.order_id, id);
});

test(
  "overlapping retries from creation to release preserve history through slot reuse",
  { timeout: 20000 },
  async (t) => {
    const f = await dispatchFixture(t, { riders: 1, capacity: 1 });
    const [rider] = f.actors.riders;
    async function burst(action, status = 200) {
      f.barrier(12);
      const replies = await Promise.all(Array.from({ length: 12 }, action));
      assert.ok(replies.every((r) => [status, 409].includes(r.code)));
      return replies.filter((r) => r.code === status).map((r) => r.data);
    }
    for (let round = 0; round < 2; round++) {
      const key = randomUUID();
      const created = await burst(
        () =>
          f.call("orders", {
            actor: f.customer,
            headers: { "Idempotency-Key": key },
            body: { total: 500, restaurant_id: f.restaurant.id },
          }),
        201,
      );
      assert.equal(created.length, 12);
      const [{ id }] = created;
      assert.ok(created.every((o) => o.id === id));
      const payment = signed(f, paymentEvent(id));
      assert.equal(
        (await burst(() => f.call("payments/webhook", payment))).length,
        1,
      );
      await expectCode(f.change(id, "ACCEPTED"), 200);
      assert.equal((await burst(() => f.change(id, "READY"))).length, 1);
      const [offer] = await Promise.all([f.batch(), f.batch(), f.batch()]).then(
        (b) => b.flat(),
      );
      assert.equal(offer, "offered");
      const [{ offer_id }] = await pending(f, rider);
      const wins = await burst(() => f.accept(rider, offer_id));
      assert.equal(wins.length, 12);
      assert.equal(new Set(wins.map((w) => w.assignment_id)).size, 1);
      await expectCode(f.change(id, "PICKED_UP", rider), 200);
      assert.equal(
        (await burst(() => f.change(id, "DELIVERED", rider))).length,
        1,
      );
      const result = await historyAudit(f.pool);
      assert.equal(result.peak, 1);
      assert.ok(result.ok, JSON.stringify(result));
    }
    assert.equal(
      (
        await f.rows(
          "SELECT id FROM rider_assignments WHERE slot=1 AND released_at IS NOT NULL",
        )
      ).length,
      2,
    );
    // Negative control in this disposable schema. Make the two already
    // released intervals overlap without changing current occupancy.
    await f.rows(
      "UPDATE rider_assignments SET released_at=statement_timestamp()",
    );
    const invalid = await historyAudit(f.pool);
    assert.equal(invalid.ok, false);
    assert.equal(invalid.violations.overlapping_slots, 1);
    assert.ok(invalid.violations.capacity_violations > 0);
    assert.equal(invalid.violations.duplicate_active, 0);
  },
);

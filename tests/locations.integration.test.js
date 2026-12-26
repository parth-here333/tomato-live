import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { dispatchFixture } from "./dispatch-fixture.js";
import { expectCode } from "./order-fixture.js";
import { createTokens } from "../src/modules/auth/tokens.js";
import { positionFields, repairLocations } from "../src/modules/riders/geo.js";
import { candidates } from "../src/modules/dispatch/candidates.js";

test("rider location requires identity, valid geographic coordinates and monotonic timestamps", async (t) => {
  const f = await dispatchFixture(t);
  const [r, s] = f.actors.riders;
  const point = { lat: 23.0225, lng: 72.5714 };
  await expectCode(f.location(r, point, null), 401);
  await expectCode(f.location(r, point, s), 403);
  await expectCode(f.location(r, point, f.customer), 403);
  const id = randomUUID();
  await expectCode(
    f.location(
      { id, token: await createTokens(f.config.jwt).issue(id, "rider") },
      point,
    ),
    404,
  );
  for (const body of [
    { lat: -91, lng: 0 },
    { lat: 0, lng: 181 },
    { lat: "0", lng: 0 },
    { lat: 1 },
    { lat: 0, lng: 0, timestamp: "2026-12-25T00:00:00+20:00" },
  ]) {
    await expectCode(f.location(r, body), 400);
  }
  await expectCode(f.location(r, point), 200);
  const [[lng, lat]] = await f.redis.geopos(f.geo.keys[0], r.id);
  assert.ok(
    Math.abs(lng - point.lng) < 0.00001 && Math.abs(lat - point.lat) < 0.00001,
  );
  const future = new Date(Date.now() + 60000).toISOString();
  await expectCode(f.location(r, { ...point, timestamp: future }), 409);
  const [old] = await f.rows(
    "SELECT " + positionFields + " FROM riders WHERE id=$1",
    r.id,
  );
  const latest = {
    lat: 24,
    lng: 74,
    timestamp: new Date(Date.now() + 1000).toISOString(),
  };
  await expectCode(f.location(r, latest), 200);
  await expectCode(
    f.location(r, {
      ...point,
      timestamp: new Date(Date.now() - 1000).toISOString(),
    }),
    409,
  );
  await f.geo.project([old]);
  const [[x, y]] = await f.redis.geopos(f.geo.keys[0], r.id);
  assert.ok(Math.abs(x - 74) < 0.00001 && Math.abs(y - 24) < 0.00001);
  assert.deepEqual(
    await f.rows("SELECT lat,lng FROM riders WHERE id=$1", r.id),
    [{ lat: 24, lng: 74 }],
  );
});

test("freshness boundary, stale GEO defense, cleanup, reconnect, exact distance and deterministic ties", async (t) => {
  const f = await dispatchFixture(t);
  const [a, b] = f.actors.riders;
  const id = await f.ready();
  const [order] = await f.rows("SELECT * FROM orders WHERE id=$1", id);
  const find = () => candidates(f.pool, f.geo, order, 5, 1);
  assert.equal((await find()).length, 2);
  const point = f.pickup;
  await expectCode(f.location(a, point), 200);
  await expectCode(f.location(b, { ...point, lat: point.lat + 0.01 }), 200);
  assert.deepEqual(await find(), [a.id, b.id]);
  await expectCode(f.location(b, point), 200);
  assert.deepEqual(await find(), [a.id, b.id].sort());
  const [limit] = await f.rows(
    "SELECT rider_fresh(now()-interval '60 seconds',now()) AS offline, rider_fresh(now()-interval '59.999 seconds',now()) AS online",
  );
  assert.deepEqual(limit, { offline: false, online: true });
  await f.rows(
    "UPDATE riders SET last_seen_at=now()-interval '60 seconds' WHERE id=$1",
    a.id,
  );
  await f.rows("UPDATE riders SET lat=lat+1 WHERE id=$1", b.id);
  assert.deepEqual(await find(), []);
  await f.redis.zadd(f.geo.keys[1], 0, a.id);
  await f.geo.cleanup(f.pool);
  assert.equal(await f.redis.zscore(f.geo.keys[0], a.id), null);
  await expectCode(f.location(a, point), 200);
  assert.deepEqual(await find(), [a.id]);
  await f.redis.zrem(f.geo.keys[0], a.id);
  assert.deepEqual(await find(), []);
  await repairLocations(f.pool, f.geo);
  assert.deepEqual(await find(), [a.id]);
  await f.batch();
  assert.equal((await f.offers(a)).data.offers.length, 1);
});

test("nearest eligible search expands beyond 32 disabled or offline riders and excludes distant riders", async (t) => {
  const f = await dispatchFixture(t, { riders: 35 });
  const all = f.actors.riders;
  const last = all[34];
  await f.rows("UPDATE riders SET active=false WHERE id<>$1", last.id);
  await expectCode(
    f.location(last, { lat: f.pickup.lat + 0.025, lng: f.pickup.lng }),
    200,
  );
  await f.ready();
  assert.deepEqual(await f.batch(), ["offered"]);
  assert.equal((await f.offers(last)).data.offers.length, 1);
  await expectCode(
    f.location(last, { lat: f.pickup.lat + 1, lng: f.pickup.lng }),
    200,
  );
  await f.ready();
  assert.deepEqual(await f.batch(), ["waiting"]);
});

test("overlapping timestamped pings keep the newest position in PostgreSQL and Redis", async (t) => {
  const f = await dispatchFixture(t, { riders: 1 });
  const rider = f.actors.riders[0];
  const samples = Array.from({ length: 10 }, (_, i) => ({
    lat: 12 + i,
    lng: 70 + i,
    timestamp: new Date(Date.now() - 1000 + i * 50).toISOString(),
  }));
  f.barrier(10);
  const results = await Promise.all(
    samples.map((sample) => f.location(rider, sample)),
  );
  assert.ok(results.every((result) => [200, 409].includes(result.code)));
  assert.equal(results.at(-1).code, 200);
  assert.deepEqual(await f.rows("SELECT lat,lng FROM riders"), [
    { lat: 21, lng: 79 },
  ]);
  const [[lng, lat]] = await f.redis.geopos(f.geo.keys[0], rider.id);
  assert.ok(Math.abs(lng - 79) < 0.00001 && Math.abs(lat - 21) < 0.00001);
});

test(
  "two waves of 100 five-second rider pings retain one current position per rider",
  { timeout: 20000 },
  async (t) => {
    const f = await dispatchFixture(t, { riders: 100 });
    for (const wave of [1, 2]) {
      if (wave === 2)
        await new Promise((resolve) => globalThis.setTimeout(resolve, 5000));
      const start = Date.now();
      await Promise.all(
        f.actors.riders.map((r, i) =>
          expectCode(
            f.location(r, { lat: 23 + i / 10000, lng: 72 + wave / 1000 }),
            200,
          ),
        ),
      );
      t.diagnostic(
        `100 concurrent HTTP pings completed in ${Date.now() - start} ms`,
      );
    }
    assert.deepEqual(
      await f.rows(
        "SELECT count(*)::int AS count FROM riders WHERE location_version=3 AND lng=72.002",
      ),
      [{ count: 100 }],
    );
    assert.equal(await f.redis.zcard(f.geo.keys[0]), 100);
    assert.equal(await f.redis.zcard(f.geo.keys[1]), 100);
  },
);

test("failed GEO writes leave PostgreSQL recoverable and failed PostgreSQL writes never reach Redis", async (t) => {
  const f = await dispatchFixture(t, { riders: 1 });
  const rider = f.actors.riders[0];
  const key = f.geo.keys[0];
  // Only corrupt this fixture's unique key to provoke a real Redis WRONGTYPE.
  await f.redis.del(key);
  await f.redis.set(key, "fault");
  const log = t.mock.method(console, "error", () => {});
  await expectCode(f.location(rider, { lat: 11, lng: 22 }), 200);
  assert.ok(
    log.mock.calls.some((c) =>
      c.arguments[0].includes("geo_projection_deferred"),
    ),
  );
  assert.deepEqual(await f.rows("SELECT lat,lng FROM riders"), [
    { lat: 11, lng: 22 },
  ]);
  await f.redis.del(key);
  await repairLocations(f.pool, f.geo);
  const before = await f.redis.geopos(key, rider.id);
  assert.ok(Math.abs(before[0][0] - 22) < 0.00001);
  await f.rows(
    "ALTER TABLE riders ADD CONSTRAINT simulate_failure CHECK (lat<>12)",
  );
  await expectCode(f.location(rider, { lat: 12, lng: 24 }), 500);
  assert.deepEqual(await f.redis.geopos(key, rider.id), before);
  assert.deepEqual(await f.rows("SELECT lat,lng FROM riders"), [
    { lat: 11, lng: 22 },
  ]);
});

test("repair preserves all riders sharing a receipt time across page boundaries", async (t) => {
  const f = await dispatchFixture(t, { riders: 257 });
  await f.redis.del(...f.geo.keys);
  await repairLocations(f.pool, f.geo);
  assert.equal(await f.redis.zcard(f.geo.keys[0]), 257);
  assert.equal(await f.redis.zcard(f.geo.keys[1]), 257);
  assert.equal(await f.redis.hlen(f.geo.keys[2]), 257);
});

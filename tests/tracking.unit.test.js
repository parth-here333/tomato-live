import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { meters, movement, estimate } from "../src/modules/tracking/eta.js";
import { stream } from "../src/modules/tracking/stream.js";
const config = {
  speed: 6,
  minSpeed: 2,
  maxSpeed: 20,
  factor: 1.25,
  pickup: 120,
};
const base = { lat: 0, lng: 0 };
const order = {
  ...base,
  rider_id: "r",
  fresh: true,
  status: "READY",
  pickup_lat: 0,
  pickup_lng: -0.01,
  delivery_lat: 0,
  delivery_lng: 0.01,
  observed_at: new Date(0),
};
test("Haversine handles zero, known distances, poles and date line", () => {
  assert.equal(meters(base, base), 0);
  assert.ok(Math.abs(meters(base, { lat: 1, lng: 0 }) - 111195) < 1);
  assert.ok(meters({ lat: 90, lng: -180 }, { lat: -90, lng: 180 }) > 20000000);
  assert.ok(meters({ lat: 0, lng: 179.999 }, { lat: 0, lng: -179.999 }) < 223);
  assert.equal(meters(base, { lat: 91, lng: 0 }), null);
});
test("ETA includes both legs and handling before pickup and follows remaining distance afterwards", () => {
  const eta = (opts) => estimate({ ...order, ...opts }, null, config);
  const ready = eta({});
  assert.equal(ready.distance_remaining_m, 4170);
  assert.equal(ready.eta_seconds, 815);
  const picked = eta({ status: "PICKED_UP" });
  assert.equal(picked.eta_seconds, 232);
  assert.ok(
    eta({ status: "PICKED_UP", lng: 0.005 }).eta_seconds < picked.eta_seconds,
  );
  assert.ok(
    eta({ status: "PICKED_UP", lng: -0.005 }).eta_seconds > picked.eta_seconds,
  );
  for (const opts of [
    { fresh: false },
    { rider_id: null },
    { lat: null },
    { delivery_lng: null },
    { pickup_lat: null },
    { status: "CANCELLED" },
  ])
    assert.equal(eta(opts).eta_seconds, null);
  assert.equal(eta({ status: "DELIVERED", rider_id: null }).eta_seconds, 0);
});
test("speed uses EMA and guards jitter, time reversal, teleports, gaps and stationary samples", () => {
  const start = movement(null, base, 1000, config);
  for (const t of [0, 1000, 1100])
    assert.equal(movement(start, { lat: 1, lng: 1 }, t, config), start);
  const move = (lng, t) => movement(start, { lat: 0, lng }, t, config);
  assert.equal(move(1, 6000).speed, 6);
  assert.equal(move(0.00001, 6000).speed, 6);
  assert.ok(Math.abs(move(0.00045, 6000).speed - 7.2) < 0.01);
  assert.equal(move(0.001, 61000).speed, 6);
  assert.equal(estimate(order, move(0, 21000), config).eta_seconds, null);
});
test("blocked SSE retains only latest state and removes drain listener on close", () => {
  const writes = [];
  const res = Object.assign(new EventEmitter(), {
    set() {},
    flushHeaders() {},
    write(frame) {
      writes.push(frame);
      return false;
    },
    end() {},
  });
  let count = 0;
  const client = stream(res, Date.now() + 60000, () => count++);
  for (let i = 0; i < 10000; i++) client.write(i);
  client.heartbeat();
  assert.deepEqual(writes, [0]);
  assert.equal(res.listenerCount("drain"), 1);
  res.emit("drain");
  assert.deepEqual(writes, [0, 9999]);
  res.emit("close");
  assert.equal(count, 1);
  assert.equal(res.listenerCount("drain"), 0);
});

test("token deadline ends a subscription and cancels further writes", (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1000 });
  let ends = 0,
    removed = 0;
  const res = Object.assign(new EventEmitter(), {
    set() {},
    flushHeaders() {},
    write() {
      assert.fail("expired write");
    },
    end() {
      ends++;
    },
  });
  const client = stream(res, 2000, () => removed++);
  t.mock.timers.tick(1000);
  client.write("late");
  assert.equal(removed, 1);
  assert.equal(ends, 1);
  assert.equal(res.listenerCount("close"), 0);
});

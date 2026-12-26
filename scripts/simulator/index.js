import { setTimeout as sleep } from "node:timers/promises";
import {
  cpus,
  totalmem,
  release,
  platform,
  availableParallelism,
} from "node:os";
import { writeFile, mkdir } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { signed, paymentEvent } from "../../tests/order-fixture.js";
import { meters } from "../../src/modules/tracking/eta.js";
import { state, audit, waits } from "./audit.js";
import { local, random } from "./local.js";
import { metrics, now, round } from "./metrics.js";
import { tracking } from "./tracking.js";

const mode = process.argv[2];
const presets = {
  smoke: [8, 5, 2, 4, 2],
  simulate: [200, 100, 10, 40, 10],
  benchmark: [300, 100, 10, 120, 15],
  saturation: [300, 100, 10, 20, 5],
};
const [orders, riders, restaurants, seconds, subscribers] = presets[mode];
const options = {
  orders,
  riders,
  restaurants,
  seconds,
  subscribers,
  capacity: 2,
  interval: 5000,
  offerPoll: 1500,
  workers: 2,
  concurrency: 4,
  batch: 8,
  poll: 250,
  seed: 42,
  speed: 12,
  acceleration: 6,
  drain: 120,
};
for (const arg of process.argv.slice(3)) {
  const [, key, value] = /^--(\w+)=(\d+)$/.exec(arg) ?? [];
  if (
    !Object.hasOwn(options, key) ||
    !Number.isSafeInteger(+value) ||
    +value < 1 ||
    +value > 100000
  )
    throw Error("Invalid simulator argument");
  if (
    mode === "benchmark" &&
    ["orders", "riders", "seconds", "capacity", "interval"].includes(key)
  )
    throw Error("Fixed benchmark workload");
  options[key] = +value;
}
if (
  options.orders > 1000 ||
  options.riders > 500 ||
  options.restaurants > 100 ||
  options.workers > 8 ||
  options.subscribers > 100 ||
  options.capacity > 10 ||
  options.interval < 1000 ||
  options.offerPoll < 250 ||
  options.speed > 20 ||
  options.acceleration > 20 ||
  options.seconds > 600 ||
  options.drain > 600
)
  throw Error("Workload outside local bounds");
const cleanup = [];
async function run() {
  const { base, config, pool, versions } = await local(options, cleanup);
  const { record, call, report } = metrics(base);
  const streams = tracking(call, record);
  cleanup.unshift(streams.abort);
  const rng = random(options.seed + 1);
  const center = { lat: 23.0225, lng: 72.5714 };
  const actors = await call("actors", "eval/actors", null, {
    riders: options.riders,
    customers: options.orders,
    restaurants: options.restaurants,
    near: center,
    rider_capacity: options.capacity,
  });
  if (
    actors.riders.length !== options.riders ||
    actors.riders.some((r) => r.capacity !== options.capacity) ||
    actors.customers.length !== options.orders ||
    actors.restaurants.length !== options.restaurants
  )
    throw Error("actor mismatch");
  // The actor API intentionally omits coordinates. Read initial geography only.
  const positions = new Map(
    (
      await pool.query(
        "SELECT id,lat,lng FROM riders UNION ALL SELECT id,lat,lng FROM restaurants",
      )
    ).rows.map(({ id, lat, lng }) => [id, { lat, lng }]),
  );
  const plans = actors.customers.map((customer, i) => {
    const restaurant =
      actors.restaurants[Math.floor(rng() * options.restaurants)];
    return {
      customer,
      restaurant,
      pickup: positions.get(restaurant.id),
      delivery: {
        lat: center.lat + (rng() - 0.5) * 0.015,
        lng: center.lng + (rng() - 0.5) * 0.015,
      },
      watch: (i * options.subscribers) % options.orders < options.subscribers,
    };
  });
  const byId = new Map(),
    failed = new Set(),
    problems = {};
  let submitted = 0,
    delivered = 0,
    stop = false,
    hold = mode === "saturation",
    saturated;
  const change = (o, status, actor) =>
    call("status", "orders/" + o.id + "/status", actor, { status });
  async function submit(o) {
    submitted++;
    const order = await call(
      "create",
      "orders",
      o.customer,
      { restaurant_id: o.restaurant.id, total: 500, delivery: o.delivery },
      { "Idempotency-Key": randomUUID() },
    );
    o.id = order.id;
    byId.set(o.id, o);
    if (o.watch) await streams.open(o);
    const payment = signed({ config }, paymentEvent(o.id));
    await call(
      "payment",
      "payments/webhook",
      null,
      payment.body,
      payment.headers,
    );
    await change(o, "ACCEPTED", o.restaurant);
    await change(o, "READY", o.restaurant);
  }
  function fault(type, order) {
    problems[type] = (problems[type] ?? 0) + 1;
    if (order) failed.add(order);
  }
  const fleet = actors.riders.map((actor, i) => ({
    actor,
    point: positions.get(actor.id),
    active: [],
    angle: rng() * Math.PI * 2,
    i,
    pings: 0,
  }));
  async function poll(r) {
    if (r.active.length >= r.actor.capacity) return;
    const { offers } = await call(
      "offers",
      "riders/" + r.actor.id + "/offers",
      r.actor,
    );
    for (const offer of offers) {
      const o = byId.get(offer.order_id);
      if (!o || o.accepted || r.active.length >= r.actor.capacity)
        throw Error("unexpected offer");
      await call(
        "accept",
        "riders/" + r.actor.id + "/offers/" + offer.offer_id + "/accept",
        r.actor,
        {},
      );
      o.accepted = now();
      r.active.push(o);
    }
  }
  async function move(r) {
    const start = now(),
      active = r.active.slice(),
      o = active[0];
    const dt = Math.max(0, (start - Math.max(r.last, o?.accepted ?? 0)) / 1000);
    if (o && !hold) {
      const target = o.picked ? o.delivery : o.pickup;
      const distance = meters(r.point, target);
      const ratio = distance
        ? Math.min(1, (options.speed * options.acceleration * dt) / distance)
        : 1;
      r.point =
        ratio === 1
          ? target
          : {
              lat: r.point.lat + (target.lat - r.point.lat) * ratio,
              lng: r.point.lng + (target.lng - r.point.lng) * ratio,
            };
    } else {
      r.angle += 0.38;
      r.point = {
        lat: r.point.lat + Math.sin(r.angle) * dt * 0.000012,
        lng: r.point.lng + Math.cos(r.angle) * dt * 0.000012,
      };
    }
    const ping = await call(
      "location",
      "riders/" + r.actor.id + "/location",
      r.actor,
      r.point,
    );
    r.pings++;
    streams.ping(active, r.point, start, ping.received_at);
    if (r.pings > 1) record("pingInterval", start - r.last);
    r.last = start;
    if (!o || hold) return;
    if (!o.picked && r.point === o.pickup) {
      await change(o, "PICKED_UP", r.actor);
      o.picked = true;
    } else if (o.picked && r.point === o.delivery) {
      await change(o, "DELIVERED", r.actor);
      r.active.shift();
      delivered++;
    }
  }
  const started = new Date().toISOString();
  const start = now(),
    end = start + options.seconds * 1000,
    deadline = end + options.drain * 1000;
  const controller = new globalThis.AbortController();
  async function periodic(r, interval, action) {
    let due = start + (interval * (r.i + 0.5)) / fleet.length;
    while (!stop && now() < deadline) {
      await sleep(Math.max(0, due - now()), null, {
        signal: controller.signal,
      }).catch(() => {});
      if (stop) break;
      try {
        await action(r);
      } catch {
        fault(action.name, r.active[0]);
      }
      due += interval;
      if (due < now()) due = now() + interval;
    }
  }
  const loops = fleet.flatMap((r) => {
    r.last = start;
    return [
      periodic(r, options.interval, move),
      periodic(r, options.offerPoll, poll),
    ];
  });
  const arrivals = [];
  let window, snapshotMs, first, last, atCutoff;
  try {
    for (const [i, o] of plans.entries()) {
      const due = start + (i * options.seconds * 1000) / options.orders;
      while (now() < due) await sleep(Math.max(0, due - now()));
      last = now();
      first ??= last;
      record("arrivalDrift", last - due);
      arrivals.push(submit(o).catch(() => fault("lifecycle", o)));
    }
    while (now() < end) await sleep(Math.max(0, end - now()));
    snapshotMs = now() - start;
    atCutoff = submitted;
    window = {
      locationWrites: fleet.reduce((sum, r) => sum + r.pings, 0),
      minimumRiderPings: Math.min(...fleet.map((r) => r.pings)),
      ...(await state(pool)),
    };
    console.log("Window", window);
    await Promise.all(arrivals);
    while (now() < deadline && delivered < options.orders) {
      if (hold) {
        const snapshot = await state(pool);
        if (
          snapshot.active === options.capacity * options.riders &&
          snapshot.ready === options.orders
        ) {
          saturated = {
            ...snapshot,
            elapsedMs: round(now() - start),
            audit: await audit(pool),
          };
          console.log("Saturation", saturated);
          hold = false;
        }
      }
      await sleep(100);
    }
  } finally {
    stop = true;
    controller.abort();
    await Promise.all(loops);
  }
  const elapsed = now() - start;
  const trackingResult = await streams.finish();
  const final = await state(pool),
    checks = await audit(pool);
  for (const row of await waits(pool)) {
    for (const [key, name] of [
      ["offer", "readyToOffer"],
      ["assignment", "readyToAssignment"],
    ]) {
      if (row[key] !== null) {
        record(name, +row[key]);
        record(name + (row.full ? "Full" : "BelowCapacity"), +row[key]);
      }
    }
  }
  const http = report();
  const ok =
    checks.ok &&
    final.delivered === options.orders &&
    final.created === options.orders &&
    !final.live_jobs &&
    !final.active &&
    !http.failed &&
    !Object.keys(problems).length &&
    !trackingResult.failed &&
    !trackingResult.missing &&
    trackingResult.closed === Math.min(options.orders, options.subscribers) &&
    last < end &&
    (mode !== "benchmark" ||
      (window.minimumRiderPings >= 24 && window.created === 300)) &&
    !hold &&
    (mode !== "saturation" ||
      (saturated?.audit.ok &&
        saturated.waiting ===
          options.orders - options.riders * options.capacity));
  const result = {
    mode,
    ok,
    started,
    options,
    versions,
    host: {
      cpu: cpus()[0].model,
      cores: availableParallelism(),
      memoryBytes: totalmem(),
      os: platform() + " " + release(),
    },
    limits: config.limits,
    submitted,
    failedOrders: failed.size,
    problems,
    firstStartMs: round(first - start),
    lastStartMs: round(last - start),
    arrivalSpanMs: round(last - first),
    windowMs: round(snapshotMs),
    drainMs: round(elapsed - snapshotMs),
    elapsedMs: round(elapsed),
    arrivalRate: round((atCutoff * 1000) / snapshotMs),
    createdPerSecond: round((window.created * 1000) / snapshotMs),
    writesPerSecond: round(((http.ms.location?.count ?? 0) * 1000) / elapsed),
    minimumRiderPings: Math.min(...fleet.map((r) => r.pings)),
    window: { submitted: atCutoff, ...window },
    saturated,
    final,
    tracking: trackingResult,
    audit: checks,
    http,
  };
  await mkdir("benchmarks/results", { recursive: true });
  const file = "benchmarks/results/" + mode + "-" + Date.now() + ".json";
  await writeFile(file, JSON.stringify(result, null, 2) + "\n", { flag: "wx" });
  console.log(file, {
    ok,
    elapsed: result.elapsedMs,
    final,
    tracking: trackingResult,
    problems,
    checks,
    http: http.status,
  });
  if (!ok) process.exitCode = 1;
}
try {
  await run();
} finally {
  for (const close of cleanup) await close();
}

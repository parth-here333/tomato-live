import {
  s,
  setup,
  actor,
  create,
  pay,
  change,
  accept,
  offers,
  refresh,
  now,
  short,
  name,
  follow,
  go,
  ping,
  update,
} from "./session.ts";
import {
  api,
  publicDemo,
  Failure,
  pickup,
  destination,
  seconds,
  type Order,
  type Offer,
} from "./api.ts";
import { distance, center } from "./catalog.ts";
export const cases = [
  "Complete food delivery",
  "Offer expiration",
  "Capacity saturation",
  "Rider offline",
  "Concurrent order creation",
  "Payment replay",
  "Rate limiting",
];
export const sim = {
  index: 0,
  fleet: 2,
  count: 5,
  paused: false,
  stop: false,
  running: false,
  steps: [] as string[],
  current: "",
  error: "",
  order: "",
  offer: null as Offer | null,
};
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
function note(text: string) {
  sim.steps.push(text);
  update();
}
async function checkpoint() {
  while (sim.paused && !sim.stop) await sleep(200);
  if (sim.stop) throw Error("Automation stopped. Committed data is preserved.");
}
async function wait(label: string, predicate: () => boolean, timeout = 90000) {
  sim.current = label;
  update();
  for (let i = 0; i < timeout / 800; i++) {
    await checkpoint();
    await refresh();
    if (predicate()) return;
    await sleep(800);
  }
  throw Error(
    "Timed out · " +
      label +
      ". Check worker, rider freshness and competing fleets.",
  );
}
async function rejected(task: () => Promise<unknown>, code: string) {
  try {
    await task();
  } catch (e) {
    if (e instanceof Failure && e.code === code) {
      note("HTTP " + e.status + " · " + e.code);
      return;
    }
    throw e;
  }
  throw Error("Unexpected success · expected " + code);
}
const find = (o: Order) => s.data!.orders.find((x) => x.id === o.id)!;
async function ready() {
  await checkpoint();
  const o = await create(
    actor("restaurants").id,
    32900,
    s.data!.customers[0],
    crypto.randomUUID(),
    { 0: 1 },
  );
  sim.order = o.id;
  note("Order created · " + short(o.id));
  await checkpoint();
  if ((await pay(o)).outcome !== "confirmed")
    throw Error("Payment not confirmed");
  note("Simulated payment confirmed");
  if (sim.index === 5) {
    await checkpoint();
    await rejected(() => pay(o), "EVENT_REPLAY");
    return o;
  }
  await checkpoint();
  await change(o, "ACCEPTED", "restaurants");
  note("Restaurant accepted");
  await checkpoint();
  await change(o, "READY", "restaurants");
  note("READY · " + short(o.id));
  return o;
}
async function reserve(o: Order, expired?: Offer) {
  const live = () =>
    s.data!.offers.find(
      (f) =>
        f.order_id === o.id &&
        f.status === "open" &&
        seconds(f.expires_at, now()) > 0 &&
        f.rider_id !== expired?.rider_id,
    );
  await wait("Waiting for worker offer", () => !!live());
  const f = live()!;
  sim.offer = f;
  const feed = await offers(f.rider_id);
  if (!feed.offers.some((x) => x.offer_id === f.id))
    throw Error("Offer no longer eligible");
  note("Worker offer · " + name("riders", f.rider_id));
  if (sim.index === 1 && !expired) {
    await wait(
      "Waiting for natural expiry",
      () => !seconds(f.expires_at, now()),
    );
    await rejected(() => accept(f), "OFFER_UNAVAILABLE");
    await reserve(o, f);
    return;
  }
  await checkpoint();
  await accept(f);
  await wait("Confirming assignment", () => find(o).rider_id === f.rider_id);
  s.selected.riders = s.actors!.riders.findIndex((r) => r.id === f.rider_id);
  note("Assignment confirmed · " + name("riders", f.rider_id));
}
async function finish(original: Order, animate = false) {
  const o = find(original),
    id = o.rider_id!;
  for (const step of ["PICKED_UP", "DELIVERED"]) {
    await checkpoint();
    if (animate) {
      const target = step === "PICKED_UP" ? pickup(o) : destination(o);
      const r = () => s.data!.riders.find((r) => r.id === id)!;
      const last = r().last_seen_at;
      go(id, target);
      await wait(
        step === "PICKED_UP" ? "Moving to restaurant" : "Moving to customer",
        () => distance(r(), target) < 2 && last !== r().last_seen_at,
        180000,
      );
      note(
        "GPS arrival · " + (step === "PICKED_UP" ? "pickup" : "destination"),
      );
    }
    await checkpoint();
    await change(o, step, "riders");
    note(step + " · " + short(o.id));
  }
  await wait(
    "Checking capacity",
    () =>
      find(o).status === "DELIVERED" &&
      s.data!.assignments.some((a) => a.order_id === o.id && a.released_at),
  );
  note("Assignment released · " + short(o.id));
}
let run = 0;
const seed = Math.floor(Math.random() * 24);
export async function scenario() {
  if ((publicDemo && sim.index !== 0) || sim.running || s.busy) return;
  const index = sim.index;
  Object.assign(sim, {
    running: true,
    stop: false,
    paused: false,
    error: "",
    current: "Initializing actors",
    steps: [],
    order: "",
    offer: null,
  });
  update();
  let close: (() => void) | undefined;
  try {
    const count =
      index === 2 ? sim.fleet : index === 1 ? 3 : index === 0 ? 4 : 1;
    // Separate active fleets geographically without resetting database or Redis.
    const sector = 1 + ((seed + run++ * 7) % 24);
    const near = {
      lat: center.lat + (Math.floor(sector / 5) - 2) * 0.08,
      lng: center.lng + ((sector % 5) - 2) * 0.08,
    };
    if (sector === 12) near.lat += 0.24;
    await setup(
      { riders: count, rider_capacity: 1, restaurants: 1, customers: 1 },
      near,
    );
    await checkpoint();
    s.running = true;
    note(
      publicDemo
        ? "Initialized 4 riders, 6 kitchens and 2 customers"
        : "Initialized " + count + " rider(s), one kitchen and one customer",
    );
    if (index === 3) {
      const id = actor("riders").id;
      await ping(id, s.data!.riders[0]);
      s.paused.add(id);
      note("GPS paused · " + name("riders", id));
      await wait(
        "Waiting for 60 s offline cutoff",
        () => !s.data!.riders[0].online,
      );
      note("Offline confirmed");
      s.paused.delete(id);
      await ping(id, s.data!.riders[0]);
      await wait("Checking recovery", () => s.data!.riders[0].online);
      note("Online again");
    } else if (index === 4) {
      const key = crypto.randomUUID();
      const results = await Promise.all(
        Array.from({ length: sim.count }, () =>
          create(actor("restaurants").id, 32900, s.data!.customers[0], key, {
            0: 1,
          }),
        ),
      );
      for (const o of results) note("Created response · " + o.id);
      await refresh();
      if (
        new Set(results.map((o) => o.id)).size !== 1 ||
        s.data!.orders.length !== 1
      )
        throw Error("Idempotency check failed");
      note("One persisted order verified");
    } else if (index === 6) {
      let limited = 0;
      for (let i = 0; i < 5; i++) {
        await checkpoint();
        try {
          await api("/api/demo/quota", actor("customers"));
          note("HTTP 200 · admitted");
        } catch (e) {
          if (!(e instanceof Failure) || e.status !== 429) throw e;
          limited++;
          note("HTTP 429 · Retry-After " + e.retry + "s");
        }
      }
      if (!limited) throw Error("No rate limit observed");
    } else if (index === 2) {
      const queue = [];
      for (let i = 0; i < count; i++) {
        const o = await ready();
        await reserve(o);
        queue.push(o);
      }
      const extra = await ready();
      await wait(
        "Checking full fleet",
        () =>
          s.data!.riders.every((r) => r.used === r.capacity) &&
          s.data!.jobs.some((j) => j.order_id === extra.id && j.attempts > 0) &&
          !find(extra).rider_id,
      );
      note("All slots full · extra order waiting");
      await finish(queue.shift()!);
      await reserve(extra);
      note("Released slot reused");
      for (const o of [...queue, extra]) await finish(o);
    } else {
      const order = await ready();
      if (index !== 5) {
        close = follow(order);
        await reserve(order);
        await wait("Checking live SSE", () => !!s.tracks[order.id]?.rider);
        note("Customer SSE received assignment");
        await finish(order, index === 0);
        await wait(
          "Checking terminal SSE",
          () => s.tracks[order.id]?.status === "DELIVERED",
        );
        note("Customer SSE received DELIVERED");
      }
    }
    await refresh();
    note("Scenario complete");
  } catch (e) {
    sim.error = (e as Error).message;
  } finally {
    close?.();
    sim.current = "";
    sim.running = false;
    sim.paused = false;
    sim.stop = false;
    s.running = false;
    s.targets.clear();
    update();
  }
}

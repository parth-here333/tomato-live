import {
  advance,
  brands,
  center,
  distance,
  type Point,
  type Cart,
} from "./catalog.ts";
import {
  api,
  publicDemo,
  logs,
  track,
  end,
  type Actors,
  type State,
  type Role,
  type Track,
  type Order,
  type Offer,
} from "./api.ts";
let revision = 0;
const listeners = new Set<() => void>();
export const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
};
export const version = () => revision;
export function update() {
  revision++;
  listeners.forEach((fn) => fn());
}
export const ids = (group: Role) => s.actors?.[group] ?? [];
export const actor = (group: Role, id?: string) => {
  const item = id
    ? ids(group).find((a) => a.id === id)
    : ids(group)[s.selected[group]];
  if (!item)
    throw Error("Actor outside this session. Check for other nearby fleets.");
  return item;
};
export const short = (id: string) => "#" + id.slice(0, 6).toUpperCase();
const names = {
  customers: [
    "Aanya",
    "Kabir",
    "Meera",
    "Ishaan",
    "Diya",
    "Vihaan",
    "Anika",
    "Dev",
    "Sara",
    "Aryan",
  ],
  restaurants: brands,
  riders: [
    "Rohan",
    "Priya",
    "Arjun",
    "Neha",
    "Kunal",
    "Vijay",
    "Aisha",
    "Aman",
    "Jay",
    "Pooja",
    "Dhruv",
    "Nisha",
    "Vivek",
    "Kiran",
    "Om",
    "Raj",
    "Riya",
    "Aakash",
    "Yash",
    "Ira",
  ],
};
export function name(group: Role, id: string) {
  const i = ids(group).findIndex((a) => a.id === id),
    list = names[group];
  return i < 0
    ? short(id)
    : list[i % list.length] +
        (i >= list.length ? " " + (1 + Math.floor(i / list.length)) : "");
}
export const defaults = {
  riders: 20,
  restaurants: 8,
  customers: 10,
  rider_capacity: 2,
};
type Chat = { text: string; time: number; source?: string };
function initial() {
  return {
    operator: "",
    actors: null as Actors | null,
    data: null as State | null,
    selected: { customers: 0, restaurants: 0, riders: 0 },
    running: false,
    paused: new Set<string>(),
    targets: new Map<string, Point>(),
    speed: 2,
    carts: {} as Record<
      string,
      { shop: string; items: Cart; key: string; place: number }
    >,
    items: {} as Record<string, Cart>,
    chats: {} as Record<string, Chat[]>,
    tracks: {} as Record<string, Track>,
    streams: {} as Record<string, string>,
    offset: 0,
    last: 0,
    error: "",
    toast: "",
    busy: false,
  };
}
export const s = initial();
let timer: number;
export function toast(text: string) {
  s.toast = text;
  update();
  clearTimeout(timer);
  timer = window.setTimeout(() => {
    s.toast = "";
    update();
  }, 4300);
}
export async function action(task: () => Promise<unknown>, message = "") {
  if (s.busy) return;
  s.busy = true;
  update();
  try {
    await task();
    if (message) toast(message);
    if (s.actors) await refresh();
  } catch (e) {
    toast((e as Error).message);
  } finally {
    s.busy = false;
    update();
  }
}
let serial = 0,
  applied = 0;
export async function refresh() {
  const request = ++serial,
    batch = s.actors;
  if (!batch) return;
  try {
    const result = await api<State>(
      "/api/demo/state",
      undefined,
      undefined,
      undefined,
      s.operator,
    );
    if (batch === s.actors && request > applied) {
      applied = request;
      s.data = result;
      s.last = Date.now();
      s.offset = result.now - s.last;
      s.error = "";
      update();
    }
  } catch (e) {
    if (batch === s.actors && request > applied) {
      s.error = (e as Error).message;
      update();
    }
    throw e;
  }
}
export const now = () => Date.now() + s.offset;
export function clear() {
  for (const controller of connections.values()) controller.abort();
  connections.clear();
  Object.assign(s, initial(), { speed: s.speed, busy: s.busy });
  update();
}
export async function setup(counts = defaults, near = center) {
  logs.length = 0;
  let operator = "";
  const batch = await api<Actors>(
    publicDemo ? "/api/demo/session" : "/api/eval/actors",
    undefined,
    publicDemo ? {} : { ...counts, near },
    undefined,
    undefined,
    (key) => (operator = key),
  );
  if (!operator) throw Error("Demo service unavailable");
  clear();
  s.operator = operator;
  s.actors = batch;
  await refresh();
}
export async function create(
  shop: string,
  total: number,
  delivery: Point,
  key: string,
  items: Cart = {},
) {
  const payload = {
    restaurant_id: shop,
    total,
    delivery: { lat: delivery.lat, lng: delivery.lng },
  };
  const result = await api<Order>(
    "/api/orders",
    actor("customers"),
    payload,
    key,
  );
  s.items[result.id] = items;
  return result;
}
export const pay = (o: Order) =>
  api<{ outcome: string }>(
    "/api/demo/payment",
    actor("customers", o.customer_id),
    { order_id: o.id },
  );
export const change = (o: Order, status: string, role: Role) =>
  api<Order>(
    "/api/orders/" + o.id + "/status",
    actor(
      role,
      role === "customers"
        ? o.customer_id
        : role === "restaurants"
          ? o.restaurant_id
          : o.rider_id,
    ),
    { status },
  );
export const offers = (id: string) =>
  api<{ offers: { offer_id: string; order_id: string }[] }>(
    `/api/riders/${id}/offers`,
    actor("riders", id),
  );
export const accept = (f: Offer) =>
  api(
    `/api/riders/${f.rider_id}/offers/${f.id}/accept`,
    actor("riders", f.rider_id),
    {},
  );
const sending = new Set<string>();
export async function ping(id: string, p: Point) {
  if (sending.has(id))
    throw Error("GPS submission pending. Try again shortly.");
  sending.add(id);
  try {
    await api("/api/riders/" + id + "/location", actor("riders", id), {
      lat: p.lat,
      lng: p.lng,
    });
  } finally {
    sending.delete(id);
  }
}
export function go(id: string, target: Point) {
  s.targets.set(id, target);
  s.running = true;
  s.paused.delete(id);
  update();
}
export function move() {
  if (!s.running || !s.data || s.error) return;
  for (const r of s.data.riders) {
    if (s.paused.has(r.id) || sending.has(r.id)) continue;
    const target = s.targets.get(r.id);
    const next = target ? advance(r, target, 60 * s.speed) : r;
    ping(r.id, next)
      .then(() => {
        if (
          target &&
          distance(target, next) < 1 &&
          s.targets.get(r.id) === target
        )
          s.targets.delete(r.id);
      })
      .catch((e) => toast(e.message));
  }
}
const connections = new Map<string, AbortController>();
export function follow(o: Order) {
  const id = o.id;
  if (connections.has(id)) return () => {};
  const controller = new AbortController();
  connections.set(id, controller);
  const run = async () => {
    if (controller.signal.aborted) return;
    s.streams[id] = "Connecting";
    update();
    try {
      await track(
        id,
        actor("customers", o.customer_id),
        controller.signal,
        (t) => {
          if (controller.signal.aborted) return;
          s.tracks[id] = t;
          s.streams[id] = end(t) ? "Complete" : "Connected";
          update();
        },
      );
    } catch {
      /* reconnect with a fresh authenticated snapshot */
    }
    if (!controller.signal.aborted && !end(s.tracks[id] ?? o)) {
      s.streams[id] = "Reconnecting";
      update();
      window.setTimeout(run, 3000);
    }
  };
  void run();
  return () => {
    if (connections.get(id) === controller) {
      controller.abort();
      connections.delete(id);
      delete s.streams[id];
      update();
    }
  };
}

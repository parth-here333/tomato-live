import type { Point } from "./catalog.ts";
declare const __PUBLIC_DEMO__: boolean;
export const publicDemo =
  typeof __PUBLIC_DEMO__ !== "undefined" && __PUBLIC_DEMO__;
export const base = "";
export type Role = "customers" | "restaurants" | "riders";
export type Actor = { id: string; token: string };
export type Actors = Record<Role, Actor[]>;
export type Place = Point & { id: string };
export type Rider = Place & {
  online: boolean;
  used: number;
  capacity: number;
  last_seen_at: string;
};
export type Order = {
  id: string;
  restaurant_id: string;
  customer_id: string;
  rider_id?: string;
  status: string;
  total: number;
  paid_at?: string;
  created_at: string;
  updated_at: string;
  ready_at?: string;
  delivery_lat: number;
  delivery_lng: number;
  pickup_lat: number;
  pickup_lng: number;
  delay: string;
};
export type Offer = {
  id: string;
  rider_id: string;
  order_id: string;
  status: string;
  expires_at: string;
  created_at: string;
};
export type State = {
  now: number;
  customers: Place[];
  restaurants: Place[];
  riders: Rider[];
  orders: Order[];
  offers: Offer[];
  jobs: {
    order_id: string;
    status: string;
    attempts: number;
    lease_until: string;
    run_at: string;
    last_error_code: string;
  }[];
  assignments: {
    order_id: string;
    rider_id: string;
    slot: number;
    assigned_at: string;
    released_at: string;
  }[];
  health: { postgres: boolean; redis: boolean };
  ai: string;
};
export type Track = {
  order_id: string;
  status: string;
  rider: Place | null;
  eta_seconds: number | null;
  distance_remaining_m: number | null;
};
export const end = (o: { status: string }) =>
  ["DELIVERED", "CANCELLED"].includes(o.status);
export const pickup = (o: Order) => ({ lat: o.pickup_lat, lng: o.pickup_lng });
export const destination = (o: Order) => ({
  lat: o.delivery_lat,
  lng: o.delivery_lng,
});
export const seconds = (at: string, now = Date.now()) =>
  Math.max(0, Math.ceil((Date.parse(at) - now) / 1000));
export function sanitize(data: unknown) {
  return JSON.stringify(data, (k, v) =>
    /token|signature|secret|authorization|password|api.?key|question/i.test(k)
      ? "[hidden]"
      : v,
  )?.replace(/[\w-]{8,}\.[\w-]{8,}\.[\w-]{8,}/g, "[hidden]");
}
let sequence = 0;
export const logs: {
  seq: number;
  time: number;
  method: string;
  path: string;
  code: number;
  ms: number;
  body: string;
  retry: string | null;
}[] = [];
function record(
  method: string,
  path: string,
  start: number,
  code: number,
  request: unknown,
  response: unknown,
  retry: string | null = null,
) {
  logs.unshift({
    seq: ++sequence,
    time: Date.now(),
    method,
    path,
    code,
    ms: Math.round(performance.now() - start),
    body: sanitize({ request, response }),
    retry,
  });
  logs.length = Math.min(logs.length, 240);
}
export class Failure extends Error {
  status: number;
  code: string;
  retry: string | null;
  constructor(
    message: string,
    status: number,
    code: string,
    retry: string | null,
  ) {
    super(message);
    this.status = status;
    this.code = code;
    this.retry = retry;
  }
}
function headers(actor?: Actor, key?: string) {
  return {
    ...(actor ? { Authorization: "Bearer " + actor.token } : {}),
    ...(key ? { "Idempotency-Key": key } : {}),
  };
}
export async function api<T = unknown>(
  path: string,
  actor?: Actor,
  body?: unknown,
  key?: string,
  operator?: string,
  onSession?: (session: string) => void,
): Promise<T> {
  const start = performance.now(),
    method = body ? "POST" : "GET";
  try {
    const r = await fetch(base + path, {
      method,
      headers: {
        ...headers(actor, key),
        ...(operator ? { "X-Demo-Session": operator } : {}),
        ...(body ? { "Content-Type": "application/json" } : {}),
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(15000),
    });
    const data = await r.json();
    if (r.ok && onSession) onSession(r.headers.get("X-Demo-Session") ?? "");
    const retry = r.headers.get("retry-after");
    record(method, path, start, r.status, body, data, retry);
    if (!r.ok)
      throw new Failure(
        (data.error?.message || r.statusText) +
          (retry ? " · Retry in " + retry + "s" : ""),
        r.status,
        data.error?.code,
        retry,
      );
    return data;
  } catch (e) {
    if (e instanceof Failure) throw e;
    record(method, path, start, 0, body, "Connection failed");
    throw Error("API unreachable. Check npm run demo and try again.");
  }
}
export async function track(
  id: string,
  actor: Actor,
  signal: AbortSignal,
  receive: (t: Track) => void,
) {
  const path = "/api/orders/" + id + "/track",
    start = performance.now();
  const r = await fetch(base + path, { headers: headers(actor), signal });
  record("GET", path, start, r.status, null, "Event stream");
  if (!r.ok || !r.body)
    throw new Failure(
      "Tracking unavailable",
      r.status,
      "TRACK",
      r.headers.get("Retry-After"),
    );
  const reader = r.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) return;
    buffer += value;
    const frames = buffer.split(/\r?\n\r?\n/);
    buffer = frames.pop()!;
    for (const frame of frames) {
      const line = frame.split("\n").find((x) => x.startsWith("data:"));
      if (!line) continue;
      const payload: Track = JSON.parse(line.slice(5));
      record("SSE", path, start, 200, null, {
        event: frame.split("\n")[0],
        payload,
      });
      receive(payload);
    }
  }
}

import { now } from "./metrics.js";
export function tracking(call, record) {
  const streams = [],
    samples = [],
    events = new Map(),
    errors = [];
  const controller = new globalThis.AbortController();
  let closed = 0;
  async function open(order) {
    const idle = new globalThis.AbortController();
    const timer = globalThis.setTimeout(() => idle.abort(), 10000);
    try {
      const response = await call(
        "track",
        "orders/" + order.id + "/track",
        order.customer,
        undefined,
        {},
        globalThis.AbortSignal.any([idle.signal, controller.signal]),
      );
      const initial = Promise.withResolvers();
      const statuses = new Set(),
        etas = new Set();
      async function consume() {
        let buf = "",
          assigned = false,
          moved = false,
          completed = false;
        for await (const chunk of response.body.pipeThrough(
          new globalThis.TextDecoderStream(),
        )) {
          buf += chunk;
          const frames = buf.split("\n\n");
          buf = frames.pop();
          for (const frame of frames) {
            if (frame.startsWith(":")) continue;
            const [type, data] = frame.split("\n");
            const value = JSON.parse(data.slice(6));
            if (value.order_id !== order.id) throw Error("misrouted stream");
            if (!statuses.size) {
              if (type !== "event: snapshot" || value.status !== "PLACED")
                throw Error("invalid snapshot");
              initial.resolve();
            }
            statuses.add(value.status);
            if (type === "event: assignment" && value.rider) assigned = true;
            if (type === "event: location" && value.rider?.lat !== null) {
              moved = true;
              events.set(order.id + value.location_updated_at, {
                at: now(),
                lat: value.rider.lat,
                lng: value.rider.lng,
              });
            }
            if (value.eta_seconds > 0) etas.add(value.eta_seconds);
            if (
              type === "event: completed" &&
              value.status === "DELIVERED" &&
              value.eta_seconds === 0 &&
              !value.rider
            )
              completed = true;
          }
        }
        if (!statuses.size) throw Error("missing snapshot");
        closed++;
        if (
          !assigned ||
          !moved ||
          !completed ||
          etas.size < 2 ||
          !["PLACED", "ACCEPTED", "READY", "PICKED_UP", "DELIVERED"].every(
            (s) => statuses.has(s),
          )
        )
          errors.push("incomplete stream");
      }
      streams.push(
        consume().catch((error) => {
          initial.reject(error);
          errors.push("stream failure");
        }),
      );
      await initial.promise;
      order.tracked = true;
    } finally {
      globalThis.clearTimeout(timer);
    }
  }
  function ping(orders, point, start, receipt) {
    for (const o of orders)
      if (o.tracked) samples.push({ key: o.id + receipt, point, start });
  }
  async function finish() {
    const timer = globalThis.setTimeout(() => controller.abort(), 2500);
    await Promise.all(streams);
    globalThis.clearTimeout(timer);
    let missing = 0;
    for (const { key, point, start } of samples) {
      const event = events.get(key);
      if (!event || event.lat !== point.lat || event.lng !== point.lng)
        missing++;
      else record("locationToSSE", event.at - start);
    }
    return {
      streams: streams.length,
      closed,
      failed: errors.length,
      expectedLocations: samples.length,
      missing,
    };
  }
  return { open, ping, finish, abort: () => controller.abort() };
}

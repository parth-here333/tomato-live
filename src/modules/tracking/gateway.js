import {
  clearInterval,
  setInterval,
  clearTimeout,
  setTimeout,
} from "node:timers";
import { randomUUID } from "node:crypto";
import { ApiError } from "../../middleware/http.js";
import { estimate, movement, valid } from "./eta.js";
import { stream } from "./stream.js";

const snapshotSQL = `SELECT o.id,o.customer_id,o.status,o.updated_at,o.delivered_at,
 o.pickup_lat,o.pickup_lng,o.delivery_lat,o.delivery_lng,a.id AS assignment_id,a.assigned_at,
 r.id AS rider_id,r.lat,r.lng,r.last_seen_at,r.location_version,
 statement_timestamp() AS observed_at,rider_fresh(r.last_seen_at,statement_timestamp()) AS fresh
 FROM orders o LEFT JOIN rider_assignments a ON a.order_id=o.id AND a.released_at IS NULL
 LEFT JOIN riders r ON r.id=a.rider_id WHERE o.id=ANY($1::uuid[])`;

function payload(group, row, config) {
  const terminal = ["DELIVERED", "CANCELLED"].includes(row.status);
  const riderId = terminal ? null : row.rider_id;
  const current = riderId && row.fresh && valid(row);
  if (group.assignment !== row.assignment_id || !current) group.motion = null;
  group.assignment = row.assignment_id;
  group.locationVersion = row.location_version;

  if (current)
    group.motion = movement(
      group.motion,
      row,
      row.last_seen_at.getTime(),
      config,
    );
  return {
    order_id: row.id,
    status: row.status,
    rider: riderId
      ? {
          id: riderId,
          lat: current ? row.lat : null,
          lng: current ? row.lng : null,
        }
      : null,
    location_updated_at: riderId ? row.last_seen_at : null,
    ...estimate(row, group.motion, config),
    updated_at: new Date(
      Math.max(
        row.updated_at,
        row.assigned_at ?? 0,
        riderId ? (row.last_seen_at ?? 0) : 0,
      ),
    ),
  };
}

export function createGateway(pool, redis, config, isClosing, connect) {
  const source = randomUUID();
  const byRider = new Map();
  const settings = config?.tracking;
  const channel = `{${config?.dispatch?.namespace}}:tracking`;
  const groups = new Map(),
    dirty = new Set();
  let busy = false,
    closed = false,
    heartbeat,
    reconcile,
    subscriber,
    publishing = 0;
  function mark(group) {
    if (!group || closed) return;
    dirty.add(group);
    if (!busy) {
      busy = true;
      globalThis.queueMicrotask(refresh);
    }
  }
  function all() {
    for (const group of groups.values()) mark(group);
  }
  function signal(key) {
    if (key.startsWith("order:")) mark(groups.get(key.slice(6)));
    else if (key.startsWith("rider:")) {
      const id = key.slice(6);
      for (const group of byRider.get(id) ?? []) mark(group);
    }
  }
  function index(group, id) {
    if (group.rider === id) return;
    const old = byRider.get(group.rider);
    if (old) {
      old.delete(group);
      if (!old.size) byRider.delete(group.rider);
    }
    group.rider = id;
    if (id) {
      if (!byRider.has(id)) byRider.set(id, new Set());
      byRider.get(id).add(group);
      // A ping could have landed between reading the assignment and indexing it.
      mark(group);
    }
  }
  function start() {
    heartbeat = setInterval(() => {
      for (const group of groups.values())
        for (const client of group.clients) client.connection?.heartbeat();
    }, settings.heartbeat);
    reconcile = setInterval(all, settings.reconcile);
    if (!redis) return;
    const sub = redis.duplicate({
      autoResubscribe: false,
      retryStrategy: (n) => Math.min(5000, n * 250),
    });
    subscriber = sub;
    sub.on("error", () => {});
    sub.on("message", (_, message) => {
      const [key, origin] = message.split("|");
      if (origin !== source) signal(key);
    });
    sub.on("ready", () => {
      if (subscriber !== sub) return;
      sub
        .subscribe(channel)
        .then(all)
        .catch(() => {
          if (subscriber === sub) sub.disconnect(true);
        });
    });
    sub.connect().catch(() => {});
  }
  function stop() {
    clearInterval(heartbeat);
    clearInterval(reconcile);
    subscriber?.removeAllListeners("message");
    subscriber?.disconnect();
    subscriber = undefined;
  }
  function remove(group, client) {
    if (!group.clients.delete(client) || group.clients.size) return;
    clearTimeout(group.stale);
    index(group, null);
    groups.delete(group.id);
    dirty.delete(group);
    if (!groups.size) stop();
  }
  function fail(group, client, error) {
    if (client.connection) client.connection.end();
    else {
      client.res.off("close", client.cancel);
      remove(group, client);
      client.reject(error);
    }
  }
  function deliver(group, row, clients) {
    const prior = group.value;
    const key = JSON.stringify([
      row.status,
      row.updated_at,
      row.assignment_id,
      row.location_version,
      row.last_seen_at,
      row.fresh,
    ]);
    if (group.key !== key) {
      group.key = key;
      group.value = payload(group, row, settings);
      index(group, group.value.rider?.id);
      clearTimeout(group.stale);
      if (row.fresh)
        group.stale = setTimeout(
          () => mark(group),
          Math.max(1, 60001 - (row.observed_at - row.last_seen_at)),
        );
    }
    const value = group.value;
    const final = ["DELIVERED", "CANCELLED"].includes(value.status);
    for (const client of clients) {
      if (!group.clients.has(client)) continue;
      if (row.customer_id !== client.owner) {
        fail(group, client, new ApiError(403, "FORBIDDEN", "Access denied"));
        continue;
      }
      if (client.connection && prior === value) continue;
      let type = "snapshot";
      if (!client.connection) {
        if (client.expires <= Date.now()) {
          fail(
            group,
            client,
            new ApiError(401, "UNAUTHORIZED", "Expired token"),
          );
          continue;
        }
        client.res.off("close", client.cancel);
        client.connection = stream(client.res, client.expires, () =>
          remove(group, client),
        );
        client.resolve();
      } else if (final)
        type = value.status === "DELIVERED" ? "completed" : "cancelled";
      else if (prior.status !== value.status || (!value.rider && !prior.rider))
        type = "status";
      else if (prior.rider?.id !== value.rider?.id) type = "assignment";
      else type = "location";
      client.connection.write(
        `event: ${type}\ndata: ${JSON.stringify(value)}\n\n`,
        final,
      );
    }
  }
  // A single reader serializes snapshots. Signals arriving during a query
  // leave the group dirty for another read, including the subscription race.
  async function refresh() {
    while (dirty.size) {
      const batch = new Map();
      for (const group of dirty) {
        dirty.delete(group);
        batch.set(group, [...group.clients]);
        if (batch.size === 128) break;
      }
      try {
        const ids = Array.from(batch.keys(), (g) => g.id);
        const { rows } = await pool.query(snapshotSQL, [ids]);
        const found = new Map(rows.map((r) => [r.id, r]));
        for (const [group, clients] of batch) {
          if (groups.get(group.id) !== group) continue;
          const row = found.get(group.id);
          if (row) deliver(group, row, clients);
          else
            for (const client of clients)
              fail(
                group,
                client,
                new ApiError(404, "NOT_FOUND", "Order not found"),
              );
        }
      } catch {
        for (const [group, clients] of batch)
          for (const client of clients)
            fail(
              group,
              client,
              new ApiError(503, "UNAVAILABLE", "Tracking unavailable"),
            );
      }
    }
    busy = false;
  }
  async function open(req, res) {
    if (closed || isClosing())
      throw new ApiError(503, "UNAVAILABLE", "Server closing");
    if (res.destroyed) return;
    const id = req.validated.params.id;
    const group = groups.get(id) ?? { id, clients: new Set() };
    if (!groups.size) start();
    groups.set(id, group);
    return new Promise((resolve, reject) => {
      const client = {
        owner: req.actor.id,
        expires: req.expires,
        res,
        resolve,
        reject,
      };
      client.cancel = () => {
        remove(group, client);
        resolve();
      };
      res.once("close", client.cancel);
      group.clients.add(client);
      mark(group);
    });
  }
  async function publish(key) {
    if (!connect || closed || publishing >= 256) return;
    publishing++;
    try {
      await connect();
      if (!closed) await redis.publish(channel, key + "|" + source);
    } catch {
      // Durable writes are already committed. Reconciliation covers gaps.
    } finally {
      publishing--;
    }
  }
  return {
    open,
    channel,
    // Use exactly the SSE estimate for the same active order state and
    // version. A stale sample must never inherit a previously valid ETA.
    estimateFor(row) {
      const group = groups.get(row.id);
      if (
        row.fresh &&
        row.assignment_id &&
        group?.assignment === row.assignment_id &&
        group.locationVersion === row.location_version &&
        group.value.status === row.status
      ) {
        const { eta_seconds, estimated_arrival_at, distance_remaining_m } =
          group.value;
        return { eta_seconds, estimated_arrival_at, distance_remaining_m };
      }
      return estimate(row, null, settings);
    },
    get size() {
      return groups.size;
    },
    get subscriber() {
      return subscriber;
    },
    notify(key) {
      signal(key);
      void publish(key);
    },
    close() {
      closed = true;
      for (const group of groups.values())
        for (const client of group.clients)
          fail(
            group,
            client,
            new ApiError(503, "UNAVAILABLE", "Server closing"),
          );
    },
  };
}

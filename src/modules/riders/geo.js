import { setTimeout, clearTimeout } from "node:timers";

// Fixed-width bigint strings avoid Lua's floating point precision limit.
const publish = `
local previous = redis.call('HGET', KEYS[3], ARGV[1])
if previous and previous > ARGV[2] then return 0 end
local seen = redis.call('ZSCORE', KEYS[2], ARGV[1])
if seen and tonumber(seen) > tonumber(ARGV[5]) then return 0 end
redis.call('GEOADD', KEYS[1], ARGV[3], ARGV[4], ARGV[1])
redis.call('ZADD', KEYS[2], ARGV[5], ARGV[1])
redis.call('HSET', KEYS[3], ARGV[1], ARGV[2])
return 1`;

// Selection and eviction cannot interleave with a newer GEOADD. Retain version fences.
const evict = `
local ids = redis.call('ZRANGEBYSCORE', KEYS[2], '-inf', ARGV[1], 'LIMIT', 0, 512)
for _,id in ipairs(ids) do
  redis.call('ZREM', KEYS[1], id)
  redis.call('ZREM', KEYS[2], id)
end
return #ids`;

const maxLat = 85.051128;
const clamp = (lat) => Math.max(-maxLat, Math.min(maxLat, lat));
export function geoKeys(namespace) {
  return ["geo", "seen", "version"].map((s) => `{${namespace}}:riders:${s}`);
}

export function createGeo(redis, settings) {
  const keys = geoKeys(settings.namespace);
  let connecting,
    retryAt = 0,
    failures = 0;
  async function connect() {
    if (redis.status === "ready") return;
    if (connecting) return connecting;
    if (Date.now() < retryAt) throw new Error("Redis backoff");
    if (!["wait", "end"].includes(redis.status))
      throw new Error("Redis unavailable");
    const timer = setTimeout(() => redis.disconnect(), 5000);
    connecting = redis
      .connect()
      .then(() => {
        failures = 0;
        retryAt = 0;
      })
      .catch((error) => {
        const delay = Math.min(
          settings.maxRetryMs,
          settings.retryMs * 2 ** Math.min(failures++, 8),
        );
        retryAt = Date.now() + delay * (0.5 + Math.random() / 2);
        throw error;
      })
      .finally(() => {
        clearTimeout(timer);
        connecting = undefined;
      });
    return connecting;
  }

  // Let repair catch up from PostgreSQL if a slow socket saturates the API.
  let inFlight = 0;
  async function project(rows) {
    if (!rows.length) return;
    const size = Math.min(256, rows.length);
    if (inFlight + size > 1024) throw new Error("Projection backlog");
    inFlight += size;
    try {
      await publishBatches(rows);
    } finally {
      inFlight -= size;
    }
  }
  async function publishBatches(rows) {
    await connect();
    for (let start = 0; start < rows.length; start += 256) {
      const batch = redis.pipeline();
      for (const row of rows.slice(start, start + 256)) {
        batch.eval(
          publish,
          3,
          ...keys,
          row.id,
          String(row.location_version).padStart(20, "0"),
          row.lng,
          clamp(row.lat),
          row.seen_us,
        );
      }
      const replies = await batch.exec();
      for (const [error] of replies) if (error) throw error;
    }
  }

  async function search(lat, lng, radius, count) {
    await connect();
    // Redis Mercator has a latitude limit. Pad searches touching the polar
    // caps, then use original PostgreSQL coordinates for exact filtering.
    const polar = Math.abs(lat) + radius / 111 >= maxLat;
    const extent = radius * 1.001 + 0.002 + (polar ? 1102 : 0);
    return redis.call(
      "GEOSEARCH",
      keys[0],
      "FROMLONLAT",
      lng,
      clamp(lat),
      "BYRADIUS",
      extent,
      "km",
      "ASC",
      "COUNT",
      count,
      "WITHDIST",
    );
  }

  async function cleanup(pool) {
    await connect();
    const {
      rows: [{ cutoff }],
    } = await pool.query(
      "SELECT (extract(epoch FROM clock_timestamp()-interval '60 seconds')*1000000)::bigint AS cutoff",
    );
    return redis.eval(evict, 2, keys[0], keys[1], cutoff);
  }

  return { connect, project, search, cleanup, keys };
}

export const positionFields = `id,lat,lng,location_version,
 (extract(epoch FROM last_seen_at)*1000000)::bigint AS seen_us`;

// Periodic keyset scan of only fresh rows, independent of dispatch job volume.
export async function repairLocations(pool, geo) {
  // Page on the fresh receipt index. Freeze the upper bound so continuous
  // pings cannot prolong a repair pass. Keep microseconds across pages.
  const {
    rows: [{ through }],
  } = await pool.query("SELECT statement_timestamp()::text AS through");
  let cursor = "-infinity";
  let id = "00000000-0000-0000-0000-000000000000";
  for (;;) {
    const { rows } = await pool.query(
      `SELECT ${positionFields},last_seen_at::text AS receipt FROM riders
     WHERE active AND available AND lat IS NOT NULL
       AND last_seen_at>statement_timestamp()-interval '60 seconds'
       AND last_seen_at<=$1 AND (last_seen_at,id)>($2,$3)
     ORDER BY last_seen_at,id LIMIT 256`,
      [through, cursor, id],
    );
    await geo.project(rows);
    if (rows.length < 256) break;
    cursor = rows.at(-1).receipt;
    id = rows.at(-1).id;
  }
  await geo.cleanup(pool);
}

export async function publishAfterCommit(geo, rows) {
  if (!geo || !rows.length) return;
  try {
    await geo.project(rows);
  } catch {
    // PostgreSQL has committed. The worker repairs from the same versioned rows.
    console.error(JSON.stringify({ event: "geo_projection_deferred" }));
  }
}

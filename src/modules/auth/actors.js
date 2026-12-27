import { publishAfterCommit, positionFields } from "../riders/geo.js";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { transaction } from "../../db/transaction.js";
import { jsonBody, validate } from "../../middleware/http.js";
import { createTokens } from "./tokens.js";

const count = z.int().min(0).max(1000);
const body = z.strictObject({
  riders: count,
  restaurants: count,
  customers: count,
  near: z.strictObject({
    lat: z.number().min(-90).max(90),
    lng: z.number().min(-180).max(180),
  }),
  rider_capacity: z.int().min(1).max(100),
});

function nearby(value, bound, random) {
  const low = Math.max(-bound, value - 0.005);
  const high = Math.min(bound, value + 0.005);
  return low + random() * (high - low);
}

export async function generate(
  pool,
  tokens,
  input,
  geo,
  random,
  demoId = null,
) {
  const rows = [];
  const result = { riders: [], restaurants: [], customers: [] };
  for (const role of ["rider", "restaurant", "customer"]) {
    const category = role + "s";
    const actors = Array.from({ length: input[category] }, () => {
      const id = randomUUID();
      rows.push({
        id,
        role,
        lat: nearby(input.near.lat, 90, random),
        lng: nearby(input.near.lng, 180, random),
      });
      return id;
    });
    // Finish signing before taking a database connection. Nothing is sent until commit.
    result[category] = await Promise.all(
      actors.map(async (id) => {
        const actor = { id, token: await tokens.issue(id, role) };
        if (role === "rider") actor.capacity = input.rider_capacity;
        return actor;
      }),
    );
  }
  if (!rows.length) return result;

  const positions = await transaction(pool, async (db) => {
    await db.query(
      `INSERT INTO users(id,role,demo_id,demo_until)
      SELECT *, $3::uuid, CASE WHEN $3::uuid IS NOT NULL THEN now()+interval '20 minutes' END FROM unnest($1::uuid[], $2::actor_role[])`,
      [rows.map((row) => row.id), rows.map((row) => row.role), demoId],
    );
    const insertProfile = async (role, sql, extra = []) => {
      const profiles = rows.filter((row) => row.role === role);
      if (profiles.length)
        return db.query(sql, [
          profiles.map((row) => row.id),
          profiles.map((row) => row.lat),
          profiles.map((row) => row.lng),
          ...extra,
        ]);
    };
    const riders = await insertProfile(
      "rider",
      `INSERT INTO riders(id,initial_lat,initial_lng,lat,lng,capacity,available,last_seen_at)
      SELECT id,lat,lng,lat,lng,$4,true,statement_timestamp()
      FROM unnest($1::uuid[],$2::float8[],$3::float8[]) AS batch(id,lat,lng) RETURNING ${positionFields}`,
      [input.rider_capacity],
    );
    await insertProfile(
      "restaurant",
      `INSERT INTO restaurants(id,lat,lng)
      SELECT * FROM unnest($1::uuid[],$2::float8[],$3::float8[])`,
    );
    await insertProfile(
      "customer",
      `INSERT INTO customers(id,lat,lng)
      SELECT * FROM unnest($1::uuid[],$2::float8[],$3::float8[])`,
    );
    return riders?.rows ?? [];
  });
  await publishAfterCommit(geo, positions);
  return result;
}

export function registerActors(
  app,
  pool,
  jwt,
  geo,
  random = Math.random,
  onCreated,
) {
  const tokens = createTokens(jwt);
  app.post(
    "/api/eval/actors",
    app.locals.limit("actors"),
    jsonBody,
    validate({ body }),
    async (req, res) => {
      const result = await generate(
        pool,
        tokens,
        req.validated.body,
        geo,
        random,
      );
      onCreated?.(result, res);
      res.set("Cache-Control", "no-store").json(result);
    },
  );
}

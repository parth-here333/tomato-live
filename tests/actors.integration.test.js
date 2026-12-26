import { isolatedGeo } from "./dispatch-fixture.js";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { createApp } from "../src/app.js";
import { isolated } from "./database.js";
import { serve } from "./http.js";
import { createTokens } from "../src/modules/auth/tokens.js";
import {
  authenticate,
  allowRoles,
  requireOwner,
} from "../src/middleware/auth.js";
import { handleError } from "../src/middleware/http.js";

const path = "/api/eval/actors";
const input = {
  riders: 100,
  restaurants: 10,
  customers: 50,
  near: { lat: 23.0225, lng: 72.5714 },
  rider_capacity: 2,
};
function post(request, values = {}) {
  return request(path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ ...input, ...values }),
  });
}
async function setup(t) {
  const { pool, config } = await isolated(t);
  config.evalEnabled = true;
  config.jwt.secret = randomBytes(48).toString("hex");
  const request = await serve(
    t,
    createApp(async () => ({}), undefined, { pool, config }),
  );
  return { request, pool, config };
}

test("evaluation is absent by default, docs are public and unknown routes use JSON", async (t) => {
  const request = await serve(
    t,
    createApp(async () => ({})),
  );
  const response = await post(request);
  assert.equal(response.status, 404);
  assert.equal((await response.json()).error.code, "NOT_FOUND");
  const docs = await request("/docs");
  assert.equal(docs.status, 200);
  assert.match(await docs.text(), /\/api\/eval\/actors:/);
});

test("evaluation rejects invalid counts, capacity, coordinates and admin injection before mutation", async (t) => {
  const { pool, request } = await setup(t);
  for (const invalid of [
    { customers: -1 },
    { riders: 1.5 },
    { restaurants: "1" },
    { riders: 1001 },
    { rider_capacity: 0 },
    { rider_capacity: 101 },
    { near: { lat: -91, lng: 0 } },
    { near: { lat: 0, lng: 181 } },
    { near: { lat: 90 } },
    { admins: 1 },
  ]) {
    const response = await post(request, invalid);
    assert.equal(response.status, 400);
    assert.equal((await response.json()).error.code, "VALIDATION_ERROR");
  }
  assert.equal((await pool.query("SELECT * FROM users")).rowCount, 0);
});

test("zero categories, boundary coordinates and repeated independent batches", async (t) => {
  const { pool, request } = await setup(t);
  const ids = new Set();
  for (const lat of [-90, 90]) {
    const response = await post(request, {
      riders: 0,
      restaurants: 0,
      customers: 1,
      near: { lat, lng: 180 },
    });
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.deepEqual(body.riders, []);
    assert.deepEqual(body.restaurants, []);
    assert.equal(body.customers.length, 1);
    ids.add(body.customers[0].id);
  }
  assert.equal(ids.size, 2);
  assert.equal((await pool.query("SELECT * FROM customers")).rowCount, 2);
  const empty = await post(request, {
    customers: 0,
    restaurants: 0,
    riders: 0,
  });
  assert.deepEqual(await empty.json(), {
    riders: [],
    restaurants: [],
    customers: [],
  });
});

test("last profile failure rolls back users and all earlier profile writes", async (t) => {
  const { pool, request } = await setup(t);
  await pool.query(
    "ALTER TABLE customers ADD CONSTRAINT controlled_failure CHECK(false)",
  );
  const response = await post(request, {
    riders: 2,
    restaurants: 1,
    customers: 1,
  });
  assert.equal(response.status, 500);
  assert.deepEqual(await response.json(), {
    error: {
      code: "INTERNAL_ERROR",
      message: "Internal server error",
      details: [],
    },
  });
  for (const table of ["users", "riders", "restaurants", "customers"]) {
    assert.equal((await pool.query("SELECT * FROM " + table)).rowCount, 0);
  }
});

test(
  "end-to-end isolated server issues 160 authenticated, persisted actors and shuts down cleanly",
  { timeout: 15000 },
  async (t) => {
    const { pool, config, name } = await isolated(t);
    await isolatedGeo(t, config, name);
    const secret = randomBytes(48).toString("hex");
    const child = spawn(
      process.execPath,
      [
        "--env-file=.env",
        "--input-type=module",
        "-e",
        `
 import {start} from "./src/server.js";
 import {readConfig} from "./src/config/env.js";
 await start({...readConfig(),port:0});
 `,
      ],
      {
        env: {
          ...process.env,
          PGOPTIONS: config.postgres.options,
          REDIS_NAMESPACE: name,
          JWT_SECRET: secret,
          ENABLE_EVAL_ENDPOINTS: "true",
        },
      },
    );
    const closed = once(child, "close");
    t.after(() => {
      if (child.exitCode === null && !child.signalCode) child.kill("SIGKILL");
    });
    let logs = "";
    child.stdout.on("data", (chunk) => (logs += chunk));
    child.stderr.on("data", (chunk) => (logs += chunk));
    const [line] = await once(child.stdout, "data");
    const { port } = JSON.parse(line);
    const request = (url, opts) =>
      globalThis.fetch("http://127.0.0.1:" + port + url, opts);
    const response = await post(request);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "no-store");
    const result = await response.json();
    assert.deepEqual(Object.keys(result).sort(), [
      "customers",
      "restaurants",
      "riders",
    ]);
    const tokens = createTokens({ ...config.jwt, secret });
    const ids = new Set();
    const auth = express();
    auth.get(
      "/:id",
      authenticate(tokens),
      allowRoles("rider"),
      requireOwner((req) => req.params.id),
      (req, res) => res.sendStatus(204),
    );
    auth.use(handleError);
    const verify = await serve(t, auth);
    const records = (
      await pool.query(`SELECT u.id,u.role,r.capacity,r.available,r.last_seen_at,
    coalesce(r.initial_lat,c.lat,s.lat) AS lat,coalesce(r.initial_lng,c.lng,s.lng) AS lng
    FROM users u LEFT JOIN riders r USING(id) LEFT JOIN customers c USING(id) LEFT JOIN restaurants s USING(id)`)
    ).rows;
    assert.equal(records.length, 160);
    const byId = new Map(records.map((row) => [row.id, row]));
    for (const role of ["customer", "restaurant", "rider"]) {
      const category = role + "s";
      assert.equal(result[category].length, input[category]);
      for (const actor of result[category]) {
        assert.deepEqual(
          Object.keys(actor).sort(),
          role === "rider" ? ["capacity", "id", "token"] : ["id", "token"],
        );
        ids.add(actor.id);
        assert.deepEqual(await tokens.verify(actor.token), {
          id: actor.id,
          role,
        });
        const row = byId.get(actor.id);
        assert.equal(row.role, role);
        assert.ok(Math.abs(row.lat - input.near.lat) <= 0.005);
        assert.ok(Math.abs(row.lng - input.near.lng) <= 0.005);
        if (role === "rider") {
          assert.equal(actor.capacity, 2);
          assert.equal(row.capacity, 2);
          assert.ok(row.available && row.last_seen_at);
        }
        assert.ok(!logs.includes(actor.token));
      }
    }
    assert.equal(ids.size, 160);
    const rider = result.riders[0];
    for (const [actor, status] of [
      [rider, 204],
      [result.riders[1], 403],
      [result.customers[0], 403],
    ]) {
      const result = await verify("/" + rider.id, {
        headers: { authorization: "Bearer " + actor.token },
      });
      assert.equal(result.status, status);
      await result.text();
    }
    child.kill("SIGTERM");
    assert.deepEqual(await closed, [0, null]);
    assert.match(logs, /shutdown_complete/);
    assert.ok(!logs.includes(secret));
  },
);

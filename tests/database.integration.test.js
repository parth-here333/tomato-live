import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { migrate, readMigrations } from "../src/db/migrate.js";
import { isolated } from "./database.js";

test("fresh schema, concurrent migration runners, repeat and checksum drift", async (t) => {
  const { pool, name } = await isolated(t, false);
  const files = await readMigrations();
  assert.equal(
    (await pool.query("SELECT current_schema() AS name")).rows[0].name,
    name,
  );
  assert.ok(
    (await migrate(pool, { statusOnly: true })).every(
      (r) => r.state === "pending",
    ),
  );
  const runs = await Promise.all([migrate(pool), migrate(pool)]);
  assert.equal(
    runs.flat().filter((r) => r.state === "installed").length,
    files.length,
  );
  assert.ok((await migrate(pool)).every((r) => r.state === "applied"));
  const tables = (
    await pool.query(
      "SELECT tablename FROM pg_tables WHERE schemaname=current_schema()",
    )
  ).rows.map((r) => r.tablename);
  assert.deepEqual(tables.sort(), [
    "customers",
    "dispatch_jobs",
    "order_idempotency",
    "order_status_history",
    "orders",
    "payment_events",
    "restaurants",
    "rider_assignments",
    "rider_offers",
    "riders",
    "schema_migrations",
    "users",
  ]);
  files[0].sql += "\n-- changed";
  await assert.rejects(migrate(pool, { files }), /modified/);
});

test("failed DDL rolls back objects and history together", async (t) => {
  const { pool } = await isolated(t, false);
  const files = await readMigrations();
  files.push({
    name: "9999_controlled.sql",
    sql: "CREATE TABLE marker(id int); SELECT 1/0",
  });
  await assert.rejects(migrate(pool, { files }), /9999_controlled.*22012/);
  const { rows } = await pool.query(
    "SELECT to_regclass('marker') AS marker,to_regclass('schema_migrations') AS history,to_regclass('users') AS users",
  );
  assert.deepEqual(rows[0], { marker: null, history: null, users: null });
  await migrate(pool);
});

test("roles, typed profiles, foreign keys, coordinates, money and status constraints", async (t) => {
  const { pool } = await isolated(t);
  const reject = (sql, code, ...args) =>
    assert.rejects(pool.query(sql, args), { code });
  await reject("INSERT INTO users(role) VALUES ('owner')", "22P02");
  await reject(
    "INSERT INTO riders(id,capacity) VALUES ($1,1)",
    "23503",
    randomUUID(),
  );
  const [{ id: r }, { id: c }, { id: s }] = (
    await pool.query(
      "INSERT INTO users(role) VALUES ('rider'),('customer'),('restaurant') RETURNING id",
    )
  ).rows;
  await reject("INSERT INTO riders(id,capacity) VALUES ($1,1)", "23503", c);
  for (const cap of [0, -1])
    await reject(
      "INSERT INTO riders(id,capacity) VALUES ($1,$2)",
      "23514",
      r,
      cap,
    );
  await reject(
    "INSERT INTO customers(id,lat,lng) VALUES ($1,91,0)",
    "23514",
    c,
  );
  await reject(
    "INSERT INTO restaurants(id,lat,lng) VALUES ($1,0,-181)",
    "23514",
    s,
  );
  await pool.query("INSERT INTO customers(id,lat,lng) VALUES ($1,-90,180)", [
    c,
  ]);
  await pool.query("INSERT INTO restaurants(id,lat,lng) VALUES ($1,90,-180)", [
    s,
  ]);
  const order =
    "INSERT INTO orders(customer_id,restaurant_id,pickup_lat,pickup_lng,delivery_lat,delivery_lng,total,status) VALUES ($1,$2,1,1,2,2,$3,$4) RETURNING id,status,total";
  for (const amount of [0, -10])
    await reject(order, "23514", c, s, amount, "PLACED");
  await reject(order, "22P02", c, s, 1, "PAID");
  await reject(order, "23514", c, s, 1, "ACCEPTED");
  const [first, second] = await Promise.all(
    [1, 2].map(
      async () => (await pool.query(order, [c, s, 500, "PLACED"])).rows[0],
    ),
  );
  assert.equal(first.total, 500);
  const payment =
    "INSERT INTO payment_events(provider_event_id,order_id,event_type,amount,outcome) VALUES ($1,$2,'payment.succeeded',500,'confirmed')";
  await pool.query(payment, ["a", first.id]);
  await reject(payment, "23505", "a", second.id);
  await reject(payment, "23505", "b", first.id);
  const key =
    "INSERT INTO order_idempotency(customer_id,key,fingerprint) VALUES ($1,'key',$2)";
  await pool.query(key, [c, "hash"]);
  await reject(key, "23505", c, "other");
  const job = "INSERT INTO dispatch_jobs(order_id,order_version) VALUES ($1,1)";
  await pool.query(job, [first.id]);
  await reject(job, "23505", first.id);
});

test("open offers, deadline, active order uniqueness, rider slot capacity and release", async (t) => {
  const { pool } = await isolated(t);
  const [{ id: r }, { id: c }, { id: s }, { id: other }] = (
    await pool.query(
      "INSERT INTO users(role) VALUES ('rider'),('customer'),('restaurant'),('rider') RETURNING id",
    )
  ).rows;
  await pool.query("INSERT INTO customers(id,lat,lng) VALUES ($1,0,0)", [c]);
  await pool.query("INSERT INTO restaurants(id,lat,lng) VALUES ($1,0,0)", [s]);
  await pool.query("INSERT INTO riders(id,capacity) VALUES ($1,1),($2,1)", [
    r,
    other,
  ]);
  const [a, b] = (
    await pool.query(
      "INSERT INTO orders(customer_id,restaurant_id,pickup_lat,pickup_lng,delivery_lat,delivery_lng,total) SELECT $1,$2,0,0,0,0,20 FROM generate_series(1,2) RETURNING id",
      [c, s],
    )
  ).rows;
  const offer = async (order, rider) =>
    (
      await pool.query(
        "INSERT INTO rider_offers(order_id,rider_id) VALUES ($1,$2) RETURNING id,expires_at-created_at AS window",
        [order.id, rider],
      )
    ).rows[0];
  const o = await offer(a, r);
  assert.equal(o.window.seconds, 30);
  await assert.rejects(offer(a, other), { code: "23505" });
  await assert.rejects(
    pool.query(
      "UPDATE rider_offers SET status='accepted',accepted_at=expires_at WHERE id=$1",
      [o.id],
    ),
    { code: "23514" },
  );
  await pool.query(
    "UPDATE rider_offers SET status='accepted',accepted_at=clock_timestamp() WHERE id=$1",
    [o.id],
  );
  const assign = (order, rider, offer, slot = 1, capacity = 1) =>
    pool.query(
      "INSERT INTO rider_assignments(order_id,rider_id,offer_id,slot,active_capacity) VALUES ($1,$2,$3,$4,$5)",
      [order.id, rider, offer.id, slot, capacity],
    );
  await assign(a, r, o);
  await assert.rejects(assign(a, other, await offer(a, other)), {
    code: "23505",
    constraint: "active_order_assignment",
  });
  const next = await offer(b, r);
  await assert.rejects(assign(b, r, next), {
    code: "23505",
    constraint: "active_rider_slot",
  });
  await assert.rejects(assign(b, r, next, 2), { code: "23514" });
  await assert.rejects(assign(b, r, next, 2, 2), { code: "23503" });
  await pool.query(
    "UPDATE rider_assignments SET released_at=clock_timestamp(),active_capacity=NULL,release_reason='delivered'",
  );
  await assign(b, r, next);
});

test("planned queue and offer scans can use the partial indexes", async (t) => {
  const { pool } = await isolated(t);
  const db = await pool.connect();
  try {
    await db.query("BEGIN");
    // Check index eligibility on empty tables, not optimizer costs at production scale.
    await db.query("SET LOCAL enable_seqscan = off");
    for (const [index, sql] of [
      [
        "due_jobs",
        "SELECT id FROM dispatch_jobs WHERE status='pending' AND run_at<=now() ORDER BY run_at,id LIMIT 10 FOR UPDATE SKIP LOCKED",
      ],
      [
        "expired_leases",
        "SELECT id FROM dispatch_jobs WHERE status='claimed' AND lease_until<=now() ORDER BY lease_until,id LIMIT 10",
      ],
      [
        "due_offers",
        "SELECT id FROM rider_offers WHERE status='open' AND expires_at<=now() ORDER BY expires_at LIMIT 10",
      ],
    ]) {
      const result = await db.query("EXPLAIN (FORMAT JSON) " + sql);
      assert.ok(JSON.stringify(result.rows).includes(index), index);
    }
  } finally {
    await db.query("ROLLBACK");
    db.release();
  }
});

import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import {
  fixture,
  expectCode,
  pay,
  paymentEvent,
  signed,
} from "./order-fixture.js";

async function accepted(f) {
  const { id } = await expectCode(f.create(), 201);
  await expectCode(pay(f, id), 200);
  await expectCode(f.change(id, "ACCEPTED"), 200);
  return id;
}
async function history(f, id) {
  const rows = await f.rows(
    "SELECT version,status FROM order_status_history WHERE order_id=$1 ORDER BY version",
    id,
  );
  rows.forEach((row, i) => assert.equal(row.version, i));
  return rows.map((r) => r.status);
}
async function assign(f, id) {
  const [offer] = await f.rows(
    `INSERT INTO rider_offers(order_id,rider_id,status,accepted_at)
   VALUES ($1,$2,'accepted',statement_timestamp()) RETURNING id`,
    id,
    f.rider.id,
  );
  await f.rows(
    "INSERT INTO rider_assignments(order_id,rider_id,offer_id,slot,active_capacity) VALUES ($1,$2,$3,1,2)",
    id,
    f.rider.id,
    offer.id,
  );
}

test("Phase 2 smoke: actors, replayable creation, payment gate, signed confirmation and atomic READY", async (t) => {
  const f = await fixture(t, { useConfiguredWebhook: true });
  const order = await expectCode(f.create("smoke"), 201);
  const { id } = order;
  assert.deepEqual(await expectCode(f.create("smoke"), 201), order);
  assert.equal((await expectCode(f.get(id), 200)).status, "PLACED");
  await expectCode(f.change(id, "ACCEPTED"), 409);
  const event = signed(f, paymentEvent(id));
  await expectCode(f.call("payments/webhook", event), 200);
  await expectCode(f.call("payments/webhook", event), 409);
  assert.equal(
    (await expectCode(f.change(id, "ACCEPTED"), 200)).status,
    "ACCEPTED",
  );
  const ready = await expectCode(f.change(id, "READY"), 200);
  assert.deepEqual(
    await f.rows("SELECT order_id,status,order_version FROM dispatch_jobs"),
    [{ order_id: id, status: "pending", order_version: 2 }],
  );
  assert.equal(ready.payment_status, "confirmed");
  assert.equal(ready.total, 500);
  assert.equal(ready.status, "READY");
  assert.deepEqual(await expectCode(f.get(id), 200), {
    ...ready,
    rider_id: null,
  });
  assert.deepEqual(await history(f, id), ["PLACED", "ACCEPTED", "READY"]);
  assert.deepEqual(await expectCode(f.create("smoke"), 201), order);
});

test("reject invalid, forged, skipped, backward and unauthorized changes", async (t) => {
  const f = await fixture(t);
  const { id } = await expectCode(f.create(), 201);
  await expectCode(f.change(randomUUID(), "READY"), 404);
  await expectCode(f.change(id, "PAID"), 400);
  await expectCode(
    f.call("orders/" + id + "/status", {
      actor: f.restaurant,
      body: { status: "ACCEPTED", paid_at: "now" },
    }),
    400,
  );
  await expectCode(f.change(id, "READY"), 409);
  for (const actor of [f.customer, f.otherRestaurant, f.admin])
    await expectCode(f.change(id, "ACCEPTED", actor), 403);
  await expectCode(f.change(id, "CANCELLED", f.otherCustomer), 403);
  await expectCode(f.change(id, "CANCELLED", f.otherRestaurant), 403);
  await expectCode(pay(f, id), 200);
  await expectCode(f.change(id, "ACCEPTED"), 200);
  await expectCode(f.change(id, "CANCELLED", f.customer), 409);
  await expectCode(f.change(id, "READY", f.customer), 403);
  await expectCode(f.change(id, "READY"), 200);
  await expectCode(f.change(id, "ACCEPTED"), 409);
  await expectCode(f.change(id, "PICKED_UP", f.rider), 403);
  assert.deepEqual(await history(f, id), ["PLACED", "ACCEPTED", "READY"]);
});

test("customer cancellation remains terminal after payment, replay and restaurant attempts", async (t) => {
  const f = await fixture(t);
  const { id } = await expectCode(f.create(), 201);
  await expectCode(f.change(id, "CANCELLED", f.customer), 200);
  const payload = signed(f, paymentEvent(id));
  assert.deepEqual(await expectCode(f.call("payments/webhook", payload), 200), {
    outcome: "reconcile",
  });
  await expectCode(f.call("payments/webhook", payload), 409);
  await expectCode(f.change(id, "ACCEPTED"), 409);
  await expectCode(f.change(id, "READY"), 409);
  assert.deepEqual(await f.rows("SELECT status,paid_at FROM orders"), [
    { status: "CANCELLED", paid_at: null },
  ]);
  assert.deepEqual(await f.rows("SELECT outcome,reason FROM payment_events"), [
    { outcome: "reconcile", reason: "cancelled" },
  ]);
  assert.deepEqual(await history(f, id), ["PLACED", "CANCELLED"]);
  assert.deepEqual(await f.rows("SELECT * FROM dispatch_jobs"), []);
});

test("restaurant cancellation invalidates a lease and open offer, releases the slot and preserves confirmation", async (t) => {
  const f = await fixture(t);
  const id = await accepted(f);
  await expectCode(f.change(id, "READY"), 200);
  await assign(f, id);
  await f.rows(
    "INSERT INTO rider_offers(order_id,rider_id) VALUES ($1,$2)",
    id,
    f.otherRider.id,
  );
  await f.rows(
    "UPDATE dispatch_jobs SET status='claimed',worker_id='fixture',claim_token=gen_random_uuid(),lease_until=now()+interval '1 minute'",
  );
  const result = await expectCode(f.change(id, "CANCELLED"), 200);
  assert.equal(result.payment_status, "confirmed");
  await expectCode(f.change(id, "CANCELLED"), 409);
  assert.deepEqual(
    await f.rows(
      "SELECT status,worker_id,claim_token,lease_until FROM dispatch_jobs",
    ),
    [
      {
        status: "cancelled",
        worker_id: null,
        claim_token: null,
        lease_until: null,
      },
    ],
  );
  assert.deepEqual(
    await f.rows(
      "SELECT status FROM rider_offers WHERE rider_id=$1",
      f.otherRider.id,
    ),
    [{ status: "cancelled" }],
  );
  assert.deepEqual(
    await f.rows(
      "SELECT release_reason,active_capacity FROM rider_assignments",
    ),
    [{ release_reason: "cancelled", active_capacity: null }],
  );
  await expectCode(f.change(id, "PICKED_UP", f.rider), 403);
  assert.deepEqual(await history(f, id), [
    "PLACED",
    "ACCEPTED",
    "READY",
    "CANCELLED",
  ]);
});

test("assigned rider alone picks up and delivers, 10 concurrent delivery attempts release once", async (t) => {
  const f = await fixture(t);
  const id = await accepted(f);
  await expectCode(f.change(id, "READY"), 200);
  await assign(f, id);
  await f.rows(
    "UPDATE dispatch_jobs SET status='completed',completed_at=clock_timestamp()",
  );
  await expectCode(f.get(id, f.otherRider), 403);
  await expectCode(f.get(id, f.rider), 200);
  await expectCode(f.change(id, "PICKED_UP", f.otherRider), 403);
  await expectCode(f.change(id, "DELIVERED", f.rider), 409);
  await expectCode(f.change(id, "PICKED_UP", f.rider), 200);
  await expectCode(f.change(id, "CANCELLED"), 409);
  await expectCode(f.change(id, "DELIVERED", f.otherRider), 403);
  f.barrier(10);
  const results = await Promise.all(
    Array.from({ length: 10 }, () => f.change(id, "DELIVERED", f.rider)),
  );
  assert.equal(results.filter((r) => r.code === 200).length, 1);
  assert.equal(results.filter((r) => r.code === 409).length, 9);
  const released = await f.rows(
    "SELECT released_at::text,release_reason,active_capacity FROM rider_assignments",
  );
  assert.equal(released.length, 1);
  assert.ok(released[0].released_at);
  assert.equal(released[0].release_reason, "delivered");
  assert.equal(released[0].active_capacity, null);
  await expectCode(f.change(id, "DELIVERED", f.rider), 409);
  await expectCode(f.change(id, "CANCELLED"), 409);
  assert.deepEqual(
    await f.rows(
      "SELECT released_at::text,release_reason,active_capacity FROM rider_assignments",
    ),
    released,
  );
  assert.deepEqual(await history(f, id), [
    "PLACED",
    "ACCEPTED",
    "READY",
    "PICKED_UP",
    "DELIVERED",
  ]);
});

test("20 simultaneous READY attempts commit one history row and pending job", async (t) => {
  const f = await fixture(t);
  const id = await accepted(f);
  f.barrier(20);
  const results = await Promise.all(
    Array.from({ length: 20 }, () => f.change(id, "READY")),
  );
  assert.equal(results.filter((r) => r.code === 200).length, 1);
  assert.equal(results.filter((r) => r.code === 409).length, 19);
  assert.deepEqual(
    await f.rows("SELECT status,order_version FROM dispatch_jobs"),
    [{ status: "pending", order_version: 2 }],
  );
  assert.deepEqual(await history(f, id), ["PLACED", "ACCEPTED", "READY"]);
});

test("concurrent restaurant cancellation and READY leave no live work", async (t) => {
  const f = await fixture(t);
  const id = await accepted(f);
  f.barrier(2);
  const [cancel, ready] = await Promise.all([
    f.change(id, "CANCELLED"),
    f.change(id, "READY"),
  ]);
  t.diagnostic(`Cancellation ${cancel.code}, READY ${ready.code}`);
  assert.equal(cancel.code, 200);
  assert.ok([200, 409].includes(ready.code));
  assert.equal((await f.get(id)).data.status, "CANCELLED");
  assert.deepEqual(
    await history(f, id),
    ready.code === 200
      ? ["PLACED", "ACCEPTED", "READY", "CANCELLED"]
      : ["PLACED", "ACCEPTED", "CANCELLED"],
  );
  assert.deepEqual(
    await f.rows("SELECT status FROM dispatch_jobs"),
    ready.code === 200 ? [{ status: "cancelled" }] : [],
  );
});

test("concurrent payment and restaurant acceptance serialize at the paid gate", async (t) => {
  const f = await fixture(t);
  const { id } = await expectCode(f.create(), 201);
  f.barrier(2);
  const [payment, attempt] = await Promise.all([
    pay(f, id),
    f.change(id, "ACCEPTED"),
  ]);
  t.diagnostic(`Payment ${payment.code}, initial acceptance ${attempt.code}`);
  assert.equal(payment.code, 200);
  assert.ok([200, 409].includes(attempt.code));
  if (attempt.code === 409) await expectCode(f.change(id, "ACCEPTED"), 200);
  assert.deepEqual(
    await f.rows("SELECT status,paid_at<=accepted_at AS legal FROM orders"),
    [{ status: "ACCEPTED", legal: true }],
  );
  assert.deepEqual(await history(f, id), ["PLACED", "ACCEPTED"]);
});

test("failed queue insertion rolls back READY, timestamp, version and history", async (t) => {
  const f = await fixture(t);
  const id = await accepted(f);
  await f.rows(
    "ALTER TABLE dispatch_jobs ADD CONSTRAINT forced_failure CHECK(false)",
  );
  await expectCode(f.change(id, "READY"), 500);
  assert.deepEqual(await f.rows("SELECT status,version,ready_at FROM orders"), [
    { status: "ACCEPTED", version: 1, ready_at: null },
  ]);
  assert.deepEqual(await history(f, id), ["PLACED", "ACCEPTED"]);
  assert.deepEqual(await f.rows("SELECT * FROM dispatch_jobs"), []);
});

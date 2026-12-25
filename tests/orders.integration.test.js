import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { fixture, expectCode } from "./order-fixture.js";

test("customer identity, delivery, monetary validation and read authorization", async (t) => {
  const f = await fixture(t);
  const headers = { "Idempotency-Key": "key" };
  await expectCode(f.call("orders", { body: f.input, headers }), 401);
  await expectCode(f.create("key", f.input, f.restaurant), 403);
  await expectCode(f.call("orders", { body: f.input, actor: f.customer }), 400);
  await expectCode(f.create("   "), 400);
  for (const patch of [
    { total: 0 },
    { total: -5 },
    { total: 1.2 },
    { total: "500" },
    { total: 2147483648 },
    { delivery: { lat: 91, lng: 0 } },
    { delivery: { lat: 0, lng: -181 } },
    { status: "ACCEPTED" },
    { paid_at: "now" },
    { customer_id: f.otherCustomer.id },
  ]) {
    await expectCode(f.create("key", { ...f.input, ...patch }), 400);
  }
  await expectCode(
    f.create("key", { ...f.input, restaurant_id: randomUUID() }),
    404,
  );
  assert.equal((await f.rows("SELECT * FROM order_idempotency")).length, 0);
  const order = await expectCode(f.create("key"), 201);
  assert.equal(order.status, "PLACED");
  assert.equal(order.total, 500);
  assert.equal(order.payment_status, "unconfirmed");
  assert.equal(order.customer_id, f.customer.id);
  assert.equal(order.restaurant_id, f.restaurant.id);
  for (const actor of [f.customer, f.restaurant, f.admin]) {
    const saved = await expectCode(f.get(order.id, actor), 200);
    assert.deepEqual(saved, { ...order, rider_id: null });
  }
  for (const actor of [f.otherCustomer, f.otherRestaurant, f.rider])
    await expectCode(f.get(order.id, actor), 403);
  await expectCode(f.get(randomUUID()), 404);
  await expectCode(f.get("bad"), 400);
});

test("idempotency compares normalized fields, scopes keys to customer and defaults delivery to profile", async (t) => {
  const f = await fixture(t);
  const order = await expectCode(f.create("same"), 201);
  const reordered = {
    delivery: { lng: 72.58, lat: 23.03 },
    total: 500,
    restaurant_id: f.restaurant.id,
  };
  assert.deepEqual(await expectCode(f.create("same", reordered), 201), order);
  await expectCode(f.create("same", { ...f.input, total: 501 }), 409);
  const other = await expectCode(
    f.create("same", f.input, f.otherCustomer),
    201,
  );
  assert.notEqual(other.id, order.id);
  const profile = await expectCode(
    f.create("profile", { restaurant_id: f.restaurant.id, total: 500 }),
    201,
  );
  assert.equal(
    (
      await f.rows(
        "SELECT 1 FROM orders o JOIN customers c ON c.id=o.customer_id WHERE o.id=$1 AND o.delivery_lat=c.lat AND o.delivery_lng=c.lng",
        profile.id,
      )
    ).length,
    1,
  );
});

test("failed initial history insert rolls back order and key", async (t) => {
  const f = await fixture(t);
  await f.rows(
    "ALTER TABLE order_status_history ADD CONSTRAINT forced_failure CHECK(false)",
  );
  await expectCode(f.create("fail"), 500);
  assert.equal((await f.rows("SELECT * FROM orders")).length, 0);
  assert.equal((await f.rows("SELECT * FROM order_idempotency")).length, 0);
});

test("25 overlapping creations commit exactly one order, reservation and initial history", async (t) => {
  const f = await fixture(t);
  f.barrier(25);
  const responses = await Promise.all(
    Array.from({ length: 25 }, () => expectCode(f.create("parallel"), 201)),
  );
  for (const response of responses) assert.deepEqual(response, responses[0]);
  for (const table of ["orders", "order_idempotency", "order_status_history"]) {
    assert.equal((await f.rows("SELECT * FROM " + table)).length, 1);
  }
});

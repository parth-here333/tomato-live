import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { fixture, expectCode, paymentEvent, signed } from "./order-fixture.js";

const path = "payments/webhook";

test("signature rejects missing, malformed, nonhex, truncated, stale, future and byte-altered requests", async (t) => {
  const f = await fixture(t);
  const { id } = await expectCode(f.create(), 201);
  const event = paymentEvent(id);
  const { body, headers } = signed(f, event);
  const header = headers["X-Signature"];
  const time = Math.floor(Date.now() / 1000);
  for (const bad of [
    "",
    "broken",
    header.slice(0, -1),
    header + "0",
    header.slice(0, -1) + "Z",
    header.replace("t=", "t=0"),
    header + ",v1=abc",
    "t=" + time + ",v1=" + "0".repeat(64),
  ]) {
    await expectCode(
      f.call(path, { body, headers: bad ? { "X-Signature": bad } : {} }),
      401,
    );
  }
  for (const at of [time - 310, time + 310])
    await expectCode(f.call(path, signed(f, event, at)), 401);
  await expectCode(f.call(path, { headers, body: body + " " }), 401);
  await expectCode(f.call(path, { headers, body: "{" }), 401);
  await expectCode(f.call(path, signed(f, "{")), 400);
  await expectCode(f.call(path, signed(f, " ".repeat(33000))), 413);
  assert.equal((await f.rows("SELECT paid_at FROM orders"))[0].paid_at, null);
  assert.equal((await f.rows("SELECT * FROM payment_events")).length, 0);
});

test("signed events require an existing order, supported type, ID and exact positive integer total", async (t) => {
  const f = await fixture(t);
  const { id } = await expectCode(f.create(), 201);
  const event = paymentEvent(id);
  for (const patch of [
    { id: " " },
    { id: 42 },
    { type: "payment.failed" },
    ...[0, -1, 0.5, "500"].map((amount) => ({
      data: { order_id: id, amount },
    })),
  ]) {
    await expectCode(f.call(path, signed(f, { ...event, ...patch })), 400);
  }
  await expectCode(f.call(path, signed(f, paymentEvent(randomUUID()))), 404);
  await expectCode(
    f.call(path, signed(f, { ...event, data: { ...event.data, amount: 501 } })),
    409,
  );
  assert.equal((await f.rows("SELECT paid_at FROM orders"))[0].paid_at, null);
  assert.equal((await f.rows("SELECT * FROM payment_events")).length, 0);
});

test("valid raw whitespace and reordered fields confirm once, new event IDs preserve original payment", async (t) => {
  const f = await fixture(t);
  const { id } = await expectCode(f.create(), 201);
  const raw =
    JSON.stringify(
      {
        data: { amount: 500, order_id: id },
        type: "payment.succeeded",
        id: "evt_001",
      },
      null,
      2,
    ) + "\n";
  const payload = signed(f, raw);
  assert.deepEqual(await expectCode(f.call(path, payload), 200), {
    outcome: "confirmed",
  });
  const before = await f.rows(
    "SELECT paid_at::text,updated_at::text,status FROM orders",
  );
  assert.ok(before[0].paid_at);
  assert.equal(before[0].status, "PLACED");
  await expectCode(f.call(path, payload), 409);
  await expectCode(f.call(path, signed(f, paymentEvent(id))), 409);
  assert.deepEqual(
    await f.rows("SELECT paid_at::text,updated_at::text,status FROM orders"),
    before,
  );
  assert.deepEqual(
    (await f.rows("SELECT outcome FROM payment_events ORDER BY outcome")).map(
      (r) => r.outcome,
    ),
    ["confirmed", "reconcile"],
  );
});

test("20 overlapping identical signed requests yield 1 confirmation and 19 rejected replays", async (t) => {
  const f = await fixture(t);
  const { id } = await expectCode(f.create(), 201);
  const payload = signed(f, paymentEvent(id));
  f.barrier(20);
  const results = await Promise.all(
    Array.from({ length: 20 }, () => f.call(path, payload)),
  );
  assert.equal(results.filter((r) => r.code === 200).length, 1);
  assert.equal(
    results.filter(
      (r) => r.code === 409 && r.data.error.code === "EVENT_REPLAY",
    ).length,
    19,
  );
  assert.deepEqual(await f.rows("SELECT outcome FROM payment_events"), [
    { outcome: "confirmed" },
  ]);
  assert.equal(
    (await f.rows("SELECT * FROM orders WHERE paid_at IS NOT NULL")).length,
    1,
  );
});

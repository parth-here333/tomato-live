import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { dispatchFixture } from "./dispatch-fixture.js";
import { expectCode, pay } from "./order-fixture.js";
import { createTokens } from "../src/modules/auth/tokens.js";
import { executeTools } from "../src/modules/support/tools.js";

const fn = (name, args = {}) => ({ functionCall: { name, args } });
const output = (...parts) => ({
  body: { candidates: [{ finishReason: "STOP", content: { parts } }] },
});
const simulated = async (_, input) =>
  output(
    fn(
      /late|waiting|long/.test(input)
        ? "get_delay_analysis"
        : "get_order_tracking",
    ),
  );
async function fixture(t, provider = simulated) {
  const f = await dispatchFixture(t, {
    riders: 1,
    customers: 2,
    supportProvider: provider,
    ai: {
      key: "fake-secret",
      enabled: true,
      provider: "gemini",
      model: "gemini-test",
      timeout: 1000,
    },
  });
  const admin = {
    token: await createTokens(f.config.jwt).issue(randomUUID(), "admin"),
  };
  async function create(actor = f.customer) {
    return (
      await expectCode(
        f.call("orders", {
          actor,
          headers: { "Idempotency-Key": randomUUID() },
          body: {
            restaurant_id: f.restaurant.id,
            total: 500,
            delivery: { lat: 23.02, lng: 72 },
          },
        }),
        201,
      )
    ).id;
  }
  const id = await create();
  const ask = (
    question = "Where is my order?",
    actor = f.customer,
    order_id = id,
  ) => f.call("support/ask", { actor, body: { order_id, question } });
  const ops = (actor = admin, key = id) =>
    f.call("admin/orders/" + key + "/delay", { actor });
  return { ...f, create, id, ask, ops, admin, rider: f.actors.riders[0] };
}

test("support rejects invalid and foreign requests before any provider call, admin only delay", async (t) => {
  const provider = t.mock.fn(simulated);
  const f = await fixture(t, provider);
  for (const [actor, code] of [
    [null, 401],
    [{ token: "bad" }, 401],
    [f.restaurant, 403],
    [f.rider, 403],
    [f.admin, 403],
    [f.actors.customers[1], 403],
  ])
    await expectCode(f.ask(undefined, actor), code);
  for (const q of [" ", "a".repeat(501), "refund this", null])
    await expectCode(f.ask(q), 400);
  await expectCode(f.ask(undefined, f.customer, "invalid"), 400);
  await expectCode(f.ask(undefined, f.customer, randomUUID()), 404);
  assert.equal(provider.mock.callCount(), 0);
  for (const a of [f.customer, f.restaurant, f.rider])
    await expectCode(f.ops(a), 403);
  await expectCode(f.ops(null), 401);
  await expectCode(f.ops(f.admin, randomUUID()), 404);
  const ops = await expectCode(f.ops(), 200);
  assert.equal(ops.classification, "NO_DELAY_DETECTED");
  assert.equal(ops.stage, "payment");
  assert.ok(!JSON.stringify(ops).includes(f.customer.id));
  await assert.rejects(
    executeTools(
      f.pool,
      { role: "customer", id: f.actors.customers[1].id },
      f.id,
      ["get_order_status"],
      f.config,
      f.gateway,
    ),
    { status: 404 },
  );
});

test(
  "simulated support smoke with actual dispatch worker batch, live tracking ETA and delivery",
  { timeout: 15000 },
  async (t) => {
    const f = await fixture(t);
    const { id, rider } = f;
    const ask = async (q, status, pattern) => {
      const answer = await expectCode(f.ask(q), 200);
      assert.equal(answer.order_id, id);
      assert.equal(answer.source, "simulated");
      assert.equal(answer.status, status);
      assert.match(answer.answer, pattern);
      return answer;
    };
    const first = await ask(
      "Where is my order?",
      "PLACED",
      /confirmation is pending/,
    );
    assert.equal(first.eta_seconds, null);
    t.diagnostic(JSON.stringify(first));
    await expectCode(pay(f, id), 200);
    await ask(
      "Has the restaurant accepted my order?",
      "PLACED",
      /awaiting restaurant/,
    );
    await expectCode(f.change(id, "ACCEPTED"), 200);
    await ask("Where is my food?", "ACCEPTED", /has accepted/);
    await expectCode(f.change(id, "READY"), 200);
    const waiting = await ask("Why is it late?", "READY", /awaiting a rider/);
    assert.equal(waiting.delay_reason, null);
    assert.match(waiting.answer, /within/);
    await f.rows(
      "UPDATE orders SET ready_at=clock_timestamp()-interval '180 seconds' WHERE id=$1",
      id,
    );
    const late = await ask(
      "Why is delivery taking so long?",
      "READY",
      /assignment window/,
    );
    assert.equal(late.delay_reason, "WAITING_FOR_RIDER");
    t.diagnostic(JSON.stringify(late));
    assert.deepEqual(await f.batch(), ["offered"]);
    const [offer] = (await f.offers(rider)).data.offers;
    await f.expire(offer.offer_id);
    const expired = await expectCode(f.ops(), 200);
    assert.equal(expired.classification, "RIDER_OFFER_EXPIRED");
    assert.equal(expired.evidence.expired_offer_count, 1);
    assert.ok(expired.evidence.dispatch_attempts >= 1);
    await f.batch();
    await f.due();
    await f.batch();
    const [next] = (await f.offers(rider)).data.offers;
    await expectCode(f.accept(rider, next.offer_id), 200);
    await ask("Has a rider been assigned?", "READY", /pickup is pending/);
    await expectCode(f.location(rider, { lat: 23.001, lng: 72 }), 200);
    await expectCode(f.change(id, "PICKED_UP", rider), 200);
    await expectCode(f.location(rider, { lat: 23.01, lng: 72 }), 200);
    const stream = await f.request("/api/orders/" + id + "/track", {
      headers: { authorization: "Bearer " + f.customer.token },
      signal: globalThis.AbortSignal.timeout(5000),
    });
    const reader = stream.body
      .pipeThrough(new globalThis.TextDecoderStream())
      .getReader();
    let frame = "";
    while (!frame.includes("\n\n")) frame += (await reader.read()).value;
    const tracking = JSON.parse(frame.split("data: ")[1]);
    const eta = await ask("What is my delivery ETA?", "PICKED_UP", /picked up/);
    assert.equal(eta.eta_seconds, tracking.eta_seconds);
    assert.equal(eta.estimated_arrival_at, tracking.estimated_arrival_at);
    assert.ok(eta.eta_seconds > 0);
    t.diagnostic(JSON.stringify(eta));
    await reader.cancel();
    await f.rows(
      "UPDATE riders SET last_seen_at=clock_timestamp()-interval '60 seconds'",
    );
    assert.equal(
      (await expectCode(f.ops(), 200)).classification,
      "RIDER_LOCATION_STALE",
    );
    assert.equal(
      (
        await ask(
          "Where is my food?",
          "PICKED_UP",
          /location is currently unavailable/,
        )
      ).eta_seconds,
      null,
    );
    await f.rows("UPDATE riders SET lat=NULL,lng=NULL,last_seen_at=NULL");
    assert.equal(
      (
        await ask(
          "When will my order arrive?",
          "PICKED_UP",
          /ETA is currently unavailable/,
        )
      ).eta_seconds,
      null,
    );
    await expectCode(f.change(id, "DELIVERED", rider), 200);
    const done = await ask("Where is my order?", "DELIVERED", /delivered at/);
    assert.equal(done.eta_seconds, 0);
    assert.ok(
      done.answer.includes(
        (
          await f.rows("SELECT delivered_at FROM orders")
        )[0].delivered_at.toISOString(),
      ),
    );
    assert.equal(
      (await expectCode(f.ops(), 200)).classification,
      "NOT_APPLICABLE",
    );
    await expectCode(f.ask(undefined, f.actors.customers[1]), 403);
  },
);

test("multiple authorized calls refresh after inference, ignore invented prose and cross-account prompts", async (t) => {
  let f;
  const provider = async (_, input) => {
    assert.equal(input, "where is my order");
    await expectCode(f.change(f.id, "CANCELLED", f.customer), 200);
    return output(
      fn("get_order_status"),
      fn("get_order_timeline"),
      fn("get_order_tracking"),
      { text: "DELIVERED ETA 99 traffic accident refund" },
    );
  };
  f = await fixture(t, provider);
  const other = await f.create(f.actors.customers[1]);
  const result = await expectCode(f.ask("Where is my order? " + other), 200);
  assert.equal(result.source, "simulated");
  assert.equal(result.status, "CANCELLED");
  assert.ok(result.timeline.cancelled);
  assert.equal(result.eta_seconds, null);
  assert.doesNotMatch(result.answer, /DELIVERED|99|traffic|refund|accident/);
  assert.ok(!JSON.stringify(result).includes(other));
});

test("invalid plans and provider failures use grounded fallback with sanitized diagnostics", async (t) => {
  const log = t.mock.method(console, "warn", () => {});
  let reply;
  const provider = t.mock.fn(async () => reply());
  const f = await fixture(t, provider);
  f.config.ai.timeout = 25;
  const foreign = await f.create(f.actors.customers[1]);
  const tool = fn("get_order_status");
  const cases = [
    () => output(fn("run_sql")),
    () => output(fn("constructor")),
    () => output(fn("get_order_status", { order_id: foreign })),
    () => output(fn("get_order_status", { sql: "DROP" })),
    () => output(tool, tool),
    () => output(tool, tool, tool, tool, tool),
    () => output(),
    () => output({ text: "DELIVERED" }),
    () => ({ body: null }),
    () => ({ http: 429 }),
    () => ({ http: 403 }),
    () => ({ http: 503 }),
    () => {
      throw Error("fake-secret");
    },
    () => new Promise(() => {}),
  ];
  for (reply of cases) {
    const result = await expectCode(f.ask(), 200);
    assert.equal(result.source, "fallback");
    assert.equal(result.status, "PLACED");
    assert.equal(result.eta_seconds, null);
    assert.doesNotMatch(
      JSON.stringify(result),
      /fake-secret|DELIVERED|run_sql/,
    );
  }
  reply = () => output(tool);
  assert.equal(
    (await expectCode(f.ask("Why is it late?"), 200)).source,
    "fallback",
  );
  f.config.ai.key = "";
  const noKey = await expectCode(f.ask(), 200);
  assert.equal(noKey.source, "fallback");
  assert.equal(provider.mock.callCount(), cases.length + 1);
  const logs = JSON.stringify(log.mock.calls.map((c) => c.arguments));
  assert.match(logs, /timeout/);
  assert.match(logs, /missing_key/);
  assert.match(logs, /http_429/);
  assert.doesNotMatch(logs, /fake-secret|DROP|Bearer/);
});

test("database failure cannot be masked by model output or fallback", async (t) => {
  const f = await fixture(t);
  t.mock.method(f.pool, "query", async () => {
    throw Error("private connection details");
  });
  const result = await expectCode(f.ask(), 503);
  assert.doesNotMatch(JSON.stringify(result), /private|PLACED/);
});

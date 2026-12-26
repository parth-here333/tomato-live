import test from "node:test";
import assert from "node:assert/strict";
import { classify } from "../src/modules/support/delay.js";
import { intent } from "../src/modules/support/answer.js";
import { gemini, parseCalls } from "../src/modules/support/gemini.js";

test("each stage requires an elapsed threshold and terminal states stop classification", () => {
  const limits = {
    payment: 300,
    acceptance: 180,
    preparation: 1200,
    assignment: 120,
    pickup: 600,
    delivery: 1800,
  };
  const base = { observed_at: new Date(3600000), fresh: true };
  const assigned = { assignment_id: "a" };
  for (const [status, field, seconds, code, extra] of [
    ["PLACED", "created_at", 300, "PAYMENT_PENDING"],
    ["PLACED", "paid_at", 180, "RESTAURANT_ACCEPTANCE_PENDING"],
    ["ACCEPTED", "accepted_at", 1200, "RESTAURANT_PREPARATION_DELAY"],
    ["READY", "ready_at", 120, "WAITING_FOR_RIDER"],
    ["READY", "ready_at", 120, "RIDER_OFFER_EXPIRED", { expired_count: 2 }],
    ["READY", "assigned_at", 600, "RIDER_PICKUP_DELAY", assigned],
    ["PICKED_UP", "picked_up_at", 1800, "DELIVERY_DELAY", assigned],
  ]) {
    const check = (ms) =>
      classify(
        { ...base, status, ...extra, [field]: new Date(3600000 - ms) },
        limits,
      );
    assert.equal(check(seconds * 1000 - 1).classification, "NO_DELAY_DETECTED");
    assert.equal(check(seconds * 1000).classification, code);
    assert.equal(check(seconds * 1000).elapsed_seconds, seconds);
    assert.equal(check(-1).classification, "INSUFFICIENT_DATA");
  }
  for (const status of ["DELIVERED", "CANCELLED"])
    assert.equal(classify({ status }, limits).classification, "NOT_APPLICABLE");
  assert.equal(
    classify({ status: "ACCEPTED" }, limits).classification,
    "INSUFFICIENT_DATA",
  );
  const stale = {
    ...base,
    ...assigned,
    status: "PICKED_UP",
    last_seen_at: new Date(0),
    fresh: false,
    picked_up_at: new Date(3500000),
  };
  assert.equal(classify(stale, limits).classification, "RIDER_LOCATION_STALE");
  assert.equal(classify(stale, limits).delayed, false);
  assert.equal(
    classify({ ...stale, picked_up_at: new Date(0) }, limits).classification,
    "DELIVERY_DELAY",
  );
});

test("question vocabulary covers core variations without passing identifiers or arbitrary text", () => {
  for (const question of [
    "Where is my order?",
    "Where is my food?",
    "Has my rider picked up my order?",
    "When will my order arrive?",
    "What is my delivery ETA?",
    "Why is my order late?",
    "Why is delivery taking so long?",
    "Has the restaurant accepted my order?",
    "Has a rider been assigned?",
  ])
    assert.ok(intent(question).supported);
  assert.equal(
    intent(
      "Where is my order? jane@example.org 123.45 Bearer abcdef a1234567-aaaa-4444-8123-aaaaaaa12a34",
    ).input,
    "where is my order",
  );
  assert.equal(intent("Please refund me").supported, false);
});

test("native Gemini REST payload declares only scoped functions, no secrets in URL or model prompt", async (t) => {
  t.mock.method(globalThis, "fetch", async (url, options) => {
    assert.equal(
      url,
      "https://generativelanguage.googleapis.com/v1beta/models/gemini-test:generateContent",
    );
    assert.equal(options.headers["x-goog-api-key"], "fake-secret");
    assert.ok(!options.body.includes("fake-secret"));
    const request = JSON.parse(options.body);
    assert.equal(request.toolConfig.functionCallingConfig.mode, "ANY");
    const names = request.tools[0].functionDeclarations;
    assert.equal(names.length, 4);
    for (const fn of names) assert.deepEqual(fn.parameters.properties, {});
    return {
      ok: true,
      json: async () => ({
        candidates: [
          {
            finishReason: "STOP",
            content: {
              parts: [
                { functionCall: { name: "get_order_tracking", args: {} } },
              ],
            },
          },
        ],
      }),
    };
  });
  const result = await gemini(
    { model: "gemini-test", key: "fake-secret" },
    "where is my food",
  );
  assert.deepEqual(parseCalls(result.body), ["get_order_tracking"]);
});

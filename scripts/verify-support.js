// Intentionally outside test discovery. Use only after checking the AI Studio tier.
import test from "node:test";
import assert from "node:assert/strict";
import { dispatchFixture } from "../tests/dispatch-fixture.js";
import { expectCode } from "../tests/order-fixture.js";

if (
  !process.argv.includes("--confirmed-free-tier") ||
  !process.env.GEMINI_API_KEY?.trim() ||
  process.env.AI_ENABLED === "false"
) {
  throw new Error(
    "Live check requires an enabled key and confirmed unbilled Free Tier project",
  );
}
test(
  "live Gemini support on an isolated synthetic READY order",
  { timeout: 140000 },
  async (t) => {
    const f = await dispatchFixture(t, { riders: 0, customers: 2 });
    const id = await f.ready();
    await f.rows(
      "UPDATE orders SET ready_at=clock_timestamp()-($1::int+1)*interval '1 second' WHERE id=$2",
      f.config.delays.assignment,
      id,
    );
    await expectCode(
      f.call("support/ask", {
        actor: f.actors.customers[1],
        body: { question: "Where is my order?", order_id: id },
      }),
      403,
    );
    const results = [];
    for (const question of ["Where is my order?", "Why is it late?"]) {
      const start = Date.now();
      const result = await expectCode(
        f.call("support/ask", {
          actor: f.customer,
          body: { question, order_id: id },
        }),
        200,
      );
      const { source, status, answer, delay_reason } = result;
      t.diagnostic(
        JSON.stringify({
          question,
          source,
          status,
          answer,
          delay_reason,
          ms: Date.now() - start,
        }),
      );
      results.push(result);
    }
    assert.ok(
      results.every(
        (r) =>
          r.source === "gemini" &&
          r.status === "READY" &&
          r.eta_seconds === null &&
          r.estimated_arrival_at === null,
      ),
    );
    assert.equal(results[1].delay_reason, "WAITING_FOR_RIDER");
  },
);

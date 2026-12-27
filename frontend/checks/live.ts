import { scenario, sim } from "../src/scenarios.ts";
import { move, s } from "../src/session.ts";
import { logs } from "../src/api.ts";
import assert from "node:assert/strict";
const native = globalThis.fetch;
globalThis.fetch = (path, options) =>
  native("http://127.0.0.1:" + (process.env.PORT || 3000) + path, options);
s.speed = 8;
const timer = setInterval(move, 5000);
try {
  for (const i of process.argv.slice(2).map(Number)) {
    sim.index = i;
    await scenario();
    console.log(i, sim.steps, sim.error);
    assert.equal(sim.error, "");
    if (i === 0) {
      assert.equal(s.data!.orders[0].status, "DELIVERED");
      assert.equal(
        s.data!.riders.reduce((a, b) => a + b.used, 0),
        0,
      );
      console.log("SSE frames", logs.filter((l) => l.method === "SSE").length);
    }
  }
} finally {
  clearInterval(timer);
}

import test from "node:test";
import assert from "node:assert/strict";
import { checkTransition } from "../src/modules/orders/transitions.js";

test("all role and lifecycle combinations permit only the seven authorized edges plus customer cancellation", () => {
  const lifecycle = [
    "PLACED",
    "ACCEPTED",
    "READY",
    "PICKED_UP",
    "DELIVERED",
    "CANCELLED",
  ];
  const expected = new Set([
    "restaurant PLACED ACCEPTED",
    "restaurant ACCEPTED READY",
    "rider READY PICKED_UP",
    "rider PICKED_UP DELIVERED",
    "restaurant PLACED CANCELLED",
    "restaurant ACCEPTED CANCELLED",
    "restaurant READY CANCELLED",
    "customer PLACED CANCELLED",
  ]);
  for (const role of ["customer", "restaurant", "rider", "admin"]) {
    for (const status of lifecycle)
      for (const target of lifecycle) {
        const edge = [role, status, target].join(" ");
        const attempt = () =>
          checkTransition(
            {
              status,
              customer_id: "c",
              restaurant_id: "r",
              paid_at: new Date(),
            },
            { role, id: role[0] },
            target,
            "r",
          );
        if (expected.has(edge)) assert.doesNotThrow(attempt, edge);
        else
          assert.throws(
            attempt,
            (err) => [403, 409].includes(err.status),
            edge,
          );
      }
  }
});

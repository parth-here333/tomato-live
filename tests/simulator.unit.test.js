import test from "node:test";
import assert from "node:assert/strict";
import { stats } from "../scripts/simulator/metrics.js";
import { random } from "../scripts/simulator/local.js";

test("nearest rank retains tail samples and reports empty distributions explicitly", () => {
  assert.deepEqual(stats([]), { count: 0 });
  assert.deepEqual(stats([4, 1, 5, 2, 3]), {
    count: 5,
    min: 1,
    mean: 3,
    p50: 3,
    p95: 5,
    p99: 5,
    max: 5,
  });
  const sorted = stats(Array.from({ length: 100 }, (_, i) => 100 - i));
  assert.equal(sorted.p95, 95);
  assert.equal(sorted.p99, 99);
});
test("seeded actor and journey random sequences replay without changing token randomness", () => {
  const sequence = (seed) => Array.from({ length: 100 }, random(seed));
  assert.deepEqual(sequence(42), sequence(42));
  assert.notDeepEqual(sequence(42), sequence(43));
});

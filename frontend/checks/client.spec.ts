import { test } from "node:test";
import assert from "node:assert/strict";
import { advance, distance, total, center } from "../src/catalog.ts";
import { api, sanitize, track, logs } from "../src/api.ts";
test("integer paise and bounded movement", () => {
  assert.equal(total({ 0: 2, 1: 1 }), 84700);
  const p = { lat: 23.025, lng: 72.58 };
  assert.ok(Math.abs(distance(center, advance(center, p, 60)) - 60) < 0.1);
  assert.deepEqual(advance(center, p, 3000), p);
});
test("inspector masks nested credentials", () => {
  assert.doesNotMatch(
    sanitize({
      riders: [{ token: "value" }],
      question: "value",
      api_key: "value",
      signature: "value",
    }),
    /value/,
  );
});
test("authenticated streaming reassembles split frames and records no headers", async (t) => {
  const actor = { id: "test", token: "private" };
  const data =
    "event: status\ndata: " + JSON.stringify({ status: "DELIVERED" }) + "\n\n";
  t.mock.method(
    globalThis,
    "fetch",
    async (path: string, opts: RequestInit) => {
      assert.equal(
        new Headers(opts.headers).get("authorization"),
        "Bearer private",
      );
      assert.ok(!path.includes(actor.token));
      return new Response(
        new ReadableStream({
          start(c) {
            for (const piece of [data.slice(0, 18), data.slice(18)])
              c.enqueue(new TextEncoder().encode(piece));
            c.close();
          },
        }),
      );
    },
  );
  let status = "";
  await track(
    "test",
    actor,
    new AbortController().signal,
    (t) => (status = t.status),
  );
  assert.equal(status, "DELIVERED");
  assert.ok(!JSON.stringify(logs).includes("private"));
});
test("retry preserves the same order key and reports server rejection", async (t) => {
  const keys: string[] = [];
  t.mock.method(globalThis, "fetch", async (_: string, opts: RequestInit) => {
    keys.push(new Headers(opts.headers).get("Idempotency-Key")!);
    if (keys.length === 1) throw Error();
    return Response.json(
      { error: { message: "Quota" } },
      { status: 429, headers: { "Retry-After": "10" } },
    );
  });
  for (let i = 0; i < 2; i++)
    await assert.rejects(
      api("/api/orders", undefined, {}, "same"),
      i ? /Retry in 10/ : /unreachable/,
    );
  assert.deepEqual(keys, ["same", "same"]);
});

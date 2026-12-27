import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { URL } from "node:url";

// Synthetic data only. Never read production credentials or follow redirects.
export const evaluationSecret = "whsec_aiopen_r2_test";
export async function smoke(
  origin,
  {
    loopback = false,
    local = false,
    gemini = false,
    quota = false,
    publicDemo = false,
  } = {},
) {
  const url = new URL(origin);
  if (
    url.origin !== origin ||
    ((local || loopback) && url.hostname !== "127.0.0.1") ||
    (url.protocol !== "https:" &&
      !((local || loopback) && url.hostname === "127.0.0.1"))
  )
    throw Error("Expected deployment origin");
  const signal = globalThis.AbortSignal.timeout(180000);
  async function request(
    path,
    {
      actor,
      body,
      headers = {},
      code = 200,
      method = body ? "POST" : "GET",
    } = {},
  ) {
    const result = await globalThis.fetch(origin + path, {
      signal,
      redirect: "error",
      method,
      headers: {
        ...(actor && { Authorization: "Bearer " + actor.token }),
        ...(body && { "Content-Type": "application/json" }),
        ...headers,
      },
      body: body && JSON.stringify(body),
    });
    if (publicDemo)
      console.log(
        method,
        path.replace(/[0-9a-f-]{36}/gi, ":id"),
        result.status,
      );
    assert.equal(
      result.status,
      code,
      method + " " + path + " returned " + result.status,
    );
    return result;
  }
  const json = async (...args) => (await request(...args)).json();
  assert.equal((await json("/health")).status, "ok");
  assert.equal((await json("/ready")).status, "ready");
  assert.match(await (await request("/docs")).text(), /^openapi: 3/);
  for (const [method, name] of [
    ...(publicDemo
      ? []
      : [
          ["GET", "state"],
          ["POST", "payment"],
        ]),
    ["GET", "quota"],
    ["POST", "quota"],
  ])
    await request("/api/demo/" + name, { method, code: 404 });
  if (publicDemo) {
    for (const path of [
      "/",
      "/customer",
      "/customer/cart",
      "/operations",
      "/operations/dispatch",
      "/restaurant",
      "/rider",
      "/simulation",
      "/track",
    ])
      assert.match(await (await request(path)).text(), /src="\/assets\//);
    assert.equal(
      (await request("/food.png")).headers.get("content-type"),
      "image/png",
    );
    await request("/api/invalid", { code: 404 });
    await request("/api/demo/state", { code: 401 });
    await request("/api/demo/payment", { method: "POST", code: 401 });
    const session = async () => {
      const r = await request("/api/demo/session", { body: {} });
      return {
        ...(await r.json()),
        headers: { "X-Demo-Session": r.headers.get("X-Demo-Session") },
      };
    };
    const a = await session(),
      b = await session();
    const shop = a.restaurants[0].id;
    const createDemo = (actor) => ({
      actor,
      body: { restaurant_id: shop, total: 900 },
      headers: { "Idempotency-Key": randomUUID() },
    });
    await request("/api/orders", { ...createDemo(b.customers[0]), code: 404 });
    const demo = await json("/api/orders", {
      ...createDemo(a.customers[0]),
      code: 201,
    });
    const body = { order_id: demo.id };
    await request("/api/demo/payment", {
      actor: b.customers[0],
      body,
      code: 403,
    });
    assert.equal(
      (await json("/api/demo/payment", { actor: a.customers[0], body }))
        .outcome,
      "confirmed",
    );
    assert.equal(
      (await json("/api/demo/state", { headers: b.headers })).orders.length,
      0,
    );
    const state = () =>
      globalThis.fetch(origin + "/api/demo/state", {
        signal,
        redirect: "error",
        headers: a.headers,
      });
    const burst = await Promise.all(Array.from({ length: 8 }, state));
    const limited = burst.find((r) => r.status === 429);
    assert.ok(limited && Number(limited.headers.get("Retry-After")) === 1);
    await sleep(1200);
    assert.equal(
      (await json("/api/demo/state", { headers: a.headers })).orders[0].id,
      demo.id,
    );
    console.log("Scoped Redis quota 429 and reset 200");
    await json("/api/orders/" + demo.id + "/status", {
      actor: a.customers[0],
      body: { status: "CANCELLED" },
    });
  }
  const near = { lat: 23.0225, lng: 72.5714 };
  const actors = (riders, restaurants, customers) =>
    json("/api/eval/actors", {
      body: { riders, restaurants, customers, near, rider_capacity: 2 },
    });
  const {
    riders: [rider, far],
    customers: [customer, other],
    restaurants: [restaurant],
  } = await actors(2, 1, 2);
  assert.equal(rider.capacity, 2);
  const riderPath = "/api/riders/" + rider.id;
  const ping = (lat) =>
    json(riderPath + "/location", { actor: rider, body: { ...near, lat } });
  await ping(near.lat);
  await json("/api/riders/" + far.id + "/location", {
    actor: far,
    body: { ...near, lat: 23.05 },
  });
  const create = {
    actor: customer,
    body: {
      restaurant_id: restaurant.id,
      total: 500,
      delivery: { ...near, lat: 23.05 },
    },
    headers: { "Idempotency-Key": randomUUID() },
    code: 201,
  };
  const order = await json("/api/orders", create);
  assert.ok(order.id && order.total === 500 && order.status === "PLACED");
  assert.equal((await json("/api/orders", create)).id, order.id);
  const path = "/api/orders/" + order.id;
  await request(path, { code: 401 });
  await request(path + "/track", { actor: other, code: 403 });
  const read = () => json(path, { actor: customer });
  const body = {
    id: randomUUID(),
    type: "payment.succeeded",
    data: { order_id: order.id, amount: order.total },
  };
  const t = Math.floor(Date.now() / 1000);
  const hmac = createHmac("sha256", evaluationSecret)
    .update(t + "." + JSON.stringify(body))
    .digest("hex");
  const payment = {
    body,
    headers: { "X-Signature": "t=" + t + ",v1=" + hmac },
  };
  assert.equal(
    (await json("/api/payments/webhook", payment)).outcome,
    "confirmed",
  );
  assert.equal(
    (await json("/api/payments/webhook", { ...payment, code: 409 })).error.code,
    "EVENT_REPLAY",
  );
  const change = (status, actor = restaurant) =>
    json(path + "/status", { actor, body: { status } });
  await change("ACCEPTED");
  await change("READY");
  let offer;
  for (let i = 0; i < 15 && !offer; i++) {
    await sleep(500);
    const response = await request(riderPath + "/offers", { actor: rider });
    assert.ok(response.headers.has("ratelimit-remaining"));
    offer = (await response.json()).offers.find((o) => o.order_id === order.id);
  }
  assert.ok(offer?.offer_id, "Expected an offer on an isolated fleet");
  assert.deepEqual(Object.keys(offer).sort(), ["offer_id", "order_id"]);
  await json(riderPath + "/offers/" + offer.offer_id + "/accept", {
    actor: rider,
    method: "POST",
  });
  assert.equal((await read()).rider_id, rider.id);
  const stream = await request(path + "/track", { actor: customer });
  assert.match(stream.headers.get("content-type"), /text\/event-stream/);
  const reader = stream.body
    .pipeThrough(new globalThis.TextDecoderStream())
    .getReader();
  let buffer = "";
  async function until(match) {
    for (;;) {
      while (!buffer.includes("\n\n")) {
        const { done, value } = await reader.read();
        assert.ok(!done, "Premature stream end");
        buffer += value;
      }
      const index = buffer.indexOf("\n\n");
      const data = buffer
        .slice(0, index)
        .split("\n")
        .find((l) => l.startsWith("data:"));
      buffer = buffer.slice(index + 2);
      if (data) {
        const value = JSON.parse(data.slice(5));
        if (match(value)) return value;
      }
    }
  }
  try {
    await until((v) => v.rider?.id === rider.id);
    await change("PICKED_UP", rider);
    const first = await until((v) => v.status === "PICKED_UP");
    await ping(23.035);
    const moved = await until((v) => v.rider?.lat === 23.035);
    assert.ok(moved.eta_seconds > 0 && moved.eta_seconds < first.eta_seconds);
    if (publicDemo)
      await request("/api/support/ask", {
        actor: other,
        body: { question: "Where is my order?", order_id: order.id },
        code: 403,
      });
    for (const question of ["Where is my order?", "Why is it late?"]) {
      const answer = await json("/api/support/ask", {
        actor: customer,
        body: { order_id: order.id, question },
      });
      if (publicDemo)
        console.log({
          question,
          source: answer.source,
          status: answer.status,
          eta: answer.eta_seconds,
          delay: answer.delay_reason,
        });
      assert.equal(answer.status, "PICKED_UP");
      assert.equal(answer.eta_seconds, moved.eta_seconds);
      assert.equal(answer.source, gemini ? "gemini" : "fallback");
    }
    await change("DELIVERED", rider);
    await until((v) => v.status === "DELIVERED");
  } finally {
    await reader.cancel();
  }
  const final = await read();
  assert.equal(final.status, "DELIVERED");
  assert.equal(final.rider_id, null);
  if (local) {
    const batch = await actors(100, 10, 50);
    for (const [role, n] of [
      ["riders", 100],
      ["restaurants", 10],
      ["customers", 50],
    ]) {
      assert.equal(batch[role].length, n);
      assert.ok(
        batch[role].every(
          (a) => a.id && a.token && (role !== "riders" || a.capacity === 2),
        ),
      );
    }
  }
  if (local || quota) {
    const limited = await request("/api/orders", { ...create, code: 429 });
    const seconds = Number(limited.headers.get("retry-after"));
    assert.ok(seconds > 0 && seconds <= 60);
    assert.equal(limited.headers.get("ratelimit-limit"), "2");
    if (quota) {
      await sleep(seconds * 1000 + 100);
      assert.equal((await json("/api/orders", create)).id, order.id);
      console.log(JSON.stringify({ event: "quota_reset_verified", seconds }));
    }
  }
  console.log(
    JSON.stringify({ event: "delivery_smoke_passed", local, gemini }),
  );
}
if (import.meta.main)
  await smoke(process.argv[2], {
    publicDemo: process.argv.includes("--public-demo"),
    quota: process.argv.includes("--quota"),
    gemini: process.argv.includes("--gemini"),
    local: process.argv.includes("--local"),
    loopback: process.argv.includes("--loopback"),
  });

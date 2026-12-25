import express from "express";
import assert from "node:assert/strict";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { createApp } from "../src/app.js";
import { createTokens } from "../src/modules/auth/tokens.js";
import { serve } from "./http.js";
import { isolated } from "./database.js";

export async function fixture(t, { useConfiguredWebhook = false } = {}) {
  const { pool, config } = await isolated(t);
  config.evalEnabled = true;
  config.jwt.secret = randomBytes(48).toString("hex");
  if (!useConfiguredWebhook || !config.payment.secret)
    config.payment = {
      secret: randomBytes(32).toString("hex"),
      tolerance: 300,
    };
  // Let every HTTP request reach the server before any competing handler runs.
  const harness = express();
  let gate;
  function barrier(count) {
    gate = { ...Promise.withResolvers(), remaining: count };
  }
  harness.use(async (req, res, next) => {
    if (gate?.remaining) {
      if (--gate.remaining === 0) gate.resolve();
      await gate.promise;
    }
    next();
  });
  harness.use(createApp(async () => ({}), undefined, { pool, config }));
  const request = await serve(t, harness);
  async function call(path, { actor, body, headers = {} } = {}) {
    const response = await request("/api/" + path, {
      method: body === undefined ? "GET" : "POST",
      headers: {
        "content-type": "application/json",
        ...(actor && { authorization: "Bearer " + actor.token }),
        ...headers,
      },
      body: typeof body === "string" ? body : JSON.stringify(body),
    });
    return { code: response.status, data: await response.json() };
  }
  const batch = await call("eval/actors", {
    body: {
      customers: 2,
      restaurants: 2,
      riders: 2,
      rider_capacity: 2,
      near: { lat: 23, lng: 72 },
    },
  });
  assert.equal(batch.code, 200);
  const {
    customers: [customer, otherCustomer],
    restaurants: [restaurant, otherRestaurant],
    riders: [rider, otherRider],
  } = batch.data;
  const admin = {
    token: await createTokens(config.jwt).issue(randomUUID(), "admin"),
  };
  const input = {
    restaurant_id: restaurant.id,
    total: 500,
    delivery: { lat: 23.03, lng: 72.58 },
  };
  const create = (key = randomUUID(), body = input, actor = customer) =>
    call("orders", { actor, body, headers: { "Idempotency-Key": key } });
  const get = (id, actor = customer) => call("orders/" + id, { actor });
  const change = (id, status, actor = restaurant) =>
    call("orders/" + id + "/status", { body: { status }, actor });
  const rows = async (sql, ...args) => (await pool.query(sql, args)).rows;
  return {
    barrier,
    pool,
    config,
    call,
    customer,
    otherCustomer,
    restaurant,
    otherRestaurant,
    rider,
    otherRider,
    admin,
    input,
    create,
    get,
    change,
    rows,
  };
}

export async function expectCode(action, code) {
  const response = await action;
  assert.equal(response.code, code, JSON.stringify(response.data));
  if (code >= 400) assert.ok(response.data.error.code);
  return response.data;
}

export function paymentEvent(id, eventId = randomUUID()) {
  return {
    id: eventId,
    type: "payment.succeeded",
    data: { order_id: id, amount: 500 },
  };
}

export function signed(f, event, at = Math.floor(Date.now() / 1000)) {
  const body = typeof event === "string" ? event : JSON.stringify(event);
  const mac = createHmac("sha256", f.config.payment.secret)
    .update(at + "." + body)
    .digest("hex");
  return { body, headers: { "X-Signature": "t=" + at + ",v1=" + mac } };
}

export function pay(f, id) {
  return f.call("payments/webhook", signed(f, paymentEvent(id)));
}

import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import express from "express";
import { z } from "zod";
import { createTokens } from "../src/modules/auth/tokens.js";
import {
  allowRoles,
  authenticate,
  requireOwner,
} from "../src/middleware/auth.js";
import {
  validate,
  jsonBody,
  notFound,
  handleError,
} from "../src/middleware/http.js";
import { serve } from "./http.js";

const settings = {
  secret: randomBytes(48).toString("hex"),
  issuer: "test",
  audience: "test-api",
  ttl: 60,
};
const tokens = createTokens(settings);

async function failure(response, status) {
  assert.equal(response.status, status);
  const body = await response.json();
  assert.deepEqual(Object.keys(body), ["error"]);
  assert.deepEqual(Object.keys(body.error).sort(), [
    "code",
    "details",
    "message",
  ]);
  assert.ok(Array.isArray(body.error.details));
  assert.doesNotMatch(JSON.stringify(body), /sensitive|SELECT |stack/);
}

test("Bearer auth enforces all four role policies and actor ownership on isolated HTTP routes", async (t) => {
  const app = express();
  const roles = ["customer", "restaurant", "rider", "admin"];
  for (const role of roles)
    app.get(
      "/" + role + "/:id",
      authenticate(tokens),
      allowRoles(role),
      requireOwner((req) => req.params.id),
      (req, res) => res.json(req.actor),
    );
  app.use(handleError);
  const request = await serve(t, app);
  const id = randomUUID();
  for (const role of roles) {
    const headers = {
      authorization: "Bearer " + (await tokens.issue(id, role)),
    };
    for (const target of roles) {
      const result = await request("/" + target + "/" + id, { headers });
      if (target === role) assert.deepEqual(await result.json(), { id, role });
      else await failure(result, 403);
    }
    await failure(
      await request("/" + role + "/" + randomUUID(), { headers }),
      403,
    );
  }
  const expired = await createTokens({ ...settings, ttl: -1 }).issue(
    id,
    "rider",
  );
  const wrong = await createTokens({
    ...settings,
    secret: randomBytes(32).toString("hex"),
  }).issue(id, "rider");
  for (const authorization of [
    "",
    "Basic abc",
    "Bearer a b",
    "Bearer invalid",
    "Bearer " + expired,
    "Bearer " + wrong,
  ]) {
    const response = await request("/rider/" + id, {
      headers: authorization ? { authorization } : {},
    });
    assert.equal(response.headers.get("www-authenticate"), "Bearer");
    await failure(response, 401);
  }
});

test("route-scoped parsing, validated inputs and sanitized error responses", async (t) => {
  const app = express();
  app.post(
    "/test/:id",
    jsonBody,
    validate({
      params: z.object({ id: z.uuid() }),
      query: z.object({ limit: z.coerce.number().int().positive() }),
      headers: z.object({ "x-test": z.string() }),
      body: z.object({ n: z.number() }),
    }),
    (req, res) => res.json(req.validated.query),
  );
  app.get("/failure/:code", (req) => {
    throw Object.assign(Error("sensitive SELECT text"), {
      code: req.params.code,
    });
  });
  app.use(notFound);
  app.use(handleError);
  const request = await serve(t, app);
  const path = "/test/" + randomUUID() + "?limit=2";
  const post = (body, url = path, headers = { "x-test": "yes" }) =>
    request(url, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body,
    });
  assert.deepEqual(await (await post('{"n":1}')).json(), { limit: 2 });
  for (const body of ["{", "{}"]) await failure(await post(body), 400);
  await failure(await post('{"n":1}', path, {}), 400);
  await failure(await post('{"n":1}', "/test/invalid?limit=-1"), 400);
  await failure(await post("x".repeat(33000)), 413);
  await failure(await request("/absent"), 404);
  for (const [code, status] of [
    ["23505", 409],
    ["unknown", 500],
    ["ECONNREFUSED", 503],
  ])
    await failure(await request("/failure/" + code), status);
});

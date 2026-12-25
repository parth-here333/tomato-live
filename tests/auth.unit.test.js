import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { createTokens } from "../src/modules/auth/tokens.js";
import { readConfig } from "../src/config/env.js";

test("JWT requires the configured issuer, audience, signature, expiry and recognized identity", async () => {
  const settings = {
    secret: randomBytes(48).toString("hex"),
    issuer: "test",
    audience: "api",
    ttl: 60,
  };
  const tokens = createTokens(settings);
  const id = randomUUID();
  const signed = await tokens.issue(id, "customer");
  assert.deepEqual(await tokens.verify(signed), { id, role: "customer" });
  for (const patch of [
    { issuer: "other" },
    { audience: "other" },
    { secret: randomBytes(48).toString("hex") },
  ]) {
    await assert.rejects(
      createTokens({ ...settings, ...patch }).verify(signed),
    );
  }
  const expired = await createTokens({ ...settings, ttl: -1 }).issue(
    id,
    "customer",
  );
  await assert.rejects(tokens.verify(expired), { code: "ERR_JWT_EXPIRED" });
  assert.throws(() => tokens.issue(id, "owner"));
  assert.throws(
    () => readConfig({ ENABLE_EVAL_ENDPOINTS: "true" }),
    /JWT_SECRET/,
  );
});

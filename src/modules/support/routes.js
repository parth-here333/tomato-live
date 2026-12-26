import { z } from "zod";
import { setTimeout, clearTimeout } from "node:timers";
import { authenticate, allowRoles } from "../../middleware/auth.js";
import { ApiError, validate, jsonBody } from "../../middleware/http.js";
import { createTokens } from "../auth/tokens.js";
import { getOrder } from "../orders/orders.js";
import { classify } from "./delay.js";
import { executeTools, snapshot } from "./tools.js";
import { gemini, plan } from "./gemini.js";
import { intent, render } from "./answer.js";

const id = z.uuid().toLowerCase();
const body = z.strictObject({
  order_id: id,
  question: z.string().trim().min(1).max(500),
});
const unavailable = () =>
  new ApiError(503, "UNAVAILABLE", "Order support unavailable");

async function ask(pool, actor, request, config, gateway, provider, signal) {
  const { order_id, question } = request;
  await getOrder(pool, order_id, actor);
  signal.throwIfAborted();
  const { input, delay, supported } = intent(question);
  if (!supported)
    throw new ApiError(
      400,
      "UNSUPPORTED_QUESTION",
      "Ask about order progress, arrival or delays.",
    );
  const { source, requested } = await plan(config.ai, input, delay, provider);
  signal.throwIfAborted();
  // The response contract always needs status and ETA. De-duplicate the
  // server-required calls with the model's plan before executing any tools.
  const names = [
    ...new Set([...requested, "get_order_status", "get_order_tracking"]),
  ];
  const results = await executeTools(
    pool,
    actor,
    order_id,
    names,
    config,
    gateway,
  );
  if (source === "gemini")
    console.log(
      JSON.stringify({
        event: "support_tools",
        model: config.ai.model,
        requested,
        executed: Object.keys(results),
      }),
    );
  return render(order_id, results, source);
}

async function bounded(work, timeout) {
  let timer;
  const controller = new globalThis.AbortController();
  try {
    return await Promise.race([
      work(controller.signal),
      new Promise((_, reject) => {
        timer = setTimeout(() => {
          controller.abort();
          reject(unavailable());
        }, timeout);
      }),
    ]);
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw unavailable();
  } finally {
    clearTimeout(timer);
  }
}

export function registerSupport(app, pool, config, provider = gemini) {
  const auth = config?.jwt?.secret
    ? authenticate(createTokens(config.jwt))
    : () => {
        throw unavailable();
      };
  app.post(
    "/api/support/ask",
    auth,
    allowRoles("customer"),
    app.locals.limit("support"),
    jsonBody,
    validate({ body }),
    async (req, res) => {
      const result = await bounded(
        (signal) =>
          ask(
            pool,
            req.actor,
            req.validated.body,
            config,
            app.locals.tracking,
            provider,
            signal,
          ),
        config.ai.timeout + 5000,
      );
      res.set("Cache-Control", "no-store").json(result);
    },
  );
  app.get(
    "/api/admin/orders/:id/delay",
    auth,
    allowRoles("admin"),
    app.locals.limit("general"),
    validate({ params: z.object({ id }) }),
    async (req, res) => {
      const row = await bounded(
        () => snapshot(pool, req.validated.params.id, req.actor),
        5000,
      );
      res.set("Cache-Control", "no-store").json(classify(row, config.delays));
    },
  );
}

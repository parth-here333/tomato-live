import { registerWebhook } from "./modules/payments/webhook.js";
import { registerOrders } from "./modules/orders/routes.js";
import { notFound, handleError } from "./middleware/http.js";
import { fileURLToPath } from "node:url";
import { registerActors } from "./modules/auth/actors.js";
import express from "express";

export function createApp(
  check,
  isClosing = () => false,
  { pool, config } = {},
) {
  const app = express();
  app.disable("x-powered-by");

  app.get("/health", (req, res) => {
    res.json({ status: "ok" });
  });

  app.get("/ready", async (req, res) => {
    res.set("Cache-Control", "no-store");
    try {
      const { postgres, redis } = isClosing() ? {} : await check();
      if (!isClosing() && postgres && redis)
        return res.json({ status: "ready" });
    } catch {
      // Keep infrastructure errors out of HTTP responses.
    }
    if (isClosing()) res.set("Connection", "close");
    res.status(503).json({ status: "unavailable" });
  });

  app.get("/docs", (req, res) => {
    res
      .type("text/yaml")
      .sendFile(fileURLToPath(import.meta.resolve("../docs/openapi.yaml")));
  });
  if (config?.evalEnabled) registerActors(app, pool, config.jwt);
  registerWebhook(app, pool, config?.payment);
  registerOrders(app, pool, config?.jwt);
  app.use(notFound);
  app.use(handleError);
  return app;
}

import { limiter } from "./middleware/limits.js";
import { registerSupport } from "./modules/support/routes.js";
import { createGateway } from "./modules/tracking/gateway.js";
import { createGeo } from "./modules/riders/geo.js";
import { registerRiders } from "./modules/riders/routes.js";
import { registerWebhook } from "./modules/payments/webhook.js";
import { registerOrders } from "./modules/orders/routes.js";
import { notFound, handleError } from "./middleware/http.js";
import { fileURLToPath } from "node:url";
import { registerActors } from "./modules/auth/actors.js";
import express from "express";

export function createApp(
  check,
  isClosing = () => false,
  { pool, config, redis, supportProvider } = {},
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
  const geo =
    redis && config?.dispatch ? createGeo(redis, config.dispatch) : undefined;
  app.set("trust proxy", false);
  app.locals.limit = limiter(redis, geo?.connect, config);
  app.locals.tracking = createGateway(
    pool,
    redis,
    config,
    isClosing,
    geo?.connect,
  );
  registerRiders(app, pool, geo, config);
  if (config?.evalEnabled)
    registerActors(app, pool, config.jwt, geo, config.actorRandom);
  registerWebhook(app, pool, config?.payment);
  registerOrders(app, pool, config?.jwt);
  registerSupport(app, pool, config, supportProvider);
  app.use(notFound);
  app.use(handleError);
  return app;
}

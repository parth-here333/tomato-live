import { registerDemo } from "./modules/demo/routes.js";
import { limiter } from "./middleware/limits.js";
import { registerSupport } from "./modules/support/routes.js";
import { createGateway } from "./modules/tracking/gateway.js";
import { createGeo } from "./modules/riders/geo.js";
import { registerRiders } from "./modules/riders/routes.js";
import { registerWebhook } from "./modules/payments/webhook.js";
import { registerOrders } from "./modules/orders/routes.js";
import { notFound, handleError } from "./middleware/http.js";
import { URL, fileURLToPath } from "node:url";
import { registerActors } from "./modules/auth/actors.js";
import express from "express";

export function createApp(
  check,
  isClosing = () => false,
  { pool, config, redis, supportProvider } = {},
) {
  const app = express();
  app.disable("x-powered-by");
  if (config?.production)
    app.use((req, res, next) => {
      const start = Date.now();
      res.once("close", () => {
        const route = req.route?.path;
        if (typeof route !== "string" || !route.startsWith("/api/")) return;
        const status = res.statusCode;
        const ms = Date.now() - start;
        if (status >= 400 || ms >= 1000 || route.endsWith("/track"))
          console.log(JSON.stringify({ event: "request", route, status, ms }));
      });
      next();
    });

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
  app.set("trust proxy", config?.trustedProxy || false);
  if (config?.production && config.trackerOrigin) {
    app.use("/api/orders/:id/track", (req, res, next) => {
      res.vary("Origin");
      if (req.get("Origin") === config.trackerOrigin) {
        res.set("Access-Control-Allow-Origin", config.trackerOrigin);
        if (req.method === "OPTIONS")
          return res
            .set({
              "Access-Control-Allow-Methods": "GET",
              "Access-Control-Allow-Headers": "Authorization",
            })
            .sendStatus(204);
      }
      next();
    });
  }
  app.locals.limit = limiter(redis, geo?.connect, config);
  app.locals.tracking = createGateway(
    pool,
    redis,
    config,
    isClosing,
    geo?.connect,
  );
  registerRiders(app, pool, geo, config);
  const capture =
    config?.localDemo || config?.publicDemo
      ? registerDemo(app, pool, redis, geo, config, check)
      : undefined;
  if (config?.evalEnabled)
    registerActors(
      app,
      pool,
      config.jwt,
      geo,
      config.actorRandom,
      config.localDemo ? capture : undefined,
    );
  registerWebhook(app, pool, config?.payment);
  registerOrders(app, pool, config?.jwt);
  registerSupport(app, pool, config, supportProvider);
  if (config?.production) {
    const root = fileURLToPath(new URL("../frontend/dist/", import.meta.url));
    app.use(
      "/assets",
      express.static(root + "assets", {
        index: false,
        immutable: true,
        maxAge: "1y",
      }),
    );
    app.get("/tomato.svg", (req, res) => res.sendFile(root + "tomato.svg"));
    app.get("/food.png", (req, res) => res.sendFile(root + "food.png"));
    app.get(
      [
        "/",
        "/track",
        "/customer{/*path}",
        "/restaurant{/*path}",
        "/rider{/*path}",
        "/operations{/*path}",
        "/simulation",
      ],
      (req, res) => {
        res.set({
          "Referrer-Policy": "no-referrer",
          "Content-Security-Policy":
            "frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
        });
        res.sendFile(root + "index.html");
      },
    );
  }
  app.use(notFound);
  app.use(handleError);
  return app;
}

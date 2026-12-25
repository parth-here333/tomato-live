import express from "express";

export function createApp(check, isClosing = () => false) {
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

  return app;
}

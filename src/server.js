import { clearTimeout, setTimeout } from "node:timers";
import { once } from "node:events";
import { createServer } from "node:http";
import { createApp } from "./app.js";
import { readConfig } from "./config/env.js";
import { createServices } from "./config/services.js";

export async function start(config, initialize = createServices) {
  let services;
  let server, app;
  let closing = false;
  let workerUntil = process.send ? 0 : Infinity;
  const heartbeat = () => {
    workerUntil =
      Date.now() +
      Math.max(30000, config.dispatch.pollMs * 3, config.dispatch.leaseMs * 2);
  };

  async function shutdown() {
    if (closing) return;
    closing = true;
    process.off("message", heartbeat);
    process.off("disconnect", shutdown);
    console.log(JSON.stringify({ event: "shutdown_started" }));
    // Keep this timer referenced even if cleanup has no active I/O handles.
    const deadline = setTimeout(() => {
      console.error(JSON.stringify({ event: "shutdown_timeout" }));
      process.exit(1);
    }, config.shutdownTimeoutMs);

    try {
      app?.locals.tracking.close();
      if (server?.listening) {
        await new Promise((resolve) => server.close(resolve));
      }
      await services?.close();
      console.log(JSON.stringify({ event: "shutdown_complete" }));
    } catch {
      console.error(JSON.stringify({ event: "shutdown_failed" }));
      process.exitCode = 1;
    } finally {
      clearTimeout(deadline);
      process.off("SIGINT", shutdown);
      process.off("SIGTERM", shutdown);
    }
  }

  try {
    services = await initialize(config);
    app = createApp(
      async () => {
        const state = await services.check();
        return Date.now() < workerUntil ? state : {};
      },
      () => closing,
      {
        pool: services.pool,
        redis: services.redis,
        config,
      },
    );
    server = createServer(app);
    server.listen(config.port, config.production ? "0.0.0.0" : "127.0.0.1");
    await once(server, "listening");
    if (process.send) {
      process.on("message", heartbeat);
      process.once("disconnect", shutdown);
      process.send("listening");
    }
    process.on("SIGINT", shutdown);
    process.on("SIGTERM", shutdown);
    console.log(
      JSON.stringify({ event: "listening", port: server.address().port }),
    );
  } catch {
    console.error(JSON.stringify({ event: "startup_failed" }));
    process.exitCode = 1;
    await shutdown();
  }
}

if (import.meta.main) {
  let config;
  try {
    config = readConfig();
  } catch (error) {
    // readConfig only reports fixed setting names, never environment values.
    console.error(
      JSON.stringify({
        event: "invalid_configuration",
        message: error.message,
      }),
    );
    process.exitCode = 1;
  }
  if (config) await start(config);
}

import { spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { createServer } from "node:net";
import { readConfig } from "../src/config/env.js";
const children = new Set();
let closing = false;
function stop(code = 0) {
  if (closing) return;
  closing = true;
  process.exitCode = code;
  for (const child of children) child.kill("SIGTERM");
}
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => stop());
function run(command, args, background = false, options = {}) {
  if (closing) throw Error("Startup stopped");
  const child = spawn(command, args, {
    stdio: "inherit",
    detached: background,
    ...options,
  });
  children.add(child);
  return new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", (code) => {
      children.delete(child);
      if (background && !closing) {
        console.error(command, "exited unexpectedly");
        stop(1);
      }
      if (code && !background) reject(Error(command + " failed"));
      else resolve();
    });
    if (background) child.once("spawn", resolve);
  });
}
function free(port) {
  return new Promise((resolve, reject) => {
    const socket = createServer();
    socket.once("error", () =>
      reject(
        Error(
          "Port " +
            port +
            " in use. Stop the existing process before running demo.",
        ),
      ),
    );
    socket.listen(port, "127.0.0.1", () => socket.close(resolve));
  });
}
async function demo() {
  const { port, postgres, redis, payment } = readConfig();
  if (
    ![postgres.host, redis.host].every((h) =>
      ["127.0.0.1", "localhost"].includes(h),
    ) ||
    process.env.NODE_ENV === "production"
  )
    throw Error("Local development only");
  if (!payment.secret || !process.env.JWT_SECRET)
    throw Error("Configure JWT and webhook secrets in .env");
  if (!existsSync("frontend/node_modules/vite/bin/vite.js"))
    throw Error(
      "Install frontend dependencies first with npm ci --prefix frontend",
    );
  await free(port);
  await free(5173);
  if (
    spawnSync("pgrep", [
      "-f",
      "^([^ ]*/)?node .*src/workers/dispatch[.]js( |$)",
    ]).status === 0
  )
    throw Error(
      "Existing dispatch worker detected. Stop it first or use individual commands.",
    );
  console.log("Checking PostgreSQL and Redis…");
  await run("docker", ["compose", "up", "-d", "--no-recreate", "--wait"]);
  await run(process.execPath, ["src/db/migrate.js"]);
  await run(process.execPath, ["src/server.js"], true, {
    env: {
      ...process.env,
      NODE_ENV: "development",
      ENABLE_EVAL_ENDPOINTS: "true",
      ENABLE_LOCAL_DEMO: "true",
      AI_ENABLED: "false",
    },
  });
  const waitFor = async (url) => {
    for (let i = 0; i < 50 && !closing; i++) {
      if (
        await globalThis
          .fetch(url, { signal: globalThis.AbortSignal.timeout(1500) })
          .then((r) => r.ok)
          .catch(() => false)
      )
        return;
      await sleep(300);
    }
    throw Error("Readiness failed for " + url);
  };
  await waitFor("http://127.0.0.1:" + port + "/ready");
  await run(process.execPath, ["src/workers/dispatch.js"], true);
  await run(process.execPath, ["node_modules/vite/bin/vite.js"], true, {
    cwd: "frontend",
    env: {
      PATH: process.env.PATH,
      PORT: String(port),
      NODE_ENV: "development",
    },
  });
  await waitFor("http://127.0.0.1:5173/");
  console.log(
    "\nTomato → http://127.0.0.1:5173   •   Ctrl+C stops this session. Compose stays up.\n",
  );
}
demo().catch((error) => {
  if (!closing) console.error(error.message);
  stop(1);
});

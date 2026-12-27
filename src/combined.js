import { fork } from "node:child_process";
import { setTimeout } from "node:timers";
import { URL } from "node:url";
import { readConfig } from "./config/env.js";

function supervise(config) {
  const children = new Set();
  let stopping = false;
  function stop(signal, failed = false) {
    if (failed) process.exitCode = 1;
    if (stopping) return;
    stopping = true;
    for (const child of children) child.kill(signal);
    setTimeout(() => {
      for (const child of children) {
        process.exitCode = 1;
        child.kill("SIGKILL");
      }
    }, config.shutdownTimeoutMs + 1000).unref();
  }
  process.on("SIGTERM", () => stop("SIGTERM"));
  process.on("SIGINT", () => stop("SIGINT"));

  function launch(file, onSuccess) {
    const child = fork(new URL(file, import.meta.url), [], { execArgv: [] });
    children.add(child);
    child.once("error", () => stop("SIGTERM", true));
    child.once("close", (code, signal) => {
      children.delete(child);
      console.log(JSON.stringify({ event: "child_exit", file, code, signal }));
      if (!stopping && code === 0 && onSuccess) return onSuccess();
      stop("SIGTERM", !stopping || (code !== null && code !== 0));
    });
    return child;
  }

  // The API must own the port before we create a worker. A second launch
  // against the same listener therefore cannot start another dispatch loop.
  launch("./db/migrate.js", () => {
    const api = launch("./server.js");
    api.once("message", (message) => {
      if (stopping || message !== "listening") return;
      const worker = launch("./workers/dispatch.js");
      worker.on("message", (beat) => {
        if (!stopping && api.connected && beat === "poll") api.send(beat);
      });
    });
  });
}
try {
  supervise(readConfig());
} catch {
  console.error(JSON.stringify({ event: "combined_start_failed" }));
  process.exitCode = 1;
}

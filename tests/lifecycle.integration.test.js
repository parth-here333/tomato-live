import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import test from "node:test";

// Hold a real HTTP request in a subprocess. IPC releases it only after the
// parent has observed shutdown and checked that the listener is closed.
function fixture(t, mode) {
  const child = spawn(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `
   import {start} from "./src/server.js";
   import {createServices} from "./src/config/services.js";
   const event=name=>console.log(JSON.stringify({event:name}));
   const mode=process.env.MODE;
   const factories={
     createPool:()=>({
       query:()=>new Promise(resolve=>{
         process.once("message",resolve);
         event("pending");
       }),
       end:()=>{
         event("pool_end");
         if(mode==="stuck")return new Promise(()=>{});
       }
     }),
     createRedis:()=>{
       if(mode==="fail")throw Error(process.env.PGPASSWORD);
       return {status:"ready",ping:async()=>"PONG",disconnect:()=>event("redis_disconnect")};
     }
   };
   await start({port:0,readinessTimeoutMs:5000,shutdownTimeoutMs:mode==="stuck"?100:5000},
     config=>createServices(config,factories));
   if(mode==="drain")process.once("SIGINT",()=>event("second_signal"));
 `,
    ],
    {
      env: { MODE: mode, PGPASSWORD: "secret-fixture" },
      stdio: ["ignore", "pipe", "pipe", "ipc"],
    },
  );
  const exit = once(child, "close");
  const lines = createInterface({ input: child.stdout })[
    Symbol.asyncIterator
  ]();
  let stderr = "";
  child.stderr.on("data", (chunk) => {
    stderr += chunk;
  });
  t.after(() => {
    if (child.exitCode === null && !child.signalCode) child.kill("SIGKILL");
  });
  async function next(expected) {
    const { value } = await lines.next();
    assert.ok(value, stderr);
    const row = JSON.parse(value);
    assert.equal(row.event, expected);
    return row;
  }
  async function finish(code, error) {
    assert.deepEqual(await exit, [code, null]);
    assert.equal((await lines.next()).done, true);
    if (error) assert.deepEqual(JSON.parse(stderr), { event: error });
    else assert.equal(stderr, "");
  }
  return { child, next, finish };
}

test(
  "shutdown drains pending HTTP, refuses new connections and cleans up once across signals",
  { timeout: 8000 },
  async (t) => {
    const { child, next, finish } = fixture(t, "drain");
    const { port } = await next("listening");
    const url = "http://127.0.0.1:" + port;
    const pending = globalThis.fetch(url + "/ready");
    await next("pending");
    child.kill("SIGTERM");
    await next("shutdown_started");
    child.kill("SIGINT");
    await next("second_signal");
    await assert.rejects(
      globalThis.fetch(url + "/health"),
      (err) => err.cause?.code === "ECONNREFUSED",
    );
    child.send("finish");
    const response = await pending;
    assert.equal(response.status, 503);
    assert.equal(response.headers.get("connection"), "close");
    assert.deepEqual(await response.json(), { status: "unavailable" });
    await next("redis_disconnect");
    await next("pool_end");
    await next("shutdown_complete");
    await finish(0);
  },
);

test(
  "referenced deadline terminates stuck pool cleanup even without active sockets",
  { timeout: 3000 },
  async (t) => {
    const { child, next, finish } = fixture(t, "stuck");
    await next("listening");
    child.kill("SIGTERM");
    await next("shutdown_started");
    await next("redis_disconnect");
    await next("pool_end");
    await finish(1, "shutdown_timeout");
  },
);

test(
  "partial startup failure closes the pool and logs no driver secrets",
  { timeout: 3000 },
  async (t) => {
    const { next, finish } = fixture(t, "fail");
    await next("pool_end");
    await next("shutdown_started");
    await next("shutdown_complete");
    await finish(1, "startup_failed");
  },
);

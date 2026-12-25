import { createServer as createTcpServer } from "node:net";
import { createRedis } from "../src/config/redis.js";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import test from "node:test";
import { createApp } from "../src/app.js";
import { createServices } from "../src/config/services.js";

const env = {
  PGHOST: "127.0.0.1",
  PGUSER: "tester",
  PGDATABASE: "test",
  PGPASSWORD: "dummy-only",
  REDIS_HOST: "127.0.0.1",
};

test("invalid config exits before listening and does not log values", () => {
  const result = spawnSync(process.execPath, ["src/server.js"], {
    env: { ...env, PORT: "invalid-private-value" },
    encoding: "utf8",
    timeout: 5000,
  });
  assert.equal(result.status, 1);
  assert.deepEqual(JSON.parse(result.stderr), {
    event: "invalid_configuration",
    message: "Invalid port: PORT",
  });
  assert.doesNotMatch(result.stderr, /dummy-only|invalid-private-value/);
  assert.equal(result.stdout, "");
});

async function listen(server) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return server.address().port;
}

test("health stays live across readiness failures and recovery", async (t) => {
  let checks = 0;
  let result;
  const server = createServer(
    createApp(async () => {
      checks++;
      if (!result) throw new Error("private infrastructure error");
      return result;
    }),
  );
  const port = await listen(server);
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const url = "http://127.0.0.1:" + port;
  const live = await globalThis.fetch(url + "/health");
  assert.equal(live.status, 200);
  assert.deepEqual(await live.json(), { status: "ok" });
  assert.equal(checks, 0);
  for (result of [
    null,
    { postgres: false, redis: true },
    { postgres: true, redis: false },
    { postgres: false, redis: false },
  ]) {
    const count = checks;
    const health = await globalThis.fetch(url + "/health");
    assert.equal(health.status, 200);
    await health.json();
    assert.equal(checks, count);
    const response = await globalThis.fetch(url + "/ready");
    assert.equal(response.status, 503);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.deepEqual(await response.json(), { status: "unavailable" });
  }
  result = { postgres: true, redis: true };
  const ready = await globalThis.fetch(url + "/ready");
  assert.equal(ready.status, 200);
  assert.deepEqual(await ready.json(), { status: "ready" });
});

for (const signal of ["SIGINT", "SIGTERM"]) {
  test(
    "server releases listener on " + signal,
    { timeout: 8000 },
    async (t) => {
      const reservation = createServer();
      const port = await listen(reservation);
      await new Promise((resolve) => reservation.close(resolve));
      const child = spawn(process.execPath, ["src/server.js"], {
        env: { ...env, PORT: String(port) },
      });
      t.after(() => {
        if (child.exitCode === null && !child.signalCode) child.kill("SIGKILL");
      });
      const exit = once(child, "exit");
      const [message] = await once(child.stdout, "data");
      assert.deepEqual(JSON.parse(String(message)), {
        event: "listening",
        port,
      });
      const url = "http://127.0.0.1:" + port + "/health";
      const response = await globalThis.fetch(url);
      assert.deepEqual(await response.json(), { status: "ok" });
      child.kill(signal);
      assert.deepEqual(await exit, [0, null]);
      await assert.rejects(globalThis.fetch(url));
    },
  );
}

test(
  "20 overlapping requests share each probe across success, failure and recovery",
  { timeout: 10000 },
  async (t) => {
    const logs = t.mock.method(console, "error", () => {});
    let gate;
    const query = t.mock.fn(() => gate.promise);
    const ping = t.mock.fn(() => gate.promise);
    const services = await createServices(
      { readinessTimeoutMs: 3000 },
      {
        createPool: () => ({ query, end: async () => {} }),
        createRedis: () => ({ status: "ready", ping, disconnect() {} }),
      },
    );
    let arrivals;
    let count;
    const server = createServer(
      createApp(() => {
        const pending = services.check();
        if (++count === 20) arrivals.resolve();
        return pending;
      }),
    );
    const port = await listen(server);
    t.after(async () => {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
      await services.close();
    });
    for (const [index, success] of [true, false, true].entries()) {
      gate = Promise.withResolvers();
      arrivals = Promise.withResolvers();
      count = 0;
      const requests = Array.from({ length: 20 }, () =>
        globalThis.fetch("http://127.0.0.1:" + port + "/ready"),
      );
      await arrivals.promise;
      assert.equal(query.mock.callCount(), index + 1);
      assert.equal(ping.mock.callCount(), index + 1);
      if (success) gate.resolve("PONG");
      else gate.reject(Error("dummy-only secret-host"));
      for (const response of await Promise.all(requests)) {
        assert.equal(response.status, success ? 200 : 503);
        assert.deepEqual(await response.json(), {
          status: success ? "ready" : "unavailable",
        });
      }
    }
    assert.deepEqual(
      logs.mock.calls.map((c) => JSON.parse(c.arguments[0])),
      [
        { event: "readiness_failed", dependency: "postgres" },
        { event: "readiness_failed", dependency: "redis" },
      ],
    );
  },
);

test(
  "stuck Redis PING returns HTTP 503 within the probe deadline",
  { timeout: 2000 },
  async (t) => {
    t.mock.method(console, "error", () => {});
    const services = await createServices(
      { readinessTimeoutMs: 25 },
      {
        createPool: () => ({ query: async () => {}, end: async () => {} }),
        createRedis: () => ({
          status: "ready",
          ping: () => new Promise(() => {}),
          disconnect() {},
        }),
      },
    );
    const server = createServer(createApp(services.check));
    const port = await listen(server);
    t.after(async () => {
      await new Promise((resolve) => server.close(resolve));
      await services.close();
    });
    const response = await globalThis.fetch(
      "http://127.0.0.1:" + port + "/ready",
    );
    assert.equal(response.status, 503);
    assert.deepEqual(await response.json(), { status: "unavailable" });
  },
);

test(
  "ioredis reconnects on the next probe after a dropped connection and ends on cleanup",
  { timeout: 4000 },
  async (t) => {
    t.mock.method(console, "error", () => {});
    let connections = 0;
    // Minimal local RESP peer. Drop the first connection, then answer INFO and PING.
    const peer = createTcpServer((socket) => {
      if (++connections === 1) return socket.destroy();
      let buffer = "";
      socket.on("data", (chunk) => {
        buffer += chunk;
        while (buffer.length >= 14) {
          const frame = buffer.slice(0, 14);
          buffer = buffer.slice(14);
          assert.match(frame, /^\*1\r\n\$4\r\n(info|ping)\r\n$/i);
          socket.write(/info/i.test(frame) ? "$0\r\n\r\n" : "+PONG\r\n");
        }
      });
    });
    const port = await listen(peer);
    const client = createRedis({
      host: "127.0.0.1",
      port,
      disableClientInfo: true,
    });
    t.after(async () => {
      client.disconnect();
      await new Promise((resolve) => peer.close(resolve));
    });
    const services = await createServices(
      { readinessTimeoutMs: 1000 },
      {
        createPool: () => ({ query: async () => {}, end: async () => {} }),
        createRedis: () => client,
      },
    );
    const firstEnd = once(client, "end");
    assert.deepEqual(await services.check(), { postgres: true, redis: false });
    await firstEnd;
    assert.equal(connections, 1);
    assert.deepEqual(await services.check(), { postgres: true, redis: true });
    const closed = once(client, "end");
    await services.close();
    await closed;
    assert.equal(client.status, "end");
    assert.equal(connections, 2);
  },
);

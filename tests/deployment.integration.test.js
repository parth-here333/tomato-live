import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import { randomUUID } from "node:crypto";
import { isolated } from "./database.js";
import { until, isolatedGeo } from "./dispatch-fixture.js";
import { smoke, evaluationSecret } from "../scripts/deployment-smoke.js";

test(
  "production combined lifecycle, restart, migration history and evaluator flow",
  { timeout: 45000 },
  async (t) => {
    const { pool, name, config } = await isolated(t, false);
    await isolatedGeo(t, config, name);
    const probe = createServer().listen(0, "127.0.0.1");
    await once(probe, "listening");
    const port = probe.address().port;
    probe.close();
    await once(probe, "close");
    const origin = "http://127.0.0.1:" + port;
    const secret = randomUUID();
    const env = {
      ...process.env,
      PORT: String(port),
      NODE_ENV: "production",
      AI_ENABLED: "false",
      GEMINI_API_KEY: "",
      ENABLE_EVAL_ENDPOINTS: "true",
      ENABLE_LOCAL_DEMO: "true",
      PGOPTIONS: config.postgres.options,
      JWT_SECRET: secret,
      PAYMENT_WEBHOOK_SECRET: evaluationSecret,
      REDIS_NAMESPACE: name,
      PG_POOL_MAX: "4",
      RATE_ORDERS: "2",
      TRACKER_ORIGIN: "https://tracker.example.org",
    };
    async function launch(duplicate = false) {
      const child = spawn(
        process.execPath,
        ["--env-file=.env", "src/combined.js"],
        { env },
      );
      const exit = once(child, "close");
      let logs = "";
      for (const stream of [child.stdout, child.stderr])
        stream.on("data", (data) => (logs += data));
      t.after(async () => {
        child.kill();
        await exit;
      });
      if (duplicate) {
        assert.deepEqual(await exit, [1, null]);
        assert.ok(!logs.includes("worker_started"));
        return;
      }
      await until(async () => {
        try {
          return (await globalThis.fetch(origin + "/ready")).ok;
        } catch {
          return false;
        }
      }, 10000);
      return { child, exit, logs: () => logs };
    }
    const run = await launch();
    try {
      await launch(true);
      for (const site of [env.TRACKER_ORIGIN, "https://other.example.org"]) {
        const preflight = await globalThis.fetch(
          origin + "/api/orders/" + randomUUID() + "/track",
          { method: "OPTIONS", headers: { Origin: site } },
        );
        assert.equal(
          preflight.headers.get("access-control-allow-origin"),
          site === env.TRACKER_ORIGIN ? site : null,
        );
      }
      await smoke(origin, { local: true });
    } finally {
      run.child.kill("SIGTERM");
    }
    assert.deepEqual(await run.exit, [0, null]);
    const output = run.logs();
    for (const event of [
      "worker_started",
      "worker_stopped",
      "shutdown_complete",
      "assignment_created",
      "dependencies",
    ])
      assert.ok(output.includes(event), event);
    assert.ok(
      !output.includes(secret) &&
        !output.includes(evaluationSecret) &&
        !output.includes("Bearer "),
    );
    assert.match(output, /"status":429/);
    assert.equal(
      (
        await pool.query(
          "SELECT count(*) FROM rider_assignments WHERE released_at IS NULL",
        )
      ).rows[0].count,
      "0",
    );
    const crashing = await launch();
    const worker = JSON.parse(
      crashing
        .logs()
        .split("\n")
        .find((l) => l.includes("worker_started")),
    );
    process.kill(worker.pid, "SIGKILL");
    assert.deepEqual(await crashing.exit, [1, null]);
    assert.match(crashing.logs(), /shutdown_complete/);
    const restarted = await launch();
    restarted.child.kill("SIGINT");
    assert.deepEqual(await restarted.exit, [0, null]);
    assert.equal(
      (await pool.query("SELECT count(*) FROM schema_migrations")).rows[0]
        .count,
      "4",
    );
  },
);

import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { dispatchFixture, until } from "./dispatch-fixture.js";
import { expectCode } from "./order-fixture.js";

test(
  "real worker smoke: nearest rider accepts, delivers and reuses the only slot",
  { timeout: 20000 },
  async (t) => {
    const f = await dispatchFixture(t, { riders: 3, capacity: 1 });
    const [nearest] = f.actors.riders;
    for (const [i, rider] of f.actors.riders.entries()) {
      await expectCode(
        f.location(rider, {
          lat: f.pickup.lat + 0.001 * (1 + i),
          lng: f.pickup.lng,
        }),
        200,
      );
    }
    const worker = spawn(
      process.execPath,
      ["--env-file=.env", "src/workers/dispatch.js"],
      {
        env: {
          ...process.env,
          PGOPTIONS: f.config.postgres.options,
          REDIS_NAMESPACE: f.name,
          DISPATCH_RADIUS_KM: "5",
          WORKER_POLL_MS: "250",
        },
      },
    );
    const exit = once(worker, "close");
    t.after(() => {
      if (worker.exitCode === null && !worker.signalCode)
        worker.kill("SIGKILL");
    });
    let log = "";
    worker.stdout.on("data", (chunk) => (log += chunk));
    await until(() => log.includes("worker_started"));
    for (let i = 0; i < 2; i++) {
      const id = await f.ready();
      const offer = await until(async () => {
        const result = await expectCode(f.offers(nearest), 200);
        return result.offers[0];
      });
      assert.equal(offer.order_id, id);
      const [{ ms }] = await f.rows(
        `SELECT extract(epoch FROM f.created_at-o.ready_at)*1000 AS ms
     FROM orders o JOIN rider_offers f ON o.id=f.order_id WHERE o.id=$1`,
        id,
      );
      assert.ok(Number(ms) >= 0);
      t.diagnostic(
        "READY to persisted offer, PostgreSQL timestamps: " + ms + " ms",
      );
      const accepted = await expectCode(f.accept(nearest, offer.offer_id), 200);
      assert.equal(accepted.rider_id, nearest.id);
      const order = await expectCode(
        f.call("orders/" + id, { actor: f.customer }),
        200,
      );
      assert.equal(order.rider_id, nearest.id);
      assert.equal(order.status, "READY");
      await expectCode(f.change(id, "PICKED_UP", nearest), 200);
      await expectCode(f.change(id, "DELIVERED", nearest), 200);
      assert.deepEqual(
        await f.rows(
          "SELECT id FROM rider_assignments WHERE released_at IS NULL",
        ),
        [],
      );
      assert.deepEqual(
        await f.rows("SELECT id FROM rider_offers WHERE status='open'"),
        [],
      );
      assert.deepEqual(
        await f.rows(
          "SELECT id FROM dispatch_jobs WHERE status IN ('pending','claimed')",
        ),
        [],
      );
    }
    assert.deepEqual(
      await f.rows("SELECT slot,release_reason FROM rider_assignments"),
      Array(2).fill({ slot: 1, release_reason: "delivered" }),
    );
    worker.kill("SIGTERM");
    assert.deepEqual(await exit, [0, null]);
    assert.match(log, /worker_stopped/);
  },
);

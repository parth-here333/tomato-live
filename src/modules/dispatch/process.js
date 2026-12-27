import { transaction } from "../../db/transaction.js";
import {
  backoff,
  lockClaim,
  LostLease,
  reschedule,
} from "../../queues/jobs.js";
import { candidates, reserve } from "./candidates.js";

async function inspect(db, job) {
  const order = await lockClaim(db, job);
  if (
    !order ||
    !order.paid_at ||
    (
      await db.query(
        "SELECT 1 FROM users WHERE id=$1 AND demo_until<=clock_timestamp()",
        [order.customer_id],
      )
    ).rowCount ||
    order.status !== "READY" ||
    order.version !== job.order_version ||
    (
      await db.query(
        "SELECT 1 FROM rider_assignments WHERE order_id=$1 AND released_at IS NULL",
        [job.order_id],
      )
    ).rowCount
  ) {
    await reschedule(db, job, { done: true });
    return;
  }
  const open = await db.query(
    "SELECT id FROM rider_offers WHERE order_id=$1 AND status='open' FOR UPDATE",
    [order.id],
  );
  if (open.rowCount) {
    const expired = await db.query(
      `UPDATE rider_offers SET status='expired' WHERE id=$1
     AND NOT offer_live(expires_at,clock_timestamp())`,
      [open.rows[0].id],
    );
    if (!expired.rowCount) {
      await reschedule(db, job);
      return;
    }
  }
  return { ...order, expired: !!open.rowCount };
}

export async function processJob(pool, geo, settings, job) {
  try {
    const order = await transaction(pool, (db) => inspect(db, job));
    if (!order) return "closed-or-waiting";
    if (order.expired) console.log(JSON.stringify({ event: "offer_expired" }));
    let ids;
    try {
      ids = await candidates(
        pool,
        geo,
        order,
        settings.radius,
        job.dispatch_round,
      );
    } catch (error) {
      if (error instanceof LostLease) throw error;
      await reschedule(pool, job, {
        delay: backoff(job, settings),
        error: "SEARCH_FAILED",
      });
      return "search-failed";
    }
    return await transaction(pool, async (db) => {
      const current = await inspect(db, job);
      if (!current) return "closed-or-waiting";
      if (!ids.length) {
        await reschedule(db, job, {
          delay: backoff(job, settings),
          error: "NO_SUPPLY",
          nextRound: true,
        });
        return "waiting";
      }
      const placed = await reserve(
        db,
        ids,
        current,
        settings.radius,
        job.dispatch_round,
      );
      await reschedule(
        db,
        job,
        placed ? {} : { delay: settings.retryMs, error: "CONTENTION" },
      );
      return placed ? "offered" : "retry";
    });
  } catch (error) {
    if (error instanceof LostLease) return "stale";
    // A failed database transaction leaves the durable lease recoverable.
    throw error;
  }
}

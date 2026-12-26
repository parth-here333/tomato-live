import { transaction } from "../../db/transaction.js";
import { ApiError } from "../../middleware/http.js";
import { orderView, recordHistory } from "./orders.js";

// Permission and legal predecessor must both match. Admins have read access only.
const rules = {
  ACCEPTED: { restaurant: ["PLACED"] },
  READY: { restaurant: ["ACCEPTED"] },
  PICKED_UP: { rider: ["READY"] },
  DELIVERED: { rider: ["PICKED_UP"] },
  CANCELLED: {
    customer: ["PLACED"],
    restaurant: ["PLACED", "ACCEPTED", "READY"],
  },
};

export function checkTransition(order, actor, target, riderId) {
  const allowed = rules[target]?.[actor.role];
  const owners = {
    restaurant: order.restaurant_id,
    customer: order.customer_id,
    rider: riderId,
  };
  if (!allowed || owners[actor.role] !== actor.id)
    throw new ApiError(403, "FORBIDDEN", "Transition not permitted");
  if (!allowed.includes(order.status))
    throw new ApiError(409, "INVALID_TRANSITION", "Illegal order transition");
  if (target !== "CANCELLED" && !order.paid_at)
    throw new ApiError(409, "PAYMENT_REQUIRED", "Payment is not confirmed");
}

async function cancelWork(db, id) {
  await db.query(
    `UPDATE dispatch_jobs SET status='cancelled',worker_id=NULL,claim_token=NULL,
   lease_until=NULL,completed_at=clock_timestamp()
   WHERE order_id=$1 AND status IN ('pending','claimed')`,
    [id],
  );
  await db.query(
    "UPDATE rider_offers SET status='cancelled' WHERE order_id=$1 AND status='open'",
    [id],
  );
}

export function transition(pool, id, actor, target) {
  return transaction(pool, async (db) => {
    const {
      rows: [order],
    } = await db.query("SELECT * FROM orders WHERE id=$1 FOR UPDATE", [id]);
    if (!order) throw new ApiError(404, "NOT_FOUND", "Order not found");
    // Same lock order as acceptance and dispatch. Terminal cleanup also fences leases.
    if (target === "CANCELLED")
      await db.query(
        "SELECT id FROM dispatch_jobs WHERE order_id=$1 AND status IN ('pending','claimed') FOR UPDATE",
        [id],
      );
    let assigned;
    if (actor.role === "rider" || target === "CANCELLED") {
      const {
        rows: [rider],
      } = await db.query(
        `SELECT r.id FROM riders r JOIN rider_assignments a ON a.rider_id=r.id
       WHERE a.order_id=$1 AND a.released_at IS NULL FOR UPDATE OF r`,
        [id],
      );
      assigned = rider?.id;
    }
    if (
      actor.role === "rider" &&
      target === "DELIVERED" &&
      order.status === "DELIVERED"
    ) {
      const prior = await db.query(
        "SELECT 1 FROM order_status_history WHERE order_id=$1 AND version=$2 AND actor_id=$3",
        [id, order.version, actor.id],
      );
      if (prior.rowCount)
        throw new ApiError(
          409,
          "INVALID_TRANSITION",
          "Order already delivered",
        );
    }
    checkTransition(order, actor, target, assigned);
    const {
      rows: [updated],
    } = await db.query(
      `UPDATE orders SET status=$2::order_status, version=version+1,updated_at=statement_timestamp(),
      accepted_at=CASE WHEN $2::order_status='ACCEPTED' THEN statement_timestamp() ELSE accepted_at END,
      ready_at=CASE WHEN $2::order_status='READY' THEN statement_timestamp() ELSE ready_at END,
      picked_up_at=CASE WHEN $2::order_status='PICKED_UP' THEN statement_timestamp() ELSE picked_up_at END,
      delivered_at=CASE WHEN $2::order_status='DELIVERED' THEN statement_timestamp() ELSE delivered_at END,
      cancelled_at=CASE WHEN $2::order_status='CANCELLED' THEN statement_timestamp() ELSE cancelled_at END
      WHERE id=$1 RETURNING *`,
      [id, target],
    );
    await recordHistory(db, updated, actor.id);
    if (target === "READY") {
      await db.query(
        "INSERT INTO dispatch_jobs(order_id,order_version) VALUES ($1,$2)",
        [id, updated.version],
      );
    }
    if (target === "CANCELLED") await cancelWork(db, id);
    if (assigned && (target === "DELIVERED" || target === "CANCELLED")) {
      const release = await db.query(
        `UPDATE rider_assignments SET released_at=clock_timestamp(),
       release_reason=$3,active_capacity=NULL WHERE order_id=$1 AND rider_id=$2 AND released_at IS NULL`,
        [id, assigned, target.toLowerCase()],
      );
      if (release.rowCount !== 1)
        throw new ApiError(409, "ASSIGNMENT_CHANGED", "Assignment changed");
    }
    return orderView(updated);
  });
}

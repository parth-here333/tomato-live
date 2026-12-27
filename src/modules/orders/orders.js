import { createHash } from "node:crypto";
import { transaction } from "../../db/transaction.js";
import { ApiError } from "../../middleware/http.js";

export function orderView(row) {
  return {
    id: row.id,
    status: row.status,
    total: row.total,
    customer_id: row.customer_id,
    restaurant_id: row.restaurant_id,
    payment_status: row.paid_at ? "confirmed" : "unconfirmed",
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export async function recordHistory(db, order, actorId) {
  await db.query(
    `INSERT INTO order_status_history(order_id,version,status,actor_id)
     VALUES ($1,$2,$3,$4)`,
    [order.id, order.version, order.status, actorId],
  );
}

export async function createOrder(pool, customerId, key, input) {
  const { restaurant_id, total, delivery } = input;
  // An explicit tuple makes property order irrelevant and excludes mutable profile data.
  const fingerprint = createHash("sha256")
    .update(
      JSON.stringify([restaurant_id, total, delivery?.lat, delivery?.lng]),
    )
    .digest("hex");

  return transaction(pool, async (db) => {
    const customer = (
      await db.query(
        `SELECT lat,lng,demo_id FROM customers JOIN users USING(id) WHERE id=$1 AND (demo_until IS NULL OR demo_until>now())`,
        [customerId],
      )
    ).rows[0];
    if (!customer)
      throw new ApiError(403, "FORBIDDEN", "Customer profile required");
    if (customer.demo_id)
      await db.query("SELECT id FROM users WHERE id=$1 FOR UPDATE", [
        customerId,
      ]);
    const reserved = await db.query(
      `INSERT INTO order_idempotency(customer_id,key,fingerprint)
      VALUES($1,$2,$3) ON CONFLICT (customer_id,key) DO NOTHING`,
      [customerId, key, fingerprint],
    );
    if (!reserved.rowCount) {
      // Read Committed gives this next statement a snapshot after the winner commits.
      const {
        rows: [saved],
      } = await db.query(
        `SELECT fingerprint,response,response_status
        FROM order_idempotency WHERE customer_id=$1 AND key=$2`,
        [customerId, key],
      );
      if (saved.fingerprint !== fingerprint)
        throw new ApiError(
          409,
          "KEY_REUSED",
          "Idempotency key already used with different input",
        );
      return { code: saved.response_status, body: saved.response };
    }

    if (
      customer.demo_id &&
      (
        await db.query(
          "SELECT 1 FROM orders WHERE customer_id=$1 OFFSET 4 LIMIT 1",
          [customerId],
        )
      ).rowCount
    )
      throw new ApiError(429, "DEMO_LIMIT", "Demo order limit reached");
    const destination = delivery ?? customer;
    const {
      rows: [order],
    } = await db.query(
      `INSERT INTO orders(customer_id,restaurant_id,pickup_lat,pickup_lng,delivery_lat,delivery_lng,total)
      SELECT $1,id,lat,lng,$3,$4,$5 FROM restaurants JOIN users USING(id) WHERE id=$2 AND demo_id IS NOT DISTINCT FROM $6::uuid RETURNING *`,
      [
        customerId,
        restaurant_id,
        destination.lat,
        destination.lng,
        total,
        customer.demo_id,
      ],
    );
    if (!order) throw new ApiError(404, "NOT_FOUND", "Restaurant not found");
    await recordHistory(db, order, customerId);
    const body = orderView(order);
    await db.query(
      `UPDATE order_idempotency SET order_id=$3,response=$4,response_status=201
      WHERE customer_id=$1 AND key=$2`,
      [customerId, key, order.id, body],
    );
    return { code: 201, body };
  });
}

export async function getOrder(pool, id, actor) {
  const {
    rows: [order],
  } = await pool.query(
    `SELECT o.*,a.rider_id FROM orders o
    LEFT JOIN rider_assignments a ON a.order_id=o.id AND a.released_at IS NULL WHERE o.id=$1`,
    [id],
  );
  if (!order) throw new ApiError(404, "NOT_FOUND", "Order not found");
  const owners = {
    customer: order.customer_id,
    restaurant: order.restaurant_id,
    rider: order.rider_id,
  };
  if (actor.role !== "admin" && owners[actor.role] !== actor.id)
    throw new ApiError(403, "FORBIDDEN", "Access denied");
  return { ...orderView(order), rider_id: order.rider_id };
}

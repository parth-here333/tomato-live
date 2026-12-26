import { ApiError } from "../../middleware/http.js";
import { valid } from "../tracking/eta.js";
import { classify } from "./delay.js";

// The assignment history contributes a timestamp only. Locations are joined
// exclusively through the active assignment. All tool views share one read.
const sql = `SELECT o.id,o.status,o.created_at,o.updated_at,o.paid_at,o.accepted_at,o.ready_at,
 o.picked_up_at,o.delivered_at,o.cancelled_at,o.pickup_lat,o.pickup_lng,o.delivery_lat,o.delivery_lng,
 a.id AS assignment_id,a.assigned_at,r.id AS rider_id,r.lat,r.lng,r.last_seen_at,r.location_version,
 statement_timestamp() AS observed_at,rider_fresh(r.last_seen_at,statement_timestamp()) AS fresh,
 (SELECT max(assigned_at) FROM rider_assignments WHERE order_id=o.id) AS last_assignment_at,
 (SELECT sum(attempts)::int FROM dispatch_jobs WHERE order_id=o.id) AS attempts,
 offers.*
 FROM orders o
 LEFT JOIN rider_assignments a ON a.order_id=o.id AND a.released_at IS NULL
 LEFT JOIN riders r ON r.id=a.rider_id
 CROSS JOIN LATERAL (
 SELECT max(created_at) AS last_offer_at,
 count(*) FILTER(WHERE expired)::int AS expired_count,
 max(expires_at) FILTER(WHERE expired) AS last_expiration_at
 FROM (SELECT created_at,expires_at,status='expired' OR (status='open' AND expires_at<=statement_timestamp()) AS expired
       FROM rider_offers WHERE order_id=o.id) history
 ) offers
 WHERE o.id=$1`;

export async function snapshot(pool, id, actor) {
  const admin = actor.role === "admin";
  const {
    rows: [row],
  } = await pool.query(
    admin ? sql : sql + " AND o.customer_id=$2",
    admin ? [id] : [id, actor.id],
  );
  if (!row) throw new ApiError(404, "NOT_FOUND", "Order not found");
  return row;
}

export const descriptions = {
  get_order_status:
    "Current order progress, restaurant acceptance, payment, pickup and rider assignment.",
  get_order_tracking:
    "Where is my food or order, location, arrival time, remaining distance or ETA.",
  get_order_timeline:
    "When specific order events happened, including delivery and acceptance.",
  get_delay_analysis:
    "Why a delivery is late, slow, delayed, waiting or taking so long.",
};

export async function executeTools(pool, actor, id, names, config, gateway) {
  if (actor.role !== "customer")
    throw new ApiError(403, "FORBIDDEN", "Access denied");
  const row = await snapshot(pool, id, actor);
  const status = {
    status: row.status,
    paid: Boolean(row.paid_at),
    assigned: Boolean(row.assignment_id),
    updated_at: row.updated_at,
    delivered_at: row.delivered_at,
  };
  const tools = {
    get_order_status: () => status,
    get_order_tracking: () => ({
      location_available: Boolean(row.fresh && valid(row)),
      ...gateway.estimateFor(row),
    }),
    get_order_timeline: () => ({
      placed: row.created_at,
      paid: row.paid_at,
      accepted: row.accepted_at,
      ready: row.ready_at,
      assigned: row.last_assignment_at,
      picked_up: row.picked_up_at,
      delivered: row.delivered_at,
      cancelled: row.cancelled_at,
    }),
    get_delay_analysis: () => classify(row, config.delays),
  };
  const results = {};
  for (const name of names) {
    if (!Object.hasOwn(tools, name)) throw new Error("Invalid tool");
    results[name] = tools[name]();
  }
  return results;
}

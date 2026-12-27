import { setTimeout as sleep } from "node:timers/promises";
import { transaction } from "../../db/transaction.js";
import { ApiError } from "../../middleware/http.js";

export async function listOffers(pool, riderId, radius) {
  const { rows } = await pool.query(
    `SELECT f.id AS offer_id,f.order_id
   FROM rider_offers f JOIN orders o ON o.id=f.order_id JOIN riders r ON r.id=f.rider_id
   WHERE f.rider_id=$1 AND f.status='open' AND offer_live(f.expires_at,clock_timestamp())
     AND o.status='READY' AND o.paid_at IS NOT NULL
     AND r.active AND r.available AND rider_fresh(r.last_seen_at,clock_timestamp())
     AND distance_km(r.lat,r.lng,o.pickup_lat,o.pickup_lng)<=$2
     AND NOT EXISTS(SELECT 1 FROM rider_assignments a WHERE a.order_id=o.id AND a.released_at IS NULL)
     AND r.capacity>(SELECT count(*) FROM rider_assignments a WHERE a.rider_id=r.id AND a.released_at IS NULL)
   ORDER BY f.expires_at,f.id`,
    [riderId, radius],
  );
  return { offers: rows };
}

function conflict() {
  return new ApiError(409, "OFFER_UNAVAILABLE", "Offer no longer eligible");
}

async function accept(db, riderId, offerId, radius) {
  const {
    rows: [ref],
  } = await db.query("SELECT order_id,rider_id FROM rider_offers WHERE id=$1", [
    offerId,
  ]);
  if (!ref) throw new ApiError(404, "NOT_FOUND", "Offer not found");
  if (ref.rider_id !== riderId)
    throw new ApiError(403, "FORBIDDEN", "Access denied");
  const { order_id: id } = ref;
  // The first lookup is only a routing hint. Lock and re-read before deciding.
  const {
    rows: [order],
  } = await db.query("SELECT * FROM orders WHERE id=$1 FOR UPDATE", [id]);
  await db.query(
    "SELECT id FROM dispatch_jobs WHERE order_id=$1 AND status IN ('pending','claimed') FOR UPDATE",
    [id],
  );
  const {
    rows: [rider],
  } = await db.query("SELECT capacity FROM riders WHERE id=$1 FOR UPDATE", [
    riderId,
  ]);
  const {
    rows: [offer],
  } = await db.query(
    "SELECT status FROM rider_offers WHERE id=$1 AND order_id=$2 AND rider_id=$3 FOR UPDATE",
    [offerId, id, riderId],
  );
  if (!offer || !rider || !order) throw conflict();
  if (offer.status === "accepted") {
    const {
      rows: [original],
    } = await db.query(
      "SELECT id AS assignment_id,order_id,rider_id FROM rider_assignments WHERE offer_id=$1",
      [offerId],
    );
    if (original) return original;
  }
  if (offer.status !== "open" || order.status !== "READY" || !order.paid_at)
    throw conflict();
  const {
    rows: [slot],
  } = await db.query(
    `SELECT n FROM generate_series(1,$2::int) n
   WHERE NOT EXISTS (SELECT 1 FROM rider_assignments WHERE rider_id=$1 AND slot=n AND released_at IS NULL)
   ORDER BY n LIMIT 1`,
    [riderId, rider.capacity],
  );
  if (!slot) throw conflict();

  // Sample wall time once after all lock waits, with microsecond precision.
  const accepted = await db.query(
    `WITH moment AS MATERIALIZED (SELECT clock_timestamp() AS at)
   UPDATE rider_offers f SET status='accepted',accepted_at=m.at FROM riders r,moment m
   WHERE f.id=$1 AND f.status='open' AND r.id=f.rider_id AND r.active AND r.available
     AND offer_live(f.expires_at,m.at) AND rider_fresh(r.last_seen_at,m.at)
     AND distance_km(r.lat,r.lng,$2,$3)<=$4
     AND NOT EXISTS (SELECT 1 FROM rider_assignments a WHERE a.order_id=f.order_id AND a.released_at IS NULL)`,
    [offerId, order.pickup_lat, order.pickup_lng, radius],
  );
  if (!accepted.rowCount) throw conflict();

  const {
    rows: [assignment],
  } = await db.query(
    `INSERT INTO rider_assignments(order_id,rider_id,offer_id,slot,active_capacity)
   VALUES ($1,$2,$3,$4,$5) RETURNING id AS assignment_id,order_id,rider_id`,
    [id, riderId, offerId, slot.n, rider.capacity],
  );
  await db.query(
    `UPDATE dispatch_jobs SET status='completed',completed_at=clock_timestamp(),
   worker_id=NULL,claim_token=NULL,lease_until=NULL WHERE order_id=$1 AND status IN ('pending','claimed')`,
    [id],
  );
  return { created: assignment };
}

export async function acceptOffer(pool, riderId, offerId, radius) {
  for (let attempt = 0; ; attempt++) {
    try {
      const result = await transaction(pool, (db) =>
        accept(db, riderId, offerId, radius),
      );
      if (result.created)
        console.log(JSON.stringify({ event: "assignment_created" }));
      return result.created ?? result;
    } catch (error) {
      if (!["40001", "40P01"].includes(error.code)) throw error;
      if (attempt >= 2) throw conflict();
      await sleep(10 + Math.random() * 30);
    }
  }
}

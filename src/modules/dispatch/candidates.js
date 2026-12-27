// All predicates use PostgreSQL state. The same predicate runs again after
// taking the rider lock in a separate Read Committed statement.
const eligible = `
 (SELECT demo_id FROM users WHERE id=r.id) IS NOT DISTINCT FROM
 (SELECT u.demo_id FROM orders o JOIN users u ON u.id=o.customer_id WHERE o.id=$5)
 AND r.active AND r.available AND rider_fresh(r.last_seen_at,clock_timestamp())
 AND distance_km(r.lat,r.lng,$2,$3)<=$4
 AND NOT EXISTS(SELECT 1 FROM rider_offers prev WHERE prev.order_id=$5
   AND prev.dispatch_round=$6 AND prev.rider_id=r.id AND prev.status='expired')
 AND r.capacity > (SELECT count(*) FROM rider_assignments a WHERE a.rider_id=r.id AND a.released_at IS NULL)
                + (SELECT count(*) FROM rider_offers o WHERE o.rider_id=r.id AND o.status='open'
                     AND offer_live(o.expires_at,clock_timestamp()))`;

const args = (ids, order, radius, round) => [
  ids,
  order.pickup_lat,
  order.pickup_lng,
  radius,
  order.id,
  round,
];

export async function candidates(pool, geo, order, radius, round) {
  let count = 32;
  for (;;) {
    const hits = await geo.search(
      order.pickup_lat,
      order.pickup_lng,
      radius,
      count,
    );
    if (!hits.length) return [];
    const ids = hits.map(([id]) => id);
    const { rows } = await pool.query(
      `SELECT r.id,distance_km(r.lat,r.lng,$2,$3) AS km
     FROM riders r WHERE r.id=ANY($1::uuid[]) AND ${eligible}
     ORDER BY km,r.id LIMIT 16`,
      args(ids, order, radius, round),
    );
    // Include ties and allow for Redis coordinate quantization and Earth radius.
    if (
      hits.length < count ||
      (rows.length &&
        Math.abs(order.pickup_lat) + radius / 111 < 85 &&
        Number(hits.at(-1)[1]) > rows[0].km * 1.001 + 0.002)
    )
      return rows.map((row) => row.id);
    count *= 2;
  }
}

export async function reserve(db, ids, order, radius, round) {
  const params = args(ids, order, radius, round);
  const {
    rows: [rider],
  } = await db.query(
    `SELECT r.id FROM riders r
   WHERE r.id=ANY($1::uuid[]) AND ${eligible}
   ORDER BY distance_km(r.lat,r.lng,$2,$3),r.id LIMIT 1 FOR UPDATE OF r`,
    params,
  );
  if (!rider) return false;
  // Statement begins after lock acquisition, including a wait for another order.
  const offer = await db.query(
    `INSERT INTO rider_offers(order_id,rider_id,dispatch_round)
    SELECT $5,r.id,$6 FROM riders r WHERE r.id=$1 AND ${eligible}`,
    args(rider.id, order, radius, round),
  );
  return offer.rowCount === 1;
}

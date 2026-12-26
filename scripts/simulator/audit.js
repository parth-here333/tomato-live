// All observations are read-only. The interval sweep treats releases and
// acquisitions at the same instant as one net change (half-open intervals).
export async function audit(pool) {
  const {
    rows: [row],
  } = await pool.query(`
 WITH live AS (SELECT * FROM rider_assignments WHERE released_at IS NULL),
 intervals AS (SELECT *,tstzrange(assigned_at,released_at,'[)') AS span FROM rider_assignments),
 edges AS (SELECT rider_id,assigned_at AS t,1 AS change FROM intervals
 UNION ALL SELECT rider_id,released_at,-1 FROM intervals WHERE released_at IS NOT NULL),
 loads AS (SELECT rider_id,sum(change) OVER(PARTITION BY rider_id ORDER BY t) AS occupied,
 sum(change) OVER(ORDER BY t) AS fleet FROM edges),
 history AS (SELECT o.id,o.status,o.version,string_agg(h.status::text,',' ORDER BY h.version) AS path,
 count(h.version) AS n,max(h.version) AS last FROM orders o LEFT JOIN order_status_history h ON h.order_id=o.id GROUP BY o.id)
 SELECT coalesce((SELECT max(fleet) FROM loads),0)::int AS peak,
 (SELECT count(*) FROM (SELECT order_id FROM live GROUP BY order_id HAVING count(*)>1) d)::int AS duplicate_active,
 (SELECT count(*) FROM intervals a JOIN intervals b ON a.id<b.id AND a.order_id=b.order_id AND a.span && b.span)::int AS overlapping_orders,
 (SELECT count(*) FROM intervals a JOIN intervals b ON a.id<b.id AND a.rider_id=b.rider_id AND a.slot=b.slot AND a.span && b.span)::int AS overlapping_slots,
 (SELECT count(*) FROM loads JOIN riders ON riders.id=rider_id WHERE occupied>capacity OR occupied<0)::int AS capacity_violations,
 (SELECT count(*) FROM intervals a JOIN riders r ON r.id=a.rider_id WHERE slot NOT BETWEEN 1 AND r.capacity)::int AS invalid_slots,
 (SELECT count(*) FROM orders o JOIN live a ON o.id=a.order_id WHERE o.status='CANCELLED')::int AS cancelled_active,
 (SELECT count(*) FROM orders o JOIN live a ON o.id=a.order_id WHERE o.status='DELIVERED')::int AS delivered_active,
 (SELECT count(*) FROM (SELECT order_id FROM payment_events WHERE outcome='confirmed' GROUP BY order_id HAVING count(*)>1) d)::int AS duplicate_payments,
 (SELECT count(*) FROM orders o WHERE (SELECT count(*) FROM payment_events p WHERE p.order_id=o.id AND outcome='confirmed')<> (o.paid_at IS NOT NULL)::int)::int AS payment_mismatches,
 (SELECT count(*) FROM (SELECT customer_id,key FROM order_idempotency GROUP BY customer_id,key HAVING count(*)>1) d)::int AS duplicate_keys,
 (SELECT count(*) FROM orders o WHERE (SELECT count(*) FROM order_idempotency i WHERE i.order_id=o.id AND i.customer_id=o.customer_id AND i.response->>'id'=o.id::text)<>1)::int AS unmapped_creations,
 (SELECT count(*) FROM history WHERE n<>version+1 OR last<>version OR path !~ '^PLACED(,CANCELLED|,ACCEPTED(,CANCELLED|,READY(,CANCELLED|,PICKED_UP(,DELIVERED)?)?)?)?$' OR split_part(path,',',-1)<>status::text)::int AS invalid_lifecycle,
 (SELECT count(*) FROM orders o WHERE status='READY' AND paid_at IS NOT NULL
 AND NOT EXISTS(SELECT FROM live WHERE order_id=o.id)
 AND NOT EXISTS(SELECT FROM rider_offers WHERE order_id=o.id AND status='open' AND expires_at>statement_timestamp())
 AND NOT EXISTS(SELECT FROM dispatch_jobs WHERE order_id=o.id AND order_version=o.version AND status IN ('claimed','pending')))::int AS lost_ready`);
  const { peak, ...violations } = row;
  return {
    peak,
    violations,
    ok: Object.values(violations).every((n) => n === 0),
  };
}

export async function state(pool) {
  const {
    rows: [row],
  } =
    await pool.query(`SELECT count(*)::int AS created,count(paid_at)::int AS paid,count(ready_at)::int AS ready,
 count(picked_up_at)::int AS picked_up,count(delivered_at)::int AS delivered,
 count(*) FILTER (WHERE status='READY' AND NOT EXISTS(SELECT FROM rider_assignments WHERE order_id=orders.id AND released_at IS NULL))::int AS waiting,
 (SELECT count(DISTINCT order_id) FROM rider_offers)::int AS offered,
 (SELECT count(*) FROM rider_offers WHERE status='expired')::int AS expired,
 (SELECT count(*) FROM rider_assignments a WHERE EXISTS(SELECT FROM rider_offers f WHERE f.order_id=a.order_id AND f.status='expired' AND f.rider_id<>a.rider_id))::int AS reassigned,
 (SELECT count(*) FROM rider_assignments)::int AS assigned,
 (SELECT count(*) FROM rider_assignments WHERE released_at IS NULL)::int AS active,
 (SELECT count(*) FROM dispatch_jobs WHERE status IN ('pending','claimed'))::int AS live_jobs,
 (SELECT count(*) FROM dispatch_jobs j WHERE status IN ('pending','claimed') AND NOT EXISTS(SELECT FROM rider_offers f WHERE f.order_id=j.order_id AND f.status='open' AND f.expires_at>statement_timestamp()))::int AS backlog,
 (SELECT coalesce(sum(greatest(attempts-1,0)),0) FROM dispatch_jobs)::int AS retries
 FROM orders`);
  return row;
}

export async function waits(pool) {
  return (
    await pool.query(`SELECT extract(epoch FROM (min(f.created_at)-o.ready_at))*1000 AS offer,
 extract(epoch FROM (min(a.assigned_at)-o.ready_at))*1000 AS assignment,
 (SELECT count(*) FROM rider_assignments r WHERE r.assigned_at<=o.ready_at AND (r.released_at IS NULL OR r.released_at>o.ready_at)) >= (SELECT sum(capacity) FROM riders) AS full
 FROM orders o LEFT JOIN rider_offers f ON f.order_id=o.id LEFT JOIN rider_assignments a ON a.order_id=o.id GROUP BY o.id`)
  ).rows;
}

export class LostLease extends Error {}

export async function claim(pool, worker, settings) {
  const { rows } = await pool.query(
    `WITH due AS (
   SELECT id,status='claimed' AS recovered FROM dispatch_jobs
   WHERE (status='pending' AND run_at<=statement_timestamp())
      OR (status='claimed' AND lease_until<=statement_timestamp())
   ORDER BY run_at,id LIMIT $1 FOR UPDATE SKIP LOCKED
 )
 UPDATE dispatch_jobs j SET status='claimed',worker_id=$2,claim_token=gen_random_uuid(),
   claimed_at=clock_timestamp(),lease_until=clock_timestamp()+$3::int*interval '1 millisecond',
   attempts=attempts+1
 FROM due WHERE j.id=due.id RETURNING j.*,due.recovered`,
    [settings.batch, worker, settings.leaseMs],
  );
  return rows;
}

export async function lockClaim(db, job) {
  const {
    rows: [order],
  } = await db.query("SELECT * FROM orders WHERE id=$1 FOR UPDATE", [
    job.order_id,
  ]);
  const valid = await db.query(
    `SELECT 1 FROM dispatch_jobs WHERE id=$1 AND status='claimed'
   AND claim_token=$2 AND lease_until>clock_timestamp() FOR UPDATE`,
    [job.id, job.claim_token],
  );
  if (!valid.rowCount) throw new LostLease();
  return order;
}

// Compare the fence again at the final mutation. A lost lease rolls back
// any offer changes made in this transaction.
export async function reschedule(
  db,
  job,
  { delay = 0, error = null, nextRound = false, done = false } = {},
) {
  const result = await db.query(
    `UPDATE dispatch_jobs j SET
   status=CASE WHEN $3 THEN 'completed' ELSE 'pending' END,
   completed_at=CASE WHEN $3 THEN clock_timestamp() END,
   run_at=coalesce((SELECT expires_at FROM rider_offers WHERE order_id=j.order_id AND status='open'),
                    clock_timestamp()+$4::int*interval '1 millisecond'),
   last_error_code=$5, dispatch_round=dispatch_round+$6,
   worker_id=NULL,claim_token=NULL,lease_until=NULL
   WHERE id=$1 AND claim_token=$2 AND status='claimed' AND lease_until>clock_timestamp()`,
    [job.id, job.claim_token, done, delay, error, nextRound ? 1 : 0],
  );
  if (!result.rowCount) throw new LostLease();
}

export function backoff(job, settings) {
  const ceiling = Math.min(
    settings.maxRetryMs,
    settings.retryMs * 2 ** Math.min(job.attempts - 1, 8),
  );
  return Math.ceil(ceiling * (0.75 + Math.random() / 4));
}

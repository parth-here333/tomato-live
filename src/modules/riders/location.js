import { ApiError } from "../../middleware/http.js";
import { positionFields, publishAfterCommit } from "./geo.js";

export async function updateLocation(
  pool,
  geo,
  id,
  { lat, lng, timestamp },
  tracking,
) {
  const { rows } = await pool.query(
    `UPDATE riders SET lat=$2,lng=$3,
      sampled_at=greatest(sampled_at,coalesce($4::timestamptz,statement_timestamp())),
      last_seen_at=greatest(last_seen_at,statement_timestamp()),available=true,location_version=location_version+1
   WHERE id=$1 AND active
     AND ($4::timestamptz IS NOT NULL OR last_seen_at IS NULL OR last_seen_at<=statement_timestamp())
     AND ($4::timestamptz IS NULL OR (
       $4::timestamptz BETWEEN statement_timestamp()-interval '60 seconds' AND statement_timestamp()+interval '5 seconds'
       AND (sampled_at IS NULL OR $4::timestamptz>sampled_at)))
   RETURNING ${positionFields},last_seen_at`,
    [id, lat, lng, timestamp],
  );
  if (!rows.length) {
    const {
      rows: [actor],
    } = await pool.query("SELECT active FROM riders WHERE id=$1", [id]);
    if (!actor) throw new ApiError(404, "NOT_FOUND", "Rider not found");
    if (!actor.active) throw new ApiError(403, "FORBIDDEN", "Inactive rider");
    throw new ApiError(409, "LOCATION_TIME", "Outdated or invalid sample time");
  }
  tracking?.notify("rider:" + id);
  await publishAfterCommit(geo, rows);
  return { lat, lng, received_at: rows[0].last_seen_at };
}

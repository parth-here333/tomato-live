// Stage thresholds are operational indicators, never a promised arrival time.
export function classify(row, limits) {
  const assigned = Boolean(row.assignment_id);
  const evidence = {
    assigned,
    stage_started_at: null,
    payment_confirmed: Boolean(row.paid_at),
    dispatch_attempts: row.attempts ?? 0,
    expired_offer_count: row.expired_count ?? 0,
    last_offer_at: row.last_offer_at ?? null,
    last_expiration_at: row.last_expiration_at ?? null,
    assigned_at: row.assigned_at ?? null,
    location_updated_at: row.last_seen_at ?? null,
    location_fresh: assigned ? row.fresh : null,
    delivered_at: row.delivered_at ?? null,
  };
  const result = {
    order_id: row.id,
    status: row.status,
    classification: "INSUFFICIENT_DATA",
    stage: null,
    elapsed_seconds: null,
    threshold_seconds: null,
    delayed: null,
    evidence,
  };
  if (["DELIVERED", "CANCELLED"].includes(row.status))
    return { ...result, classification: "NOT_APPLICABLE" };
  let stage, start, reason;
  switch (row.status) {
    case "PLACED":
      [stage, start, reason] = row.paid_at
        ? ["acceptance", row.paid_at, "RESTAURANT_ACCEPTANCE_PENDING"]
        : ["payment", row.created_at, "PAYMENT_PENDING"];
      break;
    case "ACCEPTED":
      [stage, start, reason] = [
        "preparation",
        row.accepted_at,
        "RESTAURANT_PREPARATION_DELAY",
      ];
      break;
    case "READY":
      [stage, start, reason] = assigned
        ? ["pickup", row.assigned_at, "RIDER_PICKUP_DELAY"]
        : [
            "assignment",
            row.ready_at,
            row.expired_count > 0 ? "RIDER_OFFER_EXPIRED" : "WAITING_FOR_RIDER",
          ];
      break;
    case "PICKED_UP":
      if (!assigned) return result;
      [stage, start, reason] = ["delivery", row.picked_up_at, "DELIVERY_DELAY"];
      break;
    default:
      return result;
  }
  result.stage = stage;
  evidence.stage_started_at = start ?? null;
  result.threshold_seconds = limits[stage];
  if (
    !start ||
    !row.observed_at ||
    !Number.isFinite(row.observed_at - start) ||
    start > row.observed_at
  )
    return result;
  result.elapsed_seconds = Math.floor((row.observed_at - start) / 1000);
  result.delayed = result.elapsed_seconds >= result.threshold_seconds;
  // A known stage overrun takes precedence over a tracking gap.
  if (result.delayed) result.classification = reason;
  else if (assigned && row.last_seen_at && row.fresh === false)
    result.classification = "RIDER_LOCATION_STALE";
  else result.classification = "NO_DELAY_DETECTED";
  return result;
}

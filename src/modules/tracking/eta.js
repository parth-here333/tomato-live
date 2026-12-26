export function valid(point) {
  return (
    Number.isFinite(point?.lat) &&
    Math.abs(point.lat) <= 90 &&
    Number.isFinite(point.lng) &&
    Math.abs(point.lng) <= 180
  );
}
export function meters(a, b) {
  if (!valid(a) || !valid(b)) return null;
  const rad = Math.PI / 180;
  const h =
    Math.sin(((a.lat - b.lat) * rad) / 2) ** 2 +
    Math.cos(a.lat * rad) *
      Math.cos(b.lat * rad) *
      Math.sin(((a.lng - b.lng) * rad) / 2) ** 2;
  return 12742000 * Math.asin(Math.sqrt(Math.min(1, h)));
}

// One anchor and one smoothed speed per watched assignment. Keep the anchor
// through small displacements so repeated GPS noise cannot simulate travel.
export function movement(prev, point, time, config) {
  if (!valid(point) || !Number.isFinite(time)) return null;
  const next = {
    point: { lat: point.lat, lng: point.lng },
    time,
    last: time,
    speed: config.speed,
    stationary: false,
  };
  if (!prev || time - prev.last >= 60000) return next;
  if (time <= prev.last) return prev;
  const seconds = (time - prev.time) / 1000;
  if (seconds < 1) return prev;
  const distance = meters(prev.point, point);
  if (distance < 5) return { ...prev, last: time, stationary: seconds >= 20 };
  const speed = distance / seconds;
  if (speed > config.maxSpeed || prev.stationary) return next;
  next.speed = Math.max(config.minSpeed, 0.7 * prev.speed + 0.3 * speed);
  return next;
}

export function estimate(row, motion, config) {
  const unknown = {
    eta_seconds: null,
    estimated_arrival_at: null,
    distance_remaining_m: null,
  };
  if (row.status === "DELIVERED")
    return {
      ...unknown,
      eta_seconds: 0,
      distance_remaining_m: 0,
      estimated_arrival_at: row.delivered_at,
    };
  if (
    !row.rider_id ||
    !row.fresh ||
    !valid(row) ||
    !["READY", "PICKED_UP"].includes(row.status)
  )
    return unknown;
  const pickup = { lat: row.pickup_lat, lng: row.pickup_lng };
  const destination = { lat: row.delivery_lat, lng: row.delivery_lng };
  const ready = row.status === "READY";
  if (!valid(destination) || (ready && !valid(pickup))) return unknown;
  const distance =
    config.factor *
    (ready
      ? meters(row, pickup) + meters(pickup, destination)
      : meters(row, destination));
  const distance_remaining_m = Math.round(distance);
  if (motion?.stationary) return { ...unknown, distance_remaining_m };
  const eta_seconds = Math.ceil(
    distance / (motion?.speed ?? config.speed) + (ready ? config.pickup : 0),
  );
  return {
    distance_remaining_m,
    eta_seconds,
    estimated_arrival_at: new Date(
      row.observed_at.getTime() + eta_seconds * 1000,
    ),
  };
}

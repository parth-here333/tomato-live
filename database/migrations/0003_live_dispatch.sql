ALTER TABLE riders
  ADD COLUMN lat latitude,
  ADD COLUMN lng longitude,
  ADD COLUMN sampled_at timestamptz,
  ADD COLUMN location_version bigint NOT NULL DEFAULT 1,
  ADD CONSTRAINT location_pair CHECK ((lat IS NULL) = (lng IS NULL));

UPDATE riders SET lat=initial_lat, lng=initial_lng WHERE initial_lat IS NOT NULL;
CREATE INDEX rider_receipt ON riders (last_seen_at, id) WHERE available AND active;

ALTER TABLE dispatch_jobs
  ADD COLUMN claimed_at timestamptz,
  ADD COLUMN dispatch_round integer NOT NULL DEFAULT 1;
ALTER TABLE rider_offers ADD COLUMN dispatch_round integer NOT NULL DEFAULT 1;
CREATE INDEX tried_riders ON rider_offers(order_id,dispatch_round,rider_id)
  WHERE status='expired';

CREATE FUNCTION rider_fresh(received timestamptz, instant timestamptz)
RETURNS boolean LANGUAGE sql IMMUTABLE STRICT AS $$
  SELECT received > instant - interval '60 seconds'
$$;
CREATE FUNCTION offer_live(deadline timestamptz, instant timestamptz)
RETURNS boolean LANGUAGE sql IMMUTABLE STRICT AS $$
  SELECT deadline > instant
$$;

-- Great-circle distance. Clamp the haversine term at antipodal rounding limits.
CREATE FUNCTION distance_km(lat1 double precision, lng1 double precision,
  lat2 double precision, lng2 double precision)
RETURNS double precision LANGUAGE sql IMMUTABLE STRICT AS $$
  SELECT 12742.0 * asin(sqrt(least(1.0,greatest(0.0,
    sin(radians(lat2-lat1)/2)^2 +
    cos(radians(lat1))*cos(radians(lat2))*sin(radians(lng2-lng1)/2)^2))))
$$;

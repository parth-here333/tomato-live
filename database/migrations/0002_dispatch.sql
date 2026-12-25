CREATE TABLE dispatch_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL REFERENCES orders,
  order_version integer NOT NULL CHECK (order_version >= 0),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','claimed','completed','failed','cancelled')),
  run_at timestamptz NOT NULL DEFAULT now(),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  worker_id text, claim_token uuid, lease_until timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz, last_error_code text,
  CHECK (CASE WHEN status = 'claimed' THEN num_nonnulls(worker_id,claim_token,lease_until) = 3
              ELSE num_nonnulls(worker_id,claim_token,lease_until) = 0 END)
);
CREATE UNIQUE INDEX active_job ON dispatch_jobs (order_id) WHERE status IN ('pending','claimed');
CREATE INDEX due_jobs ON dispatch_jobs (run_at, id) WHERE status = 'pending';
CREATE INDEX expired_leases ON dispatch_jobs (lease_until, id) WHERE status = 'claimed';

CREATE TABLE rider_offers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL REFERENCES orders,
  rider_id uuid NOT NULL REFERENCES riders,
  created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  expires_at timestamptz NOT NULL DEFAULT statement_timestamp() + interval '30 seconds',
  CHECK (expires_at = created_at + interval '30 seconds'),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','accepted','expired','cancelled','declined')),
  accepted_at timestamptz,
  CHECK ((status = 'accepted') = (accepted_at IS NOT NULL)),
  CHECK (accepted_at >= created_at AND accepted_at < expires_at),
  UNIQUE (id, order_id, rider_id)
);
CREATE UNIQUE INDEX open_order_offer ON rider_offers (order_id) WHERE status = 'open';
CREATE INDEX rider_open_offers ON rider_offers (rider_id, expires_at) WHERE status = 'open';
CREATE INDEX due_offers ON rider_offers (expires_at) WHERE status = 'open';

CREATE TABLE rider_assignments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL REFERENCES orders,
  rider_id uuid NOT NULL REFERENCES riders,
  offer_id uuid UNIQUE NOT NULL,
  slot integer NOT NULL CHECK (slot > 0),
  active_capacity integer,
  assigned_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  released_at timestamptz,
  release_reason text CHECK (release_reason IN ('delivered','cancelled','reassigned')),
  FOREIGN KEY (offer_id, order_id, rider_id) REFERENCES rider_offers (id, order_id, rider_id),
  FOREIGN KEY (rider_id, active_capacity) REFERENCES riders (id, capacity) ON UPDATE CASCADE,
  CHECK ((released_at IS NULL) = (active_capacity IS NOT NULL)),
  CHECK ((released_at IS NULL) = (release_reason IS NULL)),
  CHECK (released_at >= assigned_at),
  CHECK (slot <= active_capacity)
);
CREATE UNIQUE INDEX active_order_assignment ON rider_assignments (order_id) WHERE released_at IS NULL;
CREATE UNIQUE INDEX active_rider_slot ON rider_assignments (rider_id, slot) WHERE released_at IS NULL;

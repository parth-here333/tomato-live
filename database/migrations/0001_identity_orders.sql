CREATE DOMAIN latitude AS double precision CHECK (VALUE BETWEEN -90 AND 90);
CREATE DOMAIN longitude AS double precision CHECK (VALUE BETWEEN -180 AND 180);
CREATE TYPE actor_role AS ENUM ('customer', 'restaurant', 'rider', 'admin');
CREATE TYPE order_status AS ENUM ('PLACED', 'ACCEPTED', 'READY', 'PICKED_UP', 'DELIVERED', 'CANCELLED');

CREATE TABLE users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  role actor_role NOT NULL,
  external_identity text UNIQUE CHECK (btrim(external_identity) <> ''),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, role)
);

-- Generated role columns prevent profiles of the wrong kind for a JWT subject.
CREATE TABLE customers (
  id uuid PRIMARY KEY,
  role actor_role GENERATED ALWAYS AS ('customer'::actor_role) STORED,
  lat latitude NOT NULL, lng longitude NOT NULL,
  FOREIGN KEY (id, role) REFERENCES users (id, role)
);
CREATE TABLE restaurants (
  id uuid PRIMARY KEY,
  role actor_role GENERATED ALWAYS AS ('restaurant'::actor_role) STORED,
  lat latitude NOT NULL, lng longitude NOT NULL,
  FOREIGN KEY (id, role) REFERENCES users (id, role)
);
CREATE TABLE riders (
  id uuid PRIMARY KEY,
  role actor_role GENERATED ALWAYS AS ('rider'::actor_role) STORED,
  capacity integer NOT NULL CHECK (capacity > 0),
  active boolean NOT NULL DEFAULT true,
  available boolean NOT NULL DEFAULT false,
  initial_lat latitude, initial_lng longitude,
  last_seen_at timestamptz,
  CHECK ((initial_lat IS NULL) = (initial_lng IS NULL)),
  FOREIGN KEY (id, role) REFERENCES users (id, role),
  UNIQUE (id, capacity)
);

CREATE TABLE orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id uuid NOT NULL REFERENCES customers,
  restaurant_id uuid NOT NULL REFERENCES restaurants,
  pickup_lat latitude NOT NULL, pickup_lng longitude NOT NULL,
  delivery_lat latitude NOT NULL, delivery_lng longitude NOT NULL,
  total integer NOT NULL CHECK (total > 0),
  status order_status NOT NULL DEFAULT 'PLACED',
  paid_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  accepted_at timestamptz, ready_at timestamptz, picked_up_at timestamptz,
  delivered_at timestamptz, cancelled_at timestamptz,
  version integer NOT NULL DEFAULT 0 CHECK (version >= 0),
  CHECK (status IN ('PLACED','CANCELLED') OR paid_at IS NOT NULL),
  UNIQUE (id, customer_id)
);
CREATE INDEX customer_orders ON orders (customer_id, created_at DESC);
CREATE INDEX restaurant_orders ON orders (restaurant_id, created_at DESC);
CREATE INDEX orders_by_state ON orders (status, created_at);

CREATE TABLE order_status_history (
  order_id uuid NOT NULL REFERENCES orders,
  version integer NOT NULL CHECK (version >= 0),
  status order_status NOT NULL,
  actor_id uuid REFERENCES users,
  changed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (order_id, version)
);

CREATE TABLE order_idempotency (
  customer_id uuid NOT NULL REFERENCES customers,
  key text NOT NULL CHECK (length(key) BETWEEN 1 AND 255),
  fingerprint text NOT NULL CHECK (fingerprint <> ''),
  order_id uuid UNIQUE,
  response jsonb,
  response_status integer CHECK (response_status BETWEEN 200 AND 299),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (customer_id, key),
  FOREIGN KEY (order_id, customer_id) REFERENCES orders (id, customer_id),
  CHECK (num_nonnulls(order_id, response, response_status) IN (0,3))
);

CREATE TABLE payment_events (
  provider_event_id text PRIMARY KEY CHECK (provider_event_id <> ''),
  order_id uuid NOT NULL REFERENCES orders,
  event_type text NOT NULL,
  amount integer NOT NULL CHECK (amount > 0),
  outcome text NOT NULL CHECK (outcome IN ('confirmed','rejected','reconcile')),
  reason text,
  processed_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE UNIQUE INDEX one_confirmation ON payment_events (order_id) WHERE outcome = 'confirmed';

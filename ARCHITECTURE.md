# Tomato architecture

Tomato coordinates a delivery from checkout to handoff. The central design decision is **who can promise a rider's last available slot**. Redis finds nearby riders quickly. PostgreSQL serializes competing claims and enforces the final capacity limit. A worker can retry after a crash without asking the restaurant to mark the order ready again.

[Run Tomato](README.md) · [API contract](docs/api-contract.md) · [Detailed design notes](docs/architecture.md) · [Production verification](docs/release-evidence.md)

## System overview

The API and dispatch worker run as separate Node.js processes in one application container. A restaurant request commits the READY transition and durable work together. Matching starts after commit. The order can be READY with no rider, with a pending offer or with an accepted assignment.

```mermaid
flowchart TD
    Clients["React client and evaluator"] -->|HTTPS| Proxy["Nginx on EC2"]
    Proxy -->|Loopback| API["Express API and static files"]
    API -->|Orders, payments, GPS and acceptance| DB[(PostgreSQL 16)]
    DB -->|Due dispatch jobs| Worker["Dispatch worker"]
    Worker -->|Leases and offers| DB
    Worker -->|Nearby search and repair| Cache[(Redis 7)]
    API -->|GEO, quotas and notifications| Cache
    Cache -->|Pub/Sub signals| Gateway["SSE gateway in API process"]
    Gateway -->|Read current state| DB
    Gateway -->|Authorized stream via Nginx| Clients
    API -->|Customer question| Support["Support tools in API process"]
    Support -->|Authorized snapshot| DB
    Support <-->|Filtered question and tool selection| Gemini["Gemini API"]
```

### Technology and responsibilities

| Component                                                                    | Responsibilities                                                                                                                                                                           |
| ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| [React 19 client](frontend/src/main.tsx)                                     | TypeScript, Vite and Tailwind CSS for the five views. React Router handles navigation, TanStack Query refreshes state, Leaflet displays positions and Recharts displays session analytics. |
| [HTTP application](src/app.js)                                               | Node.js 24 and Express 5 serve the client and API. Zod validates inputs. The auth middleware checks signed HS256 JWTs, roles and expiry. Feature handlers check ownership.                 |
| [Orders](src/modules/orders) and [payments](src/modules/payments/webhook.js) | Use the pg driver for transaction boundaries, lifecycle rules, history, idempotency and signed payment receipts.                                                                           |
| [Worker](src/workers/dispatch.js) and [dispatch](src/modules/dispatch)       | Claim durable work, rank candidates, reserve capacity and rotate expired offers. The rider initiates acceptance through the API.                                                           |
| [Rider ingestion](src/modules/riders) and [tracking](src/modules/tracking)   | Store the latest GPS sample, project positions into Redis through ioredis, fan out changes and calculate ETA.                                                                              |
| [Support](src/modules/support)                                               | Ask Gemini to select read-only functions and render answers from authorized order facts.                                                                                                   |
| [Process supervisor](src/combined.js)                                        | Run migrations, start the API and worker, monitor child exits and coordinate shutdown.                                                                                                     |

## Data model

The diagram shows foreign-key relationships. Multiple historical assignments can reference an order. The partial unique indexes below restrict the active subset. The migration runner maintains a separate `schema_migrations` table for names, checksums and application times.

```mermaid
erDiagram
    users ||--o| customers : identifies
    users ||--o| restaurants : identifies
    users ||--o| riders : identifies
    customers ||--o{ orders : places
    restaurants ||--o{ orders : prepares
    customers ||--o{ order_idempotency : scopes
    orders |o--o| order_idempotency : resolves
    orders ||--o{ order_status_history : records
    users |o--o{ order_status_history : changes
    orders ||--o{ payment_events : receives
    orders ||--o{ dispatch_jobs : schedules
    orders ||--o{ rider_offers : generates
    riders ||--o{ rider_offers : receives
    rider_offers ||--o| rider_assignments : converts
    orders ||--o{ rider_assignments : tracks
    riders ||--o{ rider_assignments : carries
```

| Tables                                        | Relationships and constraints                                                                                                                                                                                  |
| --------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `users`, `customers`, `restaurants`, `riders` | UUID subjects have one role. Generated profile roles reference the matching user ID and role. Admins need no delivery profile. Rider capacity is positive. Latitude and longitude use bounded domains.         |
| `orders`                                      | Customer and restaurant foreign keys, pickup and delivery coordinates, positive integer total in minor units, status, version and timestamps. A paid marker is required beyond PLACED except for cancellation. |
| `order_status_history`                        | Primary key `(order_id, version)` gives each committed transition a distinct record. The actor references a user when present.                                                                                 |
| `order_idempotency`                           | Primary key `(customer_id, key)`. The order must belong to that customer. The order ID, response and status are either all present or all absent.                                                              |
| `payment_events`                              | Provider event ID is the primary key. A partial unique index permits only one confirmed event per order.                                                                                                       |
| `dispatch_jobs`                               | One pending or claimed job per order. A claimed job requires a worker ID, claim token and lease deadline. Separate indexes cover due work and expired leases.                                                  |
| `rider_offers`                                | One open offer per order. Expiry equals creation plus 30 seconds. Acceptance must precede expiry. The dispatch round records which candidates have already timed out.                                          |
| `rider_assignments`                           | A unique offer and composite foreign key bind the offer, order and rider. Active rows uniquely occupy an order and a rider slot. Release retains the assignment history.                                       |

Schema sources include [identity and orders](database/migrations/0001_identity_orders.sql), [dispatch constraints](database/migrations/0002_dispatch.sql), [location versions and time predicates](database/migrations/0003_live_dispatch.sql) and [demo isolation](database/migrations/0004_public_demo.sql).

## Order lifecycle

```mermaid
stateDiagram-v2
    [*] --> PLACED
    PLACED --> ACCEPTED: Restaurant accepts after payment
    ACCEPTED --> READY: Restaurant marks ready and queues work
    READY --> PICKED_UP: Assigned rider collects
    PICKED_UP --> DELIVERED: Assigned rider delivers and releases slot
    PLACED --> CANCELLED: Customer or restaurant
    ACCEPTED --> CANCELLED: Restaurant
    READY --> CANCELLED: Restaurant cancels dispatch and frees slot
    CANCELLED --> [*]
    DELIVERED --> [*]
```

[Order creation](src/modules/orders/orders.js) reserves the customer's idempotency key and fingerprints the normalized restaurant, total and delivery coordinates. Concurrent identical retries receive the stored 201 response. A different payload under the same key returns 409. Creation, initial history and the saved response commit together.

[Transitions](src/modules/orders/transitions.js) lock the order, check the actor and legal predecessor, increment the version and append history in the same transaction. Cancellation invalidates active work and open offers, releases any assignment and preserves payment history. There is no automatic refund. Admin access is read-only.

### Signed mock payments

The [webhook](src/modules/payments/webhook.js) reads raw bytes before JSON parsing. It checks timestamp freshness against a configurable tolerance (300 seconds by default), computes HMAC-SHA256 over the decimal timestamp, a dot and the original bytes, then compares the digest in constant time. The header format is `X-Signature: t=<seconds>,v1=<hex>`.

After validation, the transaction locks the order, checks its total and inserts the provider event. A bad signature returns 401. An amount mismatch or recorded event replay returns 409. A second distinct payment for a paid order or a payment after cancellation is recorded for reconciliation. Payment confirmation sets `paid_at`. Restaurant acceptance remains a separate authorized action.

## Asynchronous dispatch

```mermaid
sequenceDiagram
    participant K as Restaurant
    participant A as API
    participant P as PostgreSQL
    participant W as Worker
    participant G as Redis GEO
    participant R as Rider
    K->>A: Mark accepted order READY
    A->>P: Commit status, history and job
    P-->>A: Committed
    A-->>K: READY
    W->>P: Claim due job with a fresh lease token
    W->>G: Search around pickup
    G-->>W: Nearby rider IDs
    W->>P: Recheck lease and order, lock eligible rider
    alt Eligible rider found
        W->>P: Insert offer and schedule job at expiry
        R->>A: Poll own offers
        A->>P: Read live eligible offers
        A-->>R: Offer ID and order ID
        alt Rider accepts in time
            R->>A: Accept offer
            A->>P: Lock, validate, assign slot and complete job
            P-->>A: Committed assignment
            A-->>R: Assignment
        else Deadline passes
            W->>P: Reclaim job and expire old offer
            W->>G: Search for next candidate
        end
    else No eligible rider
        W->>P: Reschedule with bounded backoff
    end
```

### Queue and recovery

[Queue operations](src/queues/jobs.js) use `FOR UPDATE SKIP LOCKED` to divide work among workers. A claim transaction assigns a fresh token and lease before any Redis search. Defaults are eight jobs per batch, four concurrent handlers, a 250 ms poll interval and a 15-second lease. A full batch triggers another poll immediately.

An expired claim is eligible for takeover. [Job processing](src/modules/dispatch/process.js) checks the locked order's version, payment, READY state and lack of an active assignment. A replaced token or expired lease prevents the old worker from committing. This allows repeated execution attempts while keeping assignment effects unique. Search failures reschedule work with jitter and a bounded retry delay. PostgreSQL stores the work even if Redis is temporarily unavailable.

### Candidate selection and offer rotation

[Candidate selection](src/modules/dispatch/candidates.js) starts with up to 32 nearby entries and expands the search when necessary. PostgreSQL checks the configured radius (5 km by default), freshness, availability, demo membership, existing workload and previous timeouts. It ranks by great-circle distance to pickup, then rider ID. The worker checks eligibility again after acquiring the rider lock.

The open offer reserves capacity for 30 seconds. A new acceptance at or after the deadline returns 409 even if cleanup has not run. The worker marks the offer expired and excludes that rider for the current round. Once the round has no eligible supply, a later round can reconsider previously skipped riders. The 30 seconds is an acceptance window, not a guarantee of assignment time.

### Double-assignment prevention and capacity slots

[Offer acceptance](src/modules/dispatch/offers.js) locks the order, active job, rider and offer, then checks eligibility using the database clock after lock waits. A retry by the recorded winner returns the original assignment.

1. Under the rider lock, each live offer and each unreleased assignment counts against capacity.
2. Acceptance chooses the lowest unused slot from 1 through the rider's capacity. With capacity two, slots 1 and 2 can hold different orders. A third assignment has no valid slot.
3. The `active_order_assignment` index excludes a second winner for an order. The `active_rider_slot` index excludes duplicate occupancy of a rider's slot. A capacity foreign key and slot checks prevent inventing slot 3.
4. Acceptance, assignment and job completion commit together. Delivery or permitted cancellation sets the release fields and clears active capacity. The slot is reusable immediately.

The [race suite](tests/dispatch-races.integration.test.js) exercises concurrent acceptance, capacity contention, deadline races and recovery. Two occupied slots do not imply an optimized multi-stop route.

## Rider location and live tracking

**Ingestion.** Riders submit authenticated GPS pings every five seconds. [The conditional SQL update](src/modules/riders/location.js) updates one latest-position row, advances a version and records server receipt time. Timestamped samples must advance the prior sample and fit the allowed clock window. A rider is offline at 60 seconds of silence. A valid new ping restores freshness.

**Redis GEO.** After commit, [a Lua script](src/modules/riders/geo.js) updates the spatial index, receipt-time sorted set and version hash together. Older publications cannot overwrite newer ones. The worker periodically reprojects recent SQL rows and evicts stale entries. A missing projection can delay discovery until repair. A stale Redis entry cannot override the SQL freshness check.

**SSE.** The owning customer opens `GET /api/orders/:id/track` with a bearer token. The [gateway](src/modules/tracking/gateway.js) checks ownership, sends a snapshot and follows order and rider notifications. Redis Pub/Sub carries identifiers. Each API process batches fresh SQL reads and fans out authorized state. Five-second reconciliation repairs missed signals. Reconnection reauthorizes and returns the latest snapshot without replaying every intermediate event.

The [stream](src/modules/tracking/stream.js) retains only the latest pending frame for a slow reader. Disconnect, token expiry, terminal status or shutdown releases the subscription. Nginx buffering is disabled for streaming.

**ETA.** The [estimator](src/modules/tracking/eta.js) uses rider-to-pickup plus pickup-to-destination distance before collection, then only rider-to-destination distance. Defaults multiply Haversine distance by 1.25, divide by a smoothed speed starting at 6 m/s and add 120 seconds before pickup. Stale or insufficient movement data can suppress ETA. This heuristic has no traffic feed or street routing.

## Gemini support and grounding

[Support requests](src/modules/support/routes.js) authenticate the customer and check order ownership before inference. The API sends filtered order vocabulary and allowlisted function declarations to Gemini. It keeps the JWT, order ID, coordinates and database records on the server. The model selects functions with empty arguments.

The server binds the original customer and order to a [fresh authorized snapshot](src/modules/support/tools.js). Status and tracking run for every answer. Timeline is optional. Delay questions require delay analysis. The [classifier](src/modules/support/delay.js) compares stage timestamps with configured thresholds and considers offer expiry and rider freshness. It cannot infer traffic or a restaurant's motives.

Backend templates render facts. Invalid calls, timeouts or provider outages use the same authorized reads with `source=fallback`. The [public verification](docs/release-evidence.md) recorded `source=gemini` for both mandatory questions and a 403 for a different customer.

## Distributed rate limiting

The [Redis limiter](src/middleware/limits.js) keys fixed windows by namespace, policy and actor or client IP. One Lua execution increments the counter, sets expiry on the first hit and reads the remaining TTL. Rejected requests receive 429 and `Retry-After`. The same Redis namespace shares a quota across API processes.

During a Redis quota outage, actor generation, demo creation and support return 503. Other policies allow the request to continue through authorization and database checks. This preserves delivery operations at the cost of reduced throttling. See [policy defaults](docs/api-contract.md#request-quotas).

## AWS EC2 deployment and isolation

The [Dockerfile](Dockerfile) builds locked dependencies and the Vite client in separate stages. The non-root runtime serves the application and API on one origin. [Production Compose](compose.production.yaml) runs the app, PostgreSQL 16 and Redis 7 on one Ubuntu EC2 instance. Nginx terminates HTTPS and proxies to `127.0.0.1:3000`. Only the verified proxy peer is trusted for forwarded addresses. The data services use an internal network and named volumes without host-published ports. Redis uses append-only persistence.

The supervisor migrates before binding the API and starts the worker after a successful bind. Liveness checks HTTP. Combined readiness also requires PostgreSQL, Redis and recent worker polling. Failure of a child triggers coordinated shutdown so Compose can restart the application.

This deployment is for synthetic evaluation. The evaluator issues role credentials without registration. The [public demo](src/modules/demo/routes.js) uses a separate, bounded batch with short-lived JWTs and a private dashboard capability. Order creation and dispatch enforce matching batch membership. Simulated payments use the owning customer's order total. The evaluator webhook excludes demo orders. Session mappings expire within 20 minutes, while SQL history remains for audit.

## Measured performance and scaling limits

The [local benchmark](docs/benchmarks/phase6-summary.md) used one API, two worker processes, 100 moving riders, capacity two and a five-second ping interval. The [raw result](benchmarks/results/benchmark-1798259383733.json) predates the public demo changes.

| Measurement                                                          | Observed locally |
| -------------------------------------------------------------------- | ---------------: |
| Orders created in 120.001 seconds                                    |              300 |
| Assignments by cutoff                                                |              297 |
| Deliveries by cutoff                                                 |              207 |
| Deliveries after another 57.852 seconds                              |              300 |
| READY to assignment p95, 300 observations                            |     1,538.871 ms |
| Location to SSE p95, 109 matched samples                             |         8.965 ms |
| Duplicate assignments, capacity violations, unexpected HTTP failures |           0 each |

The separate G2 run delivered 200 orders with 100 moving riders. At this cadence the fleet averages 20 location writes per second. Keeping the latest position bounds location storage per rider but sacrifices route history.

The 2.5 orders/s arrival window exceeds the arithmetic average of 0.579 orders/s for 50,000 orders/day. It does **not** establish sustained daily throughput or EC2 capacity. Before increasing concurrency, measure queue age, lock waits, database pool use and SSE fan-out under sustained load. Additional workers can claim independent jobs, but hot riders still serialize. Multiple API replicas would need shared demo session state or session affinity. A single host remains a failure domain. Route batching and surge-aware ranking are deferred.

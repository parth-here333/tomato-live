# Approved architecture and proposed flows

See [planning approvals](decisions.md). Customer support and operations use read-only order snapshots.

M01 implements two internal operational probes. The server validates settings, owns the client lifetimes and passes a dependency check into the Express app. GET /health handles no database traffic. GET /ready runs both checks in parallel, sharing the in-flight result across simultaneous callers. Later calls retry both services. See [current OpenAPI](openapi.yaml).

PostgreSQL stores the latest accepted rider position. Preserve feature-based MVC in one deployable Node application. Routes authenticate and validate, controllers translate HTTP, services enforce policies and repositories issue parameterized pg queries on the same transaction client. JSON is the view. Keep module ownership explicit even when a transaction spans modules.

## System

```mermaid
flowchart LR
  Clients --> API[Express authentication and RBAC]
  API --> Orders[Orders and transitions]
  API --> Pay[Signed webhook]
  API --> Locations[Location ingestion]
  API --> Offers[Offer acceptance]
  Orders --> PG[(PostgreSQL)]
  Pay --> PG
  Offers --> PG
  Locations --> PG
  PG --> Jobs[Durable jobs]
  Jobs --> Worker[Dispatch and expiration worker]
  Worker --> GEO[(Redis GEO and cache)]
  Worker --> PG
  Locations --> GEO
  API --> Publisher[Post-commit Redis Pub/Sub]
  Gateway --> PG
  Publisher --> Gateway[Tracking and ETA]
  Gateway --> Clients
  API --> Support[Scoped support tools and delay rules]
  Support --> PG
  API --> Metrics[Logs and metrics]
  Worker --> Metrics
```

## Order lifecycle

The main chain is mandatory M2. Payment confirmation and rider assignment are separate facts. Proposed cancellation windows appear in [invariants](invariants.md).

```mermaid
stateDiagram-v2
  [*] --> PLACED
  PLACED --> ACCEPTED: paid and restaurant accepts
  ACCEPTED --> READY: enqueue atomically
  READY --> PICKED_UP: assigned rider collects
  PICKED_UP --> DELIVERED: release slot
  PLACED --> CANCELLED
  ACCEPTED --> CANCELLED
  READY --> CANCELLED: invalidate offers and release slot
```

## Payment

```mermaid
flowchart TD
  Receive --> Verify{Valid signature per original?}
  Verify -->|No| Reject
  Verify -->|Yes| Begin[Begin transaction and reserve event identity]
  Begin --> New{First receipt?}
  New -->|No| Replay[Reject replay without effects]
  New -->|Yes| Match[Lock and validate order and payment facts]
  Match --> Commit[Persist outcome and eligible events atomically]
  Commit --> Ack
```

Preserve raw bytes before JSON middleware. Reject mismatches without changing payment state. Commit before acknowledging success. A verified payment sets a paid marker only. Restaurant acceptance remains a separate action.

## Dispatch

```mermaid
flowchart TD
  Transition[Commit READY and job] --> Response[Return HTTP response]
  Transition --> Queue[(Durable jobs)]
  Queue --> Claim[Worker claims short lease]
  Claim --> Search[Radius search and distance ranking]
  Search --> Check{Still eligible under lock?}
  Check -->|Yes| Offer[Commit offer and expiration job]
  Check -->|No candidate| Retry[Bounded backoff and recheck]
  Retry --> Queue
  Check -->|Cancelled| Stop
  Offer --> Timer{Still open at deadline?}
  Timer -->|Yes| Expire[Expire after 30 s and try next eligible rider]
  Expire --> Queue
  Timer -->|No| Stop
```

The HTTP process never runs matching. A separate worker entry point uses the same code and image. Claim due jobs with SKIP LOCKED, commit the lease, do network work outside locks, then fence stale workers by checking the lease token and order version. Cap retry delays and retain pending work. Search near pickup, expand the candidate set within a configurable maximum radius, filter stale positions, rank by distance then rider ID. A truncated search can miss an eligible rider. Expand before declaring no match. Straight-line distance approximates travel cost.

## Offer acceptance

```mermaid
sequenceDiagram
  participant R as Rider
  participant A as API
  participant D as PostgreSQL
  R->>A: Accept own offer
  A->>D: Lock order, job, rider and offer
  A->>D: Check clock, state, freshness and free slot
  alt Valid
    A->>D: Claim slot, assign, accept offer and complete job
    D-->>A: Commit
    A-->>R: Recorded result
  else Conflict
    A->>D: Roll back
    A-->>R: Prior success or contract error
  end
```

## Live tracking

```mermaid
sequenceDiagram
  participant R as Rider
  participant D as Location service
  participant P as PostgreSQL and Redis
  participant G as Tracking gateway
  participant C as Customer
  C->>G: Authenticated order subscription
  G->>P: Read order and check owner
  R->>D: Position sample
  D->>P: Conditional update then signal after commit
  P-->>G: Rider ID signal
  G->>G: Check active assignment and refresh ETA
  G-->>C: Authorized full state
```

GET /api/orders/:id/track shares one subscription per API process while clients are connected. Successful payment, transition, acceptance and location writes signal local watchers and publish an order or rider ID plus process ID to Redis. The separate worker creates offers. Assignment occurs at acceptance. The command connection stays separate from the reconnecting subscriber. Publishers discard excess signals at 256 in flight. No business transaction waits for publication.

The gateway registers interest before reading, serializes batches of up to 128 orders and schedules another read on changes during a query or a new rider binding. It checks each client's owner against the same PostgreSQL result before sending anything. A rider index fans out to affected orders. A dedicated freshness timer handles silence. Reconciliation every five seconds and after subscription repairs missed changes. Duplicate signals cause no updates when stored state is unchanged.

Heartbeat and reconciliation timers are shared. A blocked client retains one latest pending frame and gets 30 seconds to drain. Disconnect, token expiry, shutdown and terminal states release subscriptions. The last disconnect also closes the dedicated subscriber.

### ETA heuristic

READY uses rider to pickup plus pickup to delivery, with 120 seconds for handling. PICKED_UP uses rider to delivery. Multiply Haversine meters by 1.25 and divide by speed in m/s. Round travel plus handling up to whole seconds and add to database observation time. There is no road graph or traffic feed.

Each watched assignment keeps one movement anchor and speed in memory. Start at 6 m/s. Blend 30% new displacement speed with 70% previous speed, floor 2 m/s. Ignore intervals below one second and reset to fallback on speeds above 20 m/s or long gaps. Displacements below five meters keep the anchor. After 20 seconds of stationary samples ETA is unknown until movement resumes. Restarting or removing the last watcher discards this estimate. No movement history is persisted.

## Support and delay analysis

The API authenticates, validates and checks customer ownership before inference. It extracts English order vocabulary, removes UUIDs and excludes order records, coordinates and JWTs from provider input. One Google [generateContent request](https://aistudio.google.com/api-reference/generate-content/generate-content) uses native function declarations and ANY mode. The plan must contain one to four distinct allowlisted function calls with empty arguments. No further model turn is needed. Model prose is discarded.

The server binds the original actor and order and checks ownership again in a single PostgreSQL statement after inference. No database locks span network calls. The four tools project that consistent snapshot.

- `get_order_status` supplies lifecycle, payment and active assignment facts.
- `get_order_tracking` supplies freshness, distance and ETA. It reuses the local SSE estimate for the same fresh assignment, status and location version. Otherwise the shared estimator starts at fallback speed.
- `get_order_timeline` returns lifecycle timestamps and the most recent assignment timestamp.
- `get_delay_analysis` applies the same classifier as the admin endpoint.

Status and tracking always run once for response fields. Delay questions require the delay tool. The backend adds required reads and deduplicates them. Only backend templates render facts. Disabled or missing configuration, provider errors, timeouts and invalid calls select the same authorized local tools. Logs contain fixed fallback categories or validated model and function names. The total support deadline allows five seconds beyond the provider budget for database and request work.

### Internal thresholds

These are engineering assumptions in seconds. They identify time spent in the current stage and establish no contractual delivery deadline or physical cause.

| Stage start                     | Environment variable      | Default | Classification at or above threshold     |
| ------------------------------- | ------------------------- | ------: | ---------------------------------------- |
| Placement without payment       | DELAY_PAYMENT_SECONDS     |     300 | PAYMENT_PENDING                          |
| Payment before acceptance       | DELAY_ACCEPTANCE_SECONDS  |     180 | RESTAURANT_ACCEPTANCE_PENDING            |
| Acceptance before READY         | DELAY_PREPARATION_SECONDS |    1200 | RESTAURANT_PREPARATION_DELAY             |
| READY without active assignment | DELAY_ASSIGNMENT_SECONDS  |     120 | WAITING_FOR_RIDER or RIDER_OFFER_EXPIRED |
| Active assignment before pickup | DELAY_PICKUP_SECONDS      |     600 | RIDER_PICKUP_DELAY                       |
| Pickup before delivery          | DELAY_DELIVERY_SECONDS    |    1800 | DELIVERY_DELAY                           |

Terminal orders return NOT_APPLICABLE. Missing or invalid stage timing returns INSUFFICIENT_DATA. Both use null delayed. For a measured overrun, the stage wins. An expired offer takes priority over generic assignment waiting, including open offers already past their deadline. Evidence retains offer count, latest offer and expiration times, dispatch attempts, assignment, payment and location facts. Below the threshold a silent assigned rider produces RIDER_LOCATION_STALE with delayed false. Otherwise the result is NO_DELAY_DETECTED. No traffic, weather, staffing or refund conclusions are inferred.

## Phase 6.5 local frontend

The optional Vite client proxies loopback HTTP and authenticated fetch streams. A single tab holds independent evaluation JWTs, a separate opaque operator capability, display names, chat history, carts and sample line items. TanStack Query refreshes health, session state and the selected rider's offer feed. The SSE connection follows the selected customer's order across role switches. Leaflet interpolates confirmed samples for display. Simulations call the same client functions and wait for observed database state.

Only a development API with both demo and evaluation flags enabled registers the loopback helpers. The evaluation JSON stays unchanged. A response header grants read access to that batch only. The process keeps up to 100 batches or 2,000 customer mappings, whichever limit is reached first. The payment helper verifies the customer JWT, session membership and order ownership, derives the amount from PostgreSQL and forwards a deterministic signed event to the original webhook. A separate quota key exercises the existing Redis limiter. No new business schema, assignment path or production quota change. See [local usage](frontend-demo.md).

## Phase 7 process lifecycle

The [deployment supervisor](../src/combined.js) uses direct Node children. The migration process exits before the listener opens. Only a successful bind starts the worker. The API reports readiness when the dependency probes respond and the worker has completed a recent SQL poll. The default heartbeat budget is 30 seconds, extended for long configured leases or polling intervals. Independent API mode probes the stores only.

A failed child drains its sibling and fails the deployment for a platform restart. SIGINT and SIGTERM propagate to both children. They drain within the original shutdown deadline with a one-second supervisor margin. An IPC disconnect also signals shutdown. Offer and lease deadlines remain database decisions. HTTP requests still only enqueue READY work.

Production logging records dependency changes, slow requests, failures, conflicts, throttling, tracking lifecycle, batch outcomes, expired offers, recovered leases and committed assignment creation. Route templates replace user paths. Express serves the React client on explicit UI paths and the standalone tracker at /track. API errors remain JSON. Read the [deployment runbook](deployment.md) for TLS, quotas, CORS, recovery and resource budgets.

## Public demo isolation

With both evaluation and public demo flags enabled in production, the server provisions a fixed batch through the evaluator generator. Migration 0004 tags participants with a shared UUID and expiry. NULL identifies ordinary evaluator actors. Order creation compares the two participants and locks demo customers before enforcing five persisted orders per customer. The worker compares the customer and rider tags both in search and under the rider lock. An expired batch cannot keep an unassigned READY job retrying.

The browser holds short-lived role JWTs and an opaque snapshot capability in memory. Process restart invalidates the capability. A timer retires mappings after at most 20 minutes. Normal freshness eviction removes silent riders from GEO. Synthetic SQL history is retained for audit. No automatic deletion or cross-batch cleanup runs. Use one API process for this dashboard.

The demo payment handler derives the total from the owned database row, signs and verifies a fixed event in memory and uses the same locked payment transaction. The public challenge webhook excludes demo rows even with the correct evaluator signature. The quota probe and load controls remain development-only.

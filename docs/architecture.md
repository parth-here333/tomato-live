# Approved architecture and proposed flows

See [planning approvals](decisions.md). The diagrams describe future behavior.

M01 implements two internal operational probes. The server validates settings, owns the client lifetimes and passes a dependency check into the Express app. GET /health handles no database traffic. GET /ready runs both checks in parallel, sharing the in-flight result across simultaneous callers. Later calls retry both services. See [current OpenAPI](openapi.yaml).

The remaining design is planned. PostgreSQL location writes in the diagrams illustrate one candidate pending M08 benchmarking. Preserve feature-based MVC in one deployable Node application. Routes authenticate and validate, controllers translate HTTP, services enforce policies and repositories issue parameterized pg queries on the same transaction client. JSON is the view. Keep module ownership explicit even when a transaction spans modules.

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
  PG --> Jobs[Durable jobs and outbox]
  Jobs --> Worker[Dispatch and expiration worker]
  Worker --> GEO[(Redis GEO and cache)]
  Worker --> PG
  Jobs --> Publisher[Projection and event relay]
  Publisher --> GEO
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

The HTTP process never runs matching. A separate worker entry point uses the same code and image. Claim due jobs with SKIP LOCKED, commit the lease, do network work outside locks, then fence stale workers by checking the lease token and order version. Limit retries, record exhausted jobs and allow safe replay. Search near pickup (proposed), expand the candidate set within a configurable maximum radius, filter stale positions, rank by distance then rider ID. A truncated search can miss an eligible rider. Expand before declaring no match. Straight-line distance approximates travel cost.

## Offer acceptance

```mermaid
sequenceDiagram
  participant R as Rider
  participant A as API
  participant D as PostgreSQL
  R->>A: Accept own offer
  A->>D: Lock order, rider, offer in order
  A->>D: Check clock, state, freshness and free slot
  alt Valid
    A->>D: Claim slot, assign, close offers and append event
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
  participant P as Storage and relay
  participant G as Tracking gateway
  participant C as Customer
  C->>G: Authenticated order subscription
  G->>P: Verify ownership and read versioned snapshot
  R->>D: Position sample
  D->>P: Conditional update and event
  P-->>G: New committed position
  G->>G: Check active assignment and refresh ETA
  G-->>C: Authorized versioned update
```

Use SSE on GET /api/orders/:id/track. Subscribe before reading the snapshot, buffer newer versions, resync after gaps and close on revocation. Coalesce slow consumers to the latest position. Cache only rebuildable projections. Compare location versions on projection writes, reconcile from PostgreSQL after Redis loss. Keep freshness checks authoritative in PostgreSQL.

ETA uses remaining legs and smoothed speed with a sample timestamp and explicit unknown when inputs are inadequate. Delay rules compare ETA to the promised time when available and expose reasons. Support reads owner-scoped facts via allowlisted tools. Render status directly from those facts and fail closed on unavailable data. Log correlation IDs, transition outcomes, queue age, conflicts and latency without tokens, exact coordinates or payloads. See [decisions](decisions.md) and [safety cases](invariants.md).

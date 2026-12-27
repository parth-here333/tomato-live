# API contract

[Original contract](problem-statement.md) fixes the paths, Idempotency-Key, hook shapes and signature below, order fields, JWT roles, consistent errors and OpenAPI. SSE is the approved tracking option. GET /docs serves the current specification. Orders, payment receipt, evaluation actors, location and rider offers are implemented. Live customer tracking is available. Customer support and admin delay analysis are available.

## HTTP conventions

Implementation choices below apply to existing endpoints. Future routes are proposals. Protected routes use Authorization: Bearer with a JWT. JSON bodies use Content-Type: application/json. Validate identifiers, ownership, role and body before effects. Return one error shape, e.g. `{"error":{"code":"VALIDATION_ERROR","message":"Invalid request","details":[]}}`. Use 400 invalid input, 401 invalid identity or signature, 403 forbidden, 404 missing or hidden resource, 409 conflict, 503 unavailable. GET requests are safe to repeat. Admin privileges require explicit policy. No additional required hook fields.

| ID and exact method/path                           | Access                                                              | Input and validation                                                 | Success                   | Repeat behavior and evaluator checks                        |
| -------------------------------------------------- | ------------------------------------------------------------------- | -------------------------------------------------------------------- | ------------------------- | ----------------------------------------------------------- |
| API-02 POST /api/orders                            | Customer                                                            | Required Idempotency-Key, restaurant_id, total and optional delivery | 201 order                 | Replay original result, 409 changed body                    |
| API-03 POST /api/orders/:id/status                 | Owning restaurant, assigned rider or cancelling customer per policy | Allowed target status and legal source                               | 200 order                 | Reject illegal repeat 409, no duplicate job                 |
| API-04 POST /api/riders/:id/location               | Same rider                                                          | Latitude ±90, longitude ±180, optional ISO timestamp                 | 200 acknowledgement       | 409 for stale or future samples outside policy              |
| API-05 POST /api/riders/:id/offers/:offerId/accept | Same rider                                                          | Path IDs, no required body, live offer                               | 200 assignment            | Replay winner result, 409 expired or lost                   |
| API-06 GET /api/orders/:id                         | Owner, scoped restaurant, assigned rider or permitted admin         | Order ID                                                             | 200 order                 | Test isolation and order fields                             |
| API-07 GET /api/orders/:id/track                   | Owning customer                                                     | Order ID                                                             | 200 text/event-stream     | Reauthorize and return the latest snapshot, no event replay |
| API-08 POST /api/eval/actors                       | Evaluation flag only                                                | Exact counts, near and rider_capacity below                          | 200 actors                | Fresh fixtures per call, 404 when disabled                  |
| API-09 GET /api/riders/:id/offers                  | Same rider                                                          | Rider ID                                                             | 200 offers wrapper        | Poll live own offers only, empty array when none            |
| API-10 POST /api/payments/webhook                  | Provider signature, no JWT                                          | Exact body and header below                                          | 200 acknowledgement       | Reject replay 409 and forgery 401                           |
| API-11 POST /api/support/ask                       | Owning customer                                                     | Order reference and nonempty question                                | 200 grounded answer       | Read-only tools, no mutations on retry                      |
| API-12 GET /docs                                   | Public                                                              | No body                                                              | 200 OpenAPI documentation | Check all paths against router                              |

## Exact evaluation shapes with illustrative values

API-08 input. Enable on the evaluation deployment via an environment flag (ENABLE_EVAL_ENDPOINTS, default off elsewhere). No bootstrap token required. Isolate evaluation data.

```json
{
  "riders": 1,
  "restaurants": 1,
  "customers": 1,
  "near": { "lat": 19.076, "lng": 72.8777 },
  "rider_capacity": 2
}
```

API-01 response. Return requested counts, generated IDs and usable JWTs for each actor. Token strings here are placeholders.

```json
{
  "riders": [{ "id": "r1", "token": "rider-jwt", "capacity": 2 }],
  "restaurants": [{ "id": "s1", "token": "restaurant-jwt" }],
  "customers": [{ "id": "c1", "token": "customer-jwt" }]
}
```

API-09 response

```json
{
  "offers": [
    { "offer_id": "f1", "order_id": "5a8639fe-8878-4968-85a8-a3dbdd3cc134" }
  ]
}
```

API-10 input

```json
{
  "id": "evt1",
  "type": "payment.succeeded",
  "data": {
    "order_id": "5a8639fe-8878-4968-85a8-a3dbdd3cc134",
    "amount": 45000
  }
}
```

Required header exactly `X-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256(secret, "<t>.<raw body>")>`. Use the public evaluation-only value `whsec_aiopen_r2_test` through deployment environment configuration (PAYMENT_WEBHOOK_SECRET). Never use this published value in production. Do not commit operational credentials.

Capture exact bytes before JSON parsing. Authenticate the timestamp text, a literal dot and untouched bytes including whitespace. Validate format and compare equal-length decoded digests in constant time. Reject stale timestamps and duplicate IDs even if correctly signed. See [payment policy](invariants.md).

HOOK-02 minimum order response. IDs are UUIDs and monetary values use integer minor units.

```json
{
  "id": "5a8639fe-8878-4968-85a8-a3dbdd3cc134",
  "status": "PLACED",
  "total": 45000
}
```

## Orders and status

POST /api/orders takes a customer Bearer token and a trimmed 1–255 character Idempotency-Key. Use the UUID of a restaurant from the actor response.

```json
{
  "restaurant_id": "042a3981-c817-4623-be3f-73168e8fb0e6",
  "total": 500,
  "delivery": { "lat": 23.03, "lng": 72.58 }
}
```

The challenge supplies no catalog. For evaluation the customer supplies total, a positive integer from 1 to 2147483647 minor units. Payment amount must match exactly. Pickup comes from the restaurant. Omit delivery to use the customer profile. If present supply both coordinates in [-90,90] latitude and [-180,180] longitude. Other fields, including customer ID, payment and status overrides, are rejected.

The validated restaurant UUID, amount and optional coordinates determine the request fingerprint independently of JSON property order. A key is scoped to the customer. Identical retries replay the original HTTP 201 snapshot even after payment or status changes. Changed inputs return 409. Failed transactions reserve nothing.

GET /api/orders/:id returns current order details and the active rider_id or null. Only the owning customer, owning restaurant, currently assigned rider or a read-only admin may retrieve the order. Missing orders return 404. Unrelated actors receive 403.

POST /api/orders/:id/status takes only the target status, e.g. `{"status":"ACCEPTED"}`.

| Actor             | Source                    | Target    | Conditions                                        |
| ----------------- | ------------------------- | --------- | ------------------------------------------------- |
| Owning restaurant | PLACED                    | ACCEPTED  | Confirmed payment                                 |
| Owning restaurant | ACCEPTED                  | READY     | Insert one versioned job atomically               |
| Assigned rider    | READY                     | PICKED_UP | Active slot                                       |
| Assigned rider    | PICKED_UP                 | DELIVERED | Release slot once                                 |
| Owning customer   | PLACED                    | CANCELLED | Invalidate work and retain payment facts          |
| Owning restaurant | PLACED, ACCEPTED or READY | CANCELLED | Invalidate work, open offers and release any slot |

Admins cannot change status. Illegal sources and repeated authorized changes return 409. Unauthorized actors or targets return 403. The completing rider's delivery retry returns 409 after slot release. Terminal orders cannot advance. Cancellation clears pending or claimed jobs and lease fields, preserves paid_at and never issues refunds. After claiming a job, workers lock the order first and recheck version, READY and lease before acting.

## Payment outcomes

POST /api/payments/webhook accepts uncompressed UTF-8 JSON up to 32 KiB without JWT. Sign the literal Unix seconds, a dot and the exact transmitted bytes. Send the digest as 64 hex digits in the header shown above. PAYMENT_WEBHOOK_TOLERANCE_SECONDS defaults to 300 in either direction. Missing configuration returns 503. Invalid or stale signatures return 401 before JSON parsing.

Only payment.succeeded with a nonblank event ID of up to 255 characters without whitespace is accepted. Invalid structure returns 400, unknown order 404 and mismatched amount 409. A first valid payment sets paid_at without changing PLACED and returns 200 with `{"outcome":"confirmed"}`. Reusing a processed event ID returns 409. A different ID after confirmation records a reconciliation event and returns 409 without changing the original payment. A new matching event after cancellation returns 200 with `{"outcome":"reconcile"}` and leaves the order unchanged.

## Rider requests

Send `{"lat":19.076,"lng":72.8777}` with an optional ISO timestamp including zone. Timestamped pings must advance the stored sample time and be within −60 to +5 seconds of PostgreSQL receipt. Untimestamped pings use receipt order. Success returns lat, lng and received_at. Silence for 60 seconds excludes the rider. A valid ping restores availability.

Offer acceptance takes no body and returns assignment_id, order_id and rider_id. A missing offer returns 404, foreign ownership 403 and a lost or expired offer 409. Winning retries return the recorded assignment even after release.

## Customer support

POST `/api/support/ask` requires the owning customer. Send exactly one UUID order_id and a trimmed question of 1–500 characters. Missing or invalid credentials return 401, a foreign owner or role 403, an unknown order 404, invalid or unsupported input 400 and unavailable order data 503. No provider request precedes validation and authorization.

```json
{
  "order_id": "5a8639fe-8878-4968-85a8-a3dbdd3cc134",
  "question": "why is it late?"
}
```

Example with a provider outage and a recorded READY wait above the assignment threshold.

```json
{
  "order_id": "5a8639fe-8878-4968-85a8-a3dbdd3cc134",
  "answer": "Your food is ready and awaiting a rider. A reliable ETA is currently unavailable. The wait for a rider has exceeded our assignment window.",
  "status": "READY",
  "eta_seconds": null,
  "estimated_arrival_at": null,
  "delay_reason": "WAITING_FOR_RIDER",
  "source": "fallback"
}
```

Source is gemini for validated live calls, fallback for local answers, and simulated only in injected tests. An optional timeline contains recorded UTC timestamps or null. delay_reason is null unless delay analysis runs and detects a stage overrun. ETA uses the tracking heuristic. Stale positions suppress ETA. Delivery returns zero and the recorded completion time.

Internal GET `/api/admin/orders/:id/delay` requires an admin JWT and returns stage timing, classification and factual evidence without identities or coordinates. It does not invoke Gemini. See [thresholds and priority](architecture.md#support-and-delay-analysis).

## Customer tracking

GET `/api/orders/:id/track` requires the owning customer's bearer JWT. Missing or invalid credentials return 401, another role or owner 403, invalid UUID 400 and unknown order 404 before SSE headers. See [curl and browser usage](../README.md#live-customer-tracking).

Each blank-line-delimited event contains a complete state. The first event is snapshot. Subsequent events use status (including payment confirmation), assignment, location, completed or cancelled. ETA travels with the state. Reconnects reauthorize and read current state. There are no event IDs or historical replay. Rapid changes can coalesce.

```text
event: snapshot
data: {"order_id":"1d05c0f0-0525-4fc3-ae1c-d559e2a92b8b","status":"PLACED","rider":null,"location_updated_at":null,"eta_seconds":null,"estimated_arrival_at":null,"distance_remaining_m":null,"updated_at":"2026-12-26T04:01:44.112Z"}

event: location
data: {"order_id":"1d05c0f0-0525-4fc3-ae1c-d559e2a92b8b","status":"PICKED_UP","rider":{"id":"4f563d49-5619-4d9f-bc77-5d4660899629","lat":23.01,"lng":72},"location_updated_at":"2026-12-26T04:01:44.421Z","distance_remaining_m":1390,"eta_seconds":232,"estimated_arrival_at":"2026-12-26T04:05:36.424Z","updated_at":"2026-12-26T04:01:44.421Z"}

```

Times are ISO UTC. updated_at represents the latest contributing order, assignment or location timestamp. location_updated_at is the rider's last server receipt time. At 60 seconds of silence the rider ID remains visible but coordinates, remaining distance and ETA become null. Unassigned orders have null rider and ETA. Delivery clears the rider and returns zero seconds and the delivery timestamp. Cancellation clears the rider and ETA. Both close the connection, including after a terminal initial snapshot. Token expiry also ends the stream.

## Request quotas

Redis counts start at the first eligible request in each fixed window. RATE_WINDOW_MS defaults to 60000. Identity is the verified actor UUID on protected routes. Only public actor creation and payment use a network address. Express ignores forwarded addresses by default. TRUSTED_PROXY_IPS optionally lists exact trusted proxy IPs for sanitized ingress. Health, readiness and docs are exempt.

| Variable      | Requests per window | Scope                                                                          |
| ------------- | ------------------: | ------------------------------------------------------------------------------ |
| RATE_ORDERS   |                 600 | Customer order creation, including retries                                     |
| RATE_LOCATION |                 120 | Rider pings                                                                    |
| RATE_OFFERS   |                 600 | Rider polling                                                                  |
| RATE_ACCEPT   |                 300 | Rider acceptance                                                               |
| RATE_SUPPORT  |                  30 | Customer support                                                               |
| RATE_GENERAL  |                1200 | Shared per actor for order reads, transitions, SSE opens and admin delay reads |
| RATE_ACTORS   |                  60 | Actor batches per peer                                                         |
| RATE_WEBHOOK  |                3000 | Webhook attempts per peer, including signature failures                        |

A single Lua execution increments the namespaced counter, sets its first-hit expiry and reads remaining TTL. Rejected attempts never extend the window. Counted requests receive RateLimit-Limit, RateLimit-Remaining and RateLimit-Reset (seconds). Over-limit requests return 429 with RATE_LIMIT_EXCEEDED and Retry-After rounded up to at least one second. A fixed-window boundary can admit two adjacent bursts. SSE events consume no additional quota.

Redis check failures return 503 for evaluation generation and support. Other endpoints continue through normal authentication, signature checks and database guards. A throttled warning records the affected policy. This preserves ongoing delivery operations during cache outages.

## Optional public demonstration

POST `/api/demo/session` with `{}` returns the evaluator actor shape and a private `X-Demo-Session` response header. Send that header to GET `/api/demo/state` for the batch snapshot. POST `/api/demo/payment` with the owning demo customer JWT and `{"order_id":"<uuid>"}` simulates a payment. No signature is returned. The normal evaluation actor route grants no dashboard access.

Sessions last up to 20 minutes with two customers, six restaurants, four riders, two slots per rider and five orders per customer. Creation permits four attempts per IP and 20 globally each minute. Snapshot reads allow six per second per capability. Both demo features require evaluation mode. Public mode requires `ENABLE_PUBLIC_DEMO=true` in production. Local mode requires `ENABLE_LOCAL_DEMO=true` in development.

# API contract plan

[Original contract](problem-statement.md) fixes the paths, Idempotency-Key, hook shapes and signature below, order fields, JWT roles, consistent errors and OpenAPI. SSE is the approved tracking option. No challenge routes exist yet. Add OpenAPI paths, schemas, security, examples, errors and contract tests with each endpoint. Serve the evolving document at /docs and validate complete parity in M24.

## Proposed HTTP conventions

Everything beyond those explicit constraints is proposed, including role boundaries, header transport, types, success codes and error policies. Protected routes use Authorization: Bearer with a JWT. JSON bodies use Content-Type: application/json. Validate identifiers, ownership, role and body before effects. Return one error shape, e.g. `{"error":{"code":"INVALID_INPUT","message":"Invalid request"}}`. Use 400 invalid input, 401 invalid identity or signature, 403 forbidden, 404 missing or hidden resource, 409 conflict, 503 unavailable. GET requests are safe to repeat. Admin privileges require explicit policy. No additional required hook fields.

| ID and exact method/path                           | Proposed access                                                     | Input and validation                                                  | Proposed success          | Repeat behavior and evaluator checks                                 |
| -------------------------------------------------- | ------------------------------------------------------------------- | --------------------------------------------------------------------- | ------------------------- | -------------------------------------------------------------------- |
| API-02 POST /api/orders                            | Customer                                                            | Required Idempotency-Key, validate positive quantities and restaurant | 201 order                 | Replay original result, 409 changed body                             |
| API-03 POST /api/orders/:id/status                 | Owning restaurant, assigned rider or cancelling customer per policy | Allowed target status and legal source                                | 200 order                 | Reject illegal repeat 409, no duplicate job                          |
| API-04 POST /api/riders/:id/location               | Same rider                                                          | Finite lat/lng in supported GEO range, optional sample sequence       | 200 acknowledgement       | Ignore stale sequence, test offline recovery                         |
| API-05 POST /api/riders/:id/offers/:offerId/accept | Same rider                                                          | Path IDs, no required body, live offer                                | 200 assignment            | Replay winner result, 409 expired or lost                            |
| API-06 GET /api/orders/:id                         | Owner, scoped restaurant, assigned rider or permitted admin         | Order ID                                                              | 200 order                 | Test isolation and order fields                                      |
| API-07 GET /api/orders/:id/track                   | Owning customer                                                     | Order ID, optional Last-Event-ID                                      | 200 text/event-stream     | Reauthorize, latest snapshot then versioned position, status and ETA |
| API-08 POST /api/eval/actors                       | Evaluation flag only                                                | Exact counts, near and rider_capacity below                           | 200 actors                | Fresh fixtures per call, 404 when disabled                           |
| API-09 GET /api/riders/:id/offers                  | Same rider                                                          | Rider ID                                                              | 200 offers wrapper        | Poll live own offers only, empty array when none                     |
| API-10 POST /api/payments/webhook                  | Provider signature, no JWT                                          | Exact body and header below                                           | 200 acknowledgement       | Reject replay 409 and forgery 401                                    |
| API-11 POST /api/support/ask                       | Owning customer                                                     | Order reference and nonempty question                                 | 200 grounded answer       | Read-only tools, no mutations on retry                               |
| API-12 GET /docs                                   | Public                                                              | No body                                                               | 200 OpenAPI documentation | Check all paths against router                                       |

## Exact evaluation shapes with illustrative values

API-08 input. Enable on the evaluation deployment via an environment flag (proposed ENABLE_EVAL_ACTORS, default off elsewhere). No bootstrap token required. Isolate evaluation data.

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
{ "offers": [{ "offer_id": "f1", "order_id": "o1" }] }
```

API-10 input

```json
{
  "id": "evt1",
  "type": "payment.succeeded",
  "data": { "order_id": "o1", "amount": 45000 }
}
```

Required header exactly `X-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256(secret, "<t>.<raw body>")>`. Use the public evaluation-only value `whsec_aiopen_r2_test` through deployment environment configuration (proposed PAYMENT_WEBHOOK_SECRET). Never use this published value in production. Do not commit operational credentials.

Capture exact bytes before JSON parsing. Authenticate the timestamp text, a literal dot and untouched bytes including whitespace. Validate format and compare equal-length decoded digests in constant time. Reject stale timestamps and duplicate IDs even if correctly signed. See [payment policy](invariants.md).

HOOK-02 minimum order response. Types and units proposed.

```json
{ "id": "o1", "status": "PLACED", "total": 45000 }
```

## Illustrative non-hook requests

Proposals only, in order of creation, transition, rider position and support. Derive total server-side in integer minor units. The challenge does not define menu provisioning, item pricing, ID types or timestamp fields.

```json
{ "restaurant_id": "s1", "items": [{ "item_id": "i1", "quantity": 1 }] }
```

```json
{ "status": "READY" }
```

```json
{ "lat": 19.076, "lng": 72.8777, "sequence": 42 }
```

```json
{ "order_id": "o1", "question": "why is it late?" }
```

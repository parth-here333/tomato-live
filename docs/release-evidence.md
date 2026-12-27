# Release verification · 27 December 2026

The tested application revision is [8e8f9d0](https://github.com/parth-here333/tomato-live/commit/8e8f9d0562790e7de68fb1b96f0e9226aa4882e0). Only the application container changed. The previous EC2 directory had no Git metadata. The saved image starts with `82a345173a69`. The new x86-64 Docker image starts with `00f3fd993933` on both machines. A private backup holds the old source, configuration, Nginx output and PostgreSQL dump. Its archive catalog was readable. A restore was not exercised.

## Public HTTPS

The [app](https://13.202.220.157/) serves the full React client and [existing-order tracker](https://13.202.220.157/track). Certificate verification remained enabled. The observed certificate expires 2 January 2027 at 21:15:35 UTC. The Snap Certbot renewal timer was active with a webroot configuration and a reload-nginx deploy hook. Future renewal is untested. The Docker edge gateway is the only trusted peer and Nginx replaces forwarded client addresses. A Redis quota key used the client bucket. The host published only the app on loopback, with PostgreSQL and Redis on internal networking.

External results from [the smoke runner](../scripts/deployment-smoke.js) and a separate two-rider rotation check follow. No hosted stress test was run.

| Operation                                                               | HTTP result and observation                                                                          |
| ----------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| GET /, /customer, /restaurant, /rider, /operations, /simulation, /track | 200 including direct navigation to nested customer and operations routes                             |
| GET /health, /ready, /docs, /food.png                                   | 200 including OpenAPI YAML and image/png                                                             |
| GET /api and unknown API path                                           | 404, no SPA fallback                                                                                 |
| POST /api/eval/actors                                                   | 200, evaluator JWTs and capacity two                                                                 |
| POST /api/riders/:id/location                                           | 200 for both riders and a subsequent move                                                            |
| POST /api/orders                                                        | 201 twice with one idempotent ID, 400 without the key                                                |
| POST /api/payments/webhook                                              | 200 for the challenge HMAC, 401 for forgery, 409 for replay                                          |
| POST /api/orders/:id/status                                             | 200 through delivery and separate cancellation, 409 for unpaid acceptance and illegal transition     |
| GET /api/riders/:id/offers                                              | 200, nearest of two eligible riders, exact offer_id and order_id shape, rotation after timeout       |
| POST /api/riders/:id/offers/:offerId/accept                             | 200 within deadline, 409 after waiting 30.6 seconds                                                  |
| GET /api/orders/:id                                                     | 200 with owner JWT, 401 without it, rider released on delivery                                       |
| GET /api/orders/:id/track                                               | 200 event stream, lower ETA after movement and terminal delivery event, 403 for foreign customer     |
| POST /api/support/ask                                                   | 403 for foreign customer, 200 for both questions with source gemini after activation                 |
| POST /api/demo/session                                                  | 200, separate synthetic batches                                                                      |
| GET /api/demo/state                                                     | 401 without capability, 200 with own batch, 429 in eight concurrent reads, 200 after 1.2 seconds     |
| POST /api/demo/payment                                                  | 401 without JWT, 403 for another batch, 200 for owner. Cross-batch restaurant selection returned 404 |
| GET and POST /api/demo/quota                                            | 404, local probe absent                                                                              |

## Browser and persistence

Headless Firefox loaded the landing page at 1350 px without horizontal overflow. Start Demo opened six kitchens. Checks covered menu, cart, restaurant, rider, dispatch, fleet, analytics, inspector, support and the standalone tracker. The inspector masked token fields. No HTTP resource requests appeared on the HTTPS page. Leaflet loaded tiles. The simulation displayed an assigned rider, a changing ETA, pickup and delivery. The customer received terminal SSE and the scenario reported release. Screenshots remain local under the ignored frontend browser directory with the release- prefix.

The database recorded released assignments for both evaluator deliveries (baseline and new release) and the browser delivery. The two controlled cancellations had no assignment. Seventeen stale riders were outside the 60-second freshness window and none counted as online. Application logs recorded worker startup, assignments and expiry. No common credential markers appeared in the sampled structured logs.

## Support and qualifications

Both “Where is my order?” and “Why is it late?” returned PICKED_UP, a 348-second ETA matching tracking and a null delay reason for a recent pickup. Firefox also displayed a grounded READY answer. At the first check production AI was disabled with no key. Model discovery succeeded with the local key and listed gemini-3.5-flash-lite for generateContent. [Published pricing](https://ai.google.dev/gemini-api/docs/pricing) lists a free tier. The owner subsequently confirmed Free Tier and passed the local verifier.

See [the local workload evidence](benchmarks/phase6-summary.md) for G2 and the 300-order arrival window. These predate the public-demo changes. The [85-row review](final-compliance-report.md) separates local checks from hosted observations.

E33 · 27 December 2026 · The activation helper rejected the local key format before transfer. After correcting validation and activating Gemini on EC2, public POST /api/support/ask returned 403 for a foreign customer and 200 with source=gemini for both owner questions. For “Where is my order?” gemini-3.5-flash-lite requested get_order_tracking. For “Why is it late?” it requested get_delay_analysis. EC2 logs confirmed execution of both requested tools and the required status and tracking lookups. Both answers matched PICKED_UP and the 348-second SSE ETA. The fresh pickup had no detected delay. Delivery and release passed.

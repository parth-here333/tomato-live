# Milestones

Only M00 assigned. Numbers in dependencies denote milestones. IDs reference [checkpoints](checkpoints.md). Write and test OpenAPI definitions with each route, publish incrementally and validate the full document in M24. Each row is done when its acceptance criterion and tests pass, results are recorded, checkpoints and progress updated and remaining gaps disclosed. Stop for review each time. External actions require separate permission.

M01 already has a host listener, health route, npm scripts and Compose data services. M02 has a pool and empty directories. M03–M16 have some directory placeholders only. M24 has local setup notes. Establish constraints at M02 and race tests at first write. M12 and M17 extend coverage. M20–M22 are bonus features. M00 documentation completion is independent of external eligibility.

| Milestone and objective                                  | ID          | Needs    | Concepts and expected work                                         | Acceptance                                                    | Required tests                                     |
| -------------------------------------------------------- | ----------- | -------- | ------------------------------------------------------------------ | ------------------------------------------------------------- | -------------------------------------------------- |
| M00 - Repository audit and requirement mapping           | ARCH-01     | —        | Traceability, inventory and source reconciliation                  | Map clauses to planned verification                           | Compare verbatim text and links                    |
| M01 - Project foundation and infrastructure              | ARCH-02     | 00       | Lifecycle, validate env and separate app startup                   | Health works and invalid config fails safely                  | HTTP smoke, shutdown and missing env               |
| M02 - Database schema, migrations and indexing           | ARCH-03     | 01       | Relational integrity, versioned migrations and unique active slots | Clean DB builds with I01–I07 guards and job keys              | Apply twice, violate constraints and inspect plans |
| M03 - JWT authentication, RBAC, validation and errors    | AUTH-01     | 01,02    | Identity, JWT verification and role policies                       | Invalid input and unauthorized requests fail safely           | Expired token, wrong role and malformed body       |
| M04 - Evaluation actor generation API                    | API-01      | 03       | Feature gating and evaluator fixtures                              | Disabled by default, enabled response matches source          | Flag off/on and exact fixture comparison           |
| M05 - Order creation and idempotency                     | ORDER-01    | 03       | Atomic creation with scoped deduplication                          | One order per valid key with id, status and total             | I06 and response schema                            |
| M06 - Payment webhook and replay protection              | PAY-01      | 05       | Sender authentication and event ledger                             | Only authentic payments affect state once                     | I07–I08 and original signature vectors             |
| M07 - Order state machine and cancellation               | ORDER-02    | 05,06    | Legal edges, guarded transitions and atomic READY job insertion    | Unpaid acceptance and invalid edges fail                      | I04–I05, I14 and role matrix                       |
| M08 - Rider location ingestion and offline detection     | LOC-01      | 03       | Versioned locations and freshness predicates                       | Latest valid position wins and silence excludes at 60 s       | I09 and I13                                        |
| M09 - Geospatial nearest-rider search                    | LOC-02      | 08       | Redis GEO projection and distance ranking                          | Nearest eligible result agrees with oracle on fresh data      | Sparse, dense, tie and cache rebuild               |
| M10 - Asynchronous dispatch queue and worker             | DISPATCH-01 | 07,09    | Durable jobs, leases and bounded retries                           | No match work in HTTP and stale jobs harmless                 | I12, worker outage and cancellation                |
| M11 - Rider offers, acceptance and timeout handling      | DISPATCH-02 | 10       | Offer lifecycle and transactional slot claims                      | Only valid winner before 30 s, expiry retries safely          | I01–I04, I09 and own-offer polling                 |
| M12 - Concurrency control and capacity enforcement       | DISPATCH-03 | 11       | Audit lock order, release paths and retry policy                   | Capacity holds across workers and releases                    | I01–I04, deadlock and crash recovery               |
| M13 - Real-time customer tracking                        | TRACK-01    | 11,03    | Authenticated subscriptions and snapshot recovery                  | Owner receives current version after reconnect                | I10, slow reader and reassignment                  |
| M14 - Dynamic ETA calculation                            | TRACK-02    | 13       | Remaining distance and speed smoothing                             | Fresh positions update finite ETA                             | Stopped rider, arrival and missing sample          |
| M15 - AI support with grounded tool calling              | AI-01       | 07,13    | Scoped tools and deterministic status rendering                    | Answers use only authorized order facts                       | I11 and cross-owner prompt                         |
| M16 - Delay classification                               | AI-02       | 14,15    | Classify lateness using proposed rules                             | Reference cases match and missing data handled                | Boundary fixtures and unknown ETA                  |
| M17 - Dispatch race integration testing                  | TEST-01     | 12       | Concurrent database sessions and failure injection                 | No duplicate assignments across repeated races                | Barrier races and history queries                  |
| M18 - 200 orders and 100 moving riders simulator         | TEST-02     | 14,17    | Seeded workload and moving actors                                  | Reproducible 200 orders and 100 riders at 5 s intervals       | Seed replay and count assertions                   |
| M19 - 300 orders in 2 minutes stress testing             | TEST-03     | 18       | Open-loop load and latency measurement                             | 300 submissions in 120 s with zero double assignments         | History audit and capacity release comparison      |
| M20 - Rate limiting                                      | BONUS-01    | 03,19    | Atomic quotas by configured identity                               | Over-limit traffic controlled per proposed rules              | Burst, reset and isolated identities               |
| M21 - Two-order route batching                           | BONUS-02    | 12,14    | Enumerate feasible pickup and delivery sequences                   | Respect precedence and capacity of two                        | Compare exhaustive small cases                     |
| M22 - Surge-aware assignment                             | BONUS-03    | 19,21    | Demand signals and bounded ranking policy                          | Simulated surge cases preserve all safety guards              | Hotspot simulation against baseline                |
| M23 - Observability and optimization                     | ARCH-04     | 19       | Correlated metrics and profile-driven tuning                       | Bottlenecks quantified without leaking secrets                | Redaction test and repeat benchmark                |
| M24 - Deployment, OpenAPI and documentation              | DEPLOY-01   | 04,16,23 | Contract publication and approved deployment plan                  | Docs and deployed probes meet confirmed rubric after approval | GET /docs, remote smoke and visibility evidence    |
| M25 - Final compliance audit and walkthrough preparation | TEST-04     | 00–24    | Evidence review and interview rehearsal                            | Each clause linked to proof or explicit gap                   | Replay evaluator and answer original questions     |

## Official clauses and internal milestones

| Official   | Internal milestones        | Coverage                                                                  |
| ---------- | -------------------------- | ------------------------------------------------------------------------- |
| M1         | M03–M04                    | JWT, four roles, validation, errors and actor fixtures                    |
| M2         | M02, M05–M07               | Constraints, idempotency, state machine and cancellations                 |
| M3         | M08–M09                    | Five-second samples, 60-second cutoff and GEO index                       |
| M4         | M02, M07, M09–M12, M17–M19 | Constraints, READY, nearest rider, 30-second rotation, races and capacity |
| M5         | M13–M14                    | SSE location, status and ETA                                              |
| M6         | M06–M07                    | Raw signatures, replay rejection and paid gate                            |
| M7         | M15–M16                    | Grounded support and ops classification                                   |
| G1         | M17                        | Integration races                                                         |
| G2         | M18                        | 200 orders and 100 moving riders                                          |
| Evaluation | M19                        | 300 orders in 2 minutes with 100 riders                                   |
| Bonus      | M20–M22                    | Rate limiting, batching and surge awareness                               |
| Submission | M00, M24–M25               | Eligibility, live checks and walkthrough                                  |

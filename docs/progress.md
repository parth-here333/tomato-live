# Progress

## 2026-12-25 · M00 baseline

Audit root `/home/parth-acharya/Projects/tomato-live`. Initial working tree clean. Local main and cached origin/main both at 1f14db5. Fetch and push remote origin points to GitHub parth-here333/tomato-live over HTTPS. No remote refresh. No tags or stashes observed.

- 5a02c3b (Dec 24) added the development environment, README, HTTP probe and connection checks.
- 1f14db5 (Dec 25) added empty feature-based MVC, data, infrastructure and test directories. No repository AGENTS.md existed. Session instructions applied.
- Node 24.16.0 (engine >=24), npm 11.13.0, ES modules. Installed Express 5.3.0, pg 8.23.1, ioredis 5.11.1, ESLint 10.17.0 and Prettier 3.10.3. Docker Compose 5.4.0. No missing declared packages.
- Both env files have the same eight keys. Local .env ignored, password set, hosts local. Compose publishes PostgreSQL 16 and Redis 7 Alpine on loopback with health checks and named volumes. Redis uses AOF. pg pool connection timeout 5 s. Redis uses lazy connect, 5 s connect/command timeouts and no reconnect. Revisit retry behavior before long-lived use.
- No confirmed configuration failure. Host loopback binding suits development. Container ingress will require review. No centralized configuration validation, graceful shutdown, readiness, test script, schema, migrations, feature handlers, evaluation flag, webhook configuration, API description, proxy configuration or deployment evidence. See decisions.md for subsequent approvals.

### Evidence on unchanged application

- E1 · npm ls --all exited 0. npm run lint and npm run format:check passed before documentation changes. docker compose config -q passed.
- E2 · Earlier inspection of already running services showed both healthy via docker compose ps. npm run db:check reported PostgreSQL OK and Redis OK. No services started for M00.
- E3 · Earlier temporary loopback smoke check returned HTTP 200 and {"status":"ok"} from GET /health. This checks only Express.
- E4 · git ls-files and source inspection found only server.js, check-connections.js and two configuration modules as application JS. tests contains only .gitkeep. No automated feature tests or benchmark evidence.

### Handoff

M00.1 documentation reconciliation complete. D1 records source comparison, checkpoint and milestone integrity, hook examples, numerical constraints, scoring and link checks. These checks cover documentation only. No application feature, benchmark or evaluation score claimed.

E5 · GitHub REST read via gh api repos/parth-here333/tomato-live returned public and created_at 2026-12-24T17:23:54Z. Earliest local author and committer time 2026-12-24T22:52:23+05:30. Official unlock unavailable. DEPLOY-03 awaits external verification.

Approved planning stack in decisions.md. AI provider deferred to M15. Next only on explicit assignment is M01. Begin with service lifecycle, configuration and repeatable health tests. No installs, source changes, migrations, infrastructure changes, commits, pushes or deployment in reconciliation.

D1 validation covered 85 unique checkpoints including the 55 prior IDs, 26 internal milestones, 11 routes, 9 JSON examples, all scoring weights, references and links. ARCH-01 and DEPLOY-02 are the only verified items. ARCH-02 reflects earlier partial setup. DEPLOY-03 is blocked. The other 81 are pending. The default format check flags only the verbatim source table. The README exclusion command passed. No formatter configuration was changed.

## M01 · Foundation complete

Supervisor approved M00 and M00.1. ARCH-02 moved from In Progress to Verified against the approved 85-checkpoint baseline. Counts now 81 Pending, 0 In Progress, 0 Implemented, 3 Verified and 1 Blocked. DEPLOY-03 awaits the official unlock timestamp. All other statuses unchanged. Operational probes are internal engineering work. No official feature or evaluation points claimed.

- Added configuration validation, Express app factory, parallel readiness checks with shared in-flight work, signal-driven shutdown and node:test coverage. Documented both probes in openapi.yaml. The original statement is now protected by .prettierignore alongside the lockfile.
- E6 · Five tests passed, including invalid startup without value disclosure, liveness, readiness failure and recovery, SIGINT and SIGTERM. The sandbox denied loopback binding, so socket tests ran with loopback permission. npm run db:check passed against both existing services. A separate smoke test returned 200 for ten concurrent readiness requests and exited cleanly on SIGTERM with initialized clients. This was a functional check, not a benchmark.
- Location persistence remains open for M08 benchmarking. No new dependencies. Next milestone M02 covers schema, migrations and indexes only after explicit assignment.

## M01.1 · Foundation verification complete

E7 · [36-scenario matrix](foundation-coverage.md) records prior assertions and additional evidence. Two complete npm test runs each passed 17/17. Separate unit and integration commands passed 7/7 and 10/10 respectively. Zero failures, skips or cancellations. Temporary loopback ports, real signals, injected clients and an isolated RESP peer exercised failure paths. npm run db:check separately returned PostgreSQL OK and Redis OK against existing services. No shared service outages were induced.

- Each of three waves held 20 requests at a barrier. One query and one ping per wave yielded 20 successes, 20 unavailable responses, then 20 successes. This verifies coalescing and clearing without measuring performance.
- Tested repeated signals during a pending request, refused new connections, explicit client cleanup, partial initialization failure, structured error redaction and forced exit on a 100 ms test shutdown deadline. Added configurable pool and deadline validation, disabled Redis offline queueing and retained demand-driven reconnects.
- ARCH-02 remains Verified. No baseline status or ID changes. DEPLOY-03 remains externally blocked. Location persistence remains open for M08. M02 awaits explicit assignment.

## Phase 1 · M02–M04 complete locally

M00 through M01.1 approved. Submission deadline 26 December 2026 at 23:59 IST. M05 awaits assignment.

- E8 · Both SQL versions applied. Repeated db:migrate and db:status confirmed both applied. Real PostgreSQL isolated schemas passed concurrent application, checksum drift, rollback, FK, role, location, money, lifecycle, duplicate event, key, slot, offer and dispatch job constraint tests. EXPLAIN with sequential scans discouraged confirmed index eligibility on empty fixtures. No production performance or dispatch race claims.
- E9 · JWT and HTTP middleware tests covered four roles, ownership, invalid tokens, issuer, audience, expiry, validation, route-specific JSON, body size and safe errors on isolated test routes. Authentication middleware is ready for future protected routes.
- E10 · A child server using an isolated schema and ENABLE_EVAL_ENDPOINTS=true returned 100 riders, 10 restaurants and 50 customers. Verified all identities, roles, coordinates, capacity, authorization and clean exit. A separate forced final profile failure left no partial writes. Disabled and repeated calls, zero counts, invalid inputs and GET /docs passed.
- npm test passed 30/30 including all 17 foundation tests. Separate runs passed 8 unit and 22 integration tests, no failures or skips. db:check reached the local PostgreSQL and Redis services. Foundation failure injection still uses controlled doubles.
- Of 85 IDs, 10 Verified, 1 Implemented (HOOK-01 awaits deployment verification), 1 In Progress (API-12 awaits final parity), 72 Pending and 1 Blocked (DEPLOY-03 awaits unlock time). No deployment. M08 location persistence remains open.

## Phase 2 · M05–M07 complete locally

Phase 1 approved. The catalog-free evaluation schema accepts restaurant_id, total in integer minor units and optional delivery coordinates. Restaurant pickup and default customer delivery come from actor profiles. See [contracts](api-contract.md) and [OpenAPI](openapi.yaml).

- E11 · M05 HTTP tests against isolated PostgreSQL covered scoped access, validation, property reordering, key conflicts and rollback. A barrier released 25 requests with the same key. All returned the same 201 body. The database contained one order, one key and one initial history row. Replays after READY preserved PLACED.
- E12 · M06 tested HMAC over literal bytes, timestamps, altered bodies, amounts, delayed payments and new IDs after confirmation. Twenty concurrent copies produced one confirmation and 19 rejected replays. No JWT is required for this route. The local ignored environment uses the public challenge setting for evaluation only.
- E13 · M07 checked the role and state matrix, payment gate, ownership, assigned rider fixtures, cancellation and terminal states. Twenty READY requests generated one job and 19 conflicts. Ten deliveries produced one release and nine conflicts. In the full run cancellation won against READY, leaving no active jobs. Payment preceded restaurant acceptance. A forced job insertion failure restored ACCEPTED, version 1 and prior history. Explicit enum casts resolved a status update type error encountered during testing.
- The reusable Phase 2 smoke test in tests/order-status.integration.test.js verified actor generation through READY, accepted payment and rejected replay, one pending job at version 2 and three history rows. All 48 tests passed including the original 30. Separate suites passed 9 unit and 39 integration tests with no failures or skips. Both existing migrations applied, no new dependencies or schema changes. Local PostgreSQL and Redis diagnostics passed.
- 85 checkpoint IDs retained. 31 Verified, 1 Implemented, 3 In Progress, 49 Pending, 1 Blocked. SAFE-18 is verified for atomic enqueue. SAFE-02 and DISPATCH-04 have partial evidence only until actual assignment and worker integration. API-12 still needs final parity. HOOK-01 awaits deployment verification and DEPLOY-03 requires official unlock time. No worker, live rider APIs, automatic refunds, tracking or deployment. Phase 3 awaits assignment.

## Phase 3 · M08–M12 and essential M17 races

Phase 2 approved. Phase 3 implemented locally and awaiting review.

- E14 · M08–M09 covered authenticated pings, reverse publication, timestamp races, 60-second cutoff, reconnect, exact distance ties, radius and 34 unavailable nearer riders. Two 100-ping waves retained 100 latest rows. Tested both storage failure paths and rebuilt 257 riders across repair pages.
- E15 · M10 used migration 0003, a separate worker, fenced lease replacement, cancellation during discovery and a dropped Redis connection with recovery independent of readiness. The HTTP smoke test completed two signed-payment orders including pickup, delivery, slot reuse, no residual live work and clean SIGTERM. READY to offer creation took 268.324 and 184.105 ms in a local full run. These are functional observations.
- E16 · M11–M12 and TEST-01 verified 30 simultaneous accepts yielding one assignment, capacity two with eight competing orders, deadline and cancellation races, and 30 orders across ten riders and three worker loops. Peak occupancy reached 20. Ten releases let the remaining ten progress. No duplicate assignments, invalid slots, collisions, overbooking or live assignments on cancelled orders. All 12 race tests passed in three additional consecutive runs.
- 68 tests passed including all 48 baseline tests, 9 unit and 59 integration, zero failures or skips. All three migrations applied. PostgreSQL and Redis checks passed. No dependency changes.
- 85 checkpoints with 54 Verified, 1 Implemented, 1 In Progress, 28 Pending and 1 Blocked. Tracking, ETA, support, full load evaluation and deployment remain outside this phase.

## Phase 4 · M13–M14 complete locally

Phase 3 approved. Phase 4 awaits supervisor review.

- E17 · Authenticated SSE over real HTTP covered owner isolation, shared riders, five disconnect cycles, heartbeat comments, cancellation and delivery, terminal snapshots, a commit during the first read and rollback suppression. A second API received Redis signals and exited cleanly on SIGTERM. The subscriber recovered after disconnect. Missing signals reconciled from PostgreSQL. A simulated blocked writer retained the newest of 10,000 frames and released its drain listener.
- E18 · Unit tests checked Haversine boundaries, pickup legs, handling time, speed smoothing, jitter, implausible motion, stationary and unavailable states. An isolated HTTP smoke test with a separate worker followed PLACED through signed payment, assignment, movement, pickup and delivery. Four local ping starts to SSE reads took 11.94, 10.07, 8.25 and 10.39 ms in the final full run. These measurements do not establish production latency. A separate silence test verified the 60-second cutoff without reconciliation or another ping.
- All 80 tests passed including the previous 68. Separate runs passed 14 unit and 66 integration tests. Zero failures or skips. Three existing migrations applied and both dependency checks passed. No new migrations or dependencies.
- 85 checkpoints with 61 Verified, 1 Implemented, 1 In Progress, 21 Pending and 1 Blocked. No support, simulator or deployment work in this phase.

## Phase 5 · M15–M16 implemented locally

Phase 4 approved. Phase 5 awaits supervisor review.

- E19 · M15 added native Gemini REST tool selection and owner-scoped, read-only PostgreSQL execution. Tests injected provider responses and inspected a mocked REST request. Verified zero provider calls for rejected requests, multiple permitted calls, rejection of arbitrary names and arguments, stale and missing positions, refresh after cancellation during inference, and suppression of invented status, ETA and causes. Missing credentials, timeouts, invalid calls, rate limits and availability failures selected explicit fallback. Database failure returned 503. The HTTP smoke test exercised signed payment, a real dispatch worker batch, assignment, movement, pickup and delivery. Support and SSE agreed on 232 seconds and the arrival timestamp.
- AI-01 remains Implemented pending live Gemini verification. A key was present and enabled. The project's unbilled Free Tier status could not be established. No live request was made. The separate synthetic check is documented in the README. AI-03, AI-04, AI-05, API-11 and SAFE-11 have local evidence from deterministic tools and simulations only.
- E20 · M16 verified each stage immediately below and at its configured threshold. Covered terminal and insufficient data, tracking gaps and overrun priority, actual expired offers and dispatch attempts. The admin route denied non-admins. A new READY order showed no delay. After moving the isolated READY timestamp back 180 seconds it showed WAITING_FOR_RIDER, then RIDER_OFFER_EXPIRED after a recorded timeout.
- 88 tests passed including the previous 80. Separate runs passed 17 unit and 71 integration tests. Zero failures or skips. All three migrations and both service checks passed. No dependency or schema changes.
- 85 checkpoint IDs retained with 67 Verified, 2 Implemented, 1 In Progress, 14 Pending and 1 Blocked. No simulator, load testing or deployment.

## Phase 6 · M17–M20 complete locally

Phase 5 engineering approved. [Local benchmark report](benchmarks/phase6-summary.md) and [indexed JSON evidence](../benchmarks/results/phase6-summary.json) include all five runs.

- E21 · M17 repeated the 13 real dispatch race tests three times with no failures. Twelve synchronized retries per step covered two full creation, payment, READY, acceptance and delivery cycles on the same slot. Both histories passed. A disposable negative control then overlapped two released intervals. The audit caught slot and capacity violations with zero active rows.
- E22 · G2 generated 200 orders, 100 moving riders, ten restaurants and 200 customers through the real API. All delivered in 107.106 seconds including drain. The 10 tracking streams received all 61 expected positions. A separate eight-order smoke trial with an exploratory 60-second drain finished seven deliveries. The default drain completed all eight.
- E23 · The 120.001-second window recorded 300 creations, 300 offers, 297 assignments, 207 deliveries and 2,400 location writes. All delivered after another 57.852 seconds. READY to offer p95 was 246.032 ms and READY to assignment p95 was 1,538.871 ms. All 15,540 requests succeeded. A separate 300-order capacity hold filled 200 slots and preserved 100 waiting jobs. All progressed through normal delivery. No SQL audit violations. TEST-05 remains In Progress because a short arrival trial does not demonstrate sustained daily capacity.
- E24 · M20 Redis quotas verified locally with two API instances. A shared limit of four admitted four out of 30 simultaneous polls. Tests covered identity isolation, expiry and reset, Retry-After, direct IP handling, webhook signatures and Redis outage policies. No workload 429s. BONUS-01 remains Implemented until live deployment verification.
- All 95 tests passed including the original 88. Separate runs passed 19 unit and 76 integration tests with zero failures or skips. No dependencies or migrations added. Live Gemini verification is still pending under AI-01. No external load or AI requests.
- 85 checkpoints with 70 Verified, 3 Implemented, 2 In Progress, 9 Pending and 1 Blocked. Awaiting supervisor review.

## Phase 6.5 · Local frontend

- Added the React client, local launch command and opt-in loopback session, signed-payment and isolated quota helpers. No migration or dispatch policy changes. Deployment preparation remains paused.
- The original 95 backend tests and two new demo integration tests passed. Four client checks passed. All seven bounded scenarios passed using PostgreSQL, Redis, the API and dispatch worker. A new test initially sent a GET body. The corrected fixture passed the complete rerun.
- Firefox exercised a manual paid order through delivery. Order 7CCFA5 stored 32,900 paise, all five statuses, an accepted offer and a released assignment. Redis GEO contained the rider. SSE reported 108 seconds and 971 m on one sample. The automated Firefox scenario also completed after pause and resume. Support used the actual fallback response. No external AI request.
- Inspected the landing, customer, menu, cart, tracking, kitchen, rider, operations, simulation and support screenshots. Checked 1440, 1366 and 1024 px desktop windows and targeted 390 px iframe layouts. Fixed route sizing and mobile action overlap. See [usage and limitations](frontend-demo.md). Existing checkpoint scores unchanged. Awaiting review.

## Phase 7 · Local release preparation

- E25 · Combined production-mode Node 24 test on an isolated schema and namespace passed. The migration child installed three versions, restarts preserved history, and the worker completed a real delivery. Checked readiness, exact 100/10/50 actor generation, auth, idempotent creation, signed payment and replay rejection, restaurant progression, location, offers, assignment, pickup, owner SSE, changing ETA, fallback support, delivery, slot release, rate limiting, demo 404s and CORS. A competing startup failed before starting a second worker. SIGTERM and SIGINT drained. Killing the test worker failed the supervisor and drained the API. Captured logs included dependency transitions, assignment, 429 and lifecycle events without test signing values or bearer headers.
- E26 · 101 backend tests passed (22 unit and 79 integration in separate runs), plus four frontend checks. Local db:check succeeded. OpenAPI YAML parsed with 14 paths and 135 resolved internal references. Router parity passed. Frontend type checking, linting and production build passed. Firefox at 1240 and 500 CSS pixels showed no horizontal overflow, six map tiles each, a real invalid-token error and recovery from an injected stream failure using synthetic map data. Real SSE was checked separately over HTTP.
- E27 · GitHub CLI reconfirmed public visibility and creation at 2026-12-24T17:23:54Z. No deployment records, environments or repository Actions configuration were found. No official unlock instant. Reviewed all 85 rows against the original brief, evidence ledger, race tests, source and benchmark. The [release audit](final-compliance-report.md) and [walkthrough](walkthrough.md) distinguish evidence from open checks.
- Release pending. No image or clean installation verified yet. No hosted database, cache, AI inference, public smoke, score, commit, push, deployment or entry submission. The dashboard tier is owner-confirmed but the local Gemini key's project association remains unverified. No business enhancements or migration edits.

## Final release · 27 December 2026

- E28 · Verified public visibility, main at 1f14db5 before publication and the creation timestamp via GitHub. Verified the trusted SSH host, non-Git EC2 source copy, healthy Compose project and volumes, TLS ingress, renewal timer and successful baseline HTTPS delivery using fallback support. Saved a private database dump, configuration and rollback image tag.
- E29 · Built the locked production image on x86-64. The combined supervisor migrated isolated PostgreSQL, started the API and worker and passed the container delivery smoke including demo isolation, quota recovery and the evaluator 100/10/50 actor shape. Backend passed 102 tests including 22 unit and 80 integration in separate runs. Frontend passed four checks, TypeScript, lint and production build. Vite reports a main chunk above 500 kB.
- The original brief remains unchanged. Public session boundaries cover order creation, dispatch, payment and dashboard access. Local-only simulations are excluded from the public controls. The model list includes gemini-3.5-flash-lite. Key-specific billing status is unavailable through model discovery.
- E30 · Deployed runtime revision `8e8f9d0` on 27 December. GitHub main and EC2 matched. Installation of 0004 succeeded, with the prior three migrations applied. Only the app container was recreated. The existing database and cache stayed healthy on their original volumes. Nginx, Certbot and loopback ingress were preserved. See [public verification](release-evidence.md).
- E31 · External HTTPS delivery, SSE, dynamic ETA, demo isolation, scoped Redis 429 and reset passed. Additional live negatives covered missing idempotency, forged signature, unpaid acceptance, illegal transition and late acceptance. An expired offer rotated to the other rider. A separate Firefox delivery reached DELIVERED with terminal SSE and a released assignment.
- E32 · Support denied the foreign customer. Both owner questions returned PICKED_UP, ETA 348 s and no detected delay via fallback. No inference or Gemini tool trace. Official unlock and entry window still need organizer evidence. The historical Phase 1 deadline is an internal note absent from the original brief.

E33 · 27 December 2026 · The activation helper rejected the local key format before transfer. After correcting validation and activating Gemini on EC2, public POST /api/support/ask returned 403 for a foreign customer and 200 with source=gemini for both owner questions. For “Where is my order?” gemini-3.5-flash-lite requested get_order_tracking. For “Why is it late?” it requested get_delay_analysis. EC2 logs confirmed execution of both requested tools and the required status and tracking lookups. Both answers matched PICKED_UP and the 348-second SSE ETA. The fresh pickup had no detected delay. Delivery and release passed.

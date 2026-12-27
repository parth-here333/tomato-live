# Tomato Live

Real-time food delivery backend for the Amazon India AI Open Challenge.
The host runs Express. PostgreSQL stores identities and operational records. Redis GEO indexes rider positions for a separate dispatch worker. See the current [OpenAPI document](docs/openapi.yaml).

[Architecture and diagrams](ARCHITECTURE.md) · [Public repository](https://github.com/parth-here333/tomato-live) · [API contracts](docs/api-contract.md) · [Deployment runbook](docs/deployment.md) · [85-checkpoint audit](docs/final-compliance-report.md)

## Evaluation status

[Application](https://13.202.220.157/) · API base `https://13.202.220.157/api` · [OpenAPI YAML](https://13.202.220.157/docs) · [Health](https://13.202.220.157/health) · [Readiness](https://13.202.220.157/ready) · [Track an existing order](https://13.202.220.157/track)

The backend origin is `https://13.202.220.157`. Use synthetic data only. Choose **Start Demo** for a private set of actors or **Run simulation → Run scenario** for one delivery with the live worker. Switch roles within the same tab. Refresh clears your in-memory credentials. The API base is a prefix. Use the documented routes below.

## Technology stack

Node.js 24, Express 5, PostgreSQL 16, Redis 7 with GEO, Lua and Pub/Sub, JWT, signed mock payments, authenticated SSE, Gemini tools and a React 19 and TypeScript client built with Vite, Tailwind CSS, Leaflet and Recharts. Docker Compose runs the API and worker behind Nginx.

```mermaid
flowchart LR
  Client --> API[Express API]
  API --> DB[(PostgreSQL)]
  DB --> Queue[READY jobs]
  Queue --> Worker[Dispatch worker]
  Worker --> DB
  Worker --> Cache[(Redis GEO)]
  API --> Cache
  API --> Events[Redis Pub/Sub]
  Events --> SSE[Owner-scoped SSE and ETA]
  SSE --> Client
  API --> Tools[Authorized support tools]
  Tools --> DB
```

## Implementation status

| Challenge area | Implementation and evidence                                                                                                                                                                 |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| M1–M2          | Role JWTs, ownership checks, input validation, customer-scoped idempotency and transactional status history.                                                                                |
| M3–M4          | Five-second GPS updates, 60-second offline cutoff, nearest eligible rider search, durable worker leases, 30-second offer rotation and numbered capacity slots.                              |
| M5–M6          | Authorized SSE with dynamic ETA, signed mock payments, replay rejection and a payment gate before acceptance.                                                                               |
| M7             | Gemini selected real functions for both required questions in the [public verification](docs/release-evidence.md). The server renders authorized order facts and labels fallback responses. |
| G1–G2          | [Dispatch race tests](tests/dispatch-races.integration.test.js) and a [local simulator](scripts/simulator/index.js) with 200 orders and 100 moving riders.                                  |
| Bonus          | Redis rate limiting returned 429 and recovered after reset on the public demo. Route batching and surge-aware assignment are deferred.                                                      |

## Combined and Docker execution

After local configuration, run `ENABLE_EVAL_ENDPOINTS=true AI_ENABLED=false npm run start:combined`. This runs pending migrations, then independent API and worker processes. Keep the separate worker stopped for this mode. Docker starts the supervisor directly as a non-root user. See [hosted settings](deployment.env.example) for required production secrets, optional tuning and evaluation defaults.

The following local verification uses a unique Compose project, temporary PostgreSQL storage and isolated Redis. It binds port 3187 to loopback. The order quota of two is only for the local throttling check.

```bash
export VERIFY_PASSWORD=$(openssl rand -hex 32)
export VERIFY_JWT=$(openssl rand -hex 48)
project="tomato-verify-$(openssl rand -hex 6)"
docker compose -p "$project" -f compose.verify.yaml up -d --build --wait
node scripts/deployment-smoke.js http://127.0.0.1:3187 --local --public-demo
docker compose -p "$project" -f compose.verify.yaml stop
unset VERIFY_PASSWORD VERIFY_JWT
```

While running, the local tracker at `http://127.0.0.1:3187/track` accepts the order ID and customer token. The isolated verification stack enables the bounded public demo. See the [runbook](docs/deployment.md).

## Local frontend

Run `npm ci --prefix frontend` on first setup, then `npm run demo` from this directory with the local environment configured. Open `http://127.0.0.1:5173/` and choose **Initialize demo** or **Run simulation**. See the [Phase 6.5 guide](docs/frontend-demo.md) for prerequisites, manual delivery, scenarios and limitations.

## Prerequisites

Use Node.js 24 LTS with npm, Docker Engine with Docker Compose v2 or newer,
curl and OpenSSL. Run commands from the project root with Docker running.

## First run

1. Run `npm ci` on a clean checkout to install the locked dependencies.
2. If `.env` is missing, run `cp .env.example .env`. Edit the existing entries in this private file using the [environment template](.env.example) as a reference. Node and Compose both read it.
   - Set `PGPASSWORD` to a unique local password and `JWT_SECRET` to a separate random value of at least 32 characters. For example, generate independent values with `openssl rand -hex 32` in a private terminal.
   - For challenge testing, set `PAYMENT_WEBHOOK_SECRET` to the public test value in the [original brief](docs/problem-statement.md). Use only synthetic data.
   - Set `ENABLE_EVAL_ENDPOINTS=true` for local test actors. Keep both demo flags off for normal API tests. Set `AI_ENABLED=false` and leave `GEMINI_API_KEY` empty for offline development.
3. Run `docker compose up -d --wait` to start PostgreSQL and Redis and wait
   for their health checks. Use `docker compose ps` to inspect their status.
4. Run `npm run db:check` to test PostgreSQL with SELECT 1 and Redis with
   PING. Expect both services to report OK.
5. Run `npm run db:migrate` and confirm all four versions with `npm run db:status`.
6. Run `npm run start:combined` to start the API and dispatch worker together. For the interactive local frontend, use `npm run demo` instead after installing frontend dependencies.
   In another terminal, run `curl -fsS http://127.0.0.1:3000/health`.
   Expect `{"status":"ok"}`. This checks HTTP only, so you can diagnose
   database connectivity separately.

## Development commands

- `npm start` runs the server once without watching files.
- `npm run lint` checks JavaScript for common mistakes.
- `npm test` runs all tests. Use a local development PostgreSQL database with schema creation privileges. Integration tests create and remove only their own random schemas. They need loopback access.
- `npm run test:unit` checks configuration, import safety, JWTs and service behavior without databases.
- `npm run test:integration` exercises HTTP, isolated PostgreSQL schemas, child processes and a controlled Redis protocol peer. See [foundation coverage](docs/foundation-coverage.md).
- `npm run format:check` checks formatting.
- `npm run format` formats editable files. Prettier ignores the lockfile and original challenge specification.
- `docker compose logs postgres redis` shows service logs.
- `docker compose down` stops the services and preserves named volumes.

## Service lifecycle

Local startup validates PGHOST, PGUSER, PGPASSWORD, PGDATABASE and REDIS_HOST before opening a listener. PORT, PGPORT and REDIS_PORT default to 3000, 5432 and 6379 respectively. Explicit ports must be decimal integers from 1 to 65535. Configuration errors identify the variable without logging its value.

Use `curl -i http://127.0.0.1:3000/ready` to check both services. In standalone mode, a successful PostgreSQL SELECT 1 and Redis PING yield HTTP 200 with `{"status":"ready"}`. Combined mode also requires a recent worker poll. A failed check yields HTTP 503 with `{"status":"unavailable"}`. The process stays live so a later request can detect recovery. SIGINT or SIGTERM stops new connections and drains HTTP requests before closing clients. A pending readiness response becomes 503 during drain. Repeated signals share one cleanup path. The shutdown deadline stays active until cleanup settles. Expiry terminates the process with exit code 1.

| Optional setting     | Default | Purpose                                        |
| -------------------- | ------: | ---------------------------------------------- |
| PG_POOL_MAX          |      10 | Maximum PostgreSQL clients per pool            |
| READINESS_TIMEOUT_MS |    5000 | Deadline for each parallel service check       |
| SHUTDOWN_TIMEOUT_MS  |   15000 | Deadline across HTTP drain and service cleanup |

Use positive decimal integers up to 2147483647. Database clients connect lazily. A client construction failure aborts startup. An unreachable dependency affects readiness while HTTP liveness stays available. Overlapping readiness calls share the same checks. Completed results are discarded.

Redis uses 5-second driver connection and command timeouts. Offline queueing and background retries are disabled. A new probe reconnects a disconnected client on demand without automatic backoff. A readiness timeout disconnects a stalled Redis client. The PostgreSQL driver has a separate 5-second connection timeout. A readiness deadline limits waiting for a result and does not guarantee server-side SQL cancellation.

Server events use JSON with fixed event names and selected metadata. The standalone database diagnostic prints human-readable results.

Development services bind to localhost. Production listens on 0.0.0.0 and uses the provider PORT. If ports conflict, change PGPORT or REDIS_PORT
in .env and rerun Compose. PostgreSQL uses the initial credentials when it
creates its volume. Editing .env later does not reset the stored password.

## Evaluator API

### Evaluation and authentication

GET /docs returns the OpenAPI YAML. POST /api/eval/actors is disabled unless ENABLE_EVAL_ENDPOINTS is exactly true. Enable it only on a controlled evaluation instance. It issues credentials without prior authentication. No admin actors are generated.

### Test login without a password

Use **Start Demo** on the [homepage](https://13.202.220.157/) to switch between synthetic roles in the same tab. The operations view shows that demo batch only. For direct API tests, create evaluator actors instead. No shared password or registration is required.

With the local combined service running and evaluation enabled, run this Bash example. It keeps credentials in shell variables and prints only the created order. The example requires `jq` for parsing JSON. Keep shell tracing off.

```bash
BASE=http://127.0.0.1:3000
actors=$(curl -fsS "$BASE/api/eval/actors" \
  -H 'Content-Type: application/json' \
  -d '{"riders":1,"restaurants":1,"customers":1,"near":{"lat":23.0225,"lng":72.5714},"rider_capacity":2}')
CUSTOMER_TOKEN=$(jq -er '.customers[0].token' <<<"$actors")
RESTAURANT_TOKEN=$(jq -er '.restaurants[0].token' <<<"$actors")
RESTAURANT_ID=$(jq -er '.restaurants[0].id' <<<"$actors")
RIDER_TOKEN=$(jq -er '.riders[0].token' <<<"$actors")
RIDER_ID=$(jq -er '.riders[0].id' <<<"$actors")
unset actors
KEY=$(node -p 'crypto.randomUUID()')
order=$(curl -fsS "$BASE/api/orders" \
  -H "Authorization: Bearer $CUSTOMER_TOKEN" \
  -H "Idempotency-Key: $KEY" \
  -H 'Content-Type: application/json' \
  -d "$(jq -nc --arg id "$RESTAURANT_ID" '{restaurant_id:$id,total:500}')")
ORDER_ID=$(jq -er '.id' <<<"$order")
jq '{id,status,total}' <<<"$order"
```

Reuse the key and identical request body to test idempotency. Use the customer token for tracking and support, the restaurant token for preparation and the rider token for GPS and offers. When finished, run `unset CUSTOMER_TOKEN RESTAURANT_TOKEN RIDER_TOKEN`.

The full evaluator fixture uses the same endpoint and JSON shape.

```json
{
  "riders": 100,
  "restaurants": 10,
  "customers": 50,
  "near": { "lat": 23.0225, "lng": 72.5714 },
  "rider_capacity": 2
}
```

Each category accepts 0–1000 actors, capacity 1–100. Each call creates new profiles. Responses contain arrays named riders, restaurants and customers. Every actor has id and token. Riders also have capacity. Send tokens as `Authorization: Bearer <token>` on protected routes. JWT_ISSUER defaults to tomato, JWT_AUDIENCE to tomato-api and JWT_TTL_SECONDS to 86400. HS256 and expiry are enforced. No public signup or admin issuance endpoint exists.

Application errors use `{"error":{"code":"VALIDATION_ERROR","message":"Invalid request","details":[]}}`. Field errors identify paths and reason codes. JSON routes accept up to 32 KiB. The health and readiness probes keep their existing response bodies. Order creation, reads, status updates and signed payment receipt are available.

### Orders and payments

Send `POST /api/orders` with the customer token, a unique Idempotency-Key and a JSON body such as the following. Replace the restaurant UUID with a generated actor ID.

```json
{
  "restaurant_id": "042a3981-c817-4623-be3f-73168e8fb0e6",
  "total": 500,
  "delivery": { "lat": 23.03, "lng": 72.58 }
}
```

Total uses positive integer minor units. Delivery defaults to the customer profile. Equivalent retries return the original 201. Use `GET /api/orders/:id` for current state.

Set PAYMENT_WEBHOOK_SECRET in the private environment to the challenge test value in [the specification](docs/problem-statement.md) for evaluation only. PAYMENT_WEBHOOK_TOLERANCE_SECONDS defaults to 300. Sign the timestamp, dot and raw body with HMAC-SHA256. Send POST /api/payments/webhook with X-Signature. Payment stays separate from acceptance and repeated events return 409.

In Node.js, send the same bytes you sign. The following assumes an evaluation origin, a newly created order and a configured test signing value.

```js
import { createHmac, randomUUID } from "node:crypto";
async function pay(origin, order) {
  const body = JSON.stringify({
    id: randomUUID(),
    type: "payment.succeeded",
    data: { order_id: order.id, amount: order.total },
  });
  const t = Math.floor(Date.now() / 1000);
  const mac = createHmac("sha256", process.env.PAYMENT_WEBHOOK_SECRET)
    .update(t + "." + body)
    .digest("hex");
  return fetch(origin + "/api/payments/webhook", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Signature": "t=" + t + ",v1=" + mac,
    },
    body,
  });
}
```

Use POST /api/orders/:id/status with the restaurant token and `{"status":"ACCEPTED"}` after payment, then READY. READY atomically enqueues work. A separate worker processes the queue. See [permissions, cancellation and webhook details](docs/api-contract.md).

Repeat the isolated end-to-end smoke test with `node --test --test-name-pattern="Phase 2 smoke" tests/order-status.integration.test.js`. It uses local PostgreSQL and HTTP and never calls an external payment service.

- [Progress and audit](docs/progress.md) and [working rules](AGENTS.md)
- [Authoritative challenge specification](docs/problem-statement.md), [checkpoints](docs/checkpoints.md), [contract audit](docs/api-contract.md) and [evaluation](docs/evaluation.md)
- [Architecture](docs/architecture.md), [decisions](docs/decisions.md), [invariants](docs/invariants.md) and [performance plan](docs/performance-plan.md)
- [Milestones](docs/roadmap.md)

The API serves SSE tracking alongside the order endpoints. See the [design walkthrough](docs/walkthrough.md). Preserve the original specification verbatim by excluding docs/problem-statement.md when formatting.

## Rider dispatch

Start PostgreSQL and Redis with `docker compose up -d` and apply migrations with `npm run db:migrate`. Run `npm start` and `npm run worker` in separate terminals from the repository root using the same environment. Stop the worker with SIGTERM or Ctrl+C to drain its batch. A hard stop leaves recoverable leases.

With evaluation enabled, generated riders start online. Send a rider bearer token with each request. POST `/api/riders/:id/location` with `{"lat":23.0225,"lng":72.5714}` every five seconds. GET `/api/riders/:id/offers`, then POST `/api/riders/:id/offers/:offerId/accept` without a body. Acceptance leaves the order READY until pickup.

| Variable              | Default | Purpose                                                    |
| --------------------- | ------- | ---------------------------------------------------------- |
| REDIS_NAMESPACE       | tomato  | Shared by API and workers, unique per database environment |
| DISPATCH_RADIUS_KM    | 5       | Pickup search and acceptance radius                        |
| WORKER_CONCURRENCY    | 4       | Parallel jobs per process                                  |
| WORKER_BATCH_SIZE     | 8       | Maximum jobs claimed per poll                              |
| WORKER_POLL_MS        | 250     | Delay after a partial or empty batch                       |
| WORKER_LEASE_MS       | 15000   | Claim lifetime including time queued in the batch          |
| DISPATCH_RETRY_MS     | 500     | Initial retry delay before jitter                          |
| DISPATCH_MAX_RETRY_MS | 5000    | Retry ceiling                                              |

Use `node --test tests/dispatch-smoke.integration.test.js` for two signed-payment deliveries through HTTP and a child worker. Run `node --test tests/dispatch-races.integration.test.js` for contention and recovery. Both use disposable PostgreSQL schemas and unique Redis keys. See [walkthrough](docs/walkthrough.md) for observed timings.

## Live customer tracking

Use the owning customer's bearer token and the order UUID. Keep credentials in headers. Start the API and worker as described above.

```bash
curl -N -H "Authorization: Bearer $CUSTOMER_TOKEN" \
  "http://127.0.0.1:3000/api/orders/$ORDER_ID/track"
```

Browser clients can use same-origin fetch with an AbortController. The parser below handles messages split across chunks and ignores heartbeat comments.

```js
async function track(orderId, token, onState, signal) {
  const response = await fetch(`/api/orders/${orderId}/track`, {
    headers: { Authorization: `Bearer ${token}` },
    signal,
  });
  if (!response.ok) throw new Error(`Tracking HTTP ${response.status}`);
  let buffer = "";
  for await (const chunk of response.body.pipeThrough(
    new TextDecoderStream(),
  )) {
    buffer += chunk;
    const frames = buffer.split("\n\n");
    buffer = frames.pop();
    for (const frame of frames) {
      const data = frame.split("\n").find((line) => line.startsWith("data: "));
      if (data) onState(JSON.parse(data.slice(6)));
    }
  }
}
```

After a nonterminal disconnect, reconnect with backoff and a valid token for a fresh snapshot. Stop on DELIVERED or CANCELLED. Disable proxy buffering and compression on this route, forward Authorization and set the upstream read timeout above the heartbeat interval. The API sends X-Accel-Buffering set to no.

| Setting            | Default | Meaning                            |
| ------------------ | ------: | ---------------------------------- |
| TRACK_HEARTBEAT_MS |   15000 | SSE comment interval               |
| TRACK_RECONCILE_MS |    5000 | Shared PostgreSQL refresh interval |
| ETA_ROAD_FACTOR    |    1.25 | Geographic distance multiplier     |
| ETA_SPEED_MPS      |       6 | Fallback meters per second         |
| ETA_MIN_MPS        |       2 | Smoothed speed floor               |
| ETA_MAX_MPS        |      20 | Reject faster movement samples     |
| ETA_PICKUP_SECONDS |     120 | READY pickup allowance             |

See [event examples](docs/api-contract.md#customer-tracking) and [ETA assumptions](docs/architecture.md#live-tracking). Run `node --test tests/tracking.integration.test.js` for the worker smoke test, SSE lifecycle and recovery checks.

## Customer support and operations

POST `/api/support/ask` accepts the owning customer's JWT. Ask about order progress, payment, restaurant acceptance, rider assignment, pickup, ETA or delay. The separate internal GET `/api/admin/orders/:id/delay` requires an existing admin JWT.

```bash
curl -sS http://127.0.0.1:3000/api/support/ask \
  -H "Authorization: Bearer $CUSTOMER_TOKEN" \
  -H 'Content-Type: application/json' \
  -d "{\"order_id\":\"$ORDER_ID\",\"question\":\"Why is it late?\"}"
```

For offline use set `AI_ENABLED=false` or leave `GEMINI_API_KEY` empty. Supported questions still use authorized PostgreSQL tools with `source: fallback`. For live use set the key in the ignored local .env only after verifying the project's unbilled Free Tier in Google AI Studio. Never share the key. Defaults are `AI_ENABLED=true`, `AI_PROVIDER=gemini`, `GEMINI_MODEL=gemini-3.5-flash-lite` and `AI_TIMEOUT_MS=8000`. The API cannot infer billing status from a key. Check [model support](https://ai.google.dev/gemini-api/docs/models/gemini-3.5-flash-lite) and [pricing and data use](https://ai.google.dev/gemini-api/docs/pricing) before enabling. Free quotas and regional availability vary.

Run `node --test tests/support*.test.js` for offline provider simulations with isolated PostgreSQL and Redis. Only after confirming free access, `node --env-file=.env scripts/verify-support.js --confirmed-free-tier` runs two live questions on a synthetic READY order. It reports tool names, source, facts and latency and fails on fallback. It is excluded from normal tests.

See [support contract](docs/api-contract.md#customer-support) and [tool and delay policies](docs/architecture.md#support-and-delay-analysis).

### Public Gemini verification

On 27 December 2026, `gemini-3.5-flash-lite` selected `get_order_tracking` for “Where is my order?” and `get_delay_analysis` for “Why is it late?”. Both public responses returned HTTP 200 with `source=gemini`, status `PICKED_UP` and an ETA of 348 seconds matching the live stream. The recent pickup showed no delay. A foreign customer received 403. See [E33 and the provider trace summary](docs/release-evidence.md#support-and-qualifications).

## Isolated simulator and capacity checks

Start local PostgreSQL and Redis and configure the ignored .env as above. The simulator requires both host settings to be loopback IP literals, PostgreSQL schema creation privileges and an available ephemeral port. It starts its own API and two worker processes. It never accepts a target URL. No existing API or worker is required.

| Command                       | Workload                                                                                     |
| ----------------------------- | -------------------------------------------------------------------------------------------- |
| `npm run simulate:smoke`      | 8 orders, 5 riders                                                                           |
| `npm run simulate`            | G2 with 200 orders over 40 seconds, 100 moving riders, 10 restaurants, 200 customers         |
| `npm run benchmark`           | 300 open-loop starts over 120 seconds, 100 riders, capacity 2 and five-second pings          |
| `npm run simulate:saturation` | 300 orders over 20 seconds, hold completions until 200 slots are full, then deliver normally |

For a custom run use `npm run simulate -- --seed=42 --orders=60 --riders=30 --seconds=30 --subscribers=5 --workers=2 --drain=120`. The benchmark fixes the official order count, rider count, capacity, arrival window and ping interval. Each command uses a unique temporary schema and Redis namespace. Only fixture resources are cleaned up. Rate counters expire by TTL. AI is disabled. JSON reports in `benchmarks/results/` contain aggregated timings and audits. A failed audit, missing tracking event, failed request or incomplete drain produces a nonzero exit.

See [the run report](docs/benchmarks/phase6-summary.md) for measured results and [methodology](docs/performance-plan.md) for movement and timing assumptions.

## Redis request quotas

All API routes use atomic fixed windows. Health, readiness and docs are exempt. Keep the same namespace and settings across replicas. Defaults are in .env.example. See [quota policy](docs/api-contract.md#request-quotas) for identity, reset and outage behavior. By default a reverse proxy shares one IP bucket per anonymous policy. Only configure TRUSTED_PROXY_IPS for known sanitizing ingress peers.

## Local results and walkthrough

- **Dispatch safety** — PostgreSQL locks the order and rider and enforces one active assignment per order and per numbered rider slot. Offers reserve capacity. Duplicate successful accepts replay the same assignment. An acceptance reaching the post-lock check at or after 30 seconds loses. The durable job rotates to another eligible rider.
- **Location scaling** — 100 riders pinging every five seconds average 20 writes/s. Versioned Redis GEO projections support nearby search. SQL rechecks freshness, radius and capacity. Silent riders become ineligible at 60 seconds. See the [three technical answers](docs/walkthrough.md).
- **Measured locally** — 300 orders over 120 seconds at 2.5 orders/s with 100 riders, 207 delivered by cutoff and all 300 delivered after another 57.852 seconds. READY-to-assignment p95 was 1.539 s. Location-to-SSE p95 was 8.965 ms across 109 matched samples. The SQL audit found zero duplicate assignments and zero capacity violations. This was a two-worker local simulation. Sustaining 50,000 orders/day (about 0.579 orders/s on average) remains unverified.
- **Limits** — The [EC2 smoke](docs/release-evidence.md) verified HTTPS streaming and Redis throttling with a successful reset. Production support uses Gemini with grounded fallback. Both mandatory questions passed live verification. Sustained hosted throughput remains unverified. Batching and surge-aware assignment are outside this release.

## AI usage log

| Stage                        | Assistance received                                                                                                                                                                                 |
| ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Planning and review          | ChatGPT helped compare the challenge requirements with release evidence, explain dispatch behavior and identify remaining verification gaps.                                                        |
| Implementation and debugging | Codex inspected the repository, wrote and revised code and tests, integrated the multi-role frontend, implemented public demo isolation and corrected Gemini activation handling.                   |
| Release and documentation    | Codex ran local tests, built the production image, assisted with the authorized EC2 release, checked public HTTP and browser flows, reviewed tool traces and prepared the submission documentation. |

The project owner supplied the requirements, approved release actions, confirmed the Free Tier project and ran the local Gemini verifier. Runtime Gemini has a separate role in customer support. The [test ledger](docs/progress.md), [benchmark artifacts](benchmarks/results/phase6-summary.json) and [release evidence](docs/release-evidence.md) document the results and their limits.

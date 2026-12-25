# Tomato Live

Real-time food delivery backend for the Amazon India AI Open Challenge.
This development setup provides an Express health endpoint and connection
checks for PostgreSQL and Redis. The app runs on the host.

## Prerequisites

Use Node.js 24 LTS with npm, Docker Engine with Docker Compose v2 or newer,
and curl. Run commands from the project root with Docker running.

## First run

1. Run `npm ci` on a clean checkout to install the locked dependencies.
2. If .env is missing, run `cp .env.example .env` and set PGPASSWORD to a
   unique local password. Keep .env private. Node and Compose both read it.
3. Run `docker compose up -d --wait` to start PostgreSQL and Redis and wait
   for their health checks. Use `docker compose ps` to inspect their status.
4. Run `npm run db:check` to test PostgreSQL with SELECT 1 and Redis with
   PING. Expect both services to report OK.
5. Run `npm run dev` to restart the server automatically on source changes.
   In another terminal, run `curl -fsS http://127.0.0.1:3000/health`.
   Expect `{"status":"ok"}`. This checks HTTP only, so you can diagnose
   database connectivity separately.

## Development commands

- `npm start` runs the server once without watching files.
- `npm run lint` checks JavaScript for common mistakes.
- `npm test` runs the Node test suite with temporary loopback ports and simulated dependency results. No database services are needed.
- `npm run test:unit` checks configuration, import safety and service behavior.
- `npm run test:integration` exercises HTTP, child processes and a controlled Redis protocol peer. See [foundation coverage](docs/foundation-coverage.md).
- `npm run format:check` checks formatting.
- `npm run format` formats editable files. Prettier ignores the lockfile and original challenge specification.
- `docker compose logs postgres redis` shows service logs.
- `docker compose down` stops the services and preserves named volumes.

## Service lifecycle

Startup validates PGHOST, PGUSER, PGPASSWORD, PGDATABASE and REDIS_HOST before opening a listener. PORT, PGPORT and REDIS_PORT default to 3000, 5432 and 6379 respectively. Explicit ports must be decimal integers from 1 to 65535. Configuration errors identify the variable without logging its value.

Use `curl -i http://127.0.0.1:3000/ready` to check both services. A successful PostgreSQL SELECT 1 and Redis PING yield HTTP 200 with `{"status":"ready"}`. A failed check yields HTTP 503 with `{"status":"unavailable"}`. The process stays live so a later request can detect recovery. SIGINT or SIGTERM stops new connections and drains HTTP requests before closing clients. A pending readiness response becomes 503 during drain. Repeated signals share one cleanup path. The shutdown deadline stays active until cleanup settles. Expiry terminates the process with exit code 1.

| Optional setting     | Default | Purpose                                        |
| -------------------- | ------: | ---------------------------------------------- |
| PG_POOL_MAX          |      10 | Maximum PostgreSQL clients per pool            |
| READINESS_TIMEOUT_MS |    5000 | Deadline for each parallel service check       |
| SHUTDOWN_TIMEOUT_MS  |   15000 | Deadline across HTTP drain and service cleanup |

Use positive decimal integers up to 2147483647. Database clients connect lazily. A client construction failure aborts startup. An unreachable dependency affects readiness while HTTP liveness stays available. Overlapping readiness calls share the same checks. Completed results are discarded.

Redis uses 5-second driver connection and command timeouts. Offline queueing and background retries are disabled. A new probe reconnects a disconnected client on demand without automatic backoff. A readiness timeout disconnects a stalled Redis client. The PostgreSQL driver has a separate 5-second connection timeout. A readiness deadline limits waiting for a result and does not guarantee server-side SQL cancellation.

Server events use JSON with fixed event names and selected metadata. The standalone database diagnostic prints human-readable results.

Services bind to localhost. If ports conflict, change PGPORT or REDIS_PORT
in .env and rerun Compose. PostgreSQL uses the initial credentials when it
creates its volume. Editing .env later does not reset the stored password.

## Tomato dispatch project

The server implements `GET /health` and `GET /ready`. See [OpenAPI](docs/openapi.yaml). The feature directories are placeholders. The repository includes a lockfile. For a clean checkout, `npm ci` installs its pinned dependency tree.

- [Progress and audit](docs/progress.md) and [working rules](AGENTS.md)
- [Authoritative challenge specification](docs/problem-statement.md), [checkpoints](docs/checkpoints.md), [contract audit](docs/api-contract.md) and [evaluation](docs/evaluation.md)
- [Architecture](docs/architecture.md), [decisions](docs/decisions.md), [invariants](docs/invariants.md) and [performance plan](docs/performance-plan.md)
- [Milestones](docs/roadmap.md)

The modular monolith and SSE tracking are approved for planning. Challenge endpoint implementation is pending. See the [design walkthrough](docs/walkthrough.md). Preserve the original specification verbatim by excluding docs/problem-statement.md when formatting.

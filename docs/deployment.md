# EC2 Docker Compose deployment

This runbook prepares one evaluation-only stack on the existing Ubuntu 24.04 EC2 host. It runs the API, dispatch worker, PostgreSQL 16 and Redis in Docker Compose. PostgreSQL and Redis have persistent named volumes, no published ports and an internal-only network. The application publishes only loopback port 3000. The existing Nginx ingress terminates HTTPS on 13.202.220.157, replaces X-Forwarded-For with the client address, disables buffering and allows 3600 seconds between streaming reads. Keep the loopback binding and trust only the verified Docker edge gateway.

The actor endpoint creates usable credentials for any caller when enabled, and the challenge payment signing value is public. This stack is synthetic-only. Do not connect real users, orders or funds. The Compose project and volume names are dedicated to `tomato-live-eval`.

## Files and settings

- `Dockerfile` builds locked Node and frontend dependencies and copies only runtime files into the final Node 24 image.
- `compose.production.yaml` defines the application, PostgreSQL, Redis, internal network, named storage, health checks, restart policies and loopback binding.
- `.env.production` holds runtime settings and database credentials. It is ignored by Git. Keep it readable only by the deployment operator.
- `scripts/deployment-smoke.js` runs the isolated challenge flow against the loopback origin.

Required `.env.production` values are `NODE_ENV=production`, `PGUSER`, `PGDATABASE`, `PGPASSWORD`, `JWT_SECRET`, `ENABLE_EVAL_ENDPOINTS=true`, `ENABLE_LOCAL_DEMO=false`, `PAYMENT_WEBHOOK_SECRET=whsec_aiopen_r2_test`, `REDIS_NAMESPACE=tomato_eval`, and `AI_ENABLED=false` until Gemini's project and free-tier eligibility are verified. `PGPASSWORD` and `JWT_SECRET` must be unique random values, with JWT secret at least 32 characters. Keep AI disabled without the verified free-tier key. Do not put secrets in build args or browser configuration.

The Compose file supplies `PGHOST=postgres`, `PGPORT=5432`, `REDIS_HOST=redis`, `REDIS_PORT=6379`, and `PORT=3000` to the application. `APP_BIND_PORT` optionally changes the host loopback port. PostgreSQL is not reachable from the EC2 host or outside Docker. PostgreSQL and Redis use persistent volumes. Redis AOF is enabled. Back up volumes before host replacement and test restore separately.

## Build and local host verification

Run from the repository root. Create a private env file and fill the generated values locally. Do not paste populated contents into chat or commit them.

```bash
umask 077
install -m 600 /dev/null .env.production
openssl rand -hex 32
openssl rand -hex 48
```

Add the settings above plus the generated `PGPASSWORD` and `JWT_SECRET` to `.env.production`. Then validate, build, and start the project:

```bash
docker compose --env-file .env.production -f compose.production.yaml config --quiet
docker compose --env-file .env.production -f compose.production.yaml build --pull
docker compose --env-file .env.production -f compose.production.yaml up -d
```

Wait for readiness and inspect status without printing environment values:

```bash
for attempt in $(seq 1 30); do
  if curl --fail --silent http://127.0.0.1:3000/ready >/dev/null; then break; fi
  sleep 2
done
curl --fail --silent http://127.0.0.1:3000/health
curl --fail --silent http://127.0.0.1:3000/ready
docker compose --env-file .env.production -f compose.production.yaml ps
docker compose --env-file .env.production -f compose.production.yaml logs --tail=100 app
```

Migrations run before the API and worker start. A failed migration stops startup. Inspect logs for migration completion, `listening`, `worker_started`, and healthy PostgreSQL/Redis dependency events. Then run the bounded synthetic delivery smoke once:

```bash
node scripts/deployment-smoke.js http://127.0.0.1:3000 --loopback
```

This creates synthetic actors and one order in the persistent evaluation database. Preserve the persistent volumes on upgrades.

## Operations

```bash
docker compose --env-file .env.production -f compose.production.yaml ps
docker compose --env-file .env.production -f compose.production.yaml logs --tail=100 app
docker compose --env-file .env.production -f compose.production.yaml restart app
docker compose --env-file .env.production -f compose.production.yaml stop
```

`unless-stopped` restarts services after process or host restart, while explicit stop remains respected. Health checks report dependency and API readiness. Compose dependency health gates initial application startup. PostgreSQL and Redis have no host-published ports and share only the internal backend network with the app. The app binds to host loopback, so an approved ingress component on the EC2 host can proxy to it. Do not open raw application traffic in the security group without a reviewed TLS ingress plan.

For the public UI set `ENABLE_PUBLIC_DEMO=true` and `ENABLE_LOCAL_DEMO=false`. Use `node scripts/deployment-smoke.js https://13.202.220.157 --public-demo` on the synthetic host. Add `--gemini` when active. The verification Compose stack uses `--local --public-demo` and its own reduced test quota.

## Gemini verification

Do not enable billing or create a paid project. Privately confirm that the existing key belongs to the intended unbilled Free Tier project. Keep `GEMINI_API_KEY` out of command arguments and logs. With that confirmation, run the repository's existing verifier from a protected env file and review only its redacted summary. Require evidence for both Gemini response sources and actual executed tool logs. Until then keep `AI_ENABLED=false`; deterministic fallback is already covered locally.

After confirming that the key belongs to an unbilled project, run `bash scripts/enable-gemini.sh --confirmed-free-tier` from the project root. It requires local PostgreSQL and Redis, tests both questions before sending the key via SSH, recreates only the app service, then verifies public support and prints the tool trace. A provider failure leaves the grounded fallback available.

# Tomato Live

Real-time food delivery backend for the Amazon India AI Open Challenge.
This development setup provides an Express health endpoint and connection
checks for PostgreSQL and Redis. The app runs on the host.

## Prerequisites

Use Node.js 24 LTS with npm, Docker Engine with Docker Compose v2 or newer,
and curl. Run commands from the project root with Docker running.

## First run

1. Run `npm install` to install dependencies and generate package-lock.json.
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
- `npm run format:check` checks formatting without editing files.
- `npm run format` applies Prettier formatting.
- `docker compose logs postgres redis` shows service logs.
- `docker compose down` stops the services and preserves named volumes.

Services bind to localhost. If ports conflict, change PGPORT or REDIS_PORT
in .env and rerun Compose. PostgreSQL uses the initial credentials when it
creates its volume. Editing .env later does not reset the stored password.

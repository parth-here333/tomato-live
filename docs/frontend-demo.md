# Tomato local demo

Use Node 24, Docker Compose and the existing loopback PostgreSQL and Redis configuration. Copy missing settings from the example into the ignored root environment file without replacing existing credentials. Set a JWT secret of at least 32 characters and a private webhook secret. Keep the default port 3000 for the URLs below. Install dependencies only on first setup.

```sh
npm ci
npm ci --prefix frontend
npm run demo
```

Open [Tomato](http://127.0.0.1:5173/), [API health](http://127.0.0.1:3000/health), [readiness](http://127.0.0.1:3000/ready) or [OpenAPI YAML](http://127.0.0.1:3000/docs). The launcher checks ports and the existing worker, starts Compose without recreating services, applies outstanding migrations, then starts the API, worker and Vite. Ctrl+C stops its child processes. Compose and its data remain intact. Use a trusted local environment and never expose the demo ports publicly.

## Quick tour

Choose [Simulation](http://127.0.0.1:5173/simulation) → **Complete food delivery** → **Run scenario**. Try 4× movement for a short walkthrough. Switch to [Operations](http://127.0.0.1:5173/operations) to inspect the network while it runs. Return to Simulation to see the steps. Pause stops automation between actions. Server deadlines and in-flight requests continue. Stop and Clear do not reverse committed actions.

Each run starts fresh actors in a nearby test zone. Offer expiration waits 30 seconds, verifies late rejection and accepts another rider's offer. Capacity saturation fills 1–4 single-slot riders and queues one more order. Rider offline waits for 60 seconds of silence and resumes pings. Concurrent creation sends 2–8 identical requests. Payment replay repeats a signed event. Rate limiting sends five requests to an isolated three-per-15-second quota. No benchmark is started.

## Manual delivery

1. Choose **Initialize demo**. Defaults are 20 riders, eight restaurants, ten customers and two slots per rider near Ahmedabad. GPS starts automatically. Use **Demo setup** to switch actors. Keep the tab open. Refresh loses in-memory credentials and catalog associations.
2. In [Customer](http://127.0.0.1:5173/customer), select a restaurant, add dishes, open Cart, choose a drop-off, place the order and simulate payment. The sample catalog uses local original images. Prices become integer paise. The backend stores the total. There is no real charge.
3. In [Restaurant](http://127.0.0.1:5173/restaurant), select the matching kitchen marked Active. Accept the paid order and mark it ready. The worker offers the order through normal dispatch.
4. In [Rider](http://127.0.0.1:5173/rider), select the rider marked Offer, accept before expiry and navigate to the restaurant. At arrival mark picked up, navigate to the customer and mark delivered. Map clicks send individual positions. GPS updates every five seconds while enabled.
5. During the trip, open Customer → My orders for SSE progress and ETA. Open [Support](http://127.0.0.1:5173/customer/support) to ask about the selected order. The launcher forces the backend's grounded fallback to avoid external model calls. Check Operations for slot release, dispatch evidence, delay classifications and session analytics. The footer inspector shows the last 240 sanitized operations and stream events.

## Individual startup

Run the first two commands once, then use separate terminals for the last three.

```sh
docker compose up -d --no-recreate --wait
npm run db:migrate
NODE_ENV=development ENABLE_LOCAL_DEMO=true ENABLE_EVAL_ENDPOINTS=true AI_ENABLED=false npm start
npm run worker
npm run dev --prefix frontend
```

The API binds to loopback. The local helpers require both flags and development mode. No administrator JWT is issued. A separate per-batch operator capability protects the snapshot. The customer payment helper signs on the server. See [architecture](architecture.md).

## Limits and verification

Map tiles require network access to OpenStreetMap. Routes are straight-line illustrations. Interpolation is visual only. Worker claims and offers show prior activity. A live worker heartbeat is unavailable. Snapshots refresh about every 1.8 seconds and may span different commits. Other nearby fleets share dispatch. If an earlier tab left fresh riders, pause its pings and allow 60 seconds for expiry. Background tabs may throttle timers. Reinitializing or stopping can leave open orders in the database.

Run `npm test`, `npm run lint`, `npm run format:check`, `git diff --check` and the frontend scripts `npm --prefix frontend run typecheck`, `npm --prefix frontend run lint`, `npm --prefix frontend test` and `npm --prefix frontend run build`. With Compose running, migrations applied and the launcher stopped, `bash frontend/checks/verify.sh 0 1 2 3 4 5 6` runs the seven live scenarios on port 3127 in order and persists synthetic records. Pass just 0 for a complete delivery.

## Production build

The production build serves all five views on the same HTTPS origin. Choose **Start Demo** for manual ordering, or open **Simulation** and select **Run scenario** for an automated payment, offer, assignment, live journey and release. Open **Operations** during the run to see dispatch. The other six scenarios and adjustable actor counts remain local. Refreshing any known route loads the app and clears credentials.

For an existing evaluation order open [/track](https://13.202.220.157/track) and supply the order UUID and the owning customer token without a Bearer prefix. The tracker retries interrupted streams after five seconds and stops at a terminal state. No tokens enter URLs. Map tiles require HTTPS access to OpenStreetMap.

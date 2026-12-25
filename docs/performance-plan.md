# Capacity plan

Challenge figures plus proposed scaling scenarios. Calculations assume uniform arrivals and one sample per active rider every five seconds. These are estimates. No benchmark has run.

| Stream        | Calculation     | Mean rate      |
| ------------- | --------------- | -------------- |
| Daily orders  | 50,000 / 86,400 | 0.579 orders/s |
| Stress orders | 300 / 120       | 2.5 orders/s   |
| 100 riders    | 100 / 5         | 20 writes/s    |
| 1,000 riders  | 1,000 / 5       | 200 writes/s   |
| 10,000 riders | 10,000 / 5      | 2,000 writes/s |

Logical writes exclude indexes, WAL, events, Redis projection and client fan-out. Synchronized devices can send a full fleet in one second. A 60 s silence spans 12 reporting intervals. Exclude at the boundary even if cleanup lags. A 30 s offer window spans six intervals. At 2.5 eligible orders/s, a full first timeout window can leave 75 outstanding offers before retries.

100 available riders × 2 slots = 200 concurrent assignments assuming empty riders. If all 300 become eligible and nobody finishes, at least 100 must wait. Delivery atomically releases one slot and wakes pending matching. Serving all 300 requires at least 100 slot releases with reuse, potentially more under uneven demand. Saturation at 2.5 assignments/s would take 80 s without releases. Sustaining that rate with 200 slots requires mean occupancy at most 80 s per assignment under ideal utilization. Never count an HTTP creation as a match.

## Proposed experiment and targets

- M18 seed deterministic routes for 100 moving riders and 200 orders. Compare nearest eligible results against an exhaustive distance oracle. Measure candidate counts, stale projections and search p95 under dense and sparse locations. Initial search target p95 under 50 ms at 1,000 riders.
- M19 schedule 300 distinct valid requests over 120 s independently of responses. Target 300 durable creations, p95 under 250 ms, zero duplicate active assignments and zero capacity violations. Report p50/p95/p99, failures and actual time separately for creation, eligibility to first offer (proposed p95 under 2 s with supply), acceptance and completion. Compare no-release and scripted delivery runs. Report backlog and expiry counts.
- For tracking target p95 under 1 s from accepted sample to subscriber, including refreshed ETA, excluding device sampling delay. Measure ETA absolute error against simulated arrival. Test slow consumers, disconnects, missing updates and exact 30/60 s boundaries.
- M23 repeat with 100, 1,000 and 10,000 riders. Watch event loop lag, CPU, pool wait, lock wait, WAL volume, index churn, Redis round trips, queue age and stream buffers. Limit radius and batch projections only after profiling. Compare identical seeds before and after each change.
- Record commit, machine limits, versions, seed, warmup, offered and achieved rates, raw histograms and SQL invariant checks over assignment history. Run at least three trials per scenario and retain per-run results. Separate service time from queueing delay.

## Measurement protocol

Keep G2 (200 orders and 100 moving riders, M18) separate from the evaluator (300 orders in 2 minutes with 100 riders, M19). Hold rider_capacity at 2 in both. Script paid, accepted and READY transitions and record any failures before matching. Run immediate acceptance, expiry and constrained supply independently. An illustrative fast-supply target is READY to accepted assignment p95 under 5 seconds with immediate simulated acceptance. Human response time and the 30-second deadline are separate.

- Count distinct committed order IDs versus attempted and successful HTTP calls. Join job, offer and assignment observations by order version. Measure queue latency from due time to claim, READY to first offer and READY to accepted assignment. Report unmatched orders separately to expose censored waits.
- Sample occupied slots / configured slots over time. Reconstruct overlapping assignment intervals per order and rider from committed history. Count double assignments and capacity violations even when later released. Count expirations, waiting READY orders without a winner, terminal deliveries and releases.
- Report accepted pings/s, PostgreSQL writes/s and Redis updates/s separately. Compare synchronized bursts with staggered 5-second clients. At 10,000 riders profile 2,000 logical writes/s plus relay overhead. If saturated, evaluate batched projection writes and coalescing with explicit crash-loss and freshness tests.
- Correlate location version to subscriber receipt. Use a shared monotonic harness clock for end-to-end measurements and database timestamps for queue intervals. Record p50, p95 and p99 for each latency distribution, sample counts, timeouts and errors. No results exist yet.

# Capacity plan

Challenge figures plus proposed scaling scenarios. Calculations assume uniform arrivals and one sample per active rider every five seconds. These are planning estimates. See the [local measurements](benchmarks/phase6-summary.md).

| Stream        | Calculation     | Mean rate      |
| ------------- | --------------- | -------------- |
| Daily orders  | 50,000 / 86,400 | 0.579 orders/s |
| Stress orders | 300 / 120       | 2.5 orders/s   |
| 100 riders    | 100 / 5         | 20 writes/s    |
| 1,000 riders  | 1,000 / 5       | 200 writes/s   |
| 10,000 riders | 10,000 / 5      | 2,000 writes/s |

Logical writes exclude indexes, WAL, events, Redis projection and client fan-out. Synchronized devices can send a full fleet in one second. A 60 s silence spans 12 reporting intervals. Exclude at the boundary even if cleanup lags. A 30 s offer window spans six intervals. At 2.5 eligible orders/s, a full first timeout window can leave 75 outstanding offers before retries.

100 available riders × 2 slots = 200 concurrent assignments assuming empty riders. If all 300 become eligible and nobody finishes, at least 100 must wait. Delivery atomically releases one slot for pending retries. Serving all 300 requires at least 100 slot releases with reuse, potentially more under uneven demand. Saturation at 2.5 assignments/s would take 80 s without releases. Sustaining that rate with 200 slots requires mean occupancy at most 80 s per assignment under ideal utilization. Never count an HTTP creation as a match.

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
- Correlate location version to subscriber receipt. Use a shared monotonic harness clock for end-to-end measurements and database timestamps for queue intervals. Record p50, p95 and p99 for each latency distribution, sample counts, timeouts and errors.

## Phase 6 measurement method

The local runner uses a new PostgreSQL schema, a unique Redis namespace and isolated API and worker processes. It generates actors through HTTP. A seeded random source controls evaluation geography and another controls order routes. UUIDs, scheduling and race outcomes vary. The simulator reads starting coordinates with a SELECT because the actor contract returns identities and tokens only. Every business mutation uses authenticated HTTP or a signed synthetic webhook.

Orders start on absolute monotonic deadlines without awaiting earlier responses. The benchmark schedules starts from 0 through 119.6 seconds at 400 ms spacing. The window snapshot is a single SQL statement at the 120-second boundary. READY and picked-up counts are cumulative. Waiting includes unassigned READY orders with valid offers. Backlog counts live jobs without valid offers. Retries count claims beyond the first, including reclaims. The drain clock includes the window query and remaining delivery work until rider loops stop. Actor setup, final audits and process shutdown are outside the workload clock.

Riders start at their generated positions. Five-second ping schedules and 1.5-second offer polls are staggered. Full riders suspend polling. Idle riders follow small arcs. Occupied riders work in acceptance order, one pickup and delivery at a time, with straight-line steps capped at 12 simulated m/s and 6 simulated seconds per wall second. Flags --speed and --acceleration adjust journey time. The 30-second offer and 60-second freshness limits use real database time. This accelerated workload measures event delivery and dispatch, not geographic ETA accuracy.

Nearest-rank percentiles use sorted sample at ceil(p × n), counted from one. HTTP samples include body decoding except SSE opens. Tracking matches order and server receipt timestamp, checks coordinates and measures ping start through event read on the same monotonic clock. PostgreSQL timestamps measure READY to first offer and assignment. The full-capacity split uses historical active slots at READY. Below full occupancy does not guarantee nearby available supply because reservations, distance and freshness also matter.

The read-only audit uses half-open occupancy intervals, pairwise overlap checks, and an event sweep by rider and fleet. It checks legal histories, payment confirmations, mapped idempotency records, terminal releases and recoverable READY orders. Results are local observations with one run per full scenario. The multi-trial scaling and day-long sustainability proposals above remain future work.

### Observed local capacity

The 120-second run created 2.5 orders/s with no dispatch backlog lacking valid offers at cutoff. It delivered 207 orders during arrivals and finished the remaining 93 during the drain. This exceeds the arithmetic daily mean of 0.579 arrivals/s for a short interval. It cannot validate 50,000 sustained daily deliveries. That would require a longer run with realistic journeys, storage growth, changing supply and concurrent subscriber load. The [run report](benchmarks/phase6-summary.md) includes the exact conditions.

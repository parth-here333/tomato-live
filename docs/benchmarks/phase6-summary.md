# Phase 6 local evidence · 26 December 2026

[Machine-readable index](../../benchmarks/results/phase6-summary.json) · [Measurement method](../performance-plan.md) · [Runner](../../scripts/simulator/index.js)

Intel Core i7-13650HX, 20 available logical CPUs, 16.43 GB reported memory, Linux 7.0.0-44-generic, Node v24.16.0, PostgreSQL 16.16 and Redis 7.4.12. One loopback API, two worker processes with concurrency 4 each, batch 8 and 250 ms polls. Normal Redis quotas, AI disabled. The project used isolated schemas and namespaces. Fixed seed 42, 5-second pings, 1.5-second offer polls, 12 simulated m/s and 6× journey time. No changes to capacity, offer deadlines or freshness thresholds.

## Reproduction and outcomes

Each file contains the complete configuration, HTTP counts, latency distribution and historical SQL audit. Durations are seconds. The window column measures the deadline plus scheduling drift. Drain starts at the window snapshot.

| Command and result                                                                          |  Window |  Drain | Delivered at cutoff | Delivered at end | Peak occupied | Requests | Passed |
| ------------------------------------------------------------------------------------------- | ------: | -----: | ------------------: | ---------------: | ------------: | -------: | ------ |
| [`npm run benchmark`](../../benchmarks/results/benchmark-1798259383733.json)                | 120.001 | 57.852 |                 207 |          300/300 |            92 |    15540 | Yes    |
| [`npm run simulate:saturation`](../../benchmarks/results/saturation-1798259504085.json)     |  20.001 | 93.740 |                   0 |          300/300 |           200 |     8668 | Yes    |
| [`npm run simulate`](../../benchmarks/results/simulate-1798259194040.json)                  |  40.001 | 67.105 |                  70 |          200/200 |           129 |     9433 | Yes    |
| [`npm run simulate:smoke -- --drain=60`](../../benchmarks/results/smoke-1798259088638.json) |   3.999 | 60.036 |                   0 |              7/8 |             8 |      289 | No     |
| [`npm run simulate:smoke`](../../benchmarks/results/smoke-1798259492585.json)               |   4.001 | 60.574 |                   0 |              8/8 |             8 |      293 | Yes    |

The exploratory 60-second smoke drain stopped with one picked-up order. The default allowance of 120 seconds let the eighth delivery finish. Both runs are retained. The G2 and official trials ran separately. The default smoke rerun and isolated test activity overlapped the saturation drain. Use saturation as a correctness check.

## 300-order benchmark

First and last request starts were 0.001362 and 119.601199 seconds after scheduler start. Mean scheduling drift was 0.580 ms and maximum drift 1.784 ms. All 300 customers created, paid and progressed orders through READY at 2.5 orders/s. All had offers at cutoff. There were 297 accepted assignments, 237 pickups, 207 deliveries, 90 active assignments and three waiting orders with live jobs and offers. The final 93 deliveries completed during drain. Elapsed workload time was 177.853 seconds.

All 100 riders made 24 accepted writes each during arrivals. Across the whole run there were 3,557 accepted pings at 20/s and 15,540 successful requests (15,240 HTTP 200 and 300 HTTP 201). All 15 SSE streams closed after delivery. All 109 expected position samples matched. No retries, expirations, reassignments, HTTP errors, 429 responses or outstanding jobs.

| Operation (ms)      | Samples |    Min |    Mean |     p50 |      p95 |      p99 |      Max |
| ------------------- | ------: | -----: | ------: | ------: | -------: | -------: | -------: |
| Order creation      |     300 |  2.759 |   9.538 |   9.878 |   12.171 |    13.45 |   16.372 |
| Payment webhook     |     300 |  2.094 |   5.697 |   5.831 |    7.673 |    8.554 |    9.276 |
| Status update       |    1200 |  2.336 |   7.108 |   7.319 |   10.051 |   11.434 |    15.07 |
| Location write      |    3557 |  2.444 |   6.061 |    6.28 |    7.646 |    8.369 |    14.93 |
| Poll offers         |    9867 |  1.291 |    4.41 |   4.604 |    5.824 |    6.461 |   15.553 |
| Accept offer        |     300 |  3.332 |  11.504 |  11.931 |    15.78 |   18.153 |   20.201 |
| READY to offer      |     300 |  9.458 |  135.19 | 126.581 |  246.032 |  256.224 |  268.499 |
| READY to assignment |     300 | 87.098 | 901.042 |   875.4 | 1538.871 | 1657.101 | 1696.398 |
| Location to SSE     |     109 |  3.905 |   7.278 |    7.65 |    8.965 |    9.374 |     9.57 |

## Interpretation

The ordinary benchmark met the local p95 targets. Polling and delivery movement contribute to wall-clock waits. No backend tuning or before/after speedup is claimed. The G2 run had 194 assignments and 70 deliveries at cutoff. All ten tracking streams closed with 61 of 61 expected positions. Seven additional job claims occurred.

The saturation test deliberately withheld pickup and delivery until all 200 slots were occupied. At the hold point 100 unassigned READY orders had 100 recoverable jobs. No lost work was detected. After releases, all progressed. Of 300 orders, 77 reached READY when all slots were already occupied. Their median READY-to-assignment time was 19.185 seconds versus 1.047 seconds for the other 223. The latter group includes pending reservations. The run recorded 798 extra claims, zero expired offers and zero reassignments. All five streams closed with 38 of 38 positions.

Every run recorded zero HTTP failures and zero SQL violations, including overlap by order or rider slot, capacity, invalid slots, retained terminal occupancy, duplicate payments, idempotency mappings, illegal transitions and stranded READY work. The simulator also fails on incomplete delivery or tracking. One trial per full scenario measures local behavior only. Day-long sustainability, real journeys, production proxy behavior and live bonus credit remain unverified.

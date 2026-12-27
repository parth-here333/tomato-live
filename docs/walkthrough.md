# Dispatch walkthrough

## WALK-01 · How do we prevent double assignment?

Redis finds nearby riders. PostgreSQL serializes acceptance on the order, job, rider and offer. Under the rider lock, each live offer reserves one place. Acceptance replaces it with the lowest free numbered slot and closes the job in one commit. Unique indexes protect active orders and occupied slots. The capacity foreign key and slot bounds prevent invalid occupancy.

Thirty simultaneous retries returned the same assignment. Three worker loops with ten riders and thirty orders filled twenty slots. Delivering ten orders let all ten waiting orders progress. SQL found zero overlapping assignments for an order or slot.

## WALK-02 · What happens after timeout?

At or after the 30-second deadline a new acceptance returns 409. PostgreSQL samples wall time after lock acquisition. One test blocked acceptance on the order, advanced the deadline while it waited and confirmed rejection after release. A recorded winner can replay success.

The same durable job becomes due at expiration. It marks the offer expired and searches again, excluding riders who timed out this round. If supply runs out, the worker backs off and starts another round.

## WALK-03 · How do location writes scale?

At five-second intervals, 100 riders average 20 pings per second. Each accepted ping updates one PostgreSQL row and publishes one versioned Redis script. Two local 100-request bursts five seconds apart completed in 326 and 191 ms during a full test run. Both indexes retained 100 riders. This measures local HTTP bursts only.

GEOSEARCH expands from 32 hits when necessary. SQL checks batches and ranks by great-circle distance then rider ID. A worker repairs missing positions from fresh rows. Silent riders become ineligible after 60 seconds even if Redis cleanup lags. Sustained PostgreSQL write load, contention and repair overhead remain to be measured.

## Phase 6 · How were the guarantees checked?

During the 120-second arrival window every rider sent 24 location updates. All 300 orders reached READY and received offers. At the cutoff, 207 had been delivered, 90 occupied slots and three awaited acceptance. The drain took another 57.852 seconds. The accepted assignment p95 from READY was 1.539 seconds, including simulated polling.

For saturation we held completion until 200 slots were occupied. All 100 waiting orders still had live dispatch jobs. The audit checks historical overlaps as well as the final database state. A negative control in a disposable test schema extends two released intervals to overlap. That makes the audit fail even with zero active slots.

Each API instance uses the same Redis namespace. One Lua command increments a fixed-window count and sets expiry on first use. Customer and rider identities have separate budgets even from one IP. See the [evidence and limitations](benchmarks/phase6-summary.md).

## Phase 7 evidence review

- WALK-01 uses the concurrent acceptance and last-slot tests in [dispatch races](../tests/dispatch-races.integration.test.js). The [combined service test](../tests/deployment.integration.test.js) checks that delivery leaves zero active assignments and that a worker crash takes the API out of service.
- WALK-02 uses the blocked acceptance and rotation cases in the same race suite. The comparison occurs after locks, so a request arriving before the deadline can still lose.
- WALK-03 uses the [location suite](../tests/locations.integration.test.js) and the [local trace](benchmarks/phase6-summary.md). The measured 2.5 orders/s arrival window exceeds the arithmetic average of 50,000 / 86,400 ≈ 0.579 orders/s. The drain, simulated movement and short window preclude a daily capacity claim.

## Public rehearsal

Show [the live run](release-evidence.md) and open Simulation → Run scenario. Switch to Operations → Dispatch during movement. For double assignment show [acceptance](../src/modules/dispatch/offers.js) and [database constraints](../database/migrations/0002_dispatch.sql). For the 409 after timeout show [rotation](../src/modules/dispatch/process.js). For writes show [ingestion](../src/modules/riders/location.js) and [GEO projection](../src/modules/riders/geo.js). Explain the difference between a two-rider live check and the recorded local load test.

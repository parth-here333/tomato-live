# Walkthrough rehearsal

Design-stage answers only. Replace predictions with implementation details and measured evidence during M25.

## WALK-01 · How do we prevent double assignment?

**Problem.** Concurrent workers or riders can read the same available order or final capacity slot before either writes.

**Plan and mechanism.** In PostgreSQL lock the order then rider, check the current offer and claim one configured slot. Partial unique indexes enforce one active assignment per order and one occupant per rider slot. Commit assignment, closed offers and notification together.

**Failure and verification.** Crash after commit and retry, race two riders for one order and three orders for two slots. Use independent sessions and query historical overlaps in G1 and M19.

**Interview answer.** “Redis helps us find candidates. PostgreSQL decides who wins. The claim is a transaction, and unique constraints stop duplicate claims even across processes.”

## WALK-02 · What happens after timeout?

**Problem.** A late request can arrive while the expiry worker is delayed.

**Plan and mechanism.** Check database wall time after locking. At or beyond the 30-second deadline reject new acceptance. Conditionally expire once and enqueue the next eligible candidate. A prior successful retry only replays the recorded result.

**Failure and verification.** Pause cleanup, hold locks across expiry, try immediately before, exactly at and after the boundary and verify one next offer.

**Interview answer.** “The database deadline decides validity. Cleanup can run late without extending the offer. An expired claim fails and matching moves on.”

## WALK-03 · How do location writes scale?

**Problem.** Every 5 seconds, 10,000 moving riders generate an average 2,000 updates/s. Bursts and subscriber fan-out increase pressure.

**Plan and mechanism.** One option pending M08 benchmarks is to keep versioned latest positions in PostgreSQL and project into Redis GEO for bounded spatial searches. Exclude stale rows after 60 seconds. Profile WAL, lock wait and projection lag before batching.

**Failure and verification.** Reverse updates, disconnect Redis, rebuild the index and compare nearest candidates with a distance oracle. Measure sustained throughput and p99 tracking latency from 100 through 10,000 riders.

**Interview answer.** “I size ingestion from rider count divided by ping interval. I keep a latest position and a spatial index, verify freshness at assignment, and measure how quickly changes reach customers.”

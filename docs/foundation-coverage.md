# M01.1 verification matrix

This is evidence for internal ARCH-02 only. Numbers refer to the review scenarios. Before refers to assertions in the original five M01 tests. Partial means indirect or incomplete evidence. A dash indicates no assertion. The final column gives the added check or retained coverage. See [progress](progress.md) E7 for execution results.

| Key | Original test name                                            |
| --- | ------------------------------------------------------------- |
| A   | config defaults, overrides and missing values                 |
| B   | invalid config exits before listening and does not log values |
| C   | health stays live across readiness failures and recovery      |
| D   | server releases listener on SIGINT                            |
| E   | server releases listener on SIGTERM                           |

| #   | Scenario                 | Existing test and assertion                                   | Before  | Verification after review                                       |
| --- | ------------------------ | ------------------------------------------------------------- | ------- | --------------------------------------------------------------- |
| 1   | Valid configuration      | A defaults and PORT override                                  | Covered | Retained, pool and timeout overrides added                      |
| 2   | Missing environment      | A blanks each key                                             | Partial | Delete each key as well                                         |
| 3   | Invalid port             | A rejects empty, fractional, malformed and out-of-range ports | Covered | Retained                                                        |
| 4   | Invalid timeout          | —                                                             | Gap     | Reject invalid readiness and shutdown deadlines                 |
| 5   | Invalid pool             | —                                                             | Gap     | Reject invalid PG_POOL_MAX                                      |
| 6   | Safe config errors       | B exit 1, no password or bad value in stderr                  | Covered | Assert exact JSON fields                                        |
| 7   | App construction         | C passes app to server before listening                       | Partial | Build alone and count zero network calls                        |
| 8   | Side-effect-free imports | —                                                             | Gap     | Fresh child intercepts listen and connect on imports            |
| 9   | HTTP health              | C 200 and ok body, D/E ok body                                | Covered | Retained                                                        |
| 10  | Health during failure    | C only checks before failed probes                            | Partial | Repeat during each failure, no probe calls                      |
| 11  | Both healthy             | C 200 ready with both true                                    | Covered | Also exercise shared service code                               |
| 12  | PostgreSQL down          | C false/true gives 503 unavailable                            | Covered | Retained                                                        |
| 13  | Redis down               | C true/false gives 503 unavailable                            | Covered | Also drop TCP connection                                        |
| 14  | Both down                | C false/false gives 503 unavailable                           | Covered | Also reject both underlying calls                               |
| 15  | Probe deadline           | —                                                             | Gap     | Pending query, connect and PING with 25 ms limit                |
| 16  | Recovery                 | C 503 changes to 200 via stub                                 | Partial | Service recovery and ioredis reconnection                       |
| 17  | Shutting down            | —                                                             | Gap     | Pending readiness returns 503 and closes connection             |
| 18  | Shared work              | —                                                             | Gap     | Hold 20 handlers at barrier and count each client call          |
| 19  | No stale cache           | C replaces injected result, bypasses services                 | Gap     | Three waves require three checks per driver                     |
| 20  | Startup                  | D/E listening log and health body                             | Covered | Parse structured listening event and port                       |
| 21  | Pool init failure        | —                                                             | Gap     | Throw in factory and prove Redis never constructed              |
| 22  | Redis init failure       | —                                                             | Gap     | Throw in factory and verify startup failure                     |
| 23  | Partial cleanup          | —                                                             | Gap     | Pool end exactly once after second factory fails                |
| 24  | SIGINT                   | D exit zero and listener gone                                 | Covered | Retained                                                        |
| 25  | SIGTERM                  | E exit zero and listener gone                                 | Covered | Retained                                                        |
| 26  | Repeated signals         | —                                                             | Gap     | SIGTERM then acknowledged SIGINT, one cleanup sequence          |
| 27  | Drain requests           | D/E complete health before signal                             | Gap     | Block request, refuse new connection, release and read response |
| 28  | Deadline                 | —                                                             | Gap     | Child exits 1 on 100 ms deadline with stuck pool.end            |
| 29  | Pool closed              | D/E exit without opening a database connection                | Partial | Count end calls and assert cleanup ordering                     |
| 30  | Redis closed             | D/E exit without using Redis                                  | Partial | Count disconnect and observe real client end on local peer      |
| 31  | Bounded retries          | —                                                             | Gap     | Inspect retry strategy and offline queue, count connections     |
| 32  | Redis recovery           | C injected recovery only                                      | Partial | Actual ioredis reconnects to controlled RESP peer               |
| 33  | No hanging readiness     | —                                                             | Gap     | Stalled PING gives HTTP 503 and stalled connect clears          |
| 34  | Lifecycle logging        | D/E only match Listening                                      | Partial | Parse listening, shutdown start, completion and timeout         |
| 35  | Safe failures            | C checks generic HTTP body only                               | Partial | Verify exact driver, probe and startup log fields               |
| 36  | Log confidentiality      | B checks two config values only                               | Partial | Inject credential-bearing errors, check structured records      |

Unit tests use controlled factories and real client construction without external traffic. Integration tests use real HTTP, process signals and a local Redis protocol double. The independent database diagnostic checks running services. No destructive failure injection or shared database shutdown is involved.

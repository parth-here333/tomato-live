# Evaluation evidence ledger

Weights follow the authoritative challenge checklist. Scores unassessed. No evaluator output or verified points. Evidence below is required in future unless marked observed.

| Category                      | Maximum | Milestones             | Test cases                                       | Evidence to retain                                                       |
| ----------------------------- | ------- | ---------------------- | ------------------------------------------------ | ------------------------------------------------------------------------ |
| API design and auth           | 10      | M03–05, M24            | Roles, actor flag and contract fixtures          | Redacted HTTP transcripts and OpenAPI comparison                         |
| State machine and idempotency | 15      | M05–07                 | I04–I06, I14                                     | Transition histories and unique order counts                             |
| Location store                | 10      | M08–09                 | I09, I13 and distance oracle                     | Timestamped fixtures and query timings                                   |
| Dispatch under concurrency    | 20      | M10–12, M17–19         | I01–I04, I12 and 300-order stress                | Assignment history, queue metrics and invariant queries                  |
| Realtime tracking and ETA     | 15      | M13–14, M18            | I10, reconnect and ETA updates                   | Stream trace and arrival error                                           |
| Payment webhook               | 10      | M06–07                 | I07–I08                                          | Signature vectors and ledger counts                                      |
| AI support                    | 10      | M15–16                 | I11 and delay cases                              | Redacted tool traces and expected answers                                |
| Engineering                   | 10      | M01–02, M17–19, M23–25 | Clean setup, migrations, CI and deployment smoke | E1–E3 observed locally only. Need reproducible build and deployed checks |
| Total                         | 100     | M25                    | Full replay                                      | Evaluator report                                                         |
| Bonus                         | +30     | M20–22                 | Quota, batching and surge cases                  | Any bonus feature, working live. No subdivisions                         |

## Eligibility and submission

- DEPLOY-02 verified by GitHub REST metadata (E5). Repository public, created 2026-12-24T17:23:54Z. Earliest local commit 2026-12-24T22:52:23+05:30 is separate evidence.
- DEPLOY-03 awaits official unlock time with timezone. Compare GitHub creation strictly after unlock. Recheck public visibility at submission.
- M24 after approval verify deployment, /docs, enabled evaluation flag, actor tokens, rider polling, signed webhook using the specified evaluation environment value and order JSON. Retain redacted traces. No deployment or live bonus verified.
- M25 rehearse [three walkthrough answers](walkthrough.md) using real race, expiry and load results.

## Phase 6 local evidence

The [run report](benchmarks/phase6-summary.md) separates G2, the 120-second arrival window, the delivery drain and a deliberate capacity hold. These are local results, with no evaluator score or deployment claim. G1 now covers repeated lifecycle retries and a negative control for historical overlap detection. The API exposes Redis quotas locally. Live bonus eligibility still requires a deployed endpoint demonstrating limits, reset and legitimate traffic. Live Gemini verification remains separate under AI-01.

## Phase 7 review

See the [85-row audit](final-compliance-report.md) and [deployment gates](deployment.md). The production-mode local run checks the exact 100/10/50 actor fixture separately from one isolated delivery. Public smoke must use a low-volume fleet. Record the submitted revision, repository visibility, official unlock instant including timezone, verified backend HTTPS origin, OpenAPI link, optional tracker link and any evaluator instructions required by the actual entry form. The original brief supplies no form schema. Do not submit secrets.

## EC2 release

[Public evidence](release-evidence.md) records the verified routes, scoped rate limiting and Firefox delivery. The initial fallback check was followed by successful live Gemini verification (E33). The official unlock time and current submission window require organizer confirmation.

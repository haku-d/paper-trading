# V38 draft — historical V2 replay

Session: 2026-10-07 (America/Toronto). Initial simulated balance: CAD 100,000 per run. Profile: `apps/web/trading-profile/v38-identity-draft.json`, resolved version `v38-local-3pos-2pct`. Fresh Yahoo historical requests; not exact reproduction of the incident sample. No DB writes, profile activation or threshold changes.

| Symbol | Bars | Rejected entries | Trades |
|---|---:|---:|---:|
| BTE.TO | 78 | 5 | 0 |
| BB.TO | 78 | 12 | 0 |
| ATH.TO | 78 | 16 | 0 |
| MU.TO | 78 | 20 | 0 |
| WCP.TO | 78 | 11 | 0 |
| BTO.TO | 78 | 13 | 0 |

All six CLI processes exited successfully. Total: 468 bars across runs, 77 rejected-entry evaluations, zero trades. Each run ended at CAD 100,000 equity, zero P&L/commissions, no pending entry.

Major overlapping reason occurrences: REWARD_RISK_BELOW_MINIMUM 77; SCORE_INELIGIBLE 53; STOP_DISTANCE_BELOW_MINIMUM 26; REGIME_HISTORY_INSUFFICIENT 24. These are not independent missed trades or first-blocker counts.

Source-confirmed remaining correctness conflicts:

- Replay constructs a fixed 2R target (`v2-chart-signal-day-replay.ts:289–291`), while this unchanged draft requires 2.25R. Every rejected entry evaluation contains REWARD_RISK_BELOW_MINIMUM.
- Shared `v2-chart-features.ts` still feeds fractional ATR/price to momentum scoring, whose floor compares against 0.35 percentage points. The identity-only increment did not fix units. The replay runbook's claim that percentage-point conversion is already implemented is inconsistent with current source.

This validates profile import and historical simulator execution, not integration rejection-journal wiring, production routing, DB orders or sandbox lifecycle. Individual JSON files contain full timelines and assumptions. `summary.jsonl` contains explicit run statuses/results; `manifest.json` retains the profile, commit and tracked-diff/profile hashes. Raw provider datasets are not archived by the existing CLI, and the tracked-diff hash excludes untracked files; provenance is partial.

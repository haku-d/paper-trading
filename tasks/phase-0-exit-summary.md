# Phase 0 Exit Summary

**Phase:** Phase 0 — Spike & design lockdown
**Status:** ✅ Complete (pending user sign-off on questions below)
**Deliverable:** `tasks/tsx-short-duration-momentum-strategy-v2-resolved-ambiguities.md` (28 items resolved)

This is the brief summary of what Phase 0 produced, what's still open, and what's needed to start Phase 1.

---

## What was resolved

Every ambiguity from the v2 review (items A–R) and every item from the implementation plan §10 "Open Questions for User" has been given a **deterministic, testable rule** in the addendum document.

| # | Resolved rule | Source ambiguity |
|---|---|---|
| R-01 | Daily-loss lock only blocks new entries; open positions continue | v2 §2 + §3.2 |
| R-02 | "Structural low" = low of immediately prior completed bar | v2 §20 (review item F) |
| R-03 | VWAP Reclaim requires prior close ≤ VWAP − (0.25 × ATR14) | v2 §14 (review item C) |
| R-04 | Pullback in Trend = HH+HL sequence, EMA20 > EMA50, pullback within 0.5 × ATR14 of EMA20 | v2 §15 (review item D) |
| R-05 | Compression = 8-bar range ≤ 1.0 × ATR14, midpoint within 1.0 × ATR14 of VWAP | v2 §16 (review item E) |
| R-06 | Breakout Retest requires breakout within 24 bars, level respected for 4 bars, retest within 0.5 × ATR14 | v2 §13 (review item B) |
| R-07 | §20 "irrational" clause replaced with numeric rule: remaining target < 0.5 × R AND current R < 1.5R | v2 §20 (review item G) |
| R-08 | "Negative session momentum" = (currentPrice − sessionOpenPrice) / sessionOpenPrice < −0.30% | v2 §22.2 (review item H) |
| R-09 | Sufficient headroom = nearest resistance ≥ model-required distance above entry | v2 §9 + §10.4 |
| R-10 | HOSTILE → no new entries; existing positions continue | v2 §22.3 |
| R-11 | `triggerTime` = bar close-time; `entryTime` = wall-clock fill time | v2 §17 + §27.1 (review item Q) |
| R-12 | Walk-forward: training 30, test 30, step 10, no lookahead, no survivorship | v2 §26 (review item L) |
| R-13 | Partial-fill modeling with probability bands for backtests | v2 §26 (review item K) |
| R-14 | Bar 1 failure exit priority: setup invalidation > 0.5R threshold > trigger reversal | v2 §19.1 (review item A) |
| R-15 | Gap-band scoring: 3–8% gap requires score ≥ SUPPORTIVE min + 5 | v2 §5.2 |
| R-16 | Corp-action quarantine windows: split ±5d, special dist ±2d, merger ±5d post-resolution, halt+2d | v2 §6.2 |
| R-17 | Lock conflict resolution: both kill-switches independent; either blocks new entries | v2 §3.4 |
| R-18 | Strategy version ID: `TSX_SHORT_DURATION_MOMENTUM.v2`; required on every journal entry | v2 (no explicit ID) |
| R-19 | Setup precedence: data-driven rank > v2 ordering (which is a tiebreaker only) | v2 §11 + §24 (review item N) |
| R-20 | Position cap rationale: <$10K → 2, $10K–$25K → 3, $25K+ → gross exposure driven | v2 §3 (review item P) |
| R-21 | Trade plan adds `entryExpiryAt`, `orderType`; journal adds `entryExpiryAt`, `fillStatus`, `slippageBps` | v2 §17 + §27.1 (review item J) |
| R-22 | Bar 5 priority: hard stop > target > invalidation > IN BAR_5_TIME_STOP exit | v2 §19.4 + §21 |
| R-23 | Entry is submitted as `LIMIT` at triggerClose + 0.05 × ATR14; fill price is `entryFillPrice` | v2 §17 + §19 (review Q) |
| R-24 | Extension bars evaluated at bar close; 1 bar at a time; max 2 extensions | v2 §19.4 |
| R-25 | Default regime proxy: `XIU.TO` (rank 1), `^GSPTSE` (rank 2), `CL.FUT` (rank 3) | v2 §22.1 |
| R-26 | Setup state machine: WATCHING → TRIGGERED → ENTRY_FILLED/INVALIDATED/EXPIRED → EXITED | v2 implicit |
| R-27 | Plan immutability enforced at DB layer; corrections via audit table | v2 §17 |
| R-28 | RejectedTrigger outcome tracking fields | v2 §27.2 (review item I) |

---

## Items still requiring sign-off before Phase 1

These items have proposed resolutions in the addendum but the user should confirm or override:

| Question | Default proposed | Where to confirm |
|---|---|---|
| Walk-forward dataset source | Use existing `historical-replay.ts` data + fetch new data for test period | User approval |
| Number of paper-trading sessions before promotion | 20 sessions minimum | User approval |
| Live profile separation | Separate `LIVE.v2` profile (same params) | User approval |
| Strategy-version identifier string | `TSX_SHORT_DURATION_MOMENTUM.v2` | User approval |
| §20 "irrational" clause replacement | R-07 above | User approval |
| Gap-band definition | "3%-8% elevated, >8% excluded" (R-15) | User approval |
| VWAP Reclaim depth | "0.25 × ATR14" (R-03) | User approval |
| Compression definition | "8 bars, range ≤ 1.0 × ATR14" (R-05) | User approval |

If the user accepts all defaults above, Phase 1 can start with no further input needed.

---

## Items deferred (not blocking Phase 1)

- **Multi-account portfolio aggregation** — explicit non-goal (impl plan §8)
- **Sector classification / sector exposure tracker** — the v2 doc references §20's sector concentration but doesn't define sectors. Recommend deferring until after Phase 10 produces per-setup performance so we can identify actual correlation patterns empirically.
- **Real-time regime re-classification frequency** — R-25 says "every 30 min" by default; can be tuned during paper-trading.
- **Adaptive quality threshold (v1 §19)** — replaced by v2's regime-based threshold (R-10). v1's adaptive threshold is removed.
- **Profit protection (v1 §27)** — already partially exists in `trading-profile.ts`. Will be reviewed in Phase 1 to ensure alignment with §22.3.

---

## Phase 0 deliverables checklist

- [x] All 18 review items (A–R) resolved
- [x] All 8 user questions (§10) given defaults
- [x] Cross-references between addendum items and v2 sections
- [x] Cross-references to implementation plan phases
- [x] Exit criteria for Phase 0

**Status:** ✅ Ready for sign-off

---

## Recommended next action

Proceed to **Phase 1 — Schema, contracts, migrations**. This phase:

- Touches `trading-profile.ts` (adds Zod fields per R-21, R-15, R-20)
- Touches `pipeline-contracts.ts` (bumps versions per R-18)
- Creates Prisma migration (adds columns per R-21, R-27; new `RejectedTrigger` model per R-28)
- Adds `trading-profile-v2.test.ts` (locks in the new schema)
- Lands behind `STRATEGY_V2_ENABLED` feature flag (off by default — no behavior change until Phase 9 wires everything)

Phase 1 has **no dependency** on the user answers above — those affect later phases. Phase 1 can begin as soon as the user signs off on Phase 0.

---

**End of Phase 0 exit summary.**
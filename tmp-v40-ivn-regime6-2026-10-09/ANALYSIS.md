# IVN.TO October 9 — six-bar regime research draft

## Change

Created `apps/web/trading-profile/v40-research-regime-6bars-fixed-2r.json` as a DRAFT, unactivated successor. The only policy change from the fixed-2R v39 baseline is `scanners.regime.minBarsForClassification: 20 → 6`; profile identity/name/version metadata distinguish the experiment. A runtime comparison asserted that all other policy fields match.

Six five-minute candles mean **30 minutes**, not five minutes. The first replay classification moves from **11:10 to 10:00 Toronto**. EMA periods remain 20/50; their calculations are seeded from the shorter available session stream, not fully warmed with prior-session intraday history.

The score thresholds remain SUPPORTIVE 75 / NEUTRAL 80, intended elevated-gap minimum 80, ATR floor 0.35%, fixed 2R and existing risk limits. The earlier hypothetical score-60 change was not applied. Active profiles/defaults and historical experiment files remain unchanged.

## Controlled result

Used exactly the prior archived IVN dataset at `tmp-v2-ivn-replay-2026-10-09/IVN.TO.dataset.json`, with matching historical request parameters and no network fallback. Dataset SHA-256 is in `comparison.json`.

Both baseline and variant: 78 bars, 12 rejected observations, **zero filled trades**, no remaining pending entry, CAD 100,000 ending cash/equity, zero P&L/commissions. The identical summary hides changed intermediate decisions:

| Toronto observation | Six-bar result |
|---|---|
| 10:45 | SUPPORTIVE; score 63; ELEVATED_GAP_GATE_FAILED replaces missing regime history |
| 10:50 | Score 76; ENTRY_PENDING (see gate inconsistency below) |
| 10:55 | Next-open/slippage-adjusted R:R approximately **1.7273**, below required 2; no fill |
| 11:05 | Score 88; ENTRY_PENDING |
| 11:10 | Next-open/slippage-adjusted stop distance approximately **46.48 bps**, below required 50 bps; no fill |

At 11:10 the proposed entry is CAD 11.71585504, stop CAD 11.66140026 and target CAD 11.83720029. R:R clears 2, but the independently enforced minimum stop distance does not. No bracket was widened or target adjusted to force an entry.

## Newly exposed gate inconsistency

The SUPPORTIVE branch in `v2-runner.ts` checks the elevated-gap premium only inside the branch where the ordinary regime gate already failed. Consequently, score 76 passes the ordinary SUPPORTIVE minimum 75 and reaches ENTRY_PENDING even though an elevated gap is intended to require 80. IVN's opening gap is +3.0466%.

This is a real implementation inconsistency exposed by earlier readiness, not evidence that score 76 legitimately clears every intended strategy gate. It was **not repaired in this profile-only change**. The score-88 candidate clears both intended score thresholds, but still fails its next-open stop check. This experiment is not approval to activate the draft.

## Validation and scope

- New profile passed strict replay schema/identity validation.
- Controlled policy comparison verified only the requested readiness field differs beyond metadata.
- Replay and identity suites: **51 tests passed across two files**.
- `git diff --check`: passed.
- Artifacts: `profile.json`, `IVN.TO.result.json`, `comparison.json`.

No database access, profile activation, account orders, global-default changes or production-source changes. Existing research-vs-production structural/tick, data and execution limitations remain.

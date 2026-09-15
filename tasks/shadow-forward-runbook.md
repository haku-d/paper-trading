# Shadow-Forward Evidence Runbook

Use this runbook to collect real point-in-time evidence for `apps/web/trading-profile/v18.json` without relying on short Yahoo historical intraday backfill.

## Purpose

The rule engine is deterministic and rule-based. The strongest low-cost validation path is therefore:

1. Run shadow analysis during live market hours.
2. Persist the exact decision context as `TradingEngineAnalysis`.
3. After later bars arrive, evaluate what happened after each decision.
4. Use those forward outcomes to decide whether `v18.json` is too strict, too loose, or worth promoting to more paper-trading evidence.

This path does **not** place trades, activate profiles, or mutate live trading state.

## 1. Daily shadow collection

For each approved symbol in the `v18.json` evaluation universe, run the existing shadow analyzer during the TSX session.

Current one-symbol command shape:

```bash
pnpm --filter web exec tsx scripts/run-shadow-analysis.ts \
  <SYMBOL> \
  <USER_ID> \
  <ACCOUNT_ID> \
  <PROFILE_ID> \
  <PROFILE_VERSION_ID>
```

Example symbols from recent testing:

```text
ARG.TO,T.TO,KEL.TO,WCP.TO
```

Recommended cadence:

- Run during regular market hours only.
- Run on a fixed schedule, e.g. every 5 minutes or every completed decision bar.
- Keep the symbol universe fixed for a measurement period.
- Do not add/remove symbols after seeing outcomes unless starting a new measurement period.

Safety notes:

- Do **not** pass `--auto` unless intentionally testing autonomous paper entry behavior.
- Shadow analysis persists decisions for evidence, but it should not place live trades.
- Profile activation is separate from evidence evaluation and requires human approval.

## 2. Forward evaluation after bars arrive

After enough future bars are available, evaluate accumulated decisions:

```bash
pnpm --filter web exec tsx scripts/evaluate-shadow-forward.ts \
  --userId=<USER_ID> \
  --accountId=<ACCOUNT_ID> \
  --strategyVersion=rules-mvp-1 \
  --profileVersionId=<PROFILE_VERSION_ID> \
  --symbols=ARG.TO,T.TO,KEL.TO,WCP.TO \
  --from=YYYY-MM-DD \
  --to=YYYY-MM-DD \
  --horizons=1,2,3,6,12
```

For machine-readable output:

```bash
pnpm --filter web exec tsx scripts/evaluate-shadow-forward.ts \
  --userId=<USER_ID> \
  --accountId=<ACCOUNT_ID> \
  --strategyVersion=rules-mvp-1 \
  --profileVersionId=<PROFILE_VERSION_ID> \
  --json
```

Use `--quality=all` when diagnosing rejected decisions:

```bash
pnpm --filter web exec tsx scripts/evaluate-shadow-forward.ts \
  --userId=<USER_ID> \
  --strategyVersion=rules-mvp-1 \
  --quality=all \
  --horizons=1,3,6,12
```

## 3. Interpreting results

The report shows per-horizon summary rows:

- `evaluatedDecisions`: decisions with enough future bars for that horizon.
- `avgReturnPct`: average close-to-close return from hypothetical entry to horizon.
- `winRate`: fraction of evaluated decisions with positive forward return.
- `avgMae`: average maximum adverse excursion after hypothetical entry.
- `avgMfe`: average maximum favorable excursion after hypothetical entry.

Rows marked not ready mean evidence is incomplete:

- `NO_ENTRY_BAR`: no bar exists after the decision yet.
- `INSUFFICIENT_BARS`: entry exists but not enough future bars for the requested horizon.
- `INVALID_ENTRY_PRICE`: the hypothetical entry bar has an invalid close.

## 4. Minimum evidence before tuning

Treat results as exploratory until at least:

- 10 distinct live shadow sessions, and
- 30 quality-passed decisions, or
- enough rejected decisions to identify a dominant gate that prevents trading.

For promotion-level confidence, use stricter gates from `promotion.ts` and paper-trading evidence. Shadow-forward evidence is a screening layer, not automatic approval.

## 5. Profile tuning discipline

When tweaking `v18.json`:

1. Start from a clear hypothesis, e.g. “`minRewardRisk` is rejecting too many setups that later move favorably.”
2. Change a small related set of fields.
3. Collect new shadow decisions under the changed profile.
4. Compare against untouched `v18.json` over a separate future period.
5. Do not tune repeatedly against the same holdout period.

## Verification commands

```bash
pnpm --filter web test -- lib/trading-engine/__tests__/shadow-forward-evidence.test.ts
pnpm --filter web test -- lib/trading-engine/__tests__/shadow-forward-gatherer.test.ts
pnpm --filter web exec tsx scripts/evaluate-shadow-forward.ts --help
pnpm --filter web type-check
```

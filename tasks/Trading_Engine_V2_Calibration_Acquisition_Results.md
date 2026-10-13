# V2 calibration — exploratory acquisition results

## Outcome

The exploratory-development protocol was frozen before retrieval. All **194 logical requests returned HTTP200** and their outcomes were archived. The declared **96-symbol ×31-session** sample failed strict coverage: **zero full-sample eligible dates; no grid replay or ranking performed**.

This is **insufficient data coverage**, not an engine no-trade result. Do not report expectancy, profit factor, drawdown or a best profile from this acquisition.

## Frozen contract

- Protocol: `tmp-v2-calibration-development-protocol/protocol.json`.
- SHA256: `90be0dfb0cb52f4f94c61928ae55b6c5c2f67a91184a19a0f6847bc2284a802a`, supplied literally to the acquisition CLI and verified before parsing/referenced-file reads.
- Window:31 actual XTSE sessions, August24–October6; September7 excluded by exchange calendar.
- Universe: all96 names from the previously archived current Yahoo discovery list, with original universe hash and recorded as-of timestamp. No selection based on replay passes, returns or successful coverage. This is a selected/survivorship-biased exploratory sample, not historical point-in-time membership.
- All historical periods are exposed **development data**. No retrospective independent-validation/holdout claim. A prospective holdout requires exact dates/membership declaration after candidate freeze; no candidate has been frozen.
- Baseline: archived v39 fixed2R, SUPPORTIVE75/NEUTRAL80,20-bar regime,50bps minimum stop. The approved24-combination grid and5/10bps research costs remain declared but unevaluated.
- Whole scheduled window and whole sample required before a sweep. Missing names/dates cannot be silently dropped; failed coverage is not a zero-trade session.

## Acquisition and provenance

Added:

- `apps/web/lib/trading-engine/v2-calibration-acquisition.ts`: protocol/artifact hash binding, exact request bounds and grid/cost checks, exclusive archives, request-local malformed-payload handling, strict calendar coverage and source-drift guard.
- `apps/web/lib/trading-engine/v2-replay-data-contracts.ts`: pure profile/calendar/bar helpers separated from runner/journal imports. Day replay reexports the same helpers without decision changes.
- `apps/web/lib/market-data/yahoo-research-archive.ts`: research-only query1 transport with cancellable20s fetch/body lifetime, no retry/fallback, retained decoded raw HTTP body/selected headers and explicit normalization evidence.
- `apps/web/scripts/archive-v2-calibration-data.ts`:250ms inter-request pacing, independent protocol digest required,25s outer wait allowance, no scoring/replay/activation.

The production Yahoo adapter is unchanged. No new paid service, credential, dependency, database operation or production build was introduced.

Transport limits:4MiB body buffer,10000 candle rows,100 retained normalization messages plus total issue count. Oversized bodies retain a clearly marked64KiB prefix, observed byte count and size-limit failure; they cannot certify coverage or claim a full-body hash. Normal responses retain complete decoded text, not wire-level compressed bytes. Missing OHLCV is not filled with invented values; legitimate zero volume is preserved. Metadata is provider-supplied, not inferred CAD/venue.

Raw bodies are released from in-memory coverage records after exclusive file writes. Integrity hashes bind protocol/base profile/universe/costs, responses, candle timestamps, retrieval timestamps and coverage report. Source hashes are checked for drift at completion. They are **not a security signature or full installed-dependency snapshot**; `wx` protects against this writer overwriting prior artifacts, not against arbitrary later filesystem modification.

Core acquisition source copies are retained in `tmp-v2-calibration-development-protocol/source/`. The original frozen builder remains historical provenance: it used the older replay import path, which could initialize application singletons, but no DB query/mutation occurred. Do not rerun it as a certified pure acquisition entry point or silently rewrite its recorded bytes. The actual retrieval CLI imports the new pure helpers, with import-trap tests.

## Actual coverage

Archive: `tmp-v2-calibration-development-data/`.

| Measure | Result |
|---|---:|
| Logical requests archived |194/194 |
| HTTP200 responses |194 |
| Thrown/provider HTTP failures |0 |
| Response-shape validation failures |59 |
| Archived5m candle rows |230744 |
| Archived1d candle rows |12775 |
| Intraday rows containing null values |9138 |
| Complete symbol/date rows under frozen policy |1116/2976 |
| Complete benchmark dates |31/31 |
| Full-sample portfolio eligible dates |0/31 |
| Source drift detected |No |
| Sweep allowed |No |

All59 shape failures are5m streams with missing/null candle fields. The9138 null rows fall inside regular-session hours, not extra after-hours candles. For example, AP-UN has10 nullOHLCV rows over the window; its first is August24 at13:45UTC. AQN has4. The raw payloads preserve this evidence rather than skipping these rows as the production adapter would.

**Conservative full-stream caveat:** the frozen coverage implementation rejects a stream containing invalid raw candles across its requested window, so even a small number of null rows makes every date for that symbol ineligible. The1116/2976 metric is the result of that declared policy, **not proof that every rejected symbol/date contains a local gap**. Thirty-six symbols pass the entire window, but selecting exactly those36 now would be post-acquisition availability selection and would require a separately labelled amended experiment, not a silent universe shrink.

HSTR additionally lacks required contiguous5m session bars and sufficient prior daily history. Daily-history validity includes the immediately preceding required XTSE dates, not just enough older bars. Benchmark XIU coverage is complete; this failure is not benchmark regime unavailability.

`manifest.json` has status `COMPLETE` because all request outcomes/report files were archived. Its separate flags are `fullWindowComplete:false`, `sweepAllowed:false`, `coverageStatus:INSUFFICIENT_COVERAGE`. Completion/HTTP200 does not mean usable calibration data.

Integrity anchors:

- Archive manifest SHA256: `dd55519f6de93c4b16ef6104d38348a074eb049e6ae33a77d312ea409362be2f`.
- Coverage SHA256: `c574cefac2006a2221483be359b8db9fab802c8fd1f98cd715355f0113eb1572`.
- All200 files referenced by the manifest were independently rehashed and matched.

## Validation

Executed from `apps/web`:

```sh
pnpm exec vitest run lib/trading-engine/__tests__/v2-calibration-acquisition.test.ts lib/market-data/__tests__/yahoo-research-archive.test.ts lib/trading-engine/__tests__/v2-shared-account-replay.test.ts lib/trading-engine/__tests__/v2-chart-signal-day-replay.test.ts lib/trading-engine/__tests__/v2-entry-gap-gates.test.ts lib/trading-engine/__tests__/v2-replay-bracket.test.ts
pnpm exec tsx scripts/archive-v2-calibration-data.ts --protocol=../../tmp-v2-calibration-development-protocol/protocol.json --protocol-sha256=90be0dfb0cb52f4f94c61928ae55b6c5c2f67a91184a19a0f6847bc2284a802a --output=../../tmp-v2-calibration-development-data
```

**238 tests passed across6 suites:**50 acquisition,26 research transport,61 shared-account,51 day replay,35 gap gates,15 brackets. CLI help/invalid-digest paths tested. Acquisition exited **2**, its intentional insufficient-coverage status, after archiving all outcomes. No ranking was invoked.

Adversarial review led to fixes for application import leakage, stale daily history, malformed-response isolation, protocol identity/policy enforcement, raw transport evidence, cancellation and memory bounds. No cross-model external invocation was authorized or performed. Known unrelated legacy suite failures remain documented in Slice1; this is not full-suite/production-parity certification. Editor initially reported the newly created pure module as unresolved in the acquisition file while runtime tests resolved it; pure-module and CLI diagnostics were clean. Do not treat that editor result as a passed full-project typecheck.

## Next recommendation

Do not lower gates or fabricate null candles to repair coverage. Do not select the36 complete symbols and relabel them as the original universe.

A defensible next exploratory increment is to predeclare a **liquidity-ranked development sample using only prior daily observations before August24**, within the already disclosed96-name selected universe, before inspecting that new sample's replay outcomes. Reuse the archived inputs without refetch, explicitly record the new selection policy and retain coverage failures. It is still selection-biased retrospective development, not independent validation. Alternatively, obtain a higher-quality historical provider/export; paid services/keys require separate approval.

The grid and prospective holdout remain pending. No active-profile change is supported by this acquisition.

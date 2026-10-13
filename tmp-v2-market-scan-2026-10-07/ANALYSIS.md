# Broader TSX discovery scan — historical October 7, 2026

## Question and answer

Does a broader symbol sample produce any entry that passes the unchanged v2 fixed-2R research replay gates on October 7?

**No accepted entry was found among 78 successfully evaluated symbols.** Eighteen additional requested symbols had incomplete provider histories and could not be evaluated. This does not establish that no symbol in the entire TSX market qualified.

Two candidates passed strategy selection but failed later quality/mandate gates: FF.TO on price, SCZ.TO on ADV liquidity. Neither passed the full entry pipeline.

## Universe provenance and limitations

Fetched Yahoo's current `most_actives_ca` and `day_gainers_ca` discovery lists, requesting 100 rows from each. Both requests succeeded. Deduplicating `.TO`, EQUITY rows with Toronto exchange metadata yielded **96 symbols**. Current prices were not used to exclude symbols before historical replay.

This is a **current discovery sample applied to historical data**, not a point-in-time October 7 security master or exhaustive TSX listing universe. Survivor/current-activity selection bias exists. Yahoo EQUITY classification is not proof of common-share eligibility; trust units can appear. Missing historical spreads/corporate actions and other simulator assumptions remain unchanged. Current gainers were not represented as October 7 gainers.

Universe responses and acquisition timestamp: `universe.json`.

## Policy and safety

- Unactivated `v39-research-fixed-2r` profile, archived as `profile.json` with SHA-256 in the manifest.
- Fixed 2R baseline, 0.35% ATR floor, CAD 1–50 price mandate, ADV20 minimum 300,000 shares and median-dollar-volume minimum CAD 2 million.
- Independent CAD 100,000 simulated balance for each symbol. No combined portfolio simulation.
- Only the existing real replay implementation was called; no mocked signal detector or gate override.
- Shared XIU.TO benchmark/history fetched once. Per-symbol intraday and prior daily responses archived before replay. Complete 78-bar session required; gaps are not filled synthetically.
- No application database/cache access, profile activation, journal/order creation or threshold changes.

## Coverage

| Measurement | Result |
|---|---:|
| Discovered/requested symbols | 96 |
| Successfully evaluated | 78 |
| Incomplete-data failures | 18 |
| Completed candles evaluated | 6,084 |
| Rejected candidate observations | 1,006 |
| Accepted entry observations | 0 |
| Simulated trades | 0 |

Manifest status: `COMPLETED_WITH_FAILURES`. All failures are incomplete historical five-minute sessions, not entry-gate rejections. Exact symbols/errors and bar counts are in `manifest.json`; archived data is retained for follow-up. Failed symbols: CVO, CVVY, DIAM, DND, FTG, GENM, GLO, GRGD, HR-UN, HSTR, KNT, NG, RBA, S, SLVR, TLG, TLRY and TSK (all `.TO`).

## First recorded blockers

Each rejected observation contributes once to this partition; other overlapping failures are retained in the full timelines.

| First blocker | Count |
|---|---:|
| SCORE_INELIGIBLE | 690 |
| PLAN_INPUT_UNAVAILABLE | 199 |
| REGIME_HOSTILE_NO_ENTRY | 54 |
| REGIME_HISTORY_INSUFFICIENT | 48 |
| ELEVATED_GAP_GATE_FAILED | 7 |
| REGIME_GATE_FAILED | 6 |
| PRICE_OUTSIDE_MANDATE | 1 |
| LIQUIDITY_BELOW_ADV | 1 |
| Total | 1,006 |

Every one of the 690 SCORE_INELIGIBLE observations has measured ATR percentage points below the preserved 0.35% floor. Of the ATR-eligible observations, most were HOSTILE or still regime-unready; other failures include neutral score/gap gates and quality checks. Do not interpret unevaluated downstream gates as passes.

## Closest candidates

Times are Toronto observation times (completed candle close).

| Symbol | Time | Score | Regime | ATR | Later blocker |
|---|---|---:|---|---:|---|
| FF.TO | 13:35 | 98 | NEUTRAL | 0.9694% | Price approximately CAD 0.70, below CAD 1 mandate |
| SCZ.TO | 13:10 | 88 | NEUTRAL | 0.3557% | ADV20 174,465 shares, below required 300,000 |

SCZ's median daily dollar volume is approximately CAD 2,029,197, above its CAD 2 million floor. Its regime gate is PASS and bracket achieved R:R approximately 2.00000007 against required 2. The blocker is specifically ADV, not missing volatility or an artificial R:R failure. These remain **research-simulator candidates**, not approvals from a configured account's reservation/lifecycle engine.

## Reproduction and follow-up

The executed research driver is retained as `scan.ts`, invoked from `apps/web` with:

```sh
pnpm exec tsx ../../tmp-v2-market-scan-2026-10-07/scan.ts
```

This artifact writes exclusively and must not be rerun into the same completed directory; use a new output location and explicitly archived universe for another experiment. `manifest.json` checkpoints each symbol and distinguishes failed coverage from successful zero-trade runs. The run completed without a timeout; all 96 symbols have terminal statuses.

This scan does not verify account-backed production structural planning, portfolio capacity or tick-policy parity. It answers the broader historical **research replay** eligibility question for this sampled universe. No production source was changed.

Useful next steps: obtain a genuine point-in-time October 7 TSX universe or a broader independently sourced listing; repair/retrieve the 18 incomplete histories; or evaluate multiple sessions with the same immutable policy. Do not loosen price, ADV, ATR or hostile-market gates merely to manufacture a pass.

# PAE historical detector and signal replay

This read-only CLI normalizes a declared historical OHLCV dataset, audits coverage and replays IMMEDIATE/DELAYED pressure/base detection plus independent PAE-R/PAE-B candle signals. **It is not a profitability backtest and cannot enable trading.** There are no network, database or broker calls.

## Run

From `apps/web`:

```sh
# Included SYNTHETIC example: a qualified base, but only 12 of 78 session bars.
pnpm exec tsx scripts/replay-pae-history.ts --input=docs/pae-history.example.json --json

# A causal snapshot: use only bars available at the stated timestamp.
pnpm exec tsx scripts/replay-pae-history.ts --input=docs/pae-history.example.json --mode=BOTH --as-of=2026-03-09T14:00:00Z

pnpm exec tsx scripts/replay-pae-history.ts --help
```

For real data, replace the input argument with an actual dataset file. Ordinary absolute and relative filesystem paths are supported. UNC/device/URL paths, alternate data streams, DOS device names, symlinks and junctions are refused before following them. Operators must ensure the underlying drive/filesystem is local; remote drive mounts are not detected. Do not concurrently replace input path components. The reader is not a filesystem authorization boundary.

Input is a regular, strictly valid UTF-8 JSON file <= 32 MiB. BOM is preserved, not silently stripped; JSON with a leading BOM is rejected. Bounded reads also stop a growing file beyond the cap. stdout is one JSON document (also the default without `--json`). stderr contains concise errors, not input data or stacks. Exit codes: 0 replay/help, 1 arguments, 2 read/schema/runtime failure. Exit 0 does NOT mean the dataset or strategy is approved; inspect warnings/audits.

## Dataset schema: `pae-history.v1`

See `pae-history.example.json` for a complete input. All times are numeric UTC Unix **seconds**, not milliseconds. Objects reject unknown fields.

Top-level fields:
- `schemaVersion`: exactly `pae-history.v1`.
- `source`: required provenance declarations below.
- `sessions`: 1–5,000 symbol/session records; at most 1,000 bars each. Duplicate symbol/session identities are rejected.

Source:
- `name`: nonempty provider/dataset description.
- `timestampConvention`: `START` or `END`. START receives exactly one 300-second conversion; receipts are never shifted just because labels change.
- `auctionPolicy`: `EXCLUDED` or `UNKNOWN`. UNKNOWN permits provisional pattern visualization with an explicit assumed-continuous-bars warning; it does not establish continuous-session correctness.
- `receiptPolicy`: `RECORDED` or `RECONSTRUCTED`.
- `reconstructionDelaySeconds`: required only for RECONSTRUCTED, 0–3,600 seconds. Receipt = normalized bar end + delay. This declared delay is not measured evidence.
- Optional `calendarEvidence`, `auctionEvidence`, `receiptEvidence`: descriptions/references, NOT proof of verification or instructions to execute.

Each record has:
- `session`: `symbol`, Toronto `sessionDate` (`YYYY-MM-DD`), `openTime`, `closeTime`, `openingPrice` from the first continuous-session trade. Supply authoritative historical exchange bounds; the adapter does not invent holidays/early closes from generic bar dates. Open must be 09:30 Toronto; close same date, later and aligned to five-minute bars.
- `bars`: rows in original publication order, with `time`, `open`, `high`, `low`, `close`, `volume`, optional `quality`, and conditional `receivedTime`.
- Optional entry-level `priorSessionDates` (a sibling of `session` and `bars`): exactly 20 distinct, strictly ascending real `YYYY-MM-DD` dates before this session. These MUST be the preceding trading sessions from an audited exchange calendar, not the last 20 dates with available bars. Include same-symbol reference records for those dates in `sessions`. The software validates the declaration shape, not its calendar authenticity. Omission remains backward-compatible but leaves B volume confirmation unavailable; R does not require it.
- RECORDED requires `receivedTime` on every row and forbids a reconstruction delay. RECONSTRUCTED requires the delay and forbids row receipts; existing receipts must never be discarded silently.
- `quality`: `CONTINUOUS`, `AUCTION_CONTAMINATED`, `SYNTHETIC` or `HALTED`. Explicit quality is preserved. Omitted quality defaults to CONTINUOUS under the source declaration/assumption; source warnings remain. The included generated example illustrates continuous bars but is not real provider evidence.

Structural invalidity, nonfinite numbers, timestamp overflow after conversion, conflicting policies and bad session metadata reject the file. Finite bad OHLCV is retained for an audit rejection, not repaired. No sorting, deduplication, interpolation, bar compression, corporate-action adjustment or universe selection is performed.

## Report and audit semantics

- `datasetSha256` hashes the exact accepted UTF-8 input text, including whitespace. Fatal decoding ensures malformed bytes cannot collapse to replacement-character hash collisions.
- `specVersion`, `configuration` and explicit per-session `asOf` make replay deterministic. Default asOf is max(session close + 1 second, latest receipt); an override applies equally to both modes.
- `source`/`warnings` preserve provenance declarations and caveats. They are unverified, even if all evidence fields are populated.
- Per-session `results` retain pressure events, candidate rejection reasons and frozen bases from the shared detector. `startTime` is the end label of the first constituent base bar, not the interval open.
- Detector, baseline signals and all research controls replay evidence by causal availability `max(end + 1, receipt)`, preserving original publication order on equal availability. They do not sort by candle end to repair gaps. A late prerequisite cannot rewrite an already-established cancellation. Signal/random-offset cursors follow the same causal stream.
- Shared bar validation compares causal availability. A predecessor arriving during its successor's processing delay can be usable first, despite inverted raw receipts. The raw adapter still reports receipt-order defects; valid detector behavior does not remove an audit finding or establish promotion eligibility.
- Audit covers ALL observable rows, including corruption after the detector has terminated. An audit finding cannot retroactively rebase or overwrite an earlier detector decision.
- `missingEndTimes` identifies every expected completed five-minute bar through the asOf horizon. Ended-but-unpublished bars count as missing for coverage. Future unavailable rows do not enter the asOf audit; whole-file structural parsing still occurs first.
- `completeThroughAsOf` means no issues in coverage up to the horizon. `fullSessionObserved` additionally requires complete session-close coverage. A complete early prefix is not a complete day.
- Issues include bad prices/volumes, quality, timestamps, duplicates, reordered rows, gaps, outside-session/misaligned bars and opening-price disagreement. Row indices refer to original input positions.
- Mode funnels count sessions, pressure events, qualified bases, candidate windows, candidate rejection reasons plus cancellations, and pending outcomes. Adapter audit issues are separate, not counted as additional detector trades or failures.
- `delayedOnlyQualified` appears only for BOTH and compares the same sessions. It is not evidence of better expectancy.
- `signals[mode].range` and `.breakout` are independent read-only results. `signalAggregates[mode]` counts selected, invalidated, cancelled, pending, no-signal and base-unavailable variants separately. Existing base `results` and `aggregates` are preserved; selected candle signals are NOT executable trades.
- Signal evaluation uses only the next six contiguous completed bars after the frozen base. An observed session close ends the window early; a base completing at close has no subsequent signals. Missing trailing observations remain pending, not a fabricated no-signal result.
- A completed close below the base low invalidates pending variants BEFORE candle evaluation. Equality and an intrabar undercut that recovers are allowed. A first selected variant is immutable; its sibling may continue searching, but neither rebases or substitutes a later signal. The entry-planning slice will decide admission of the first selected setup; rejection must not restart the search.
- PAE-R uses inclusive 25% support-test and 40% recovery thresholds. PAE-B uses a strict 0.05% breakout buffer, inclusive 75% close location and volume >= 1.5 times the mean of ALL 20 declared same-clock slots.
- B compares Toronto end-label clock slots across DST, checks each required reference at the signal decision timestamp (not final replay asOf), and never replaces a missing day with older data. Missing, duplicate, invalid, contaminated or still-unpublished slot data is explicitly unavailable.
- `volumeBaseline.meanVolumeExact` preserves the decimal value used for selection; `meanVolume` is numeric reporting only. Future unpublished corrections cannot rewrite an earlier selected signal. The optional calendar and exact baseline diagnostics are retained on each B evaluation.
- A selected signal includes an unrounded strategy `entryCeiling`, not a quote-aware order price, stop/target, quantity, net reward/risk calculation or risk approval. The original 12-bar synthetic example ends at base completion and therefore leaves both signal variants waiting.

Every report has `status: PROVISIONAL_DETECTOR_REPLAY`, `promotionEligible: false` and `manualAuditCompleted: false`. No trades, P&L, win rate, fill realism or validated edge are implied.

## Real-data QA checklist (still required)

1. Obtain continuous-session intraday history with declared identifier, price/volume adjustments, timestamp labeling, receipt/publication semantics and exchange coverage.
2. Verify the calendar and first continuous trade against an authoritative source. Audit DST, auction treatment, early closes, halts and missing data.
3. Run the CLI on full sessions and review every warning, coverage deficit and invalid row. Do not drop failures to improve chart resemblance.
4. Select and document at least 50 randomly sampled real symbol-sessions, including losers and detector rejections. Compare pressure/base timestamps, all candidate windows and rejection reasons with raw provider data. Record selection seed/procedure and reviewer findings externally; this CLI does not mark an audit complete.
5. Publish audited source/eligibility/corporate-action documentation before using labels as research evidence. The Yahoo chart loader is not silently certified by this adapter.

Independent R/B candle detection, quote-aware fee-configurable entry planning, read-only IOC/partial-fill execution, shared-account portfolio replay and all three research-control selectors are implemented. Fees remain explicit and may be zero. Data QA, chronological performance evidence and live promotion remain unfulfilled gates. See `pae-strategy-verification.md` for the real-data audit workflow and required next inputs.

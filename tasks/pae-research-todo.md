# PAE Research Replay TODO

- [x] Build and test pure PAE detector for four v1.2 variants.
- [x] Integrate detector into point-in-time day replay as a research report, preserving current rules strategy.
- [x] Add comparable costs/metrics reporting and explicit OHLC-only evidence labels.
- [x] Run a one-session smoke replay for K.TO and BB.TO; both were compared on 2026-10-13.
- [x] Confirm no production autonomous entry behavior changed.

## Follow-up before interpreting profitability

- [ ] Run an adequately sized PAE-eligible universe and multi-month range on point-in-time data; the current smoke run is only one session and two symbols.
- [ ] Replace OHLC-open quote proxy with timestamped quotes/trades, eligible historical ticks, verified fees, latency, and broker execution semantics before treating results as PAE v1.2 evidence.
- [ ] Implement combined capital-constrained portfolio arbitration; current PAE variants are independent event studies, not a shared portfolio simulation.

## Smoke replay finding

On 2026-10-13, the existing rules replay produced zero trades for K.TO and BB.TO. Both passed the implemented prior-close/ADV universe gates, but Yahoo's first 5-minute session bar had zero volume, so all four PAE variants were correctly marked ineligible under the v1.2 no-zero-volume data rule. No PAE P&L comparison was possible; obtain a feed that distinguishes opening-auction and continuous-session data before proceeding.

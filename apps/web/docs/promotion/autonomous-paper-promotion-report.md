# Autonomous Paper Promotion Report

Generated at: 2026-09-09T22:48:35.295Z
Profile version: ea9a2ea9-e117-4c40-b8be-43a17e92f917
Strategy version: rules-mvp-1
Outcome: BLOCKED

## Gate Results

| Gate | Passed | Measured | Required |
|---|---:|---:|---:|
| PROMOTION_REPLAY_GATE_MISSING | no | false | true |
| PROMOTION_LIVE_SHADOW_SESSIONS_INSUFFICIENT | no | 2 | 10 |
| PROMOTION_PAPER_ADVISORY_GATE_MISSING | no | false | true |
| PROMOTION_AUTONOMOUS_PAPER_APPROVAL_MISSING | no | false | true |
| PROMOTION_PAPER_SESSIONS_INSUFFICIENT | no | 2 | 30 |
| PROMOTION_CLOSED_PAPER_TRADES_INSUFFICIENT | no | 27 | 100 |
| PROMOTION_EXPECTANCY_NON_POSITIVE | no | 0.0000 | > 0 after costs |
| PROMOTION_PROFIT_FACTOR_TOO_LOW | no | 0.0000 | > 1.2 |
| PROMOTION_DRAWDOWN_OUTSIDE_POLICY | yes | 0 | <= 5 |
| PROMOTION_UNRESOLVED_INCIDENTS_PRESENT | yes | 0 | 0 |
| PROMOTION_HUMAN_SIGNATURE_MISSING | yes | Admin | human signature |

## Evidence

- Replay gate passed: false
- Live-shadow sessions: 2
- Paper-advisory gate passed: false
- Autonomous-paper approved: false
- Paper sessions: 2
- Closed paper trades: 27
- Out-of-sample expectancy: 0.0000
- Profit factor: 0.0000
- Max drawdown %: 0
- Max drawdown policy %: 5
- Unresolved incidents: 0
- Evidence URI: not supplied

## Human Approval

Signed by: Admin
Signed at: 2026-09-09T22:48:23.659Z

## Safety Note

Autonomous live trading remains explicitly deferred. This report only gates autonomous paper promotion unless a separate live-trading promotion process is implemented and approved.

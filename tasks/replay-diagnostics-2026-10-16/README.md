# TSX Momentum Replay Diagnostic — 2026-10-16

Profile: `ROSS_CAMERON_TSX_MOMENTUM`  
Balance: CAD 100,000  
Universe: user-provided gainers with `.TO` suffix; `LMN.V` excluded.

## Replay summary

| Symbol | Bars | Trades | Verdict | Realized P&L | Ending equity |
|---|---:|---:|---|---:|---:|
| PPL.TO | 78 | 0 | INCONCLUSIVE_SAMPLE | $0.0000 | $100000.0000 |
| KEY.TO | 78 | 0 | INCONCLUSIVE_SAMPLE | $0.0000 | $100000.0000 |
| VET.TO | 78 | 0 | INCONCLUSIVE_SAMPLE | $0.0000 | $100000.0000 |
| SCR.TO | 78 | 0 | INCONCLUSIVE_SAMPLE | $0.0000 | $100000.0000 |
| SDE.TO | 77 | 0 | INCONCLUSIVE_SAMPLE | $0.0000 | $100000.0000 |
| PSK.TO | 77 | 0 | INCONCLUSIVE_SAMPLE | $0.0000 | $100000.0000 |
| OVV.TO | 76 | 0 | INCONCLUSIVE_SAMPLE | $0.0000 | $100000.0000 |
| PPTA.TO | 77 | 0 | INCONCLUSIVE_SAMPLE | $0.0000 | $100000.0000 |
| IPCO.TO | 65 | 0 | INCONCLUSIVE_SAMPLE | $0.0000 | $100000.0000 |
| PWF-PS.TO | 4 | 0 | INCONCLUSIVE_SAMPLE | $0.0000 | $100000.0000 |
| SLF-PD.TO | 5 | 0 | INCONCLUSIVE_SAMPLE | $0.0000 | $100000.0000 |
| SLF-PC.TO | 5 | 0 | INCONCLUSIVE_SAMPLE | $0.0000 | $100000.0000 |
| CNO.TO | — | — | DATA FETCH FAILED | — | — |

12 replay timelines, including full reasons and evidence, are in [`report.json`](./report.json). Raw per-symbol JSON files are retained alongside it.

CNO.TO fetch error:
```text
Chart-signal replay failed: HTTP 404 from https://query1.finance.yahoo.com/v8/finance/chart/CNO.TO?interval=5m&period1=1789689600&period2=1792195200&includePrePost=true
undefined
C:\Users\johnn\Workspace\github\paper-trading\apps\web:
 ERR_PNPM_RECURSIVE_EXEC_FIRST_FAIL  Command "tsx" not found
```

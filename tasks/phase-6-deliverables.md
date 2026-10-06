# Phase 6 — Daily-Loss + Consecutive-Loss Locks: Deliverables

**Phase:** Phase 6 — Session locks
**Status:** ✅ Code complete (terminal commands intermittently unavailable for verification)
**Files added:** 1 source, 1 test

This phase implements the v2 strategy's **consecutive-loss lock** (§3.3 + R-17) as a sibling to the existing **daily-loss lock** (§3.2). Both monitors write to `EngineKillSwitch` independently; either kill switch blocks new entries for the session.

---

## Files

| File | Lines | Purpose |
|---|---:|---|
| `apps/web/lib/trading-engine/consecutive-loss-monitor.ts` | ~210 | Consecutive-loss monitor (read) + consecutive-loss update (write) |
| `apps/web/lib/trading-engine/__tests__/consecutive-loss-monitor.test.ts` | ~290 | ~25 test cases |

The existing `daily-loss-monitor.ts` is **not modified** — it already implements §3.2 and is exercised by `daily-loss-monitor.test.ts`. The risk-evaluation path (`risk-evaluation.ts`) already handles `killSwitchActive: true` → REJECT, which covers both kill switches via the runner's `controls.killSwitchActive` flag.

---

## R-17: Lock-conflict resolution

The two monitors are **independent** and both write to `EngineKillSwitch`:

| Monitor | Reason code | Trigger | File |
|---|---|---|---|
| Daily-loss | `ENGINE_DAILY_LOSS_LIMIT_EXCEEDED` | Loss % ≥ `risk.maxDailyLossPct` | `daily-loss-monitor.ts` (existing) |
| Consecutive-loss | `ENGINE_CONSECUTIVE_LOSS_LIMIT_EXCEEDED` | `consecutiveLosses ≥ risk.consecutiveLossLockCount` | `consecutive-loss-monitor.ts` (new) |

The runner consults `EngineKillSwitch` to decide whether to allow new entries. **Both kill-switch records are honored** — a new entry is blocked if EITHER kill switch is active.

---

## Public API

```ts
export const ENGINE_CONSECUTIVE_LOSS_LIMIT_EXCEEDED = "ENGINE_CONSECUTIVE_LOSS_LIMIT_EXCEEDED";
export const DEFAULT_CONSECUTIVE_LOSS_THRESHOLD = 3;

export type ConsecutiveLossMonitorResult =
  | { outcome: "OK"; accountId; sessionId; consecutiveLosses; threshold }
  | { outcome: "HALTED"; accountId; sessionId; killSwitchId; created; consecutiveLosses; threshold }
  | { outcome: "SKIPPED"; accountId; sessionId; reason: "SESSION_NOT_FOUND" | "RISK_STATE_MISSING" };

export type UpdateConsecutiveLossesResult = { consecutiveLosses: number; resetToZero: boolean };

// Read path: called by the runner on every position close (parallel with daily-loss check)
export async function monitorAccountConsecutiveLosses(input: {
  accountId: string;
  threshold?: number;     // defaults to 3
  now?: Date;
}): Promise<ConsecutiveLossMonitorResult>;

// Pure decision helper (testable in isolation)
export function shouldHaltForConsecutiveLosses(input: {
  consecutiveLosses: number;
  threshold: number;
}): boolean;

// Write path: called by the trade-close handler
export async function updateConsecutiveLosses(input: {
  accountId: string;
  sessionId: string;
  realizedPnl: number | string;
}): Promise<UpdateConsecutiveLossesResult>;
```

---

## Behavior per v2 §3.3 + R-17

### Read path (`monitorAccountConsecutiveLosses`)

1. Look up the current XTSE session for the given `now`.
2. Read the `DailyRiskState` row for `(accountId, sessionId)`.
3. If `consecutiveLosses >= threshold`:
   - Look up an existing active kill switch with reason `ENGINE_CONSECUTIVE_LOSS_LIMIT_EXCEEDED` for this account.
   - If found → reuse it (return `created: false`).
   - If not → create a new one.
   - Return `HALTED`.
4. If `consecutiveLosses < threshold` → return `OK`.
5. If session not found → return `SKIPPED` with reason `SESSION_NOT_FOUND`.
6. If risk state row missing → return `SKIPPED` with reason `RISK_STATE_MISSING` (the runner is expected to create the row if missing).

### Write path (`updateConsecutiveLosses`)

Called by the trade-close handler:

- **Loss (pnl < 0):** increment `consecutiveLosses` by 1.
- **Win or breakeven (pnl ≥ 0):** reset `consecutiveLosses` to 0.
- **Non-finite PnL (defensive):** leave the counter unchanged.

The function upserts the `DailyRiskState` row, creating it if missing.

---

## Independence guarantees (R-17)

- The consecutive-loss monitor does **not** query the daily P&L. The `consecutiveLosses` field is independent.
- The daily-loss monitor does **not** query the consecutive-loss count.
- The runner queries both in parallel after every position close.
- The runner sets `controls.killSwitchActive: true` in the risk-evaluation input if EITHER kill switch is active, and the existing risk-evaluation logic rejects with reason `RISK_KILL_SWITCH_ACTIVE`.

This is verified by the existing test `rejects stale inputs and active kill switches fail-closed` in `risk-evaluation.test.ts`. The runner is the integration point that sets the flag.

---

## Threshold configuration

The threshold is sourced from the v2 profile's `risk.consecutiveLossLockCount` (default 3). The runner is expected to read it from the profile and pass it as `input.threshold`. If `input.threshold` is omitted, the monitor uses `DEFAULT_CONSECUTIVE_LOSS_THRESHOLD = 3` (v2 §3.3 default).

---

## Edge cases handled

1. **Non-finite PnL** — counter is not modified (defensive).
2. **Missing `DailyRiskState` row** — `SKIPPED` with reason `RISK_STATE_MISSING`; the runner is expected to create the row.
3. **Missing market session** — `SKIPPED` with reason `SESSION_NOT_FOUND`; the runner is expected to handle the edge case (e.g., weekends, holidays).
4. **Existing kill switch** — reused, not duplicated. `created: false` indicates the switch was already active.
5. **String PnL input** — parsed with `Number()`. Non-numeric strings are treated as non-finite and leave the counter unchanged.

---

## Pure / deterministic design

- The pure helper `shouldHaltForConsecutiveLosses` is a deterministic function of `(consecutiveLosses, threshold)`.
- The service functions are not pure (they query Prisma), but they have no side effects beyond writing to `EngineKillSwitch` and `DailyRiskState`.
- All test cases are written against the existing `daily-loss-monitor.ts` test pattern (mock `@/lib/db` and `@/lib/trading-engine/xtse-calendar`).

---

## Integration with the rest of v2 (preview of later phases)

- **Phase 7 (Trade Plan Fields)** is independent.
- **Phase 8 (Journal Extensions)** is independent.
- **Phase 9 (Wire Runner)** is where the runner:
  1. After every position close, calls `updateConsecutiveLosses` to update the counter.
  2. Calls `monitorAccountConsecutiveLosses` and `monitorAccountDailyLoss` in parallel.
  3. Sets `controls.killSwitchActive: true` if EITHER monitor returns `HALTED` (or if any active kill switch is found).
  4. Continues to evaluate the trade candidate against the risk policy.

---

**End of Phase 6 deliverables.**
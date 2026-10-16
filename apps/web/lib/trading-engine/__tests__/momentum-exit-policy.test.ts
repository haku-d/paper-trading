import { describe, expect, it } from "vitest";
import { evaluateMomentumExit } from "@/lib/trading-engine/momentum-exit-policy";

const base = {
  entryPrice: "10.00",
  initialStopPrice: "9.50",
  currentStopPrice: "9.50",
  bidPrice: "10.00",
  bidPrice60SecondsAgo: "10.50",
};

describe("evaluateMomentumExit", () => {
  it("moves the stop to +0.5R when the bid reaches +1.5R", () => {
    expect(evaluateMomentumExit({ ...base, bidPrice: "10.75" })).toEqual({
      action: "MOVE_STOP",
      stopPrice: "10.2500",
      reason: "profit_lock",
    });
  });

  it("sells a spike when price is at least +1R and rises +0.75R within 60 seconds", () => {
    expect(evaluateMomentumExit({
      ...base,
      bidPrice: "10.50",
      bidPrice60SecondsAgo: "10.125",
    })).toEqual({ action: "EXIT", reason: "spike_sell" });
  });

  it("does not move the stop downward or emit another lock action after the lock is set", () => {
    expect(evaluateMomentumExit({
      ...base,
      currentStopPrice: "10.25",
      bidPrice: "10.75",
      bidPrice60SecondsAgo: "10.75",
    })).toEqual({ action: "HOLD" });
  });

  it("holds when planned risk is invalid", () => {
    expect(evaluateMomentumExit({ ...base, initialStopPrice: "10.00" })).toEqual({ action: "HOLD" });
  });
});

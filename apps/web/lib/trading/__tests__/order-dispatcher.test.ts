import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({
  prisma: {
    order: { findMany: vi.fn() },
  },
}));

vi.mock("@/lib/trading/fill-engine", () => ({
  fillEngine: { processNewOrder: vi.fn() },
}));

vi.mock("@/lib/trading/live-order-engine", () => ({
  liveOrderEngine: { processNewOrder: vi.fn() },
}));

import { prisma } from "@/lib/db";
import { fillEngine } from "@/lib/trading/fill-engine";
import { liveOrderEngine } from "@/lib/trading/live-order-engine";
import { OrderDispatcher } from "@/lib/trading/order-dispatcher";

const prismaMock = prisma as unknown as {
  order: { findMany: ReturnType<typeof vi.fn> };
};
const fillEngineMock = fillEngine as unknown as {
  processNewOrder: ReturnType<typeof vi.fn>;
};
const liveOrderEngineMock = liveOrderEngine as unknown as {
  processNewOrder: ReturnType<typeof vi.fn>;
};

describe("OrderDispatcher", () => {
  let dispatcher: OrderDispatcher;

  beforeEach(() => {
    vi.clearAllMocks();
    dispatcher = new OrderDispatcher();
  });

  it("loads persisted PENDING_NEW orders oldest-first for active sandbox and live accounts", async () => {
    prismaMock.order.findMany.mockResolvedValue([]);

    await dispatcher.processPendingNewOrders({ limit: 25 });

    expect(prismaMock.order.findMany).toHaveBeenCalledWith({
      where: {
        status: "PENDING_NEW",
        account: { active: true, mode: { in: ["SANDBOX", "LIVE"] } },
      },
      include: { account: true },
      orderBy: { submittedAt: "asc" },
      take: 25,
    });
  });

  it("can restrict pending dispatch to the selected account profile", async () => {
    prismaMock.order.findMany.mockResolvedValue([]);

    await dispatcher.processPendingNewOrders({ accountId: "acct-selected", limit: 10 });

    expect(prismaMock.order.findMany).toHaveBeenCalledWith({
      where: {
        status: "PENDING_NEW",
        accountId: "acct-selected",
        account: { active: true, mode: { in: ["SANDBOX", "LIVE"] } },
      },
      include: { account: true },
      orderBy: { submittedAt: "asc" },
      take: 10,
    });
  });

  it("routes sandbox and live pending orders to their isolated engines", async () => {
    prismaMock.order.findMany.mockResolvedValue([
      { id: "sandbox-order", account: { mode: "SANDBOX" } },
      { id: "live-order", account: { mode: "LIVE" } },
    ]);

    await dispatcher.processPendingNewOrders();

    expect(fillEngineMock.processNewOrder).toHaveBeenCalledWith("sandbox-order", undefined);
    expect(liveOrderEngineMock.processNewOrder).toHaveBeenCalledWith("live-order", undefined);
  });

  it("passes selected account profile to isolated engines as a claim guard", async () => {
    prismaMock.order.findMany.mockResolvedValue([
      { id: "sandbox-order", account: { mode: "SANDBOX" } },
      { id: "live-order", account: { mode: "LIVE" } },
    ]);

    await dispatcher.processPendingNewOrders({ accountId: "acct-selected" });

    expect(fillEngineMock.processNewOrder).toHaveBeenCalledWith("sandbox-order", "acct-selected");
    expect(liveOrderEngineMock.processNewOrder).toHaveBeenCalledWith("live-order", "acct-selected");
  });

  it("logs and continues when one pending order fails", async () => {
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    prismaMock.order.findMany.mockResolvedValue([
      { id: "bad-order", account: { mode: "SANDBOX" } },
      { id: "next-order", account: { mode: "SANDBOX" } },
    ]);
    fillEngineMock.processNewOrder
      .mockRejectedValueOnce(new Error("claim failed"))
      .mockResolvedValue(undefined);

    await dispatcher.processPendingNewOrders();

    expect(errSpy).toHaveBeenCalledWith(
      "[OrderDispatcher] Failed to process order bad-order:",
      expect.any(Error),
    );
    expect(fillEngineMock.processNewOrder).toHaveBeenCalledWith("next-order", undefined);

    errSpy.mockRestore();
  });
});

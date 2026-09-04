import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({
  prisma: {
    snapTradeConnection: {
      findFirst: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
    },
    account: {
      create: vi.fn(),
      findFirst: vi.fn(),
      findMany: vi.fn(),
      updateMany: vi.fn(),
    },
    order: {
      findFirst: vi.fn(),
      updateMany: vi.fn(),
    },
  },
}));

vi.mock("@/lib/services/snaptrade", () => ({
  snapTradeService: {
    syncAccount: vi.fn(),
  },
}));

import { prisma } from "@/lib/db";
import { POST } from "./route";

const prismaMock = prisma as unknown as {
  order: {
    findFirst: ReturnType<typeof vi.fn>;
    updateMany: ReturnType<typeof vi.fn>;
  };
};

function webhookRequest(body: unknown): Request {
  return new Request("http://localhost/api/webhooks/snaptrade", {
    method: "POST",
    body: JSON.stringify(body),
  });
}

describe("POST /api/webhooks/snaptrade", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    delete process.env.SNAPTRADE_CONSUMER_KEY;
  });

  it("applies order execution events only to matching live orders", async () => {
    prismaMock.order.findFirst.mockResolvedValue({
      id: "order-1",
      externalOrderId: "broker-1",
      status: "OPEN",
      filledQty: 0,
      filledAvgPrice: null,
      filledAt: null,
    });
    prismaMock.order.updateMany.mockResolvedValue({ count: 1 });

    const res = await POST(
      webhookRequest({
        type: "ORDER_EXECUTED",
        brokerage_order_id: "broker-1",
        status: "FILLED",
        filled_quantity: 10,
        execution_price: 123.45,
      }),
    );

    expect(prismaMock.order.findFirst).toHaveBeenCalledWith({
      where: { externalOrderId: "broker-1", account: { mode: "LIVE" } },
    });
    expect(prismaMock.order.updateMany).toHaveBeenCalledWith({
      where: {
        id: "order-1",
        account: { mode: "LIVE" },
        status: { notIn: ["FILLED", "CANCELED", "REJECTED", "REPLACED", "EXPIRED", "DONE_FOR_DAY"] },
      },
      data: {
        status: "FILLED",
        filledQty: 10,
        filledAvgPrice: 123.45,
        filledAt: expect.any(Date),
      },
    });
    expect(res.status).toBe(200);
  });

  it("ignores brokerage order IDs that do not resolve to a live order", async () => {
    prismaMock.order.findFirst.mockResolvedValue(null);

    await POST(
      webhookRequest({
        type: "ORDER_EXECUTED",
        brokerage_order_id: "broker-1",
        status: "FILLED",
      }),
    );

    expect(prismaMock.order.updateMany).not.toHaveBeenCalled();
  });

  it("does not regress an already terminal local order from a stale webhook", async () => {
    prismaMock.order.findFirst.mockResolvedValue({
      id: "order-1",
      externalOrderId: "broker-1",
      status: "CANCELED",
      filledQty: 0,
      filledAvgPrice: null,
      filledAt: null,
    });

    await POST(
      webhookRequest({
        type: "ORDER_EXECUTED",
        brokerage_order_id: "broker-1",
        status: "OPEN",
      }),
    );

    expect(prismaMock.order.updateMany).not.toHaveBeenCalled();
  });
});

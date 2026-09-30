import { describe, expect, it } from "vitest";
import {
  changePasswordSchema,
  loginSchema,
  registerSchema,
  updateProfileSchema,
} from "@/lib/validations/auth";
import { RouteIdSchema, SymbolSchema } from "@/lib/validations/common";
import { PlaceOrderSchema, ReplaceOrderSchema } from "@/lib/validations/order";
import {
  AddSymbolSchema,
  CreateWatchlistSchema,
} from "@/lib/validations/watchlist";
import { CreatePriceAlertSchema } from "@/lib/validations/alert";

describe("shared validation schemas", () => {
  it("normalizes safe symbols and rejects unsupported path input", () => {
    expect(SymbolSchema.parse(" aapl ")).toBe("AAPL");
    expect(SymbolSchema.parse("brk.b")).toBe("BRK.B");
    expect(RouteIdSchema.safeParse("../orders").success).toBe(false);
    expect(SymbolSchema.safeParse("<script>").success).toBe(false);
  });

  it("trims auth profile and credential input", () => {
    expect(registerSchema.parse({
      name: " Ada ",
      email: " ADA@EXAMPLE.COM ",
      password: "password123",
    })).toMatchObject({ name: "Ada", email: "ada@example.com" });
    expect(loginSchema.parse({
      email: " USER@EXAMPLE.COM ",
      password: "secret",
    }).email).toBe("user@example.com");
    expect(updateProfileSchema.parse({ name: "   " }).name).toBeNull();
    expect(updateProfileSchema.parse({ autonomousPaperStartTime: "07:30" }).autonomousPaperStartTime).toBe("07:30");
    expect(updateProfileSchema.safeParse({ autonomousPaperStartTime: "24:00" }).success).toBe(false);
    expect(changePasswordSchema.safeParse({
      currentPassword: "old",
      newPassword: "short",
    }).success).toBe(false);
  });

  it("enforces order placement invariants", () => {
    expect(PlaceOrderSchema.parse({
      symbol: "msft",
      side: "BUY",
      type: "MARKET",
      qty: 1,
    })).toMatchObject({
      symbol: "MSFT",
      time_in_force: "DAY",
      extended_hours: false,
    });
    expect(PlaceOrderSchema.safeParse({
      symbol: "MSFT",
      side: "BUY",
      type: "LIMIT",
      qty: 1,
    }).success).toBe(false);
    expect(ReplaceOrderSchema.safeParse({}).success).toBe(false);
  });

  it("sanitizes watchlist and alert payloads", () => {
    expect(CreateWatchlistSchema.parse({ name: " Growth " })).toEqual({
      name: "Growth",
    });
    expect(AddSymbolSchema.parse({ symbol: "spy" })).toEqual({
      symbol: "SPY",
    });
    expect(CreatePriceAlertSchema.parse({
      symbol: "tsla",
      condition: "ABOVE",
      threshold: "250",
      note: "  breakout ",
    })).toEqual({
      symbol: "TSLA",
      condition: "ABOVE",
      threshold: 250,
      note: "breakout",
    });
  });
});

import { describe, expect, it } from "vitest";
import { ScreenerQuerySchema } from "@/lib/validations/market";

describe("market validation schemas", () => {
  it("applies Canada most-active screener defaults", () => {
    expect(ScreenerQuerySchema.parse({})).toEqual({
      screen: "most_active",
      region: "CA",
      limit: 25,
    });
  });

  it("accepts a valid Canada most-active query", () => {
    const result = ScreenerQuerySchema.safeParse({
      screen: "most_active",
      region: "CA",
      limit: "50",
    });

    expect(result.success).toBe(true);
    expect(result.success && result.data.limit).toBe(50);
  });

  it("rejects unsupported screens and regions", () => {
    expect(ScreenerQuerySchema.safeParse({ screen: "top_gainers" }).success).toBe(false);
    expect(ScreenerQuerySchema.safeParse({ region: "US" }).success).toBe(false);
  });

  it("rejects invalid limits", () => {
    expect(ScreenerQuerySchema.safeParse({ limit: "0" }).success).toBe(false);
    expect(ScreenerQuerySchema.safeParse({ limit: "101" }).success).toBe(false);
    expect(ScreenerQuerySchema.safeParse({ limit: "25.5" }).success).toBe(false);
    expect(ScreenerQuerySchema.safeParse({ limit: "abc" }).success).toBe(false);
  });
});

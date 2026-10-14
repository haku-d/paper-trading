import { Decimal } from "@prisma/client/runtime/library";
import { describe, expect, it } from "vitest";
import type { PaeFeeSchedule } from "../pae-entry-contracts";
import {
  createPaeFeeCalculator,
  PaeFeeScheduleSchema,
  ZERO_PAE_FEE_SCHEDULE,
} from "../pae-fees";

function schedule(): PaeFeeSchedule {
  return {
    version: "pae-fees.v1",
    id: "test-fees",
    currency: "CAD",
    increment: "0.01",
    buy: { fixed: "0", perShare: "0", notionalBps: "0", minimum: "0" },
    sell: { fixed: "0", perShare: "0", notionalBps: "0", minimum: "0" },
  };
}

const components = ["fixed", "perShare", "notionalBps", "minimum"] as const;
const sides = ["buy", "sell"] as const;
const malformedMoney: unknown[] = [
  "", "-1", "-0", "+1", " 1", "1 ", "1\n", "1\r\n", "\t1", "1e2",
  "1E-2", "NaN", "Infinity", "-Infinity", ".1", "1.", "1,000", "0x10",
  "１", "1000000000000000000", "0.0000000000001", 0, NaN, Infinity,
  null, undefined, {}, [],
];

describe("PaeFeeScheduleSchema", () => {
  it("accepts explicit zero and all bounded decimal fields without normalization", () => {
    const raw = schedule();
    raw.id = "x".repeat(200);
    raw.increment = "0.000000000001";
    for (const side of sides) {
      for (const component of components) raw[side][component] = "999999999999999999.999999999999";
    }
    expect(PaeFeeScheduleSchema.parse(raw)).toEqual(raw);
    expect(PaeFeeScheduleSchema.parse(ZERO_PAE_FEE_SCHEDULE)).toEqual(ZERO_PAE_FEE_SCHEDULE);
    raw.buy.fixed = "000.0000";
    expect(PaeFeeScheduleSchema.parse(raw).buy.fixed).toBe("000.0000");
  });

  it.each([undefined, null, {}, [], "", 0])("rejects absent or invalid config %j", (raw) => {
    expect(() => createPaeFeeCalculator(raw)).toThrow();
  });

  it.each(["version", "id", "currency", "increment", "buy", "sell"] as const)(
    "requires top-level %s without defaults", (key) => {
      const raw: Record<string, unknown> = { ...schedule() };
      delete raw[key];
      expect(PaeFeeScheduleSchema.safeParse(raw).success).toBe(false);
      expect(() => createPaeFeeCalculator(raw)).toThrow();
    },
  );

  for (const side of sides) {
    for (const component of components) {
      it(`requires ${side}.${component}`, () => {
        const raw = schedule();
        delete (raw[side] as Partial<PaeFeeSchedule[typeof side]>)[component];
        expect(PaeFeeScheduleSchema.safeParse(raw).success).toBe(false);
      });
      it.each(malformedMoney)(`rejects malformed ${side}.${component}: %j`, (value) => {
        const raw = schedule();
        Object.assign(raw[side], { [component]: value });
        expect(PaeFeeScheduleSchema.safeParse(raw).success).toBe(false);
      });
    }
  }

  it.each([...malformedMoney, "0", "00.000000000000"])("rejects invalid increment %j", (increment) => {
    expect(PaeFeeScheduleSchema.safeParse({ ...schedule(), increment }).success).toBe(false);
  });

  it.each([
    { version: "pae-fees.v2" }, { currency: "USD" }, { id: "" },
    { id: "x".repeat(201) }, { id: 123 }, { extra: true },
    { buy: { ...schedule().buy, routing: "0" } },
    { sell: { ...schedule().sell, rebate: "0" } },
    { buy: null }, { sell: [] },
  ])("rejects contract mismatch %j", (patch) => {
    expect(PaeFeeScheduleSchema.safeParse({ ...schedule(), ...patch }).success).toBe(false);
  });
});

describe("calculateFromNotional", () => {
  it("uses exact aggregate notional rather than a rounded average price", () => {
    const raw = schedule();
    raw.sell.notionalBps = "10000";
    const fees = createPaeFeeCalculator(raw);
    expect(fees.calculateFromNotional("SELL", 3, "1.000000000001")).toBe("1.01");
    expect(fees.calculateFromNotional("SELL", 1_000_000_000, "999999999999999999999999999.999999999999"))
      .toBe("1000000000000000000000000000");
  });

  it("preserves per-order components and zero-quantity behavior", () => {
    const raw = schedule();
    raw.buy = { fixed: "1", perShare: "0.02", notionalBps: "5", minimum: "0.5" };
    const fees = createPaeFeeCalculator(raw);
    expect(fees.calculateFromNotional("BUY", 100, "2000")).toBe("4");
    expect(fees.calculateFromNotional("BUY", 0, "0")).toBe("0");
    expect(fees.calculateFromNotional("BUY", 100, "2000")).toBe(fees.calculate("BUY", 100, "20"));
  });

  it.each(["-1", "1e2", "1\n", "1".repeat(28), "0.0000000000001", "", " 1"])(
    "rejects invalid aggregate notional %j even with no shares", (notional) => {
      const fees = createPaeFeeCalculator(schedule());
      expect(() => fees.calculateFromNotional("BUY", 0, notional)).toThrow();
    },
  );

  it("validates side and quantity", () => {
    const fees = createPaeFeeCalculator(schedule());
    expect(() => fees.calculateFromNotional("HOLD" as "BUY", 1, "1")).toThrow();
    expect(() => fees.calculateFromNotional("BUY", 1.5, "1")).toThrow();
    expect(() => fees.calculateFromNotional("BUY", 1_000_000_001, "1")).toThrow();
  });
});

describe("createPaeFeeCalculator", () => {
  it("exports a fully frozen explicit zero schedule and charges neither leg", () => {
    expect(ZERO_PAE_FEE_SCHEDULE).toEqual({ ...schedule(), id: "explicit-zero-fees" });
    expect(Object.isFrozen(ZERO_PAE_FEE_SCHEDULE)).toBe(true);
    expect(Object.isFrozen(ZERO_PAE_FEE_SCHEDULE.buy)).toBe(true);
    expect(Object.isFrozen(ZERO_PAE_FEE_SCHEDULE.sell)).toBe(true);
    const calculator = createPaeFeeCalculator(ZERO_PAE_FEE_SCHEDULE);
    expect(calculator.calculate("BUY", 100, "50")).toBe("0");
    expect(calculator.calculate("SELL", 100, "51")).toBe("0");
  });

  it("does not charge fixed or minimum fees when there is no order", () => {
    const raw = schedule();
    raw.buy = { fixed: "10", perShare: "2", notionalBps: "10", minimum: "20" };
    raw.sell = { ...raw.buy };
    const calculator = createPaeFeeCalculator(raw);
    expect(calculator.calculate("BUY", 0, "100")).toBe("0");
    expect(calculator.calculate("SELL", 0, "0")).toBe("0");
  });

  it("combines fixed, per-share and notional fees with distinct buy and sell schedules", () => {
    const raw = schedule();
    raw.buy = { fixed: "1", perShare: "0.02", notionalBps: "5", minimum: "0.5" };
    raw.sell = { fixed: "2", perShare: "0.03", notionalBps: "10", minimum: "1" };
    const calculator = createPaeFeeCalculator(raw);
    expect(calculator.calculate("BUY", 100, "20")).toBe("4");
    expect(calculator.calculate("SELL", 100, "20")).toBe("7");
    expect(calculator.calculate("SELL", 100, "30")).toBe("8");
  });

  it.each([
    ["5", "5"], ["2", "3"], ["3", "3"],
  ])("takes the maximum of minimum %s and total variable fee, not their sum", (minimum, expected) => {
    const raw = schedule();
    raw.buy = { fixed: "1", perShare: "0.1", notionalBps: "100", minimum };
    expect(createPaeFeeCalculator(raw).calculate("BUY", 10, "10")).toBe(expected);
  });

  it.each([
    ["0.01", "0.009999999999", "0.01"],
    ["0.01", "0.01", "0.01"],
    ["0.01", "0.010000000001", "0.02"],
    ["0.005", "0.009999999999", "0.01"],
    ["0.005", "0.01", "0.01"],
    ["0.005", "0.010000000001", "0.015"],
    ["0.03", "0.09", "0.09"],
    ["0.03", "0.090000000001", "0.12"],
  ])("rounds fee %s / %s up only to the next increment", (increment, fixed, expected) => {
    const raw = schedule();
    raw.increment = increment;
    raw.buy.fixed = fixed;
    expect(createPaeFeeCalculator(raw).calculate("BUY", 1, "0")).toBe(expected);
  });

  it("rounds once after combining components and applying the minimum", () => {
    const raw = schedule();
    raw.buy = { fixed: "0.001", perShare: "0.001", notionalBps: "10", minimum: "0.003001" };
    const calculator = createPaeFeeCalculator(raw);
    expect(calculator.calculate("BUY", 1, "1")).toBe("0.01");
    raw.buy.minimum = "0";
    expect(createPaeFeeCalculator(raw).calculate("BUY", 1, "1")).toBe("0.01");
  });

  it("handles the maximum quantity and bounded price exactly without number conversion", () => {
    const raw = schedule();
    raw.increment = "0.000000000001";
    raw.buy.notionalBps = "10000";
    const calculator = createPaeFeeCalculator(raw);
    expect(calculator.calculate("BUY", 1_000_000_000, "999999999999999999.999999999999"))
      .toBe("999999999999999999999999999.999");
  });

  it("matches an integer-arithmetic oracle when every component is at its decimal bound", () => {
    const raw = schedule();
    raw.increment = "0.000000000001";
    for (const component of components) raw.buy[component] = "999999999999999999.999999999999";
    const quantity = 1_000_000_000;
    const units = BigInt("999999999999999999999999999999");
    const divisor = BigInt("10000000000000000");
    const scale = BigInt("1000000000000");
    // Raw fee in units of 1e-28; round up to 1e-12 without Decimal or Number money.
    const numerator = BigInt(quantity) * units * units
      + (BigInt(quantity) + BigInt(1)) * units * divisor;
    const rounded = (numerator + divisor - BigInt(1)) / divisor;
    const fraction = (rounded % scale).toString().padStart(12, "0").replace(/0+$/, "");
    const expected = `${rounded / scale}${fraction ? `.${fraction}` : ""}`;
    expect(createPaeFeeCalculator(raw).calculate("BUY", quantity, "999999999999999999.999999999999"))
      .toBe(expected);
  });

  it("preserves tiny positive notional charges and emits canonical plain decimal strings", () => {
    const raw = schedule();
    raw.increment = "0.000000000001";
    raw.buy.notionalBps = "0.000000000001";
    expect(createPaeFeeCalculator(raw).calculate("BUY", 1, "0.000000000001"))
      .toBe("0.000000000001");
    raw.buy.fixed = "0001.230000";
    raw.buy.notionalBps = "0";
    expect(createPaeFeeCalculator(raw).calculate("BUY", 1, "000.000")).toBe("1.23");
  });

  it.each([
    -1, 0.5, 1_000_000_001, Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER + 1,
    NaN, Infinity, -Infinity, "1", null, undefined,
  ])("rejects invalid quantity %j", (quantity) => {
    const calculator = createPaeFeeCalculator(schedule());
    expect(() => calculator.calculate("BUY", quantity as number, "1")).toThrow();
  });

  it.each(malformedMoney)("rejects invalid price %j even at zero quantity", (price) => {
    const calculator = createPaeFeeCalculator(schedule());
    expect(() => calculator.calculate("BUY", 1, price as string)).toThrow();
    expect(() => calculator.calculate("BUY", 0, price as string)).toThrow();
  });

  it.each(["buy", "sell", "HOLD", "", null, undefined, 1, {}])("rejects invalid side %j", (side) => {
    const calculator = createPaeFeeCalculator(schedule());
    expect(() => calculator.calculate(side as "BUY", 1, "1")).toThrow();
    expect(() => calculator.calculate(side as "BUY", 0, "1")).toThrow();
  });

  it("clones once and freezes the independent snapshot, not the caller's input", () => {
    const raw = schedule();
    raw.buy.fixed = "1";
    raw.sell.fixed = "2";
    const calculator = createPaeFeeCalculator(raw);
    expect(calculator.schedule).not.toBe(raw);
    expect(calculator.schedule.buy).not.toBe(raw.buy);
    expect(calculator.schedule.sell).not.toBe(raw.sell);
    for (const object of [calculator.schedule, calculator.schedule.buy, calculator.schedule.sell]) {
      expect(Object.isFrozen(object)).toBe(true);
    }
    expect(Object.isFrozen(raw)).toBe(false);
    expect(Object.isFrozen(raw.buy)).toBe(false);
    raw.buy.fixed = "999";
    raw.sell.fixed = "999";
    raw.increment = "10";
    raw.id = "changed";
    expect(calculator.schedule.id).toBe("test-fees");
    expect(calculator.calculate("BUY", 1, "1")).toBe("1");
    expect(calculator.calculate("SELL", 1, "1")).toBe("2");
    expect(Reflect.set(calculator.schedule.buy, "fixed", "500")).toBe(false);
    expect(Reflect.set(calculator.schedule.sell, "fixed", "500")).toBe(false);
    expect(Reflect.set(calculator.schedule, "increment", "100")).toBe(false);
  });

  it("uses isolated precision without changing or depending on global Decimal settings", () => {
    const precision = Decimal.precision;
    const rounding = Decimal.rounding;
    try {
      Decimal.set({ precision: 3, rounding: Decimal.ROUND_DOWN });
      const raw = schedule();
      raw.buy.fixed = "123456789012345678.123456789012";
      const calculator = createPaeFeeCalculator(raw);
      expect(Decimal.precision).toBe(3);
      expect(Decimal.rounding).toBe(Decimal.ROUND_DOWN);
      expect(calculator.calculate("BUY", 1, "1")).toBe("123456789012345678.13");
      expect(Decimal.precision).toBe(3);
      expect(Decimal.rounding).toBe(Decimal.ROUND_DOWN);
    } finally {
      Decimal.set({ precision, rounding });
    }
  });
});

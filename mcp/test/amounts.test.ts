import {describe, expect, it} from "vitest";
import {
  AMOUNT_RULE,
  BASE_UNITS_PATTERN,
  FiduciaInputError,
  amountSchema,
  parseAddress,
  parseBaseUnits,
  parseHoldId,
  parsePositiveBaseUnits,
  parseRawTransaction,
  parseUnixSeconds,
} from "../src/amounts.js";

/**
 * The 10^12 guard.
 *
 * tUSD8 has 6 decimals, so an 18-decimal amount is a million times too big and
 * the mistake is invisible in a transcript. These tests pin the exact set of
 * things the schema accepts, because loosening it later is how that bug gets
 * back in.
 */

describe("the amount validator accepts integer base units", () => {
  const good = ["0", "1", "10000", "1000000", "200000000", "340282366920938463463374607431768211455"];

  it.each(good)("accepts %s", (value) => {
    expect(BASE_UNITS_PATTERN.test(value)).toBe(true);
    expect(amountSchema.safeParse(value).success).toBe(true);
    expect(parseBaseUnits(value)).toBe(BigInt(value));
  });

  it("reads 1 tUSD8 as exactly 1000000 base units", () => {
    expect(parseBaseUnits("1000000")).toBe(1_000_000n);
    expect(parseBaseUnits("10000")).toBe(10_000n); // 0.01 tUSD8
  });
});

describe("the amount validator rejects everything else", () => {
  const bad: ReadonlyArray<[string, unknown]> = [
    ["a decimal point", "1.5"],
    ["a trailing .0", "1000000.0"],
    ["an exponent", "1e6"],
    ["a leading zero", "0100000"],
    ["a negative", "-1000000"],
    ["a plus sign", "+1000000"],
    ["an underscore separator", "1_000_000"],
    ["a thousands comma", "1,000,000"],
    ["an empty string", ""],
    ["whitespace only", "   "],
    ["hex", "0xf4240"],
    ["a unit suffix", "1000000 tUSD8"],
    ["a bare number", 1_000_000],
    ["a float number", 1.5],
    ["null", null],
    ["undefined", undefined],
    ["a boolean", true],
    ["an object", {amount: "1000000"}],
    ["an array", ["1000000"]],
  ];

  it.each(bad)("rejects %s", (_label, value) => {
    expect(amountSchema.safeParse(value).success).toBe(false);
    expect(() => parseBaseUnits(value)).toThrow(FiduciaInputError);
  });

  it("states the rule and gives an example when a float is passed", () => {
    const result = amountSchema.safeParse("1.5");
    expect(result.success).toBe(false);
    const message = result.success ? "" : (result.error.issues[0]?.message ?? "");
    expect(message).toBe(AMOUNT_RULE);
    expect(message).toContain('1 tUSD8 is "1000000"');
    expect(message).toContain("no decimal point");
  });

  it("names the number and restates the rule when a bare number is passed", () => {
    expect(() => parseBaseUnits(1_500_000)).toThrow(
      /arrived as the number 1500000, not a string/,
    );
    expect(() => parseBaseUnits(1_500_000)).toThrow(/1 tUSD8 is "1000000"/);
  });

  it("catches an 18-decimal amount as too large for the vault's uint128", () => {
    // parseEther("1000000000000000000000") style value: past uint128.
    const tooBig = (1n << 128n).toString();
    expect(() => parseBaseUnits(tooBig)).toThrow(/does not fit the vault's uint128/);
    expect(() => parseBaseUnits(tooBig)).toThrow(/6 decimals, not 18/);
  });

  it("refuses zero where the vault would revert ZeroAmount", () => {
    expect(parseBaseUnits("0")).toBe(0n);
    expect(() => parsePositiveBaseUnits("0")).toThrow(/above zero/);
    expect(() => parsePositiveBaseUnits("0")).toThrow(/ZeroAmount/);
  });
});

describe("ids, timestamps, addresses and raw transactions", () => {
  it("accepts a hold id as a string or a number", () => {
    expect(parseHoldId("7")).toBe(7n);
    expect(parseHoldId(7)).toBe(7n);
  });

  it("rejects hold id 0, a float and a negative", () => {
    expect(() => parseHoldId(0)).toThrow(/start at 1/);
    expect(() => parseHoldId("0")).toThrow(/start at 1/);
    expect(() => parseHoldId(1.5)).toThrow(/not a whole number/);
    expect(() => parseHoldId(-1)).toThrow(/cannot be negative/);
  });

  it("accepts a unix timestamp and rejects a uint64 overflow", () => {
    expect(parseUnixSeconds(1_796_382_309)).toBe(1_796_382_309n);
    expect(() => parseUnixSeconds((1n << 64n).toString())).toThrow(/uint64/);
  });

  it("accepts a checksummed address and rejects a truncated one", () => {
    expect(parseAddress("0xd1E3Aa808bEf97d516f35e239f42a3be96648893", "merchant")).toBe(
      "0xd1E3Aa808bEf97d516f35e239f42a3be96648893",
    );
    expect(() => parseAddress("0xd1E3Aa808bEf97d516f35e239f42a3be9664889", "merchant")).toThrow(
      /40-hex-digit/,
    );
    expect(() => parseAddress("not-an-address", "merchant")).toThrow(/40-hex-digit/);
  });

  it("requires a signed raw transaction to be 0x-prefixed hex", () => {
    expect(parseRawTransaction("0x02f8aa")).toBe("0x02f8aa");
    expect(() => parseRawTransaction("02f8aa")).toThrow(/0x-prefixed hex/);
    expect(() => parseRawTransaction("0x")).toThrow(/0x-prefixed hex/);
  });
});

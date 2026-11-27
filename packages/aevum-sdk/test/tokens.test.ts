import {describe, expect, it} from "vitest";
import {TUSD8, formatTusd8, labelTusd8, tusd8} from "../src/tokens.js";

// tUSD8 has 6 decimals, and a parseEther slip is a 10^12 error. These are the
// regression tests for the single most expensive mistake available in this repo.
describe("tUSD8 is six decimals", () => {
  it("declares 6 decimals", () => {
    expect(TUSD8.decimals).toBe(6);
  });

  it("parses the brief's worked example exactly", () => {
    expect(tusd8("12.50")).toBe(12_500_000n);
  });

  it("parses whole, fractional and dust amounts", () => {
    expect(tusd8("1")).toBe(1_000_000n);
    expect(tusd8(1)).toBe(1_000_000n);
    expect(tusd8("0.000001")).toBe(1n);
    expect(tusd8("200")).toBe(200_000_000n);
    expect(tusd8("0")).toBe(0n);
  });

  it("is a million times smaller than parseEther would make it", () => {
    // 10^18 / 10^6 — the exact factor a `parseEther("1")` bug introduces.
    expect(10n ** 18n / tusd8("1")).toBe(1_000_000_000_000n);
  });

  it("formats base units back to money", () => {
    expect(formatTusd8(12_500_000n)).toBe("12.50");
    expect(formatTusd8(0n)).toBe("0.00");
    expect(formatTusd8(1_234_567_890n)).toBe("1,234.57");
  });

  it("keeps dust visible instead of rendering it as 0.00", () => {
    expect(formatTusd8(1n)).toBe("0.000001");
  });

  it("labels amounts with the symbol", () => {
    expect(labelTusd8(12_500_000n)).toBe("12.50 tUSD8");
    expect(labelTusd8(tusd8("200"))).toBe("200.00 tUSD8");
  });

  it("round-trips", () => {
    for (const amount of ["0.01", "1", "12.50", "999999.999999"]) {
      expect(formatTusd8(tusd8(amount), {decimals: 6})).toBe(
        Number(amount).toLocaleString("en-US", {
          minimumFractionDigits: 6,
          maximumFractionDigits: 6,
        }),
      );
    }
  });
});

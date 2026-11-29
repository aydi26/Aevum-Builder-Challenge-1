import {describe, expect, it} from "vitest";
import {
  FiduciaExpiryError,
  HoldState,
  MAX_HOLD_DURATION,
  assertValidExpiry,
  expiryFromNow,
  explainHoldNotActive,
  formatExpiry,
  holdStateFromName,
  holdStateLabel,
  nowSeconds,
  toHoldState,
} from "../src/fiducia.js";
import {EXPIRY} from "./fixtures.js";

describe("HoldState", () => {
  it("matches the Solidity enum's numeric ordering", () => {
    expect(HoldState).toEqual({None: 0, Active: 1, Captured: 2, Voided: 3, Reclaimed: 4});
  });

  it("labels all five states", () => {
    expect(holdStateLabel(HoldState.None)).toBe("Never opened");
    expect(holdStateLabel(HoldState.Active)).toBe("Active");
    expect(holdStateLabel(HoldState.Captured)).toBe("Captured");
    expect(holdStateLabel(HoldState.Voided)).toBe("Voided");
    expect(holdStateLabel(HoldState.Reclaimed)).toBe("Reclaimed");
  });

  it("does not pretend to know an out-of-range state", () => {
    expect(holdStateLabel(9)).toBe("Unknown (9)");
  });

  it("maps names to values", () => {
    expect(holdStateFromName("Voided")).toBe(3);
  });

  it("narrows valid raw uint8 values", () => {
    for (const v of [0, 1, 2, 3, 4]) expect(toHoldState(v)).toBe(v);
  });

  it("throws rather than silently coerce an unknown state", () => {
    expect(() => toHoldState(5)).toThrowError(/committed ABI is out of date/);
  });
});

describe("explainHoldNotActive", () => {
  it("explains each terminal state, with and without an id", () => {
    expect(explainHoldNotActive(HoldState.None)).toBe("No hold exists at that id.");
    expect(explainHoldNotActive(HoldState.None, 7n)).toBe("There is no hold #7.");
    expect(explainHoldNotActive(HoldState.Captured, 7n)).toBe(
      "Hold #7 was fully captured and closed, so it can't change any more.",
    );
    expect(explainHoldNotActive(HoldState.Voided, 7n)).toBe(
      "Hold #7 was voided — the remaining funds already went back to the payer.",
    );
    expect(explainHoldNotActive(HoldState.Reclaimed, 7n)).toBe(
      "Hold #7 expired and was reclaimed, so the funds already went back to the payer.",
    );
  });
});

describe("formatExpiry", () => {
  it("renders a fixed timestamp in UTC, never the local timezone", () => {
    expect(formatExpiry(EXPIRY)).toBe("3 December 2025 at 14:02 UTC");
    expect(formatExpiry(1_767_225_720n)).toBe("1 January 2026 at 00:02 UTC");
  });

  it("accepts a number as well as a bigint", () => {
    expect(formatExpiry(Number(EXPIRY))).toBe("3 December 2025 at 14:02 UTC");
  });
});

describe("MAX_HOLD_DURATION", () => {
  it("is 30 days, mirroring the contract constant", () => {
    expect(MAX_HOLD_DURATION).toBe(2_592_000n);
    expect(MAX_HOLD_DURATION).toBe(30n * 24n * 60n * 60n);
  });
});

describe("expiryFromNow", () => {
  const BASE = 1_700_000_000n;

  it("adds the duration to the base timestamp", () => {
    expect(expiryFromNow(3600, BASE)).toBe(BASE + 3600n);
    expect(expiryFromNow(3600n, BASE)).toBe(BASE + 3600n);
  });

  it("accepts the exact maximum", () => {
    expect(expiryFromNow(MAX_HOLD_DURATION, BASE)).toBe(BASE + MAX_HOLD_DURATION);
  });

  it("accepts one second", () => {
    expect(expiryFromNow(1, BASE)).toBe(BASE + 1n);
  });

  it("rejects one second past the maximum", () => {
    expect(() => expiryFromNow(MAX_HOLD_DURATION + 1n, BASE)).toThrowError(FiduciaExpiryError);
    expect(() => expiryFromNow(MAX_HOLD_DURATION + 1n, BASE)).toThrowError(
      /at most 2592000 seconds \(30 days\); got 2592001/,
    );
  });

  it("rejects zero and negative durations", () => {
    expect(() => expiryFromNow(0, BASE)).toThrowError(/at least one second/);
    expect(() => expiryFromNow(-1, BASE)).toThrowError(/at least one second/);
  });

  it("rejects a fractional number before BigInt() throws something unreadable", () => {
    expect(() => expiryFromNow(1.5, BASE)).toThrowError(/whole number of seconds; got 1.5/);
  });

  it("defaults the base to the current clock", () => {
    const before = nowSeconds();
    const expiry = expiryFromNow(60);
    expect(expiry).toBeGreaterThanOrEqual(before + 60n);
    expect(expiry).toBeLessThanOrEqual(nowSeconds() + 60n);
  });
});

describe("assertValidExpiry", () => {
  const NOW = 1_700_000_000n;

  it("accepts an expiry inside the window", () => {
    expect(() => assertValidExpiry(NOW + 1n, NOW)).not.toThrow();
    expect(() => assertValidExpiry(NOW + MAX_HOLD_DURATION, NOW)).not.toThrow();
  });

  it("rejects now itself — the contract uses `expiry <= now`", () => {
    expect(() => assertValidExpiry(NOW, NOW)).toThrowError(/already in the past/);
  });

  it("rejects the past, naming both times", () => {
    expect(() => assertValidExpiry(NOW - 1n, NOW)).toThrowError(
      /14 November 2023 at 22:13 UTC\) is already in the past — it is now 14 November 2023/,
    );
  });

  it("rejects one second beyond the window, naming the latest acceptable expiry", () => {
    expect(() => assertValidExpiry(NOW + MAX_HOLD_DURATION + 1n, NOW)).toThrowError(
      /at most 30 days.*latest expiry the vault accepts right now is 14 December 2023/s,
    );
  });

  it("carries the offending expiry on the error", () => {
    try {
      assertValidExpiry(NOW - 5n, NOW);
      expect.unreachable("should have thrown");
    } catch (err) {
      expect(err).toBeInstanceOf(FiduciaExpiryError);
      expect((err as FiduciaExpiryError).expiry).toBe(NOW - 5n);
    }
  });
});

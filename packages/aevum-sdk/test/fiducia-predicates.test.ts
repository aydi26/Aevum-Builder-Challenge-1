import {describe, expect, it} from "vitest";
import {
  HoldState,
  canCapture,
  canCaptureAndClose,
  canClose,
  canIncreaseAuthorization,
  canReclaim,
  canVoid,
  capturableAmount,
  isActive,
  isExpired,
  isTerminal,
  type FiduciaCheck,
} from "../src/fiducia.js";
import {tusd8} from "../src/tokens.js";
import {
  AFTER_EXPIRY,
  AGENT,
  BEFORE_EXPIRY,
  EXPIRY,
  MERCHANT,
  PAYER,
  STRANGER,
  hold,
  mandate,
} from "./fixtures.js";

/** Assert a check failed, and return its sentence. */
function reason(check: FiduciaCheck): string {
  expect(check.ok).toBe(false);
  if (check.ok) throw new Error("expected a rejection");
  return check.reason;
}

describe("isActive / isTerminal", () => {
  it("is true only for Active", () => {
    expect(isActive(hold({state: HoldState.Active}))).toBe(true);
    for (const state of [
      HoldState.None,
      HoldState.Captured,
      HoldState.Voided,
      HoldState.Reclaimed,
    ] as const) {
      expect(isActive(hold({state}))).toBe(false);
    }
  });

  it("is terminal for the three closed states, and not for None or Active", () => {
    for (const state of [HoldState.Captured, HoldState.Voided, HoldState.Reclaimed] as const) {
      expect(isTerminal(hold({state}))).toBe(true);
    }
    expect(isTerminal(hold({state: HoldState.Active}))).toBe(false);
    // `None` is "never opened", which is not the same thing as "closed".
    expect(isTerminal(hold({state: HoldState.None}))).toBe(false);
  });
});

describe("isExpired", () => {
  it("uses >=, matching the contract's _requireNotExpired", () => {
    expect(isExpired(hold(), BEFORE_EXPIRY)).toBe(false);
    expect(isExpired(hold(), EXPIRY - 1n)).toBe(false);
    // Exactly at expiry the contract already reverts.
    expect(isExpired(hold(), EXPIRY)).toBe(true);
    expect(isExpired(hold(), AFTER_EXPIRY)).toBe(true);
  });
});

describe("capturableAmount", () => {
  it("is amount - captured while active", () => {
    expect(capturableAmount(hold())).toBe(tusd8("200"));
    expect(capturableAmount(hold({captured: tusd8("140")}))).toBe(tusd8("60"));
  });

  it("is zero once terminal, mirroring remaining()", () => {
    for (const state of [
      HoldState.None,
      HoldState.Captured,
      HoldState.Voided,
      HoldState.Reclaimed,
    ] as const) {
      expect(capturableAmount(hold({state, captured: tusd8("10")}))).toBe(0n);
    }
  });
});

describe("canCapture — merchant path", () => {
  it("accepts the merchant on a live hold", () => {
    expect(canCapture(hold(), MERCHANT, undefined, BEFORE_EXPIRY, tusd8("140"))).toEqual({
      ok: true,
    });
  });

  it("accepts a merchant capture of the exact remainder", () => {
    const h = hold({captured: tusd8("150")});
    expect(canCapture(h, MERCHANT, undefined, BEFORE_EXPIRY, tusd8("50"))).toEqual({ok: true});
  });

  it("is case-insensitive about the caller address", () => {
    // A checksummed address from a wallet and a lowercase one from an RPC are
    // the same account; comparing them with === is a real bug that looks like
    // "the merchant can't capture their own hold".
    const checksummed = "0xAbCdEf0123456789012345678901234567890123" as const;
    const lowercase = checksummed.toLowerCase() as typeof checksummed;
    expect(canCapture(hold({merchant: checksummed}), lowercase, undefined, BEFORE_EXPIRY)).toEqual({
      ok: true,
    });
    expect(canCapture(hold({merchant: lowercase}), checksummed, undefined, BEFORE_EXPIRY)).toEqual({
      ok: true,
    });
  });

  it("rejects a non-Active hold first, before anything else", () => {
    // Expired AND voided AND over-sized: the state check has to win, because
    // that is the order `_capture` reverts in.
    const h = hold({state: HoldState.Voided});
    expect(reason(canCapture(h, MERCHANT, undefined, AFTER_EXPIRY, tusd8("999")))).toBe(
      "That hold was voided — the remaining funds already went back to the payer.",
    );
  });

  it("rejects an expired hold before checking the amount", () => {
    expect(reason(canCapture(hold(), MERCHANT, undefined, AFTER_EXPIRY, tusd8("999")))).toBe(
      "The hold expired on 3 December 2025 at 14:02 UTC, so it can now only be returned " +
        "to the payer. Anyone can call reclaim to send the remainder back.",
    );
  });

  it("rejects a zero amount", () => {
    expect(reason(canCapture(hold(), MERCHANT, undefined, BEFORE_EXPIRY, 0n))).toBe(
      "Enter an amount above zero to capture.",
    );
  });

  it("rejects an amount that would not fit uint128, blaming decimals", () => {
    expect(reason(canCapture(hold(), MERCHANT, undefined, BEFORE_EXPIRY, 1n << 128n))).toBe(
      "That amount is too large for the vault to record. " +
        "tUSD8 has 6 decimals, not 18 — this is almost always a parseEther mistake.",
    );
  });

  it("rejects more than the remainder, quoting both figures", () => {
    const h = hold({captured: tusd8("140")});
    expect(reason(canCapture(h, MERCHANT, undefined, BEFORE_EXPIRY, tusd8("61")))).toBe(
      "Only 60.00 tUSD8 is left on this hold, but the capture asks for 61.00 tUSD8. " +
        "Capture 60.00 tUSD8 or less.",
    );
  });

  it("answers the amount-less question too", () => {
    expect(canCapture(hold(), MERCHANT, undefined, BEFORE_EXPIRY)).toEqual({ok: true});
  });
});

describe("canCapture — agent path", () => {
  it("accepts an agent inside its mandate", () => {
    expect(canCapture(hold(), AGENT, mandate(), BEFORE_EXPIRY, tusd8("60"))).toEqual({ok: true});
  });

  it("rejects a stranger with no mandate", () => {
    expect(reason(canCapture(hold(), STRANGER, undefined, BEFORE_EXPIRY, tusd8("10")))).toBe(
      "0x4444…4444 can't capture this hold — it isn't the merchant and holds no mandate from them.",
    );
  });

  it("treats a zeroed mandate record as no mandate", () => {
    const never = mandate({expiry: 0n, perCaptureCap: 0n, totalCap: 0n});
    expect(reason(canCapture(hold(), AGENT, never, BEFORE_EXPIRY, tusd8("10")))).toBe(
      "0x3333…3333 can't capture this hold — it isn't the merchant and holds no mandate from them.",
    );
  });

  it("rejects a revoked mandate before its expiry is even consulted", () => {
    expect(
      reason(canCapture(hold(), AGENT, mandate({revoked: true}), BEFORE_EXPIRY, tusd8("10"))),
    ).toBe(
      "The merchant revoked this agent's mandate, so it can no longer capture. " +
        "Revocation is permanent — a new mandate has to be granted.",
    );
  });

  it("rejects an expired mandate", () => {
    const m = mandate({expiry: BEFORE_EXPIRY - 1n});
    expect(reason(canCapture(hold(), AGENT, m, BEFORE_EXPIRY, tusd8("10")))).toBe(
      "This agent's mandate expired on 3 December 2025 at 13:51 UTC.",
    );
  });

  it("rejects a capture over the per-capture cap", () => {
    expect(reason(canCapture(hold(), AGENT, mandate(), BEFORE_EXPIRY, tusd8("61")))).toBe(
      "That capture of 61.00 tUSD8 is over the agent's 60.00 tUSD8 per-capture limit.",
    );
  });

  it("rejects a capture that would breach the lifetime cap", () => {
    const m = mandate({spent: tusd8("100")});
    expect(reason(canCapture(hold(), AGENT, m, BEFORE_EXPIRY, tusd8("60")))).toBe(
      "This capture would take the agent to 160.00 tUSD8, past its 150.00 tUSD8 lifetime cap.",
    );
  });

  it("accepts a capture that lands exactly on the lifetime cap", () => {
    const m = mandate({spent: tusd8("100")});
    expect(canCapture(hold(), AGENT, m, BEFORE_EXPIRY, tusd8("50"))).toEqual({ok: true});
  });

  it("reports an exhausted budget when asked without an amount", () => {
    const m = mandate({spent: tusd8("150")});
    expect(reason(canCapture(hold(), AGENT, m, BEFORE_EXPIRY))).toBe(
      "This agent has spent its whole 150.00 tUSD8 mandate budget.",
    );
  });

  it("checks authority before the remaining amount", () => {
    // Over the remainder *and* over the per-capture cap. `_capture` consumes
    // the mandate before the remaining-amount check, so the cap rule wins — a
    // caller must learn why they are really refused, not be handed an amount
    // error that was never their business.
    const h = hold({captured: tusd8("195")});
    expect(reason(canCapture(h, AGENT, mandate(), BEFORE_EXPIRY, tusd8("61")))).toBe(
      "That capture of 61.00 tUSD8 is over the agent's 60.00 tUSD8 per-capture limit.",
    );
  });

  it("tells a stranger they are unauthorized, not that the amount is wrong", () => {
    const h = hold({captured: tusd8("195")});
    expect(reason(canCapture(h, STRANGER, undefined, BEFORE_EXPIRY, tusd8("999")))).toMatch(
      /isn't the merchant and holds no mandate from them/,
    );
  });

  it("still reports the remainder once the caller is authorized", () => {
    const h = hold({captured: tusd8("195")});
    // Inside the caps, but over what is left.
    expect(reason(canCapture(h, AGENT, mandate(), BEFORE_EXPIRY, tusd8("50")))).toBe(
      "Only 5.00 tUSD8 is left on this hold, but the capture asks for 50.00 tUSD8. " +
        "Capture 5.00 tUSD8 or less.",
    );
    expect(reason(canCapture(h, MERCHANT, undefined, BEFORE_EXPIRY, tusd8("50")))).toMatch(
      /^Only 5\.00 tUSD8 is left on this hold/,
    );
  });

  it("ignores the mandate entirely when the merchant is the caller", () => {
    const revoked = mandate({revoked: true, perCaptureCap: 1n, totalCap: 1n});
    expect(canCapture(hold(), MERCHANT, revoked, BEFORE_EXPIRY, tusd8("200"))).toEqual({ok: true});
  });
});

const CLOSE_REASON =
  "An agent may capture, but only the merchant can close a hold and release the rest. " +
  "To settle in full, capture the exact remaining amount instead — that closes the hold " +
  "without discarding anything.";

describe("canCaptureAndClose is merchant-only", () => {
  it("accepts the merchant", () => {
    expect(canCaptureAndClose(hold(), MERCHANT, undefined, BEFORE_EXPIRY, tusd8("140"))).toEqual({
      ok: true,
    });
  });

  it("rejects a mandated agent, however generous the mandate", () => {
    // No mandate can authorize a close: closing discards the merchant's
    // remaining authorization, which bounds a leaked agent key's blast radius
    // to totalCap rather than to every open hold the merchant has.
    const generous = mandate({perCaptureCap: tusd8("1000"), totalCap: tusd8("1000")});
    expect(reason(canCaptureAndClose(hold(), AGENT, generous, BEFORE_EXPIRY, tusd8("1")))).toBe(
      CLOSE_REASON,
    );
  });

  it("names the close rule before any mandate rule", () => {
    // Revoked AND over the cap AND closing: the close rule has to win, because
    // `_capture` reverts AgentMayNotClose before calling _consumeMandate.
    const dead = mandate({revoked: true, perCaptureCap: 1n, totalCap: 1n});
    expect(reason(canCaptureAndClose(hold(), AGENT, dead, BEFORE_EXPIRY, tusd8("999")))).toBe(
      CLOSE_REASON,
    );
  });

  it("still checks the hold's state and the amount first", () => {
    expect(reason(canCaptureAndClose(hold({state: HoldState.Voided}), AGENT, undefined, BEFORE_EXPIRY))).toMatch(
      /^That hold was voided/,
    );
    expect(reason(canCaptureAndClose(hold(), AGENT, undefined, AFTER_EXPIRY))).toMatch(
      /^The hold expired on/,
    );
    expect(reason(canCaptureAndClose(hold(), AGENT, undefined, BEFORE_EXPIRY, 0n))).toBe(
      "Enter an amount above zero to capture.",
    );
  });

  it("differs from canCapture only for an agent", () => {
    const m = mandate();
    const asAgent = tusd8("60");
    expect(canCapture(hold(), AGENT, m, BEFORE_EXPIRY, asAgent)).toEqual({ok: true});
    expect(canCaptureAndClose(hold(), AGENT, m, BEFORE_EXPIRY, asAgent)).toEqual({
      ok: false,
      reason: CLOSE_REASON,
    });
  });
});

describe("canClose", () => {
  it("accepts the merchant", () => {
    expect(canClose(hold(), MERCHANT)).toEqual({ok: true});
  });

  it("rejects an agent with the capture-only explanation", () => {
    expect(reason(canClose(hold(), AGENT))).toBe(CLOSE_REASON);
  });

  it("rejects the payer too — closing is the merchant's decision", () => {
    expect(reason(canClose(hold(), PAYER))).toBe(CLOSE_REASON);
  });

  it("rejects a hold that already closed", () => {
    expect(reason(canClose(hold({state: HoldState.Captured}), MERCHANT))).toMatch(
      /^That hold was fully captured/,
    );
  });
});

describe("canVoid", () => {
  it("accepts the merchant", () => {
    expect(canVoid(hold(), MERCHANT)).toEqual({ok: true});
  });

  it("takes no clock at all — void stays open after expiry", () => {
    // `PreAuthVault.void` has no expiry check, so neither does this. A hold
    // whose expiry is years past is still voidable by its merchant.
    const ancient = hold({expiry: 1n});
    expect(canVoid(ancient, MERCHANT)).toEqual({ok: true});
    expect(canVoid.length).toBe(2);
  });

  it("rejects the payer, and points at reclaim instead", () => {
    expect(reason(canVoid(hold(), PAYER))).toBe(
      "Only the merchant can void this hold. Once it expires on 3 December 2025 at 14:02 UTC, " +
        "anyone can return the funds with reclaim.",
    );
  });

  it("rejects a stranger", () => {
    expect(reason(canVoid(hold(), STRANGER))).toMatch(/^Only the merchant can void this hold\./);
  });

  it("rejects a hold that already closed", () => {
    expect(reason(canVoid(hold({state: HoldState.Captured}), MERCHANT))).toBe(
      "That hold was fully captured and closed, so it can't change any more.",
    );
  });
});

describe("canReclaim", () => {
  it("accepts anyone once the hold has expired — reclaim is permissionless", () => {
    expect(canReclaim(hold(), AFTER_EXPIRY)).toEqual({ok: true});
    expect(canReclaim(hold(), EXPIRY)).toEqual({ok: true});
  });

  it("rejects a reclaim before expiry", () => {
    expect(reason(canReclaim(hold(), BEFORE_EXPIRY))).toBe(
      "This hold doesn't expire until 3 December 2025 at 14:02 UTC. Until then only the " +
        "merchant can release it, with void.",
    );
  });

  it("rejects a second reclaim", () => {
    expect(reason(canReclaim(hold({state: HoldState.Reclaimed}), AFTER_EXPIRY))).toBe(
      "That hold expired and was reclaimed, so the funds already went back to the payer.",
    );
  });

  it("checks the state before the clock", () => {
    expect(reason(canReclaim(hold({state: HoldState.Voided}), BEFORE_EXPIRY))).toMatch(
      /^That hold was voided/,
    );
  });
});

describe("canIncreaseAuthorization", () => {
  it("accepts the payer topping up a live hold", () => {
    expect(canIncreaseAuthorization(hold(), PAYER, BEFORE_EXPIRY, tusd8("50"))).toEqual({ok: true});
  });

  it("rejects the merchant", () => {
    expect(reason(canIncreaseAuthorization(hold(), MERCHANT, BEFORE_EXPIRY, tusd8("50")))).toBe(
      "Only the payer who opened this hold can add to it.",
    );
  });

  it("rejects a zero top-up", () => {
    expect(reason(canIncreaseAuthorization(hold(), PAYER, BEFORE_EXPIRY, 0n))).toBe(
      "Enter an amount above zero to add to the hold.",
    );
  });

  it("checks identity before timing, matching the contract", () => {
    // Not the payer AND expired: the contract reverts NotPayer first, so that
    // is the sentence to show. Someone who is not the payer should not be told
    // about an expiry that was never their business.
    expect(reason(canIncreaseAuthorization(hold(), MERCHANT, AFTER_EXPIRY, tusd8("50")))).toBe(
      "Only the payer who opened this hold can add to it.",
    );
    // The payer, on an expired hold, does get the expiry.
    expect(reason(canIncreaseAuthorization(hold(), PAYER, AFTER_EXPIRY, tusd8("50")))).toMatch(
      /^The hold expired on 3 December 2025 at 14:02 UTC/,
    );
  });

  it("rejects a top-up that would overflow uint128", () => {
    expect(reason(canIncreaseAuthorization(hold(), PAYER, BEFORE_EXPIRY, 1n << 128n))).toBe(
      "That top-up would push the hold past the largest amount the vault can record.",
    );
  });

  it("rejects a closed hold", () => {
    expect(reason(canIncreaseAuthorization(hold({state: HoldState.None}), PAYER, BEFORE_EXPIRY))).toBe(
      "No hold exists at that id.",
    );
  });
});

import {
  BaseError,
  ContractFunctionRevertedError,
  UserRejectedRequestError,
  encodeErrorResult,
  type Abi,
  type Hex,
} from "viem";
import {describe, expect, it} from "vitest";
import {ReceiptTimeoutError} from "../src/client.js";
import {
  describeFiduciaRevert,
  extractRevert,
  extractRevertDetail,
  humanizeTxError,
  type FriendlyError,
} from "../src/errors.js";
import {fiduciaAbi} from "../src/fiducia.js";
import {AGENT, EXPIRY, MERCHANT, TX_HASH} from "./fixtures.js";

/**
 * Build the error viem itself would hand us, from real ABI-encoded revert data.
 *
 * The point of going through `encodeErrorResult` + `ContractFunctionRevertedError`
 * rather than faking an object with an `errorName` is that it proves the whole
 * chain: the committed ABI can encode the error, viem can decode it back out of
 * the hex, and `humanizeTxError` finds the name and arguments. A test that
 * string-matched would still pass with the error entries stripped out of
 * `fiduciaAbi` — which is the exact regression worth catching.
 */
function revert(data: Hex, functionName = "capture"): ContractFunctionRevertedError {
  return new ContractFunctionRevertedError({abi: fiduciaAbi as unknown as Abi, data, functionName});
}

/** `abi: Abi` widens the generics so a name can come from a loop variable. */
function encodeRevert(errorName: string, args: readonly unknown[]): Hex {
  return encodeErrorResult({abi: fiduciaAbi as unknown as Abi, errorName, args});
}

const ERROR_ITEMS = fiduciaAbi.filter((item) => item.type === "error");

/** A plausible value per solidity type, so every error can actually be encoded. */
function sampleArgs(inputs: readonly {readonly name: string; readonly type: string}[]): unknown[] {
  return inputs.map((input, index) => {
    if (input.type === "address") {
      return `0x${String(index + 1).repeat(40).slice(0, 40)}`;
    }
    if (input.type === "bool") return false;
    if (input.type === "uint8") return 2; // a valid HoldState (Captured)
    return 1_000_000n;
  });
}

describe("every vault custom error is mapped", () => {
  it("covers all 24 error entries in the committed ABI", () => {
    expect(ERROR_ITEMS).toHaveLength(24);
  });

  it.each(ERROR_ITEMS.map((item) => [item.name, item] as const))(
    "%s decodes end-to-end into a plain sentence",
    (name, item) => {
      const data = encodeRevert(name, sampleArgs(item.inputs));
      const friendly = humanizeTxError(revert(data));

      // It was recognised as a named vault error, not swept into the generic
      // bucket and not left as raw hex.
      expect(friendly.code).not.toBe("reverted");
      expect(friendly.code).not.toBe("unknown");

      // And the headline reads like a sentence a person could act on.
      expect(friendly.title.length).toBeGreaterThan(10);
      expect(friendly.title).toMatch(/[.!]$/);
      expect(friendly.title).not.toMatch(/0x[0-9a-fA-F]{16}/);
      expect(friendly.title.toLowerCase()).not.toContain("revert");

      // The raw hex is kept for the details disclosure, never for the headline.
      expect(friendly.raw).toContain(name);
    },
  );
});

describe("humanizeTxError uses the revert's arguments", () => {
  const cases: ReadonlyArray<{
    readonly label: string;
    readonly data: Hex;
    readonly code: FriendlyError["code"];
    readonly title: string;
    readonly hint?: string;
  }> = [
    {
      label: "HoldExpired names the deadline",
      data: encodeErrorResult({abi: fiduciaAbi, errorName: "HoldExpired", args: [3n, EXPIRY]}),
      code: "hold_expired",
      title:
        "Hold #3 expired on 3 December 2025 at 14:02 UTC, so it can only be returned to the payer now.",
    },
    {
      label: "HoldNotYetExpired names the deadline",
      data: encodeErrorResult({abi: fiduciaAbi, errorName: "HoldNotYetExpired", args: [9n, EXPIRY]}),
      code: "hold_not_yet_expired",
      title: "Hold #9 doesn't expire until 3 December 2025 at 14:02 UTC.",
    },
    {
      label: "HoldNotActive names the state it is actually in",
      data: encodeErrorResult({abi: fiduciaAbi, errorName: "HoldNotActive", args: [4n, 3]}),
      code: "hold_not_active",
      title: "Hold #4 was voided — the remaining funds already went back to the payer.",
    },
    {
      label: "CaptureExceedsRemaining quotes both amounts in tUSD8",
      data: encodeErrorResult({
        abi: fiduciaAbi,
        errorName: "CaptureExceedsRemaining",
        args: [2n, 61_000_000n, 60_000_000n],
      }),
      code: "capture_exceeds_remaining",
      title: "Hold #2 has only 60.00 tUSD8 left, but the capture asked for 61.00 tUSD8.",
    },
    {
      label: "ExceedsPerCaptureCap quotes the cap",
      data: encodeErrorResult({
        abi: fiduciaAbi,
        errorName: "ExceedsPerCaptureCap",
        args: [75_000_000n, 60_000_000n],
      }),
      code: "mandate_cap_exceeded",
      title: "That capture of 75.00 tUSD8 is over the agent's 60.00 tUSD8 per-capture limit.",
    },
    {
      label: "ExceedsTotalCap quotes the running total",
      data: encodeErrorResult({
        abi: fiduciaAbi,
        errorName: "ExceedsTotalCap",
        args: [160_000_000n, 150_000_000n],
      }),
      code: "mandate_cap_exceeded",
      title:
        "That capture would take the agent to 160.00 tUSD8, past its 150.00 tUSD8 lifetime cap.",
    },
    {
      label: "MandateHasExpired names the agent and the date",
      data: encodeErrorResult({
        abi: fiduciaAbi,
        errorName: "MandateHasExpired",
        args: [MERCHANT, AGENT, EXPIRY],
      }),
      code: "mandate_expired",
      title: "The mandate for 0x3333…3333 expired on 3 December 2025 at 14:02 UTC.",
    },
    {
      label: "MandateIsRevoked names the agent",
      data: encodeErrorResult({
        abi: fiduciaAbi,
        errorName: "MandateIsRevoked",
        args: [MERCHANT, AGENT],
      }),
      code: "mandate_revoked",
      title: "The mandate for 0x3333…3333 was revoked.",
    },
    {
      label: "NotAuthorizedToCapture names the caller",
      data: encodeErrorResult({
        abi: fiduciaAbi,
        errorName: "NotAuthorizedToCapture",
        args: [5n, AGENT],
      }),
      code: "not_authorized_to_capture",
      title:
        "0x3333…3333 can't capture hold #5 — it isn't the merchant and holds no mandate from them.",
    },
    {
      label: "AgentMayNotClose explains that an agent is capture-only",
      data: encodeErrorResult({abi: fiduciaAbi, errorName: "AgentMayNotClose", args: [5n, AGENT]}),
      code: "agent_may_not_close",
      title:
        "0x3333…3333 may capture hold #5, but only the merchant can close it and release the remainder.",
      hint: "Closing discards the merchant's remaining authorization, so it is the merchant's decision. To settle in full as an agent, capture the exact remaining amount — that closes the hold without discarding anything.",
    },
    {
      label: "NotMerchant names the hold and the connected account",
      data: encodeErrorResult({abi: fiduciaAbi, errorName: "NotMerchant", args: [6n, AGENT]}),
      code: "not_merchant",
      title: "Only the merchant on hold #6 can do that.",
      hint: "You're connected as 0x3333…3333. Once the hold expires, anyone can reclaim it for the payer.",
    },
    {
      label: "NotPayer names the hold",
      data: encodeErrorResult({abi: fiduciaAbi, errorName: "NotPayer", args: [6n, AGENT]}),
      code: "not_payer",
      title: "Only the payer who opened hold #6 can do that.",
    },
    {
      label: "ExpiryInPast names both clocks",
      data: encodeErrorResult({
        abi: fiduciaAbi,
        errorName: "ExpiryInPast",
        args: [EXPIRY, EXPIRY + 60n],
      }),
      code: "invalid_expiry",
      title: "That expiry (3 December 2025 at 14:02 UTC) is already in the past.",
      hint: "The network clock says it is 3 December 2025 at 14:03 UTC. Pick a time after that, with a few minutes of headroom.",
    },
    {
      label: "ExpiryTooFar names the latest acceptable expiry",
      data: encodeErrorResult({
        abi: fiduciaAbi,
        errorName: "ExpiryTooFar",
        args: [EXPIRY + 86_400n, EXPIRY],
      }),
      code: "invalid_expiry",
      title: "A hold can run for at most 30 days, so 4 December 2025 at 14:02 UTC is too far out.",
      hint: "The latest expiry the vault accepts right now is 3 December 2025 at 14:02 UTC.",
    },
    {
      label: "InvalidMandateCaps quotes the caps that clashed",
      data: encodeErrorResult({
        abi: fiduciaAbi,
        errorName: "InvalidMandateCaps",
        args: [200_000_000n, 150_000_000n],
      }),
      code: "invalid_mandate",
      title:
        "Those mandate limits don't work: 200.00 tUSD8 per capture against a 150.00 tUSD8 total.",
    },
    {
      label: "SafeERC20FailedOperation is the missing-approval case",
      data: encodeErrorResult({
        abi: fiduciaAbi,
        errorName: "SafeERC20FailedOperation",
        args: [MERCHANT],
      }),
      code: "token_transfer_failed",
      title: "The tUSD8 transfer was rejected.",
    },
    {
      label: "AmountTooLarge blames the decimals",
      data: encodeErrorResult({
        abi: fiduciaAbi,
        errorName: "AmountTooLarge",
        args: [10n ** 30n],
      }),
      code: "invalid_amount",
      title: "That amount is too large for the vault to record.",
      hint: "tUSD8 has 6 decimals, not 18 — this is almost always a parseEther mistake. Use tusd8() instead.",
    },
  ];

  it.each(cases)("$label", ({data, code, title, hint}) => {
    const friendly = humanizeTxError(revert(data));
    expect(friendly.code).toBe(code);
    expect(friendly.title).toBe(title);
    if (hint !== undefined) expect(friendly.hint).toBe(hint);
  });
});

describe("revert extraction", () => {
  it("pulls the name and the decoded arguments back out", () => {
    const data = encodeErrorResult({abi: fiduciaAbi, errorName: "HoldExpired", args: [3n, EXPIRY]});
    expect(extractRevert(revert(data))).toBe("HoldExpired");
    expect(extractRevertDetail(revert(data))).toEqual({
      name: "HoldExpired",
      args: [3n, EXPIRY],
    });
  });

  it("walks down a wrapped error, the way viem nests them in practice", () => {
    const data = encodeErrorResult({abi: fiduciaAbi, errorName: "ZeroAmount", args: []});
    const wrapped = new BaseError("Execution reverted.", {cause: revert(data)});
    expect(extractRevert(wrapped)).toBe("ZeroAmount");
    expect(humanizeTxError(wrapped).title).toBe("Enter an amount above zero.");
  });

  it("returns undefined for things that are not reverts", () => {
    expect(extractRevert(new Error("boom"))).toBeUndefined();
    expect(extractRevertDetail("not even an error")).toBeUndefined();
  });
});

describe("describeFiduciaRevert", () => {
  it("is defined for every error in the ABI, even with no arguments", () => {
    for (const item of ERROR_ITEMS) {
      expect(describeFiduciaRevert(item.name), item.name).toBeDefined();
    }
  });

  it("degrades gracefully when the arguments are missing", () => {
    // A node that returns the selector but no data, or an older ABI, still has
    // to produce a readable sentence rather than "undefined".
    expect(describeFiduciaRevert("HoldExpired")).toEqual({
      code: "hold_expired",
      title: "That hold has expired, so it can only be returned to the payer now.",
      hint: "Anyone can call reclaim to send the remaining balance back to the payer — including you.",
    });
  });

  it("returns undefined for an error it does not know", () => {
    expect(describeFiduciaRevert("SomeFutureError")).toBeUndefined();
  });
});

describe("the generic branches still work", () => {
  it("user rejection", () => {
    expect(humanizeTxError(new UserRejectedRequestError(new Error("denied"))).code).toBe(
      "user_rejected",
    );
    expect(humanizeTxError(new Error("MetaMask Tx Signature: User rejected the request.")).code).toBe(
      "user_rejected",
    );
  });

  it("a receipt timeout is pending, not failed", () => {
    const friendly = humanizeTxError(new ReceiptTimeoutError(TX_HASH, 180_000));
    expect(friendly.code).toBe("pending_unknown");
    expect(friendly.title).toBe("Still confirming — we haven't lost your payment.");
  });

  it("gas is tQDAY, and says so", () => {
    const friendly = humanizeTxError(new Error("insufficient funds for gas * price + value"));
    expect(friendly.code).toBe("insufficient_gas");
    expect(friendly.hint).toContain("tQDAY pays gas");
  });

  it("token balance and allowance, which carry no error entries in erc20Abi", () => {
    expect(humanizeTxError(new Error("ERC20InsufficientBalance(...)")).code).toBe(
      "insufficient_balance",
    );
    expect(humanizeTxError(new Error("ERC20: insufficient allowance")).code).toBe(
      "insufficient_allowance",
    );
  });

  it("wrong network", () => {
    expect(
      humanizeTxError(new Error("The current chain does not match the target chain")).code,
    ).toBe("wrong_network");
  });

  it("an unrecognised revert still gets a de-camel-cased sentence", () => {
    const data = encodeErrorResult({abi: fiduciaAbi, errorName: "HoldExpired", args: [1n, 1n]});
    const unknownName = new ContractFunctionRevertedError({
      abi: [{type: "error", name: "SomeOtherVaultError", inputs: []}],
      data: "0x" as Hex,
      functionName: "capture",
      message: "SomeOtherVaultError",
    });
    // Sanity: real data still maps, so the fallback below is the only thing
    // being exercised.
    expect(humanizeTxError(revert(data)).code).toBe("hold_expired");
    const friendly = humanizeTxError(unknownName);
    expect(friendly.code).toBe("reverted");
    expect(friendly.title).toBe("Some other vault error.");
  });

  it("network trouble", () => {
    expect(humanizeTxError(new Error("fetch failed")).code).toBe("network");
  });

  it("falls back to a sentence, never a hex blob", () => {
    const friendly = humanizeTxError({weird: "0xdeadbeefdeadbeefdeadbeef"});
    expect(friendly.code).toBe("unknown");
    expect(friendly.title).toBe("Something went wrong with that transaction.");
    expect(friendly.raw).toContain("0xdeadbeef");
  });
});

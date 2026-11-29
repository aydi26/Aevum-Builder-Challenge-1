import {
  ContractFunctionRevertedError,
  UserRejectedRequestError,
  encodeErrorResult,
  type Abi,
} from "viem";
import {describe, expect, it} from "vitest";
import {
  fiduciaAbi,
  humanizeReadError,
  humanizeTxError,
  ReceiptTimeoutError,
} from "../src/index.js";

/**
 * `humanizeReadError` exists because the transaction vocabulary lies about a
 * read. These tests pin the one property that matters most and is easiest to
 * regress: **no read failure may be described as a transaction failure.**
 */
describe("humanizeReadError", () => {
  it("never says 'transaction' for any input", () => {
    // The regression this function was written for. A read has no transaction,
    // so telling a user one went wrong sends them looking for something that
    // does not exist — worse than a generic message.
    const inputs: unknown[] = [
      new Error("something unrecognisable"),
      new Error("fetch failed"),
      new Error("getaddrinfo ENOTFOUND rpc-test.qday.invalid"),
      new Error("HTTP request failed. Status: 503"),
      new Error("socket hang up"),
      new Error("timeout"),
      new ReceiptTimeoutError("0xabc", 1000),
      "a bare string",
      undefined,
      null,
      {unexpected: true},
      42,
    ];
    for (const input of inputs) {
      const {title, hint} = humanizeReadError(input);
      expect(`${title} ${hint ?? ""}`.toLowerCase()).not.toContain("transaction");
    }
  });

  it("replaces the transaction-flavoured unknown fallback", () => {
    const err = new Error("entirely unrecognisable failure mode");
    expect(humanizeTxError(err).title).toBe("Something went wrong with that transaction.");

    const read = humanizeReadError(err);
    expect(read.code).toBe("unknown");
    expect(read.title).toBe("Couldn't read that from the chain.");
    // A read costs nothing, so "retry" is always safe advice — unlike a send,
    // where retrying blind risks paying twice.
    expect(read.hint).toContain("retry");
  });

  it("keeps the raw payload for a details disclosure", () => {
    const err = new Error("the gory detail 0xdeadbeef");
    expect(humanizeReadError(err).raw).toContain("0xdeadbeef");
  });

  it("agrees with humanizeTxError on a network failure, but not on its advice", () => {
    const err = new Error("fetch failed");
    expect(humanizeReadError(err).code).toBe("network");
    expect(humanizeReadError(err).title).toBe(humanizeTxError(err).title);
    expect(humanizeReadError(err).hint).not.toBe(humanizeTxError(err).hint);
    expect(humanizeReadError(err).hint).toContain("costs nothing");
  });

  it("turns a receipt timeout into a read timeout rather than a pending send", () => {
    // Unreachable in practice, since a read has no receipt to wait for. But if a
    // caller does route one through here, "check the explorer before trying
    // again" would be advice about a transaction that never existed.
    const read = humanizeReadError(new ReceiptTimeoutError("0xabc", 5000));
    expect(read.code).toBe("network");
    expect(read.title).toContain("timed out");
    expect(read.hint).toContain("Nothing was sent");
  });

  it("passes a user rejection straight through", () => {
    // A wallet prompt can appear for a signature-gated read, and the existing
    // wording is already correct for it, so this must not be reworded.
    const err = new UserRejectedRequestError(new Error("denied"));
    expect(humanizeReadError(err).code).toBe("user_rejected");
    expect(humanizeReadError(err).title).toBe(humanizeTxError(err).title);
  });

  it("keeps a real revert's named error but corrects the framing", () => {
    // A read *can* revert — that is what eth_call simulation is for, and the
    // decoded name is the useful part. Only the hint needs changing, because
    // "nothing was charged" implies something might have been.
    //
    // Built through encodeErrorResult + ContractFunctionRevertedError rather
    // than faked: an object merely *named* ContractFunctionRevertedError is not
    // one, viem's `walk` would not match it, and the error would fall through to
    // the unknown branch — which is exactly how the first version of this test
    // managed to assert the wrong thing.
    const data = encodeErrorResult({
      abi: fiduciaAbi as unknown as Abi,
      errorName: "HoldExpired",
      args: [1n, 1796382309n],
    });
    const err = new ContractFunctionRevertedError({
      abi: fiduciaAbi as unknown as Abi,
      data,
      functionName: "capture",
    });

    const tx = humanizeTxError(err);
    const read = humanizeReadError(err);

    // `HoldExpired` gets its own bucket rather than the generic `reverted` one —
    // one code per vault rule, so a dashboard can tell "merchants keep
    // over-capturing" from "agents keep hitting their cap". The first version of
    // this test assumed `reverted` and was wrong about the library's design.
    expect(tx.code).toBe("hold_expired");
    expect(read.code).toBe("hold_expired");

    // The decoded name survives. Losing it would defeat the point of carrying
    // the error definitions in the ABI at all.
    expect(read.title).toBe(tx.title);
    expect(read.title.toLowerCase()).toContain("expired");

    // And its hint is already read-safe, so it passes through untouched —
    // rewriting it would throw away the most useful advice in the library.
    expect(read.hint).toBe(tx.hint);
    expect(read.hint).toContain("reclaim");
  });

  it("rewrites a send-framed hint that reaches a read anyway", () => {
    // The backstop, tested through the one revert that is framed for a send:
    // ReentrancyGuardReentrantCall's hint ends "Nothing was charged." A read
    // charges nothing by definition, so saying so implies something might have.
    const data = encodeErrorResult({
      abi: fiduciaAbi as unknown as Abi,
      errorName: "ReentrancyGuardReentrantCall",
      args: [],
    });
    const err = new ContractFunctionRevertedError({
      abi: fiduciaAbi as unknown as Abi,
      data,
      functionName: "capture",
    });

    expect(`${humanizeTxError(err).hint ?? ""}`).toContain("Nothing was charged");

    const read = humanizeReadError(err);
    expect(read.title).toBe(humanizeTxError(err).title); // the diagnosis survives
    expect(`${read.hint ?? ""}`.toLowerCase()).not.toContain("charg");
  });

  it("no revert in the ABI produces a read hint that mentions a charge", () => {
    // The property, asserted across every error the contract can raise, so a
    // hint added later cannot quietly reintroduce send framing.
    const errors = fiduciaAbi.filter((item) => item.type === "error");
    expect(errors.length).toBeGreaterThan(20);

    for (const item of errors) {
      const args = item.inputs.map((input, index) =>
        // Every error argument in this ABI is an address or an unsigned
        // integer, and TypeScript knows it from the const ABI — a `bool` branch
        // here is not defensive, it is unreachable code that fails typecheck.
        input.type === "address"
          ? (`0x${String(index + 1).repeat(40).slice(0, 40)}` as `0x${string}`)
          : 1n,
      );
      const data = encodeErrorResult({
        abi: fiduciaAbi as unknown as Abi,
        errorName: item.name,
        args,
      });
      const err = new ContractFunctionRevertedError({
        abi: fiduciaAbi as unknown as Abi,
        data,
        functionName: "capture",
      });
      const {title, hint} = humanizeReadError(err);
      const text = `${title} ${hint ?? ""}`.toLowerCase();
      expect(text, `${item.name} leaked send framing: ${text}`).not.toMatch(
        /charg|pay twice|was sent(?! and nothing is pending)/,
      );
      expect(text, `${item.name} said "transaction"`).not.toContain("transaction");
    }
  });

  it("is a pure function of its input", () => {
    const err = new Error("fetch failed");
    expect(humanizeReadError(err)).toEqual(humanizeReadError(err));
  });
});

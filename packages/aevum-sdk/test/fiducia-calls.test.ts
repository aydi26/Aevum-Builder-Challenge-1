import {decodeFunctionData, toFunctionSelector} from "viem";
import {describe, expect, it} from "vitest";
import {
  encodeAuthorize,
  encodeCapture,
  encodeCaptureAndClose,
  encodeGrantMandate,
  encodeIncreaseAuthorization,
  encodeReclaim,
  encodeRevokeMandate,
  encodeVoid,
  fiduciaAbi,
  type FiduciaCall,
} from "../src/fiducia.js";
import {tusd8} from "../src/tokens.js";
import {AGENT, EXPIRY, MERCHANT, VAULT} from "./fixtures.js";

/** Round-trip a built call back through the ABI. */
function decode(call: FiduciaCall): {functionName: string; args: readonly unknown[]} {
  const {functionName, args} = decodeFunctionData({abi: fiduciaAbi, data: call.data});
  return {functionName, args: args ?? []};
}

describe("calldata builders", () => {
  it("always addresses the vault it was given", () => {
    const calls = [
      encodeAuthorize(VAULT, {merchant: MERCHANT, amount: tusd8("200"), expiry: EXPIRY}),
      encodeIncreaseAuthorization(VAULT, {id: 1n, extra: tusd8("50")}),
      encodeCapture(VAULT, {id: 1n, amount: tusd8("140")}),
      encodeCaptureAndClose(VAULT, {id: 1n, amount: tusd8("140")}),
      encodeVoid(VAULT, {id: 1n}),
      encodeReclaim(VAULT, {id: 1n}),
      encodeGrantMandate(VAULT, {
        agent: AGENT,
        perCaptureCap: tusd8("60"),
        totalCap: tusd8("150"),
        expiry: EXPIRY,
      }),
      encodeRevokeMandate(VAULT, {agent: AGENT}),
    ];
    for (const call of calls) {
      expect(call.to).toBe(VAULT);
      expect(call.data.startsWith("0x")).toBe(true);
    }
    // Eight distinct mutations, eight distinct selectors.
    expect(new Set(calls.map((c) => c.data.slice(0, 10))).size).toBe(8);
  });

  it("encodes authorize with the amount in 6-decimal base units", () => {
    const call = encodeAuthorize(VAULT, {
      merchant: MERCHANT,
      amount: tusd8("200"),
      expiry: EXPIRY,
    });
    expect(call.data.slice(0, 10)).toBe(
      toFunctionSelector("authorize(address,uint256,uint64)"),
    );
    expect(decode(call)).toEqual({
      functionName: "authorize",
      args: [MERCHANT, 200_000_000n, EXPIRY],
    });
  });

  it("encodes increaseAuthorization", () => {
    expect(decode(encodeIncreaseAuthorization(VAULT, {id: 7n, extra: tusd8("12.50")}))).toEqual({
      functionName: "increaseAuthorization",
      args: [7n, 12_500_000n],
    });
  });

  it("encodes capture and captureAndClose to different selectors", () => {
    const capture = encodeCapture(VAULT, {id: 7n, amount: tusd8("140")});
    const close = encodeCaptureAndClose(VAULT, {id: 7n, amount: tusd8("140")});
    expect(decode(capture)).toEqual({functionName: "capture", args: [7n, 140_000_000n]});
    expect(decode(close)).toEqual({functionName: "captureAndClose", args: [7n, 140_000_000n]});
    expect(capture.data).not.toBe(close.data);
  });

  it("encodes void and reclaim", () => {
    expect(decode(encodeVoid(VAULT, {id: 7n}))).toEqual({functionName: "void", args: [7n]});
    expect(decode(encodeReclaim(VAULT, {id: 7n}))).toEqual({functionName: "reclaim", args: [7n]});
  });

  it("encodes grantMandate with uint128 caps", () => {
    expect(
      decode(
        encodeGrantMandate(VAULT, {
          agent: AGENT,
          perCaptureCap: tusd8("60"),
          totalCap: tusd8("150"),
          expiry: EXPIRY,
        }),
      ),
    ).toEqual({
      functionName: "grantMandate",
      args: [AGENT, 60_000_000n, 150_000_000n, EXPIRY],
    });
  });

  it("encodes revokeMandate", () => {
    expect(decode(encodeRevokeMandate(VAULT, {agent: AGENT}))).toEqual({
      functionName: "revokeMandate",
      args: [AGENT],
    });
  });
});

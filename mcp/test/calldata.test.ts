import {
  AEVUM_CHAIN_ID,
  encodeAuthorize,
  encodeCapture,
  encodeGrantMandate,
  encodeRevokeMandate,
  encodeVoid,
} from "@aevum/sdk";
import {hexToBigInt} from "viem";
import {describe, expect, it} from "vitest";
import {
  AGENT,
  MERCHANT,
  PAYER,
  VAULT,
  call,
  connectedServer,
  payload,
  stubClient,
} from "./harness.js";

/**
 * The build tools must encode exactly what the SDK encodes.
 *
 * This is the test that stops the MCP surface drifting from `@aevum/sdk`. The
 * SDK's encoders are already checked against the compiled artifact by the SDK's
 * own `abi-drift` test, so pinning these bytes to them transitively pins them
 * to the deployed contract. If someone ever hand-rolls an `encodeFunctionData`
 * in a tool handler, or swaps an argument order, this fails.
 */

const EXPIRY = BigInt(Math.floor(Date.now() / 1000) + 3600);
const ESTIMATED_GAS = 90_000n;

/** A fake node: enough to estimate gas and price fees, nothing more. */
function buildStub() {
  return stubClient(async (req) => {
    switch (req.method) {
      case "eth_chainId":
        return `0x${AEVUM_CHAIN_ID.toString(16)}`;
      case "eth_estimateGas":
        return `0x${ESTIMATED_GAS.toString(16)}`;
      case "eth_maxPriorityFeePerGas":
        return "0x3b9aca00"; // 1 gwei, as measured on Aevum
      case "eth_getBlockByNumber":
        return {
          number: "0x410dae",
          hash: `0x${"11".repeat(32)}`,
          parentHash: `0x${"22".repeat(32)}`,
          timestamp: "0x6b129e65",
          baseFeePerGas: "0x7", // 7 wei, as measured on Aevum
          gasLimit: "0x1c9c380",
          gasUsed: "0x5208",
          miner: MERCHANT,
          difficulty: "0x0",
          totalDifficulty: "0x0",
          extraData: "0x",
          logsBloom: `0x${"00".repeat(256)}`,
          mixHash: `0x${"00".repeat(32)}`,
          nonce: "0x0000000000000000",
          receiptsRoot: `0x${"33".repeat(32)}`,
          sha3Uncles: `0x${"44".repeat(32)}`,
          size: "0x220",
          stateRoot: `0x${"55".repeat(32)}`,
          transactionsRoot: `0x${"66".repeat(32)}`,
          transactions: [],
          uncles: [],
        };
      case "eth_call":
        // balanceOf / allowance for the authorize preflight: plenty of both.
        return `0x${"f".repeat(64)}`;
      default:
        throw new Error(`unexpected RPC call ${req.method}`);
    }
  });
}

type Built = {
  transaction: {to: string; data: string; value: string; chainId: number; gas: string};
  from: string;
  signed: boolean;
  gasEstimate: {units: string; source: string};
};

async function build(name: string, args: Record<string, unknown>): Promise<Built> {
  const client = await connectedServer({client: buildStub()});
  const result = await call(client, name, args);
  expect(result.isError, `${name} failed: ${result.text}`).toBe(false);
  return payload(result) as unknown as Built;
}

describe("build tools encode what the SDK's encoders encode", () => {
  it("fiducia_build_authorize matches encodeAuthorize", async () => {
    const built = await build("fiducia_build_authorize", {
      merchant: MERCHANT,
      amount: "200000000",
      expiry: EXPIRY.toString(),
      from: PAYER,
    });
    const expected = encodeAuthorize(VAULT, {
      merchant: MERCHANT,
      amount: 200_000_000n,
      expiry: EXPIRY,
    });
    expect(built.transaction.to).toBe(expected.to);
    expect(built.transaction.data).toBe(expected.data);
  });

  it("fiducia_build_capture matches encodeCapture", async () => {
    const built = await build("fiducia_build_capture", {
      id: 2,
      amount: "550000",
      from: MERCHANT,
    });
    const expected = encodeCapture(VAULT, {id: 2n, amount: 550_000n});
    expect(built.transaction.to).toBe(expected.to);
    expect(built.transaction.data).toBe(expected.data);
  });

  it("fiducia_build_void matches encodeVoid", async () => {
    const built = await build("fiducia_build_void", {id: 7, from: MERCHANT});
    const expected = encodeVoid(VAULT, {id: 7n});
    expect(built.transaction.to).toBe(expected.to);
    expect(built.transaction.data).toBe(expected.data);
  });

  it("fiducia_build_grant_mandate matches encodeGrantMandate", async () => {
    const built = await build("fiducia_build_grant_mandate", {
      agent: AGENT,
      perCaptureCap: "250000",
      totalCap: "500000",
      expiry: EXPIRY.toString(),
      from: MERCHANT,
    });
    const expected = encodeGrantMandate(VAULT, {
      agent: AGENT,
      perCaptureCap: 250_000n,
      totalCap: 500_000n,
      expiry: EXPIRY,
    });
    expect(built.transaction.to).toBe(expected.to);
    expect(built.transaction.data).toBe(expected.data);
  });

  it("fiducia_build_revoke_mandate matches encodeRevokeMandate", async () => {
    const built = await build("fiducia_build_revoke_mandate", {agent: AGENT, from: MERCHANT});
    const expected = encodeRevokeMandate(VAULT, {agent: AGENT});
    expect(built.transaction.to).toBe(expected.to);
    expect(built.transaction.data).toBe(expected.data);
  });

  it("encodes a 6-decimal amount as base units, not as 18-decimal wei", async () => {
    // "1000000" is one tUSD8. The calldata word must be 0xf4240, not 1e18.
    const built = await build("fiducia_build_capture", {id: 1, amount: "1000000", from: MERCHANT});
    const amountWord = `0x${built.transaction.data.slice(10 + 64)}`;
    expect(hexToBigInt(amountWord as `0x${string}`)).toBe(1_000_000n);
  });
});

describe("the unsigned transaction object", () => {
  it("has exactly the five documented fields, on chain 44005, carrying no value", async () => {
    const built = await build("fiducia_build_capture", {id: 1, amount: "100000", from: MERCHANT});
    expect(Object.keys(built.transaction).sort()).toEqual([
      "chainId",
      "data",
      "gas",
      "to",
      "value",
    ]);
    expect(built.transaction.chainId).toBe(AEVUM_CHAIN_ID);
    expect(built.transaction.value).toBe("0x0");
    expect(built.transaction.to).toBe(VAULT);
  });

  it("says plainly that nothing was signed, and who has to sign it", async () => {
    const built = await build("fiducia_build_void", {id: 1, from: MERCHANT});
    expect(built.signed).toBe(false);
    expect(built.from).toBe(MERCHANT);
  });

  it("buffers the node's gas estimate by 20%", async () => {
    const built = await build("fiducia_build_void", {id: 1, from: MERCHANT});
    expect(built.gasEstimate.units).toBe(((ESTIMATED_GAS * 120n) / 100n).toString());
    expect(hexToBigInt(built.transaction.gas as `0x${string}`)).toBe(
      (ESTIMATED_GAS * 120n) / 100n,
    );
    expect(built.gasEstimate.source).toMatch(/eth_estimateGas/);
  });

  it("uses a caller-supplied gas limit verbatim, without estimating", async () => {
    const built = await build("fiducia_build_void", {id: 1, from: MERCHANT, gas: 123456});
    expect(built.gasEstimate.units).toBe("123456");
    expect(built.gasEstimate.source).toMatch(/supplied by the caller/);
    expect(hexToBigInt(built.transaction.gas as `0x${string}`)).toBe(123_456n);
  });
});

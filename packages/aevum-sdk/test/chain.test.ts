import {describe, expect, it} from "vitest";
import {
  AEVUM_CHAIN_ID,
  AEVUM_EXPLORER_URL,
  AEVUM_RPC_URL,
  aevumAddChainParams,
  aevumTestnet,
} from "../src/index.js";

/**
 * These are the constants every other consumer trusts without checking, which
 * is exactly why they need checking here.
 *
 * `aevumAddChainParams.chainId` was hand-written as `"0xABD5"` with a `// 44005`
 * comment beside it. `0xABD5` is 43989. A wallet handed that payload adds a
 * network that does not exist, and every transaction afterwards fails on a
 * chain mismatch the user has no way to diagnose — a bug that costs an hour to
 * find and one character to fix.
 */
describe("Aevum chain constants", () => {
  it("expresses the same chain id as hex and as a number", () => {
    // The real assertion. Parsing the hex back is what catches a typo, where
    // comparing two hand-written strings to each other would not.
    expect(Number.parseInt(aevumAddChainParams.chainId, 16)).toBe(AEVUM_CHAIN_ID);
    expect(aevumAddChainParams.chainId).toBe("0xABE5");
    expect(AEVUM_CHAIN_ID).toBe(44005);
  });

  it("matches the chain id the live node reports", () => {
    // Recorded rather than fetched: this suite must pass offline and in CI with
    // no network. `eth_chainId` on https://rpc-test.qday.info returns "0xabe5";
    // `pnpm check:network` is the executable version of this assertion.
    const observedFromNode = "0xabe5";
    expect(Number.parseInt(observedFromNode, 16)).toBe(AEVUM_CHAIN_ID);
  });

  it("keeps the viem chain definition and the loose constants in step", () => {
    expect(aevumTestnet.id).toBe(AEVUM_CHAIN_ID);
    expect(aevumTestnet.rpcUrls.default.http[0]).toBe(AEVUM_RPC_URL);
    expect(aevumTestnet.blockExplorers?.default.url).toBe(AEVUM_EXPLORER_URL);
    expect(aevumAddChainParams.rpcUrls[0]).toBe(AEVUM_RPC_URL);
    expect(aevumAddChainParams.blockExplorerUrls[0]).toBe(AEVUM_EXPLORER_URL);
  });

  it("declares tQDAY with 18 decimals, not the token's 6", () => {
    // Gas is tQDAY and the money is tUSD8. Conflating their decimals is the
    // 10^12 error this SDK exists to prevent, and the chain definition is one
    // of the places it could hide.
    expect(aevumTestnet.nativeCurrency.decimals).toBe(18);
    expect(aevumTestnet.nativeCurrency.symbol).toBe("tQDAY");
    expect(aevumAddChainParams.nativeCurrency.decimals).toBe(18);
    expect(aevumAddChainParams.nativeCurrency.symbol).toBe("tQDAY");
  });

  it("publishes no WebSocket transport, because none exists", () => {
    // `eth_subscribe` on this node returns
    // {"code":-32000,"message":"notifications not supported"}. A `webSocket`
    // entry here would make viem silently prefer a dead transport, so its
    // absence is a deliberate property worth pinning.
    expect(aevumTestnet.rpcUrls.default).not.toHaveProperty("webSocket");
    expect(aevumTestnet.rpcUrls.public).not.toHaveProperty("webSocket");
  });

  it("is marked as a testnet", () => {
    expect(aevumTestnet.testnet).toBe(true);
  });

  it("uses https for every published endpoint", () => {
    for (const url of [
      AEVUM_RPC_URL,
      AEVUM_EXPLORER_URL,
      ...aevumAddChainParams.rpcUrls,
      ...aevumAddChainParams.blockExplorerUrls,
    ]) {
      expect(url).toMatch(/^https:\/\//);
    }
  });
});

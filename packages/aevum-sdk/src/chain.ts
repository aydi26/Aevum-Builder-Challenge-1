import {defineChain, type Chain} from "viem";

/**
 * Aevum Testnet — the official testnet of QDay.io.
 *
 * Verified live against the node (see docs/AEVUM.md):
 *   chain id 44005, client `cdk-erigon/2.0-qday-v2.61.19-validium`.
 *
 * There is deliberately **no `webSocket` entry**: QDay publishes no public WS
 * endpoint, so every subscription in this codebase is HTTPS polling. Adding a
 * `ws://` guess here would make viem silently prefer a dead transport.
 */
// The explicit `Chain` annotation is load-bearing: without it, TS cannot name
// the inferred type when emitting declarations from a pnpm-symlinked viem
// (TS2742), and `pnpm build` fails for consumers of this package.
export const aevumTestnet: Chain = defineChain({
  id: 44005,
  name: "Aevum Testnet",
  nativeCurrency: {
    name: "Test QDAY",
    symbol: "tQDAY",
    decimals: 18,
  },
  rpcUrls: {
    default: {http: ["https://rpc-test.qday.info"]},
    public: {http: ["https://rpc-test.qday.info"]},
  },
  blockExplorers: {
    default: {
      name: "QDay Explorer",
      url: "https://explorer-test.qday.info",
    },
  },
  testnet: true,
});

export const AEVUM_CHAIN_ID = 44005 as const;
export const AEVUM_RPC_URL = "https://rpc-test.qday.info" as const;
export const AEVUM_EXPLORER_URL = "https://explorer-test.qday.info" as const;
export const AEVUM_FAUCET_URL = "https://faucet.qday.info/en" as const;

/** EIP-3085 payload, for `wallet_addEthereumChain` in a browser wallet. */
export const aevumAddChainParams = {
  chainId: "0xABD5", // 44005
  chainName: "Aevum Testnet",
  nativeCurrency: {name: "Test QDAY", symbol: "tQDAY", decimals: 18},
  rpcUrls: [AEVUM_RPC_URL],
  blockExplorerUrls: [AEVUM_EXPLORER_URL],
} as const;

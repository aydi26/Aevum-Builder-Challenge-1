/**
 * @aevum/sdk — a small, MIT-licensed toolkit for building on the Aevum testnet
 * (the official testnet of QDay.io).
 *
 * Built for Aevum Builder Challenge #1 and deliberately kept dependency-light
 * (viem only) so other builders can drop it into any stack. See README.md.
 */

export {
  AEVUM_CHAIN_ID,
  AEVUM_EXPLORER_URL,
  AEVUM_FAUCET_URL,
  AEVUM_RPC_URL,
  aevumAddChainParams,
  aevumTestnet,
} from "./chain.js";

export {TUSD8, erc20Abi, formatTusd8, labelTusd8, tusd8} from "./tokens.js";

export {
  DEFAULT_POLLING_INTERVAL,
  ReceiptTimeoutError,
  createAevumPublicClient,
  createAevumWalletClient,
  waitForReceiptResilient,
  type AevumPublicClient,
  type AevumWalletClient,
  type ReceiptProgress,
} from "./client.js";

export {explorer, shortenHex} from "./explorer.js";

export {extractRevert, humanizeTxError, type FriendlyError} from "./errors.js";

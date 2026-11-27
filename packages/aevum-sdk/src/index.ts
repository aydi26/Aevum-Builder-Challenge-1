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
  AEVUM_DEPLOYMENTS,
  InvalidVaultAddressError,
  PREAUTH_VAULT,
  resolveVaultAddress,
} from "./deployments.js";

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

export {
  describeHold8Revert,
  extractRevert,
  extractRevertDetail,
  humanizeReadError,
  humanizeTxError,
  type FriendlyError,
  type FriendlyRevert,
} from "./errors.js";

/* ───────────────────────── Hold8 / PreAuthVault ───────────────────────── */

export {
  // abi + enum
  HoldState,
  Hold8ExpiryError,
  MAX_HOLD_DURATION,
  hold8Abi,
  holdStateFromName,
  holdStateLabel,
  toHoldState,
  // time
  assertValidExpiry,
  expiryFromNow,
  formatExpiry,
  nowSeconds,
  // reads
  readHold,
  readHolds,
  readMandate,
  readMandateHeadroom,
  readNextHoldId,
  readRemaining,
  readSolvency,
  readStats,
  readVaultToken,
  // predicates
  canCapture,
  canCaptureAndClose,
  canClose,
  canIncreaseAuthorization,
  canReclaim,
  canVoid,
  capturableAmount,
  explainHoldNotActive,
  isActive,
  isExpired,
  isTerminal,
  // calldata
  encodeAuthorize,
  encodeCapture,
  encodeCaptureAndClose,
  encodeGrantMandate,
  encodeIncreaseAuthorization,
  encodeReclaim,
  encodeRevokeMandate,
  encodeVoid,
  // types
  type Hold,
  type Hold8Call,
  type Hold8Check,
  type Hold8Reader,
  type HoldStateName,
  type HoldStateValue,
  type Mandate,
  type Solvency,
  type Stats,
} from "./hold8.js";

export {
  DEFAULT_LOG_CHUNK_SPAN,
  HOLD8_EVENT_NAMES,
  HOLD8_RELEASE_EVENT_NAMES,
  Hold8BlockRangeError,
  Hold8LogScanError,
  MAX_LOG_BLOCK_SPAN,
  MIN_LOG_CHUNK_SPAN,
  fetchHold8Logs,
  fetchHold8LogsInBlock,
  hold8EventsFromLogs,
  hold8EventsFromReceipt,
  watchHold8Events,
  type AuthorizationIncreasedEvent,
  type FetchHold8LogsOptions,
  type FetchHold8LogsResult,
  type Hold8Event,
  type Hold8EventClient,
  type Hold8EventMeta,
  type Hold8EventName,
  type Hold8FilterClient,
  type Hold8LogReader,
  type Hold8Subscription,
  type Hold8Transport,
  type HoldAuthorizedEvent,
  type HoldCapturedEvent,
  type HoldReclaimedEvent,
  type HoldVoidedEvent,
  type MandateGrantedEvent,
  type MandateRevokedEvent,
  type RemainderReleasedEvent,
  type WatchHold8EventsOptions,
} from "./events.js";

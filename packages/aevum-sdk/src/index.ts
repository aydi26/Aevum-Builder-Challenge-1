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
  describeFiduciaRevert,
  extractRevert,
  extractRevertDetail,
  humanizeReadError,
  humanizeTxError,
  type FriendlyError,
  type FriendlyRevert,
} from "./errors.js";

/* ───────────────────────── Fiducia / PreAuthVault ───────────────────────── */

export {
  // abi + enum
  HoldState,
  FiduciaExpiryError,
  MAX_HOLD_DURATION,
  fiduciaAbi,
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
  type FiduciaCall,
  type FiduciaCheck,
  type FiduciaReader,
  type HoldStateName,
  type HoldStateValue,
  type Mandate,
  type Solvency,
  type Stats,
} from "./fiducia.js";

export {
  DEFAULT_LOG_CHUNK_SPAN,
  FIDUCIA_EVENT_NAMES,
  FIDUCIA_RELEASE_EVENT_NAMES,
  FiduciaBlockRangeError,
  FiduciaLogScanError,
  MAX_LOG_BLOCK_SPAN,
  MIN_LOG_CHUNK_SPAN,
  fetchFiduciaLogs,
  fetchFiduciaLogsInBlock,
  fiduciaEventsFromLogs,
  fiduciaEventsFromReceipt,
  watchFiduciaEvents,
  type AuthorizationIncreasedEvent,
  type FetchFiduciaLogsOptions,
  type FetchFiduciaLogsResult,
  type FiduciaEvent,
  type FiduciaEventClient,
  type FiduciaEventMeta,
  type FiduciaEventName,
  type FiduciaFilterClient,
  type FiduciaLogReader,
  type FiduciaSubscription,
  type FiduciaTransport,
  type HoldAuthorizedEvent,
  type HoldCapturedEvent,
  type HoldReclaimedEvent,
  type HoldVoidedEvent,
  type MandateGrantedEvent,
  type MandateRevokedEvent,
  type RemainderReleasedEvent,
  type WatchFiduciaEventsOptions,
} from "./events.js";

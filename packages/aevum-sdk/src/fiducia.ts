import {encodeFunctionData, type Address, type Hex, type PublicClient} from "viem";
import {shortenHex} from "./explorer.js";
import {labelTusd8} from "./tokens.js";

/**
 * Fiducia / `PreAuthVault` bindings — authorize, capture and void for tUSD8.
 *
 * This module is the typed surface over the vault: the ABI, the structs, the
 * read helpers, client-side previews of every revert, and calldata builders.
 * It deliberately knows nothing about React, wagmi or a signer, so a keeper
 * script and a browser app can share it.
 *
 * **The contract is the authority.** Every `can*` function here is a *preview*
 * computed from a snapshot of chain state, mirroring the contract's revert
 * order so a UI can disable a button and say why. It can be stale by a block,
 * and it cannot see the token balance or allowance. Always let the transaction
 * be the final word — never treat `{ok: true}` as a guarantee.
 */

/*//////////////////////////////////////////////////////////////
                                  ABI
//////////////////////////////////////////////////////////////*/

/**
 * The vault ABI, hand-formatted from `contracts/out/PreAuthVault.sol/PreAuthVault.json`.
 *
 * Committed as TypeScript rather than imported as JSON on purpose: a JSON
 * import would force `resolveJsonModule` into every consumer's tsconfig and
 * require a bundler that handles JSON. `test/abi-drift.test.ts` diffs this
 * literal against the compiled artifact, so it cannot silently fall behind the
 * contract.
 *
 * **Every `error` entry has to stay in here.** `extractRevert()` in `errors.ts`
 * resolves a custom error's *name* out of the ABI; drop the error definitions
 * and every revert degrades to unreadable hex, which is the one thing this SDK
 * exists to prevent. That includes the two inherited from OpenZeppelin
 * (`ReentrancyGuardReentrantCall`, `SafeERC20FailedOperation`) — a missing
 * tUSD8 approval surfaces as the latter, so it is not optional either.
 */
export const fiduciaAbi = [
  // ── CONSTRUCTOR ─────────────────────────────────────────────────────────────
  {type: "constructor", stateMutability: "nonpayable", inputs: [{name: "token_", type: "address"}]},

  // ── MUTATIONS — payer, merchant, keeper and mandate operations ──────────────
  {
    type: "function",
    name: "authorize",
    stateMutability: "nonpayable",
    inputs: [
      {name: "merchant", type: "address"},
      {name: "amount", type: "uint256"},
      {name: "expiry", type: "uint64"},
    ],
    outputs: [{name: "id", type: "uint256"}],
  },
  {
    type: "function",
    name: "increaseAuthorization",
    stateMutability: "nonpayable",
    inputs: [
      {name: "id", type: "uint256"},
      {name: "extra", type: "uint256"},
    ],
    outputs: [],
  },
  {
    type: "function",
    name: "capture",
    stateMutability: "nonpayable",
    inputs: [
      {name: "id", type: "uint256"},
      {name: "amount", type: "uint256"},
    ],
    outputs: [],
  },
  {
    type: "function",
    name: "captureAndClose",
    stateMutability: "nonpayable",
    inputs: [
      {name: "id", type: "uint256"},
      {name: "amount", type: "uint256"},
    ],
    outputs: [],
  },
  {
    type: "function",
    name: "void",
    stateMutability: "nonpayable",
    inputs: [{name: "id", type: "uint256"}],
    outputs: [],
  },
  {
    type: "function",
    name: "reclaim",
    stateMutability: "nonpayable",
    inputs: [{name: "id", type: "uint256"}],
    outputs: [],
  },
  {
    type: "function",
    name: "grantMandate",
    stateMutability: "nonpayable",
    inputs: [
      {name: "agent", type: "address"},
      {name: "perCaptureCap", type: "uint128"},
      {name: "totalCap", type: "uint128"},
      {name: "expiry", type: "uint64"},
    ],
    outputs: [],
  },
  {
    type: "function",
    name: "revokeMandate",
    stateMutability: "nonpayable",
    inputs: [{name: "agent", type: "address"}],
    outputs: [],
  },

  // ── VIEWS ───────────────────────────────────────────────────────────────────
  {
    type: "function",
    name: "asset",
    stateMutability: "view",
    inputs: [],
    outputs: [{name: "", type: "address"}],
  },
  {
    type: "function",
    name: "getHold",
    stateMutability: "view",
    inputs: [{name: "id", type: "uint256"}],
    outputs: [
      {
        name: "",
        type: "tuple",
        components: [
          {name: "payer", type: "address"},
          {name: "expiry", type: "uint64"},
          {name: "state", type: "uint8"},
          {name: "merchant", type: "address"},
          {name: "amount", type: "uint128"},
          {name: "captured", type: "uint128"},
        ],
      },
    ],
  },
  {
    type: "function",
    name: "getMandate",
    stateMutability: "view",
    inputs: [
      {name: "merchant", type: "address"},
      {name: "agent", type: "address"},
    ],
    outputs: [
      {
        name: "",
        type: "tuple",
        components: [
          {name: "perCaptureCap", type: "uint128"},
          {name: "totalCap", type: "uint128"},
          {name: "spent", type: "uint128"},
          {name: "expiry", type: "uint64"},
          {name: "revoked", type: "bool"},
        ],
      },
    ],
  },
  {
    type: "function",
    name: "mandateHeadroom",
    stateMutability: "view",
    inputs: [
      {name: "merchant", type: "address"},
      {name: "agent", type: "address"},
    ],
    outputs: [{name: "", type: "uint128"}],
  },
  {
    type: "function",
    name: "MAX_HOLD_DURATION",
    stateMutability: "view",
    inputs: [],
    outputs: [{name: "", type: "uint64"}],
  },
  {
    type: "function",
    name: "maxHoldDuration",
    stateMutability: "pure",
    inputs: [],
    outputs: [{name: "", type: "uint64"}],
  },
  {
    type: "function",
    name: "nextHoldId",
    stateMutability: "view",
    inputs: [],
    outputs: [{name: "", type: "uint256"}],
  },
  {
    type: "function",
    name: "remaining",
    stateMutability: "view",
    inputs: [{name: "id", type: "uint256"}],
    outputs: [{name: "", type: "uint128"}],
  },
  {
    type: "function",
    name: "solvency",
    stateMutability: "view",
    inputs: [],
    outputs: [
      {name: "balance", type: "uint256"},
      {name: "owed", type: "uint256"},
      {name: "healthy", type: "bool"},
    ],
  },
  {
    type: "function",
    name: "stats",
    stateMutability: "view",
    inputs: [],
    outputs: [
      {
        name: "",
        type: "tuple",
        components: [
          {name: "holdsOpened", type: "uint64"},
          {name: "holdsCaptured", type: "uint64"},
          {name: "holdsVoided", type: "uint64"},
          {name: "holdsReclaimed", type: "uint64"},
          {name: "totalAuthorized", type: "uint128"},
          {name: "totalCaptured", type: "uint128"},
          {name: "totalReturned", type: "uint128"},
          {name: "totalAgentCaptured", type: "uint128"},
        ],
      },
    ],
  },
  {
    type: "function",
    name: "token",
    stateMutability: "view",
    inputs: [],
    outputs: [{name: "", type: "address"}],
  },
  {
    type: "function",
    name: "totalHeld",
    stateMutability: "view",
    inputs: [],
    outputs: [{name: "", type: "uint256"}],
  },

  // ── EVENTS ──────────────────────────────────────────────────────────────────
  {
    type: "event",
    name: "AuthorizationIncreased",
    inputs: [
      {name: "id", type: "uint256", indexed: true},
      {name: "extra", type: "uint128", indexed: false},
      {name: "newAmount", type: "uint128", indexed: false},
    ],
  },
  {
    type: "event",
    name: "HoldAuthorized",
    inputs: [
      {name: "id", type: "uint256", indexed: true},
      {name: "payer", type: "address", indexed: true},
      {name: "merchant", type: "address", indexed: true},
      {name: "amount", type: "uint128", indexed: false},
      {name: "expiry", type: "uint64", indexed: false},
    ],
  },
  {
    type: "event",
    name: "HoldCaptured",
    inputs: [
      {name: "id", type: "uint256", indexed: true},
      {name: "merchant", type: "address", indexed: true},
      {name: "by", type: "address", indexed: true},
      {name: "amount", type: "uint128", indexed: false},
      {name: "totalCaptured", type: "uint128", indexed: false},
      {name: "isAgent", type: "bool", indexed: false},
      {name: "closed", type: "bool", indexed: false},
    ],
  },
  {
    type: "event",
    name: "HoldReclaimed",
    inputs: [
      {name: "id", type: "uint256", indexed: true},
      {name: "payer", type: "address", indexed: true},
      {name: "by", type: "address", indexed: false},
      {name: "returned", type: "uint128", indexed: false},
    ],
  },
  {
    type: "event",
    name: "HoldVoided",
    inputs: [
      {name: "id", type: "uint256", indexed: true},
      {name: "payer", type: "address", indexed: true},
      {name: "returned", type: "uint128", indexed: false},
    ],
  },
  {
    type: "event",
    name: "MandateGranted",
    inputs: [
      {name: "merchant", type: "address", indexed: true},
      {name: "agent", type: "address", indexed: true},
      {name: "perCaptureCap", type: "uint128", indexed: false},
      {name: "totalCap", type: "uint128", indexed: false},
      {name: "expiry", type: "uint64", indexed: false},
    ],
  },
  {
    type: "event",
    name: "MandateRevoked",
    inputs: [
      {name: "merchant", type: "address", indexed: true},
      {name: "agent", type: "address", indexed: true},
      {name: "spentAtRevocation", type: "uint128", indexed: false},
    ],
  },
  {
    type: "event",
    name: "RemainderReleased",
    inputs: [
      {name: "id", type: "uint256", indexed: true},
      {name: "payer", type: "address", indexed: true},
      {name: "amount", type: "uint128", indexed: false},
    ],
  },

  // ── ERRORS — every one of these must stay here; see the note above ──────────
  {type: "error", name: "AgentIsMerchant", inputs: []},
  {
    type: "error",
    name: "AgentMayNotClose",
    inputs: [
      {name: "id", type: "uint256"},
      {name: "agent", type: "address"},
    ],
  },
  {type: "error", name: "AmountTooLarge", inputs: [{name: "amount", type: "uint256"}]},
  {
    type: "error",
    name: "CaptureExceedsRemaining",
    inputs: [
      {name: "id", type: "uint256"},
      {name: "requested", type: "uint128"},
      {name: "remaining", type: "uint128"},
    ],
  },
  {
    type: "error",
    name: "ExceedsPerCaptureCap",
    inputs: [
      {name: "requested", type: "uint128"},
      {name: "perCaptureCap", type: "uint128"},
    ],
  },
  {
    type: "error",
    name: "ExceedsTotalCap",
    inputs: [
      {name: "wouldSpend", type: "uint128"},
      {name: "totalCap", type: "uint128"},
    ],
  },
  {
    type: "error",
    name: "ExpiryInPast",
    inputs: [
      {name: "expiry", type: "uint64"},
      {name: "nowTs", type: "uint64"},
    ],
  },
  {
    type: "error",
    name: "ExpiryTooFar",
    inputs: [
      {name: "expiry", type: "uint64"},
      {name: "maxExpiry", type: "uint64"},
    ],
  },
  {
    type: "error",
    name: "HoldExpired",
    inputs: [
      {name: "id", type: "uint256"},
      {name: "expiry", type: "uint64"},
    ],
  },
  {
    type: "error",
    name: "HoldNotActive",
    inputs: [
      {name: "id", type: "uint256"},
      {name: "state", type: "uint8"},
    ],
  },
  {
    type: "error",
    name: "HoldNotYetExpired",
    inputs: [
      {name: "id", type: "uint256"},
      {name: "expiry", type: "uint64"},
    ],
  },
  {
    type: "error",
    name: "InvalidMandateCaps",
    inputs: [
      {name: "perCaptureCap", type: "uint128"},
      {name: "totalCap", type: "uint128"},
    ],
  },
  {
    type: "error",
    name: "MandateHasExpired",
    inputs: [
      {name: "merchant", type: "address"},
      {name: "agent", type: "address"},
      {name: "expiry", type: "uint64"},
    ],
  },
  {
    type: "error",
    name: "MandateIsRevoked",
    inputs: [
      {name: "merchant", type: "address"},
      {name: "agent", type: "address"},
    ],
  },
  {type: "error", name: "MerchantIsPayer", inputs: []},
  {
    type: "error",
    name: "NoMandate",
    inputs: [
      {name: "merchant", type: "address"},
      {name: "agent", type: "address"},
    ],
  },
  {
    type: "error",
    name: "NotAuthorizedToCapture",
    inputs: [
      {name: "id", type: "uint256"},
      {name: "caller", type: "address"},
    ],
  },
  {
    type: "error",
    name: "NotMerchant",
    inputs: [
      {name: "id", type: "uint256"},
      {name: "caller", type: "address"},
    ],
  },
  {type: "error", name: "NoTokensReceived", inputs: []},
  {
    type: "error",
    name: "NotPayer",
    inputs: [
      {name: "id", type: "uint256"},
      {name: "caller", type: "address"},
    ],
  },
  {type: "error", name: "ReentrancyGuardReentrantCall", inputs: []},
  {type: "error", name: "SafeERC20FailedOperation", inputs: [{name: "token", type: "address"}]},
  {type: "error", name: "ZeroAddress", inputs: []},
  {type: "error", name: "ZeroAmount", inputs: []},
] as const;

/*//////////////////////////////////////////////////////////////
                             HOLD STATE
//////////////////////////////////////////////////////////////*/

/**
 * Mirrors `IPreAuthVault.HoldState`. The numeric ordering is part of the ABI —
 * `getHold` returns the raw `uint8`, so these values must not be reordered.
 *
 * `Active` is the only mutable state; the other three are terminal.
 */
export const HoldState = {
  None: 0,
  Active: 1,
  Captured: 2,
  Voided: 3,
  Reclaimed: 4,
} as const;

/** `"None" | "Active" | "Captured" | "Voided" | "Reclaimed"`. */
export type HoldStateName = keyof typeof HoldState;

/** The on-chain `uint8`, narrowed to the five values the enum can hold. */
export type HoldStateValue = (typeof HoldState)[HoldStateName];

const HOLD_STATE_LABELS: Record<HoldStateValue, string> = {
  [HoldState.None]: "Never opened",
  [HoldState.Active]: "Active",
  [HoldState.Captured]: "Captured",
  [HoldState.Voided]: "Voided",
  [HoldState.Reclaimed]: "Reclaimed",
};

/** Human label for a hold state, safe to drop straight into a table cell. */
export function holdStateLabel(state: HoldStateValue | number): string {
  return HOLD_STATE_LABELS[state as HoldStateValue] ?? `Unknown (${state})`;
}

/** `"Active" | …` -> the numeric enum value. */
export function holdStateFromName(name: HoldStateName): HoldStateValue {
  return HoldState[name];
}

/**
 * Narrow a raw `uint8` to {@link HoldStateValue}.
 *
 * Throws rather than coercing: a state outside 0–4 means the committed ABI no
 * longer matches the deployed contract, and quietly rendering "Unknown" would
 * hide that from whoever has to debug it.
 */
export function toHoldState(value: number): HoldStateValue {
  if (value === 0 || value === 1 || value === 2 || value === 3 || value === 4) return value;
  throw new Error(
    `Unexpected HoldState ${value} from the vault — the committed ABI is out of date.`,
  );
}

/*//////////////////////////////////////////////////////////////
                               STRUCTS
//////////////////////////////////////////////////////////////*/

/**
 * `IPreAuthVault.Hold`, decoded.
 *
 * Every amount and timestamp is a `bigint`, including the `uint64` expiry —
 * mixing `number` and `bigint` in money arithmetic is how 10^12 bugs happen.
 * `state` is the enum rather than a `bigint` so it stays usable in a `switch`
 * and in {@link holdStateLabel}.
 */
export type Hold = {
  /** Who escrowed the funds, and the only address a release can pay. */
  payer: Address;
  /** Unix seconds. Captures must happen strictly before this. */
  expiry: bigint;
  state: HoldStateValue;
  /** Who may capture, and the only address a capture can pay. */
  merchant: Address;
  /** Total authorized, in tUSD8 base units (6 decimals). */
  amount: bigint;
  /** Cumulative captured so far. Always `<= amount`. */
  captured: bigint;
};

/** `IPreAuthVault.Mandate`, decoded. A merchant's scoped delegation to an agent. */
export type Mandate = {
  /** Maximum size of any single capture. */
  perCaptureCap: bigint;
  /** Cumulative ceiling for the mandate's whole lifetime. */
  totalCap: bigint;
  /** Cumulative captured under this mandate. Monotonic. */
  spent: bigint;
  /** Hard stop, in unix seconds. `0n` means "never granted". */
  expiry: bigint;
  /** Instant kill switch, independent of expiry. */
  revoked: boolean;
};

/** `IPreAuthVault.Stats`, decoded. Activity counters, readable in one call. */
export type Stats = {
  holdsOpened: bigint;
  holdsCaptured: bigint;
  holdsVoided: bigint;
  holdsReclaimed: bigint;
  totalAuthorized: bigint;
  totalCaptured: bigint;
  totalReturned: bigint;
  totalAgentCaptured: bigint;
};

/** `solvency()`, decoded. `healthy` must be true in every block. */
export type Solvency = {
  /** The vault's tUSD8 balance. */
  balance: bigint;
  /** What it owes payers and merchants — the sum of every active remainder. */
  owed: bigint;
  /** `balance >= owed`. */
  healthy: boolean;
};

/*//////////////////////////////////////////////////////////////
                           EXPIRY BOUNDS
//////////////////////////////////////////////////////////////*/

/**
 * Longest hold the vault will open: 30 days, mirroring
 * `PreAuthVault.MAX_HOLD_DURATION`. Read `maxHoldDuration()` off the deployed
 * vault if you want to prove this at runtime rather than trust the constant.
 */
export const MAX_HOLD_DURATION = 2_592_000n;

/**
 * Thrown by {@link expiryFromNow} and {@link assertValidExpiry}.
 *
 * It exists so an off-by-one expiry fails here, with a sentence naming both
 * bounds, instead of on-chain as `ExpiryInPast(1764…, 1764…)` after a wallet
 * popup and a gas spend.
 */
export class FiduciaExpiryError extends Error {
  readonly expiry: bigint;
  constructor(message: string, expiry: bigint) {
    super(message);
    this.name = "FiduciaExpiryError";
    this.expiry = expiry;
  }
}

/** Current unix time in seconds, as a `bigint`. */
export function nowSeconds(): bigint {
  return BigInt(Math.floor(Date.now() / 1000));
}

/**
 * `3 December 2026 at 14:02 UTC` — for error sentences and hold cards.
 *
 * Always UTC, never the viewer's locale: a hold's expiry is a consensus
 * timestamp, and two people debugging the same hold in different timezones
 * reading different times is a waste of everyone's afternoon.
 */
export function formatExpiry(unixSeconds: bigint | number): string {
  const ms = Number(unixSeconds) * 1000;
  if (!Number.isFinite(ms)) return String(unixSeconds);
  const at = new Date(ms);
  const date = new Intl.DateTimeFormat("en-GB", {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  }).format(at);
  const time = new Intl.DateTimeFormat("en-GB", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
    timeZone: "UTC",
  }).format(at);
  return `${date} at ${time} UTC`;
}

/**
 * Turn a duration into an absolute expiry, with the vault's bounds checked here
 * rather than on-chain.
 *
 * Leave some headroom: an expiry of `now + 30s` can land after the chain has
 * already passed it on a slow block, and the vault rejects that with
 * `ExpiryInPast`. Minutes, not seconds, for anything a human will click.
 *
 * @param seconds How long the hold should last. `1 … MAX_HOLD_DURATION`.
 * @param from    Base timestamp; defaults to now. Injectable for tests.
 * @throws {FiduciaExpiryError} when the duration is not a positive integer, or is
 *         longer than {@link MAX_HOLD_DURATION}.
 */
export function expiryFromNow(seconds: number | bigint, from: bigint = nowSeconds()): bigint {
  if (typeof seconds === "number" && !Number.isInteger(seconds)) {
    throw new FiduciaExpiryError(
      `A hold duration has to be a whole number of seconds; got ${seconds}.`,
      0n,
    );
  }
  const duration = BigInt(seconds);
  if (duration <= 0n) {
    throw new FiduciaExpiryError(
      `A hold has to last at least one second; got ${duration}. ` +
        `Expiry is mandatory in Fiducia — there is no such thing as an open-ended hold.`,
      from,
    );
  }
  if (duration > MAX_HOLD_DURATION) {
    throw new FiduciaExpiryError(
      `A hold can run for at most ${MAX_HOLD_DURATION} seconds (30 days); got ${duration}.`,
      from + duration,
    );
  }
  return from + duration;
}

/**
 * Check an absolute expiry the way `PreAuthVault._checkExpiry` does, so a date
 * picker's value is rejected before it costs gas.
 *
 * Mirrors the contract exactly: `expiry <= now` is `ExpiryInPast`, and
 * `expiry > now + MAX_HOLD_DURATION` is `ExpiryTooFar`.
 *
 * @throws {FiduciaExpiryError}
 */
export function assertValidExpiry(expiry: bigint, now: bigint = nowSeconds()): void {
  if (expiry <= now) {
    throw new FiduciaExpiryError(
      `That expiry (${formatExpiry(expiry)}) is already in the past — it is now ${formatExpiry(now)}.`,
      expiry,
    );
  }
  const latest = now + MAX_HOLD_DURATION;
  if (expiry > latest) {
    throw new FiduciaExpiryError(
      `A hold can run for at most 30 days, so ${formatExpiry(expiry)} is too far out. ` +
        `The latest expiry the vault accepts right now is ${formatExpiry(latest)}.`,
      expiry,
    );
  }
}

/*//////////////////////////////////////////////////////////////
                             READ HELPERS
//////////////////////////////////////////////////////////////*/

/**
 * The slice of a viem public client the read helpers need.
 *
 * Structural rather than `AevumPublicClient` so a wagmi client, a mainnet-fork
 * test client or a bare `createPublicClient` all work unchanged.
 */
export type FiduciaReader = Pick<PublicClient, "readContract">;

/** Full hold record. `state === HoldState.None` means the id was never opened. */
export async function readHold(client: FiduciaReader, vault: Address, id: bigint): Promise<Hold> {
  const raw = await client.readContract({
    address: vault,
    abi: fiduciaAbi,
    functionName: "getHold",
    args: [id],
  });
  return {
    payer: raw.payer,
    expiry: raw.expiry,
    state: toHoldState(raw.state),
    merchant: raw.merchant,
    amount: raw.amount,
    captured: raw.captured,
  };
}

/**
 * Several holds at once.
 *
 * Aevum's RPC accepts JSON-RPC batching (verified at 60 concurrent requests
 * without rate limiting), and {@link createAevumPublicClient} enables it, so
 * these reads collapse into a single HTTP round trip rather than N.
 */
export async function readHolds(
  client: FiduciaReader,
  vault: Address,
  ids: readonly bigint[],
): Promise<Hold[]> {
  return Promise.all(ids.map((id) => readHold(client, vault, id)));
}

/** Full mandate record. `expiry === 0n` means this pair never had a mandate. */
export async function readMandate(
  client: FiduciaReader,
  vault: Address,
  merchant: Address,
  agent: Address,
): Promise<Mandate> {
  const raw = await client.readContract({
    address: vault,
    abi: fiduciaAbi,
    functionName: "getMandate",
    args: [merchant, agent],
  });
  return {
    perCaptureCap: raw.perCaptureCap,
    totalCap: raw.totalCap,
    spent: raw.spent,
    expiry: raw.expiry,
    revoked: raw.revoked,
  };
}

/** What is still capturable or returnable on a hold. Zero once terminal. */
export async function readRemaining(
  client: FiduciaReader,
  vault: Address,
  id: bigint,
): Promise<bigint> {
  return client.readContract({
    address: vault,
    abi: fiduciaAbi,
    functionName: "remaining",
    args: [id],
  });
}

/** How much an agent may still capture in one go, right now. */
export async function readMandateHeadroom(
  client: FiduciaReader,
  vault: Address,
  merchant: Address,
  agent: Address,
): Promise<bigint> {
  return client.readContract({
    address: vault,
    abi: fiduciaAbi,
    functionName: "mandateHeadroom",
    args: [merchant, agent],
  });
}

/** Activity counters — what actually happened on-chain, without indexing logs. */
export async function readStats(client: FiduciaReader, vault: Address): Promise<Stats> {
  const raw = await client.readContract({
    address: vault,
    abi: fiduciaAbi,
    functionName: "stats",
  });
  return {
    holdsOpened: raw.holdsOpened,
    holdsCaptured: raw.holdsCaptured,
    holdsVoided: raw.holdsVoided,
    holdsReclaimed: raw.holdsReclaimed,
    totalAuthorized: raw.totalAuthorized,
    totalCaptured: raw.totalCaptured,
    totalReturned: raw.totalReturned,
    totalAgentCaptured: raw.totalAgentCaptured,
  };
}

/** Proof the vault owes no more than it holds. Surface `healthy` in the UI. */
export async function readSolvency(client: FiduciaReader, vault: Address): Promise<Solvency> {
  const [balance, owed, healthy] = await client.readContract({
    address: vault,
    abi: fiduciaAbi,
    functionName: "solvency",
  });
  return {balance, owed, healthy};
}

/** The id the next `authorize` will use. Ids start at 1; 0 is never valid. */
export async function readNextHoldId(client: FiduciaReader, vault: Address): Promise<bigint> {
  return client.readContract({
    address: vault,
    abi: fiduciaAbi,
    functionName: "nextHoldId",
  });
}

/** The token the vault escrows. Worth asserting equals `TUSD8.address` on boot. */
export async function readVaultToken(client: FiduciaReader, vault: Address): Promise<Address> {
  return client.readContract({address: vault, abi: fiduciaAbi, functionName: "token"});
}

/*//////////////////////////////////////////////////////////////
                         DERIVED PREDICATES
//////////////////////////////////////////////////////////////*/

/**
 * The result of a client-side preview.
 *
 * `reason` is a finished sentence, not a code, so a disabled button can always
 * explain itself: `<button disabled={!check.ok} title={check.ok ? "" : check.reason}>`.
 */
export type FiduciaCheck = {ok: true} | {ok: false; reason: string};

const OK: FiduciaCheck = {ok: true};

function no(reason: string): FiduciaCheck {
  return {ok: false, reason};
}

/** Funds are escrowed and capture / void / reclaim are still reachable. */
export function isActive(hold: Hold): boolean {
  return hold.state === HoldState.Active;
}

/** The hold has closed and can never change again. */
export function isTerminal(hold: Hold): boolean {
  return (
    hold.state === HoldState.Captured ||
    hold.state === HoldState.Voided ||
    hold.state === HoldState.Reclaimed
  );
}

/**
 * Past its expiry, so the only reachable outcome is "the money goes back".
 *
 * The comparison is `>=`, matching `_requireNotExpired`: a capture at exactly
 * `expiry` reverts.
 */
export function isExpired(hold: Hold, nowSeconds: bigint): boolean {
  return nowSeconds >= hold.expiry;
}

/** What `remaining()` would return: `amount - captured` while active, else zero. */
export function capturableAmount(hold: Hold): bigint {
  if (!isActive(hold)) return 0n;
  return hold.amount - hold.captured;
}

/**
 * Why a non-`Active` hold cannot be operated on. Shared by every preview and by
 * `humanizeTxError`, so the app says the same thing before and after the revert.
 */
export function explainHoldNotActive(state: HoldStateValue | number, id?: bigint): string {
  const which = id === undefined ? "That hold" : `Hold #${id}`;
  switch (state) {
    case HoldState.None:
      return id === undefined ? "No hold exists at that id." : `There is no hold #${id}.`;
    case HoldState.Captured:
      return `${which} was fully captured and closed, so it can't change any more.`;
    case HoldState.Voided:
      return `${which} was voided — the remaining funds already went back to the payer.`;
    case HoldState.Reclaimed:
      return `${which} expired and was reclaimed, so the funds already went back to the payer.`;
    default:
      return `${which} is not active, so it can't change any more.`;
  }
}

function expiredReason(hold: Hold): string {
  return (
    `The hold expired on ${formatExpiry(hold.expiry)}, so it can now only be returned ` +
    `to the payer. Anyone can call reclaim to send the remainder back.`
  );
}

function sameAddress(a: Address, b: Address): boolean {
  return a.toLowerCase() === b.toLowerCase();
}

const UINT128_MAX = (1n << 128n) - 1n;

const CLOSE_IS_MERCHANT_ONLY =
  "An agent may capture, but only the merchant can close a hold and release the rest. " +
  "To settle in full, capture the exact remaining amount instead — that closes the hold " +
  "without discarding anything.";

/**
 * Shared preview for both capture entrypoints.
 *
 * The order is `PreAuthVault._capture`'s, line for line:
 *
 *   1. hold is `Active`                        → `HoldNotActive`
 *   2. `block.timestamp < expiry`              → `HoldExpired`
 *   3. `amount != 0`                           → `ZeroAmount`
 *   4. amount fits `uint128`                   → `AmountTooLarge`
 *   5. not (agent && close)                    → `AgentMayNotClose`
 *   6. mandate valid and within caps           → `NotAuthorizedToCapture`,
 *                                                 `MandateIsRevoked`,
 *                                                 `MandateHasExpired`,
 *                                                 `ExceedsPerCaptureCap`,
 *                                                 `ExceedsTotalCap`
 *   7. `amount <= amount - captured`           → `CaptureExceedsRemaining`
 *
 * Step 7 comes **after** the authority checks on purpose, and the preview has to
 * agree: a stranger asking for more than the remainder must be told they are not
 * authorized, not told about an amount that was never their business. Getting
 * this order wrong is how a UI ends up disagreeing with the chain about *why* a
 * button is disabled, which is worse than not explaining at all.
 */
function previewCapture(
  hold: Hold,
  caller: Address,
  mandate: Mandate | undefined,
  nowSeconds: bigint,
  amount: bigint | undefined,
  close: boolean,
): FiduciaCheck {
  if (!isActive(hold)) return no(explainHoldNotActive(hold.state));
  if (isExpired(hold, nowSeconds)) return no(expiredReason(hold));

  if (amount !== undefined) {
    if (amount <= 0n) return no("Enter an amount above zero to capture.");
    if (amount > UINT128_MAX) {
      return no(
        "That amount is too large for the vault to record. " +
          "tUSD8 has 6 decimals, not 18 — this is almost always a parseEther mistake.",
      );
    }
  }

  const isAgent = !sameAddress(caller, hold.merchant);

  if (isAgent) {
    if (close) return no(CLOSE_IS_MERCHANT_ONLY);

    if (mandate === undefined || mandate.expiry === 0n) {
      return no(
        `${shortenHex(caller)} can't capture this hold — it isn't the merchant and holds ` +
          `no mandate from them.`,
      );
    }
    if (mandate.revoked) {
      return no(
        `The merchant revoked this agent's mandate, so it can no longer capture. ` +
          `Revocation is permanent — a new mandate has to be granted.`,
      );
    }
    if (nowSeconds >= mandate.expiry) {
      return no(`This agent's mandate expired on ${formatExpiry(mandate.expiry)}.`);
    }

    if (amount !== undefined) {
      if (amount > mandate.perCaptureCap) {
        return no(
          `That capture of ${labelTusd8(amount)} is over the agent's ` +
            `${labelTusd8(mandate.perCaptureCap)} per-capture limit.`,
        );
      }
      const wouldSpend = mandate.spent + amount;
      if (wouldSpend > mandate.totalCap) {
        return no(
          `This capture would take the agent to ${labelTusd8(wouldSpend)}, past its ` +
            `${labelTusd8(mandate.totalCap)} lifetime cap.`,
        );
      }
    } else if (mandate.spent >= mandate.totalCap) {
      return no(
        `This agent has spent its whole ${labelTusd8(mandate.totalCap)} mandate budget.`,
      );
    }
  }

  if (amount !== undefined) {
    const left = hold.amount - hold.captured;
    if (amount > left) {
      return no(
        `Only ${labelTusd8(left)} is left on this hold, but the capture asks for ` +
          `${labelTusd8(amount)}. Capture ${labelTusd8(left)} or less.`,
      );
    }
  }

  return OK;
}

/**
 * Preview a `capture`.
 *
 * Mirrors `PreAuthVault._capture(id, amount, false)` and `_consumeMandate`
 * check for check — see {@link previewCapture} for the exact order. The contract
 * is the authority; this is a preview that can be a block stale and cannot see
 * balances or allowances.
 *
 * @param caller  Who would send the transaction. The merchant captures
 *                directly; anyone else has to hold a mandate.
 * @param mandate The caller's mandate from `hold.merchant`, or `undefined` when
 *                none was fetched. Ignored when `caller` is the merchant.
 * @param amount  Omit to ask only "could this caller capture anything at all".
 */
export function canCapture(
  hold: Hold,
  caller: Address,
  mandate: Mandate | undefined,
  nowSeconds: bigint,
  amount?: bigint,
): FiduciaCheck {
  return previewCapture(hold, caller, mandate, nowSeconds, amount, false);
}

/**
 * Preview a `captureAndClose` — the checkout path.
 *
 * Same as {@link canCapture} except that a mandated agent is rejected outright:
 * closing discards the merchant's remaining authorization, so the contract
 * reverts `AgentMayNotClose`. That check sits before the mandate rules, so an
 * agent session is told it is capture-only rather than told about a cap.
 */
export function canCaptureAndClose(
  hold: Hold,
  caller: Address,
  mandate: Mandate | undefined,
  nowSeconds: bigint,
  amount?: bigint,
): FiduciaCheck {
  return previewCapture(hold, caller, mandate, nowSeconds, amount, true);
}

/**
 * Preview just the "may this caller close a hold" gate.
 *
 * Useful on its own for disabling a close button in an agent session with a
 * reason that names the real rule. For the whole `captureAndClose` preview,
 * including the amount and the hold's own state, use
 * {@link canCaptureAndClose}.
 *
 * A mandate is irrelevant here by design: no mandate, however generous, lets an
 * agent close a hold. That is what bounds a leaked agent key's blast radius to
 * the mandate's `totalCap` rather than to every open hold the merchant has.
 */
export function canClose(hold: Hold, caller: Address): FiduciaCheck {
  if (!isActive(hold)) return no(explainHoldNotActive(hold.state));
  if (!sameAddress(caller, hold.merchant)) return no(CLOSE_IS_MERCHANT_ONLY);
  return OK;
}

/**
 * Preview a `void`.
 *
 * Mirrors `PreAuthVault.void`: active, then merchant-only. Deliberately *not*
 * expiry-gated — void stays open after expiry because its destination is the
 * payer either way.
 */
export function canVoid(hold: Hold, caller: Address): FiduciaCheck {
  if (!isActive(hold)) return no(explainHoldNotActive(hold.state));
  if (!sameAddress(caller, hold.merchant)) {
    return no(
      `Only the merchant can void this hold. Once it expires on ` +
        `${formatExpiry(hold.expiry)}, anyone can return the funds with reclaim.`,
    );
  }
  return OK;
}

/**
 * Preview a `reclaim`.
 *
 * Mirrors `PreAuthVault.reclaim`: active, then `now >= expiry`. There is no
 * caller check — reclaim is permissionless on purpose, and the funds can only
 * go to the recorded payer, so a keeper gains nothing but the gas bill.
 */
export function canReclaim(hold: Hold, nowSeconds: bigint): FiduciaCheck {
  if (!isActive(hold)) return no(explainHoldNotActive(hold.state));
  if (nowSeconds < hold.expiry) {
    return no(
      `This hold doesn't expire until ${formatExpiry(hold.expiry)}. Until then only the ` +
        `merchant can release it, with void.`,
    );
  }
  return OK;
}

/**
 * Preview an `increaseAuthorization` — the hotel adding a night.
 *
 * Mirrors the contract order: active, **payer**, not expired, non-zero.
 * Identity before timing, deliberately: someone who is not the payer is told
 * that, rather than told about an expiry that was never their business.
 */
export function canIncreaseAuthorization(
  hold: Hold,
  caller: Address,
  nowSeconds: bigint,
  extra?: bigint,
): FiduciaCheck {
  if (!isActive(hold)) return no(explainHoldNotActive(hold.state));
  if (!sameAddress(caller, hold.payer)) {
    return no("Only the payer who opened this hold can add to it.");
  }
  if (isExpired(hold, nowSeconds)) return no(expiredReason(hold));
  if (extra !== undefined) {
    if (extra <= 0n) return no("Enter an amount above zero to add to the hold.");
    if (hold.amount + extra > UINT128_MAX) {
      return no("That top-up would push the hold past the largest amount the vault can record.");
    }
  }
  return OK;
}

/*//////////////////////////////////////////////////////////////
                         CALLDATA BUILDERS
//////////////////////////////////////////////////////////////*/

/**
 * An unsigned call: `{to, data}`.
 *
 * Spread it straight into `walletClient.sendTransaction`, a wagmi
 * `useSendTransaction`, a Safe batch, or a keeper's raw transaction. These
 * builders never touch a signer, a nonce or a gas price — Aevum runs EIP-1559
 * and the wallet should pick the fees.
 */
export type FiduciaCall = {to: Address; data: Hex};

/**
 * Escrow `amount` and open a hold in favour of `merchant`.
 *
 * The payer must have approved the vault for `amount` tUSD8 first; without it
 * the vault reverts with `SafeERC20FailedOperation`. Validate `expiry` with
 * {@link expiryFromNow} or {@link assertValidExpiry} before you get here —
 * these builders are pure encoders and never read the clock.
 */
export function encodeAuthorize(
  vault: Address,
  args: {merchant: Address; amount: bigint; expiry: bigint},
): FiduciaCall {
  return {
    to: vault,
    data: encodeFunctionData({
      abi: fiduciaAbi,
      functionName: "authorize",
      args: [args.merchant, args.amount, args.expiry],
    }),
  };
}

/** Top up a live hold. Payer only, before expiry only. */
export function encodeIncreaseAuthorization(
  vault: Address,
  args: {id: bigint; extra: bigint},
): FiduciaCall {
  return {
    to: vault,
    data: encodeFunctionData({
      abi: fiduciaAbi,
      functionName: "increaseAuthorization",
      args: [args.id, args.extra],
    }),
  };
}

/** Pay `amount` from the hold to the merchant, leaving any remainder held. */
export function encodeCapture(vault: Address, args: {id: bigint; amount: bigint}): FiduciaCall {
  return {
    to: vault,
    data: encodeFunctionData({
      abi: fiduciaAbi,
      functionName: "capture",
      args: [args.id, args.amount],
    }),
  };
}

/**
 * Capture `amount` and return the remainder to the payer in the same tx.
 *
 * **Merchant only.** A mandated agent calling this reverts `AgentMayNotClose`:
 * closing discards the merchant's remaining authorization, which is the
 * merchant's call, not its agent's. An agent that should settle a hold in full
 * captures the exact remainder with {@link encodeCapture}, which closes the hold
 * without discarding anything.
 */
export function encodeCaptureAndClose(
  vault: Address,
  args: {id: bigint; amount: bigint},
): FiduciaCall {
  return {
    to: vault,
    data: encodeFunctionData({
      abi: fiduciaAbi,
      functionName: "captureAndClose",
      args: [args.id, args.amount],
    }),
  };
}

/** Release the whole remainder to the payer and close the hold. Merchant only. */
export function encodeVoid(vault: Address, args: {id: bigint}): FiduciaCall {
  return {
    to: vault,
    data: encodeFunctionData({abi: fiduciaAbi, functionName: "void", args: [args.id]}),
  };
}

/** After expiry, return the remainder to the payer. Callable by anyone. */
export function encodeReclaim(vault: Address, args: {id: bigint}): FiduciaCall {
  return {
    to: vault,
    data: encodeFunctionData({abi: fiduciaAbi, functionName: "reclaim", args: [args.id]}),
  };
}

/**
 * Let `agent` capture on the caller's holds, within hard caps.
 *
 * Re-granting overwrites the mandate and resets `spent` to zero, so raising a
 * cap also refills the budget.
 */
export function encodeGrantMandate(
  vault: Address,
  args: {agent: Address; perCaptureCap: bigint; totalCap: bigint; expiry: bigint},
): FiduciaCall {
  return {
    to: vault,
    data: encodeFunctionData({
      abi: fiduciaAbi,
      functionName: "grantMandate",
      args: [args.agent, args.perCaptureCap, args.totalCap, args.expiry],
    }),
  };
}

/** Kill an agent's authority immediately. Reverts if there was no mandate. */
export function encodeRevokeMandate(vault: Address, args: {agent: Address}): FiduciaCall {
  return {
    to: vault,
    data: encodeFunctionData({
      abi: fiduciaAbi,
      functionName: "revokeMandate",
      args: [args.agent],
    }),
  };
}

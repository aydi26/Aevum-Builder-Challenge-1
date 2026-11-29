import {
  BaseError,
  parseEventLogs,
  type Address,
  type Hash,
  type Log,
  type PublicClient,
  type TransactionReceipt,
} from "viem";
import {fiduciaAbi} from "./fiducia.js";

/**
 * Fiducia event reading.
 *
 * ## Why this file exists
 *
 * Aevum publishes no WebSocket endpoint — `eth_subscribe` answers
 * `{"code":-32000,"message":"notifications supported"}`-style refusals and the
 * WS upgrade returns HTTP 200 instead of 101 — so there is no push transport to
 * build on. Everything here is HTTPS polling.
 *
 * Server-side **filters** do work, though, which the repo's older notes do not
 * say: `eth_newFilter` and `eth_getFilterChanges` are both functional. So the
 * design is two transports with one decode path:
 *
 * - **live tail:** `eth_newFilter` + `eth_getFilterChanges`. One cheap request
 *   per tick instead of a fresh range query.
 * - **backfill and recovery:** chunked `eth_getLogs`. Erigon filters are
 *   per-node and expire when idle, so a filter id *will* eventually be dropped;
 *   when that happens {@link watchFiduciaEvents} catches up with `eth_getLogs`
 *   from its cursor and reinstalls the filter. Nothing is missed, and a
 *   deployment that disables filters entirely still works.
 *
 * ## The two traps this module exists to close
 *
 * 1. **The range cap is hard.** `toBlock - fromBlock <= 1000` is accepted;
 *    1001 fails with exactly `block range too large, max range: 1000`. There is
 *    no full-history scan — `fromBlock: "0x0", toBlock: "latest"` fails the
 *    same way.
 * 2. **An unbounded query lies.** `eth_getLogs` with no `fromBlock`/`toBlock`
 *    returns `{"result":[]}` with no error: it silently means `latest..latest`.
 *    An empty array that actually means "you asked wrong" is the worst possible
 *    failure mode for an indexer, so {@link fetchFiduciaLogs} throws
 *    {@link FiduciaBlockRangeError} rather than pass such a call through.
 */

/*//////////////////////////////////////////////////////////////
                             BLOCK RANGES
//////////////////////////////////////////////////////////////*/

/**
 * The largest `toBlock - fromBlock` the Aevum RPC accepts.
 *
 * Verified against the node: a span of 1000 (a 1001-block inclusive window) is
 * accepted, and 1001 fails with the verbatim error
 * `{"code":-32000,"message":"block range too large, max range: 1000"}`.
 *
 * This is where the default chunk size comes from — it is the node's own limit,
 * not a guess. At Aevum's ~1.0 s block time one chunk is only about 18 minutes
 * of history, so a backfill "from deployment" is a loop, not a single call.
 */
export const MAX_LOG_BLOCK_SPAN = 1000n;

/** Default chunk span: the node's maximum, because anything less just costs requests. */
export const DEFAULT_LOG_CHUNK_SPAN = MAX_LOG_BLOCK_SPAN;

/**
 * Floor for adaptive narrowing. If a provider ever answers "range too large" at
 * a span this small, the problem is not the span and retrying smaller is just a
 * slower way to fail.
 */
export const MIN_LOG_CHUNK_SPAN = 25n;

/**
 * Thrown when a log query has no usable block bounds.
 *
 * Deliberately loud. The RPC would have answered `{"result":[]}` and the caller
 * would have concluded "no activity" — so this is the difference between an
 * indexer that is empty and an indexer that is wrong.
 */
export class FiduciaBlockRangeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FiduciaBlockRangeError";
  }
}

/**
 * Thrown when a chunk still fails after its retries.
 *
 * Carries {@link resumeFromBlock} so a long backfill can pick up where it
 * stopped instead of starting over.
 */
export class FiduciaLogScanError extends Error {
  readonly resumeFromBlock: bigint;
  constructor(message: string, resumeFromBlock: bigint, options?: {cause?: unknown}) {
    super(message, options);
    this.name = "FiduciaLogScanError";
    this.resumeFromBlock = resumeFromBlock;
  }
}

/*//////////////////////////////////////////////////////////////
                           DECODED EVENTS
//////////////////////////////////////////////////////////////*/

/** Every event `PreAuthVault` emits. */
export const FIDUCIA_EVENT_NAMES = [
  "HoldAuthorized",
  "AuthorizationIncreased",
  "HoldCaptured",
  "HoldVoided",
  "RemainderReleased",
  "HoldReclaimed",
  "MandateGranted",
  "MandateRevoked",
] as const;

/**
 * The three ways money goes back to a payer, one event each.
 *
 * `void` emits `HoldVoided`, `reclaim` emits `HoldReclaimed`, and
 * `captureAndClose`'s refund emits `RemainderReleased` — deliberately *not*
 * `HoldVoided`, because that hold ends in `Captured` and reusing the event
 * would make a log count of voids disagree with `stats().holdsVoided`. Decode
 * all three or your "returned to payer" total will be short.
 */
export const FIDUCIA_RELEASE_EVENT_NAMES = [
  "HoldVoided",
  "RemainderReleased",
  "HoldReclaimed",
] as const;

export type FiduciaEventName = (typeof FIDUCIA_EVENT_NAMES)[number];

/** Where a decoded event came from. Keep it with the payload for explorer links. */
export type FiduciaEventMeta = {
  blockNumber: bigint;
  blockHash: Hash;
  logIndex: number;
  transactionHash: Hash;
  transactionIndex: number;
  /** The vault that emitted it. */
  address: Address;
  /** True if the log was removed by a reorg. */
  removed: boolean;
};

/** A new hold was opened and funds were escrowed. */
export type HoldAuthorizedEvent = FiduciaEventMeta & {
  name: "HoldAuthorized";
  id: bigint;
  payer: Address;
  merchant: Address;
  /** The amount actually received by the vault. */
  amount: bigint;
  expiry: bigint;
};

/** The payer topped up a live hold. */
export type AuthorizationIncreasedEvent = FiduciaEventMeta & {
  name: "AuthorizationIncreased";
  id: bigint;
  extra: bigint;
  newAmount: bigint;
};

/** Funds moved from the hold to the merchant. */
export type HoldCapturedEvent = FiduciaEventMeta & {
  name: "HoldCaptured";
  id: bigint;
  merchant: Address;
  /** The merchant itself, or an agent acting under a mandate. */
  by: Address;
  amount: bigint;
  totalCaptured: bigint;
  isAgent: boolean;
  /** True when this capture exhausted or closed the hold. */
  closed: boolean;
};

/**
 * The merchant released the hold early with `void`; `returned` went to the payer.
 *
 * Emitted by `void` **only**. The refund side of `captureAndClose` is
 * {@link RemainderReleasedEvent}.
 */
export type HoldVoidedEvent = FiduciaEventMeta & {
  name: "HoldVoided";
  id: bigint;
  payer: Address;
  returned: bigint;
};

/**
 * `captureAndClose` returned the un-captured remainder to the payer.
 *
 * Fired alongside `HoldCaptured` in the same transaction: the merchant took
 * their slice and the payer was made whole immediately, with no second
 * transaction and no waiting for expiry. The hold ends in `Captured`, not
 * `Voided`.
 */
export type RemainderReleasedEvent = FiduciaEventMeta & {
  name: "RemainderReleased";
  id: bigint;
  payer: Address;
  amount: bigint;
};

/** An expired hold was unwound. `by` is whoever paid the gas — reclaim is permissionless. */
export type HoldReclaimedEvent = FiduciaEventMeta & {
  name: "HoldReclaimed";
  id: bigint;
  payer: Address;
  by: Address;
  returned: bigint;
};

/** A merchant granted or re-granted an agent mandate. A re-grant resets `spent`. */
export type MandateGrantedEvent = FiduciaEventMeta & {
  name: "MandateGranted";
  merchant: Address;
  agent: Address;
  perCaptureCap: bigint;
  totalCap: bigint;
  expiry: bigint;
};

/** A merchant pulled the kill switch. `spentAtRevocation` is the incident-review number. */
export type MandateRevokedEvent = FiduciaEventMeta & {
  name: "MandateRevoked";
  merchant: Address;
  agent: Address;
  spentAtRevocation: bigint;
};

/** Discriminated on `name`, so `switch (event.name)` narrows the payload. */
export type FiduciaEvent =
  | HoldAuthorizedEvent
  | AuthorizationIncreasedEvent
  | HoldCapturedEvent
  | HoldVoidedEvent
  | RemainderReleasedEvent
  | HoldReclaimedEvent
  | MandateGrantedEvent
  | MandateRevokedEvent;

/*//////////////////////////////////////////////////////////////
                              DECODING
//////////////////////////////////////////////////////////////*/

/**
 * Decode raw logs into typed Fiducia events.
 *
 * Logs that are not Fiducia events, or that do not decode cleanly against the
 * committed ABI, are dropped rather than thrown — a mixed `eth_getLogs` result
 * or an unrelated event from a future vault version should not take down a
 * poller.
 */
export function fiduciaEventsFromLogs(logs: readonly Log[]): FiduciaEvent[] {
  const parsed = parseEventLogs({abi: fiduciaAbi, logs: [...logs]});
  const out: FiduciaEvent[] = [];
  for (const log of parsed) {
    if (log.blockNumber === null || log.logIndex === null || log.transactionHash === null) continue;
    if (log.blockHash === null || log.transactionIndex === null) continue;
    const meta: FiduciaEventMeta = {
      blockNumber: log.blockNumber,
      blockHash: log.blockHash,
      logIndex: log.logIndex,
      transactionHash: log.transactionHash,
      transactionIndex: log.transactionIndex,
      address: log.address,
      removed: log.removed,
    };
    switch (log.eventName) {
      case "HoldAuthorized":
        out.push({name: "HoldAuthorized", ...meta, ...log.args});
        break;
      case "AuthorizationIncreased":
        out.push({name: "AuthorizationIncreased", ...meta, ...log.args});
        break;
      case "HoldCaptured":
        out.push({name: "HoldCaptured", ...meta, ...log.args});
        break;
      case "HoldVoided":
        out.push({name: "HoldVoided", ...meta, ...log.args});
        break;
      case "RemainderReleased":
        out.push({name: "RemainderReleased", ...meta, ...log.args});
        break;
      case "HoldReclaimed":
        out.push({name: "HoldReclaimed", ...meta, ...log.args});
        break;
      case "MandateGranted":
        out.push({name: "MandateGranted", ...meta, ...log.args});
        break;
      case "MandateRevoked":
        out.push({name: "MandateRevoked", ...meta, ...log.args});
        break;
      default:
        break;
    }
  }
  return sortEvents(out);
}

/**
 * Decode the Fiducia events out of your own transaction receipt.
 *
 * This is how a UI learns the new hold's id straight after `authorize` —
 * cheaper and more reliable than guessing from `nextHoldId()`, which another
 * payer may have moved in the meantime:
 *
 * ```ts
 * const opened = fiduciaEventsFromReceipt(receipt).find((e) => e.name === "HoldAuthorized");
 * if (opened) console.log("hold", opened.id);
 * ```
 */
export function fiduciaEventsFromReceipt(receipt: TransactionReceipt): FiduciaEvent[] {
  return fiduciaEventsFromLogs(receipt.logs);
}

function sortEvents(events: FiduciaEvent[]): FiduciaEvent[] {
  return events.sort((a, b) => {
    if (a.blockNumber !== b.blockNumber) return a.blockNumber < b.blockNumber ? -1 : 1;
    return a.logIndex - b.logIndex;
  });
}

function filterByName(
  events: FiduciaEvent[],
  names: readonly FiduciaEventName[] | undefined,
): FiduciaEvent[] {
  if (names === undefined || names.length === 0) return events;
  const wanted = new Set<string>(names);
  return events.filter((e) => wanted.has(e.name));
}

/*//////////////////////////////////////////////////////////////
                           BOUNDED SCANS
//////////////////////////////////////////////////////////////*/

/** The slice of a viem public client the log readers need. */
export type FiduciaLogReader = Pick<PublicClient, "getLogs" | "getBlockNumber">;

/** Additionally needed for the server-side filter tail. */
export type FiduciaFilterClient = Pick<
  PublicClient,
  "createEventFilter" | "getFilterChanges" | "uninstallFilter"
>;

export type FiduciaEventClient = FiduciaLogReader & FiduciaFilterClient;

/**
 * An address-only `eth_newFilter` handle.
 *
 * Inferred from the call rather than written out: viem's `Filter` type carries
 * eight generics, and spelling them here would be a second place to get them
 * wrong. Module-local, so none of it reaches the emitted declarations.
 */
async function installLogFilter(
  client: FiduciaFilterClient,
  address: Address,
  fromBlock: bigint,
): Promise<ReturnType<FiduciaFilterClient["createEventFilter"]> extends Promise<infer T> ? T : never> {
  return client.createEventFilter({address, fromBlock});
}

type FiduciaLogFilter = Awaited<ReturnType<typeof installLogFilter>>;

export type FetchFiduciaLogsOptions = {
  /** The vault address. Required — an unfiltered scan of the whole chain is not useful. */
  address: Address;
  /** First block to scan, inclusive. Required; see {@link FiduciaBlockRangeError}. */
  fromBlock: bigint;
  /** Last block to scan, inclusive. Required. */
  toBlock: bigint;
  /**
   * Maximum `toBlock - fromBlock` per request, i.e. a window of `chunkSpan + 1`
   * blocks. Defaults to {@link DEFAULT_LOG_CHUNK_SPAN}, the node's own cap.
   * Halved automatically if a provider still rejects the range.
   */
  chunkSpan?: bigint;
  /** Keep only these events. Filtered after decoding — see the note in {@link fetchFiduciaLogs}. */
  eventNames?: readonly FiduciaEventName[];
  /** Attempts per chunk before giving up. Default 3. */
  retries?: number;
  /** Base delay between attempts, in ms. Doubles each attempt. Default 400. */
  retryDelayMs?: number;
  /** Called after each chunk, with the range that chunk covered. */
  onProgress?: (p: {fromBlock: bigint; toBlock: bigint; found: number; requests: number}) => void;
};

export type FetchFiduciaLogsResult = {
  events: FiduciaEvent[];
  /** Echo of the range actually requested. */
  fromBlock: bigint;
  /** Highest block covered. Persist this as your cursor. */
  lastScannedBlock: bigint;
  /** Where a follow-up scan should start. */
  nextFromBlock: bigint;
  /** How many `eth_getLogs` calls it took. Useful for spotting runaway backfills. */
  requests: number;
};

/**
 * Scan a bounded block range for Fiducia events, walking it in chunks the node
 * will actually accept.
 *
 * Both bounds are mandatory and validated: an `eth_getLogs` with no bounds
 * returns an empty result instead of an error, so this throws
 * {@link FiduciaBlockRangeError} rather than let that become "no activity".
 *
 * `eventNames` filters after decoding rather than by topic. The vault emits
 * only seven event types and the address filter already narrows the query to
 * one contract, so a topic filter would save very little and would double the
 * number of code paths that can be wrong.
 *
 * @throws {FiduciaBlockRangeError} when a bound is missing or negative.
 * @throws {FiduciaLogScanError} when a chunk fails after its retries. The error
 *         carries `resumeFromBlock`.
 */
export async function fetchFiduciaLogs(
  client: FiduciaLogReader,
  options: FetchFiduciaLogsOptions,
): Promise<FetchFiduciaLogsResult> {
  const {address, eventNames, retries = 3, retryDelayMs = 400, onProgress} = options;

  // Runtime checks, not just types: a JS caller, a JSON config or an
  // `undefined` cursor from storage all reach here with no bounds, and the RPC
  // would answer `{"result":[]}` instead of complaining.
  assertBound("fromBlock", options.fromBlock);
  assertBound("toBlock", options.toBlock);
  if (!address) {
    throw new FiduciaBlockRangeError(
      "fetchFiduciaLogs needs the vault address — an address-less log scan would read the whole chain.",
    );
  }

  const fromBlock = options.fromBlock;
  const toBlock = options.toBlock;

  // Nothing to do: a poll loop whose cursor is already at the head lands here
  // every tick, so this is a normal result rather than an error.
  if (toBlock < fromBlock) {
    return {events: [], fromBlock, lastScannedBlock: toBlock, nextFromBlock: fromBlock, requests: 0};
  }

  let span = clampSpan(options.chunkSpan ?? DEFAULT_LOG_CHUNK_SPAN);
  let cursor = fromBlock;
  let requests = 0;
  const events: FiduciaEvent[] = [];

  while (cursor <= toBlock) {
    let end = endOfChunk(cursor, span, toBlock);
    let attempt = 0;
    let narrowings = 0;
    let delivered = false;

    while (!delivered) {
      try {
        const logs = await client.getLogs({address, fromBlock: cursor, toBlock: end});
        requests += 1;
        events.push(...fiduciaEventsFromLogs(logs));
        delivered = true;
      } catch (err) {
        requests += 1;

        // A provider stricter than Aevum's 1000: narrow the window and retry
        // without burning a retry, down to MIN_LOG_CHUNK_SPAN.
        if (isRangeTooLarge(err) && span > MIN_LOG_CHUNK_SPAN && narrowings < 8) {
          span = clampSpan(span / 2n);
          narrowings += 1;
          end = endOfChunk(cursor, span, toBlock);
          continue;
        }

        attempt += 1;
        if (attempt >= Math.max(1, retries)) {
          throw new FiduciaLogScanError(
            `Could not read Fiducia logs for blocks ${cursor}–${end} after ${attempt} attempts. ` +
              `Resume from block ${cursor}.`,
            cursor,
            {cause: err},
          );
        }
        await sleep(retryDelayMs * 2 ** (attempt - 1));
      }
    }

    onProgress?.({fromBlock: cursor, toBlock: end, found: events.length, requests});
    cursor = end + 1n;
  }

  return {
    events: filterByName(sortEvents(events), eventNames),
    fromBlock,
    lastScannedBlock: toBlock,
    nextFromBlock: toBlock + 1n,
    requests,
  };
}

/**
 * Every Fiducia event in one block, by hash.
 *
 * A `blockHash` query bypasses the 1000-block range cap entirely, so this is
 * the right call when you already have a hash — from a receipt, or from a block
 * you are walking — and it is immune to a reorg renumbering the block under you.
 */
export async function fetchFiduciaLogsInBlock(
  client: FiduciaLogReader,
  args: {address: Address; blockHash: Hash; eventNames?: readonly FiduciaEventName[]},
): Promise<FiduciaEvent[]> {
  const logs = await client.getLogs({address: args.address, blockHash: args.blockHash});
  return filterByName(fiduciaEventsFromLogs(logs), args.eventNames);
}

/*//////////////////////////////////////////////////////////////
                            SUBSCRIPTION
//////////////////////////////////////////////////////////////*/

export type FiduciaTransport = "filter" | "getLogs";

export type WatchFiduciaEventsOptions = {
  address: Address;
  /**
   * Where to start, inclusive. Omit to start at the current head and only
   * report what happens from now on. Pass the vault's deployment block to
   * backfill first — at ~1.0 s blocks that is one request per 1001 blocks.
   */
  fromBlock?: bigint;
  chunkSpan?: bigint;
  eventNames?: readonly FiduciaEventName[];
  /** Milliseconds between polls. Default 2000, matching the SDK's clients. */
  pollIntervalMs?: number;
  /**
   * Use `eth_newFilter` for the live tail. Default true. Set false to force the
   * `eth_getLogs` path — useful behind a load balancer that routes successive
   * requests to different nodes, since Erigon filter ids are per-node.
   */
  useServerFilter?: boolean;
  retries?: number;
  retryDelayMs?: number;
  /** Called with each non-empty, block-ordered batch. Awaited, so it can backpressure. */
  onEvents: (events: FiduciaEvent[]) => void | Promise<void>;
  /** Called whenever the cursor advances. Persist it to resume after a restart. */
  onCursor?: (block: bigint) => void;
  /** Called for every poll failure. The loop keeps going; without this they are silent. */
  onError?: (err: unknown) => void;
  /** Called when the transport changes, e.g. a dropped filter forcing a getLogs catch-up. */
  onTransport?: (transport: FiduciaTransport, reason: string) => void;
};

/** Stop handle. `cursor()` is the highest block whose events have been delivered. */
export type FiduciaSubscription = {
  stop: () => void;
  cursor: () => bigint | undefined;
};

/**
 * Follow Fiducia events by polling, with a stop handle.
 *
 * ```ts
 * const sub = watchFiduciaEvents(client, {
 *   address: vault,
 *   onEvents: (batch) => batch.forEach((e) => console.log(e.name, e.transactionHash)),
 * });
 * // later
 * sub.stop();
 * ```
 *
 * The loop installs a server-side filter for the live tail and falls back to
 * chunked `eth_getLogs` whenever the filter id is gone — which it will be, since
 * Erigon expires idle filters — then reinstalls it. The cursor is advanced only
 * to a block height that was observed *before* the filter was queried, so the
 * filter cannot report a log for a block the cursor has already passed.
 */
export function watchFiduciaEvents(
  client: FiduciaEventClient,
  options: WatchFiduciaEventsOptions,
): FiduciaSubscription {
  const {
    address,
    chunkSpan,
    eventNames,
    pollIntervalMs = 2_000,
    useServerFilter = true,
    retries = 3,
    retryDelayMs = 400,
    onEvents,
    onCursor,
    onError,
    onTransport,
  } = options;

  let stopped = false;
  let cursor: bigint | undefined;
  let filter: FiduciaLogFilter | undefined;
  let filtersUsable = useServerFilter;

  const advance = (block: bigint): void => {
    if (cursor === undefined || block > cursor) {
      cursor = block;
      onCursor?.(block);
    }
  };

  const deliver = async (events: FiduciaEvent[]): Promise<void> => {
    const wanted = filterByName(events, eventNames);
    if (wanted.length > 0) await onEvents(wanted);
  };

  /** Chunked getLogs from `cursor + 1` to `head`. Used for backfill and recovery. */
  const catchUp = async (head: bigint): Promise<void> => {
    if (cursor === undefined) return;
    if (head <= cursor) return;
    const result = await fetchFiduciaLogs(client, {
      address,
      fromBlock: cursor + 1n,
      toBlock: head,
      chunkSpan,
      retries,
      retryDelayMs,
    });
    await deliver(result.events);
    advance(result.lastScannedBlock);
  };

  const dropFilter = async (): Promise<void> => {
    const current = filter;
    filter = undefined;
    if (current === undefined) return;
    try {
      await client.uninstallFilter({filter: current});
    } catch {
      // A filter we cannot uninstall is a filter the node already forgot.
    }
  };

  /**
   * Establish the cursor.
   *
   * The backfill is driven by `options.fromBlock` directly rather than by
   * seeding `cursor = fromBlock - 1n`: with `fromBlock: 0n` that subtraction
   * underflows, and clamping it to `0n` would silently skip block 0. Retried
   * from the poll loop if it throws, so a failed first request does not quietly
   * downgrade a backfill into a live tail.
   */
  const initCursor = async (): Promise<void> => {
    const head = await client.getBlockNumber();
    const start = options.fromBlock;

    if (start === undefined) {
      // Live tail only: treat the current head as already seen.
      advance(head);
      return;
    }

    onTransport?.("getLogs", `backfilling blocks ${start}–${head}`);

    if (head < start) {
      // Asked to start from a block the chain has not reached. `start > head`
      // means `start >= 1n`, so this cannot underflow.
      advance(start - 1n);
      return;
    }

    const result = await fetchFiduciaLogs(client, {
      address,
      fromBlock: start,
      toBlock: head,
      chunkSpan,
      retries,
      retryDelayMs,
    });
    await deliver(result.events);
    advance(result.lastScannedBlock);
  };

  const run = async (): Promise<void> => {
    while (!stopped) {
      try {
        if (cursor === undefined) await initCursor();
        const delivered = cursor;
        if (delivered === undefined) {
          throw new Error("watchFiduciaEvents could not establish a starting block.");
        }

        if (filtersUsable && filter === undefined) {
          const from = delivered + 1n;
          try {
            filter = await installLogFilter(client, address, from);
            onTransport?.("filter", `installed eth_newFilter from block ${from}`);
          } catch (err) {
            // No filter support, or the node refused. Stop asking and poll.
            filtersUsable = false;
            onTransport?.("getLogs", `eth_newFilter unavailable: ${messageOf(err)}`);
          }
        }

        if (filter !== undefined) {
          // Read the head *before* querying the filter. The filter advances to
          // at least this height when queried, so everything up to `head` is
          // accounted for by the changes we are about to receive. Reading it
          // afterwards instead would give no lower bound and could skip blocks.
          const head = await client.getBlockNumber();
          try {
            const changes = await client.getFilterChanges({filter});
            await deliver(fiduciaEventsFromLogs(changes));
            advance(head);
          } catch (err) {
            if (!isFilterGone(err)) throw err;
            onTransport?.("getLogs", "filter id was dropped by the node; catching up");
            await dropFilter();
            await catchUp(head);
          }
        } else {
          await catchUp(await client.getBlockNumber());
        }
      } catch (err) {
        onError?.(err);
        // A failed filter poll may have left a stale id; rebuild it next tick.
        await dropFilter();
      }

      await sleep(pollIntervalMs);
    }

    await dropFilter();
  };

  void run();

  return {
    stop: () => {
      stopped = true;
    },
    cursor: () => cursor,
  };
}

/*//////////////////////////////////////////////////////////////
                              INTERNALS
//////////////////////////////////////////////////////////////*/

function assertBound(label: string, value: bigint | undefined): void {
  if (typeof value !== "bigint") {
    throw new FiduciaBlockRangeError(
      `fetchFiduciaLogs needs an explicit ${label}. An eth_getLogs call with no block bounds ` +
        `returns an empty result instead of an error on Aevum, which would look like ` +
        `"no activity" rather than a bug.`,
    );
  }
  if (value < 0n) {
    throw new FiduciaBlockRangeError(`${label} cannot be negative; got ${value}.`);
  }
}

function endOfChunk(cursor: bigint, span: bigint, toBlock: bigint): bigint {
  const end = cursor + span;
  return end > toBlock ? toBlock : end;
}

function clampSpan(span: bigint): bigint {
  if (span < MIN_LOG_CHUNK_SPAN) return MIN_LOG_CHUNK_SPAN;
  if (span > MAX_LOG_BLOCK_SPAN) return MAX_LOG_BLOCK_SPAN;
  return span;
}

/** `block range too large, max range: 1000` and the equivalents other providers use. */
function isRangeTooLarge(err: unknown): boolean {
  return /block range too large|range too large|max range|exceeds? (the )?max(imum)? block range|query returned more than|too many (logs|results)|log response size exceeded/i.test(
    messageOf(err),
  );
}

/** Erigon drops idle filters; the id then reads as unknown rather than empty. */
function isFilterGone(err: unknown): boolean {
  return /filter not found|unknown filter|filter does not exist|invalid filter id|filter id/i.test(
    messageOf(err),
  );
}

function messageOf(err: unknown): string {
  if (err instanceof BaseError) {
    return err.shortMessage ? `${err.shortMessage}\n${err.message}` : err.message;
  }
  if (err instanceof Error) return err.message;
  return String(err);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, Math.max(0, ms));
  });
}

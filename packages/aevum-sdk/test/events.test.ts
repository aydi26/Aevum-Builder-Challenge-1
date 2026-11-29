import {encodeAbiParameters, encodeEventTopics, type Hex, type Log} from "viem";
import {describe, expect, it} from "vitest";
import {
  DEFAULT_LOG_CHUNK_SPAN,
  FiduciaBlockRangeError,
  FiduciaLogScanError,
  MAX_LOG_BLOCK_SPAN,
  MIN_LOG_CHUNK_SPAN,
  fetchFiduciaLogs,
  fetchFiduciaLogsInBlock,
  fiduciaEventsFromLogs,
  type FetchFiduciaLogsOptions,
  type FiduciaLogReader,
} from "../src/events.js";
import {tusd8} from "../src/tokens.js";
import {AGENT, BLOCK_HASH, EXPIRY, MERCHANT, PAYER, TX_HASH, VAULT} from "./fixtures.js";

/*//////////////////////////////////////////////////////////////
                             LOG STUBBING
//////////////////////////////////////////////////////////////*/

type GetLogsArgs = {fromBlock?: bigint; toBlock?: bigint; blockHash?: Hex};
type Recorded = {fromBlock?: bigint; toBlock?: bigint; blockHash?: Hex};

type Stub = {
  client: FiduciaLogReader;
  calls: Recorded[];
  spans: () => bigint[];
};

/**
 * A fake `eth_getLogs` transport.
 *
 * `maxSpan` reproduces the node's own rule — Aevum answers
 * `block range too large, max range: 1000` for anything wider — so the chunking
 * logic is tested against the constraint it exists for, not against a mock that
 * accepts everything.
 */
function stubLogs(opts: {
  head?: bigint;
  logs?: readonly Log[];
  maxSpan?: bigint;
  failFirst?: number;
  failWith?: Error;
} = {}): Stub {
  const calls: Recorded[] = [];
  let failuresLeft = opts.failFirst ?? 0;

  const getLogs = async (args: GetLogsArgs): Promise<Log[]> => {
    calls.push({fromBlock: args.fromBlock, toBlock: args.toBlock, blockHash: args.blockHash});

    if (args.blockHash === undefined) {
      if (args.fromBlock === undefined || args.toBlock === undefined) {
        // Exactly what the real node does: an empty result, not an error.
        return [];
      }
      if (opts.maxSpan !== undefined && args.toBlock - args.fromBlock > opts.maxSpan) {
        throw new Error(`block range too large, max range: ${opts.maxSpan}`);
      }
    }

    if (failuresLeft > 0) {
      failuresLeft -= 1;
      throw opts.failWith ?? new Error("fetch failed");
    }

    return (opts.logs ?? []).filter((log) => {
      if (args.blockHash !== undefined) return log.blockHash === args.blockHash;
      if (args.fromBlock === undefined || args.toBlock === undefined) return false;
      if (log.blockNumber === null) return false;
      return log.blockNumber >= args.fromBlock && log.blockNumber <= args.toBlock;
    });
  };

  const client = {
    getBlockNumber: async (): Promise<bigint> => opts.head ?? 0n,
    getLogs,
    // The stub implements only what the readers call; viem's full generic
    // signature is not reproducible by hand, so it is asserted once here
    // instead of being spread across every test.
  } as unknown as FiduciaLogReader;

  return {
    client,
    calls,
    spans: () =>
      calls
        .filter((c) => c.fromBlock !== undefined && c.toBlock !== undefined)
        .map((c) => (c.toBlock as bigint) - (c.fromBlock as bigint)),
  };
}

function scan(client: FiduciaLogReader, over: Partial<FetchFiduciaLogsOptions> = {}) {
  return fetchFiduciaLogs(client, {
    address: VAULT,
    fromBlock: 0n,
    toBlock: 0n,
    retries: 3,
    retryDelayMs: 0,
    ...over,
  });
}

/*//////////////////////////////////////////////////////////////
                           EVENT STUBBING
//////////////////////////////////////////////////////////////*/

// `encodeEventTopics` can return a nested array per topic (its OR-filter form),
// so the parameter is as wide as its return type and narrowed once below.
type EncodedTopics = readonly (Hex | readonly Hex[] | null)[];

function log(args: {
  topics: EncodedTopics;
  data: Hex;
  blockNumber: bigint;
  logIndex: number;
}): Log {
  return {
    address: VAULT,
    topics: args.topics as [Hex, ...Hex[]],
    data: args.data,
    blockNumber: args.blockNumber,
    blockHash: BLOCK_HASH,
    logIndex: args.logIndex,
    transactionHash: TX_HASH,
    transactionIndex: 0,
    removed: false,
  };
}

function holdAuthorizedLog(blockNumber: bigint, logIndex: number, id: bigint): Log {
  return log({
    topics: encodeEventTopics({
      abi: [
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
      ],
      eventName: "HoldAuthorized",
      args: {id, payer: PAYER, merchant: MERCHANT},
    }),
    data: encodeAbiParameters(
      [{type: "uint128"}, {type: "uint64"}],
      [tusd8("200"), EXPIRY],
    ),
    blockNumber,
    logIndex,
  });
}

function remainderReleasedLog(blockNumber: bigint, logIndex: number, id: bigint): Log {
  return log({
    topics: encodeEventTopics({
      abi: [
        {
          type: "event",
          name: "RemainderReleased",
          inputs: [
            {name: "id", type: "uint256", indexed: true},
            {name: "payer", type: "address", indexed: true},
            {name: "amount", type: "uint128", indexed: false},
          ],
        },
      ],
      eventName: "RemainderReleased",
      args: {id, payer: PAYER},
    }),
    data: encodeAbiParameters([{type: "uint128"}], [tusd8("60")]),
    blockNumber,
    logIndex,
  });
}

function mandateRevokedLog(blockNumber: bigint, logIndex: number): Log {
  return log({
    topics: encodeEventTopics({
      abi: [
        {
          type: "event",
          name: "MandateRevoked",
          inputs: [
            {name: "merchant", type: "address", indexed: true},
            {name: "agent", type: "address", indexed: true},
            {name: "spentAtRevocation", type: "uint128", indexed: false},
          ],
        },
      ],
      eventName: "MandateRevoked",
      args: {merchant: MERCHANT, agent: AGENT},
    }),
    data: encodeAbiParameters([{type: "uint128"}], [tusd8("40")]),
    blockNumber,
    logIndex,
  });
}

/*//////////////////////////////////////////////////////////////
                                TESTS
//////////////////////////////////////////////////////////////*/

describe("block range constants", () => {
  it("defaults to the node's own documented cap, not a guess", () => {
    // Verified: `toBlock - fromBlock <= 1000` is accepted, 1001 fails with
    // `{"code":-32000,"message":"block range too large, max range: 1000"}`.
    expect(MAX_LOG_BLOCK_SPAN).toBe(1000n);
    expect(DEFAULT_LOG_CHUNK_SPAN).toBe(MAX_LOG_BLOCK_SPAN);
    expect(MIN_LOG_CHUNK_SPAN).toBeLessThan(MAX_LOG_BLOCK_SPAN);
  });
});

describe("fetchFiduciaLogs refuses an unbounded query", () => {
  it("throws rather than let an empty result mean 'no activity'", async () => {
    const {client, calls} = stubLogs();
    const bad = {address: VAULT} as unknown as FetchFiduciaLogsOptions;

    await expect(fetchFiduciaLogs(client, bad)).rejects.toBeInstanceOf(FiduciaBlockRangeError);
    await expect(fetchFiduciaLogs(client, bad)).rejects.toThrowError(
      /needs an explicit fromBlock/,
    );
    // And crucially, it never reached the RPC.
    expect(calls).toHaveLength(0);
  });

  it("throws when only toBlock is missing", async () => {
    const {client} = stubLogs();
    const bad = {address: VAULT, fromBlock: 1n} as unknown as FetchFiduciaLogsOptions;
    await expect(fetchFiduciaLogs(client, bad)).rejects.toThrowError(/needs an explicit toBlock/);
  });

  it("rejects a negative bound", async () => {
    const {client} = stubLogs();
    await expect(scan(client, {fromBlock: -1n, toBlock: 10n})).rejects.toThrowError(
      /fromBlock cannot be negative/,
    );
  });

  it("rejects a missing address", async () => {
    const {client} = stubLogs();
    const bad = {fromBlock: 0n, toBlock: 10n} as unknown as FetchFiduciaLogsOptions;
    await expect(fetchFiduciaLogs(client, bad)).rejects.toThrowError(/needs the vault address/);
  });

  it("demonstrates the trap it is guarding: the stub answers [] for no bounds", async () => {
    const {client} = stubLogs();
    // Reaching past the helper, straight at the transport, to show what would
    // have happened without the guard.
    const raw = await client.getLogs({address: VAULT});
    expect(raw).toEqual([]);
  });
});

describe("fetchFiduciaLogs chunking", () => {
  it("walks a wide range in chunks the node accepts", async () => {
    const {client, calls, spans} = stubLogs({maxSpan: MAX_LOG_BLOCK_SPAN});
    const result = await scan(client, {fromBlock: 1n, toBlock: 2500n});

    expect(calls).toEqual([
      {fromBlock: 1n, toBlock: 1001n, blockHash: undefined},
      {fromBlock: 1002n, toBlock: 2002n, blockHash: undefined},
      {fromBlock: 2003n, toBlock: 2500n, blockHash: undefined},
    ]);
    // Every window is inside the limit, and the chunks tile the range with no
    // gap and no overlap.
    expect(Math.max(...spans().map(Number))).toBeLessThanOrEqual(Number(MAX_LOG_BLOCK_SPAN));
    expect(result.requests).toBe(3);
    expect(result.lastScannedBlock).toBe(2500n);
    expect(result.nextFromBlock).toBe(2501n);
  });

  it("honours an explicit chunkSpan", async () => {
    const {client, calls} = stubLogs();
    await scan(client, {fromBlock: 0n, toBlock: 250n, chunkSpan: 100n});
    expect(calls.map((c) => [c.fromBlock, c.toBlock])).toEqual([
      [0n, 100n],
      [101n, 201n],
      [202n, 250n],
    ]);
  });

  it("clamps a chunkSpan above the node's limit", async () => {
    const {client, spans} = stubLogs({maxSpan: MAX_LOG_BLOCK_SPAN});
    await scan(client, {fromBlock: 0n, toBlock: 5000n, chunkSpan: 50_000n});
    for (const span of spans()) expect(span).toBeLessThanOrEqual(MAX_LOG_BLOCK_SPAN);
  });

  it("clamps a chunkSpan below the floor", async () => {
    const {client, spans} = stubLogs();
    await scan(client, {fromBlock: 0n, toBlock: 100n, chunkSpan: 1n});
    expect(spans()[0]).toBe(MIN_LOG_CHUNK_SPAN);
  });

  it("makes exactly one request for a single-block range", async () => {
    const {client, calls} = stubLogs();
    const result = await scan(client, {fromBlock: 42n, toBlock: 42n});
    expect(calls).toEqual([{fromBlock: 42n, toBlock: 42n, blockHash: undefined}]);
    expect(result.requests).toBe(1);
  });

  it("makes no request at all when the cursor is already at the head", async () => {
    const {client, calls} = stubLogs();
    const result = await scan(client, {fromBlock: 100n, toBlock: 99n});
    expect(calls).toHaveLength(0);
    expect(result.events).toEqual([]);
    expect(result.requests).toBe(0);
    expect(result.nextFromBlock).toBe(100n);
  });

  it("reports progress per chunk", async () => {
    const {client} = stubLogs();
    const seen: Array<[bigint, bigint]> = [];
    await scan(client, {
      fromBlock: 0n,
      toBlock: 120n,
      chunkSpan: 50n,
      onProgress: (p) => seen.push([p.fromBlock, p.toBlock]),
    });
    expect(seen).toEqual([
      [0n, 50n],
      [51n, 101n],
      [102n, 120n],
    ]);
  });
});

describe("fetchFiduciaLogs adapts to a stricter provider", () => {
  it("halves the window when told the range is too large, then keeps the smaller one", async () => {
    // A provider that only allows 400, while we default to the node's 1000.
    const {client, spans} = stubLogs({maxSpan: 400n});
    const result = await scan(client, {fromBlock: 0n, toBlock: 1200n});

    // First attempt at 1000 is rejected, 500 is rejected, 250 sticks.
    expect(spans().slice(0, 2)).toEqual([1000n, 500n]);
    for (const span of spans().slice(2)) expect(span).toBeLessThanOrEqual(400n);
    expect(result.lastScannedBlock).toBe(1200n);
  });

  it("gives up with a resumable error when retries run out", async () => {
    const {client} = stubLogs({failFirst: 99});
    try {
      await scan(client, {fromBlock: 500n, toBlock: 600n, retries: 2});
      expect.unreachable("should have thrown");
    } catch (err) {
      expect(err).toBeInstanceOf(FiduciaLogScanError);
      const scanErr = err as FiduciaLogScanError;
      expect(scanErr.resumeFromBlock).toBe(500n);
      expect(scanErr.message).toMatch(/blocks 500–600 after 2 attempts/);
      expect(scanErr.cause).toBeInstanceOf(Error);
    }
  });

  it("retries a transient failure and succeeds", async () => {
    const {client, calls} = stubLogs({failFirst: 1, logs: [holdAuthorizedLog(5n, 0, 1n)]});
    const result = await scan(client, {fromBlock: 0n, toBlock: 10n, retries: 3});
    expect(calls).toHaveLength(2);
    expect(result.events).toHaveLength(1);
    expect(result.requests).toBe(2);
  });
});

describe("fetchFiduciaLogsInBlock", () => {
  it("queries by blockHash, which bypasses the range cap entirely", async () => {
    const {client, calls} = stubLogs({logs: [holdAuthorizedLog(7n, 0, 3n)]});
    const events = await fetchFiduciaLogsInBlock(client, {address: VAULT, blockHash: BLOCK_HASH});
    expect(calls).toEqual([{fromBlock: undefined, toBlock: undefined, blockHash: BLOCK_HASH}]);
    expect(events).toHaveLength(1);
    expect(events[0]?.name).toBe("HoldAuthorized");
  });
});

describe("decoding", () => {
  it("decodes HoldAuthorized into a typed object", () => {
    const [event] = fiduciaEventsFromLogs([holdAuthorizedLog(12n, 3, 9n)]);
    expect(event).toBeDefined();
    if (event?.name !== "HoldAuthorized") throw new Error("wrong event");
    expect(event.id).toBe(9n);
    expect(event.payer).toBe(PAYER);
    expect(event.merchant).toBe(MERCHANT);
    expect(event.amount).toBe(tusd8("200"));
    expect(event.expiry).toBe(EXPIRY);
    expect(event.blockNumber).toBe(12n);
    expect(event.logIndex).toBe(3);
    expect(event.transactionHash).toBe(TX_HASH);
    expect(event.address).toBe(VAULT);
    expect(event.removed).toBe(false);
  });

  it("decodes RemainderReleased — captureAndClose's refund, not a void", () => {
    // Three release paths, one event each: void -> HoldVoided,
    // reclaim -> HoldReclaimed, captureAndClose's refund -> RemainderReleased.
    // Decoding only two would make a "returned to payer" total come out short.
    const [event] = fiduciaEventsFromLogs([remainderReleasedLog(30n, 1, 4n)]);
    if (event?.name !== "RemainderReleased") throw new Error("wrong event");
    expect(event.id).toBe(4n);
    expect(event.payer).toBe(PAYER);
    expect(event.amount).toBe(tusd8("60"));
  });

  it("decodes a whole captureAndClose transaction: captured then released", async () => {
    const {client} = stubLogs({
      logs: [holdAuthorizedLog(1n, 0, 4n), remainderReleasedLog(9n, 1, 4n)],
    });
    const {events} = await scan(client, {fromBlock: 0n, toBlock: 10n});
    expect(events.map((e) => e.name)).toEqual(["HoldAuthorized", "RemainderReleased"]);
  });

  it("decodes MandateRevoked, including the incident-review figure", () => {
    const [event] = fiduciaEventsFromLogs([mandateRevokedLog(20n, 0)]);
    if (event?.name !== "MandateRevoked") throw new Error("wrong event");
    expect(event.merchant).toBe(MERCHANT);
    expect(event.agent).toBe(AGENT);
    expect(event.spentAtRevocation).toBe(tusd8("40"));
  });

  it("orders events by block then log index", () => {
    const events = fiduciaEventsFromLogs([
      mandateRevokedLog(20n, 1),
      holdAuthorizedLog(20n, 0, 1n),
      holdAuthorizedLog(5n, 9, 2n),
    ]);
    expect(events.map((e) => [e.blockNumber, e.logIndex])).toEqual([
      [5n, 9],
      [20n, 0],
      [20n, 1],
    ]);
  });

  it("drops logs that are not Fiducia events instead of throwing", () => {
    const foreign = log({
      topics: ["0x1111111111111111111111111111111111111111111111111111111111111111"],
      data: "0x",
      blockNumber: 1n,
      logIndex: 0,
    });
    expect(fiduciaEventsFromLogs([foreign, holdAuthorizedLog(2n, 0, 1n)])).toHaveLength(1);
  });

  it("filters by event name when asked", async () => {
    const {client} = stubLogs({
      logs: [holdAuthorizedLog(1n, 0, 1n), mandateRevokedLog(2n, 0)],
    });
    const all = await scan(client, {fromBlock: 0n, toBlock: 10n});
    expect(all.events).toHaveLength(2);

    const onlyMandates = await scan(client, {
      fromBlock: 0n,
      toBlock: 10n,
      eventNames: ["MandateRevoked"],
    });
    expect(onlyMandates.events.map((e) => e.name)).toEqual(["MandateRevoked"]);
  });
});

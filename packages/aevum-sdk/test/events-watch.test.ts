import {encodeAbiParameters, encodeEventTopics, type Hex, type Log} from "viem";
import {afterEach, describe, expect, it} from "vitest";
import {
  watchFiduciaEvents,
  type FiduciaEvent,
  type FiduciaEventClient,
  type FiduciaSubscription,
  type FiduciaTransport,
} from "../src/events.js";
import {tusd8} from "../src/tokens.js";
import {BLOCK_HASH, EXPIRY, MERCHANT, PAYER, TX_HASH, VAULT} from "./fixtures.js";

function holdAuthorizedLog(blockNumber: bigint, id: bigint): Log {
  const topics = encodeEventTopics({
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
  });
  return {
    address: VAULT,
    topics: topics as [Hex, ...Hex[]],
    data: encodeAbiParameters([{type: "uint128"}, {type: "uint64"}], [tusd8("200"), EXPIRY]),
    blockNumber,
    blockHash: BLOCK_HASH,
    logIndex: 0,
    transactionHash: TX_HASH,
    transactionIndex: 0,
    removed: false,
  };
}

type Trace = {
  head: bigint;
  filtersCreated: number;
  filtersUninstalled: number;
  filterPolls: number;
  logRanges: Array<[bigint, bigint]>;
};

/**
 * A fake node that can be told to forget its filter — which is what Erigon does
 * to an idle filter, and therefore the path most likely to silently lose events
 * if the fallback is wrong.
 */
function stubNode(opts: {
  head: bigint;
  logs?: readonly Log[];
  /** Successive `eth_getFilterChanges` payloads. */
  changes?: readonly (readonly Log[])[];
  /** Throw "filter not found" from the Nth poll onwards (1-based). */
  dropFilterFromPoll?: number;
  /** Refuse `eth_newFilter` outright. */
  noFilterSupport?: boolean;
}): {client: FiduciaEventClient; trace: Trace} {
  const trace: Trace = {
    head: opts.head,
    filtersCreated: 0,
    filtersUninstalled: 0,
    filterPolls: 0,
    logRanges: [],
  };
  const changes = [...(opts.changes ?? [])];

  const node = {
    getBlockNumber: async (): Promise<bigint> => trace.head,

    getLogs: async (args: {fromBlock?: bigint; toBlock?: bigint}): Promise<Log[]> => {
      if (args.fromBlock === undefined || args.toBlock === undefined) return [];
      trace.logRanges.push([args.fromBlock, args.toBlock]);
      return (opts.logs ?? []).filter(
        (l) =>
          l.blockNumber !== null &&
          l.blockNumber >= (args.fromBlock as bigint) &&
          l.blockNumber <= (args.toBlock as bigint),
      );
    },

    createEventFilter: async (): Promise<{id: Hex}> => {
      if (opts.noFilterSupport === true) throw new Error("the method eth_newFilter does not exist");
      trace.filtersCreated += 1;
      return {id: "0xdeadbeef"};
    },

    getFilterChanges: async (): Promise<Log[]> => {
      trace.filterPolls += 1;
      if (opts.dropFilterFromPoll !== undefined && trace.filterPolls >= opts.dropFilterFromPoll) {
        throw new Error("filter not found");
      }
      return [...(changes.shift() ?? [])];
    },

    uninstallFilter: async (): Promise<boolean> => {
      trace.filtersUninstalled += 1;
      return true;
    },
    // The stub implements only the four methods the watcher calls; viem's full
    // generic client signature is not reproducible by hand.
  } as unknown as FiduciaEventClient;

  return {client: node, trace};
}

async function waitFor(predicate: () => boolean, label: string, timeoutMs = 3_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, 5));
  }
  throw new Error(`timed out waiting for: ${label}`);
}

const open: FiduciaSubscription[] = [];

function watch(
  client: FiduciaEventClient,
  options: Parameters<typeof watchFiduciaEvents>[1],
): FiduciaSubscription {
  const sub = watchFiduciaEvents(client, options);
  open.push(sub);
  return sub;
}

afterEach(() => {
  for (const sub of open.splice(0)) sub.stop();
});

describe("watchFiduciaEvents", () => {
  it("installs a server-side filter for the live tail", async () => {
    const {client, trace} = stubNode({
      head: 100n,
      changes: [[holdAuthorizedLog(101n, 1n)]],
    });
    const seen: FiduciaEvent[] = [];
    const sub = watch(client, {
      address: VAULT,
      pollIntervalMs: 1,
      onEvents: (batch) => {
        seen.push(...batch);
      },
    });

    await waitFor(() => seen.length > 0, "an event via the filter");
    expect(trace.filtersCreated).toBe(1);
    // No getLogs at all: the tail is served by the filter.
    expect(trace.logRanges).toEqual([]);
    expect(seen[0]?.name).toBe("HoldAuthorized");
    expect(sub.cursor()).toBeGreaterThanOrEqual(100n);
  });

  it("starts from the head when no fromBlock is given, so history is not replayed", async () => {
    const {client, trace} = stubNode({head: 500n, logs: [holdAuthorizedLog(10n, 1n)]});
    const seen: FiduciaEvent[] = [];
    const sub = watch(client, {
      address: VAULT,
      pollIntervalMs: 1,
      onEvents: (batch) => {
        seen.push(...batch);
      },
    });

    await waitFor(() => sub.cursor() !== undefined, "an initial cursor");
    expect(sub.cursor()).toBe(500n);
    expect(trace.logRanges).toEqual([]);
    expect(seen).toEqual([]);
  });

  it("backfills with chunked getLogs when given a fromBlock", async () => {
    const {client, trace} = stubNode({
      head: 2_500n,
      logs: [holdAuthorizedLog(1_500n, 4n)],
    });
    const seen: FiduciaEvent[] = [];
    const transports: Array<[FiduciaTransport, string]> = [];
    const sub = watch(client, {
      address: VAULT,
      fromBlock: 1n,
      pollIntervalMs: 1,
      onEvents: (batch) => {
        seen.push(...batch);
      },
      onTransport: (t, reason) => transports.push([t, reason]),
    });

    await waitFor(() => seen.length > 0, "a backfilled event");
    // Three chunks of at most 1001 blocks, exactly as fetchFiduciaLogs would.
    expect(trace.logRanges.slice(0, 3)).toEqual([
      [1n, 1001n],
      [1002n, 2002n],
      [2003n, 2500n],
    ]);
    expect(sub.cursor()).toBe(2_500n);
    expect(transports[0]?.[0]).toBe("getLogs");
    expect(transports[0]?.[1]).toContain("backfilling blocks 1–2500");
  });

  it("falls back to getLogs and reinstalls when the node drops the filter", async () => {
    const {client, trace} = stubNode({
      head: 100n,
      // The filter answers once, then its id is gone.
      changes: [[]],
      dropFilterFromPoll: 2,
      logs: [holdAuthorizedLog(100n, 7n)],
    });
    const transports: Array<[FiduciaTransport, string]> = [];
    const errors: unknown[] = [];
    watch(client, {
      address: VAULT,
      pollIntervalMs: 1,
      onEvents: () => undefined,
      onError: (err) => errors.push(err),
      onTransport: (t, reason) => transports.push([t, reason]),
    });

    await waitFor(
      () => transports.some(([, reason]) => reason.includes("filter id was dropped")),
      "the dropped-filter fallback",
    );
    await waitFor(() => trace.filtersCreated >= 2, "the filter being reinstalled");

    // The drop was handled as a transport change, not surfaced as an error.
    expect(errors).toEqual([]);
    expect(trace.filtersUninstalled).toBeGreaterThanOrEqual(1);
  });

  it("works on a node with no filter support at all", async () => {
    const {client, trace} = stubNode({
      head: 100n,
      noFilterSupport: true,
      logs: [holdAuthorizedLog(100n, 9n)],
    });
    const transports: Array<[FiduciaTransport, string]> = [];
    watch(client, {
      address: VAULT,
      fromBlock: 100n,
      pollIntervalMs: 1,
      onEvents: () => undefined,
      onTransport: (t, reason) => transports.push([t, reason]),
    });

    await waitFor(
      () => transports.some(([, reason]) => reason.includes("eth_newFilter unavailable")),
      "the no-filter fallback",
    );
    expect(trace.filtersCreated).toBe(0);
    expect(trace.logRanges.length).toBeGreaterThan(0);
  });

  it("can be told to skip filters entirely", async () => {
    const {client, trace} = stubNode({head: 100n, logs: [holdAuthorizedLog(100n, 2n)]});
    const seen: FiduciaEvent[] = [];
    watch(client, {
      address: VAULT,
      fromBlock: 90n,
      useServerFilter: false,
      pollIntervalMs: 1,
      onEvents: (batch) => {
        seen.push(...batch);
      },
    });

    await waitFor(() => seen.length > 0, "an event via getLogs");
    expect(trace.filtersCreated).toBe(0);
  });

  it("stops polling and releases the filter", async () => {
    const {client, trace} = stubNode({head: 100n, changes: [[]]});
    const sub = watch(client, {address: VAULT, pollIntervalMs: 1, onEvents: () => undefined});

    await waitFor(() => trace.filterPolls > 0, "a first poll");
    sub.stop();
    const after = trace.filterPolls;
    await new Promise((r) => setTimeout(r, 60));
    // At most the in-flight tick lands after stop(); it does not keep going.
    expect(trace.filterPolls - after).toBeLessThanOrEqual(1);
    await waitFor(() => trace.filtersUninstalled >= 1, "the filter being uninstalled");
  });

  it("keeps polling after a transient failure instead of dying", async () => {
    let calls = 0;
    const base = stubNode({head: 100n, changes: [[], []]});
    const flaky = {
      ...base.client,
      getBlockNumber: async (): Promise<bigint> => {
        calls += 1;
        if (calls === 1) throw new Error("fetch failed");
        return 100n;
      },
    } as unknown as FiduciaEventClient;

    const errors: unknown[] = [];
    const sub = watch(flaky, {
      address: VAULT,
      pollIntervalMs: 1,
      onEvents: () => undefined,
      onError: (err) => errors.push(err),
    });

    await waitFor(() => errors.length > 0, "the failure being reported");
    await waitFor(() => sub.cursor() !== undefined, "recovery after the failure");
    expect(sub.cursor()).toBe(100n);
  });
});

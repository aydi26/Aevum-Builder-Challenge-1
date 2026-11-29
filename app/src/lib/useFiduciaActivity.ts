"use client";

import {
  fetchFiduciaLogs,
  humanizeReadError,
  MAX_LOG_BLOCK_SPAN,
  watchFiduciaEvents,
  type FriendlyError,
  type FiduciaEvent,
  type FiduciaSubscription,
  type FiduciaTransport,
} from "@aevum/sdk";
import {useQueryClient} from "@tanstack/react-query";
import {useEffect, useRef, useState} from "react";

import {publicClient, VAULT_ADDRESS, VAULT_DEPLOY_BLOCK} from "./contracts";
import {FIDUCIA_QUERY_ROOT} from "./queries";

/**
 * The vault's event log, read the only way this chain allows.
 *
 * ## There is no WebSocket
 *
 * Aevum publishes no WS endpoint — `eth_subscribe` answers "notifications not
 * supported" and the upgrade returns HTTP 200 instead of 101 — so nothing here
 * can push. The SDK's `watchFiduciaEvents` polls, using a server-side
 * `eth_newFilter` for the live tail and falling back to chunked `eth_getLogs`
 * when Erigon drops the filter id (which it will: filters are per-node and
 * expire when idle). This hook does not reimplement any of that.
 *
 * ## Why two bounded windows instead of one backfill
 *
 * `eth_getLogs` caps a query at `toBlock - fromBlock <= 1000`, and at ~1s
 * blocks that is about 18 minutes of history per request. A naive "scan from the
 * deployment block to the head" therefore costs one request per 1000 blocks —
 * fine on the day of deployment, roughly 1,500 requests a fortnight later, and
 * growing. A page that gets slower every day is not a page anyone can demo.
 *
 * So the feed reads exactly two windows and says so in the UI:
 *
 *   1. **the vault's opening window** — `deployBlock … deployBlock + 1000`,
 *      which is where the seeded demo history lives;
 *   2. **the live tail** — the most recent 1000 blocks, followed by a filter.
 *
 * Two requests, constant forever, and both ends of the story visible. The
 * authoritative state of every hold comes from `getHold`, never from these
 * logs, so a gap in the middle costs nothing but a missing row in a feed.
 */
export type FiduciaActivity = {
  /** Newest first, deduplicated by transaction hash and log index. */
  events: FiduciaEvent[];
  /** Which transport the live tail settled on, and why. */
  transport?: {name: FiduciaTransport; reason: string};
  /** The last polling failure, humanized. The loop keeps running. */
  error?: FriendlyError;
  loading: boolean;
  /**
   * `true` once both windows have been read through without throwing.
   *
   * This is what separates "the vault has no events in these windows" from "we
   * could not ask". Both produce `events: []`, and a UI that only checks the
   * array length asserts the factual negative while the RPC is unreachable.
   * Only when this is `true` has the chain actually answered "nothing here".
   */
  scanned: boolean;
};

export function useFiduciaActivity(limit = 25): FiduciaActivity {
  const [events, setEvents] = useState<FiduciaEvent[]>([]);
  const [transport, setTransport] = useState<FiduciaActivity["transport"]>(undefined);
  const [error, setError] = useState<FriendlyError | undefined>(undefined);
  const [loading, setLoading] = useState(true);
  const [scanned, setScanned] = useState(false);
  const queryClient = useQueryClient();
  // Avoids a re-subscribe every time the limit prop happens to change.
  const limitRef = useRef(limit);
  limitRef.current = limit;

  useEffect(() => {
    const vault = VAULT_ADDRESS;
    if (vault === null) {
      setLoading(false);
      return;
    }

    setScanned(false);

    const client = publicClient();
    let cancelled = false;
    let subscription: FiduciaSubscription | undefined;

    const merge = (batch: readonly FiduciaEvent[], live: boolean): void => {
      if (cancelled || batch.length === 0) return;
      setEvents((previous) => dedupe([...previous, ...batch]).slice(0, limitRef.current));
      // A live event means the chain moved, so every read on the page is stale.
      // This is what makes the hold table update the moment a capture lands,
      // without shortening the polling interval for everyone.
      if (live) void queryClient.invalidateQueries({queryKey: FIDUCIA_QUERY_ROOT});
    };

    const start = async (): Promise<void> => {
      try {
        const head = await client.getBlockNumber();

        // Window 1 — the vault's opening blocks. One request.
        const history = await fetchFiduciaLogs(client, {
          address: vault,
          fromBlock: VAULT_DEPLOY_BLOCK,
          toBlock: min(VAULT_DEPLOY_BLOCK + MAX_LOG_BLOCK_SPAN, head),
        });
        merge(history.events, false);

        if (cancelled) return;

        // The chain answered. From here an empty feed is a fact about the
        // vault rather than a fact about our connection to it.
        setScanned(true);

        // Window 2 — the live tail. `watchFiduciaEvents` backfills this span with
        // one `eth_getLogs`, then installs a filter and polls it.
        const tailFrom =
          head > MAX_LOG_BLOCK_SPAN ? head - MAX_LOG_BLOCK_SPAN : VAULT_DEPLOY_BLOCK;
        subscription = watchFiduciaEvents(client, {
          address: vault,
          fromBlock: max(tailFrom, history.lastScannedBlock + 1n),
          pollIntervalMs: 4_000,
          onEvents: (batch) => merge(batch, true),
          onTransport: (name, reason) => {
            if (!cancelled) setTransport({name, reason});
          },
          onError: (err) => {
            if (!cancelled) setError(humanizeReadError(err));
          },
        });
      } catch (err) {
        if (!cancelled) setError(humanizeReadError(err));
      } finally {
        if (!cancelled) setLoading(false);
      }
    };

    void start();

    return () => {
      cancelled = true;
      subscription?.stop();
    };
  }, [queryClient]);

  return {events, transport, error, loading, scanned};
}

/** Newest first. `txHash:logIndex` is unique per log, which is the dedupe key. */
function dedupe(all: readonly FiduciaEvent[]): FiduciaEvent[] {
  const seen = new Map<string, FiduciaEvent>();
  for (const event of all) {
    seen.set(`${event.transactionHash}:${event.logIndex}`, event);
  }
  return [...seen.values()].sort((a, b) => {
    if (a.blockNumber !== b.blockNumber) return a.blockNumber > b.blockNumber ? -1 : 1;
    return b.logIndex - a.logIndex;
  });
}

const min = (a: bigint, b: bigint): bigint => (a < b ? a : b);
const max = (a: bigint, b: bigint): bigint => (a > b ? a : b);

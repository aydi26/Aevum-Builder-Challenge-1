"use client";

import {MAX_LOG_BLOCK_SPAN, shortenHex, type Hold8Event} from "@aevum/sdk";

import {blockLink, txLink} from "@/lib/contracts";
import {useHold8Activity} from "@/lib/useHold8Activity";

import {summarizeHold8Event} from "./TxStatus";
import {Card, EmptyState, Note, Pill, SectionHeading, Shimmer, type PillTone} from "./ui";

/**
 * The vault's event log — the on-chain proof that everything above actually
 * happened, rather than being a number this page made up.
 *
 * It also quietly carries the chain's two sharpest edges, which are worth a
 * reviewer seeing: there is no WebSocket here, and `eth_getLogs` caps a query
 * at 1000 blocks. The footnote says which transport the live tail settled on
 * and which windows were read, so nothing about the feed's coverage is implied.
 */
const EVENT_TONES: Record<Hold8Event["name"], PillTone> = {
  HoldAuthorized: "brand",
  AuthorizationIncreased: "brand",
  HoldCaptured: "ok",
  HoldVoided: "neutral",
  RemainderReleased: "neutral",
  HoldReclaimed: "neutral",
  MandateGranted: "warn",
  MandateRevoked: "bad",
};

export function ActivityFeed({limit = 25}: {limit?: number}) {
  const {events, transport, error, loading} = useHold8Activity(limit);

  return (
    <Card className="p-5 sm:p-6">
      <SectionHeading
        aside={
          transport ? (
            <Pill tone={transport.name === "filter" ? "ok" : "neutral"} dot pulse title={transport.reason}>
              {transport.name === "filter" ? "live via eth_newFilter" : "polling eth_getLogs"}
            </Pill>
          ) : null
        }
      >
        On-chain activity
      </SectionHeading>

      {error ? (
        <Note tone="warn">
          <span className="mb-3 block">
            {error.title} {error.hint ?? ""} The poll loop is still running.
          </span>
        </Note>
      ) : null}

      {loading && events.length === 0 ? (
        <ul className="space-y-3">
          {[0, 1, 2, 3].map((row) => (
            <li key={row} className="flex items-center gap-3">
              <Shimmer className="h-5 w-28" />
              <Shimmer className="h-4 w-56" />
            </li>
          ))}
        </ul>
      ) : events.length === 0 ? (
        <EmptyState title="No vault events in the windows read">
          Nothing has happened in the vault&apos;s opening blocks or in the last{" "}
          {MAX_LOG_BLOCK_SPAN.toString()} blocks.
        </EmptyState>
      ) : (
        <ol className="divide-y divide-line">
          {events.map((event) => (
            <li
              key={`${event.transactionHash}:${event.logIndex}`}
              className="flex flex-wrap items-center gap-x-3 gap-y-1.5 py-2.5 first:pt-0"
            >
              <Pill tone={EVENT_TONES[event.name]}>{event.name}</Pill>
              <span className="min-w-0 flex-1 text-xs text-ink-soft">
                {summarizeHold8Event(event)}
              </span>
              <a
                className="tabular font-mono text-xs text-ink-soft underline decoration-dotted hover:text-brand"
                href={blockLink(event.blockNumber)}
                target="_blank"
                rel="noreferrer"
              >
                {event.blockNumber.toString()}
              </a>
              <a
                className="font-mono text-xs text-brand underline decoration-dotted"
                href={txLink(event.transactionHash)}
                target="_blank"
                rel="noreferrer"
                title={event.transactionHash}
              >
                {shortenHex(event.transactionHash, 8, 6)} ↗
              </a>
            </li>
          ))}
        </ol>
      )}

      <Note>
        <span className="mt-4 block border-t border-line pt-3">
          Aevum publishes no WebSocket, so this is HTTPS polling — a server-side filter for the live
          tail, chunked <span className="font-mono">eth_getLogs</span> when the node drops the filter
          id. <span className="font-mono">eth_getLogs</span> also caps a query at{" "}
          {MAX_LOG_BLOCK_SPAN.toString()} blocks (about 18 minutes at ~1s blocks), so this feed reads
          two bounded windows — the vault&apos;s opening blocks and the most recent{" "}
          {MAX_LOG_BLOCK_SPAN.toString()} — rather than a backfill that gets slower every day. Hold
          state above comes from <span className="font-mono">getHold</span>, never from these logs.
        </span>
      </Note>
    </Card>
  );
}

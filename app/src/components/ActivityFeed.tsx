"use client";

import {MAX_LOG_BLOCK_SPAN, shortenHex, type FiduciaEvent} from "@aevum/sdk";

import {blockLink, txLink} from "@/lib/contracts";
import {useFiduciaActivity} from "@/lib/useFiduciaActivity";

import {summarizeFiduciaEvent} from "./TxStatus";
import {StaggerList} from "./motion";
import {
  Card,
  EmptyState,
  Note,
  Pill,
  ReadErrorNote,
  SectionHeading,
  Shimmer,
  type PillTone,
} from "./ui";

/**
 * The vault's event log — the on-chain proof that everything above actually
 * happened, rather than being a number this page made up.
 *
 * It also quietly carries the chain's two sharpest edges, which are worth a
 * reviewer seeing: there is no WebSocket here, and `eth_getLogs` caps a query
 * at 1000 blocks. The footnote says which transport the live tail settled on
 * and which windows were read, so nothing about the feed's coverage is implied.
 */
const EVENT_TONES: Record<FiduciaEvent["name"], PillTone> = {
  HoldAuthorized: "brand",
  AuthorizationIncreased: "brand",
  HoldCaptured: "ok",
  HoldVoided: "neutral",
  RemainderReleased: "neutral",
  HoldReclaimed: "neutral",
  MandateGranted: "warn",
  MandateRevoked: "bad",
};

export function ActivityFeed({
  limit = 25,
  holdId,
  title = "On-chain activity",
}: {
  limit?: number;
  /** Narrow the feed to one hold. Mandate events carry no id and drop out. */
  holdId?: bigint;
  title?: string;
}) {
  const {events: allEvents, transport, error, loading, scanned} = useFiduciaActivity(limit);
  const events = holdId === undefined ? allEvents : allEvents.filter((e) => eventHoldId(e) === holdId);

  /**
   * An empty result and a failed read are different states.
   *
   * `events.length === 0` alone cannot tell them apart, and asserting "nothing
   * has happened in the vault" while the RPC is unreachable states a factual
   * negative we have no basis for. The empty state is therefore gated on
   * `scanned` — the chain having actually answered — so a failed read shows the
   * failure and nothing else.
   */
  const noneFound = events.length === 0;
  const answered = scanned && !loading;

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
        {title}
      </SectionHeading>

      {error ? (
        <div className="mb-4">
          <ReadErrorNote
            error={error}
            tone="warn"
            lead={scanned ? "The last poll failed" : "Could not read the event log"}
          />
          <Note tone="warn">
            <span className="mt-1 block">The poll loop is still running and retries on its own.</span>
          </Note>
        </div>
      ) : null}

      {loading && noneFound ? (
        <ul className="space-y-3">
          {[0, 1, 2, 3].map((row) => (
            <li key={row} className="flex items-center gap-3">
              <Shimmer className="h-5 w-28" />
              <Shimmer className="h-4 w-56" />
            </li>
          ))}
        </ul>
      ) : noneFound ? (
        answered ? (
          holdId === undefined ? (
            <EmptyState title="No vault events in the windows read">
              Nothing has happened in the vault&apos;s opening blocks or in the last{" "}
              {MAX_LOG_BLOCK_SPAN.toString()} blocks.
            </EmptyState>
          ) : (
            <EmptyState title={`No events for hold #${holdId} in the windows read`}>
              This hold&apos;s history falls outside the two windows this feed reads — the
              vault&apos;s opening blocks and the last {MAX_LOG_BLOCK_SPAN.toString()}. The hold
              state above comes from <span className="font-mono">getHold</span> and is unaffected.
            </EmptyState>
          )
        ) : null
      ) : (
        /* The feed polls, so rows arrive while someone is looking at the page,
           and a capture landing is the most interesting thing this screen can
           show. `StaggerList` keys on the log's identity so only genuinely new
           rows get the highlight — an index would mark every row as new the
           moment one is prepended. */
        /* The arbitrary variant restores the `first:pt-0` the old `<li>`
           carried. The row's padding now lives on an inner element, so the
           tight top edge under the heading has to be reached through
           `StaggerList`'s structure — which the fix above deliberately made
           stable, so this selector cannot silently stop matching. */
        <StaggerList
          as="ol"
          className="divide-y divide-line [&>li:first-child>div>div]:pt-0"
          items={events}
          itemKey={(event) => `${event.transactionHash}:${event.logIndex}`}
        >
          {(event) => (
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 py-2.5">
              <Pill tone={EVENT_TONES[event.name]}>{event.name}</Pill>
              <span className="min-w-0 flex-1 text-xs text-ink-soft">
                {summarizeFiduciaEvent(event)}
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
            </div>
          )}
        </StaggerList>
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
          {holdId === undefined ? null : ` Filtered to hold #${holdId}.`}
        </span>
      </Note>
    </Card>
  );
}

/**
 * The hold an event belongs to, or `undefined` for the mandate events.
 *
 * `MandateGranted` and `MandateRevoked` are scoped to a merchant/agent pair
 * rather than to a hold, so they carry no id and cannot belong to one. The
 * discriminated union is what makes that a compile-time fact rather than an
 * optional-property guess.
 */
function eventHoldId(event: FiduciaEvent): bigint | undefined {
  switch (event.name) {
    case "MandateGranted":
    case "MandateRevoked":
      return undefined;
    default:
      return event.id;
  }
}

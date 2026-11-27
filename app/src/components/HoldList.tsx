"use client";

import {HoldState, isExpired} from "@aevum/sdk";
import {useMemo, useState, type ReactNode} from "react";

import type {IdentifiedHold} from "@/lib/queries";
import {humanizeReadError} from "@/lib/readError";

import {HoldCard} from "./HoldCard";
import {Card, EmptyState, ReadErrorNote, Shimmer} from "./ui";

/**
 * The hold list, with the one filter axis that matters.
 *
 * "Expired" is a filter rather than a state because the contract has no such
 * state: an `Active` hold past its expiry is the thing a keeper sweeps and the
 * thing a payer can take back, and it is invisible if you only group by the
 * `uint8`.
 */
export type HoldFilter = "all" | "open" | "expired" | "closed";

const FILTERS: readonly {id: HoldFilter; label: string; blurb: string}[] = [
  {id: "all", label: "All", blurb: "Every id the vault has ever opened"},
  {id: "open", label: "Open", blurb: "Active and still inside its expiry — capturable right now"},
  {id: "expired", label: "Expired", blurb: "Active but past expiry — returnable to the payer by anyone"},
  {id: "closed", label: "Closed", blurb: "Captured, voided or reclaimed; these can never change again"},
];

export function matchesFilter(hold: IdentifiedHold, now: bigint, filter: HoldFilter): boolean {
  const active = hold.state === HoldState.Active;
  switch (filter) {
    case "all":
      return true;
    case "open":
      return active && !isExpired(hold, now);
    case "expired":
      return active && isExpired(hold, now);
    case "closed":
      return !active && hold.state !== HoldState.None;
  }
}

export function HoldList({
  holds,
  now,
  isLoading,
  error,
  role,
  renderActions,
  emptyTitle = "No holds yet",
  emptyBody,
  defaultFilter = "all",
}: {
  holds: IdentifiedHold[] | undefined;
  now: bigint;
  isLoading: boolean;
  error?: unknown;
  role?: "payer" | "merchant";
  renderActions?: (hold: IdentifiedHold) => ReactNode;
  emptyTitle?: string;
  emptyBody?: ReactNode;
  defaultFilter?: HoldFilter;
}) {
  const [filter, setFilter] = useState<HoldFilter>(defaultFilter);
  const [newestFirst, setNewestFirst] = useState(false);

  const counts = useMemo(() => {
    const tally: Record<HoldFilter, number> = {all: 0, open: 0, expired: 0, closed: 0};
    for (const hold of holds ?? []) {
      for (const key of ["all", "open", "expired", "closed"] as const) {
        if (matchesFilter(hold, now, key)) tally[key] += 1;
      }
    }
    return tally;
  }, [holds, now]);

  const visible = useMemo(() => {
    const rows = (holds ?? []).filter((hold) => matchesFilter(hold, now, filter));
    rows.sort((a, b) => (newestFirst ? Number(b.id - a.id) : Number(a.id - b.id)));
    return rows;
  }, [holds, now, filter, newestFirst]);

  if (error) {
    return (
      <Card className="p-5">
        <ReadErrorNote error={humanizeReadError(error)} lead="Could not read the holds" />
      </Card>
    );
  }

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div className="-mx-1 flex gap-1 overflow-x-auto px-1">
          {FILTERS.map((option) => (
            <button
              key={option.id}
              type="button"
              title={option.blurb}
              onClick={() => setFilter(option.id)}
              aria-pressed={filter === option.id}
              className={`rounded-lg px-3 py-1.5 text-xs font-medium whitespace-nowrap transition ${
                filter === option.id
                  ? "bg-brand-soft text-brand"
                  : "text-ink-soft hover:bg-line/50 hover:text-ink"
              }`}
            >
              {option.label}
              <span className="tabular ml-1.5 opacity-70">{counts[option.id]}</span>
            </button>
          ))}
        </div>
        <button
          type="button"
          className="text-xs text-ink-soft underline decoration-dotted hover:text-ink"
          onClick={() => setNewestFirst((flag) => !flag)}
        >
          {newestFirst ? "newest first" : "oldest first"}
        </button>
      </div>

      {isLoading && (holds === undefined || holds.length === 0) ? (
        <ul className="space-y-3">
          {[0, 1, 2].map((row) => (
            <Card as="li" key={row} className="space-y-3 p-5">
              <Shimmer className="h-5 w-32" />
              <Shimmer className="h-1 w-full" />
              <Shimmer className="h-4 w-full max-w-md" />
            </Card>
          ))}
        </ul>
      ) : visible.length === 0 ? (
        <EmptyState title={filter === "all" ? emptyTitle : `No ${filter} holds`}>
          {filter === "all" ? emptyBody : FILTERS.find((f) => f.id === filter)?.blurb}
        </EmptyState>
      ) : (
        <ul className="space-y-3">
          {visible.map((hold) => (
            <HoldCard
              key={hold.id.toString()}
              hold={hold}
              now={now}
              role={role}
              actions={renderActions?.(hold)}
              linkToHold
            />
          ))}
        </ul>
      )}
    </div>
  );
}

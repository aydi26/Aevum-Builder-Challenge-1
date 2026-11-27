"use client";

import {capturableAmount, formatExpiry, HoldState, isExpired} from "@aevum/sdk";
import Link from "next/link";
import type {ReactNode} from "react";

import {addressLink, VAULT_ADDRESS} from "@/lib/contracts";
import type {IdentifiedHold} from "@/lib/queries";
import {formatRelative, isoFromUnix} from "@/lib/time";

import {HoldStateBadge} from "./HoldStateBadge";
import {AddressLink, Card, CaptureBar, Money, Stat} from "./ui";

/**
 * One hold, readable in a glance.
 *
 * The numbers are right-aligned and tabular so a column of them lines up on the
 * decimal point, and the capture bar answers "how far through is this" without
 * reading three figures.
 *
 * A **live** hold's expiry is given twice — absolute UTC, because that is the
 * consensus fact, and relative, because that is what a human actually parses. A
 * terminal hold gets the absolute date only; see the comment at the expiry line
 * for why the relative half is dropped rather than rephrased.
 */
export function HoldCard({
  hold,
  now,
  role,
  actions,
  dense = false,
  linkToHold = false,
}: {
  hold: IdentifiedHold;
  now: bigint;
  /** Accents whichever side of the hold the viewer is playing. */
  role?: "payer" | "merchant";
  actions?: ReactNode;
  dense?: boolean;
  /**
   * Turn `#id` into a link to `/holds/[id]`. Off by default so the per-hold
   * page itself does not render a link to where the reader already is.
   */
  linkToHold?: boolean;
}) {
  const expired = isExpired(hold, now);
  const active = hold.state === HoldState.Active;
  const remaining = capturableAmount(hold);
  /** What went back to the payer when the hold closed. Zero while Active. */
  const released = active ? 0n : hold.amount - hold.captured;
  const barTone = hold.state === HoldState.Captured ? "ok" : active ? "brand" : "neutral";

  return (
    <Card as="li" className={dense ? "p-4" : "p-4 sm:p-5"}>
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <div className="flex items-center gap-2.5">
          {linkToHold ? (
            <Link
              href={`/holds/${hold.id}`}
              title={`Open hold #${hold.id} on its own page`}
              /*
                No speculative prefetch. The list this card sits in re-renders
                on a 1s clock tick and an 8s poll, so Next would start an RSC
                prefetch per visible hold and cancel most of them on the next
                render — a column of ERR_ABORTED in the network tab, and twenty
                requests to earn nothing, since `/holds/[id]` is a dynamic route
                that reads the hold itself on arrival.
              */
              prefetch={false}
              className="tabular font-mono text-sm font-semibold text-ink-soft underline decoration-dotted underline-offset-2 hover:text-brand"
            >
              #{hold.id.toString()}
            </Link>
          ) : (
            <span className="tabular font-mono text-sm font-semibold text-ink-soft">
              #{hold.id.toString()}
            </span>
          )}
          <HoldStateBadge hold={hold} now={now} />
        </div>
        <div className="text-right">
          <p className="text-xs font-medium text-ink-soft">authorized</p>
          <p className="mt-0.5 text-base">
            <Money units={hold.amount} tone="strong" />
          </p>
        </div>
      </div>

      <div className="mt-3">
        <CaptureBar amount={hold.amount} captured={hold.captured} tone={barTone} />
      </div>

      <dl className="mt-4 grid grid-cols-2 gap-x-5 gap-y-4 sm:grid-cols-4">
        <Stat label="payer" hint={role === "payer" ? "that is you" : undefined}>
          <AddressLink address={hold.payer} className={role === "payer" ? "text-brand" : undefined} />
        </Stat>
        <Stat label="merchant" hint={role === "merchant" ? "that is you" : undefined}>
          <AddressLink
            address={hold.merchant}
            className={role === "merchant" ? "text-brand" : undefined}
          />
        </Stat>
        <Stat label="captured" align="right">
          <Money units={hold.captured} tone={hold.captured === 0n ? "muted" : "default"} />
        </Stat>
        {/*
          A closed hold's `remaining()` is zero by definition, which says
          nothing. The number a reader actually wants is where the rest of the
          money went — and for all three release paths that is exactly
          `amount - captured`: the remainder `captureAndClose` refunded, the
          whole remainder `void` released, or the amount `reclaim` returned.
        */}
        {active ? (
          <Stat
            label="remaining"
            align="right"
            hint={expired ? "returnable to the payer only" : undefined}
          >
            <Money units={remaining} tone={remaining === 0n ? "muted" : "default"} />
          </Stat>
        ) : (
          <Stat label="returned to payer" align="right" hint={returnedHint(hold.state)}>
            <Money units={released} tone={released === 0n ? "muted" : "default"} />
          </Stat>
        )}
      </dl>

      <div className="mt-4 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 border-t border-line pt-3">
        <p className="text-xs text-ink-soft">
          {/*
            A closed hold still carries the expiry it was opened with, and that
            expiry is very often still in the future — a hold voided an hour ago
            can easily have been opened with a week to run. So a terminal hold
            gets the past-tense verb *and no relative parenthetical at all*:
            "expiry was 4 December 2026 (in 7 days)" is the same bug the verb
            was meant to fix, one clause later.

            Dropped rather than re-based on the terminal event, because the
            `Hold` struct records no closing timestamp — there is no "voided 54
            minutes ago" to be had from `getHold`, and inventing one from the
            event log would be a different number from the one beside it. For a
            closed hold the deadline is a fact about a window that no longer
            matters, and the absolute date says that completely.
          */}
          <span className="font-medium">
            {!active ? "expiry was" : expired ? "expired" : "expires"}
          </span>{" "}
          <time dateTime={isoFromUnix(hold.expiry)} className="tabular">
            {formatExpiry(hold.expiry)}
          </time>
          {active ? (
            <>
              {" "}
              <span className={expired ? "text-warn" : undefined}>
                ({formatRelative(hold.expiry, now)})
              </span>
            </>
          ) : null}
        </p>
        {VAULT_ADDRESS ? (
          <a
            className="text-xs text-ink-soft underline decoration-dotted hover:text-brand"
            href={addressLink(VAULT_ADDRESS)}
            target="_blank"
            rel="noreferrer"
          >
            on explorer ↗
          </a>
        ) : null}
      </div>

      {actions ? <div className="mt-4 border-t border-line pt-4">{actions}</div> : null}
    </Card>
  );
}

/** Which of the three release paths put the money back. */
function returnedHint(state: IdentifiedHold["state"]): string | undefined {
  switch (state) {
    case HoldState.Captured:
      return "released by the capture that closed it";
    case HoldState.Voided:
      return "released early by the merchant";
    case HoldState.Reclaimed:
      return "swept after expiry — reclaim is permissionless";
    default:
      return undefined;
  }
}

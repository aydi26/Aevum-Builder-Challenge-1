"use client";

import {HoldState, holdStateLabel, isExpired, type Hold} from "@aevum/sdk";

import {Pill, type PillTone} from "./ui";

/**
 * A hold's state, in one glance.
 *
 * The contract has four reachable states but five things a reader cares about:
 * an `Active` hold that has passed its expiry can no longer be captured, only
 * returned, so it gets its own colour and its own word. Conflating it with a
 * live hold is the one mistake that would make this badge misleading rather
 * than merely terse.
 */
export function HoldStateBadge({hold, now}: {hold: Hold; now: bigint}) {
  const {tone, label, title, pulse} = describe(hold, now);
  return (
    <Pill tone={tone} dot pulse={pulse} title={title}>
      {label}
    </Pill>
  );
}

function describe(
  hold: Hold,
  now: bigint,
): {tone: PillTone; label: string; title: string; pulse: boolean} {
  switch (hold.state) {
    case HoldState.Active:
      if (isExpired(hold, now)) {
        return {
          tone: "warn",
          label: "Expired",
          title:
            "Past its expiry: capture is no longer possible, and anyone may call reclaim to " +
            "return the remainder to the payer.",
          pulse: false,
        };
      }
      return {
        tone: "brand",
        label: hold.captured > 0n ? "Active · part captured" : "Active",
        title:
          hold.captured > 0n
            ? "Funds are escrowed and part of the hold has been captured. The rest is still capturable until expiry."
            : "Funds are escrowed and the full amount is still capturable until expiry.",
        pulse: true,
      };
    case HoldState.Captured:
      return {
        tone: "ok",
        label: "Captured",
        title:
          "Settled and closed. The merchant took its slice and any remainder went back to the payer in the same transaction.",
        pulse: false,
      };
    case HoldState.Voided:
      return {
        tone: "neutral",
        label: "Voided",
        title: "The merchant released the hold early; the whole remainder went back to the payer.",
        pulse: false,
      };
    case HoldState.Reclaimed:
      return {
        tone: "neutral",
        label: "Reclaimed",
        title:
          "Expired and unwound. Reclaim is permissionless, so whoever paid the gas returned the funds to the payer.",
        pulse: false,
      };
    default:
      return {
        tone: "neutral",
        label: holdStateLabel(hold.state),
        title: "No hold was ever opened at this id.",
        pulse: false,
      };
  }
}

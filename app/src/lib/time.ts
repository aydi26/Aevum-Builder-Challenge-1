"use client";

import {nowSeconds} from "@aevum/sdk";
import {useEffect, useState} from "react";

/**
 * Relative time, next to the absolute UTC time the SDK's `formatExpiry` gives.
 *
 * Both are shown everywhere an expiry appears, deliberately. The absolute time
 * is the consensus fact two people in different timezones can agree on; the
 * relative one is the only form a human reads at a glance. Showing one without
 * the other has burned every payments UI that tried it.
 */
const UNITS: readonly (readonly [Intl.RelativeTimeFormatUnit, number])[] = [
  ["year", 31_557_600],
  ["month", 2_629_800],
  ["day", 86_400],
  ["hour", 3_600],
  ["minute", 60],
];

const RELATIVE = new Intl.RelativeTimeFormat("en", {numeric: "auto"});

/** `"in 6 days"`, `"4 hours ago"`, `"in 12 minutes"`. */
export function formatRelative(target: bigint, now: bigint): string {
  const diff = Number(target - now);
  if (!Number.isFinite(diff)) return "—";
  const magnitude = Math.abs(diff);
  if (magnitude < 60) return diff >= 0 ? "in under a minute" : "less than a minute ago";
  for (const [unit, seconds] of UNITS) {
    if (magnitude >= seconds) return RELATIVE.format(Math.round(diff / seconds), unit);
  }
  return RELATIVE.format(Math.round(diff / 60), "minute");
}

/** `"7d"`, `"4h"`, `"12m"` — for a tight column where a sentence will not fit. */
export function formatDuration(seconds: bigint): string {
  const total = Number(seconds < 0n ? -seconds : seconds);
  if (!Number.isFinite(total)) return "—";
  const days = Math.floor(total / 86_400);
  const hours = Math.floor((total % 86_400) / 3_600);
  const minutes = Math.floor((total % 3_600) / 60);
  if (days > 0) return hours > 0 ? `${days}d ${hours}h` : `${days}d`;
  if (hours > 0) return minutes > 0 ? `${hours}h ${minutes}m` : `${hours}h`;
  if (minutes > 0) return `${minutes}m`;
  return `${total}s`;
}

/**
 * A ticking clock, for the `can*` predicates and for relative times.
 *
 * It starts at the SDK's `nowSeconds()` rather than at zero so the first paint
 * is already correct: a hold list that renders "expired" for a second before
 * the first tick would be a lie, however brief.
 */
export function useNowSeconds(intervalMs = 1_000): bigint {
  const [now, setNow] = useState<bigint>(() => nowSeconds());
  useEffect(() => {
    const timer = setInterval(() => setNow(nowSeconds()), intervalMs);
    return () => clearInterval(timer);
  }, [intervalMs]);
  return now;
}

/**
 * `true` once the component has mounted in the browser.
 *
 * Anything derived from the wall clock has to wait for this, or the server's
 * HTML and the client's first render disagree and React throws a hydration
 * error over a word like "ago".
 */
export function useMounted(): boolean {
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  return mounted;
}

/** `datetime` attribute value for a `<time>` element. */
export function isoFromUnix(seconds: bigint): string {
  const ms = Number(seconds) * 1000;
  return Number.isFinite(ms) ? new Date(ms).toISOString() : "";
}

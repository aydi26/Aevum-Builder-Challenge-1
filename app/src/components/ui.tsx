"use client";

import {formatTusd8, shortenHex, TUSD8, type FriendlyError} from "@aevum/sdk";
import type {ReactNode} from "react";
import type {Address} from "viem";

import {addressLink} from "@/lib/contracts";

/**
 * The small, shared vocabulary every screen is built from.
 *
 * Only the `@theme` tokens already declared in `globals.css` are used — ink,
 * ink-soft, surface, surface-raised, line, brand, ok, warn, bad — so light and
 * dark both work without a second palette to keep in step.
 */

export function Card({
  children,
  className = "",
  as: Tag = "section",
}: {
  children: ReactNode;
  className?: string;
  as?: "section" | "div" | "li" | "article";
}) {
  return (
    <Tag className={`rounded-2xl border border-line bg-surface-raised ${className}`}>
      {children}
    </Tag>
  );
}

export function SectionHeading({
  children,
  aside,
}: {
  children: ReactNode;
  aside?: ReactNode;
}) {
  return (
    <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
      <h2 className="text-sm font-semibold tracking-wide text-ink-soft uppercase">{children}</h2>
      {aside}
    </div>
  );
}

/** A labelled value. Money and hashes are tabular so columns never jitter. */
export function Stat({
  label,
  children,
  hint,
  align = "left",
}: {
  label: ReactNode;
  children: ReactNode;
  hint?: ReactNode;
  align?: "left" | "right";
}) {
  return (
    <div className={align === "right" ? "text-right" : undefined}>
      <dt className="text-xs font-medium text-ink-soft">{label}</dt>
      <dd className="tabular mt-1 font-mono text-sm break-words">{children}</dd>
      {hint ? <p className="mt-1 text-xs text-ink-soft">{hint}</p> : null}
    </div>
  );
}

/**
 * A tUSD8 amount. Always through `formatTusd8` — tUSD8 has 6 decimals, and the
 * symbol is rendered small so a column of amounts aligns on the digits.
 */
export function Money({
  units,
  tone = "default",
  symbol = true,
}: {
  units: bigint;
  tone?: "default" | "muted" | "strong";
  symbol?: boolean;
}) {
  const toneClass =
    tone === "muted" ? "text-ink-soft" : tone === "strong" ? "font-semibold" : undefined;
  return (
    <span className={`tabular font-mono whitespace-nowrap ${toneClass ?? ""}`}>
      {formatTusd8(units)}
      {symbol ? <span className="ml-1 text-[0.8em] text-ink-soft">{TUSD8.symbol}</span> : null}
    </span>
  );
}

/** Shortened, always linked to the explorer, full value in the tooltip. */
export function AddressLink({
  address,
  lead = 6,
  tail = 4,
  className = "",
}: {
  address: Address;
  lead?: number;
  tail?: number;
  className?: string;
}) {
  return (
    <a
      className={`font-mono underline decoration-dotted underline-offset-2 hover:text-brand ${className}`}
      href={addressLink(address)}
      target="_blank"
      rel="noreferrer"
      title={address}
    >
      {shortenHex(address, lead, tail)}
    </a>
  );
}

export type PillTone = "brand" | "ok" | "warn" | "bad" | "neutral";

const PILL_TONES: Record<PillTone, string> = {
  brand: "bg-brand-soft text-brand",
  ok: "bg-ok/12 text-ok",
  warn: "bg-warn/15 text-warn",
  bad: "bg-bad/12 text-bad",
  neutral: "bg-line/60 text-ink-soft",
};

const DOT_TONES: Record<PillTone, string> = {
  brand: "bg-brand",
  ok: "bg-ok",
  warn: "bg-warn",
  bad: "bg-bad",
  neutral: "bg-ink-soft",
};

export function Pill({
  tone = "neutral",
  dot = false,
  pulse = false,
  children,
  title,
}: {
  tone?: PillTone;
  dot?: boolean;
  pulse?: boolean;
  children: ReactNode;
  title?: string;
}) {
  return (
    <span
      title={title}
      className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium whitespace-nowrap ${PILL_TONES[tone]}`}
    >
      {dot ? (
        <span className={`size-1.5 rounded-full ${DOT_TONES[tone]} ${pulse ? "animate-pulse" : ""}`} />
      ) : null}
      {children}
    </span>
  );
}

/**
 * The fraction of a hold that has been captured.
 *
 * Two pixels of colour, and the only thing in the list that answers "how far
 * through is this hold" without reading three numbers.
 */
export function CaptureBar({
  amount,
  captured,
  tone = "brand",
}: {
  amount: bigint;
  captured: bigint;
  tone?: "brand" | "ok" | "neutral";
}) {
  const pct = amount > 0n ? Number((captured * 1000n) / amount) / 10 : 0;
  const fill = tone === "ok" ? "bg-ok" : tone === "neutral" ? "bg-ink-soft" : "bg-brand";
  return (
    <div
      className="h-1 w-full overflow-hidden rounded-full bg-line"
      role="img"
      aria-label={`${pct.toFixed(1)}% captured`}
    >
      <div className={`h-full ${fill}`} style={{width: `${Math.min(100, Math.max(0, pct))}%`}} />
    </div>
  );
}

/** A short explanatory line. Used for every disabled control's reason. */
export function Note({
  tone = "muted",
  children,
}: {
  tone?: "muted" | "warn" | "bad" | "ok";
  children: ReactNode;
}) {
  const toneClass =
    tone === "warn"
      ? "text-warn"
      : tone === "bad"
        ? "text-bad"
        : tone === "ok"
          ? "text-ok"
          : "text-ink-soft";
  return <p className={`text-xs leading-relaxed ${toneClass}`}>{children}</p>;
}

/** Skeleton row, for the ~400ms before the first RPC answer lands. */
export function Shimmer({className = "h-4 w-24"}: {className?: string}) {
  return <span className={`inline-block animate-pulse rounded bg-line ${className}`} />;
}

/**
 * A failed read, rendered the way the whole codebase renders failures.
 *
 * The headline is always a sentence from the SDK's humanizer. The untouched
 * payload — viem's dump, including the ABI selectors and the request body —
 * lives behind a collapsed native `<details>`, so it is one click away for
 * whoever wants it and never the first thing a reviewer reads. That is the rule
 * in `AGENTS.md`: raw hex must not be the headline, not that it must be
 * unobtainable. {@link TxStatus} does the same thing for the write path.
 */
export function ReadErrorNote({
  error,
  lead,
  tone = "bad",
}: {
  error: FriendlyError;
  /** What could not be read, e.g. "Could not read the holds". */
  lead: string;
  tone?: "bad" | "warn";
}) {
  return (
    <div>
      <p className={`text-sm font-medium ${tone === "warn" ? "text-warn" : "text-bad"}`}>
        {lead}: {error.title}
      </p>
      {error.hint ? (
        <p className="mt-1 text-xs leading-relaxed text-ink-soft">{error.hint}</p>
      ) : null}
      <details className="group mt-2">
        <summary className="cursor-pointer list-none text-xs text-ink-soft underline decoration-dotted hover:text-ink">
          <span className="group-open:hidden">Technical details</span>
          <span className="hidden group-open:inline">Hide technical details</span>
        </summary>
        <pre className="mt-2 max-h-56 overflow-auto rounded-lg bg-line/40 p-3 font-mono text-[11px] leading-relaxed break-all whitespace-pre-wrap">
          {`code: ${error.code}\n\n${error.raw}`}
        </pre>
      </details>
    </div>
  );
}

export function EmptyState({title, children}: {title: string; children?: ReactNode}) {
  return (
    <div className="rounded-xl border border-dashed border-line px-5 py-8 text-center">
      <p className="text-sm font-medium">{title}</p>
      {children ? <div className="mt-2 text-sm text-ink-soft">{children}</div> : null}
    </div>
  );
}

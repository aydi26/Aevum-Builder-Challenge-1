"use client";

import type {FiduciaCheck} from "@aevum/sdk";
import type {ReactNode} from "react";

import {Note} from "./ui";

/**
 * A button that always explains itself.
 *
 * The SDK's `can*` predicates return `{ok: false, reason: string}` where
 * `reason` is a finished sentence written in the contract's own check order. A
 * disabled button with no explanation is the most common dead end in a dapp, so
 * this component refuses to render one: pass the check and the reason is
 * printed next to the control, not hidden in a tooltip nobody hovers.
 */
export type ActionVariant = "primary" | "secondary" | "danger" | "kill";

const VARIANTS: Record<ActionVariant, string> = {
  primary: "bg-brand text-white hover:opacity-90",
  secondary: "border border-line bg-surface-raised hover:border-ink-soft",
  danger: "border border-bad/40 text-bad hover:bg-bad/10",
  // The mandate kill switch. It is the single most important safety control in
  // the product, so it is styled as a switch you mean to throw.
  kill: "bg-bad text-white hover:opacity-90",
};

export function ActionButton({
  children,
  onClick,
  check,
  busy = false,
  busyLabel,
  variant = "primary",
  size = "md",
  showReason = true,
  className = "",
}: {
  children: ReactNode;
  onClick: () => void;
  /** A `can*` result, or any local precondition in the same shape. */
  check?: FiduciaCheck;
  busy?: boolean;
  busyLabel?: string;
  variant?: ActionVariant;
  size?: "sm" | "md";
  /** Set false only when the caller renders the reason itself, once, nearby. */
  showReason?: boolean;
  className?: string;
}) {
  const blocked = check !== undefined && !check.ok;
  const disabled = blocked || busy;
  const padding = size === "sm" ? "px-3 py-1.5 text-xs" : "px-4 py-2 text-sm";

  return (
    <div className={className}>
      <button
        type="button"
        onClick={onClick}
        disabled={disabled}
        aria-disabled={disabled}
        className={`inline-flex items-center justify-center gap-2 rounded-lg font-medium transition ${padding} ${
          VARIANTS[variant]
        } disabled:cursor-not-allowed disabled:opacity-45 disabled:hover:opacity-45`}
      >
        {busy && busyLabel ? busyLabel : children}
      </button>
      {blocked && showReason && !check.ok ? (
        <Note tone="warn">
          <span className="mt-1.5 block max-w-prose">{check.reason}</span>
        </Note>
      ) : null}
    </div>
  );
}

/** `{ok:true}` / `{ok:false, reason}` without importing the SDK at a call site. */
export const allow: FiduciaCheck = {ok: true};
export const deny = (reason: string): FiduciaCheck => ({ok: false, reason});

/** The first failing check, or `{ok: true}`. Mirrors the contract's ordering. */
export function firstProblem(...checks: readonly (FiduciaCheck | undefined)[]): FiduciaCheck {
  for (const check of checks) {
    if (check && !check.ok) return check;
  }
  return allow;
}

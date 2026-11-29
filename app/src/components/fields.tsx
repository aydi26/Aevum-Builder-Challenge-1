"use client";

import {
  assertValidExpiry,
  expiryFromNow,
  formatExpiry,
  formatTusd8,
  FiduciaExpiryError,
  labelTusd8,
  nowSeconds,
  TUSD8,
  tusd8,
} from "@aevum/sdk";
import {useId, useMemo, useState, type ReactNode} from "react";
import {isAddress, type Address} from "viem";

import {formatDuration} from "@/lib/time";

import {Note} from "./ui";

/**
 * Form fields for money, addresses and expiry.
 *
 * Everything here parses and validates **client-side, with the SDK's own
 * helpers**, so the failure arrives as a sentence in the form rather than as a
 * revert after a wallet popup and a gas spend. `tusd8()` is the only way an
 * amount is ever parsed — tUSD8 has 6 decimals, and `parseEther` on one of
 * these inputs would overstate it by a factor of a million.
 */

const inputClass =
  "tabular w-full rounded-lg border border-line bg-surface px-3 py-2 font-mono text-sm " +
  "placeholder:text-ink-soft/70 focus:border-brand focus:outline-none";

function Label({htmlFor, children, aside}: {htmlFor: string; children: ReactNode; aside?: ReactNode}) {
  return (
    <div className="mb-1.5 flex items-baseline justify-between gap-2">
      <label htmlFor={htmlFor} className="text-xs font-medium text-ink-soft">
        {children}
      </label>
      {aside}
    </div>
  );
}

/* ──────────────────────────────── amounts ───────────────────────────────── */

export type ParsedAmount = {units: bigint; error?: undefined} | {units?: undefined; error: string};

/**
 * Human text → tUSD8 base units.
 *
 * Rejects more than six decimal places rather than silently rounding: a user
 * who typed `0.1234567` means something the token cannot represent, and
 * quietly truncating a payment amount is not a decision a UI gets to make.
 */
export function parseAmount(input: string): ParsedAmount {
  const text = input.trim();
  if (text === "") return {error: "Enter an amount."};
  if (!/^\d*\.?\d*$/.test(text)) return {error: "Amounts are plain numbers, e.g. 12.50."};
  const [, fraction = ""] = text.split(".");
  if (fraction.length > TUSD8.decimals) {
    return {
      error: `tUSD8 has ${TUSD8.decimals} decimal places, so ${text} is more precise than the token can hold.`,
    };
  }
  try {
    const units = tusd8(text);
    if (units <= 0n) return {error: "Enter an amount above zero."};
    return {units};
  } catch {
    return {error: "That is not an amount this token can represent."};
  }
}

export function AmountField({
  label,
  value,
  onChange,
  max,
  maxLabel = "max",
  hint,
  disabled = false,
}: {
  label: ReactNode;
  value: string;
  onChange: (next: string) => void;
  /** When present, renders a button that fills the field with this amount. */
  max?: bigint;
  maxLabel?: string;
  hint?: ReactNode;
  disabled?: boolean;
}) {
  const id = useId();
  const parsed = useMemo(() => parseAmount(value), [value]);
  return (
    <div>
      <Label
        htmlFor={id}
        aside={
          max !== undefined && max > 0n ? (
            <button
              type="button"
              className="text-xs text-brand underline decoration-dotted"
              onClick={() => onChange(formatTusd8(max, {decimals: TUSD8.decimals}).replace(/,/g, ""))}
              disabled={disabled}
            >
              {maxLabel} {formatTusd8(max)}
            </button>
          ) : null
        }
      >
        {label}
      </Label>
      <div className="relative">
        <input
          id={id}
          className={inputClass}
          inputMode="decimal"
          autoComplete="off"
          placeholder="0.00"
          value={value}
          disabled={disabled}
          onChange={(event) => onChange(event.target.value)}
        />
        <span className="pointer-events-none absolute inset-y-0 right-3 flex items-center text-xs text-ink-soft">
          {TUSD8.symbol}
        </span>
      </div>
      {value.trim() !== "" && parsed.error ? (
        <Note tone="warn">
          <span className="mt-1.5 block">{parsed.error}</span>
        </Note>
      ) : hint ? (
        <Note>
          <span className="mt-1.5 block">{hint}</span>
        </Note>
      ) : null}
    </div>
  );
}

/* ─────────────────────────────── addresses ──────────────────────────────── */

export function AddressField({
  label,
  value,
  onChange,
  hint,
  disabled = false,
  placeholder = "0x…",
}: {
  label: ReactNode;
  value: string;
  onChange: (next: string) => void;
  hint?: ReactNode;
  disabled?: boolean;
  placeholder?: string;
}) {
  const id = useId();
  const bad = value.trim() !== "" && !isAddress(value.trim());
  return (
    <div>
      <Label htmlFor={id}>{label}</Label>
      <input
        id={id}
        className={inputClass}
        autoComplete="off"
        spellCheck={false}
        placeholder={placeholder}
        value={value}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value)}
      />
      {bad ? (
        <Note tone="warn">
          <span className="mt-1.5 block">
            That is not a 20-byte address. Paste the full value, starting with 0x.
          </span>
        </Note>
      ) : hint ? (
        <Note>
          <span className="mt-1.5 block">{hint}</span>
        </Note>
      ) : null}
    </div>
  );
}

export function parseAddress(input: string): Address | undefined {
  const text = input.trim();
  return isAddress(text) ? (text as Address) : undefined;
}

/* ──────────────────────────────── expiry ────────────────────────────────── */

const PRESETS: readonly {label: string; seconds: number}[] = [
  {label: "1 hour", seconds: 3_600},
  {label: "24 hours", seconds: 86_400},
  {label: "7 days", seconds: 604_800},
  {label: "30 days", seconds: 2_592_000},
];

export type ExpiryChoice =
  | {expiry: bigint; error?: undefined}
  | {expiry?: undefined; error: string};

/**
 * Duration presets plus an exact local date-time, bounded by the vault's own
 * `maxHoldDuration()`.
 *
 * The ceiling is read off the contract rather than assumed, and both
 * `expiryFromNow` and `assertValidExpiry` run here, so `ExpiryInPast` and
 * `ExpiryTooFar` are unreachable from this form. Expiry is mandatory in Fiducia —
 * there is no "no expiry" option to offer.
 */
export function ExpiryField({
  value,
  onChange,
  ceilingSeconds,
  disabled = false,
  label = "Expires",
  // A hold's expiry and a mandate's expiry bound different things, so the
  // explanation is the caller's to supply. The default is the hold's.
  emptyHint = "Every hold needs an expiry — it is what guarantees the money cannot be stranded.",
  setHint = "At or after that moment the hold can only be returned to the payer, and anyone may trigger it.",
}: {
  /** Absolute unix seconds, or `undefined` until the user picks. */
  value: bigint | undefined;
  onChange: (choice: ExpiryChoice) => void;
  ceilingSeconds: bigint;
  disabled?: boolean;
  label?: string;
  emptyHint?: string;
  setHint?: string;
}) {
  const id = useId();
  const [exact, setExact] = useState("");
  const [picked, setPicked] = useState<number | null>(null);

  const presets = PRESETS.filter((preset) => BigInt(preset.seconds) <= ceilingSeconds);

  const choose = (seconds: number): void => {
    setPicked(seconds);
    setExact("");
    try {
      onChange({expiry: expiryFromNow(seconds)});
    } catch (err) {
      onChange({error: err instanceof FiduciaExpiryError ? err.message : String(err)});
    }
  };

  const chooseExact = (text: string): void => {
    setExact(text);
    setPicked(null);
    if (text === "") {
      onChange({error: "Pick when this hold should expire."});
      return;
    }
    const ms = new Date(text).getTime();
    if (!Number.isFinite(ms)) {
      onChange({error: "That is not a date this browser understands."});
      return;
    }
    const expiry = BigInt(Math.floor(ms / 1000));
    try {
      assertValidExpiry(expiry);
      onChange({expiry});
    } catch (err) {
      onChange({error: err instanceof FiduciaExpiryError ? err.message : String(err)});
    }
  };

  const now = nowSeconds();

  return (
    <div>
      <Label
        htmlFor={id}
        aside={
          <span className="text-xs text-ink-soft">
            vault ceiling {formatDuration(ceilingSeconds)}
          </span>
        }
      >
        {label}
      </Label>
      <div className="flex flex-wrap gap-2">
        {presets.map((preset) => (
          <button
            key={preset.seconds}
            type="button"
            disabled={disabled}
            onClick={() => choose(preset.seconds)}
            className={`rounded-lg px-3 py-1.5 text-xs font-medium transition disabled:opacity-45 ${
              picked === preset.seconds
                ? "bg-brand text-white"
                : "border border-line bg-surface-raised hover:border-ink-soft"
            }`}
          >
            {preset.label}
          </button>
        ))}
      </div>
      <input
        id={id}
        type="datetime-local"
        className={`${inputClass} mt-2`}
        value={exact}
        disabled={disabled}
        onChange={(event) => chooseExact(event.target.value)}
      />
      <Note>
        <span className="mt-1.5 block">
          {value === undefined ? (
            emptyHint
          ) : (
            <>
              {formatExpiry(value)} · {formatDuration(value - now)} from now. {setHint}
            </>
          )}
        </span>
      </Note>
    </div>
  );
}

/** Shared copy for the "you are about to escrow real tokens" line. */
export function escrowNote(amount: bigint): string {
  return `${labelTusd8(amount)} leaves your wallet now and sits in the vault until it is captured, voided or expires.`;
}

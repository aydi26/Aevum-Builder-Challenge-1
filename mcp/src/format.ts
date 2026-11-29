import {
  TUSD8,
  capturableAmount,
  explorer,
  formatExpiry,
  formatTusd8,
  holdStateLabel,
  humanizeTxError,
  isExpired,
  type Hold,
  type HoldStateValue,
  type Mandate,
} from "@aevum/sdk";
import type {Address} from "viem";
import {FiduciaInputError} from "./amounts.js";
import {FiduciaSigningError} from "./signing.js";

/**
 * Response shaping.
 *
 * Two rules run through all of it. Every amount is reported **twice** — once as
 * the integer base units the contract actually stores, once as a human
 * `"1.20 tUSD8"` label — because an agent that only ever sees one of the two
 * has no way to notice a 10^12 mistake. And every object that names an on-chain
 * thing carries its explorer URL, so a claim in a transcript is checkable
 * without a second tool call.
 */

/**
 * An error whose `message` is already the finished sentence.
 *
 * {@link toPlainMessage} prints it verbatim instead of pushing it through
 * `humanizeTxError`, which would flatten a carefully worded explanation into
 * the generic "Something went wrong with that transaction."
 */
export class FiduciaPlainError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FiduciaPlainError";
  }
}

export type Money = {
  /** Integer tUSD8 base units, as a string. The contract's own number. */
  baseUnits: string;
  /** The same amount for a human: `"1.20 tUSD8"`. */
  display: string;
};

export function money(units: bigint): Money {
  return {baseUnits: units.toString(), display: `${formatTusd8(units)} ${TUSD8.symbol}`};
}

export type Timestamp = {
  /** Unix seconds, as a string. */
  unix: string;
  /** `"4 December 2026 at 11:05 UTC"`. Always UTC, never a local timezone. */
  utc: string;
};

export function timestamp(unixSeconds: bigint): Timestamp {
  return {unix: unixSeconds.toString(), utc: formatExpiry(unixSeconds)};
}

export type HoldView = {
  id: string;
  state: HoldStateValue;
  stateName: string;
  payer: Address;
  merchant: Address;
  amount: Money;
  captured: Money;
  remaining: Money;
  /** `null` for an id that was never opened — there is no expiry to report. */
  expiry: Timestamp | null;
  expired: boolean;
  terminal: boolean;
  summary: string;
  explorer: {payer: string; merchant: string; vault: string};
};

export function renderHold(
  id: bigint,
  hold: Hold,
  nowSeconds: bigint,
  vault: Address,
  explorerUrl: string,
): HoldView {
  const opened = hold.state !== 0;
  const remaining = capturableAmount(hold);
  // A never-opened id is neither expired nor terminal: it is simply not a
  // hold yet, and reporting `expired: true` off a zeroed struct would be a lie.
  const expired = opened && isExpired(hold, nowSeconds);
  const terminal = opened && hold.state !== 1;
  return {
    id: id.toString(),
    state: hold.state,
    stateName: holdStateLabel(hold.state),
    payer: hold.payer,
    merchant: hold.merchant,
    amount: money(hold.amount),
    captured: money(hold.captured),
    remaining: money(remaining),
    expiry: opened ? timestamp(hold.expiry) : null,
    expired,
    terminal,
    summary: summariseHold(id, hold, remaining, expired),
    explorer: {
      payer: explorer.address(hold.payer, explorerUrl),
      merchant: explorer.address(hold.merchant, explorerUrl),
      vault: explorer.address(vault, explorerUrl),
    },
  };
}

function summariseHold(id: bigint, hold: Hold, remaining: bigint, expired: boolean): string {
  if (hold.state === 0) {
    return `Hold #${id} has never been opened. Ids start at 1 and run up to nextHoldId() - 1.`;
  }
  const amounts =
    `${formatTusd8(hold.amount)} ${TUSD8.symbol} authorized, ` +
    `${formatTusd8(hold.captured)} captured`;
  if (hold.state === 2) {
    return `Hold #${id} is Captured and terminal: ${amounts}, nothing left to do.`;
  }
  if (hold.state === 3) {
    return `Hold #${id} was voided: ${amounts}, and the remainder went back to the payer.`;
  }
  if (hold.state === 4) {
    return `Hold #${id} expired and was reclaimed: ${amounts}, and the remainder went back to the payer.`;
  }
  if (expired) {
    return (
      `Hold #${id} is Active but past its expiry (${formatExpiry(hold.expiry)}): ${amounts}. ` +
      `No further capture is possible — anyone can call reclaim to return ` +
      `${formatTusd8(remaining)} ${TUSD8.symbol} to the payer.`
    );
  }
  return (
    `Hold #${id} is Active until ${formatExpiry(hold.expiry)}: ${amounts}, ` +
    `${formatTusd8(remaining)} ${TUSD8.symbol} still capturable.`
  );
}

export type MandateView = {
  merchant: Address;
  agent: Address;
  granted: boolean;
  revoked: boolean;
  expired: boolean;
  perCaptureCap: Money;
  totalCap: Money;
  spent: Money;
  budgetLeft: Money;
  /** `mandateHeadroom()` — what the agent may capture in one call right now. */
  headroom: Money;
  expiry: Timestamp | null;
  summary: string;
  explorer: {merchant: string; agent: string};
};

export function renderMandate(
  merchant: Address,
  agent: Address,
  mandate: Mandate,
  headroom: bigint,
  nowSeconds: bigint,
  explorerUrl: string,
): MandateView {
  const granted = mandate.expiry !== 0n;
  const expired = granted && nowSeconds >= mandate.expiry;
  const budgetLeft = mandate.totalCap > mandate.spent ? mandate.totalCap - mandate.spent : 0n;
  return {
    merchant,
    agent,
    granted,
    revoked: mandate.revoked,
    expired,
    perCaptureCap: money(mandate.perCaptureCap),
    totalCap: money(mandate.totalCap),
    spent: money(mandate.spent),
    budgetLeft: money(budgetLeft),
    headroom: money(headroom),
    expiry: granted ? timestamp(mandate.expiry) : null,
    summary: summariseMandate(merchant, agent, mandate, headroom, granted, expired),
    explorer: {
      merchant: explorer.address(merchant, explorerUrl),
      agent: explorer.address(agent, explorerUrl),
    },
  };
}

function summariseMandate(
  merchant: Address,
  agent: Address,
  mandate: Mandate,
  headroom: bigint,
  granted: boolean,
  expired: boolean,
): string {
  if (!granted) {
    return (
      `${merchant} has never granted a mandate to ${agent}, so it cannot capture anything. ` +
      `A capture attempt would revert NotAuthorizedToCapture.`
    );
  }
  const caps =
    `caps are ${formatTusd8(mandate.perCaptureCap)} ${TUSD8.symbol} per capture and ` +
    `${formatTusd8(mandate.totalCap)} ${TUSD8.symbol} lifetime, of which ` +
    `${formatTusd8(mandate.spent)} is spent`;
  if (mandate.revoked) {
    return (
      `The mandate from ${merchant} to ${agent} was revoked, so headroom is zero and any ` +
      `capture reverts MandateIsRevoked. Revocation is permanent — ${caps}.`
    );
  }
  if (expired) {
    return (
      `The mandate from ${merchant} to ${agent} expired on ${formatExpiry(mandate.expiry)}, so ` +
      `any capture reverts MandateHasExpired — ${caps}.`
    );
  }
  if (headroom === 0n) {
    return (
      `The mandate from ${merchant} to ${agent} is live until ${formatExpiry(mandate.expiry)} ` +
      `but has no headroom left: ${caps}.`
    );
  }
  return (
    `${agent} may capture up to ${formatTusd8(headroom)} ${TUSD8.symbol} in one call on ` +
    `${merchant}'s holds, until ${formatExpiry(mandate.expiry)}. ${caps}. ` +
    `It can never choose a destination, open a hold, void one, close one, or touch another ` +
    `merchant's holds.`
  );
}

/** `JSON.stringify` that does not explode on a `bigint`. */
export function jsonText(value: unknown): string {
  return JSON.stringify(value, (_key, item: unknown) =>
    typeof item === "bigint" ? item.toString() : item,
  2);
}

/**
 * Any thrown thing -> one plain-language sentence.
 *
 * Our own input and signing errors already carry a finished sentence. Anything
 * else — an RPC failure, a decoded custom error, a viem type error — goes
 * through `humanizeTxError`, which is the same function the frontend uses, so
 * an agent and a human are told the same thing in the same words. Raw hex
 * never reaches this output.
 */
export function toPlainMessage(err: unknown): string {
  if (
    err instanceof FiduciaInputError ||
    err instanceof FiduciaSigningError ||
    err instanceof FiduciaPlainError
  ) {
    return err.message;
  }
  if (err instanceof Error && err.name === "FiduciaExpiryError") return err.message;
  const friendly = humanizeTxError(err);
  const text = friendly.hint === undefined ? friendly.title : `${friendly.title} ${friendly.hint}`;
  if (friendly.code !== "unknown") return text;
  // Nothing in the SDK's revert matrix matched, so "something went wrong" is
  // all the humanizer can say. Appending the node's own first line turns a
  // dead end into something an agent can act on — with long hex runs elided,
  // because a hex blob in a message is the failure mode this repo refuses.
  const detail = firstUsefulLine(friendly.raw);
  return detail === undefined ? text : `${text} The node said: ${detail}`;
}

function firstUsefulLine(raw: string): string | undefined {
  for (const line of raw.split("\n")) {
    const trimmed = line.trim();
    if (trimmed === "") continue;
    const elided = trimmed.replace(/0x[0-9a-fA-F]{24,}/g, "0x…");
    return elided.length > 200 ? `${elided.slice(0, 200)}…` : elided;
  }
  return undefined;
}

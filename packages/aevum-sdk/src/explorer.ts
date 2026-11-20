import type {Address, Hash} from "viem";
import {AEVUM_EXPLORER_URL} from "./chain.js";

/**
 * Explorer link builders.
 *
 * Judging criterion 2 asks for "visible transaction hashes, explorer links,
 * and verifiable state changes" — so every mutating action in the UI should
 * render one of these. Centralised here so the base URL is configurable and
 * never string-concatenated at a call site.
 */
export const explorer = {
  tx: (hash: Hash, base: string = AEVUM_EXPLORER_URL) => `${trim(base)}/tx/${hash}`,
  address: (addr: Address, base: string = AEVUM_EXPLORER_URL) => `${trim(base)}/address/${addr}`,
  block: (block: bigint | number, base: string = AEVUM_EXPLORER_URL) =>
    `${trim(base)}/block/${block.toString()}`,
  token: (addr: Address, base: string = AEVUM_EXPLORER_URL) => `${trim(base)}/token/${addr}`,
};

/** `0x4565…3483` — for UI, never for comparisons. */
export function shortenHex(value: string, lead = 6, tail = 4): string {
  if (value.length <= lead + tail + 2) return value;
  return `${value.slice(0, lead)}…${value.slice(-tail)}`;
}

function trim(base: string): string {
  return base.replace(/\/+$/, "");
}

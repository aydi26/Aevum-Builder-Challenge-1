import type {Address, Hash} from "viem";
import {HoldState, type Hold, type HoldStateValue, type Mandate} from "../src/fiducia.js";
import {tusd8} from "../src/tokens.js";

export const VAULT = "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" as Address;
export const PAYER = "0x1111111111111111111111111111111111111111" as Address;
export const MERCHANT = "0x2222222222222222222222222222222222222222" as Address;
export const AGENT = "0x3333333333333333333333333333333333333333" as Address;
export const STRANGER = "0x4444444444444444444444444444444444444444" as Address;

export const BLOCK_HASH =
  "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb" as Hash;
export const TX_HASH =
  "0xcccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc" as Hash;

/** `3 December 2025 at 14:02 UTC` — the fixed clock every date assertion uses. */
export const EXPIRY = 1_764_770_520n;
/** Ten minutes before {@link EXPIRY}. */
export const BEFORE_EXPIRY = EXPIRY - 600n;
/** Ten minutes after {@link EXPIRY}. */
export const AFTER_EXPIRY = EXPIRY + 600n;

export function hold(overrides: Partial<Hold> = {}): Hold {
  return {
    payer: PAYER,
    expiry: EXPIRY,
    state: HoldState.Active as HoldStateValue,
    merchant: MERCHANT,
    amount: tusd8("200"),
    captured: 0n,
    ...overrides,
  };
}

export function mandate(overrides: Partial<Mandate> = {}): Mandate {
  return {
    perCaptureCap: tusd8("60"),
    totalCap: tusd8("150"),
    spent: 0n,
    expiry: EXPIRY,
    revoked: false,
    ...overrides,
  };
}

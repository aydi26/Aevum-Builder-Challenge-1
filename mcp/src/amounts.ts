import {TUSD8} from "@aevum/sdk";
import {z} from "zod";
import type {Address, Hex} from "viem";

/**
 * Input validation for the Fiducia MCP tools.
 *
 * tUSD8 has **6 decimals**, so `1 tUSD8` is `"1000000"`. Every 18-decimal
 * helper (`parseEther`, `1 ether`, `toWei`) overstates a tUSD8 amount by
 * 10^12, and that is by a wide margin the most common mistake on this chain.
 * A calling model will happily send `1.5` or `1500000.0` unless something
 * stops it, so amounts are accepted **only** as integer strings in base units
 * and the regex lives in the tool schema where the client sees it before it
 * ever makes a call.
 *
 * Ids, addresses and timestamps are not money, so they are allowed to be a
 * little friendlier: an id may arrive as `1` or `"1"`. Amounts may not.
 */

/** Digits only: no sign, no decimal point, no exponent, no leading zeros. */
export const BASE_UNITS_PATTERN = /^(?:0|[1-9][0-9]*)$/;

/** Same shape, reused for ids and unix timestamps. */
const INTEGER_PATTERN = BASE_UNITS_PATTERN;

const ADDRESS_PATTERN = /^0x[0-9a-fA-F]{40}$/;
const RAW_TX_PATTERN = /^0x[0-9a-fA-F]{2,}$/;

/**
 * The one sentence every amount error has to say. It states the rule and gives
 * a worked example, because "invalid amount" teaches a calling agent nothing.
 */
export const AMOUNT_RULE =
  "Amounts are integer strings in tUSD8 base units (6 decimals): " +
  '1 tUSD8 is "1000000", 200.00 tUSD8 is "200000000", 0.01 tUSD8 is "10000". ' +
  "Pass a quoted string of digits only — no decimal point, no exponent, no bare " +
  "number, and never an 18-decimal value (parseEther overstates tUSD8 by 10^12).";

const ID_RULE =
  'Hold ids are positive whole numbers. Pass 1 or "1". Ids start at 1; 0 is never valid.';

const EXPIRY_RULE =
  "Expiry is a unix timestamp in whole seconds (uint64), e.g. 1796382309. " +
  "It is mandatory — Fiducia has no open-ended hold — and must be in the future and " +
  "within the vault's 30-day maximum.";

const UINT128_MAX = (1n << 128n) - 1n;
const UINT64_MAX = (1n << 64n) - 1n;

/**
 * A caller mistake, not a chain failure.
 *
 * Carries a finished sentence: the tool boundary prints `message` verbatim, so
 * it has to read as plain language with no stack and no hex.
 */
export class FiduciaInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FiduciaInputError";
  }
}

/* ────────────────────────────── zod schemas ────────────────────────────── */

/**
 * The amount schema. Deliberately `z.string()` with a `pattern`, so the tool's
 * JSON Schema tells a client "string of digits" *before* it guesses, and both
 * the type error and the pattern error carry {@link AMOUNT_RULE}.
 */
export const amountSchema = z
  .string({invalid_type_error: AMOUNT_RULE, required_error: AMOUNT_RULE})
  .regex(BASE_UNITS_PATTERN, AMOUNT_RULE)
  .describe(AMOUNT_RULE);

/** A hold id. Not money, so a JSON number is accepted alongside a string. */
export const holdIdSchema = z
  .union([z.string().regex(INTEGER_PATTERN, ID_RULE), z.number().int(ID_RULE)], {
    invalid_type_error: ID_RULE,
    required_error: ID_RULE,
  })
  .describe(ID_RULE);

/** A unix timestamp in seconds. Also not money. */
export const unixSecondsSchema = z
  .union([z.string().regex(INTEGER_PATTERN, EXPIRY_RULE), z.number().int(EXPIRY_RULE)], {
    invalid_type_error: EXPIRY_RULE,
    required_error: EXPIRY_RULE,
  })
  .describe(EXPIRY_RULE);

export const addressSchema = z
  .string({invalid_type_error: "Addresses are 0x-prefixed 40-hex-digit strings."})
  .regex(ADDRESS_PATTERN, "That is not a 0x-prefixed 40-hex-digit EVM address.");

export const rawTxSchema = z
  .string({invalid_type_error: "A signed raw transaction is a 0x-prefixed hex string."})
  .regex(RAW_TX_PATTERN, "A signed raw transaction is a 0x-prefixed hex string.");

/* ───────────────────────────── parse helpers ───────────────────────────── */

/**
 * Integer base units -> `bigint`.
 *
 * Re-validates what the schema already checked, on purpose: the schema is the
 * fast path for a well-behaved client, this is the backstop for a handler
 * invoked directly, and both produce the same sentence.
 */
export function parseBaseUnits(value: unknown, field = "amount"): bigint {
  if (typeof value === "number") {
    throw new FiduciaInputError(
      `\`${field}\` arrived as the number ${value}, not a string. ${AMOUNT_RULE}`,
    );
  }
  if (typeof value !== "string") {
    throw new FiduciaInputError(`\`${field}\` has to be a string. ${AMOUNT_RULE}`);
  }
  const trimmed = value.trim();
  if (!BASE_UNITS_PATTERN.test(trimmed)) {
    throw new FiduciaInputError(`\`${field}\` of "${value}" is not valid. ${AMOUNT_RULE}`);
  }
  const units = BigInt(trimmed);
  if (units > UINT128_MAX) {
    throw new FiduciaInputError(
      `\`${field}\` of "${trimmed}" does not fit the vault's uint128 — it would revert ` +
        `AmountTooLarge. tUSD8 has ${TUSD8.decimals} decimals, not 18, so this is almost ` +
        `always an 18-decimal value that is 10^12 too big.`,
    );
  }
  return units;
}

/** Like {@link parseBaseUnits} but refuses zero, which the vault rejects too. */
export function parsePositiveBaseUnits(value: unknown, field = "amount"): bigint {
  const units = parseBaseUnits(value, field);
  if (units === 0n) {
    throw new FiduciaInputError(
      `\`${field}\` has to be above zero. The vault reverts ZeroAmount rather than emit a ` +
        `meaningless event for a zero-value hold or capture.`,
    );
  }
  return units;
}

export function parseHoldId(value: unknown, field = "id"): bigint {
  const id = parseWholeNumber(value, field, ID_RULE);
  if (id === 0n) {
    throw new FiduciaInputError(`Hold ids start at 1, so \`${field}\` of 0 is never valid.`);
  }
  return id;
}

export function parseUnixSeconds(value: unknown, field = "expiry"): bigint {
  const seconds = parseWholeNumber(value, field, EXPIRY_RULE);
  if (seconds > UINT64_MAX) {
    throw new FiduciaInputError(`\`${field}\` does not fit a uint64. ${EXPIRY_RULE}`);
  }
  return seconds;
}

function parseWholeNumber(value: unknown, field: string, rule: string): bigint {
  if (typeof value === "number") {
    if (!Number.isInteger(value)) {
      throw new FiduciaInputError(`\`${field}\` of ${value} is not a whole number. ${rule}`);
    }
    if (value < 0) throw new FiduciaInputError(`\`${field}\` cannot be negative. ${rule}`);
    if (!Number.isSafeInteger(value)) {
      throw new FiduciaInputError(
        `\`${field}\` of ${value} is past the largest integer JSON can carry exactly — ` +
          `pass it as a quoted string instead. ${rule}`,
      );
    }
    return BigInt(value);
  }
  if (typeof value !== "string") {
    throw new FiduciaInputError(`\`${field}\` is missing or the wrong type. ${rule}`);
  }
  const trimmed = value.trim();
  if (!INTEGER_PATTERN.test(trimmed)) {
    throw new FiduciaInputError(`\`${field}\` of "${value}" is not valid. ${rule}`);
  }
  return BigInt(trimmed);
}

export function parseAddress(value: unknown, field: string): Address {
  if (typeof value !== "string" || !ADDRESS_PATTERN.test(value.trim())) {
    throw new FiduciaInputError(
      `\`${field}\` has to be a 0x-prefixed 40-hex-digit EVM address, e.g. ` +
        `0xd1E3Aa808bEf97d516f35e239f42a3be96648893.`,
    );
  }
  return value.trim() as Address;
}

export function parseRawTransaction(value: unknown, field = "signedRawTx"): Hex {
  if (typeof value !== "string" || !RAW_TX_PATTERN.test(value.trim())) {
    throw new FiduciaInputError(
      `\`${field}\` has to be the 0x-prefixed hex of an already-signed transaction, the ` +
        `same bytes you would pass to eth_sendRawTransaction.`,
    );
  }
  return value.trim() as Hex;
}

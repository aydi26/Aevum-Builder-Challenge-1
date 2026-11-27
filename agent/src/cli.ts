import {tusd8} from "@aevum/sdk";

/**
 * A 40-line argument parser, shared by the worker and the demo.
 *
 * Node 22 ships `node:util`'s `parseArgs`, which would do this — but it throws
 * on an unknown option, and the two entry points here have different flag sets
 * while sharing a tsx invocation through pnpm. An unknown flag should be a
 * sentence naming the flag, not a stack trace, so this does the parse and the
 * explaining itself.
 */

export type Flags = {
  /** `--execute`, `--dry-run`, `--once` … */
  has: (name: string) => boolean;
  /** `--vault=0x…` or `--vault 0x…`. */
  get: (name: string) => string | undefined;
  /** A tUSD8 amount as a decimal string: `--min-capture=0.05` → `50000n`. */
  amount: (name: string) => bigint | undefined;
  /** A positive integer. */
  int: (name: string) => number | undefined;
  /** A `bigint`, for hold ids. */
  big: (name: string) => bigint | undefined;
  /** Flags that were passed but are not in `known`. */
  unknown: string[];
};

export class UsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UsageError";
  }
}

/**
 * Parse `--flag`, `--key=value` and `--key value`.
 *
 * `known` is the full set of accepted names; anything else lands in
 * {@link Flags.unknown} so the caller can refuse it with a usage message
 * instead of silently ignoring a typo. A silently ignored `--dry-runn` is how
 * someone spends real funds believing they were simulating.
 */
export function parseFlags(argv: readonly string[], known: readonly string[]): Flags {
  const values = new Map<string, string | true>();
  const unknown: string[] = [];
  const accepted = new Set(known);

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === undefined || !token.startsWith("--")) continue;
    const body = token.slice(2);
    const eq = body.indexOf("=");
    const name = eq === -1 ? body : body.slice(0, eq);

    if (!accepted.has(name)) {
      unknown.push(`--${name}`);
      continue;
    }
    if (eq !== -1) {
      values.set(name, body.slice(eq + 1));
      continue;
    }
    const next = argv[i + 1];
    if (next !== undefined && !next.startsWith("--")) {
      values.set(name, next);
      i += 1;
    } else {
      values.set(name, true);
    }
  }

  const get = (name: string): string | undefined => {
    const value = values.get(name);
    return typeof value === "string" ? value : undefined;
  };

  return {
    has: (name) => values.has(name),
    get,
    amount: (name) => {
      const raw = get(name);
      if (raw === undefined) return undefined;
      if (!/^\d+(\.\d{1,6})?$/.test(raw)) {
        throw new UsageError(
          `--${name} wants a tUSD8 amount with at most 6 decimal places, like 0.05; got "${raw}".`,
        );
      }
      return tusd8(raw);
    },
    int: (name) => {
      const raw = get(name);
      if (raw === undefined) return undefined;
      if (!/^\d+$/.test(raw)) throw new UsageError(`--${name} wants a whole number; got "${raw}".`);
      return Number(raw);
    },
    big: (name) => {
      const raw = get(name);
      if (raw === undefined) return undefined;
      if (!/^\d+$/.test(raw)) throw new UsageError(`--${name} wants a whole number; got "${raw}".`);
      return BigInt(raw);
    },
    unknown,
  };
}

/** Throw a usage error listing every unrecognised flag, if there are any. */
export function rejectUnknown(flags: Flags, usage: string): void {
  if (flags.unknown.length === 0) return;
  throw new UsageError(
    `Unrecognised ${flags.unknown.length === 1 ? "flag" : "flags"}: ${flags.unknown.join(", ")}\n\n${usage}`,
  );
}

/**
 * Set the exit code and let Node wind down on its own.
 *
 * Calling `process.exit()` directly races the runtime: on Windows it can trip a
 * libuv assertion while the loader thread is still closing, and it can truncate
 * stdout mid-line — which would corrupt the artifact `--save` just wrote.
 * Setting `exitCode` lets the process drain and exit cleanly.
 *
 * The unref'd timer is the belt: an HTTP keep-alive socket left open by the RPC
 * client can keep the event loop alive after the last await, and a script that
 * has finished printing should not hang. Being unref'd, it is never itself the
 * reason the process stays up.
 */
export function finish(code: number): void {
  process.exitCode = code;
  setTimeout(() => process.exit(code), 500).unref();
}

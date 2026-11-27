/**
 * Secret scrubbing for everything that leaves this process.
 *
 * The signing key is read once and then deleted from `process.env`, but a key
 * can still escape by accident: viem puts the failing request body in an error
 * message, a `JSON.stringify` of a transaction object can carry it, and a
 * stack trace can quote a line of source. So every tool response **and** every
 * tool error goes through a scrubber before it reaches the transport. It is
 * cheap, and the alternative is a private key in a conversation transcript.
 */

export const REDACTED = "[redacted]";

/**
 * Below this length a "secret" is more likely to be a false positive than a
 * key, and redacting it would corrupt unrelated output. A real key is 66 chars
 * with the `0x`, 64 without.
 */
const MIN_SECRET_LENGTH = 16;

/** Deep-replaces every known secret with {@link REDACTED}. Shape is preserved. */
export type Scrubber = <T>(value: T) => T;

/** A scrubber for a process with no secrets: the identity function. */
export const noopScrubber: Scrubber = <T>(value: T): T => value;

/**
 * Build a scrubber for `secrets`.
 *
 * Each secret is matched case-insensitively and **with and without** its `0x`
 * prefix, because a signer may normalise the prefix away before the value ends
 * up in an error string. Secrets shorter than {@link MIN_SECRET_LENGTH} are
 * ignored.
 *
 * The compiled pattern lives only in this closure. Nothing it returns exposes
 * the secret, and the function has no properties a caller can read it back
 * from.
 */
export function createScrubber(secrets: readonly string[]): Scrubber {
  const needles = new Set<string>();
  for (const secret of secrets) {
    const trimmed = secret?.trim?.() ?? "";
    if (trimmed.length < MIN_SECRET_LENGTH) continue;
    needles.add(trimmed);
    if (trimmed.startsWith("0x") || trimmed.startsWith("0X")) needles.add(trimmed.slice(2));
    else needles.add(`0x${trimmed}`);
  }
  if (needles.size === 0) return noopScrubber;

  // Longest first, so `0x<key>` wins over the bare `<key>` it contains.
  const pattern = new RegExp(
    [...needles].sort((a, b) => b.length - a.length).map(escapeRegExp).join("|"),
    "gi",
  );

  const scrubString = (value: string): string => value.replace(pattern, REDACTED);

  const walk = (value: unknown, depth: number): unknown => {
    if (depth > 12) return value;
    if (typeof value === "string") return scrubString(value);
    if (Array.isArray(value)) return value.map((item) => walk(item, depth + 1));
    if (value instanceof Error) {
      // Rebuild rather than mutate: the caller may still hold this error.
      const copy = new Error(scrubString(value.message));
      copy.name = value.name;
      if (value.stack) copy.stack = scrubString(value.stack);
      return copy;
    }
    if (value !== null && typeof value === "object") {
      const out: Record<string, unknown> = {};
      for (const [key, item] of Object.entries(value)) {
        out[scrubString(key)] = walk(item, depth + 1);
      }
      return out;
    }
    return value;
  };

  return <T>(value: T): T => walk(value, 0) as T;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

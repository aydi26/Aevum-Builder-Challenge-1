import {describe, expect, it} from "vitest";
import {generatePrivateKey} from "viem/accounts";
import {REDACTED, createScrubber, noopScrubber} from "../src/scrub.js";

/**
 * A private key must never reach a transcript.
 *
 * The scrubber is the last line of defence, after "read it once and delete the
 * env var" and "keep it in a closure", so it is tested against the shapes a key
 * actually escapes in: a nested object, an array, an error message, a stack,
 * and an object key.
 */

describe("createScrubber", () => {
  it("removes a secret from a deeply nested response", () => {
    const secret = generatePrivateKey();
    const scrub = createScrubber([secret]);

    const response = {
      transaction: {to: "0xvault", data: "0xdeadbeef"},
      diagnostics: {
        request: {body: `{"method":"eth_sendRawTransaction","key":"${secret}"}`},
        attempts: [
          {note: "retry 1"},
          {note: `signing with ${secret} failed`, nested: {deeper: [secret]}},
        ],
      },
      signing: `on for 0x1234 (testnet only)`,
    };

    const scrubbed = scrub(response);
    const serialised = JSON.stringify(scrubbed);

    expect(serialised).not.toContain(secret);
    expect(serialised).not.toContain(secret.slice(2));
    expect(serialised).toContain(REDACTED);
    // Shape and unrelated values survive untouched.
    expect(scrubbed.transaction.data).toBe("0xdeadbeef");
    expect(scrubbed.diagnostics.attempts[0]?.note).toBe("retry 1");
    expect(scrubbed.diagnostics.attempts).toHaveLength(2);
  });

  it("removes the secret with and without its 0x prefix, in any case", () => {
    const secret = generatePrivateKey();
    const scrub = createScrubber([secret]);
    const bare = secret.slice(2);

    expect(scrub(`prefixed ${secret}`)).toBe(`prefixed ${REDACTED}`);
    expect(scrub(`bare ${bare}`)).toBe(`bare ${REDACTED}`);
    expect(scrub(`upper ${bare.toUpperCase()}`)).toBe(`upper ${REDACTED}`);
  });

  it("scrubs an error's message and stack without mutating the original", () => {
    const secret = generatePrivateKey();
    const scrub = createScrubber([secret]);
    const original = new Error(`boom while using ${secret}`);

    const scrubbed = scrub({cause: original});
    expect(JSON.stringify(scrubbed)).not.toContain(secret);
    const cause = (scrubbed as {cause: Error}).cause;
    expect(cause.message).toBe(`boom while using ${REDACTED}`);
    expect(cause.stack ?? "").not.toContain(secret);
    // The caller's own error is untouched.
    expect(original.message).toContain(secret);
  });

  it("scrubs object keys too", () => {
    const secret = generatePrivateKey();
    const scrub = createScrubber([secret]);
    const scrubbed = scrub({[secret]: "value"});
    expect(Object.keys(scrubbed)).toEqual([REDACTED]);
  });

  it("leaves non-strings alone and preserves bigints, null and booleans", () => {
    const secret = generatePrivateKey();
    const scrub = createScrubber([secret]);
    expect(scrub({amount: 5n, ok: true, missing: null})).toEqual({
      amount: 5n,
      ok: true,
      missing: null,
    });
  });

  it("is the identity function when there are no secrets", () => {
    expect(createScrubber([])).toBe(noopScrubber);
    expect(createScrubber([""])).toBe(noopScrubber);
    // Short values are ignored: redacting them would corrupt unrelated output.
    expect(createScrubber(["0xdead"])).toBe(noopScrubber);
    expect(noopScrubber({a: 1})).toEqual({a: 1});
  });

  it("prefers the longest match, so the 0x-prefixed form wins", () => {
    const secret = generatePrivateKey();
    const scrub = createScrubber([secret]);
    // One replacement, not "0x" + REDACTED.
    expect(scrub(secret)).toBe(REDACTED);
  });
});

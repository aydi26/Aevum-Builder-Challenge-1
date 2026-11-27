import {describe, expect, it} from "vitest";
import {humanizeReadError, humanizeTxError} from "../src/index.js";

/**
 * "The node is unreachable" is the most common failure a dapp has, and every
 * runtime words it differently. The original pattern matched only Node's
 * `fetch failed`, so **in every browser** an unreachable RPC was classified
 * `unknown` and the user was told "something went wrong" instead of "couldn't
 * reach the network, retry in a few seconds" — two sentences that lead to
 * completely different actions.
 *
 * Found by a browser end-to-end run, not by reading the regex, which is the
 * only way a wording gap like this surfaces.
 */
describe("network failures, in every runtime's wording", () => {
  const WORDINGS: readonly (readonly [string, string])[] = [
    // The four engines, each with its own phrasing for the same event.
    ["Node / undici", "fetch failed"],
    ["Chromium", "TypeError: Failed to fetch"],
    ["Firefox", "NetworkError when attempting to fetch resource."],
    ["WebKit", "TypeError: Load failed"],

    // libuv / getaddrinfo, which is what an unreachable or mistyped host gives.
    ["DNS miss", "getaddrinfo ENOTFOUND rpc-test.qday.invalid"],
    ["DNS retry", "getaddrinfo EAI_AGAIN rpc-test.qday.info"],
    ["refused", "connect ECONNREFUSED 127.0.0.1:8545"],
    ["reset", "read ECONNRESET"],
    ["host unreachable", "connect EHOSTUNREACH"],
    ["net unreachable", "connect ENETUNREACH"],
    ["hang up", "socket hang up"],

    // A proxy or load balancer in front of the node, which is what a public
    // RPC behind Cloudflare actually returns under load.
    ["viem 502", "HTTP request failed. Status: 502"],
    ["viem 503", "HTTP request failed. Status: 503"],
    ["viem 504", "HTTP request failed. Status: 504"],
    ["bad gateway", "502 Bad Gateway"],
    ["unavailable", "Service Unavailable"],
    ["gateway timeout", "Gateway Timeout"],

    ["timed out", "The request timed out."],
    ["socket timeout", "socket timeout"],
  ];

  it.each(WORDINGS)("classifies %s as a network failure", (_engine, message) => {
    expect(humanizeTxError(new Error(message)).code).toBe("network");
    expect(humanizeReadError(new Error(message)).code).toBe("network");
  });

  it("tells the user to retry, which is the actionable part", () => {
    const {title, hint} = humanizeTxError(new Error("TypeError: Failed to fetch"));
    expect(title).toBe("Couldn't reach the Aevum network.");
    expect(hint).toContain("Retry");
  });
});

describe("strings that must NOT be read as network failures", () => {
  /**
   * A false positive here is worse than a miss: it tells someone to retry
   * something that will fail identically every time. Two of these are the
   * reason the pattern is narrower than the obvious version — bare `Load
   * failed` is two common English words, and a bare `502` appears in amounts
   * and ids as readily as in status lines.
   */
  const NOT_NETWORK: readonly string[] = [
    "Load failed",
    "the network error-free path",
    "unexpected state",
    "Hold 502 does not exist",
    "amount 5021 exceeds remaining",
    "capture exceeds remaining 504000",
  ];

  it.each(NOT_NETWORK)("does not classify %j as a network failure", (message) => {
    expect(humanizeTxError(new Error(message)).code).not.toBe("network");
  });

  it("still reaches the unknown fallback rather than silently inventing a bucket", () => {
    expect(humanizeTxError(new Error("Load failed")).code).toBe("unknown");
  });
});

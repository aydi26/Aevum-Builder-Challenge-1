"use client";

import {humanizeTxError, type FriendlyError} from "@aevum/sdk";

/**
 * A failed **read**, in a sentence.
 *
 * TODO(sdk): replace this whole module with `humanizeReadError` from
 * `@aevum/sdk` once it lands — it is being added there in parallel, returns
 * this same `FriendlyError` shape, and is the right home for the wording.
 * Reconciling is then a one-line import swap at every call site, because the
 * export here is deliberately given the same name. Until then this wraps
 * `humanizeTxError` and corrects the two places its wording assumes a
 * transaction.
 *
 * ## Why a read needs different wording at all
 *
 * `humanizeTxError` is written for something a user signed, so its
 * unknown-error fallback is "Something went wrong with that transaction." A
 * `getHold` call or an `eth_getLogs` poll is not a transaction: nothing was
 * signed, nothing was broadcast and nothing can be charged. Telling a reviewer
 * their transaction failed while the page was only reading state is a lie about
 * what the app just did, and `/holds` is the route where it would be read.
 *
 * ## Why the transport failure has to be re-classified here
 *
 * The SDK's `network` branch matches `/fetch failed/`, which is the wording
 * **Node's** `fetch` uses. In a browser the DOM throws `TypeError: Failed to
 * fetch` — the same two words in the opposite order — so viem's
 * `HttpRequestError` arrives with `Details: Failed to fetch`, misses that
 * branch, and lands in the unknown-error fallback. That is precisely what
 * produced "Something went wrong with that transaction." under an unreachable
 * RPC. Matching both orders is the fix, and it belongs in the SDK; this does it
 * at the app boundary until it is there.
 */

/** Browser `Failed to fetch`, Node `fetch failed`, plus the usual transport text. */
const TRANSPORT_FAILURE =
  /failed to fetch|fetch failed|network ?error|load failed|timed? ?out|timeout|ECONN|ENOTFOUND|EAI_AGAIN|socket hang up|HTTP request failed|\b50[234]\b/i;

export function humanizeReadError(err: unknown): FriendlyError {
  const friendly = humanizeTxError(err);

  // Everything the SDK already named correctly for a read — a decoded vault
  // revert, a wrong network, its own `network` branch — passes through intact.
  // Only the two transaction-shaped outcomes are rewritten.
  if (friendly.code === "network") return friendly;

  if (friendly.code === "unknown" || friendly.code === "pending_unknown") {
    if (TRANSPORT_FAILURE.test(friendly.raw)) {
      return {
        ...friendly,
        code: "network",
        title: "Couldn't reach the Aevum network, so there is nothing to show here yet.",
        hint: "Nothing is wrong with the vault — this page only reads it. Usually a brief testnet RPC hiccup; it retries on its own.",
      };
    }
    return {
      ...friendly,
      code: "unknown",
      title: "Couldn't read that from the vault.",
      hint: "No funds moved and nothing was signed — this page only reads chain state. The raw response is below if it helps.",
    };
  }

  return friendly;
}

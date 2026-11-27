"use client";

import {AEVUM_CHAIN_ID} from "@aevum/sdk";
import Link from "next/link";
import {useParams} from "next/navigation";

import {ActivityFeed} from "@/components/ActivityFeed";
import {HoldCard} from "@/components/HoldCard";
import {Card, EmptyState, Note, ReadErrorNote, Shimmer} from "@/components/ui";
import {useHold} from "@/lib/queries";
import {humanizeReadError} from "@/lib/readError";
import {useNowSeconds} from "@/lib/time";

/**
 * `/holds/[id]` — one hold, at its own URL.
 *
 * The point is linkability. A hold is the unit of this product, so "look at
 * #12" has to be something you can paste into a message, and a reviewer landing
 * on a bare id should get the hold rather than a 404 that reads as a broken
 * deploy. Like `/holds`, nothing here is gated behind a wallet.
 *
 * Three outcomes, and all three are spelled out rather than collapsed into a
 * stock error page:
 *
 *   - **a valid id that exists** — the same card the list renders, plus the
 *     slice of the event log belonging to it;
 *   - **a valid id that does not exist** (`/holds/0`, `/holds/999999`) — the
 *     vault answers, and the page says how many ids there actually are. This is
 *     a real answer from the chain, so it is a 200 with an explanation, not a
 *     404;
 *   - **an id that is not a number** (`/holds/abc`) — nothing to ask the chain
 *     about, so the page says what the URL should look like.
 */
export default function HoldPage() {
  const params = useParams<{id: string}>();
  const raw = typeof params.id === "string" ? params.id : "";
  const id = parseHoldId(raw);
  const now = useNowSeconds();
  const {data, isLoading, error} = useHold(id);

  return (
    <div className="space-y-8">
      <header>
        <p className="text-xs text-ink-soft">
          <Link className="underline decoration-dotted hover:text-brand" href="/holds">
            ← all holds
          </Link>
        </p>
        <h1 className="mt-2 text-2xl font-semibold tracking-tight sm:text-3xl">
          {id === null ? "That is not a hold id" : `Hold #${id}`}
        </h1>
        <p className="mt-2 max-w-2xl text-sm leading-relaxed text-ink-soft">
          Read straight from <span className="font-mono">getHold</span> on chain {AEVUM_CHAIN_ID}.
          No wallet and no account needed, and this URL is shareable — the hold, not a view of it,
          is what the id names.
        </p>
      </header>

      {id === null ? (
        <Card className="p-5">
          <EmptyState title={`“${raw}” is not a hold id`}>
            Hold ids are whole numbers counting up from 1, so the address bar wants something like{" "}
            <span className="font-mono">/holds/1</span>. Nothing was looked up, because there is no
            id here to look up.
          </EmptyState>
        </Card>
      ) : error ? (
        <Card className="p-5">
          <ReadErrorNote error={humanizeReadError(error)} lead={`Could not read hold #${id}`} />
        </Card>
      ) : isLoading || data === undefined ? (
        <Card className="space-y-3 p-5">
          <Shimmer className="h-5 w-32" />
          <Shimmer className="h-1 w-full" />
          <Shimmer className="h-4 w-full max-w-md" />
        </Card>
      ) : data.hold === null ? (
        <Card className="p-5">
          <EmptyState title={`The vault has never opened hold #${id}`}>
            Ids run from <span className="font-mono">1</span> to{" "}
            <span className="tabular font-mono">
              {data.nextHoldId > 1n ? (data.nextHoldId - 1n).toString() : "—"}
            </span>
            {data.nextHoldId > 1n
              ? ` — ${(data.nextHoldId - 1n).toString()} opened so far. `
              : " — none have been opened yet. "}
            This is the vault&apos;s own answer, not a missing page:{" "}
            <span className="font-mono">nextHoldId()</span> is{" "}
            <span className="tabular font-mono">{data.nextHoldId.toString()}</span>.
          </EmptyState>
        </Card>
      ) : (
        <>
          <ul>
            <HoldCard hold={data.hold} now={now} />
          </ul>
          <Note>
            <span className="block max-w-prose">
              A hold is only mutable while it is <span className="font-medium">Active</span>.
              Captured, voided and reclaimed are terminal: no owner, no pause and no upgrade path
              can reopen one. An <span className="font-medium">Active</span> hold past its expiry
              can no longer be captured at all — from that moment the only reachable outcome is the
              money going back to the payer, and <span className="font-mono">reclaim</span> is
              permissionless so anyone can make that happen.
            </span>
          </Note>
        </>
      )}

      {id === null ? null : (
        <ActivityFeed holdId={id} title={`On-chain activity for #${id}`} />
      )}
    </div>
  );
}

/**
 * `"12"` -> `12n`; anything else -> `null`.
 *
 * Strict on purpose. `BigInt` alone would accept `"0x0c"`, `" 12 "`, `"12e3"`
 * and `""`, so three different URLs would resolve to the same hold and one
 * empty one would resolve to hold 0. A hold's canonical URL should be exactly
 * one string, so only unpadded decimal digits are an id.
 */
function parseHoldId(value: string): bigint | null {
  if (!/^(0|[1-9][0-9]{0,77})$/.test(value)) return null;
  try {
    return BigInt(value);
  } catch {
    return null;
  }
}

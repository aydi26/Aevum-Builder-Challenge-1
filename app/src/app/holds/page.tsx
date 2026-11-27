"use client";

import {AEVUM_CHAIN_ID} from "@aevum/sdk";
import Link from "next/link";

import {ActivityFeed} from "@/components/ActivityFeed";
import {HoldList} from "@/components/HoldList";
import {Note} from "@/components/ui";
import {VaultOverview} from "@/components/VaultOverview";
import {useHolds} from "@/lib/queries";
import {useNowSeconds} from "@/lib/time";

/**
 * `/holds` — every hold on the vault, with no wallet and no extension.
 *
 * This is the most important route in the app. A reviewer opening it cold has
 * no funds, no connector and no patience, and what they get is live on-chain
 * state: the vault's own `solvency()` and `stats()`, every hold in every state,
 * and the event log that proves all of it. Nothing on this page is gated behind
 * a connect button, because a demo that asks for a wallet before showing
 * anything has already lost the argument.
 */
export default function HoldsPage() {
  const now = useNowSeconds();
  const {data: holds, isLoading, error} = useHolds();

  return (
    <div className="space-y-8">
      <header>
        <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">Holds</h1>
        <p className="mt-2 max-w-2xl text-sm leading-relaxed text-ink-soft">
          Every authorization the vault has ever opened, read straight from chain {AEVUM_CHAIN_ID}.
          No wallet, no signature and no account needed — these are{" "}
          <span className="font-mono">eth_call</span>{" "}
          reads anyone can repeat with{" "}
          <span className="font-mono">cast</span>. Sign in only when you want to{" "}
          <Link className="underline decoration-dotted hover:text-brand" href="/payer">
            open a hold
          </Link>{" "}
          or{" "}
          <Link className="underline decoration-dotted hover:text-brand" href="/merchant">
            capture one
          </Link>
          .
        </p>
      </header>

      <VaultOverview />

      <section>
        <HoldList
          holds={holds}
          now={now}
          isLoading={isLoading}
          error={error}
          emptyTitle="The vault has no holds yet"
          emptyBody="Nothing has called authorize on this deployment."
        />
        <Note>
          <span className="mt-4 block max-w-prose">
            A hold is only mutable while it is <span className="font-medium">Active</span>.
            Captured, voided and reclaimed are terminal: no owner, no pause and no upgrade path can
            reopen one. An <span className="font-medium">Active</span> hold past its expiry can no
            longer be captured at all — from that moment the only reachable outcome is the money
            going back to the payer, and <span className="font-mono">reclaim</span> is
            permissionless so anyone can make that happen.
          </span>
        </Note>
      </section>

      <ActivityFeed />
    </div>
  );
}

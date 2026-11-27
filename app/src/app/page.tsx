"use client";

import Link from "next/link";

import {NetworkStatus} from "@/components/NetworkStatus";
import {Card, Note, Pill, SectionHeading} from "@/components/ui";
import {VaultOverview} from "@/components/VaultOverview";

/**
 * The landing page. Its only job is to get a reviewer to live data in one click
 * — and to show them some before they click, which is why the vault's own
 * `solvency()` and `stats()` are already on screen.
 */
const LIFECYCLE: readonly {step: string; title: string; body: string}[] = [
  {
    step: "authorize",
    title: "A payer escrows, under a mandatory expiry",
    body:
      "The tUSD8 moves into the vault, not into an allowance. An approval is not a hold: it does not stop the payer spending the same balance elsewhere a second later.",
  },
  {
    step: "capture",
    title: "The merchant takes only what is owed",
    body:
      "Part or all of it, repeatedly, strictly before the expiry. A hotel holding 200 charges 140 and the rest never left the payer's name.",
  },
  {
    step: "void · close · expire",
    title: "Everything un-captured goes back",
    body:
      "The merchant can void early, close the hold and refund the remainder in the same transaction, or let it expire — after which anyone at all can return the funds to the payer.",
  },
];

export default function Home() {
  return (
    <div className="space-y-10">
      <section className="grid gap-8 lg:grid-cols-[1.1fr_1fr] lg:items-start">
        <div>
          <Pill tone="brand">Aevum Builder Challenge #1 · testnet only</Pill>
          <h1 className="mt-4 text-3xl font-semibold tracking-tight sm:text-4xl">
            Authorize, capture, void — for a stablecoin.
          </h1>
          <p className="mt-3 max-w-xl text-base leading-relaxed text-ink-soft">
            Every card payment is three operations: an authorization reserves funds, a capture takes
            some or all of them later, and a void releases the reservation. Token rails only
            implement the last step, which is why a hotel cannot take a crypto deposit, a fuel pump
            cannot pre-authorize, and an agent cannot be given a budget it might not fully spend.
            Hold8 is that missing primitive, in a contract with no owner, no pause and no upgrade
            path.
          </p>

          <div className="mt-6 flex flex-wrap gap-3">
            <Link
              href="/holds"
              className="rounded-lg bg-brand px-5 py-2.5 text-sm font-medium text-white transition hover:opacity-90"
            >
              See the live holds →
            </Link>
            <Link
              href="/merchant"
              className="rounded-lg border border-line bg-surface-raised px-5 py-2.5 text-sm font-medium transition hover:border-ink-soft"
            >
              Merchant console
            </Link>
            <Link
              href="/payer"
              className="rounded-lg border border-line bg-surface-raised px-5 py-2.5 text-sm font-medium transition hover:border-ink-soft"
            >
              Payer view
            </Link>
          </div>

          <Note>
            <span className="mt-4 block max-w-xl">
              <span className="font-medium text-ink">No wallet needed to look.</span>{" "}
              <Link className="underline decoration-dotted hover:text-brand" href="/holds">
                /holds
              </Link>{" "}
              renders every hold on the deployed vault, in every state, from public{" "}
              <span className="font-mono">eth_call</span> reads — no extension, no funds, no
              signature.
            </span>
          </Note>
        </div>

        <NetworkStatus />
      </section>

      <VaultOverview />

      <section>
        <SectionHeading>The hold lifecycle</SectionHeading>
        <ol className="grid gap-4 md:grid-cols-3">
          {LIFECYCLE.map((item) => (
            <Card as="li" key={item.step} className="p-5">
              <p className="font-mono text-xs text-brand">{item.step}</p>
              <h3 className="mt-2 text-sm font-semibold">{item.title}</h3>
              <p className="mt-2 text-sm leading-relaxed text-ink-soft">{item.body}</p>
            </Card>
          ))}
        </ol>
      </section>

      <section className="grid gap-4 md:grid-cols-2">
        <Card className="p-5">
          <SectionHeading aside={<Pill tone="warn">safety control</Pill>}>
            Who may capture a hold
          </SectionHeading>
          <p className="text-sm leading-relaxed text-ink-soft">
            A merchant can delegate capture to an agent under an on-chain mandate: a cap on any
            single capture, a cumulative cap for the mandate&apos;s whole life, a hard expiry, and
            revocation that lands in the same block without the agent&apos;s cooperation. The agent
            can move money only <span className="font-medium">from a hold its merchant already
            owns</span> <span className="font-medium">to that merchant</span> — it cannot choose a
            destination, open a hold, void one or close one. So a leaked agent key is worth exactly
            the remaining budget, enforced by the vault rather than by the agent&apos;s own software.
          </p>
          <Note>
            <span className="mt-3 block">
              The agent in this project is a deterministic TypeScript worker, not a language model.
              See it live in the{" "}
              <Link className="underline decoration-dotted hover:text-brand" href="/merchant">
                merchant console
              </Link>
              .
            </span>
          </Note>
        </Card>

        <Card className="p-5">
          <SectionHeading>Honest about the prior art</SectionHeading>
          <p className="text-sm leading-relaxed text-ink-soft">
            The hold state machine is not novel in the wider ecosystem — Base&apos;s Commerce
            Payments Protocol shipped an audited one in March 2025. What is unclaimed here is the
            combination: authorize/capture/void with partial capture on this chain, a permissionless
            post-expiry release so funds can never be stranded, a reusable MIT SDK, and the whole
            revert surface turned into plain English before it reaches a user.
          </p>
          <Note>
            <span className="mt-3 block">
              Nothing is deployed to any mainnet and nothing has been audited. tUSD8 is a test token
              with no value.
            </span>
          </Note>
        </Card>
      </section>
    </div>
  );
}

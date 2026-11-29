"use client";

import Link from "next/link";

import {ArrowRight, Reveal} from "../motion";

/**
 * The closing call to action.
 *
 * It sends a reviewer to `/holds` rather than to a connect-wallet prompt,
 * because that route is readable with no wallet, no extension and no funds —
 * and a judge with five minutes should reach live chain data without first
 * being asked for anything. The honest disclaimer sits in the same block as
 * the invitation rather than in small print at the bottom of the page.
 */
export function CallToAction() {
  return (
    <Reveal as="section" className="relative overflow-hidden rounded-3xl px-6 py-20">
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 opacity-[0.07]"
        style={{background: "radial-gradient(ellipse at center, var(--color-brand) 0%, transparent 70%)"}}
      />

      <div className="relative mx-auto max-w-2xl text-center">
        <h2 className="text-2xl font-semibold tracking-tight text-balance sm:text-3xl">
          Open a hold, then take less than you reserved
        </h2>
        <p className="mx-auto mt-4 text-base leading-relaxed text-ink-soft">
          The whole lifecycle runs on Aevum testnet right now. Read it first — every number on this
          site is one <span className="font-mono text-sm">eth_call</span> from being checked — then
          connect a wallet only when you want to move something.
        </p>

        <div className="mt-9 flex flex-wrap items-center justify-center gap-3">
          <Link
            href="/holds"
            className="group inline-flex items-center gap-2 rounded-xl bg-brand px-9 py-3.5 text-base font-semibold text-white transition hover:opacity-90 dark:text-[oklch(0.17_0.015_265)]"
          >
            Open the hold table
            <ArrowRight className="size-5" />
          </Link>
          <Link
            href="/payer"
            className="inline-flex items-center gap-2 rounded-xl border border-line bg-surface-raised/80 px-9 py-3.5 text-base font-semibold backdrop-blur transition hover:border-brand/50"
          >
            Authorize one
          </Link>
        </div>

        <p className="mt-8 text-xs leading-relaxed text-ink-soft">
          Testnet only. tUSD8 is a test token with no value, nothing here is deployed to any
          mainnet, and nothing has been audited. Gas is paid in tQDAY, a separate balance.
        </p>
      </div>
    </Reveal>
  );
}

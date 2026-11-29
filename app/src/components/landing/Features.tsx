"use client";

import type {ReactNode} from "react";

import {Reveal, SPOTLIGHT, SpotlightField} from "../motion";

/**
 * Three claims, each one a thing the contract does that an ERC-20 on its own
 * cannot.
 *
 * The third is the one worth reading twice. Capture authority and *close*
 * authority are separate, and they are separate because we shipped them
 * joined and the unit suite caught it: an agent allowed 1 tUSD8 per capture
 * could call `captureAndClose` on a 500 tUSD8 hold and return the whole
 * remainder, destroying an authorization it was never meant to touch. No money
 * reaches the agent, which is exactly why a value-conservation invariant is
 * blind to it.
 */
const FEATURES: readonly {
  title: string;
  body: string;
  icon: ReactNode;
  tint: string;
}[] = [
  {
    title: "A hold, not an allowance",
    body: "The tUSD8 moves into the vault. An approval is not a hold — it does not stop the payer spending the same balance somewhere else a second later, so the funds a merchant thought were reserved can simply be gone by the time they capture.",
    tint: "text-brand",
    icon: (
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.5} className="size-6">
        <path
          strokeLinecap="round"
          strokeLinejoin="round"
          d="M16.5 10.5V6.75a4.5 4.5 0 10-9 0v3.75M6.75 21h10.5a2.25 2.25 0 002.25-2.25v-6.75a2.25 2.25 0 00-2.25-2.25H6.75a2.25 2.25 0 00-2.25 2.25v6.75A2.25 2.25 0 006.75 21z"
        />
      </svg>
    ),
  },
  {
    title: "Charge the real amount",
    body: "Capture part of a hold, more than once, strictly before it expires. A hotel reserving 200 charges the 140 you actually spent, and the remaining 60 was never out of your name. Everything un-captured returns on void, on the closing capture, or after expiry.",
    tint: "text-[oklch(0.45_0.14_230)] dark:text-[oklch(0.78_0.13_230)]",
    icon: (
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.5} className="size-6">
        <path
          strokeLinecap="round"
          strokeLinejoin="round"
          d="M3 13.125C3 12.504 3.504 12 4.125 12h2.25c.621 0 1.125.504 1.125 1.125v6.75c0 .621-.504 1.125-1.125 1.125h-2.25A1.125 1.125 0 013 19.875v-6.75zM9.75 8.625c0-.621.504-1.125 1.125-1.125h2.25c.621 0 1.125.504 1.125 1.125v11.25c0 .621-.504 1.125-1.125 1.125h-2.25a1.125 1.125 0 01-1.125-1.125V8.625zM16.5 4.125c0-.621.504-1.125 1.125-1.125h2.25C20.496 3 21 3.504 21 4.125v15.75c0 .621-.504 1.125-1.125 1.125h-2.25a1.125 1.125 0 01-1.125-1.125V4.125z"
        />
      </svg>
    ),
  },
  {
    title: "Delegation that cannot overreach",
    body: "A merchant may let an agent capture, bounded by a per-capture cap, a lifetime cap, a hard expiry and same-block revocation. The agent can only move money from a hold its merchant already owns, to that merchant — it cannot pick a destination, open a hold, void one, or close one.",
    tint: "text-[oklch(0.42_0.13_150)] dark:text-[oklch(0.78_0.15_150)]",
    icon: (
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.5} className="size-6">
        <path
          strokeLinecap="round"
          strokeLinejoin="round"
          d="M9 12.75L11.25 15 15 9.75m-3-7.036A11.959 11.959 0 013.598 6 12 12 0 003 9.75c0 5.592 3.824 10.29 9 11.622 5.176-1.332 9-6.03 9-11.622 0-1.31-.21-2.57-.598-3.75h-.152a11.959 11.959 0 01-8.25-3.286z"
        />
      </svg>
    ),
  },
];

export function Features() {
  return (
    <Reveal as="section" className="py-4">
      <div className="mb-12 text-center">
        <h2 className="text-2xl font-semibold tracking-tight text-balance sm:text-3xl">
          The half of a card payment stablecoins never had
        </h2>
        <p className="mx-auto mt-4 max-w-2xl text-base leading-relaxed text-ink-soft">
          Card rails run on three operations. <span className="font-mono text-sm">transfer()</span>{" "}
          is only the last one.
        </p>
      </div>

      <SpotlightField className="grid gap-5 md:grid-cols-3">
        {FEATURES.map((feature) => (
          <div
            key={feature.title}
            className={`${SPOTLIGHT} rounded-2xl border border-line bg-surface-raised/60 p-7 backdrop-blur-sm transition-colors hover:border-brand/40`}
          >
            {/* `relative` so the content sits above the spotlight overlays,
                which are painted on the card rather than behind it. */}
            <div className="relative">
              <div
                className={`mb-5 flex size-12 items-center justify-center rounded-xl bg-brand/10 ${feature.tint}`}
              >
                {feature.icon}
              </div>
              <h3 className="text-lg font-semibold">{feature.title}</h3>
              <p className="mt-3 text-sm leading-relaxed text-ink-soft">{feature.body}</p>
            </div>
          </div>
        ))}
      </SpotlightField>
    </Reveal>
  );
}

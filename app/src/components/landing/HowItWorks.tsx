"use client";

import type {ReactNode} from "react";

import {Reveal} from "../motion";

/**
 * The hold lifecycle as three steps, joined by a line.
 *
 * Kept to the three operations the contract actually names, in the order they
 * happen, because the whole claim of this project is that stablecoins have
 * only ever had the third one. The last step is the one most people expect to
 * require trust and does not: once a hold is past its expiry, **anyone at all**
 * can return the funds to the payer, so money cannot be stranded by a merchant
 * who simply stops answering.
 */
const STEPS: readonly {number: string; title: string; body: string; icon: ReactNode}[] = [
  {
    number: "01",
    title: "Authorize",
    body: "The payer escrows tUSD8 into the vault under a mandatory expiry, naming the merchant. The funds leave the payer's balance — this is the step an allowance cannot do.",
    icon: (
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.5} className="size-7">
        <path
          strokeLinecap="round"
          strokeLinejoin="round"
          d="M12 4.5v15m7.5-7.5h-15"
        />
      </svg>
    ),
  },
  {
    number: "02",
    title: "Capture",
    body: "The merchant takes only what is owed, in part or in full, more than once if needed — and strictly before the expiry. After it, capture is barred and only the payer can be paid.",
    icon: (
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.5} className="size-7">
        <path
          strokeLinecap="round"
          strokeLinejoin="round"
          d="M2.25 8.25h19.5M2.25 9h19.5m-16.5 5.25h6m-6 2.25h3m-3.75 3h15a2.25 2.25 0 002.25-2.25V6.75A2.25 2.25 0 0019.5 4.5h-15a2.25 2.25 0 00-2.25 2.25v10.5A2.25 2.25 0 004.5 19.5z"
        />
      </svg>
    ),
  },
  {
    number: "03",
    title: "Void, close or expire",
    body: "Everything un-captured goes back to the payer: the merchant can void early, close and refund the remainder in one transaction, or let it lapse — after which anyone can return it.",
    icon: (
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.5} className="size-7">
        <path
          strokeLinecap="round"
          strokeLinejoin="round"
          d="M9 15L3 9m0 0l6-6M3 9h12a6 6 0 010 12h-3"
        />
      </svg>
    ),
  },
];

export function HowItWorks() {
  return (
    <Reveal as="section" className="relative py-4">
      <div
        aria-hidden="true"
        className="pointer-events-none absolute top-1/2 left-1/2 size-[600px] max-w-full -translate-x-1/2 -translate-y-1/2 rounded-full opacity-[0.05] blur-[120px]"
        style={{background: "radial-gradient(circle, var(--color-brand), transparent 70%)"}}
      />

      <div className="relative">
        <div className="mb-16 text-center">
          <h2 className="text-2xl font-semibold tracking-tight text-balance sm:text-3xl">
            How a hold works
          </h2>
          <p className="mx-auto mt-4 max-w-2xl text-base leading-relaxed text-ink-soft">
            Three operations, and a guarantee at the end of each one.
          </p>
        </div>

        <ol className="relative grid grid-cols-1 gap-10 md:grid-cols-3">
          {/* The connector, behind the tiles. `aria-hidden` and inside the
              list's own stacking context rather than the page's, so it cannot
              drift away from the steps it joins. */}
          <div
            aria-hidden="true"
            className="absolute top-12 right-[16.67%] left-[16.67%] hidden h-px bg-gradient-to-r from-brand/40 via-sky-500/40 to-ok/40 md:block"
          />

          {STEPS.map((step, index) => (
            <li key={step.number} className="relative flex flex-col items-center text-center">
              <div className="relative mb-6">
                <div className="flex size-24 flex-col items-center justify-center rounded-2xl border border-line bg-surface-raised transition-colors hover:border-brand/50">
                  <span className="mb-1 text-brand">{step.icon}</span>
                  <span className="font-mono text-[11px] tracking-wider text-ink-soft">
                    STEP {step.number}
                  </span>
                </div>
                {index < STEPS.length - 1 ? (
                  <span
                    aria-hidden="true"
                    className="absolute top-1/2 -right-4 hidden size-2 -translate-y-1/2 rounded-full bg-brand/60 md:block"
                  />
                ) : null}
              </div>

              <h3 className="text-lg font-semibold">{step.title}</h3>
              <p className="mt-3 max-w-xs text-sm leading-relaxed text-ink-soft">{step.body}</p>
            </li>
          ))}
        </ol>
      </div>
    </Reveal>
  );
}

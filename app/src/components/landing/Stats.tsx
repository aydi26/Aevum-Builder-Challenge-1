"use client";

import {AEVUM_CHAIN_ID, TUSD8} from "@aevum/sdk";

import {Reveal} from "../motion";

/**
 * The four facts a reviewer needs before anything else on this page means
 * something, in one bordered strip.
 *
 * Every row is deliberately a *property of the design* rather than a metric.
 * Metrics live in the console above, where they are read off the chain; a
 * strip of large numbers that move would compete with the one figure that
 * actually matters. The last cell is the sharpest claim here and is checkable
 * in the verified source: there is no owner, no pause, no upgrade path and no
 * sweep, so nobody — including whoever deployed it — can move money anywhere
 * but to a hold's recorded payer or merchant.
 */
const FACTS: readonly {label: string; value: string; sub: string}[] = [
  {label: "Chain", value: "Aevum", sub: `testnet · ${AEVUM_CHAIN_ID}`},
  {label: "Token", value: TUSD8.symbol, sub: "6 decimals, not 18"},
  {label: "Funds", value: "Escrowed", sub: "moved, not approved"},
  {label: "Admin keys", value: "None", sub: "no owner, no pause"},
];

export function Stats() {
  return (
    <Reveal as="section" className="px-0">
      <div className="rounded-2xl border border-line bg-surface-raised/50 backdrop-blur-sm">
        <div className="grid grid-cols-2 md:grid-cols-4">
          {FACTS.map((fact, index) => (
            <div
              key={fact.label}
              className={`flex min-w-0 flex-col items-center justify-center px-4 py-8 text-center ${
                index < FACTS.length - 1 ? "md:border-r md:border-line" : ""
              } ${index % 2 === 0 ? "border-r border-line md:border-r" : ""} ${
                index < 2 ? "border-b border-line md:border-b-0" : ""
              }`}
            >
              <span className="mb-2 text-xs font-medium tracking-wider text-ink-soft uppercase">
                {fact.label}
              </span>
              <span className="mb-1 text-2xl font-semibold break-words sm:text-3xl">
                {fact.value}
              </span>
              <span className="text-xs font-medium text-brand">{fact.sub}</span>
            </div>
          ))}
        </div>
      </div>
    </Reveal>
  );
}

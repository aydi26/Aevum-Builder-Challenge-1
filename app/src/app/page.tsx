"use client";

import {ConnectButton} from "@rainbow-me/rainbowkit";
import {NetworkStatus} from "@/components/NetworkStatus";

export default function Home() {
  return (
    <main className="mx-auto w-full max-w-4xl px-5 py-10 sm:px-8 sm:py-16">
      <header className="mb-10 flex flex-col gap-6 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <p className="mb-2 inline-flex rounded-full bg-brand-soft px-3 py-1 text-xs font-medium text-brand">
            Aevum Builder Challenge #1 · testnet only
          </p>
          <h1 className="text-3xl font-semibold tracking-tight sm:text-4xl">Hold8</h1>
          <p className="mt-2 max-w-xl text-ink-soft">
            Authorize, capture, void — the card-rail primitive stablecoins are missing. Place a
            revocable hold on tUSD8, capture only what you actually owe, and the rest returns on
            its own.
          </p>
        </div>
        <ConnectButton />
      </header>

      <NetworkStatus />

      <section className="mt-8 rounded-2xl border border-dashed border-line p-5 sm:p-6">
        <h2 className="text-sm font-semibold tracking-wide text-ink-soft uppercase">Next up</h2>
        <ul className="mt-3 space-y-1.5 text-sm text-ink-soft">
          <li>· PreAuthVault contract: authorize → capture / void / expire</li>
          <li>· Merchant console: open holds, partial capture, one-click void</li>
          <li>· Payer view: what is held, by whom, until when — revoke anytime</li>
          <li>· Capped, expiring, revocable agent mandate for autonomous capture</li>
        </ul>
      </section>

      <footer className="mt-10 text-xs text-ink-soft">
        tUSD8 is a test token with no value. Nothing here is a real payment.
      </footer>
    </main>
  );
}

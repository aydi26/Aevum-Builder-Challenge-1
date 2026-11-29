"use client";

import {AEVUM_CHAIN_ID, TUSD8} from "@aevum/sdk";
import Link from "next/link";
import type {ReactNode} from "react";

import {VAULT_ADDRESS, addressLink} from "@/lib/contracts";
import {useVaultOverview} from "@/lib/queries";

import {ArrowRight, CountUpMoney} from "../motion";
import {Shimmer} from "../ui";

/**
 * The hero.
 *
 * A centred stack: badge, headline, lead, two calls to action, a row of
 * capability pills, and a console window. The one idea the whole thing serves
 * is that **this is not a claim you have to take on faith** — the window is a
 * live `solvency()` read, an `eth_call` on page load, with no wallet and no
 * funds required. If the vault ever held less than it owed, this page would say
 * so, in public, to whoever opened it.
 *
 * That is also the deliberate difference from the usual decorative product
 * mock-up in this slot. A screenshot of numbers is something we made; this is
 * something the chain says, and the command to check it is printed underneath.
 */
export function Hero() {
  return (
    <section className="relative isolate flex min-h-[88vh] items-center justify-center overflow-hidden rounded-3xl border border-line px-6 py-20">
      <MeshBackground />

      {/* `min-w-0` is load-bearing: the console below contains an unbreakable
          address, and without it that line sets the floor for this whole
          column and pushes the hero wider than a phone. */}
      <div className="mx-auto min-w-0 max-w-4xl text-center">
        <span
          className="inline-flex items-center gap-2 rounded-full border border-brand/30 bg-brand/5 px-4 py-1.5 text-sm font-medium text-ink-soft"
          style={{animation: "rise-in var(--motion-base) var(--ease-out) both"}}
        >
          <span className="relative flex size-2">
            <span className="absolute inline-flex size-full animate-ping rounded-full bg-ok opacity-70" />
            <span className="relative inline-flex size-2 rounded-full bg-ok" />
          </span>
          Live on Aevum testnet · chain {AEVUM_CHAIN_ID}
        </span>

        <h1
          className="mt-8 text-4xl font-semibold tracking-tight text-balance sm:text-5xl lg:text-6xl lg:leading-[1.08]"
          style={{
            animation: "rise-in var(--motion-base) var(--ease-out) both",
            animationDelay: "60ms",
          }}
        >
          Hold the money.
          <br />
          {/* The light-mode stops are darker than the obvious pick: the
              gradient runs to the bottom-right, so its *end* is what most of
              the line is painted in, and the bright stops measured 1.8:1
              against this mesh. `selection:bg-transparent` is the subtler fix
              — with `bg-clip-text` the gradient *is* the background and the
              glyphs are transparent, so a selection highlight painted over it
              with nothing on top, erasing the line on any drag or Ctrl+A. */}
          <span className="bg-gradient-to-br from-brand via-sky-600 to-cyan-600 bg-clip-text text-transparent selection:bg-transparent dark:via-sky-400 dark:to-cyan-300">
            Charge what you owe.
          </span>
        </h1>

        <p
          className="mx-auto mt-6 max-w-2xl text-base leading-relaxed text-ink-soft sm:text-lg"
          style={{
            animation: "rise-in var(--motion-base) var(--ease-out) both",
            animationDelay: "120ms",
          }}
        >
          A card payment reserves funds first and charges the real amount later. Stablecoins only
          ever push, once, irreversibly. Hold8 adds the missing half to {TUSD8.symbol}: a hold under
          a mandatory expiry, a capture for part of it, and every un-captured unit back with the
          payer — on its own.
        </p>

        <div
          className="mt-10 flex flex-wrap items-center justify-center gap-3"
          style={{
            animation: "rise-in var(--motion-base) var(--ease-out) both",
            animationDelay: "180ms",
          }}
        >
          {/* `--color-brand` is a mid-violet in light and a *light* violet in
              dark, so one foreground cannot serve both: white on the dark
              scheme's brand measures 2.61:1. */}
          <Link
            href="/holds"
            className="group inline-flex items-center gap-2 rounded-xl bg-brand px-7 py-3 text-sm font-semibold text-white transition hover:opacity-90 dark:text-[oklch(0.17_0.015_265)]"
          >
            See the live holds
            <ArrowRight />
          </Link>
          <Link
            href="/merchant"
            className="inline-flex items-center gap-2 rounded-xl border border-line bg-surface-raised/80 px-7 py-3 text-sm font-semibold backdrop-blur transition hover:border-brand/50"
          >
            Merchant console
          </Link>
        </div>

        <div
          className="mt-10 flex flex-wrap items-center justify-center gap-2.5"
          style={{
            animation: "rise-in var(--motion-base) var(--ease-out) both",
            animationDelay: "300ms",
          }}
        >
          <Capability label="Escrowed, not approved" />
          <Capability label="Partial capture" />
          <Capability label="Mandatory expiry" />
          <Capability label="No admin keys" />
        </div>

        <SolvencyConsole />
      </div>
    </section>
  );
}

function Capability({label}: {label: string}) {
  return (
    <span className="inline-flex items-center gap-1.5 rounded-full border border-line bg-surface-raised/60 px-3 py-1 text-xs font-medium text-ink-soft backdrop-blur-sm">
      <span className="size-1.5 rounded-full bg-brand" />
      {label}
    </span>
  );
}

/**
 * The console window.
 *
 * Styled as a terminal because that is what it is: the rows are the three
 * values `solvency()` returns, and the command that returns them is printed at
 * the bottom. Nothing here is illustrative.
 */
function SolvencyConsole() {
  const {data, isPending} = useVaultOverview();
  const healthy = data?.solvency.healthy;

  return (
    <div
      className="mx-auto mt-14 min-w-0 max-w-2xl"
      style={{
        animation: "rise-in var(--motion-slow) var(--ease-out) both",
        animationDelay: "380ms",
      }}
    >
      <div className="overflow-hidden rounded-xl border border-line bg-surface-raised/80 text-left shadow-xl shadow-brand/5 backdrop-blur-sm">
        <div className="flex items-center gap-1.5 border-b border-line px-4 py-2.5">
          <span className="size-2.5 rounded-full bg-bad/50" />
          <span className="size-2.5 rounded-full bg-warn/50" />
          <span className="size-2.5 rounded-full bg-ok/50" />
          <span className="ml-3 truncate font-mono text-xs text-ink-soft">
            PreAuthVault · solvency()
          </span>
          {isPending ? (
            <Shimmer className="ml-auto h-5 w-16" />
          ) : (
            /* Explicit foregrounds rather than `text-ok`/`text-bad`: at 12px
               those tokens measure 3.6–4.4:1 on their own tinted backgrounds,
               and the string announcing that the vault is broken must not be
               the least readable text on the page. */
            <span
              className={`ml-auto inline-flex shrink-0 items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-medium ${
                healthy
                  ? "bg-ok/10 text-[oklch(0.42_0.13_150)] dark:text-[oklch(0.78_0.15_150)]"
                  : "bg-bad/10 text-[oklch(0.45_0.19_25)] dark:text-[oklch(0.78_0.14_25)]"
              }`}
            >
              <span className="size-1.5 rounded-full bg-current" />
              {healthy ? "solvent" : "UNDER-COLLATERALISED"}
            </span>
          )}
        </div>

        <dl className="space-y-2.5 p-5 font-mono text-sm">
          <Row label="the vault holds">
            {data ? (
              <CountUpMoney units={data.solvency.balance} className="font-semibold" />
            ) : (
              <Shimmer className="h-5 w-24" />
            )}
          </Row>
          <Row label="and owes">
            {data ? <CountUpMoney units={data.solvency.owed} /> : <Shimmer className="h-5 w-24" />}
          </Row>
          <Row label="holds opened">
            {data ? (
              <span className="tabular">{data.stats.holdsOpened.toString()}</span>
            ) : (
              <Shimmer className="h-5 w-10" />
            )}
          </Row>
          <Row label="captured by agents">
            {data ? (
              <CountUpMoney units={data.stats.totalAgentCaptured} />
            ) : (
              <Shimmer className="h-5 w-16" />
            )}
          </Row>

          <div className="h-px bg-line" />

          <p className="text-xs leading-relaxed text-ink-soft">
            <span className="font-medium text-ink">balance ≥ owed, in every block.</span> The vault
            never lends out what it holds, so for this one the two are always equal.
          </p>
        </dl>
      </div>

      {VAULT_ADDRESS ? (
        <p className="mt-3 text-center text-xs text-ink-soft">
          Read it yourself — it needs no key:{" "}
          {/* Wraps rather than scrolls, matching `ui.tsx`: a scroll container
              holding nothing focusable is unreachable by keyboard in Firefox
              and Safari, so the tail of the address would be unreadable. */}
          <code className="font-mono break-all">
            cast call {VAULT_ADDRESS} &apos;solvency()(uint256,uint256,bool)&apos;
          </code>{" "}
          <a
            href={addressLink(VAULT_ADDRESS)}
            target="_blank"
            rel="noreferrer"
            className="underline decoration-dotted underline-offset-2 transition hover:text-brand"
          >
            verified source ↗
          </a>
        </p>
      ) : null}
    </div>
  );
}

function Row({label, children}: {label: string; children: ReactNode}) {
  return (
    <div className="flex items-center justify-between gap-4">
      <dt className="shrink-0 text-ink-soft">{label}</dt>
      <dd className="min-w-0 text-right">{children}</dd>
    </div>
  );
}

/**
 * The blue.
 *
 * Three blurred pools and a grid, which is the familiar recipe — but the grid
 * is masked to fade toward the edges rather than tiling uniformly, so it reads
 * as depth under the content instead of graph paper behind it. All of it is
 * `aria-hidden` and `pointer-events-none`: it is lighting, not information.
 */
function MeshBackground() {
  return (
    <div aria-hidden="true" className="pointer-events-none absolute inset-0 -z-10">
      <div className="absolute inset-0 bg-gradient-to-br from-sky-50 via-surface to-indigo-50 dark:from-[oklch(0.21_0.055_255)] dark:via-[oklch(0.17_0.03_262)] dark:to-[oklch(0.19_0.05_275)]" />

      {/* A literal light violet rather than `var(--color-brand)`, and dim.
          This pool's centre lands under the badge and headline, and in light
          mode the brand token is a mid-dark violet — at its falloff
          `text-ink-soft` measured 2.6:1 against the 4.5:1 it needs. */}
      <div
        className="absolute -top-[20%] -left-[10%] size-[60%] rounded-full opacity-25 blur-[120px] dark:opacity-35"
        style={{background: "radial-gradient(circle, oklch(0.72 0.12 285) 0%, transparent 70%)"}}
      />
      <div
        className="absolute -right-[10%] -bottom-[10%] size-[50%] rounded-full opacity-25 blur-[100px] dark:opacity-30"
        style={{background: "radial-gradient(circle, oklch(0.68 0.16 230) 0%, transparent 70%)"}}
      />
      <div
        className="absolute top-[30%] right-[20%] size-[30%] rounded-full opacity-20 blur-[80px]"
        style={{background: "radial-gradient(circle, oklch(0.78 0.13 200) 0%, transparent 70%)"}}
      />

      <div
        className="absolute inset-0 opacity-[0.045] dark:opacity-[0.07]"
        style={{
          backgroundImage:
            "linear-gradient(var(--color-ink) 1px, transparent 1px), linear-gradient(90deg, var(--color-ink) 1px, transparent 1px)",
          backgroundSize: "60px 60px",
          maskImage: "radial-gradient(120% 80% at 50% 25%, #000 25%, transparent 78%)",
          WebkitMaskImage: "radial-gradient(120% 80% at 50% 25%, #000 25%, transparent 78%)",
        }}
      />
    </div>
  );
}

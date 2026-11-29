"use client";

import {AEVUM_CHAIN_ID, TUSD8} from "@aevum/sdk";
import Link from "next/link";

import {VAULT_ADDRESS, addressLink} from "@/lib/contracts";
import {useVaultOverview} from "@/lib/queries";

import {CountUpMoney} from "../motion";
import {Shimmer} from "../ui";

/**
 * The hero.
 *
 * It carries one idea, and the whole design serves it: **this is not a claim
 * you have to take on faith.** The figure in the panel is `solvency()` read off
 * the chain on page load — if the vault ever held less than it owed, this page
 * would say so, in public, to whoever opened it. A landing page for a payments
 * primitive should demonstrate the primitive rather than assert it, so the
 * proof sits above the fold and the marketing sits beside it.
 *
 * The blue is scoped here rather than pushed into the global tokens. A dense
 * console where someone reads amounts and compares addresses wants a neutral
 * surface; a landing page can afford a colour. Both schemes are supported —
 * light gets a pale blue wash, dark gets a deep one.
 */
export function Hero() {
  const {data, isPending} = useVaultOverview();
  const healthy = data?.solvency.healthy;

  return (
    <section className="relative isolate overflow-hidden rounded-3xl border border-line">
      <MeshBackground />

      <div className="grid gap-10 px-6 py-14 sm:px-10 sm:py-20 lg:grid-cols-[1.15fr_1fr] lg:items-center">
        <div>
          <span
            className="inline-flex items-center gap-2 rounded-full border border-brand/30 bg-brand/5 px-3 py-1.5 text-xs font-medium text-ink-soft"
            style={{animation: "rise-in var(--motion-base) var(--ease-out) both"}}
          >
            <span className="relative flex size-1.5">
              <span className="absolute inline-flex size-full animate-ping rounded-full bg-ok opacity-70" />
              <span className="relative inline-flex size-1.5 rounded-full bg-ok" />
            </span>
            Live on Aevum testnet · chain {AEVUM_CHAIN_ID}
          </span>

          <h1
            className="mt-6 text-4xl font-semibold tracking-tight text-balance sm:text-5xl lg:text-[3.4rem] lg:leading-[1.05]"
            style={{
              animation: "rise-in var(--motion-base) var(--ease-out) both",
              animationDelay: "60ms",
            }}
          >
            Hold the money.
            <br />
            <span className="bg-gradient-to-br from-brand via-sky-500 to-cyan-400 bg-clip-text text-transparent dark:to-cyan-300">
              Charge what you owe.
            </span>
          </h1>

          <p
            className="mt-5 max-w-xl text-base leading-relaxed text-ink-soft sm:text-lg"
            style={{
              animation: "rise-in var(--motion-base) var(--ease-out) both",
              animationDelay: "120ms",
            }}
          >
            A card payment reserves funds first and charges the real amount later. Stablecoins only
            ever push, once, irreversibly. Hold8 adds the missing half to {TUSD8.symbol}: a hold
            under a mandatory expiry, a capture for part of it, and every un-captured unit back with
            the payer — on its own.
          </p>

          <div
            className="mt-8 flex flex-wrap items-center gap-3"
            style={{
              animation: "rise-in var(--motion-base) var(--ease-out) both",
              animationDelay: "180ms",
            }}
          >
            <Link
              href="/holds"
              className="rounded-lg bg-brand px-5 py-2.5 text-sm font-medium text-white transition hover:opacity-90"
            >
              See the live holds
            </Link>
            <Link
              href="/merchant"
              className="rounded-lg border border-line bg-surface-raised/80 px-5 py-2.5 text-sm font-medium backdrop-blur transition hover:border-ink-soft"
            >
              Merchant console
            </Link>
            {VAULT_ADDRESS ? (
              <a
                href={addressLink(VAULT_ADDRESS)}
                target="_blank"
                rel="noreferrer"
                className="px-1 text-sm text-ink-soft underline decoration-dotted underline-offset-4 transition hover:text-brand"
              >
                Verified contract ↗
              </a>
            ) : null}
          </div>

          <p className="mt-5 text-xs text-ink-soft">
            No wallet, no extension, no funds needed to look. Every number on this site is an{" "}
            <span className="font-mono">eth_call</span> away from being checked.
          </p>
        </div>

        {/* The proof panel. Deliberately not a product screenshot: a screenshot
            is something we made, and this is something the chain says. */}
        <div
          className="rounded-2xl border border-line bg-surface-raised/70 p-6 backdrop-blur-sm"
          style={{
            animation: "rise-in var(--motion-slow) var(--ease-out) both",
            animationDelay: "240ms",
          }}
        >
          <div className="flex items-center justify-between gap-3">
            <span className="font-mono text-xs text-ink-soft">solvency()</span>
            {isPending ? (
              <Shimmer className="h-5 w-16" />
            ) : (
              <span
                className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium ${
                  healthy ? "bg-ok/10 text-ok" : "bg-bad/10 text-bad"
                }`}
              >
                <span className="size-1.5 rounded-full bg-current" />
                {healthy ? "solvent" : "UNDER-COLLATERALISED"}
              </span>
            )}
          </div>

          <dl className="mt-5 grid grid-cols-2 gap-x-6 gap-y-5">
            <div>
              <dt className="text-xs font-medium text-ink-soft">the vault holds</dt>
              <dd className="mt-1 font-mono text-xl font-semibold">
                {data ? <CountUpMoney units={data.solvency.balance} /> : <Shimmer className="h-6 w-24" />}
              </dd>
            </div>
            <div>
              <dt className="text-xs font-medium text-ink-soft">and owes</dt>
              <dd className="mt-1 font-mono text-xl">
                {data ? <CountUpMoney units={data.solvency.owed} /> : <Shimmer className="h-6 w-24" />}
              </dd>
            </div>
            <div>
              <dt className="text-xs font-medium text-ink-soft">holds opened</dt>
              <dd className="tabular mt-1 font-mono text-sm">
                {data ? data.stats.holdsOpened.toString() : <Shimmer className="h-4 w-8" />}
              </dd>
            </div>
            <div>
              <dt className="text-xs font-medium text-ink-soft">captured by agents</dt>
              <dd className="mt-1 font-mono text-sm">
                {data ? (
                  <CountUpMoney units={data.stats.totalAgentCaptured} symbol={false} />
                ) : (
                  <Shimmer className="h-4 w-12" />
                )}
              </dd>
            </div>
          </dl>

          <p className="mt-6 border-t border-line pt-4 text-xs leading-relaxed text-ink-soft">
            <span className="font-medium text-ink">balance ≥ owed, in every block.</span> The vault
            never lends out what it holds, so for this one the two are always equal.
            {VAULT_ADDRESS ? " Read it yourself — it needs no key:" : null}
          </p>
          {/* Guarded, because `VAULT_ADDRESS` is nullable and this one is a
              command someone will copy. Interpolating the null would hand a
              reviewer `cast call null`, which fails in a way that looks like
              our contract is missing rather than our config. */}
          {VAULT_ADDRESS ? (
            <pre className="mt-3 overflow-x-auto rounded-lg border border-line bg-surface p-3 font-mono text-[0.68rem] leading-relaxed text-ink-soft">
              {`cast call ${VAULT_ADDRESS} \\\n  'solvency()(uint256,uint256,bool)'`}
            </pre>
          ) : null}
        </div>
      </div>
    </section>
  );
}

/**
 * The blue.
 *
 * Three blurred radial pools and a grid, which is the familiar recipe — but the
 * grid is masked to fade toward the edges rather than tiling uniformly, so it
 * reads as depth under the content instead of graph paper behind it. All of it
 * is `aria-hidden` and `pointer-events-none`: it is lighting, not information.
 */
function MeshBackground() {
  return (
    <div aria-hidden="true" className="pointer-events-none absolute inset-0 -z-10">
      <div className="absolute inset-0 bg-gradient-to-br from-sky-50 via-surface to-indigo-50 dark:from-[oklch(0.21_0.055_255)] dark:via-[oklch(0.17_0.03_262)] dark:to-[oklch(0.19_0.05_275)]" />

      <div
        className="absolute -top-1/4 -left-[10%] size-[55%] rounded-full opacity-45 blur-[110px] dark:opacity-35"
        style={{background: "radial-gradient(circle, var(--color-brand) 0%, transparent 70%)"}}
      />
      <div
        className="absolute -right-[12%] -bottom-[18%] size-[48%] rounded-full opacity-30 blur-[100px] dark:opacity-25"
        style={{background: "radial-gradient(circle, oklch(0.62 0.17 230) 0%, transparent 70%)"}}
      />
      <div
        className="absolute top-[28%] right-[18%] size-[26%] rounded-full opacity-20 blur-[80px]"
        style={{background: "radial-gradient(circle, oklch(0.78 0.13 200) 0%, transparent 70%)"}}
      />

      <div
        className="absolute inset-0 opacity-[0.045] dark:opacity-[0.07]"
        style={{
          backgroundImage:
            "linear-gradient(var(--color-ink) 1px, transparent 1px), linear-gradient(90deg, var(--color-ink) 1px, transparent 1px)",
          backgroundSize: "52px 52px",
          maskImage: "radial-gradient(130% 90% at 25% 15%, #000 20%, transparent 75%)",
          WebkitMaskImage: "radial-gradient(130% 90% at 25% 15%, #000 20%, transparent 75%)",
        }}
      />
    </div>
  );
}

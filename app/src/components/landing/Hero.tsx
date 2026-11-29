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

      {/* `min-w-0` on both children is load-bearing, not tidying.
          Below `lg` this is a single `auto` track, and a grid item's default
          `min-width: auto` is its content-based minimum — so the un-wrappable
          `cast call <42-char address>` line below set the track's floor and
          pushed it ~420px wide inside a 390px phone. With `overflow-hidden` on
          the section that clipped ~96px of hero that no gesture could reveal:
          the lead paragraph lost the end of every line and the "and owes"
          figure — the one number this panel exists to show — was cut
          mid-number. `min-w-0` lets the track collapse to the viewport, which
          is also what finally makes the `pre`'s own scrolling engage. */}
      <div className="grid gap-10 px-6 py-14 sm:px-10 sm:py-20 lg:grid-cols-[1.15fr_1fr] lg:items-center">
        <div className="min-w-0">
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
            {/* Two fixes live in this class list.

                The light-mode stops are darker than the obvious choice because
                the gradient runs to the bottom-right, so its *end* is what
                most of the line is painted in. `sky-500`/`cyan-400` measured
                2.6:1 and 1.8:1 against this mesh — a watermark, not a
                headline — and large text still needs 3:1. The bright stops
                are kept for dark, where they measure 7:1 and 13:1.

                `selection:bg-transparent` is the less obvious one. With
                `bg-clip-text` the gradient *is* the element background and the
                glyphs are transparent, so a selection highlight paints over
                the gradient with nothing drawn on top: dragging across the
                line — or Ctrl+A — erased it into a blank lavender block.
                Suppressing the highlight here keeps the words on screen,
                which matters more than the highlight does. */}
            <span className="bg-gradient-to-br from-brand via-sky-600 to-cyan-600 bg-clip-text text-transparent selection:bg-transparent dark:via-sky-400 dark:to-cyan-300">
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
            {/* `--color-brand` is a mid-violet in light and a *light* violet in
                dark, so one foreground cannot serve both: white on the dark
                scheme's brand measures 2.61:1, which made the page's single
                conversion target its least readable text. Dark ink on it
                measures ~8:1. */}
            <Link
              href="/holds"
              className="rounded-lg bg-brand px-5 py-2.5 text-sm font-medium text-white transition hover:opacity-90 dark:text-[oklch(0.17_0.015_265)]"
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
          className="min-w-0 rounded-2xl border border-line bg-surface-raised/70 p-6 backdrop-blur-sm"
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
              /* Explicit foregrounds rather than `text-ok`/`text-bad`. At 12px
                 those tokens measure 3.6–4.4:1 on their own tinted
                 backgrounds, so the string announcing that the vault is broken
                 would have been the least readable text in the panel. The
                 shared tones in `ui.tsx` have the same shortfall; that is
                 pre-existing and left alone here rather than re-tuned across
                 every existing caller in a landing-page change. */
              <span
                className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium ${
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
            /* Wraps rather than scrolls, matching `ui.tsx` and `TxStatus.tsx`.
               A scroll container holding no focusable content is unreachable
               by keyboard in Firefox and Safari, so the tail of the address
               would have been unreadable there; wrapping sidesteps that and
               keeps the whole command copyable in one selection. */
            <pre className="mt-3 rounded-lg border border-line bg-surface p-3 font-mono text-[0.68rem] leading-relaxed break-all whitespace-pre-wrap text-ink-soft">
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

      {/* A literal light violet rather than `var(--color-brand)`, and dimmer.
          This pool's centre lands at roughly (17%, 2%) — directly under the
          badge and the opening lines — and in light mode the brand token is a
          *mid-dark* violet, so at its falloff `text-ink-soft` measured
          2.6–3.6:1 there against the 4.5:1 it needs. Fixing the lighting is
          better than promoting the copy to `text-ink`, which would flatten the
          hierarchy the soft tone exists to create. In dark the chosen value is
          within a hair of the brand token, so that scheme is unchanged. */}
      <div
        className="absolute -top-1/4 -left-[10%] size-[55%] rounded-full opacity-25 blur-[110px] dark:opacity-35"
        style={{background: "radial-gradient(circle, oklch(0.72 0.12 285) 0%, transparent 70%)"}}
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

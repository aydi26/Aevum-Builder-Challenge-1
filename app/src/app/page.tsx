"use client";

import Link from "next/link";
import type {CSSProperties} from "react";

import {CallToAction} from "@/components/landing/CallToAction";
import {Features} from "@/components/landing/Features";
import {HowItWorks} from "@/components/landing/HowItWorks";
import {LiveConsole} from "@/components/landing/LiveConsole";
import {ScrollStory} from "@/components/landing/ScrollStory";
import {Stats} from "@/components/landing/Stats";
import {Verify} from "@/components/landing/Verify";
import {Reveal, SPOTLIGHT, SpotlightField} from "@/components/motion";
import {Card, Note, Pill, SectionHeading} from "@/components/ui";

/**
 * The landing page.
 *
 * It opens on a scroll-driven story — the viewport pins, three lines draw
 * themselves across it, and five beats carry the argument — and then settles
 * into ordinary sections that back that argument with chain data. The order is
 * deliberate: the story makes a claim, and the very next thing on the page is
 * the vault answering `solvency()` for itself.
 *
 * Two departures from the usual shape for a page like this, both the same
 * substitution. `LiveConsole` is a real `eth_call` rather than an illustrative
 * mock-up, and the slot that normally holds a row of chain and library logos
 * is instead four links that can each contradict us. A reviewer with five
 * minutes should be able to *check* the page rather than be reassured by it.
 *
 * The two cards near the bottom are not marketing — the mandate is a safety
 * control and the prior-art note names the work this is built after. They
 * belong here precisely because a landing page is where a project is most
 * tempted to overclaim.
 */

/**
 * The second half of the page, on near-black.
 *
 * Re-pointed as custom properties rather than by editing a dozen components,
 * because every Tailwind utility in this app compiles to `var(--color-…)` —
 * verified in the built stylesheet — so moving the variable re-themes every
 * utility that reads it. The sections below are shared with `/holds` and
 * `/merchant`, where the neutral console palette is the right one; this keeps
 * them untouched and themes them from the outside.
 *
 * The yellow becomes the accent here, which is why it survives the handover:
 * the colour the story was painted in is the colour the proof is highlighted
 * in. The three status tones are the deliberate exception to a single accent —
 * `solvent` and `UNDER-COLLATERALISED` rendering identically would delete the
 * one distinction the panel exists to draw — so they stay distinct and are
 * lifted until they clear contrast on black.
 */
const DARK = {
  "--color-surface": "#0a0a0a",
  "--color-surface-raised": "#141414",
  "--color-ink": "#e8e0d4",
  "--color-ink-soft": "rgba(232, 224, 212, 0.58)",
  "--color-line": "rgba(232, 224, 212, 0.14)",
  "--color-brand": "#FFDE21",
  "--color-brand-soft": "rgba(255, 222, 33, 0.14)",
  "--color-ok": "oklch(0.78 0.16 150)",
  "--color-warn": "oklch(0.82 0.15 85)",
  "--color-bad": "oklch(0.7 0.19 25)",
} as CSSProperties;

export default function Home() {
  return (
    <div style={{background: "#0a0a0a"}}>
      <ScrollStory />

      {/* The handover.
          Two viewports tall and interpolated in oklab, because a straight sRGB
          ramp from this yellow to black dives through a muddy olive in its
          first third and then barely changes — perceptually it is not a fade,
          it is a lurch followed by a wait. oklab spaces the lightness evenly,
          and the extra viewport gives the eye time to accept it.

          The id is what `AppShell` measures. It reads this section's own box
          to derive how far through the ramp the top of the screen is, and
          paints the header and the page canvas with exactly that mix — so
          there is no moment where a bright bar sits on a darkened page. */}
      <section
        id="landing-dark-start"
        className="w-full"
        style={{
          height: "200vh",
          background: "linear-gradient(to bottom in oklab, #FFDE21 0%, #0a0a0a 100%)",
        }}
      >
        {/* Sticky, so the line stays centred for the whole ramp instead of
            flashing past in the middle of it.

            It fades in over the second half rather than tracking the
            background colour. Interpolating the type alongside the backdrop
            was the obvious move and the wrong one: both reach mid-tone at the
            same moment, so at 50% it was grey on olive at roughly 1:1 and
            could not be read at all. Emerging from the dark keeps it at full
            cream contrast for every frame it is actually visible. */}
        <div className="sticky top-0 flex h-screen items-center justify-center px-[clamp(1.5rem,6vw,6rem)]">
          <div
            className="max-w-[40rem] text-center"
            style={{
              color: "#e8e0d4",
              opacity: "clamp(0, calc((var(--landing-ramp, 0) - 0.45) / 0.3), 1)",
            }}
          >
            <p
              className="font-mono uppercase opacity-70"
              style={{fontSize: "clamp(0.62rem, 0.75vw, 0.74rem)", letterSpacing: "0.18em"}}
            >
              The proof
            </p>
            <h2
              className="mt-[1.1rem] font-semibold text-balance"
              style={{
                fontSize: "clamp(1.9rem, 4vw, 3.4rem)",
                lineHeight: 1.1,
                letterSpacing: "-0.03em",
              }}
            >
              Now stop reading and check it.
            </h2>
            <p
              className="mx-auto mt-[1.3rem] max-w-[32rem] opacity-65"
              style={{fontSize: "clamp(1rem, 1.3vw, 1.15rem)", lineHeight: 1.75}}
            >
              Everything below is read off the chain as this page loads, with no wallet and no
              funds.
            </p>
          </div>
        </div>
      </section>

      <div
        style={DARK}
        className="mx-auto w-full max-w-[90rem] space-y-[clamp(3rem,7vw,6rem)] bg-surface px-[clamp(1.25rem,6vw,6rem)] pt-[clamp(2.5rem,6vw,5rem)] pb-[clamp(3rem,8vw,7rem)] text-ink"
      >
        {/* `VaultOverview` and `NetworkStatus` used to sit here and have been
            removed rather than shortened. Both were duplicates: the overview
            repeated `solvency()`, the same `cast` command and the same two
            counters the console above already shows, and the network panel
            repeated the chain, the token and its decimals from `Stats`. Each
            still lives where it earns its space — the overview on `/holds`,
            the network panel on `/payer` and `/merchant`. Saying a thing twice
            on one page does not make it twice as true; it makes the page twice
            as long. */}
        <LiveConsole />
        <Stats />
        <Features />
        <HowItWorks />
        <Verify />

        <Reveal>
          <SpotlightField className="grid gap-[1.25rem] md:grid-cols-2">
            <Card className={`${SPOTLIGHT} p-[clamp(1.25rem,2.5vw,1.75rem)]`}>
              <SectionHeading aside={<Pill tone="warn">safety control</Pill>}>
                Who may capture a hold
              </SectionHeading>
              <p className="relative text-[0.9rem] leading-relaxed text-ink-soft">
                A merchant can delegate capture to an agent, bounded by a per-capture cap, a
                lifetime cap, a hard expiry and same-block revocation. The agent can only move money{" "}
                <span className="font-medium">from a hold its merchant owns, to that merchant</span>{" "}
                — so a leaked key is worth the remaining budget and nothing more, enforced by the
                vault rather than by the agent&apos;s own code.
              </p>
              <Note>
                <span className="relative mt-[0.75rem] block">
                  A deterministic worker, not a language model. Watch it in the{" "}
                  <Link className="underline decoration-dotted hover:opacity-70" href="/merchant">
                    merchant console
                  </Link>
                  .
                </span>
              </Note>
            </Card>

            <Card className={`${SPOTLIGHT} p-[clamp(1.25rem,2.5vw,1.75rem)]`}>
              <SectionHeading>Honest about the prior art</SectionHeading>
              <p className="relative text-[0.9rem] leading-relaxed text-ink-soft">
                The hold state machine is not novel — Base&apos;s Commerce Payments Protocol shipped
                an audited one in March 2025. Unclaimed here is the combination: partial capture on
                this chain, a permissionless release after expiry so funds cannot be stranded, a
                reusable MIT SDK, and every revert turned into plain English.
              </p>
              <Note>
                <span className="relative mt-[0.75rem] block">
                  Nothing is on any mainnet and nothing has been audited.
                </span>
              </Note>
            </Card>
          </SpotlightField>
        </Reveal>

        <CallToAction />
      </div>
    </div>
  );
}

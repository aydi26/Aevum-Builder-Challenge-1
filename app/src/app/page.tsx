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
import {NetworkStatus} from "@/components/NetworkStatus";
import {Card, Note, Pill, SectionHeading} from "@/components/ui";
import {VaultOverview} from "@/components/VaultOverview";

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

      {/* The handover, given a full viewport of its own.
          A hard edge between two flat colours reads as two pages stapled
          together; a screen-tall ramp reads as one page changing its mind. The
          marker id is what the header watches to know when to invert itself,
          so the bar is never yellow-on-black or black-on-yellow. */}
      <section
        id="landing-dark-start"
        className="flex h-screen w-full items-center justify-center px-[clamp(1.5rem,6vw,6rem)]"
        style={{background: "linear-gradient(to bottom, #FFDE21 0%, #0a0a0a 92%)"}}
      >
        <div className="max-w-[40rem] text-center">
          <p
            className="font-mono uppercase"
            style={{
              fontSize: "clamp(0.62rem, 0.75vw, 0.74rem)",
              letterSpacing: "0.18em",
              color: "rgba(232, 224, 212, 0.75)",
            }}
          >
            The proof
          </p>
          <h2
            className="mt-[1.1rem] font-semibold text-balance"
            style={{
              fontSize: "clamp(1.9rem, 4vw, 3.4rem)",
              lineHeight: 1.1,
              letterSpacing: "-0.03em",
              color: "#e8e0d4",
            }}
          >
            Now stop reading and check it.
          </h2>
          <p
            className="mx-auto mt-[1.3rem] max-w-[32rem]"
            style={{
              fontSize: "clamp(1rem, 1.3vw, 1.15rem)",
              lineHeight: 1.75,
              color: "rgba(232, 224, 212, 0.6)",
            }}
          >
            Everything below is read off the chain as this page loads, with no wallet and no funds.
            If any of it were false, this is where you would find out.
          </p>
        </div>
      </section>

      <div
        style={DARK}
        className="mx-auto w-full max-w-[90rem] space-y-[clamp(3rem,7vw,6rem)] bg-surface px-[clamp(1.25rem,6vw,6rem)] pt-[clamp(2.5rem,6vw,5rem)] pb-[clamp(3rem,8vw,7rem)] text-ink"
      >
        <LiveConsole />
        <Stats />
        <Features />
        <HowItWorks />
        <Verify />

        <Reveal as="section">
          <VaultOverview />
        </Reveal>

        <Reveal>
          <SpotlightField className="grid gap-[1.25rem] md:grid-cols-2">
            <Card className={`${SPOTLIGHT} p-[clamp(1.25rem,2.5vw,1.75rem)]`}>
              <SectionHeading aside={<Pill tone="warn">safety control</Pill>}>
                Who may capture a hold
              </SectionHeading>
              <p className="relative text-[0.9rem] leading-relaxed text-ink-soft">
                A merchant can delegate capture to an agent under an on-chain mandate: a cap on any
                single capture, a cumulative cap for the mandate&apos;s whole life, a hard expiry,
                and revocation that lands in the same block without the agent&apos;s cooperation.
                The agent can move money only{" "}
                <span className="font-medium">from a hold its merchant already owns</span>{" "}
                <span className="font-medium">to that merchant</span> — it cannot choose a
                destination, open a hold, void one or close one. So a leaked agent key is worth
                exactly the remaining budget, enforced by the vault rather than by the agent&apos;s
                own software.
              </p>
              <Note>
                <span className="relative mt-[0.75rem] block">
                  The agent in this project is a deterministic TypeScript worker, not a language
                  model. See it live in the{" "}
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
                The hold state machine is not novel in the wider ecosystem — Base&apos;s Commerce
                Payments Protocol shipped an audited one in March 2025. What is unclaimed here is
                the combination: authorize/capture/void with partial capture on this chain, a
                permissionless post-expiry release so funds can never be stranded, a reusable MIT
                SDK, and the whole revert surface turned into plain English before it reaches a
                user.
              </p>
              <Note>
                <span className="relative mt-[0.75rem] block">
                  Nothing is deployed to any mainnet and nothing has been audited. tUSD8 is a test
                  token with no value.
                </span>
              </Note>
            </Card>
          </SpotlightField>
        </Reveal>

        <CallToAction />

        <Reveal as="section">
          <NetworkStatus />
        </Reveal>

        {/* The disclaimer the shell footer used to carry. It belongs on the
            page that invites someone to act, not in a block of small print
            under every route. */}
        <p className="border-t border-line pt-[1.5rem] text-[0.75rem] leading-relaxed text-ink-soft">
          Testnet only. tUSD8 is a test token with no value and nothing here is a real payment. Gas
          is paid in tQDAY, a different balance from tUSD8 — an account can hold plenty of tUSD8 and
          still be unable to send a transaction. The faucet is in the header.
        </p>
      </div>
    </div>
  );
}

"use client";

import Link from "next/link";

import {CallToAction} from "@/components/landing/CallToAction";
import {Features} from "@/components/landing/Features";
import {LiveConsole} from "@/components/landing/LiveConsole";
import {HowItWorks} from "@/components/landing/HowItWorks";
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
export default function Home() {
  return (
    <div className="space-y-16 sm:space-y-24">
      <ScrollStory />
      <LiveConsole />
      <Stats />
      <Features />
      <HowItWorks />
      <Verify />

      <Reveal as="section">
        <VaultOverview />
      </Reveal>

      <Reveal>
        <SpotlightField className="grid gap-5 md:grid-cols-2">
          <Card className={`${SPOTLIGHT} p-6`}>
            <SectionHeading aside={<Pill tone="warn">safety control</Pill>}>
              Who may capture a hold
            </SectionHeading>
            <p className="relative text-sm leading-relaxed text-ink-soft">
              A merchant can delegate capture to an agent under an on-chain mandate: a cap on any
              single capture, a cumulative cap for the mandate&apos;s whole life, a hard expiry, and
              revocation that lands in the same block without the agent&apos;s cooperation. The
              agent can move money only{" "}
              <span className="font-medium">from a hold its merchant already owns</span>{" "}
              <span className="font-medium">to that merchant</span> — it cannot choose a
              destination, open a hold, void one or close one. So a leaked agent key is worth
              exactly the remaining budget, enforced by the vault rather than by the agent&apos;s
              own software.
            </p>
            <Note>
              <span className="relative mt-3 block">
                The agent in this project is a deterministic TypeScript worker, not a language
                model. See it live in the{" "}
                <Link className="underline decoration-dotted hover:text-brand" href="/merchant">
                  merchant console
                </Link>
                .
              </span>
            </Note>
          </Card>

          <Card className={`${SPOTLIGHT} p-6`}>
            <SectionHeading>Honest about the prior art</SectionHeading>
            <p className="relative text-sm leading-relaxed text-ink-soft">
              The hold state machine is not novel in the wider ecosystem — Base&apos;s Commerce
              Payments Protocol shipped an audited one in March 2025. What is unclaimed here is the
              combination: authorize/capture/void with partial capture on this chain, a
              permissionless post-expiry release so funds can never be stranded, a reusable MIT SDK,
              and the whole revert surface turned into plain English before it reaches a user.
            </p>
            <Note>
              <span className="relative mt-3 block">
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
    </div>
  );
}

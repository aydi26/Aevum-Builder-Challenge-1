"use client";

import {capturableAmount, HoldState, isExpired} from "@aevum/sdk";
import {useMemo} from "react";
import {useAccount} from "wagmi";

import {ConnectHint} from "@/components/AppShell";
import {HoldList} from "@/components/HoldList";
import {MandatePanel} from "@/components/MandatePanel";
import {MerchantHoldActions} from "@/components/MerchantHoldActions";
import {NetworkStatus} from "@/components/NetworkStatus";
import {Card, Money, Note, SectionHeading, Stat} from "@/components/ui";
import {useHolds} from "@/lib/queries";
import {useNowSeconds} from "@/lib/time";

/**
 * `/merchant` — the console for the side that gets paid.
 *
 * Partial capture, `captureAndClose` as the checkout action, one-click void,
 * and the mandate panel underneath. Nothing here is gated behind connecting a
 * wallet either: an unconnected visitor still sees the shape of the console and
 * can read every hold, with each control explaining what it would need.
 */
export default function MerchantPage() {
  const now = useNowSeconds();
  const {address, isConnected} = useAccount();
  const {data: holds, isLoading, error} = useHolds();

  const mine = useMemo(() => {
    if (!address) return undefined;
    const lower = address.toLowerCase();
    return (holds ?? []).filter((hold) => hold.merchant.toLowerCase() === lower);
  }, [holds, address]);

  const totals = useMemo(() => {
    const rows = mine ?? [];
    let capturable = 0n;
    let captured = 0n;
    let open = 0;
    let expiring = 0;
    for (const hold of rows) {
      captured += hold.captured;
      if (hold.state !== HoldState.Active) continue;
      open += 1;
      if (isExpired(hold, now)) {
        expiring += 1;
      } else {
        capturable += capturableAmount(hold);
      }
    }
    return {capturable, captured, open, expiring};
  }, [mine, now]);

  return (
    <div className="space-y-8">
      <header>
        <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">Merchant</h1>
        <p className="mt-2 max-w-2xl text-sm leading-relaxed text-ink-soft">
          Capture what you are actually owed, not what you optimistically reserved. Take part of a
          hold and leave the rest held, settle the final amount and return the remainder in the same
          transaction, or release the whole thing in one click — and delegate capture to an agent
          under caps you can revoke in a block.
        </p>
      </header>

      {!isConnected ? (
        <ConnectHint>Connect the merchant&apos;s wallet to capture, void or mandate.</ConnectHint>
      ) : null}

      <NetworkStatus />

      <Card className="p-5 sm:p-6">
        <SectionHeading>Your position</SectionHeading>
        <dl className="grid grid-cols-2 gap-x-6 gap-y-5 sm:grid-cols-4">
          <Stat label="open holds" hint="Active, in favour of you">
            <span className="text-base">{mine === undefined ? "—" : totals.open}</span>
          </Stat>
          <Stat label="capturable now" align="right" hint="Active and inside expiry">
            {mine === undefined ? "—" : <Money units={totals.capturable} tone="strong" />}
          </Stat>
          <Stat label="already captured" align="right" hint="across every hold you hold">
            {mine === undefined ? "—" : <Money units={totals.captured} />}
          </Stat>
          <Stat
            label="past expiry"
            align="right"
            hint={totals.expiring > 0 ? "no longer capturable — only returnable" : undefined}
          >
            <span className={`text-base ${totals.expiring > 0 ? "text-warn" : ""}`}>
              {mine === undefined ? "—" : totals.expiring}
            </span>
          </Stat>
        </dl>
      </Card>

      <section>
        <SectionHeading>Holds you can settle</SectionHeading>
        {!isConnected ? (
          <Card className="p-5">
            <Note>
              Connect a wallet and this list filters to the holds where you are the merchant. Every
              hold on the vault, in every state, is on the{" "}
              <span className="font-mono">/holds</span> page without one.
            </Note>
          </Card>
        ) : (
          <HoldList
            holds={mine}
            now={now}
            isLoading={isLoading}
            error={error}
            role="merchant"
            defaultFilter="open"
            renderActions={(hold) => <MerchantHoldActions hold={hold} now={now} />}
            emptyTitle="No holds name you as the merchant"
            emptyBody="A payer has to open one in your favour before there is anything to capture."
          />
        )}
        <Note>
          <span className="mt-4 block max-w-prose">
            A capture has to happen <span className="font-medium">strictly before</span> the
            expiry — at or after it, the vault refuses and the only reachable outcome is the money
            returning to the payer. <span className="font-mono">void</span> stays available either
            side of the expiry, because its destination is the payer in both cases.
          </span>
        </Note>
      </section>

      <MandatePanel />
    </div>
  );
}

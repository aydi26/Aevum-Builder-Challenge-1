"use client";

import {capturableAmount, HoldState, isExpired} from "@aevum/sdk";
import {useMemo} from "react";
import {useAccount} from "wagmi";

import {ConnectHint} from "@/components/AppShell";
import {AuthorizeForm} from "@/components/AuthorizeForm";
import {HoldList} from "@/components/HoldList";
import {NetworkStatus} from "@/components/NetworkStatus";
import {PayerHoldActions} from "@/components/PayerHoldActions";
import {Card, Money, Note, SectionHeading} from "@/components/ui";
import {useHolds} from "@/lib/queries";
import {useNowSeconds} from "@/lib/time";

/**
 * `/payer` — what is held, by whom, until when.
 *
 * Connecting a wallet filters the list to that payer's holds; it does not
 * unlock the page. The expired-holds section below is deliberately *not*
 * filtered, because `reclaim` is permissionless: anyone can return an expired
 * hold's remainder to its recorded payer, and a UI that hid that would be
 * hiding the property that makes the escrow safe to use.
 */
export default function PayerPage() {
  const now = useNowSeconds();
  const {address, isConnected} = useAccount();
  const {data: holds, isLoading, error} = useHolds();

  const mine = useMemo(() => {
    if (!address) return undefined;
    const lower = address.toLowerCase();
    return (holds ?? []).filter((hold) => hold.payer.toLowerCase() === lower);
  }, [holds, address]);

  const reclaimable = useMemo(
    () =>
      (holds ?? []).filter((hold) => hold.state === HoldState.Active && isExpired(hold, now)),
    [holds, now],
  );

  const escrowed = useMemo(
    () => (mine ?? []).reduce((sum, hold) => sum + capturableAmount(hold), 0n),
    [mine],
  );

  return (
    <div className="space-y-8">
      <header>
        <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">Payer</h1>
        <p className="mt-2 max-w-2xl text-sm leading-relaxed text-ink-soft">
          Escrow tUSD8 against a merchant under a mandatory expiry. The merchant can capture part or
          all of it before that expiry and nothing else; everything un-captured comes back to you on
          void, on the capture that closes the hold, or at expiry.
        </p>
      </header>

      {!isConnected ? <ConnectHint>Connect a wallet to open a hold or see your own.</ConnectHint> : null}

      <NetworkStatus />

      <AuthorizeForm />

      <section>
        <SectionHeading
          aside={
            mine !== undefined ? (
              <span className="text-xs text-ink-soft">
                {mine.length} hold{mine.length === 1 ? "" : "s"} ·{" "}
                <Money units={escrowed} /> still escrowed for you
              </span>
            ) : null
          }
        >
          Your holds
        </SectionHeading>

        {!isConnected ? (
          <Card className="p-5">
            <Note>
              Connect a wallet and this list filters to the holds where you are the payer. Until
              then, every hold on the vault is on the <span className="font-mono">/holds</span> page.
            </Note>
          </Card>
        ) : (
          <HoldList
            holds={mine}
            now={now}
            isLoading={isLoading}
            error={error}
            role="payer"
            renderActions={(hold) => <PayerHoldActions hold={hold} now={now} />}
            emptyTitle="You have no holds on this vault"
            emptyBody="Open one above and it will appear here with its live state."
          />
        )}
      </section>

      <section>
        <SectionHeading
          aside={
            <span className="text-xs text-ink-soft">
              {reclaimable.length} expired ·{" "}
              <Money units={reclaimable.reduce((sum, h) => sum + capturableAmount(h), 0n)} /> waiting
            </span>
          }
        >
          Expired holds · anyone can return these
        </SectionHeading>

        <Note>
          <span className="mb-4 block max-w-prose">
            <span className="font-mono">reclaim</span> is permissionless by design. The remainder
            can only ever go to the hold&apos;s recorded payer, so a stranger who calls it gains
            nothing but the gas bill — and that is exactly what lets a keeper unwind expired holds
            on everyone&apos;s behalf instead of a payer who lost their key being frozen until the
            merchant feels like voiding. If the list below is empty, nothing on this vault has passed
            its expiry while still holding funds.
          </span>
        </Note>

        <HoldList
          holds={reclaimable}
          now={now}
          isLoading={isLoading}
          error={error}
          role={address ? "payer" : undefined}
          renderActions={(hold) => <PayerHoldActions hold={hold} now={now} />}
          defaultFilter="all"
          emptyTitle="No expired holds right now"
          emptyBody={
            <>
              Every Active hold on the vault is still inside its expiry. The hold that already took
              this path shows up as a <span className="font-mono">HoldReclaimed</span> log in the
              activity feed on the <span className="font-mono">/holds</span> page — note that the
              account which paid that gas is neither the payer nor the merchant.
            </>
          }
        />
      </section>
    </div>
  );
}

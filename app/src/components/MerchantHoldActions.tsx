"use client";

import {
  AEVUM_CHAIN_ID,
  canCapture,
  canCaptureAndClose,
  canVoid,
  capturableAmount,
  formatTusd8,
  labelTusd8,
  type FiduciaCheck,
} from "@aevum/sdk";
import {useState} from "react";
import {useAccount, useChainId} from "wagmi";

import type {IdentifiedHold} from "@/lib/queries";
import {useTxFlow} from "@/lib/useTxFlow";

import {ActionButton, allow, deny, firstProblem} from "./ActionButton";
import {AmountField, parseAmount} from "./fields";
import {TxStatus} from "./TxStatus";
import {Note} from "./ui";

/**
 * The three things a merchant does to a hold.
 *
 * - **capture** — take part of it and leave the rest held. The field is
 *   validated against `remaining` client-side, so `CaptureExceedsRemaining` is
 *   unreachable from this form.
 * - **captureAndClose** — the checkout action. Takes the final amount and hands
 *   the remainder back in the same transaction, so a payer is whole again
 *   immediately rather than waiting for an expiry.
 * - **void** — release the whole thing, one click, allowed before and after
 *   expiry because the destination is the payer either way.
 *
 * Every button's enabled state comes from the SDK's `can*` predicates, which
 * mirror the contract's check order, and every disabled one prints the reason
 * the contract itself would have given.
 */
export function MerchantHoldActions({hold, now}: {hold: IdentifiedHold; now: bigint}) {
  const {address, isConnected} = useAccount();
  const chainId = useChainId();
  const flow = useTxFlow();
  const [amountText, setAmountText] = useState("");

  const parsed = parseAmount(amountText);
  const amount = parsed.units;
  const remaining = capturableAmount(hold);

  const wallet: FiduciaCheck = !isConnected
    ? deny("Connect the merchant's wallet to settle this hold.")
    : chainId !== AEVUM_CHAIN_ID
      ? deny(`Switch your wallet to Aevum Testnet (chain ${AEVUM_CHAIN_ID}) first.`)
      : allow;

  const amountCheck: FiduciaCheck =
    amountText.trim() === ""
      ? deny("Enter the amount to capture.")
      : parsed.error !== undefined
        ? deny(parsed.error)
        : allow;

  // The merchant is the caller on these paths, so no mandate is involved; the
  // predicates take `undefined` and never consult one.
  const captureRule: FiduciaCheck = address
    ? canCapture(hold, address, undefined, now, amount)
    : deny("Connect a wallet to capture.");
  const closeRule: FiduciaCheck = address
    ? canCaptureAndClose(hold, address, undefined, now, amount)
    : deny("Connect a wallet to settle.");
  const voidRule: FiduciaCheck = address
    ? canVoid(hold, address)
    : deny("Connect a wallet to void this hold.");

  return (
    <div className="space-y-3">
      <div className="grid gap-3 sm:grid-cols-[minmax(0,15rem)_1fr] sm:items-start">
        <AmountField
          label="Capture amount"
          value={amountText}
          onChange={setAmountText}
          max={remaining > 0n ? remaining : undefined}
          maxLabel="remaining"
          disabled={flow.busy}
        />

        <div className="flex flex-wrap gap-3 sm:pt-6">
          <ActionButton
            variant="primary"
            size="sm"
            busy={flow.busy}
            busyLabel="Working…"
            showReason={false}
            check={firstProblem(wallet, amountCheck, captureRule)}
            onClick={() => {
              if (amount !== undefined) void flow.run({kind: "capture", id: hold.id, amount});
            }}
          >
            Capture {amount !== undefined ? formatTusd8(amount) : ""}
          </ActionButton>

          <ActionButton
            variant="secondary"
            size="sm"
            busy={flow.busy}
            busyLabel="Working…"
            showReason={false}
            check={firstProblem(wallet, amountCheck, closeRule)}
            onClick={() => {
              if (amount !== undefined) {
                void flow.run({kind: "captureAndClose", id: hold.id, amount});
              }
            }}
          >
            Capture &amp; close
          </ActionButton>

          <ActionButton
            variant="danger"
            size="sm"
            busy={flow.busy}
            busyLabel="Working…"
            showReason={false}
            check={firstProblem(wallet, voidRule)}
            onClick={() => void flow.run({kind: "void", id: hold.id})}
          >
            Void {remaining > 0n ? labelTusd8(remaining) : ""}
          </ActionButton>
        </div>
      </div>

      {/*
        Two reason lines, not five. `canVoid` checks exactly the facts all three
        buttons share — connected, Active, caller is the merchant — so that is
        the row-level sentence. Only once those pass does the amount matter, and
        then `canCapture` carries the expiry and remaining-balance rules.
      */}
      <Reason check={firstProblem(wallet, voidRule)} />
      {wallet.ok && voidRule.ok ? <Reason check={firstProblem(amountCheck, captureRule)} /> : null}

      {captureRule.ok && amount !== undefined && amount < remaining ? (
        <Note>
          Capturing {labelTusd8(amount)} leaves {labelTusd8(remaining - amount)} held and the hold
          Active. Use <span className="font-medium">Capture &amp; close</span> instead to take that
          amount and return the rest to the payer in the same transaction.
        </Note>
      ) : null}

      <TxStatus flow={flow} />
    </div>
  );
}

/**
 * One reason line for the whole button row.
 *
 * Three buttons each printing their own sentence would be three paragraphs
 * saying the same thing on a closed hold, so the row shares the first problem
 * that applies to all of them.
 */
function Reason({check}: {check: FiduciaCheck}) {
  if (check.ok) return null;
  return <Note tone="warn">{check.reason}</Note>;
}

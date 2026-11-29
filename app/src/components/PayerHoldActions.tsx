"use client";

import {
  AEVUM_CHAIN_ID,
  canIncreaseAuthorization,
  canReclaim,
  capturableAmount,
  labelTusd8,
  shortenHex,
  type FiduciaCheck,
} from "@aevum/sdk";
import {useState} from "react";
import {useAccount, useChainId} from "wagmi";

import type {IdentifiedHold} from "@/lib/queries";
import {useSpendableFunds} from "@/lib/queries";
import {useTxFlow} from "@/lib/useTxFlow";

import {ActionButton, allow, deny, firstProblem} from "./ActionButton";
import {AmountField, parseAmount} from "./fields";
import {TxStatus} from "./TxStatus";
import {Note} from "./ui";

/**
 * What a payer can still do to a hold: top it up, or take it back after expiry.
 *
 * `reclaim` is rendered for **every** expired hold, not only the connected
 * account's. That is not a loose permission check — it is the contract's design
 * and the point worth making: the funds can only ever go to the recorded payer,
 * so a stranger who calls `reclaim` gains nothing but the gas bill. A UI that
 * hides the button for other people's holds is quietly arguing that the escrow
 * needs a trusted operator, which is the opposite of true.
 */
export function PayerHoldActions({hold, now}: {hold: IdentifiedHold; now: bigint}) {
  const {address, isConnected} = useAccount();
  const chainId = useChainId();
  const {data: funds} = useSpendableFunds(address);
  const flow = useTxFlow();
  const [topUpOpen, setTopUpOpen] = useState(false);
  const [extraText, setExtraText] = useState("");

  const parsed = parseAmount(extraText);
  const extra = parsed.units;
  const isPayer = Boolean(address) && address!.toLowerCase() === hold.payer.toLowerCase();

  const wallet: FiduciaCheck = !isConnected
    ? deny("Connect a wallet to sign this.")
    : chainId !== AEVUM_CHAIN_ID
      ? deny(`Switch your wallet to Aevum Testnet (chain ${AEVUM_CHAIN_ID}) first.`)
      : allow;

  /* ── top-up ─────────────────────────────────────────────────────────────── */

  const increaseRule: FiduciaCheck = address
    ? canIncreaseAuthorization(hold, address, now, extra)
    : deny("Connect the payer's wallet to add to this hold.");

  const fundsCheck: FiduciaCheck =
    extra === undefined
      ? allow
      : funds === undefined
        ? allow
        : funds.balance < extra
          ? deny(
              `Your tUSD8 balance is ${labelTusd8(funds.balance)}, less than the ${labelTusd8(
                extra,
              )} you are adding.`,
            )
          : funds.allowance < extra
            ? deny(
                `The vault is approved for ${labelTusd8(funds.allowance)} of your tUSD8. A top-up ` +
                  `pulls tokens exactly like authorize does, so approve at least ${labelTusd8(
                    extra,
                  )} first.`,
              )
            : allow;

  const amountCheck: FiduciaCheck =
    extraText.trim() === ""
      ? deny("Enter how much to add.")
      : parsed.error !== undefined
        ? deny(parsed.error)
        : allow;

  /* ── reclaim ────────────────────────────────────────────────────────────── */

  const reclaimRule = canReclaim(hold, now);
  const reclaimReady = firstProblem(wallet, reclaimRule);
  const remaining = capturableAmount(hold);

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-start gap-3">
        {increaseRule.ok ? (
          <button
            type="button"
            className="rounded-lg border border-line bg-surface-raised px-3 py-1.5 text-xs font-medium hover:border-ink-soft"
            onClick={() => setTopUpOpen((open) => !open)}
            disabled={flow.busy}
          >
            {topUpOpen ? "Cancel top-up" : "Add to this hold"}
          </button>
        ) : null}

        <ActionButton
          variant={reclaimRule.ok ? "primary" : "secondary"}
          size="sm"
          busy={flow.busy}
          busyLabel="Working…"
          check={reclaimReady}
          onClick={() => void flow.run({kind: "reclaim", id: hold.id})}
        >
          Reclaim {remaining > 0n ? labelTusd8(remaining) : ""} for the payer
        </ActionButton>
      </div>

      {reclaimRule.ok && !isPayer ? (
        <Note>
          This is not your hold — {shortenHex(hold.payer)} is the payer, and the vault will send the
          remainder there whoever submits the transaction. You would be paying the gas to unwind
          someone else&apos;s expired hold, which is exactly what makes a keeper possible.
        </Note>
      ) : null}

      {topUpOpen ? (
        <div className="space-y-3 rounded-xl border border-line bg-surface p-4">
          <AmountField
            label="Add to the authorization"
            value={extraText}
            onChange={setExtraText}
            max={funds?.balance}
            maxLabel="balance"
            disabled={flow.busy}
            hint="The hotel adding a night: the hold grows rather than a second one being opened, so the merchant keeps one id to settle."
          />
          <ActionButton
            busy={flow.busy}
            busyLabel="Working…"
            check={firstProblem(wallet, amountCheck, increaseRule, fundsCheck)}
            onClick={() => {
              if (extra !== undefined) {
                void flow.run({kind: "increaseAuthorization", id: hold.id, extra});
              }
            }}
          >
            Add to hold #{hold.id.toString()}
          </ActionButton>
        </div>
      ) : null}

      <TxStatus flow={flow} />
    </div>
  );
}

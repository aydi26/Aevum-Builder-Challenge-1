"use client";

import {
  AEVUM_CHAIN_ID,
  AEVUM_FAUCET_URL,
  formatTusd8,
  labelTusd8,
  TUSD8,
  type FiduciaCheck,
} from "@aevum/sdk";
import {useState} from "react";
import {formatEther} from "viem";
import {useAccount, useBalance, useChainId} from "wagmi";

import {holdDurationCeiling, useSpendableFunds, useVaultOverview} from "@/lib/queries";
import {useTxFlow} from "@/lib/useTxFlow";
import {VAULT_ADDRESS} from "@/lib/contracts";

import {ActionButton, allow, deny, firstProblem} from "./ActionButton";
import {AddressField, AmountField, ExpiryField, parseAddress, parseAmount} from "./fields";
import {TxStatus} from "./TxStatus";
import {Card, Money, Note, Pill, SectionHeading, Stat} from "./ui";

/**
 * `authorize` — escrow tUSD8 and open a hold, in two explicit, labelled steps.
 *
 * ## Why the approval is its own visible step
 *
 * `authorize` escrows the tokens, so the vault needs an allowance first — and
 * an approval is emphatically *not* a hold, which is the whole reason this
 * product escrows instead of trusting one.
 *
 * Probed against the live contracts rather than assumed: a short allowance
 * reverts with tUSD8's own require string, `"ERC20: transfer amount exceeds
 * allowance"`, which OZ v5's `SafeERC20` bubbles intact. So the error is
 * readable after the fact. What it is not is *specific*: tUSD8 checks the
 * allowance **before** the balance, so a payer who is both under-approved and
 * under-funded is told the allowance is at fault, approves, and fails again on
 * the balance. The chain will never name the shortfall or distinguish the two.
 *
 * So both numbers are read here — `allowance(payer, vault)` and
 * `balanceOf(payer)` — and the button is blocked with the figure that is
 * actually short. That is only possible client-side, which is why the approval
 * is rendered as a labelled step 1 rather than hidden inside one click.
 */
export function AuthorizeForm() {
  const {address, isConnected} = useAccount();
  const chainId = useChainId();
  const {data: overview} = useVaultOverview();
  const {data: funds} = useSpendableFunds(address);
  const {data: gas} = useBalance({address, query: {enabled: Boolean(address)}});
  const flow = useTxFlow();

  const [merchantText, setMerchantText] = useState("");
  const [amountText, setAmountText] = useState("");
  const [expiry, setExpiry] = useState<bigint | undefined>(undefined);
  const [expiryError, setExpiryError] = useState<string | undefined>(undefined);

  const merchant = parseAddress(merchantText);
  const parsedAmount = parseAmount(amountText);
  const amount = parsedAmount.units;

  const allowance = funds?.allowance;
  const balance = funds?.balance;
  const needsApproval = amount !== undefined && allowance !== undefined && allowance < amount;

  /* ── preconditions, in the order a user hits them ───────────────────────── */

  const wallet: FiduciaCheck = !isConnected
    ? deny("Connect a wallet to open a hold. Reading this page never needed one.")
    : chainId !== AEVUM_CHAIN_ID
      ? deny(`Switch your wallet to Aevum Testnet (chain ${AEVUM_CHAIN_ID}) before signing.`)
      : VAULT_ADDRESS === null
        ? deny("No vault address is configured, so there is nothing to escrow into.")
        : allow;

  const gasCheck: FiduciaCheck =
    gas !== undefined && gas.value === 0n
      ? deny(
          `This account holds no tQDAY, so it cannot pay for any transaction — that is a separate ` +
            `balance from tUSD8. Claim some at ${AEVUM_FAUCET_URL}.`,
        )
      : allow;

  const merchantCheck: FiduciaCheck =
    merchantText.trim() === ""
      ? deny("Enter the merchant's address — the only account that will be able to capture.")
      : merchant === undefined
        ? deny("That merchant address is not a valid 20-byte address.")
        : address && merchant.toLowerCase() === address.toLowerCase()
          ? deny(
              "You cannot open a hold in your own favour; the vault rejects it with MerchantIsPayer. " +
                "Use a second account for the merchant side.",
            )
          : allow;

  const amountCheck: FiduciaCheck =
    amountText.trim() === ""
      ? deny("Enter the amount to escrow.")
      : parsedAmount.error !== undefined
        ? deny(parsedAmount.error)
        : amount !== undefined && balance !== undefined && balance < amount
          ? deny(
              `Your tUSD8 balance is ${labelTusd8(balance)}, which is less than ${labelTusd8(
                amount,
              )}. Claim test tUSD8 with the /faucet command in the QDay Discord.`,
            )
          : allow;

  const expiryCheck: FiduciaCheck =
    expiryError !== undefined
      ? deny(expiryError)
      : expiry === undefined
        ? deny("Pick an expiry. Fiducia has no open-ended hold — that is the point of it.")
        : allow;

  const approvalCheck: FiduciaCheck =
    needsApproval && amount !== undefined && allowance !== undefined
      ? deny(
          `The vault is approved for ${labelTusd8(allowance)} of your tUSD8, which is ` +
            `${labelTusd8(amount - allowance)} short of ${labelTusd8(amount)}. Approve it in ` +
            `step 1 first — tUSD8 checks the allowance before the balance, so without this the ` +
            `transaction fails on the approval and never tells you how much was missing.`,
        )
      : allow;

  const approveReady = firstProblem(wallet, gasCheck, amountCheck);
  const authorizeReady = firstProblem(
    wallet,
    gasCheck,
    merchantCheck,
    amountCheck,
    expiryCheck,
    approvalCheck,
  );

  const ceiling = holdDurationCeiling(overview);

  return (
    <Card className="p-5 sm:p-6">
      <SectionHeading aside={<Pill tone="brand">payer</Pill>}>Open a hold</SectionHeading>

      <div className="grid gap-5 lg:grid-cols-2 lg:gap-8">
        <div className="space-y-4">
          <AddressField
            label="Merchant"
            value={merchantText}
            onChange={setMerchantText}
            disabled={flow.busy}
            hint="The only account that will be able to capture, and the only destination a capture can pay."
          />

          <AmountField
            label="Amount to escrow"
            value={amountText}
            onChange={setAmountText}
            max={balance}
            maxLabel="balance"
            disabled={flow.busy}
            hint={
              amount !== undefined ? (
                <>
                  {labelTusd8(amount)} leaves your wallet now and sits in the vault until it is
                  captured, voided or expires.
                </>
              ) : (
                <>
                  tUSD8 has {TUSD8.decimals} decimals, not 18 — amounts here are ordinary money, so
                  12.50 means twelve and a half dollars.
                </>
              )
            }
          />

          <ExpiryField
            value={expiry}
            ceilingSeconds={ceiling}
            disabled={flow.busy}
            onChange={(choice) => {
              setExpiry(choice.expiry);
              setExpiryError(choice.error);
            }}
          />
        </div>

        <div className="space-y-4">
          <dl className="grid grid-cols-2 gap-4 rounded-xl border border-line bg-surface p-4">
            <Stat label="your tUSD8">
              {balance !== undefined ? <Money units={balance} /> : "—"}
            </Stat>
            <Stat label="tQDAY for gas" align="right" hint="a separate balance">
              {gas !== undefined ? (
                <span className="tabular">{Number(formatEther(gas.value)).toFixed(4)}</span>
              ) : (
                "—"
              )}
            </Stat>
            <Stat label="vault allowance" hint="allowance(you, vault)">
              {allowance !== undefined ? (
                <Money units={allowance} tone={allowance === 0n ? "muted" : "default"} />
              ) : (
                "—"
              )}
            </Stat>
            <Stat label="approval needed" align="right">
              {amount === undefined || allowance === undefined ? (
                "—"
              ) : needsApproval ? (
                <Money units={amount - allowance} />
              ) : (
                <span className="text-ok">none</span>
              )}
            </Stat>
          </dl>

          {/* ── step 1 ────────────────────────────────────────────────── */}
          <div className="rounded-xl border border-line p-4">
            <div className="flex items-center justify-between gap-3">
              <p className="text-sm font-medium">
                <span className="text-ink-soft">Step 1 ·</span> Approve the vault
              </p>
              {needsApproval ? (
                <Pill tone="warn">required</Pill>
              ) : amount !== undefined ? (
                <Pill tone="ok" dot>
                  done
                </Pill>
              ) : null}
            </div>
            <Note>
              <span className="mt-1.5 block">
                An ERC-20 approval on tUSD8 itself, for exactly{" "}
                {amount !== undefined ? labelTusd8(amount) : "the amount above"} — not an unlimited
                one. It lets the vault pull the tokens once. Note what it does{" "}
                <span className="font-medium">not</span> do: an allowance never stops you spending
                the same balance somewhere else a second later, which is precisely why step 2
                escrows rather than trusting this.
              </span>
            </Note>
            <ActionButton
              className="mt-3"
              variant="secondary"
              size="sm"
              busy={flow.busy}
              busyLabel="Working…"
              check={firstProblem(
                approveReady,
                needsApproval ? allow : deny("The vault already has a large enough allowance."),
              )}
              onClick={() => {
                if (amount !== undefined) void flow.run({kind: "approve", amount});
              }}
            >
              Approve {amount !== undefined ? formatTusd8(amount) : ""} tUSD8
            </ActionButton>
          </div>

          {/* ── step 2 ────────────────────────────────────────────────── */}
          <div className="rounded-xl border border-line p-4">
            <p className="text-sm font-medium">
              <span className="text-ink-soft">Step 2 ·</span> Authorize the hold
            </p>
            <Note>
              <span className="mt-1.5 block">
                Escrows the tokens in the vault and opens an Active hold. Everything un-captured
                comes back to you on void, on the capture that closes it, or at expiry.
              </span>
            </Note>
            <ActionButton
              className="mt-3"
              busy={flow.busy}
              busyLabel="Working…"
              check={authorizeReady}
              onClick={() => {
                if (merchant !== undefined && amount !== undefined && expiry !== undefined) {
                  void flow.run({kind: "authorize", merchant, amount, expiry});
                }
              }}
            >
              Authorize {amount !== undefined ? formatTusd8(amount) : ""} tUSD8
            </ActionButton>
          </div>

          <TxStatus flow={flow} />
        </div>
      </div>
    </Card>
  );
}

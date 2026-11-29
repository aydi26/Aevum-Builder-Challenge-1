"use client";

import {
  AEVUM_CHAIN_ID,
  formatExpiry,
  labelTusd8,
  type FiduciaCheck,
  type Mandate,
} from "@aevum/sdk";
import {useMemo, useState} from "react";
import type {Address} from "viem";
import {useAccount, useChainId} from "wagmi";

import {holdDurationCeiling, useMandateView, useVaultOverview} from "@/lib/queries";
import {formatRelative, isoFromUnix, useNowSeconds} from "@/lib/time";
import {useFiduciaActivity} from "@/lib/useFiduciaActivity";
import {useTxFlow} from "@/lib/useTxFlow";

import {ActionButton, allow, deny, firstProblem} from "./ActionButton";
import {AddressField, AmountField, ExpiryField, parseAddress, parseAmount} from "./fields";
import {TxStatus} from "./TxStatus";
import {AddressLink, Card, CaptureBar, Money, Note, Pill, SectionHeading, Stat, type PillTone} from "./ui";

/**
 * Agent mandates — the safety control, and the reason this product is more than
 * an escrow.
 *
 * A mandate lets an agent move money **from a hold its merchant already owns**
 * **to that merchant**, and nothing else. It cannot choose a destination, open
 * a hold, void one, close one, or touch another merchant's holds. So the blast
 * radius of a leaked agent key is exactly `totalCap - spent`, enforced on
 * chain rather than in the agent's own software — which is why those three
 * numbers are the headline of every row here, and why the kill switch is styled
 * as one.
 *
 * `@aevum/sdk` ships `can*` previews for the hold operations but none for
 * `grantMandate` / `revokeMandate`, so the checks below mirror the contract's
 * order by hand: `ZeroAddress`, `AgentIsMerchant`, `InvalidMandateCaps`, then
 * the expiry bounds.
 */
export function MandatePanel() {
  const {address, isConnected} = useAccount();
  const chainId = useChainId();
  const {data: overview} = useVaultOverview();

  return (
    <Card className="p-5 sm:p-6">
      <SectionHeading aside={<Pill tone="warn">safety control</Pill>}>Agent mandates</SectionHeading>

      <Note>
        <span className="mb-5 block max-w-prose">
          A mandate is a scoped, expiring, instantly revocable delegation of capture authority. Four
          limits, all enforced by the vault: a cap on any single capture, a cumulative cap for the
          mandate&apos;s whole life, a hard expiry, and revocation that takes effect in the same
          block with no cooperation from the agent. Re-granting a mandate overwrites it and{" "}
          <span className="font-medium">resets spent to zero</span>, so raising a cap also refills
          the budget.
        </span>
      </Note>

      <KnownAgents merchant={address} />

      <div className="mt-6 border-t border-line pt-5">
        <GrantMandateForm
          merchant={address}
          connected={isConnected}
          onChain={chainId === AEVUM_CHAIN_ID}
          ceilingSeconds={holdDurationCeiling(overview)}
        />
      </div>
    </Card>
  );
}

/**
 * Every agent this merchant has ever granted, discovered from `MandateGranted`
 * logs and then read live from `getMandate`.
 *
 * The logs are only an index — a revoked mandate still has a `MandateGranted`
 * in the past, and the current truth is in the mapping. Without this list a
 * revoked agent is invisible unless you already know its address, which is the
 * one thing a merchant reviewing an incident does not.
 */
function KnownAgents({merchant}: {merchant: Address | undefined}) {
  const {events, loading} = useFiduciaActivity(100);

  const agents = useMemo(() => {
    if (!merchant) return [];
    const lower = merchant.toLowerCase();
    const seen = new Set<string>();
    const out: Address[] = [];
    for (const event of events) {
      if (event.name !== "MandateGranted" && event.name !== "MandateRevoked") continue;
      if (event.merchant.toLowerCase() !== lower) continue;
      const key = event.agent.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(event.agent);
    }
    return out;
  }, [events, merchant]);

  if (!merchant) {
    return (
      <Note>
        Connect the merchant&apos;s wallet to see the agents it has mandated and their live budgets.
      </Note>
    );
  }

  if (agents.length === 0) {
    return (
      <Note>
        {loading
          ? "Looking for MandateGranted logs for this account…"
          : "No mandates found for this account in the log windows read. Grant one below, or paste an agent address into the form to read its mandate directly."}
      </Note>
    );
  }

  return (
    <ul className="space-y-3">
      {agents.map((agent) => (
        <MandateRow key={agent} merchant={merchant} agent={agent} />
      ))}
    </ul>
  );
}

function describeMandate(
  mandate: Mandate,
  now: bigint,
): {tone: PillTone; label: string; note: string} {
  if (mandate.expiry === 0n) {
    return {
      tone: "neutral",
      label: "never granted",
      note: "This pair has no mandate at all. The agent cannot capture anything.",
    };
  }
  if (mandate.revoked) {
    return {
      tone: "bad",
      label: "revoked",
      note:
        "The kill switch was thrown. Revocation is permanent — a fresh mandate has to be granted " +
        "for this agent to capture again.",
    };
  }
  if (now >= mandate.expiry) {
    return {
      tone: "warn",
      label: "expired",
      note: "Past its hard expiry, so the agent can no longer capture even though it was never revoked.",
    };
  }
  if (mandate.spent >= mandate.totalCap) {
    return {
      tone: "warn",
      label: "budget spent",
      note: "The cumulative cap is exhausted. The agent is finished whether or not anyone revokes it.",
    };
  }
  return {
    tone: "ok",
    label: "active",
    note: "The agent may capture on this merchant's holds, inside the caps below.",
  };
}

export function MandateRow({merchant, agent}: {merchant: Address; agent: Address}) {
  const {address} = useAccount();
  const chainId = useChainId();
  const {data, isLoading} = useMandateView(merchant, agent);
  const flow = useTxFlow();
  // 15s is plenty: nothing on this row changes second to second, and a mandate
  // row re-rendering once a second next to seven hold cards is wasted work.
  const now = useNowSeconds(15_000);

  const isMerchant = Boolean(address) && address!.toLowerCase() === merchant.toLowerCase();

  const revokeCheck: FiduciaCheck = !address
    ? deny("Connect the merchant's wallet to revoke.")
    : chainId !== AEVUM_CHAIN_ID
      ? deny(`Switch your wallet to Aevum Testnet (chain ${AEVUM_CHAIN_ID}) first.`)
      : !isMerchant
        ? deny("Only the merchant that granted a mandate can revoke it.")
        : data === undefined
          ? deny("Reading the mandate…")
          : data.mandate.expiry === 0n
            ? deny("There is no mandate here to revoke; the vault reverts with NoMandate.")
            : data.mandate.revoked
              ? deny(
                  "Already revoked. The vault reverts with MandateIsRevoked rather than silently " +
                    "doing nothing, so a revocation can never be a no-op you failed to notice.",
                )
              : allow;

  if (isLoading || data === undefined) {
    return (
      <li className="rounded-xl border border-line bg-surface p-4">
        <Note>Reading the mandate for {agent}…</Note>
      </li>
    );
  }

  const {mandate, headroom} = data;
  const status = describeMandate(mandate, now);

  return (
    <li className="rounded-xl border border-line bg-surface p-4">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <div className="flex items-center gap-2.5">
          <AddressLink address={agent} lead={10} tail={8} className="text-sm" />
          <Pill tone={status.tone} dot pulse={status.tone === "ok"}>
            {status.label}
          </Pill>
        </div>
        <ActionButton
          variant="kill"
          size="sm"
          busy={flow.busy}
          busyLabel="Revoking…"
          check={revokeCheck}
          onClick={() => void flow.run({kind: "revokeMandate", agent})}
        >
          Revoke now
        </ActionButton>
      </div>

      <div className="mt-4">
        <CaptureBar
          amount={mandate.totalCap}
          captured={mandate.spent}
          tone={status.tone === "ok" ? "brand" : "neutral"}
        />
      </div>

      <dl className="mt-4 grid grid-cols-2 gap-x-5 gap-y-4 sm:grid-cols-4">
        <Stat label="per capture" hint="ExceedsPerCaptureCap above this">
          <Money units={mandate.perCaptureCap} />
        </Stat>
        <Stat label="spent / lifetime cap" align="right">
          <Money units={mandate.spent} symbol={false} />
          <span className="text-ink-soft"> / </span>
          <Money units={mandate.totalCap} />
        </Stat>
        <Stat
          label="headroom now"
          align="right"
          hint="mandateHeadroom() — what one capture may still take"
        >
          <Money units={headroom} tone={headroom === 0n ? "muted" : "strong"} />
        </Stat>
        <Stat label="mandate expiry" align="right">
          {mandate.expiry === 0n ? (
            <span className="text-ink-soft">—</span>
          ) : (
            <time dateTime={isoFromUnix(mandate.expiry)} className="tabular text-xs">
              {formatRelative(mandate.expiry, now)}
            </time>
          )}
        </Stat>
      </dl>

      <Note>
        <span className="mt-3 block max-w-prose">
          {status.note}
          {mandate.expiry > 0n ? ` Hard expiry ${formatExpiry(mandate.expiry)}.` : ""}
          {headroom > 0n
            ? ` A leaked key could move at most ${labelTusd8(headroom)} in one capture and ${labelTusd8(
                mandate.totalCap - mandate.spent,
              )} in total, and only ever to ${merchant.slice(0, 6)}… itself.`
            : ""}
        </span>
      </Note>

      <TxStatus flow={flow} className="mt-3" />
    </li>
  );
}

function GrantMandateForm({
  merchant,
  connected,
  onChain,
  ceilingSeconds,
}: {
  merchant: Address | undefined;
  connected: boolean;
  onChain: boolean;
  ceilingSeconds: bigint;
}) {
  const flow = useTxFlow();
  const [agentText, setAgentText] = useState("");
  const [perCaptureText, setPerCaptureText] = useState("");
  const [totalText, setTotalText] = useState("");
  const [expiry, setExpiry] = useState<bigint | undefined>(undefined);
  const [expiryError, setExpiryError] = useState<string | undefined>(undefined);

  const agent = parseAddress(agentText);
  const perCapture = parseAmount(perCaptureText);
  const total = parseAmount(totalText);

  const wallet: FiduciaCheck = !connected
    ? deny("Connect the merchant's wallet to grant a mandate.")
    : !onChain
      ? deny(`Switch your wallet to Aevum Testnet (chain ${AEVUM_CHAIN_ID}) first.`)
      : allow;

  // Mirrors PreAuthVault.grantMandate's own order: address, self-grant, caps,
  // then expiry.
  const agentCheck: FiduciaCheck =
    agentText.trim() === ""
      ? deny("Enter the agent's address.")
      : agent === undefined
        ? deny("That is not a valid 20-byte address.")
        : merchant && agent.toLowerCase() === merchant.toLowerCase()
          ? deny(
              "You cannot mandate your own address; the vault reverts with AgentIsMerchant. A " +
                "mandate exists to delegate capture to a separate key — that is the whole point.",
            )
          : allow;

  const capsCheck: FiduciaCheck =
    perCaptureText.trim() === "" || totalText.trim() === ""
      ? deny("Set both caps. A mandate with no ceiling is not a safety control.")
      : perCapture.error !== undefined
        ? deny(perCapture.error)
        : total.error !== undefined
          ? deny(total.error)
          : perCapture.units !== undefined &&
              total.units !== undefined &&
              perCapture.units > total.units
            ? deny(
                `The per-capture cap (${labelTusd8(perCapture.units)}) cannot exceed the lifetime ` +
                  `cap (${labelTusd8(total.units)}); the vault reverts with InvalidMandateCaps.`,
              )
            : allow;

  const expiryCheck: FiduciaCheck =
    expiryError !== undefined
      ? deny(expiryError)
      : expiry === undefined
        ? deny("Give the mandate a hard expiry.")
        : allow;

  return (
    <div>
      <h3 className="text-sm font-semibold">Grant a mandate</h3>
      <div className="mt-4 grid gap-5 lg:grid-cols-2 lg:gap-8">
        <div className="space-y-4">
          <AddressField
            label="Agent"
            value={agentText}
            onChange={setAgentText}
            disabled={flow.busy}
            hint="A dedicated key, separate from this merchant's. It will be able to capture — and only capture — on this merchant's holds."
          />
          <AmountField
            label="Per-capture cap"
            value={perCaptureText}
            onChange={setPerCaptureText}
            disabled={flow.busy}
            hint="The largest single capture the agent may make. Anything above it reverts with ExceedsPerCaptureCap."
          />
          <AmountField
            label="Lifetime cap"
            value={totalText}
            onChange={setTotalText}
            disabled={flow.busy}
            hint="The cumulative ceiling for the mandate's whole life — and the exact blast radius if the agent's key leaks."
          />
        </div>

        <div className="space-y-4">
          <ExpiryField
            value={expiry}
            ceilingSeconds={ceilingSeconds}
            disabled={flow.busy}
            label="Mandate expires"
            emptyHint="A mandate needs a hard expiry. It is the limit that applies even if nobody is watching to revoke."
            setHint="After that the agent cannot capture at all, revoked or not — and the holds themselves are unaffected."
            onChange={(choice) => {
              setExpiry(choice.expiry);
              setExpiryError(choice.error);
            }}
          />

          <ActionButton
            busy={flow.busy}
            busyLabel="Working…"
            check={firstProblem(wallet, agentCheck, capsCheck, expiryCheck)}
            onClick={() => {
              if (
                agent !== undefined &&
                perCapture.units !== undefined &&
                total.units !== undefined &&
                expiry !== undefined
              ) {
                void flow.run({
                  kind: "grantMandate",
                  agent,
                  perCaptureCap: perCapture.units,
                  totalCap: total.units,
                  expiry,
                });
              }
            }}
          >
            Grant mandate
          </ActionButton>

          {agent !== undefined && merchant !== undefined ? (
            <div className="border-t border-line pt-4">
              <p className="mb-3 text-xs font-medium text-ink-soft">
                What this pair looks like on chain right now
              </p>
              <ul>
                <MandateRow merchant={merchant} agent={agent} />
              </ul>
            </div>
          ) : null}

          <TxStatus flow={flow} />
        </div>
      </div>
    </div>
  );
}

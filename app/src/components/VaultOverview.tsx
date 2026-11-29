"use client";

import {humanizeReadError, shortenHex} from "@aevum/sdk";
import {useState} from "react";

import {addressLink, blockLink, RPC_URL, VAULT_ADDRESS} from "@/lib/contracts";
import {useVaultOverview} from "@/lib/queries";

import {CountUpMoney} from "./motion";
import {Card, Money, Note, Pill, ReadErrorNote, SectionHeading, Shimmer, Stat} from "./ui";

/**
 * The vault's own accounting, as a header strip.
 *
 * `solvency()` is the claim the whole design rests on — `balance >= owed` in
 * every block — so it is rendered as a large, visible, *checkable* fact with
 * the exact `cast` command next to it, rather than as a promise in a README.
 * `stats()` sits beside it because it makes on-chain activity verifiable
 * without indexing a single log.
 */
export function VaultOverview() {
  const {data, isLoading, error} = useVaultOverview();
  const [showProof, setShowProof] = useState(false);

  const healthy = data?.solvency.healthy;

  return (
    <Card className="p-5 sm:p-6">
      <SectionHeading
        aside={
          data ? (
            <span className="text-xs text-ink-soft">
              at block{" "}
              <a
                className="tabular font-mono underline decoration-dotted hover:text-brand"
                href={blockLink(data.blockNumber)}
                target="_blank"
                rel="noreferrer"
              >
                {data.blockNumber.toString()}
              </a>
            </span>
          ) : null
        }
      >
        Vault
      </SectionHeading>

      {error ? (
        <div className="mb-5">
          <ReadErrorNote error={humanizeReadError(error)} lead="Could not read the vault" />
        </div>
      ) : null}

      <div className="grid gap-5 lg:grid-cols-[minmax(0,19rem)_1fr] lg:gap-8">
        {/* ── solvency ─────────────────────────────────────────────────── */}
        <div className="rounded-xl border border-line bg-surface p-4">
          <div className="flex items-center justify-between gap-3">
            <span className="text-xs font-medium text-ink-soft">solvency()</span>
            {isLoading || healthy === undefined ? (
              <Shimmer className="h-6 w-20" />
            ) : (
              <Pill tone={healthy ? "ok" : "bad"} dot pulse={healthy}>
                {healthy ? "healthy" : "UNDER-COLLATERALISED"}
              </Pill>
            )}
          </div>

          <dl className="mt-4 grid grid-cols-2 gap-4">
            <Stat label="holds">
              {data ? (
                <CountUpMoney units={data.solvency.balance} className="font-semibold" />
              ) : (
                <Shimmer />
              )}
            </Stat>
            <Stat label="owes" align="right">
              {data ? <CountUpMoney units={data.solvency.owed} /> : <Shimmer />}
            </Stat>
          </dl>

          <Note>
            <span className="mt-4 block">
              {healthy === false
                ? "The vault reports it owes more than it holds. Stop and read the contract before touching anything."
                : "The vault's tUSD8 balance covers every un-captured remainder it owes. There is no owner, no pause and no upgrade path, so this is the only reserve claim there is to make."}
            </span>
          </Note>

          <button
            type="button"
            className="mt-3 text-xs text-ink-soft underline decoration-dotted hover:text-ink"
            onClick={() => setShowProof((open) => !open)}
            aria-expanded={showProof}
          >
            {showProof ? "Hide" : "Check it yourself"}
          </button>
          {showProof && VAULT_ADDRESS ? (
            <pre className="mt-2 overflow-x-auto rounded-lg bg-line/40 p-3 font-mono text-[11px] leading-relaxed">
              {`cast call ${VAULT_ADDRESS} \\\n  'solvency()(uint256,uint256,bool)' \\\n  --rpc-url ${RPC_URL}`}
            </pre>
          ) : null}
        </div>

        {/* ── stats ────────────────────────────────────────────────────── */}
        <div>
          <dl className="grid grid-cols-2 gap-x-6 gap-y-5 sm:grid-cols-4">
            <Stat label="holds opened">
              {data ? <span className="text-base">{data.stats.holdsOpened.toString()}</span> : <Shimmer />}
            </Stat>
            <Stat label="captured">
              {data ? <span className="text-base">{data.stats.holdsCaptured.toString()}</span> : <Shimmer />}
            </Stat>
            <Stat label="voided">
              {data ? <span className="text-base">{data.stats.holdsVoided.toString()}</span> : <Shimmer />}
            </Stat>
            <Stat label="reclaimed">
              {data ? <span className="text-base">{data.stats.holdsReclaimed.toString()}</span> : <Shimmer />}
            </Stat>

            <Stat label="total authorized">
              {data ? <Money units={data.stats.totalAuthorized} /> : <Shimmer />}
            </Stat>
            <Stat label="total captured">
              {data ? <Money units={data.stats.totalCaptured} /> : <Shimmer />}
            </Stat>
            <Stat
              label="returned to payers"
              hint="void + reclaim + every captureAndClose remainder"
            >
              {data ? <Money units={data.stats.totalReturned} /> : <Shimmer />}
            </Stat>
            <Stat label="captured by agents" hint="under a scoped mandate">
              {data ? <Money units={data.stats.totalAgentCaptured} /> : <Shimmer />}
            </Stat>
          </dl>

          <div className="mt-5 flex flex-wrap items-center gap-x-5 gap-y-2 border-t border-line pt-4 text-xs text-ink-soft">
            {VAULT_ADDRESS ? (
              <span>
                vault{" "}
                <a
                  className="font-mono underline decoration-dotted hover:text-brand"
                  href={addressLink(VAULT_ADDRESS)}
                  target="_blank"
                  rel="noreferrer"
                  title={VAULT_ADDRESS}
                >
                  {shortenHex(VAULT_ADDRESS, 10, 8)}
                </a>
              </span>
            ) : null}
            {data ? (
              <>
                <span>
                  escrows{" "}
                  <a
                    className="font-mono underline decoration-dotted hover:text-brand"
                    href={addressLink(data.token)}
                    target="_blank"
                    rel="noreferrer"
                    title={data.token}
                  >
                    {shortenHex(data.token)}
                  </a>
                </span>
                <span>
                  next hold id <span className="tabular font-mono">{data.nextHoldId.toString()}</span>
                </span>
              </>
            ) : null}
          </div>
        </div>
      </div>
    </Card>
  );
}

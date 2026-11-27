"use client";

import {
  AEVUM_CHAIN_ID,
  AEVUM_FAUCET_URL,
  erc20Abi,
  formatTusd8,
  shortenHex,
  TUSD8,
} from "@aevum/sdk";
import {formatEther} from "viem";
import {useAccount, useBalance, useBlockNumber, useChainId, useReadContract} from "wagmi";

import {addressLink, TOKEN_ADDRESS, tokenLink} from "@/lib/contracts";

/**
 * Live chain panel. Doubles as the app's smoke test: if these numbers are
 * moving, the RPC, the chain config and the token wiring are all correct.
 */
export function NetworkStatus() {
  const chainId = useChainId();
  const {address, isConnected} = useAccount();
  const {data: blockNumber} = useBlockNumber({watch: true});

  // tQDAY pays gas and is a different balance from tUSD8 — users trip on this
  // constantly, so both are always shown side by side.
  const {data: gasBalance} = useBalance({address, query: {enabled: isConnected}});

  const {data: tusd8Balance} = useReadContract({
    address: TOKEN_ADDRESS,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: address ? [address] : undefined,
    query: {enabled: Boolean(address)},
  });

  const onWrongChain = isConnected && chainId !== AEVUM_CHAIN_ID;

  return (
    <section className="rounded-2xl border border-line bg-surface-raised p-5 sm:p-6">
      <header className="mb-4 flex items-center justify-between gap-3">
        <h2 className="text-sm font-semibold tracking-wide text-ink-soft uppercase">Network</h2>
        <span
          className={`inline-flex items-center gap-2 rounded-full px-3 py-1 text-xs font-medium ${
            onWrongChain ? "bg-bad/10 text-bad" : "bg-ok/10 text-ok"
          }`}
        >
          <span
            className={`size-1.5 rounded-full ${onWrongChain ? "bg-bad" : "bg-ok animate-pulse"}`}
          />
          {onWrongChain ? `Wrong network (${chainId})` : "Aevum Testnet"}
        </span>
      </header>

      <dl className="grid grid-cols-2 gap-x-6 gap-y-4 sm:grid-cols-4">
        <Stat label="Chain ID" value={String(AEVUM_CHAIN_ID)} />
        <Stat label="Head block" value={blockNumber ? blockNumber.toString() : "…"} />
        <Stat label="tUSD8" value={shortenHex(TOKEN_ADDRESS)} href={tokenLink(TOKEN_ADDRESS)} />
        <Stat label="Decimals" value={String(TUSD8.decimals)} />
      </dl>

      {isConnected ? (
        <div className="mt-6 border-t border-line pt-5">
          <p className="mb-3 font-mono text-xs text-ink-soft">
            <a
              className="underline decoration-dotted hover:text-brand"
              href={addressLink(address!)}
              target="_blank"
              rel="noreferrer"
            >
              {shortenHex(address!, 10, 8)}
            </a>
          </p>
          <dl className="grid grid-cols-2 gap-6">
            <Stat
              label="tQDAY (gas)"
              value={gasBalance ? Number(formatEther(gasBalance.value)).toFixed(4) : "…"}
              hint={gasBalance?.value === 0n ? "Claim gas at the faucet" : undefined}
              hintHref={gasBalance?.value === 0n ? AEVUM_FAUCET_URL : undefined}
            />
            <Stat
              label="tUSD8"
              value={tusd8Balance !== undefined ? formatTusd8(tusd8Balance) : "…"}
              hint={tusd8Balance === 0n ? "Use /faucet in the QDay Discord" : undefined}
            />
          </dl>
        </div>
      ) : (
        <p className="mt-6 border-t border-line pt-5 text-sm text-ink-soft">
          Connect a wallet to see your tQDAY and tUSD8 balances.
        </p>
      )}
    </section>
  );
}

function Stat({
  label,
  value,
  href,
  hint,
  hintHref,
}: {
  label: string;
  value: string;
  href?: string;
  hint?: string;
  hintHref?: string;
}) {
  return (
    <div>
      <dt className="text-xs font-medium text-ink-soft">{label}</dt>
      <dd className="tabular mt-1 font-mono text-sm break-all">
        {href ? (
          <a
            className="underline decoration-dotted hover:text-brand"
            href={href}
            target="_blank"
            rel="noreferrer"
          >
            {value}
          </a>
        ) : (
          value
        )}
      </dd>
      {hint ? (
        <p className="mt-1 text-xs text-warn">
          {hintHref ? (
            <a className="underline" href={hintHref} target="_blank" rel="noreferrer">
              {hint}
            </a>
          ) : (
            hint
          )}
        </p>
      ) : null}
    </div>
  );
}

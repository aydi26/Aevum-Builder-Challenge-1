"use client";

import {AEVUM_CHAIN_ID, AEVUM_FAUCET_URL, shortenHex, TUSD8} from "@aevum/sdk";
import {ConnectButton} from "@rainbow-me/rainbowkit";
import Link from "next/link";
import {usePathname} from "next/navigation";
import type {ReactNode} from "react";
import {useAccount, useChainId, useSwitchChain} from "wagmi";

import {addressLink, tokenLink, VAULT_ADDRESS, VAULT_OVERRIDE_INVALID} from "@/lib/contracts";
import {WALLETCONNECT_ENABLED} from "@/lib/wagmi";

import {Note, Pill} from "./ui";

const ROUTES: readonly {href: string; label: string; blurb: string}[] = [
  {href: "/holds", label: "Holds", blurb: "Every hold on the vault — no wallet needed"},
  {href: "/payer", label: "Payer", blurb: "Open, top up and reclaim holds"},
  {href: "/merchant", label: "Merchant", blurb: "Capture, void and govern agents"},
];

export function AppShell({children}: {children: ReactNode}) {
  const pathname = usePathname();

  return (
    <div className="min-h-dvh">
      <header className="sticky top-0 z-20 border-b border-line bg-surface/90 backdrop-blur">
        <div className="mx-auto flex w-full max-w-6xl flex-wrap items-center gap-x-6 gap-y-3 px-5 py-3 sm:px-8">
          <Link href="/" className="flex items-baseline gap-2">
            <span className="text-lg font-semibold tracking-tight">Hold8</span>
            <span className="hidden text-xs text-ink-soft sm:inline">authorize · capture · void</span>
          </Link>

          <nav className="order-3 -mx-1 flex w-full gap-1 overflow-x-auto sm:order-none sm:mx-0 sm:w-auto">
            {ROUTES.map((route) => {
              const active = pathname === route.href;
              return (
                <Link
                  key={route.href}
                  href={route.href}
                  title={route.blurb}
                  aria-current={active ? "page" : undefined}
                  className={`rounded-lg px-3 py-1.5 text-sm font-medium whitespace-nowrap transition ${
                    active
                      ? "bg-brand-soft text-brand"
                      : "text-ink-soft hover:bg-line/50 hover:text-ink"
                  }`}
                >
                  {route.label}
                </Link>
              );
            })}
          </nav>

          <div className="ml-auto">
            <ConnectButton
              accountStatus={{smallScreen: "avatar", largeScreen: "full"}}
              chainStatus="icon"
              showBalance={false}
            />
          </div>
        </div>
      </header>

      <main className="mx-auto w-full max-w-6xl px-5 py-8 sm:px-8 sm:py-10">
        <VaultBanner />
        <ChainBanner />
        {children}
      </main>

      <footer className="mx-auto mt-8 w-full max-w-6xl border-t border-line px-5 py-8 text-xs text-ink-soft sm:px-8">
        <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
          <span>
            Chain <span className="tabular font-mono">{AEVUM_CHAIN_ID}</span> · Aevum Testnet
          </span>
          {VAULT_ADDRESS ? (
            <span>
              Vault{" "}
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
          <span>
            Token{" "}
            <a
              className="font-mono underline decoration-dotted hover:text-brand"
              href={tokenLink(TUSD8.address)}
              target="_blank"
              rel="noreferrer"
            >
              tUSD8
            </a>{" "}
            · {TUSD8.decimals} decimals
          </span>
          <a className="underline decoration-dotted hover:text-brand" href={AEVUM_FAUCET_URL} target="_blank" rel="noreferrer">
            tQDAY faucet
          </a>
        </div>
        <p className="mt-3 max-w-prose">
          Testnet only. tUSD8 is a test token with no value and nothing here is a real payment. Gas
          is paid in tQDAY, which is a different balance from tUSD8 — an account can hold plenty of
          tUSD8 and still be unable to send a transaction.
        </p>
        <WalletConnectNote />
      </footer>
    </div>
  );
}

/**
 * Says why there is no QR code, instead of leaving a reviewer to guess.
 *
 * Registering WalletConnect without a project id put two failed requests in the
 * console on every page load, so the connector is simply not registered — see
 * `lib/wagmi.ts`. The trade-off is only worth making if it is stated.
 */
function WalletConnectNote() {
  if (WALLETCONNECT_ENABLED) return null;
  return (
    <p className="mt-3 max-w-prose">
      Connecting uses whatever wallet this browser has installed. The WalletConnect QR option is
      switched off because it needs a project id from cloud.reown.com — set{" "}
      {/* `break-all` because a 36-character monospace token is unbreakable by
          default, and its min-content width then becomes the floor for every
          ancestor up to the page: this one made the whole app scroll sideways
          by 44px at 320px and 4px at 360px, on every route. */}
      <span className="font-mono break-all">NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID</span> to turn it
      on. It is
      left out rather than stubbed so the relay is never called with a placeholder id, which is a
      console error on every page load and nothing else.
    </p>
  );
}

/**
 * Loud, because every read and every write in the app is unreachable without an
 * address — and louder still when one was configured but is wrong, since that
 * is the failure that would otherwise look like a working deploy.
 */
function VaultBanner() {
  if (VAULT_ADDRESS !== null) return null;
  return (
    <div className="mb-6 rounded-xl border border-bad/40 bg-bad/10 p-4">
      <p className="text-sm font-medium text-bad">
        {VAULT_OVERRIDE_INVALID
          ? "NEXT_PUBLIC_PREAUTH_VAULT_ADDRESS is set to something that is not a usable vault address."
          : "No vault address is configured."}
      </p>
      <Note>
        <span className="mt-1 block">
          {VAULT_OVERRIDE_INVALID ? (
            <>
              A configured-but-wrong address is deliberately not replaced with a fallback: holds sent
              to the wrong contract cannot be released. Fix the value or unset it entirely, in which
              case the app reads the vault from the committed deployment registry.
            </>
          ) : (
            <>
              Set <span className="font-mono break-all">NEXT_PUBLIC_PREAUTH_VAULT_ADDRESS</span>, or
              run <span className="font-mono break-all">contracts/script/Deploy.s.sol</span> so the
              deployment
              registry names one.
            </>
          )}
        </span>
      </Note>
    </div>
  );
}

/**
 * Only shown once a wallet is connected.
 *
 * A disconnected visitor is on no chain at all, and telling them they are on
 * the "wrong network" before they have done anything is how a read-only page
 * ends up feeling like a gate.
 */
function ChainBanner() {
  const {isConnected} = useAccount();
  const chainId = useChainId();
  const {switchChain, isPending} = useSwitchChain();

  if (!isConnected || chainId === AEVUM_CHAIN_ID) return null;

  return (
    <div className="mb-6 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-warn/40 bg-warn/10 p-4">
      <div>
        <p className="text-sm font-medium text-warn">
          Your wallet is on chain {chainId}, not Aevum Testnet.
        </p>
        <Note>
          <span className="mt-1 block">
            The page below still reads the vault correctly — those reads go straight to Aevum&apos;s
            RPC. Signing anything needs the wallet on chain {AEVUM_CHAIN_ID}.
          </span>
        </Note>
      </div>
      <button
        type="button"
        className="rounded-lg bg-warn px-4 py-2 text-sm font-medium text-white disabled:opacity-50"
        onClick={() => switchChain({chainId: AEVUM_CHAIN_ID})}
        disabled={isPending}
      >
        {isPending ? "Check your wallet…" : "Switch to Aevum"}
      </button>
    </div>
  );
}

/** Shown on the action pages when nothing is connected. Never a gate. */
export function ConnectHint({children}: {children: ReactNode}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-dashed border-line p-4">
      <div>
        <p className="text-sm font-medium">{children}</p>
        <Note>
          <span className="mt-1 block">
            Everything on <Link className="underline decoration-dotted" href="/holds">/holds</Link>{" "}
            works without a wallet — connect only when you want to sign something.
            {WALLETCONNECT_ENABLED
              ? null
              : " Use a browser wallet: the WalletConnect QR option needs a project id and is switched off here."}
          </span>
        </Note>
      </div>
      <Pill tone="neutral">read-only</Pill>
    </div>
  );
}

"use client";

import {AEVUM_CHAIN_ID, AEVUM_FAUCET_URL} from "@aevum/sdk";
import {ConnectButton} from "@rainbow-me/rainbowkit";
import Link from "next/link";
import {usePathname} from "next/navigation";
import {useEffect, useState, type CSSProperties, type ReactNode} from "react";
import {useAccount, useChainId, useSwitchChain} from "wagmi";

import {VAULT_ADDRESS, VAULT_OVERRIDE_INVALID} from "@/lib/contracts";
import {WALLETCONNECT_ENABLED} from "@/lib/wagmi";

import {Note, Pill} from "./ui";

const ROUTES: readonly {href: string; label: string; blurb: string}[] = [
  {href: "/holds", label: "Holds", blurb: "Every hold on the vault — no wallet needed"},
  {href: "/payer", label: "Payer", blurb: "Open, top up and reclaim holds"},
  {href: "/merchant", label: "Merchant", blurb: "Capture, void and govern agents"},
];

/**
 * The landing page is full-bleed and sets its own flat colour, so on that one
 * route the shell gets out of the way: no max-width, no padding, and a
 * transparent header that sits over the artwork rather than above it in a bar
 * of its own. Every other route keeps the ordinary console chrome, which is
 * what a page full of amounts and addresses wants.
 */
const LANDING = "/";

/**
 * RainbowKit's own accent, re-pointed for the landing only.
 *
 * `ConnectButton` is a third-party component with its own blue, which on the
 * yellow page is the one thing that is not part of the design. These are the
 * variables RainbowKit itself reads, so this restyles it without forking it or
 * changing the theme on the console routes where the blue is correct. If the
 * names ever change upstream the button simply stays blue — the failure mode
 * is cosmetic, not broken.
 */
const RAINBOW_ON_YELLOW = {
  "--rk-colors-accentColor": "#0a0a0a",
  "--rk-colors-accentColorForeground": "#ffde21",
  "--rk-colors-connectButtonBackground": "#0a0a0a",
  "--rk-colors-connectButtonText": "#ffde21",
  "--rk-radii-connectButton": "0.6rem",
} as CSSProperties;

/** The same inversion, for the half of the page that is near-black. */
const RAINBOW_ON_BLACK = {
  "--rk-colors-accentColor": "#ffde21",
  "--rk-colors-accentColorForeground": "#0a0a0a",
  "--rk-colors-connectButtonBackground": "#ffde21",
  "--rk-colors-connectButtonText": "#0a0a0a",
  "--rk-radii-connectButton": "0.6rem",
} as CSSProperties;

export function AppShell({children}: {children: ReactNode}) {
  const pathname = usePathname();
  const bare = pathname === LANDING;

  /**
   * The landing runs yellow, ramps to near-black, and stays there.
   *
   * A bar that *flips* at some threshold is wrong for the whole length of the
   * ramp: bright yellow sitting on an already-olive page, then a jump. So it
   * does not flip — it is painted with the exact mix the page has at the top
   * of the screen, read from the gradient section's own box. Both use
   * `color-mix(in oklab, …)` over the same two colours, so the bar is the same
   * colour as the pixel row behind it at every scroll position, by
   * construction rather than by tuning.
   *
   * `onDark` survives only to pick the text colour and `color-scheme`, which
   * cannot sensibly be interpolated.
   */
  const [onDark, setOnDark] = useState(false);

  // The flat colour has to reach the canvas, or the overscroll area flashes
  // the console surface on every rubber-band. See `globals.css`.
  useEffect(() => {
    const root = document.documentElement;
    root.classList.toggle("landing", bare);
    root.classList.toggle("landing-dark", bare && onDark);
    return () => root.classList.remove("landing", "landing-dark");
  }, [bare, onDark]);

  useEffect(() => {
    if (!bare) {
      setOnDark(false);
      return;
    }
    const root = document.documentElement;
    let queued: number | undefined;
    const read = () => {
      queued = undefined;
      const marker = document.getElementById("landing-dark-start");
      if (!marker) return;
      const box = marker.getBoundingClientRect();
      // How far through the ramp the top of the viewport is: 0 above it, 1
      // below. `-top / height` is exactly the gradient's own parameter.
      const ramp = Math.min(Math.max(-box.top / Math.max(box.height, 1), 0), 1);
      root.style.setProperty("--landing-ramp", ramp.toFixed(4));
      // Text and `color-scheme` are the two things that cannot be mixed, so
      // they switch — at the point the background is dark enough that cream
      // beats black on it.
      setOnDark(ramp > 0.55);
    };
    const onScroll = () => {
      if (queued === undefined) queued = requestAnimationFrame(read);
    };
    read();
    window.addEventListener("scroll", onScroll, {passive: true});
    window.addEventListener("resize", onScroll, {passive: true});
    return () => {
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onScroll);
      if (queued !== undefined) cancelAnimationFrame(queued);
      root.style.removeProperty("--landing-ramp");
    };
  }, [bare]);

  return (
    <div className={`min-h-dvh ${bare ? "text-black" : ""}`}>
      {/* Solid, not transparent, even though it is the same colour as the page.
          The story below is pinned, but everything after it scrolls normally —
          and against a see-through bar the console's own rows slid up behind
          the nav links and the two became unreadable on top of each other.
          Matching the page exactly keeps it looking like no bar at all while
          still occluding what passes under it. */}
      <header
        style={
          bare
            ? {
                backgroundColor:
                  "color-mix(in oklab, #FFDE21, #0a0a0a calc(var(--landing-ramp, 0) * 100%))",
              }
            : undefined
        }
        className={
          bare
            ? `fixed top-0 right-0 left-0 z-40 transition-colors duration-300 ${
                onDark ? "text-[#e8e0d4]" : "text-black"
              }`
            : "sticky top-0 z-20 border-b border-line bg-surface/90 backdrop-blur"
        }
      >
        <div
          className={
            bare
              ? "flex w-full flex-wrap items-center gap-x-[2vw] gap-y-3 px-[clamp(1rem,4vw,3rem)] py-[1.2rem]"
              : "mx-auto flex w-full max-w-6xl flex-wrap items-center gap-x-6 gap-y-3 px-5 py-3 sm:px-8"
          }
        >
          <Link href="/" className="flex items-baseline gap-2">
            <span className="text-[1.15rem] font-semibold tracking-tight">Fiducia</span>
            <span
              className={`hidden text-[0.72rem] sm:inline ${bare ? "opacity-55" : "text-ink-soft"}`}
            >
              authorize · capture · void
            </span>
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
                  className={`rounded-lg px-[0.75rem] py-[0.35rem] text-[0.85rem] font-medium whitespace-nowrap transition ${
                    bare
                      ? "opacity-80 hover:opacity-100"
                      : active
                        ? "bg-brand-soft text-brand"
                        : "text-ink-soft hover:bg-line/50 hover:text-ink"
                  }`}
                >
                  {route.label}
                </Link>
              );
            })}
          </nav>

          <div className="ml-auto flex items-center gap-[0.6rem]">
            {/* Gas is tQDAY, a balance separate from tUSD8, and an account can
                hold plenty of the token and still be unable to send anything.
                That used to be explained in a footnote at the very bottom of
                the page; a button at the top is the same information in the
                only form that actually helps. */}
            <a
              href={AEVUM_FAUCET_URL}
              target="_blank"
              rel="noreferrer"
              title="tQDAY is the gas token — a separate balance from tUSD8"
              className={`rounded-lg px-[0.9rem] py-[0.45rem] text-[0.82rem] font-semibold whitespace-nowrap transition ${
                bare
                  ? onDark
                    ? "bg-[#FFDE21] text-[#0a0a0a] hover:opacity-85"
                    : "bg-black text-[#FFDE21] hover:opacity-85"
                  : "border border-line text-ink-soft hover:border-ink-soft hover:text-ink"
              }`}
            >
              tQDAY faucet ↗
            </a>
            <span style={bare ? (onDark ? RAINBOW_ON_BLACK : RAINBOW_ON_YELLOW) : undefined}>
              <ConnectButton
                accountStatus={{smallScreen: "avatar", largeScreen: "full"}}
                chainStatus="icon"
                showBalance={false}
              />
            </span>
          </div>
        </div>
      </header>

      <main className={bare ? "w-full" : "mx-auto w-full max-w-6xl px-5 py-8 sm:px-8 sm:py-10"}>
        {/* Kept on the landing too. Both are silent unless something is
            genuinely wrong — a vault that cannot be named, or a wallet on the
            wrong chain — and an error that clashes with the palette is far
            better than one nobody is shown. They are boxed on the full-bleed
            route so they do not stretch to the full width of a monitor. */}
        <div className={bare ? "mx-auto w-full max-w-6xl px-[clamp(1rem,4vw,3rem)] pt-[5rem] empty:hidden" : undefined}>
          <VaultBanner />
          <ChainBanner />
        </div>
        {children}
      </main>
    </div>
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

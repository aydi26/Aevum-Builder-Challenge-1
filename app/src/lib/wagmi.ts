import {aevumTestnet, AEVUM_RPC_URL} from "@aevum/sdk";
import {getDefaultConfig} from "@rainbow-me/rainbowkit";
import {
  coinbaseWallet,
  injectedWallet,
  metaMaskWallet,
  rainbowWallet,
  safeWallet,
  walletConnectWallet,
} from "@rainbow-me/rainbowkit/wallets";
import {http} from "viem";

/**
 * WalletConnect is registered only when a real project id exists.
 *
 * ## Why not a placeholder
 *
 * A free project id from https://cloud.reown.com is what authorises the
 * WalletConnect relay, and the connector reaches for it *eagerly* — on module
 * init, before anything is connected and whether or not the modal is ever
 * opened. Handing it a literal `PLACEHOLDER_PROJECT_ID`, which is what this
 * file used to do, compiled that string into the client bundle and made every
 * page view — including read-only `/holds`, with no wallet — fire:
 *
 *   403  https://api.web3modal.org/appkit/v1/config?projectId=PLACEHOLDER_PROJECT_ID…
 *   400  https://pulse.walletconnect.org/e?projectId=PLACEHOLDER_PROJECT_ID…
 *   [Reown Config] Failed to fetch remote project configuration.
 *
 * Two console errors and a warning on a page that is working perfectly, which
 * is worse than the missing feature: a reviewer with devtools open reads them
 * as the app being broken.
 *
 * ## What is lost, and what is not
 *
 * Only the QR path. `injectedWallet` speaks EIP-1193/EIP-6963 directly to
 * whatever the browser has installed — MetaMask, Rabby, Brave — and needs no
 * project id and no relay, so the connect button still connects. `safeWallet`
 * is likewise self-contained (it only appears inside a Safe app frame).
 *
 * Every other wallet in RainbowKit's default list — Rainbow, Coinbase,
 * MetaMask's SDK transport — falls back to the WalletConnect relay for the
 * un-installed case, so they are registered only on the configured path too.
 *
 * {@link WALLETCONNECT_ENABLED} is exported so the UI can say this out loud
 * rather than letting a reviewer wonder why there is no QR code. See the footer
 * note in `components/AppShell.tsx`.
 */
const projectId = process.env.NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID?.trim() ?? "";

/** True when a project id is configured, so the QR/relay path is available. */
export const WALLETCONNECT_ENABLED = projectId !== "";

const rpcUrl = process.env.NEXT_PUBLIC_AEVUM_RPC_URL ?? AEVUM_RPC_URL;

const appName = "Fiducia";
const appDescription = "Pre-authorization rails for stablecoin payments on Aevum";

/**
 * `wallets` is passed explicitly in both cases rather than left to
 * `getDefaultConfig`'s default list, so which connectors exist is a decision
 * visible in this file instead of a property of the installed version.
 */
const wallets = WALLETCONNECT_ENABLED
  ? [
      {
        groupName: "Popular",
        wallets: [safeWallet, injectedWallet, metaMaskWallet, rainbowWallet, coinbaseWallet, walletConnectWallet],
      },
    ]
  : [{groupName: "Installed", wallets: [safeWallet, injectedWallet]}];

export const wagmiConfig = getDefaultConfig({
  appName,
  appDescription,
  // Empty on the no-WalletConnect path, and unreachable there: no connector in
  // the list above consults it, so nothing is sent anywhere with a blank id.
  projectId,
  wallets,
  chains: [aevumTestnet],
  transports: {
    // Aevum publishes no WebSocket endpoint, so HTTP with retries is the only
    // transport. Retries matter: a dropped read renders as a blank number.
    [aevumTestnet.id]: http(rpcUrl, {retryCount: 3, retryDelay: 500, timeout: 20_000}),
  },
  // Required for the Next.js App Router: without it, wagmi's hydration of
  // persisted connection state mismatches between server and client.
  ssr: true,
});

declare module "wagmi" {
  interface Register {
    config: typeof wagmiConfig;
  }
}

import {aevumTestnet, AEVUM_RPC_URL} from "@aevum/sdk";
import {getDefaultConfig} from "@rainbow-me/rainbowkit";
import {http} from "viem";

/**
 * WalletConnect requires a (free) project id from https://cloud.reown.com.
 * Injected wallets like MetaMask work without it, so the app stays usable
 * locally with the placeholder — only the WalletConnect QR modal needs a real
 * one. Set NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID before the demo.
 */
const projectId = process.env.NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID ?? "PLACEHOLDER_PROJECT_ID";

const rpcUrl = process.env.NEXT_PUBLIC_AEVUM_RPC_URL ?? AEVUM_RPC_URL;

export const wagmiConfig = getDefaultConfig({
  appName: "Hold8",
  appDescription: "Pre-authorization rails for stablecoin payments on Aevum",
  projectId,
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

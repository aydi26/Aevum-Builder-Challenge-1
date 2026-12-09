import type {NextConfig} from "next";

import {assertEnv} from "./src/lib/env";

// Runs before anything is compiled, so a misconfigured deploy fails `next
// build` with exit code 1 instead of shipping a green build that points at the
// wrong chain. See the long comment in src/lib/env.ts for the policy on which
// variables may be absent.
assertEnv();

/**
 * RainbowKit imports the `wagmi/connectors` barrel, which pulls in the Base
 * Account connector -> `@base-org/account` -> `@coinbase/cdp-sdk`, whose x402
 * payment helpers import these packages as *optional* peers that nobody
 * installs. Webpack still tries to resolve them and the build fails.
 *
 * We never use the Base Account connector (our only chain is Aevum testnet),
 * so these are stubbed to empty modules rather than installed. If a future
 * version of RainbowKit/wagmi drops the barrel import, delete this list and
 * check that `next build` still passes.
 */
const UNUSED_OPTIONAL_PEERS = [
  "@x402/core/client",
  "@x402/evm",
  "@x402/evm/exact/client",
  "@x402/evm/upto/client",
  "@x402/svm/exact/client",
  // WalletConnect's logger imports pino's optional pretty-printer, which is a
  // Node-only dev dependency that has no business in a browser bundle.
  "pino-pretty",
  // MetaMask SDK ships one bundle for web and React Native; this is the RN
  // storage backend and is unreachable in a browser.
  "@react-native-async-storage/async-storage",
] as const;

const nextConfig: NextConfig = {
  reactStrictMode: true,

  // @aevum/sdk is a workspace package shipped as compiled ESM; Next needs to be
  // told to process it so the monorepo link works in dev and in a build.
  transpilePackages: ["@aevum/sdk"],

  /**
   * Build provenance, baked in at compile time and served by /api/health.
   *
   * These are read here rather than at runtime because we deploy with
   * `vercel deploy --prebuilt`: Vercel's *git* System Environment Variables
   * (VERCEL_GIT_COMMIT_SHA and friends) are not populated during a `vercel
   * build` that runs on GitHub Actions, so reading them inside the function
   * would always yield "unknown". The deploy workflow passes the sha in
   * explicitly and this block freezes it into the bundle.
   */
  env: {
    APP_COMMIT_SHA: process.env.VERCEL_GIT_COMMIT_SHA ?? process.env.GITHUB_SHA ?? "unknown",
    APP_BUILT_AT: new Date().toISOString(),
  },

  webpack(config) {
    config.resolve.alias = {
      ...config.resolve.alias,
      ...Object.fromEntries(UNUSED_OPTIONAL_PEERS.map((id) => [id, false])),
    };

    /**
     * One upstream warning, silenced deliberately rather than left to scroll
     * past every real one.
     *
     * `wagmi/chains` re-exports viem's whole chain list, which includes
     * `tempo`, whose config reaches `ox/tempo` — and that module does a
     * computed `require()` webpack cannot trace, so webpack reports
     * "Critical dependency: the request of a dependency is an expression".
     * The code is unreachable here: our only chain is Aevum testnet, declared
     * in `src/lib/wagmi.ts`, and nothing in the bundle ever constructs a Tempo
     * client. Scoped to that one module and that one message so a genuine
     * critical-dependency warning in our own code still surfaces.
     */
    config.ignoreWarnings = [
      ...(config.ignoreWarnings ?? []),
      {
        module: /node_modules[\\/].*[\\/]ox[\\/]_esm[\\/]tempo[\\/]/,
        message: /Critical dependency: the request of a dependency is an expression/,
      },
    ];

    return config;
  },

  turbopack: {
    resolveAlias: Object.fromEntries(
      UNUSED_OPTIONAL_PEERS.map((id) => [id, {browser: "./src/lib/empty-module.ts"}]),
    ),
  },
};

export default nextConfig;

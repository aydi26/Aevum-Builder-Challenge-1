import type {NextConfig} from "next";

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

  webpack(config) {
    config.resolve.alias = {
      ...config.resolve.alias,
      ...Object.fromEntries(UNUSED_OPTIONAL_PEERS.map((id) => [id, false])),
    };
    return config;
  },

  turbopack: {
    resolveAlias: Object.fromEntries(
      UNUSED_OPTIONAL_PEERS.map((id) => [id, {browser: "./src/lib/empty-module.ts"}]),
    ),
  },
};

export default nextConfig;

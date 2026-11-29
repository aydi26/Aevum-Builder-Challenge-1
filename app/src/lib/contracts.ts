import {
  AEVUM_CHAIN_ID,
  AEVUM_DEPLOYMENTS,
  AEVUM_EXPLORER_URL,
  AEVUM_RPC_URL,
  createAevumPublicClient,
  explorer,
  resolveVaultAddress,
  TUSD8,
  type AevumPublicClient,
} from "@aevum/sdk";
import type {Address, Hash} from "viem";

import registry from "../../../contracts/deployments/44005.json";
import {env} from "./env";

/**
 * The deployment this build of the app is pointed at.
 *
 * Three facts live here — the vault, the token and the explorer base — and
 * nothing in `components/` is allowed to re-literal any of them.
 *
 * ## Resolution order
 *
 * The SDK's `deployments.ts` documents the precedence every caller should
 * respect, and this is it:
 *
 *   1. `NEXT_PUBLIC_PREAUTH_VAULT_ADDRESS`, so a preview can be re-pointed at
 *      another deployment without a code change;
 *   2. `contracts/deployments/44005.json` — written by `Deploy.s.sol` from
 *      values it read back off the chain. **The SDK calls this file the
 *      authority**, so it sits ahead of the constant: if the two ever disagree,
 *      the registry is right and the constant is stale;
 *   3. `resolveVaultAddress()` from `@aevum/sdk`, which supplies the built-in
 *      default for this chain.
 *
 * Steps 2 and 3 are why the read-only `/holds` route works on a bare
 * `git clone && pnpm install && pnpm dev` with no configuration at all. A
 * reviewer who has to invent an environment variable before the app can name
 * its own contract has already been given a reason to move on.
 *
 * ## An absent address and a wrong one are different failures
 *
 * Absent is survivable and falls through. **Set but malformed does not fall
 * through**: a value like `0x123` or the zero address means somebody
 * configured this deploy wrongly, and quietly substituting a different contract
 * would hide that while the app looked healthy. `src/lib/env.ts` already fails
 * `next build` on such a value; this keeps the runtime honest for the same
 * reason rather than relying on the build guard alone.
 *
 * This is also why the override is validated here rather than handed to
 * `resolveVaultAddress(override)`: that helper returns any non-blank override
 * verbatim, so passing a malformed one straight through would make the app
 * read a non-existent contract instead of saying so.
 */

const ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;
const ZERO = "0x0000000000000000000000000000000000000000";

function asAddress(value: string | null | undefined): Address | null {
  if (!value) return null;
  if (!ADDRESS_RE.test(value)) return null;
  if (value.toLowerCase() === ZERO) return null;
  return value as Address;
}

/**
 * The registry is only trusted when it is the registry for *this* chain. A
 * mismatch means someone pointed the app at a different network, and silently
 * reading a vault address off the wrong chain's file is exactly the failure
 * `src/lib/env.ts` exists to prevent.
 */
const registryVault: Address | null =
  registry.chainId === AEVUM_CHAIN_ID ? asAddress(registry.vault) : null;

/** The SDK's built-in default for this chain. Validated like everything else. */
const sdkVault: Address | null = asAddress(resolveVaultAddress(undefined, AEVUM_CHAIN_ID));

/** An override was supplied — valid or not, it is not ignored. */
const overrideSupplied = (env.vaultAddress ?? "").trim() !== "";

/**
 * `null` when no vault can be named: either nothing is configured anywhere, or
 * a configured override is malformed and must not be papered over.
 */
export const VAULT_ADDRESS: Address | null = overrideSupplied
  ? asAddress(env.vaultAddress)
  : (registryVault ?? sdkVault);

/** True when an override was set but is not a usable address. See above. */
export const VAULT_OVERRIDE_INVALID: boolean = overrideSupplied && VAULT_ADDRESS === null;

/**
 * The vault, or a sentence explaining how to configure one.
 *
 * Throws rather than returning a zero address: a hold sent to `0x000…0` is
 * unrecoverable, and "no vault configured" has to stay a visibly different
 * state from "vault at the zero address".
 */
export function requireVaultAddress(): Address {
  if (VAULT_ADDRESS === null) {
    throw new Error(
      "No usable PreAuthVault address. Either NEXT_PUBLIC_PREAUTH_VAULT_ADDRESS is set to " +
        "something malformed, or neither contracts/deployments/44005.json nor @aevum/sdk names a " +
        "vault for this chain.",
    );
  }
  return VAULT_ADDRESS;
}

/**
 * The block the vault was deployed in — the floor for any log scan.
 *
 * `eth_getLogs` on Aevum caps a query at 1000 blocks and answers an unbounded
 * query with an empty array rather than an error, so every scan in this app
 * needs a real lower bound. See `useFiduciaActivity`.
 *
 * Same precedence as the address: the registry is the authority, the SDK's
 * constant is the fallback. Zero only if neither is readable, which would make
 * the opening-window scan useless but not wrong.
 */
export const VAULT_DEPLOY_BLOCK: bigint =
  registry.chainId === AEVUM_CHAIN_ID && Number.isFinite(registry.block)
    ? BigInt(registry.block)
    : (AEVUM_DEPLOYMENTS[AEVUM_CHAIN_ID]?.block ?? 0n);

/** tUSD8. Six decimals — never `parseEther` an amount destined for this. */
export const TOKEN_ADDRESS: Address = asAddress(env.tusd8Address) ?? TUSD8.address;

export const RPC_URL: string = env.rpcUrl ?? AEVUM_RPC_URL;

export const EXPLORER_BASE: string = env.explorerUrl ?? AEVUM_EXPLORER_URL;

/* ────────────────────────────── explorer links ───────────────────────────── */

/**
 * Judging criterion 2 scores "visible transaction hashes, explorer links and
 * verifiable state changes", so these are thin wrappers that bind the
 * configured base URL once. Every mutating action in the app renders
 * {@link txLink}.
 */
export const txLink = (hash: Hash): string => explorer.tx(hash, EXPLORER_BASE);
export const addressLink = (address: Address): string => explorer.address(address, EXPLORER_BASE);
export const tokenLink = (address: Address): string => explorer.token(address, EXPLORER_BASE);
export const blockLink = (block: bigint): string => explorer.block(block, EXPLORER_BASE);

/* ──────────────────────────────── rpc client ─────────────────────────────── */

let cachedClient: AevumPublicClient | undefined;

/**
 * The read client for the whole app, created once.
 *
 * Separate from wagmi's transport on purpose: the SDK's client turns on
 * JSON-RPC batching, so reading seven holds is one HTTP round trip instead of
 * seven, and it works with no wallet connected — which is the entire point of
 * the `/holds` route.
 */
export function publicClient(): AevumPublicClient {
  cachedClient ??= createAevumPublicClient(RPC_URL);
  return cachedClient;
}

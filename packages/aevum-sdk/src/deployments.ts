import type {Address} from "viem";
import {AEVUM_CHAIN_ID} from "./chain.js";

/**
 * Known `PreAuthVault` deployments, so a fresh clone works with no setup.
 *
 * ## Why a constant at all
 *
 * `llms.txt` tells an agent to resolve the vault address at runtime rather than
 * hard-coding it, and that is still the right advice for anything long-lived:
 * a redeploy leaves a hard-coded address pointing at a dead contract. But a
 * reviewer who clones this repository and runs `pnpm dev` has no `.env`, and an
 * app that cannot name its own contract shows them nothing. The fallback exists
 * for that first thirty seconds.
 *
 * ## Precedence, which callers should respect in this order
 *
 * 1. An explicit address passed by the caller.
 * 2. `NEXT_PUBLIC_PREAUTH_VAULT_ADDRESS` / `FIDUCIA_VAULT` from the environment.
 * 3. `contracts/deployments/44005.json`, which the deploy script writes from
 *    values it read back off the chain. **This file is the authority.**
 * 4. This constant.
 *
 * If (3) and (4) ever disagree, (3) is right and this file is stale.
 *
 * ## Verified, not copied
 *
 * Deployed in block 4,253,874 and source-verified on the explorer. The
 * post-deploy readback asserted `token()` is tUSD8, `maxHoldDuration()` is
 * 2,592,000 seconds, `nextHoldId()` is 1 and `totalHeld()` is 0.
 */
export const AEVUM_DEPLOYMENTS = {
  [AEVUM_CHAIN_ID]: {
    chainId: AEVUM_CHAIN_ID,
    /** `PreAuthVault`. Escrows tUSD8 only; the token is immutable per vault. */
    preAuthVault: "0xd50a9e7B9f6e4cE334960b22dcAD80362DE57369" as Address,
    /** The transaction that created it, for anyone who wants to check. */
    deployTx: "0xe841a8dcfc542713afa6a8df3d0cd23940366ea4ba0a64a5adc70a15282f1738",
    block: 4_253_874n,
  },
} as const;

/** The vault on Aevum testnet. Shorthand for the common case. */
export const PREAUTH_VAULT: Address = AEVUM_DEPLOYMENTS[AEVUM_CHAIN_ID].preAuthVault;

/**
 * Resolve a vault address, preferring anything the caller knows over the
 * built-in default.
 *
 * Returns `undefined` rather than throwing when a chain has no known
 * deployment: a caller that wants to fail loudly can, and a UI that wants to
 * render "not deployed on this network" can do that instead. Throwing here
 * would force every read path to be defensive about a case that is not an
 * error.
 *
 * @param override An address from configuration or from the user. Takes
 *        precedence. An empty or whitespace-only string is treated as absent,
 *        because that is what an unset environment variable looks like after it
 *        has been through a shell and a dotenv parser.
 * @param chainId Defaults to Aevum testnet.
 */
export function resolveVaultAddress(
  override?: string,
  chainId: number = AEVUM_CHAIN_ID,
): Address | undefined {
  const trimmed = override?.trim();
  if (trimmed) {
    // A malformed override is an operator mistake, and both of the quiet
    // options are worse than failing. Returning it unchecked sends every read
    // at a non-existent contract, which looks like an empty vault. Falling back
    // to the default instead hides the mistake behind something that works, so
    // the operator believes an override took effect that did not. Throw.
    if (!ADDRESS_RE.test(trimmed)) {
      throw new InvalidVaultAddressError(trimmed);
    }
    return trimmed as Address;
  }
  const known = AEVUM_DEPLOYMENTS[chainId as keyof typeof AEVUM_DEPLOYMENTS];
  return known?.preAuthVault;
}

/** 20-byte hex. Case-insensitive: callers may pass lowercase or checksummed. */
const ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;

/**
 * A configured vault address is not an address.
 *
 * Distinct from "no deployment on this chain", which {@link resolveVaultAddress}
 * reports by returning `undefined`. This one means someone set a value and got
 * it wrong, which is actionable in a way that an absent value is not — so the
 * message names the offending value and where it most likely came from.
 */
export class InvalidVaultAddressError extends Error {
  readonly value: string;
  constructor(value: string) {
    super(
      `"${value}" is not a 20-byte address. Check NEXT_PUBLIC_PREAUTH_VAULT_ADDRESS ` +
        `or FIDUCIA_VAULT; leave it unset to use the known deployment for this chain.`,
    );
    this.name = "InvalidVaultAddressError";
    this.value = value;
  }
}

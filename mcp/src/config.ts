import {readFileSync} from "node:fs";
import {dirname, resolve} from "node:path";
import {fileURLToPath} from "node:url";
import {
  AEVUM_CHAIN_ID,
  AEVUM_EXPLORER_URL,
  AEVUM_RPC_URL,
  resolveVaultAddress,
} from "@aevum/sdk";
import type {Address} from "viem";

/**
 * Where the server points, and how it worked that out.
 *
 * The precedence is the one `@aevum/sdk`'s `deployments.ts` documents, because
 * two different answers to "which vault" is the worst possible configuration
 * bug:
 *
 *   1. `FIDUCIA_VAULT` from the environment.
 *   2. `contracts/deployments/44005.json`, which the deploy script writes from
 *      values it read back off the chain — **this file is the authority**.
 *   3. `resolveVaultAddress()` from the SDK, so a clone with no environment and
 *      no `contracts/` directory still gets a working read-only server.
 *
 * No address is written out here: the fallback is the SDK's constant, which is
 * the repo's single source for chain and contract addresses. `fiducia_health`
 * reports which of the three won, so the answer is checkable rather than
 * assumed.
 */

export type VaultSource =
  | "FIDUCIA_VAULT"
  | "contracts/deployments/44005.json"
  | "@aevum/sdk resolveVaultAddress()";

export type FiduciaConfig = {
  vault: Address;
  vaultSource: VaultSource;
  rpcUrl: string;
  explorerUrl: string;
  chainId: number;
};

const ADDRESS_PATTERN = /^0x[0-9a-fA-F]{40}$/;

export function resolveConfig(env: NodeJS.ProcessEnv = process.env): FiduciaConfig {
  const fromEnv = env.FIDUCIA_VAULT?.trim();
  let vault: Address;
  let vaultSource: VaultSource;

  if (fromEnv !== undefined && fromEnv !== "") {
    if (!ADDRESS_PATTERN.test(fromEnv)) {
      throw new Error(
        `FIDUCIA_VAULT is set to "${fromEnv}", which is not a 0x-prefixed 40-hex-digit address. ` +
          `Unset it to fall back to contracts/deployments/${AEVUM_CHAIN_ID}.json, or to the ` +
          `deployment @aevum/sdk ships.`,
      );
    }
    vault = fromEnv as Address;
    vaultSource = "FIDUCIA_VAULT";
  } else {
    const fromFile = readDeployedVault();
    if (fromFile !== undefined) {
      vault = fromFile;
      vaultSource = "contracts/deployments/44005.json";
    } else {
      const fromSdk = resolveVaultAddress();
      if (fromSdk === undefined) {
        throw new Error(
          `No Fiducia vault is known for chain ${AEVUM_CHAIN_ID}: there is no ` +
            `contracts/deployments/${AEVUM_CHAIN_ID}.json next to this package and @aevum/sdk ` +
            `has no deployment recorded for it. Set FIDUCIA_VAULT to the address you want to read.`,
        );
      }
      vault = fromSdk;
      vaultSource = "@aevum/sdk resolveVaultAddress()";
    }
  }

  return {
    vault,
    vaultSource,
    rpcUrl: trimUrl(env.FIDUCIA_RPC_URL) ?? AEVUM_RPC_URL,
    explorerUrl: trimUrl(env.FIDUCIA_EXPLORER_URL) ?? AEVUM_EXPLORER_URL,
    chainId: AEVUM_CHAIN_ID,
  };
}

/**
 * Best-effort read of the committed deployment record.
 *
 * Silent on failure on purpose: a published copy of this package has no
 * `contracts/` directory next to it, and that is not an error — the SDK's
 * recorded deployment and `FIDUCIA_VAULT` both still work.
 */
function readDeployedVault(): Address | undefined {
  const here = dirname(fileURLToPath(import.meta.url));
  const candidates = [
    // dist/ or src/ -> mcp/ -> repo root
    resolve(here, "..", "..", "contracts", "deployments", `${AEVUM_CHAIN_ID}.json`),
    resolve(process.cwd(), "contracts", "deployments", `${AEVUM_CHAIN_ID}.json`),
    resolve(process.cwd(), "..", "contracts", "deployments", `${AEVUM_CHAIN_ID}.json`),
  ];
  for (const path of candidates) {
    try {
      const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
      if (parsed !== null && typeof parsed === "object" && "vault" in parsed) {
        const value = (parsed as {vault?: unknown}).vault;
        if (typeof value === "string" && ADDRESS_PATTERN.test(value)) return value as Address;
      }
    } catch {
      // next candidate
    }
  }
  return undefined;
}

function trimUrl(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed === undefined || trimmed === "" ? undefined : trimmed.replace(/\/+$/, "");
}
